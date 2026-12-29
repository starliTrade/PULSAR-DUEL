use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    bpf_loader_upgradeable, ed25519_program, system_instruction,
    sysvar::instructions as instructions_sysvar,
};
use anchor_spl::associated_token::get_associated_token_address;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};
use sha2::{Digest, Sha256};

declare_id!("3UfkM42kEKmuKG4fnPXQExaT3MipqNoA58FLX1wQPGaG");

pub const MAX_MATCH_PAYOUT: u64 = 19_600_000;
pub const RECEIPT_CLOCK_TOLERANCE_SECS: i64 = 60;
pub const SIGNER_THRESHOLD: usize = 2;
pub const EMPTY_ROOT: [u8; 32] = [
    0x0f, 0x81, 0xd6, 0xa3, 0x3f, 0xf4, 0x9a, 0xb5, 0x0e, 0x4f, 0xce, 0x89, 0xe3, 0xe0, 0x79, 0x59,
    0xc2, 0x88, 0x76, 0x41, 0x1d, 0xb8, 0x50, 0x39, 0x6b, 0x58, 0x1f, 0x44, 0x4f, 0xf6, 0xe6, 0x1b,
];
pub const MAX_LEAVES: u64 = 1 << 24;
pub const RISK_MAX_HOLD_SECS: u64 = 259_200;
pub const RISK_WINDOW_SECS: u64 = 2_592_000;
pub const RISK_MAX_TOTAL_SECS: u64 = 518_400;

#[cfg(test)]
mod config_size_tests {
    use super::*;

    #[test]
    fn config_v2_size_is_775() {
        assert_eq!(Config::SIZE, 775);
    }
    #[test]
    fn epoch_head_size_is_106() {
        assert_eq!(EpochHead::SIZE, 106);
    }
    #[test]
    fn epoch_record_size_is_146() {
        assert_eq!(EpochRecord::SIZE, 146);
    }
}

#[program]
pub mod pulsar_settlement {
    use super::*;

    pub fn initialize(
        ctx: Context<Initialize>,
        domain: [u8; 32],
        signers: [Pubkey; 3],
        admin_keys: [Pubkey; 5],
        guardian: Pubkey,
        legal_reviewer: Pubkey,
        legal_reviewer_backup: Pubkey,
        exit_delay_secs: u64,
        admin_timelock_secs: i64,
    ) -> Result<()> {
        // Bootstrap authority must equal the current ProgramData upgrade authority.
        require_keys_eq!(ctx.accounts.program.key(), crate::ID, ErrorCode::InvalidPda);
        require!(ctx.accounts.program.executable, ErrorCode::Unauthorized);
        require_keys_eq!(
            *ctx.accounts.program.owner,
            bpf_loader_upgradeable::id(),
            ErrorCode::InvalidOwner
        );

        let (expected_program_data, _) =
            Pubkey::find_program_address(&[crate::ID.as_ref()], &bpf_loader_upgradeable::id());
        require_keys_eq!(
            ctx.accounts.program_data.key(),
            expected_program_data,
            ErrorCode::InvalidPda
        );
        require_keys_eq!(
            *ctx.accounts.program_data.owner,
            bpf_loader_upgradeable::id(),
            ErrorCode::InvalidOwner
        );

        let program_data = ctx.accounts.program_data.try_borrow_data()?;
        let mut slice: &[u8] = &program_data;
        let state =
            bpf_loader_upgradeable::UpgradeableLoaderState::try_deserialize_unchecked(&mut slice)
                .map_err(|_| ErrorCode::InitAuthority)?;
        let upgrade_authority = match state {
            bpf_loader_upgradeable::UpgradeableLoaderState::ProgramData {
                upgrade_authority_address: Some(authority),
                ..
            } => authority,
            _ => return Err(ErrorCode::InitAuthority.into()),
        };
        require_keys_eq!(
            upgrade_authority,
            ctx.accounts.bootstrap_authority.key(),
            ErrorCode::InitAuthority
        );

        require!(domain != [0u8; 32], ErrorCode::BadDomain);

        // Three distinct nonzero payout signers.
        for s in signers.iter() {
            require!(*s != Pubkey::default(), ErrorCode::BadSigners);
        }
        require!(
            signers[0] != signers[1] && signers[0] != signers[2] && signers[1] != signers[2],
            ErrorCode::BadSigners
        );

        // Five distinct nonzero Admins.
        for a in admin_keys.iter() {
            require!(*a != Pubkey::default(), ErrorCode::BadAdmins);
        }
        for i in 0..admin_keys.len() {
            for j in (i + 1)..admin_keys.len() {
                require!(admin_keys[i] != admin_keys[j], ErrorCode::BadAdmins);
            }
        }

        require!(guardian != Pubkey::default(), ErrorCode::BadGuardian);
        require!(
            legal_reviewer != Pubkey::default(),
            ErrorCode::BadLegalReviewer
        );
        require!(
            legal_reviewer_backup != Pubkey::default(),
            ErrorCode::BadLegalReviewer
        );
        require!(
            ctx.accounts.bootstrap_authority.key() != Pubkey::default(),
            ErrorCode::BadBootstrapAuthority
        );

        // Pairwise disjoint operational roles and bootstrap authority.
        let mut roles = Vec::new();
        roles.push(ctx.accounts.bootstrap_authority.key());
        for s in signers.iter() {
            roles.push(*s);
        }
        for a in admin_keys.iter() {
            roles.push(*a);
        }
        roles.push(guardian);
        roles.push(legal_reviewer);
        roles.push(legal_reviewer_backup);
        for i in 0..roles.len() {
            for j in (i + 1)..roles.len() {
                require!(roles[i] != roles[j], ErrorCode::RoleConflict);
            }
        }

        require!(
            exit_delay_secs >= 1 && exit_delay_secs <= 2_592_000,
            ErrorCode::InvalidParameter
        );
        require!(admin_timelock_secs >= 604_800, ErrorCode::AdminTimelock);

        let config = &mut ctx.accounts.config;
        config.version = 2;
        config.bump = ctx.bumps.config;
        config.domain = domain;
        config.mint = ctx.accounts.mint.key();
        config.token_program = ctx.accounts.token_program.key();
        config.vault = ctx.accounts.vault.key();
        config.vault_authority = ctx.accounts.vault_authority.key();
        config.vault_authority_bump = ctx.bumps.vault_authority;
        config.decimals = ctx.accounts.mint.decimals;
        require!(config.decimals == 6, ErrorCode::BadMint);
        config.signer_set_version = 1;
        config.previous_signer_set_version = 0;
        config.signers = signers;
        config.previous_signers = [Pubkey::default(); 3];
        config.previous_valid_until_ts = 0;
        config.admin_keys = admin_keys;
        config.guardian = guardian;
        config.legal_reviewer = legal_reviewer;
        config.legal_reviewer_backup = legal_reviewer_backup;
        config.paused = false;
        config.exit_mode = false;
        config.exit_opened_at = 0;
        config.exit_opened_slot = 0;
        config.exit_opened_by = Pubkey::default();
        config.exit_delay_secs = exit_delay_secs;
        config.admin_timelock_secs = admin_timelock_secs;
        config.signer_overlap_secs = 86_400;
        config.governance_version = 1;
        config.proposal_nonce = 0;
        config.pending_admin_hash = [0u8; 32];
        config.pending_admin_action_type = 0;
        config.pending_admin_eta_ts = 0;
        config.pending_admin_expiry_ts = 0;
        config.fee_liabilities = 0;

        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        let epoch_head = &mut ctx.accounts.epoch_head;
        epoch_head.version = 1;
        epoch_head.bump = ctx.bumps.epoch_head;
        epoch_head.epoch = 0;
        epoch_head.liability_root = EMPTY_ROOT;
        epoch_head.leaf_count = 0;
        epoch_head.total_liabilities = 0;
        epoch_head.event_log_head = [0u8; 32];
        epoch_head.closed_at = now_ts;
        epoch_head.slot = now_slot;

        Ok(())
    }

    pub fn withdraw(ctx: Context<Withdraw>, auth_ix_index: u8) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        let wallet = ctx.accounts.wallet.key();
        let config = &ctx.accounts.config;

        // ---------- detached Ed25519 authorization ----------
        let ix_sysvar = ctx.accounts.instructions.to_account_info();
        let current_index = instructions_sysvar::load_current_index_checked(&ix_sysvar)?;
        require!(
            (auth_ix_index as usize) < current_index as usize,
            ErrorCode::BadAuthIndex
        );

        let auth_ix =
            instructions_sysvar::load_instruction_at_checked(auth_ix_index as usize, &ix_sysvar)?;
        require_keys_eq!(
            auth_ix.program_id,
            ed25519_program::ID,
            ErrorCode::BadAuthProgram
        );

        let (message, pubkeys) = parse_ed25519(&auth_ix.data)?;
        require!(pubkeys.len() == SIGNER_THRESHOLD, ErrorCode::BadSigCount);
        require!(pubkeys[0] != pubkeys[1], ErrorCode::BadSigners);

        // active signer check: current set, or previous set during overlap.
        // Both keys must belong to the SAME set; mixing is rejected.
        let current_ok =
            config.signers.contains(&pubkeys[0]) && config.signers.contains(&pubkeys[1]);
        let previous_ok = config.previous_valid_until_ts > 0
            && now_ts < config.previous_valid_until_ts
            && config.previous_signers.contains(&pubkeys[0])
            && config.previous_signers.contains(&pubkeys[1]);
        require!(current_ok || previous_ok, ErrorCode::SignerNotActive);

        // ---------- signed message ----------
        let program_id = crate::ID;
        let mut cursor = 0usize;
        let prefix = b"pulsar-withdraw-v1";
        require!(message.len() >= prefix.len(), ErrorCode::BadMessage);
        require!(&message[0..prefix.len()] == prefix, ErrorCode::BadMessage);
        cursor += prefix.len();
        // program id
        require!(cursor + 32 <= message.len(), ErrorCode::BadMessage);
        let msg_program =
            Pubkey::try_from(&message[cursor..cursor + 32]).map_err(|_| ErrorCode::BadMessage)?;
        require_keys_eq!(msg_program, program_id, ErrorCode::BadMessage);
        cursor += 32;
        // domain
        require!(cursor + 32 <= message.len(), ErrorCode::BadMessage);
        let msg_domain: [u8; 32] = message[cursor..cursor + 32]
            .try_into()
            .map_err(|_| ErrorCode::BadMessage)?;
        require!(msg_domain == config.domain, ErrorCode::BadDomain);
        cursor += 32;
        // wallet
        require!(cursor + 32 <= message.len(), ErrorCode::BadMessage);
        let wallet_key =
            Pubkey::try_from(&message[cursor..cursor + 32]).map_err(|_| ErrorCode::BadMessage)?;
        require_keys_eq!(wallet_key, wallet, ErrorCode::WalletMismatch);
        cursor += 32;
        // receipt_len u16
        require!(cursor + 2 <= message.len(), ErrorCode::BadMessage);
        let receipt_len =
            u16::from_le_bytes(message[cursor..cursor + 2].try_into().unwrap()) as usize;
        cursor += 2;
        require!(cursor + receipt_len <= message.len(), ErrorCode::BadMessage);
        let receipt_bytes = &message[cursor..cursor + receipt_len];
        cursor += receipt_len;
        // credit_flag
        require!(cursor + 1 <= message.len(), ErrorCode::BadMessage);
        let credit_flag = message[cursor];
        cursor += 1;
        // credit path removed: only credit_flag == 0 is accepted (E24).
        require!(credit_flag == 0, ErrorCode::BadKind);
        // w fields
        require!(cursor + 32 <= message.len(), ErrorCode::BadMessage);
        let w_prev_seq = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
        cursor += 8;
        let w_prev_balance = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
        cursor += 8;
        let w_new_seq = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
        cursor += 8;
        let w_new_balance = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
        cursor += 8;
        require!(cursor == message.len(), ErrorCode::BadMessage);

        // ---------- receipt ----------
        let r = parse_receipt(receipt_bytes)?;
        require!(r.mint == config.mint, ErrorCode::BadMint);
        require!(
            now_ts <= r.expiry + RECEIPT_CLOCK_TOLERANCE_SECS,
            ErrorCode::ExpiredReceipt
        );
        require!(r.kind == 1, ErrorCode::BadKind);

        // PDA checks
        let (as_pda, _) =
            Pubkey::find_program_address(&[b"account", wallet.as_ref()], ctx.program_id);
        require_keys_eq!(
            as_pda,
            ctx.accounts.account_state.key(),
            ErrorCode::InvalidPda
        );

        // exactly one payout for this wallet
        let cnt = r.payouts.iter().filter(|p| p.payee == wallet).count();
        require!(cnt == 1, ErrorCode::BadPayoutSet);
        let payout = r.payouts.iter().find(|p| p.payee == wallet).unwrap();
        let amount = payout.amount;
        require!(amount > 0, ErrorCode::BadAmount);

        // withdrawal (match payouts handled solely by settle_match)
        require!(r.result == 255, ErrorCode::BadResult);
        require!(
            r.player_a == Pubkey::default() && r.player_b == Pubkey::default(),
            ErrorCode::BadPlayers
        );
        require!(r.stake == 0 && r.fee == 0, ErrorCode::BadEconomics);
        require!(
            r.ruleset_hash == [0u8; 32] && r.transcript_hash == [0u8; 32],
            ErrorCode::BadEconomics
        );
        require!(r.payouts.len() == 1, ErrorCode::BadPayoutCount);
        require!(payout.payee == wallet, ErrorCode::BadPayee);
        require!(payout.reason == 3, ErrorCode::BadReason);
        require!(r.id != [0u8; 32], ErrorCode::BadId);
        // wallet must be signer
        require!(ctx.accounts.wallet.is_signer, ErrorCode::WalletMustSign);

        // ---------- match settlement identity (E70) ----------
        // Withdraw no longer handles match payouts (kind=0 removed); settle_match
        // is the sole match settlement path. No match settlement work here.
        let _ = ctx.accounts.match_settlement.key();

        // ---------- claim PDA ----------
        let kind_u8 = r.kind;
        let claim_seeds_tail = r.id;
        let (claim_pda, claim_bump) = Pubkey::find_program_address(
            &[
                b"claim",
                &[kind_u8],
                claim_seeds_tail.as_slice(),
                wallet.as_ref(),
            ],
            ctx.program_id,
        );
        require_keys_eq!(claim_pda, ctx.accounts.claim.key(), ErrorCode::InvalidPda);
        // owner check (defense-in-depth) if a claim already exists
        if !ctx.accounts.claim.to_account_info().data_is_empty() {
            require_keys_eq!(
                *ctx.accounts.claim.to_account_info().owner,
                crate::ID,
                ErrorCode::InvalidPda
            );
        }
        // E30: a claim PDA is created once and never closed.
        require!(
            ctx.accounts.claim.to_account_info().data_is_empty(),
            ErrorCode::ClaimExists
        );

        // ---------- canonical freeze state check (A1) ----------
        // Active holds are authoritative only in FreezeState ["freeze", wallet].
        // Legacy AccountState freeze fields are reserved and are never read.
        let freeze_state = load_freeze_state_checked(&ctx.accounts.freeze_state, wallet)?;
        require!(
            !freeze_hold_active(freeze_state.as_ref(), now_ts),
            ErrorCode::Frozen
        );

        // ---------- existing account state ----------
        let state_acc = &ctx.accounts.account_state;
        // owner check (defense-in-depth) for a funded account state PDA
        if !state_acc.to_account_info().data_is_empty() {
            require_keys_eq!(
                *state_acc.to_account_info().owner,
                crate::ID,
                ErrorCode::InvalidPda
            );
        }
        let existing_state: Option<AccountState> = if state_acc.to_account_info().data_is_empty() {
            None
        } else {
            let st =
                AccountState::try_deserialize(&mut &state_acc.to_account_info().data.borrow()[..])?;
            require!(st.version == 2, ErrorCode::BadVersion);
            require!(st.wallet == wallet, ErrorCode::WalletMismatch);
            Some(st)
        };

        // ---------- vault / destination / mint validation (before state writes) ----------
        require_keys_eq!(ctx.accounts.vault.key(), config.vault, ErrorCode::BadVault);
        require_keys_eq!(
            *ctx.accounts.vault.to_account_info().owner,
            anchor_spl::token::ID,
            ErrorCode::BadVault
        );
        require!(ctx.accounts.vault.mint == config.mint, ErrorCode::BadMint);
        require_keys_eq!(
            ctx.accounts.vault.owner,
            config.vault_authority,
            ErrorCode::BadVault
        );
        require_keys_eq!(
            ctx.accounts.vault_authority.key(),
            config.vault_authority,
            ErrorCode::BadVault
        );
        require!(
            ctx.accounts.mint.decimals == config.decimals,
            ErrorCode::BadMint
        );
        require!(
            ctx.accounts.destination.mint == config.mint,
            ErrorCode::BadMint
        );
        require_keys_eq!(
            ctx.accounts.destination.owner,
            wallet,
            ErrorCode::BadDestination
        );
        let expected_destination = get_associated_token_address(&wallet, &config.mint);
        require_keys_eq!(
            ctx.accounts.destination.key(),
            expected_destination,
            ErrorCode::BadDestination
        );
        require_keys_eq!(
            ctx.accounts.token_program.key(),
            config.token_program,
            ErrorCode::BadVault
        );

        // ---------- state transition checks (credit path removed) ----------
        require!(existing_state.is_some(), ErrorCode::AccountMissing);
        let s = existing_state.as_ref().unwrap();
        require!(
            w_prev_seq == s.seq && w_prev_balance == s.available,
            ErrorCode::StatePrevMismatch
        );

        require!(w_new_seq > w_prev_seq, ErrorCode::StateSeqNotIncreasing);
        require!(
            w_prev_balance >= w_new_balance,
            ErrorCode::StateBalanceUnderflow
        );
        require!(
            w_prev_balance - w_new_balance == amount,
            ErrorCode::AmountMismatch
        );

        // ---------- paid bitmap (E70) ----------
        // Withdraw no longer handles match payouts; settle_match updates bitmap.

        // ---------- claim write ----------
        create_pda_prefund_safe(
            &ctx.accounts.payer,
            &ctx.accounts.claim,
            8 + Claim::SIZE,
            &[
                b"claim",
                &[kind_u8],
                claim_seeds_tail.as_slice(),
                wallet.as_ref(),
            ],
            claim_bump,
            &ctx.accounts.system_program,
        )?;
        let claim_rec = Claim {
            version: 1,
            bump: claim_bump,
            kind: kind_u8,
            id: claim_seeds_tail,
            payee: wallet,
            amount,
            new_seq: w_new_seq,
            new_balance: w_new_balance,
            source_epoch: 0,
            slot: now_slot,
        };
        write_account(&ctx.accounts.claim, Claim::DISCRIMINATOR, &claim_rec)?;

        // ---------- account state write ----------
        // credit path removed: account state must already exist.
        let mut st = existing_state.unwrap();
        // reserved balance is not touched by withdraw; it must remain unchanged.
        st.seq = w_new_seq;
        st.available = w_new_balance;
        st.wallet = wallet;
        write_account(
            &ctx.accounts.account_state,
            AccountState::DISCRIMINATOR,
            &st,
        )?;

        // ---------- token transfer ----------
        let vault_authority_bump = config.vault_authority_bump;
        let seeds: &[&[u8]] = &[b"vault_authority", &[vault_authority_bump]];
        let signer = &[seeds];
        let cpi_accounts = TransferChecked {
            from: ctx.accounts.vault.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            to: ctx.accounts.destination.to_account_info(),
            authority: ctx.accounts.vault_authority.to_account_info(),
        };
        let cpi_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            cpi_accounts,
            signer,
        );
        token::transfer_checked(cpi_ctx, amount, config.decimals)?;

        // emit WithdrawEvent after successful transfer
        let clock = Clock::get()?;
        emit!(WithdrawEvent {
            wallet,
            destination: ctx.accounts.destination.key(),
            amount,
            kind: r.kind,
            id: r.id,
            new_seq: w_new_seq,
            new_balance: w_new_balance,
            slot: clock.slot,
            ts: clock.unix_timestamp,
        });

        Ok(())
    }

    pub fn open_exit_mode(ctx: Context<OpenExitMode>, mode: u8) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        let config = &mut ctx.accounts.config;
        require!(config.version == 2, ErrorCode::BadVersion);
        require!(!config.exit_mode, ErrorCode::ExitAlreadyOpen);

        let opened_by = match mode {
            0 => {
                let delay = config.exit_delay_secs as i128;
                let closed_at = ctx.accounts.epoch_head.closed_at as i128;
                let deadline = closed_at.checked_add(delay).ok_or(ErrorCode::MathOverflow)?;
                require!(now_ts as i128 >= deadline, ErrorCode::ExitDelayNotMet);
                ctx.accounts.caller.key()
            }
            1 => {
                let guardian = config.guardian;
                let caller_is_guardian = ctx.accounts.caller.key() == guardian && ctx.accounts.caller.is_signer;
                let remaining_is_guardian = ctx.remaining_accounts.iter().any(|a| a.key() == guardian && a.is_signer);
                require!(caller_is_guardian || remaining_is_guardian, ErrorCode::Unauthorized);
                guardian
            }
            2 => {
                let mut distinct: Vec<Pubkey> = Vec::new();
                if config.admin_keys.contains(&ctx.accounts.caller.key()) && ctx.accounts.caller.is_signer {
                    distinct.push(ctx.accounts.caller.key());
                }
                for acc in ctx.remaining_accounts.iter() {
                    if acc.is_signer && config.admin_keys.contains(&acc.key()) && !distinct.contains(&acc.key()) {
                        distinct.push(acc.key());
                    }
                }
                require!(distinct.len() >= 3, ErrorCode::Unauthorized);
                distinct[0]
            }
            _ => return Err(ErrorCode::InvalidParameter.into()),
        };

        config.exit_mode = true;
        config.exit_opened_at = now_ts;
        config.exit_opened_slot = now_slot;
        config.exit_opened_by = opened_by;

        emit!(ExitModeOpened {
            mode,
            opened_at: now_ts,
            opened_slot: now_slot,
            opened_by,
        });
        Ok(())
    }

    pub fn exit(
        ctx: Context<Exit>,
        leaf_available: u64,
        leaf_reserved: u64,
        leaf_seq: u64,
        leaf_epoch: u64,
        proof_len: u8,
        siblings: Vec<u8>,
        side_bits: u32,
    ) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        let wallet = ctx.accounts.wallet.key();
        let config = &ctx.accounts.config;

        // 1. config version and PDA
        require!(config.version == 2, ErrorCode::BadVersion);
        require_keys_eq!(ctx.accounts.config.key(), Pubkey::find_program_address(&[b"config"], ctx.program_id).0, ErrorCode::InvalidPda);

        // 2. exit mode
        require!(config.exit_mode, ErrorCode::ExitModeInactive);

        // 3. wallet need not sign: exit is permissionless and sponsored (D16).
        // The destination is fixed to the wallet's canonical USDC ATA.

        // 4. epoch head
        require!(ctx.accounts.epoch_head.version == 1, ErrorCode::BadVersion);
        let (epoch_head_pda, epoch_head_bump) = Pubkey::find_program_address(&[b"epoch_head"], ctx.program_id);
        require_keys_eq!(epoch_head_pda, ctx.accounts.epoch_head.key(), ErrorCode::InvalidPda);
        let _ = epoch_head_bump;

        // 5. epoch > 0
        require!(ctx.accounts.epoch_head.epoch > 0, ErrorCode::EpochNotLatest);

        // 6. epoch record canonical PDA
        let epoch = ctx.accounts.epoch_head.epoch;
        let (epoch_record_pda, epoch_record_bump) = Pubkey::find_program_address(&[b"epoch", &epoch.to_le_bytes()], ctx.program_id);
        require_keys_eq!(epoch_record_pda, ctx.accounts.epoch_record.key(), ErrorCode::InvalidPda);
        let epoch_record_info = ctx.accounts.epoch_record.to_account_info();
        require_keys_eq!(*epoch_record_info.owner, crate::ID, ErrorCode::InvalidOwner);
        let epoch_record_data = epoch_record_info.data.borrow();
        require!(
            epoch_record_data.len() >= 8 + EpochRecord::SIZE,
            ErrorCode::EpochHeadMismatch
        );
        drop(epoch_record_data);
        let epoch_record: EpochRecord =
            EpochRecord::try_deserialize(&mut &epoch_record_info.data.borrow()[..])?;
        require!(epoch_record.version == 1, ErrorCode::BadVersion);
        require!(epoch_record.bump == epoch_record_bump, ErrorCode::InvalidPda);

        // 7. every committed field equals epoch head
        require!(epoch_record.epoch == ctx.accounts.epoch_head.epoch, ErrorCode::EpochHeadMismatch);
        require!(epoch_record.liability_root == ctx.accounts.epoch_head.liability_root, ErrorCode::EpochHeadMismatch);
        require!(epoch_record.leaf_count == ctx.accounts.epoch_head.leaf_count, ErrorCode::EpochHeadMismatch);
        require!(epoch_record.total_liabilities == ctx.accounts.epoch_head.total_liabilities, ErrorCode::EpochHeadMismatch);
        require!(epoch_record.event_log_head == ctx.accounts.epoch_head.event_log_head, ErrorCode::EpochHeadMismatch);
        require!(epoch_record.closed_at == ctx.accounts.epoch_head.closed_at, ErrorCode::EpochHeadMismatch);
        require!(epoch_record.slot == ctx.accounts.epoch_head.slot, ErrorCode::EpochHeadMismatch);

        // 8. leaf epoch == head epoch
        require!(leaf_epoch == epoch, ErrorCode::EpochNotLatest);

        // 9. total and leaf hash
        let leaf_total = leaf_available.checked_add(leaf_reserved).ok_or(ErrorCode::MathOverflow)?;
        let leaf_hash = leaf_hash_v3(
            crate::ID,
            config.domain,
            wallet,
            leaf_available,
            leaf_reserved,
            leaf_total,
            leaf_seq,
            leaf_epoch,
        );

        // 10. proof depth and unused side bits
        require!(proof_len <= 24, ErrorCode::ProofTooDeep);
        require!(siblings.len() == proof_len as usize * 32, ErrorCode::ProofInvalid);
        let used_mask = if proof_len == 0 {
            0u32
        } else if proof_len >= 32 {
            u32::MAX
        } else {
            (1u32 << proof_len) - 1
        };
        require!((side_bits & !used_mask) == 0, ErrorCode::ProofInvalid);

        // 11. verify proof
        require!(ctx.accounts.epoch_head.leaf_count > 0, ErrorCode::EpochNotLatest);
        let mut current = leaf_hash;
        for i in 0..(proof_len as usize) {
            let s: [u8; 32] = siblings[i * 32..(i + 1) * 32].try_into().unwrap();
            if (side_bits >> i) & 1 == 0 {
                current = node_hash(&current, &s);
            } else {
                current = node_hash(&s, &current);
            }
        }
        require!(current == epoch_record.liability_root, ErrorCode::ProofInvalid);

        // 12. account state must exist
        let state_pda = Pubkey::find_program_address(&[b"account", wallet.as_ref()], ctx.program_id).0;
        require_keys_eq!(state_pda, ctx.accounts.account_state.key(), ErrorCode::InvalidPda);
        let state_info = ctx.accounts.account_state.to_account_info();
        if *state_info.owner == anchor_lang::solana_program::system_program::ID || state_info.data_is_empty() {
            return Err(ErrorCode::AccountMissing.into());
        }
        require_keys_eq!(*state_info.owner, crate::ID, ErrorCode::InvalidPda);
        let mut state: AccountState = AccountState::try_deserialize(&mut &state_info.data.borrow()[..])?;
        require!(state.version == 2, ErrorCode::BadVersion);
        require!(state.wallet == wallet, ErrorCode::WalletMismatch);

        // 13. active freeze check from canonical FreezeState (A1)
        let freeze_state = load_freeze_state_checked(&ctx.accounts.freeze_state, wallet)?;
        require!(
            !freeze_hold_active(freeze_state.as_ref(), now_ts),
            ErrorCode::Frozen
        );

        // 14. claim PDA
        let (claim_pda, claim_bump) = Pubkey::find_program_address(
            &[b"claim", &[2u8], &epoch.to_le_bytes(), wallet.as_ref()],
            ctx.program_id,
        );
        require_keys_eq!(claim_pda, ctx.accounts.claim.key(), ErrorCode::InvalidPda);
        let claim_info = ctx.accounts.claim.to_account_info();
        if !claim_info.data_is_empty() {
            require_keys_eq!(*claim_info.owner, crate::ID, ErrorCode::InvalidPda);
            return Err(ErrorCode::ClaimExists.into());
        }
        // system-owned prefunded account is allowed; data must be empty
        if *claim_info.owner != anchor_lang::solana_program::system_program::ID {
            return Err(ErrorCode::InvalidPda.into());
        }

        // 15. payout rule (A2: Option C; the fresh branch is removed)
        let payout: u64;
        let new_seq: u64 = state.seq;
        require!(leaf_seq <= state.seq, ErrorCode::LeafStateMismatch);
        if leaf_seq == state.seq {
            require!(leaf_available == state.available, ErrorCode::LeafStateMismatch);
            require!(leaf_reserved == state.reserved, ErrorCode::LeafStateMismatch);
            payout = leaf_available;
        } else {
            payout = state.available;
        }
        require!(payout > 0, ErrorCode::PayoutZero);

        // 16. vault / destination / mint validation
        require_keys_eq!(ctx.accounts.vault.key(), config.vault, ErrorCode::BadVault);
        require_keys_eq!(*ctx.accounts.vault.to_account_info().owner, anchor_spl::token::ID, ErrorCode::BadVault);
        require!(ctx.accounts.vault.mint == config.mint, ErrorCode::BadMint);
        require_keys_eq!(ctx.accounts.vault.owner, config.vault_authority, ErrorCode::BadVault);
        require_keys_eq!(ctx.accounts.vault_authority.key(), config.vault_authority, ErrorCode::BadVault);
        require!(ctx.accounts.mint.decimals == config.decimals, ErrorCode::BadMint);
        require!(ctx.accounts.destination.mint == config.mint, ErrorCode::BadMint);
        require_keys_eq!(ctx.accounts.destination.owner, wallet, ErrorCode::BadDestination);
        let expected_destination = get_associated_token_address(&wallet, &config.mint);
        require_keys_eq!(ctx.accounts.destination.key(), expected_destination, ErrorCode::BadDestination);
        require_keys_eq!(ctx.accounts.token_program.key(), config.token_program, ErrorCode::BadVault);

        // 17. create claim PDA prefund-safe
        create_pda_prefund_safe(
            &ctx.accounts.payer,
            &ctx.accounts.claim,
            8 + Claim::SIZE,
            &[b"claim", &[2u8], &epoch.to_le_bytes(), wallet.as_ref()],
            claim_bump,
            &ctx.accounts.system_program,
        )?;
        let claim_rec = Claim {
            version: 1,
            bump: claim_bump,
            kind: 2,
            id: leaf_hash,
            payee: wallet,
            amount: payout,
            new_seq,
            new_balance: 0,
            source_epoch: epoch,
            slot: now_slot,
        };
        write_account(&ctx.accounts.claim, Claim::DISCRIMINATOR, &claim_rec)?;

        // 18. write existing account state
        state.seq = new_seq;
        state.available = 0;
        state.wallet = wallet;
        write_account(&ctx.accounts.account_state, AccountState::DISCRIMINATOR, &state)?;

        // 19. transfer
        let vault_authority_bump = config.vault_authority_bump;
        let seeds: &[&[u8]] = &[b"vault_authority", &[vault_authority_bump]];
        let signer = &[seeds];
        let cpi_accounts = TransferChecked {
            from: ctx.accounts.vault.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            to: ctx.accounts.destination.to_account_info(),
            authority: ctx.accounts.vault_authority.to_account_info(),
        };
        let cpi_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            cpi_accounts,
            signer,
        );
        token::transfer_checked(cpi_ctx, payout, config.decimals)?;

        // 20. emit event
        emit!(ExitEvent {
            wallet,
            epoch,
            leaf: leaf_hash,
            payout,
            new_seq,
            new_available: 0,
            reserved: state.reserved,
            slot: now_slot,
            ts: now_ts,
        });

        Ok(())
    }

    pub fn anchor_epoch(ctx: Context<AnchorEpoch>, auth_ix_index: u8) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        let ix_sysvar = ctx.accounts.instructions.to_account_info();
        let current_index = instructions_sysvar::load_current_index_checked(&ix_sysvar)?;
        require!(
            (auth_ix_index as usize) < current_index as usize,
            ErrorCode::BadAuthIndex
        );
        let auth_ix =
            instructions_sysvar::load_instruction_at_checked(auth_ix_index as usize, &ix_sysvar)?;
        require_keys_eq!(
            auth_ix.program_id,
            ed25519_program::ID,
            ErrorCode::BadAuthProgram
        );
        let (message, pubkeys) = parse_ed25519(&auth_ix.data)?;
        require!(pubkeys.len() == SIGNER_THRESHOLD, ErrorCode::BadSigCount);
        require!(pubkeys[0] != pubkeys[1], ErrorCode::BadSigners);

        let config = &ctx.accounts.config;
        require!(config.version == 2, ErrorCode::BadVersion);
        require!(ctx.accounts.epoch_head.version == 1, ErrorCode::BadVersion);

        let current_ok =
            config.signers.contains(&pubkeys[0]) && config.signers.contains(&pubkeys[1]);
        let previous_ok = config.previous_valid_until_ts > 0
            && now_ts < config.previous_valid_until_ts
            && config.previous_signers.contains(&pubkeys[0])
            && config.previous_signers.contains(&pubkeys[1]);
        require!(current_ok || previous_ok, ErrorCode::SignerNotActive);

        require!(message.len() == 208, ErrorCode::BadMessage);
        require!(
            &message[0..16] == b"pulsar-anchor-v1",
            ErrorCode::BadMessage
        );
        let msg_program = Pubkey::try_from(&message[16..48]).map_err(|_| ErrorCode::BadMessage)?;
        require_keys_eq!(msg_program, crate::ID, ErrorCode::BadMessage);
        let msg_domain: [u8; 32] = message[48..80]
            .try_into()
            .map_err(|_| ErrorCode::BadMessage)?;
        require!(msg_domain == config.domain, ErrorCode::BadDomain);
        let epoch = u64::from_le_bytes(message[80..88].try_into().unwrap());
        let prev_epoch = u64::from_le_bytes(message[88..96].try_into().unwrap());
        let prev_root: [u8; 32] = message[96..128]
            .try_into()
            .map_err(|_| ErrorCode::BadMessage)?;
        let liability_root: [u8; 32] = message[128..160]
            .try_into()
            .map_err(|_| ErrorCode::BadMessage)?;
        let leaf_count = u64::from_le_bytes(message[160..168].try_into().unwrap());
        let total_liabilities = u64::from_le_bytes(message[168..176].try_into().unwrap());
        let event_log_head: [u8; 32] = message[176..208]
            .try_into()
            .map_err(|_| ErrorCode::BadMessage)?;

        let expected_epoch = ctx
            .accounts
            .epoch_head
            .epoch
            .checked_add(1)
            .ok_or(ErrorCode::MathOverflow)?;
        require!(epoch == expected_epoch, ErrorCode::EpochNotNext);
        require!(
            prev_epoch == ctx.accounts.epoch_head.epoch,
            ErrorCode::EpochHeadMismatch
        );
        require!(
            prev_root == ctx.accounts.epoch_head.liability_root,
            ErrorCode::EpochHeadMismatch
        );

        let (expected_pda, bump) =
            Pubkey::find_program_address(&[b"epoch", &epoch.to_le_bytes()], ctx.program_id);
        require_keys_eq!(
            expected_pda,
            ctx.accounts.new_epoch.key(),
            ErrorCode::InvalidPda
        );

        let target_info = ctx.accounts.new_epoch.to_account_info();
        let owner = *target_info.owner;
        if owner == crate::ID {
            return Err(ErrorCode::AlreadyInitialized.into());
        }
        if owner != anchor_lang::solana_program::system_program::ID {
            return Err(ErrorCode::InvalidOwner.into());
        }
        require!(target_info.data_is_empty(), ErrorCode::AlreadyInitialized);

        require!(leaf_count <= MAX_LEAVES, ErrorCode::EpochTooManyLeaves);
        if leaf_count == 0 {
            require!(liability_root == EMPTY_ROOT, ErrorCode::EpochEmptyInvalid);
            require!(total_liabilities == 0, ErrorCode::EpochEmptyInvalid);
        } else {
            require!(liability_root != EMPTY_ROOT, ErrorCode::EpochEmptyInvalid);
            require!(total_liabilities > 0, ErrorCode::EpochEmptyInvalid);
        }

        let current_lamports = target_info.lamports();
        if current_lamports > 0 {
            require!(
                ctx.accounts.payer.key() != ctx.accounts.new_epoch.key(),
                ErrorCode::InvalidPda
            );
        }

        let rent = Rent::get()?;
        let required = rent.minimum_balance(8 + EpochRecord::SIZE);
        let epoch_bytes = epoch.to_le_bytes();
        let bump_arr = [bump];
        let signer_seeds: &[&[u8]] = &[b"epoch", &epoch_bytes, &bump_arr];
        let signers = &[signer_seeds];

        if current_lamports == 0 {
            let ix = system_instruction::create_account(
                &ctx.accounts.payer.key(),
                &ctx.accounts.new_epoch.key(),
                required,
                (8 + EpochRecord::SIZE) as u64,
                &crate::ID,
            );
            anchor_lang::solana_program::program::invoke_signed(
                &ix,
                &[
                    ctx.accounts.payer.to_account_info(),
                    target_info.clone(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                signers,
            )?;
        } else {
            let topup = required.saturating_sub(current_lamports);
            if topup > 0 {
                let ix = system_instruction::transfer(
                    &ctx.accounts.payer.key(),
                    &ctx.accounts.new_epoch.key(),
                    topup,
                );
                anchor_lang::solana_program::program::invoke(
                    &ix,
                    &[
                        ctx.accounts.payer.to_account_info(),
                        target_info.clone(),
                        ctx.accounts.system_program.to_account_info(),
                    ],
                )?;
            }
            let ix = system_instruction::allocate(
                &ctx.accounts.new_epoch.key(),
                (8 + EpochRecord::SIZE) as u64,
            );
            anchor_lang::solana_program::program::invoke_signed(
                &ix,
                &[
                    target_info.clone(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                signers,
            )?;
            let ix = system_instruction::assign(&ctx.accounts.new_epoch.key(), &crate::ID);
            anchor_lang::solana_program::program::invoke_signed(
                &ix,
                &[
                    target_info.clone(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                signers,
            )?;
        }

        let record = EpochRecord {
            version: 1,
            bump,
            epoch,
            prev_epoch,
            prev_root,
            liability_root,
            leaf_count,
            total_liabilities,
            event_log_head,
            closed_at: now_ts,
            slot: now_slot,
        };
        write_account(&ctx.accounts.new_epoch, EpochRecord::DISCRIMINATOR, &record)?;

        let eh = &mut ctx.accounts.epoch_head;
        eh.epoch = epoch;
        eh.liability_root = liability_root;
        eh.leaf_count = leaf_count;
        eh.total_liabilities = total_liabilities;
        eh.event_log_head = event_log_head;
        eh.closed_at = now_ts;
        eh.slot = now_slot;

        emit!(EpochAnchored {
            epoch,
            prev_epoch,
            liability_root,
            leaf_count,
            total_liabilities,
            event_log_head,
            slot: now_slot,
            ts: now_ts,
        });

        Ok(())
    }

    pub fn reserve_match(ctx: Context<ReserveMatch>, match_id: [u8; 32], stake: u64) -> Result<()> {
        let config = &ctx.accounts.config;
        let player_a = ctx.accounts.player_a.key();
        let player_b = ctx.accounts.player_b.key();
        let now_ts = Clock::get()?.unix_timestamp;

        // paused (E15)
        require!(!config.paused, ErrorCode::Paused);
        // exit mode (E73)
        require!(!config.exit_mode, ErrorCode::ExitModeActive);
        // match_id non-zero (E08)
        require!(match_id != [0u8; 32], ErrorCode::BadId);
        // stake > 0 (E16)
        require!(stake > 0, ErrorCode::BadAmount);
        // exact stake tiers (E75)
        require!(
            stake == 1_000_000 || stake == 2_000_000 || stake == 5_000_000 || stake == 10_000_000,
            ErrorCode::StakeTierInvalid
        );
        // players distinct and non-zero (E08)
        require!(
            player_a != Pubkey::default() && player_b != Pubkey::default(),
            ErrorCode::BadPlayers
        );
        require!(player_a != player_b, ErrorCode::BadPlayers);

        // escrow PDA (E03/E72)
        let (escrow_pda, escrow_bump) =
            Pubkey::find_program_address(&[b"match_escrow", match_id.as_slice()], ctx.program_id);
        require_keys_eq!(
            escrow_pda,
            ctx.accounts.match_escrow.key(),
            ErrorCode::InvalidPda
        );
        if !ctx.accounts.match_escrow.to_account_info().data_is_empty() {
            require_keys_eq!(
                *ctx.accounts.match_escrow.to_account_info().owner,
                crate::ID,
                ErrorCode::InvalidPda
            );
        }
        require!(
            ctx.accounts.match_escrow.to_account_info().data_is_empty(),
            ErrorCode::MatchStateInvalid
        );

        // account state A (E03/E46/E01/E67)
        let (as_a_pda, _) =
            Pubkey::find_program_address(&[b"account", player_a.as_ref()], ctx.program_id);
        require_keys_eq!(
            as_a_pda,
            ctx.accounts.account_state_a.key(),
            ErrorCode::InvalidPda
        );
        // account state B
        let (as_b_pda, _) =
            Pubkey::find_program_address(&[b"account", player_b.as_ref()], ctx.program_id);
        require_keys_eq!(
            as_b_pda,
            ctx.accounts.account_state_b.key(),
            ErrorCode::InvalidPda
        );

        // owner checks
        if !ctx
            .accounts
            .account_state_a
            .to_account_info()
            .data_is_empty()
        {
            require_keys_eq!(
                *ctx.accounts.account_state_a.to_account_info().owner,
                crate::ID,
                ErrorCode::InvalidPda
            );
        }
        if !ctx
            .accounts
            .account_state_b
            .to_account_info()
            .data_is_empty()
        {
            require_keys_eq!(
                *ctx.accounts.account_state_b.to_account_info().owner,
                crate::ID,
                ErrorCode::InvalidPda
            );
        }
        require!(
            !ctx.accounts
                .account_state_a
                .to_account_info()
                .data_is_empty(),
            ErrorCode::AccountMissing
        );
        require!(
            !ctx.accounts
                .account_state_b
                .to_account_info()
                .data_is_empty(),
            ErrorCode::AccountMissing
        );

        let mut st_a = AccountState::try_deserialize(
            &mut &ctx.accounts.account_state_a.to_account_info().data.borrow()[..],
        )?;
        let mut st_b = AccountState::try_deserialize(
            &mut &ctx.accounts.account_state_b.to_account_info().data.borrow()[..],
        )?;
        require!(st_a.version == 2, ErrorCode::BadVersion);
        require!(st_b.version == 2, ErrorCode::BadVersion);
        require!(st_a.wallet == player_a, ErrorCode::WalletMismatch);
        require!(st_b.wallet == player_b, ErrorCode::WalletMismatch);

        // Freeze does not block reserve_match per approved settlement spec.

        // available >= stake (E21)
        require!(st_a.available >= stake, ErrorCode::StateBalanceUnderflow);
        require!(st_b.available >= stake, ErrorCode::StateBalanceUnderflow);

        // checked arithmetic
        let new_avail_a = st_a
            .available
            .checked_sub(stake)
            .ok_or(ErrorCode::MathOverflow)?;
        let new_reserved_a = st_a
            .reserved
            .checked_add(stake)
            .ok_or(ErrorCode::MathOverflow)?;
        let new_seq_a = st_a.seq.checked_add(1).ok_or(ErrorCode::MathOverflow)?;
        let new_avail_b = st_b
            .available
            .checked_sub(stake)
            .ok_or(ErrorCode::MathOverflow)?;
        let new_reserved_b = st_b
            .reserved
            .checked_add(stake)
            .ok_or(ErrorCode::MathOverflow)?;
        let new_seq_b = st_b.seq.checked_add(1).ok_or(ErrorCode::MathOverflow)?;

        // create escrow PDA (prefund-safe)
        create_pda_prefund_safe(
            &ctx.accounts.payer,
            &ctx.accounts.match_escrow,
            8 + MatchEscrow::SIZE,
            &[b"match_escrow", match_id.as_slice()],
            escrow_bump,
            &ctx.accounts.system_program,
        )?;

        // write account states
        st_a.seq = new_seq_a;
        st_a.available = new_avail_a;
        st_a.reserved = new_reserved_a;
        write_account(
            &ctx.accounts.account_state_a,
            AccountState::DISCRIMINATOR,
            &st_a,
        )?;

        st_b.seq = new_seq_b;
        st_b.available = new_avail_b;
        st_b.reserved = new_reserved_b;
        write_account(
            &ctx.accounts.account_state_b,
            AccountState::DISCRIMINATOR,
            &st_b,
        )?;

        // write escrow
        let escrow = MatchEscrow {
            version: 1,
            bump: escrow_bump,
            match_id,
            player_a,
            player_b,
            stake,
            status: 0,
            reserved_a: stake,
            reserved_b: stake,
            created_at: now_ts,
            closed_at: 0,
        };
        write_account(
            &ctx.accounts.match_escrow,
            MatchEscrow::DISCRIMINATOR,
            &escrow,
        )?;

        let clock = Clock::get()?;
        emit!(MatchReserved {
            match_id,
            player_a,
            player_b,
            stake,
            slot: clock.slot,
            ts: clock.unix_timestamp,
        });

        Ok(())
    }

    // ---------- canonical match settlement (credits AccountState directly) ----------
    pub fn settle_match(ctx: Context<SettleMatch>, auth_ix_index: u8) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        let program_id = crate::ID;

        let config = &ctx.accounts.config;

        // ---------- detached Ed25519 authorization ----------
        let ix_sysvar = ctx.accounts.instructions.to_account_info();
        let current_index = instructions_sysvar::load_current_index_checked(&ix_sysvar)?;
        require!(
            (auth_ix_index as usize) < current_index as usize,
            ErrorCode::BadAuthIndex
        );
        let auth_ix =
            instructions_sysvar::load_instruction_at_checked(auth_ix_index as usize, &ix_sysvar)?;
        require_keys_eq!(
            auth_ix.program_id,
            ed25519_program::ID,
            ErrorCode::BadAuthProgram
        );
        let (message, pubkeys) = parse_ed25519(&auth_ix.data)?;
        require!(pubkeys.len() == SIGNER_THRESHOLD, ErrorCode::BadSigCount);
        require!(pubkeys[0] != pubkeys[1], ErrorCode::BadSigners);

        let current_ok =
            config.signers.contains(&pubkeys[0]) && config.signers.contains(&pubkeys[1]);
        let previous_ok = config.previous_valid_until_ts > 0
            && now_ts < config.previous_valid_until_ts
            && config.previous_signers.contains(&pubkeys[0])
            && config.previous_signers.contains(&pubkeys[1]);
        require!(current_ok || previous_ok, ErrorCode::SignerNotActive);

        // ---------- signed message ----------
        let prefix = b"pulsar-settle-v1";
        let mut cursor = 0usize;
        require!(message.len() >= prefix.len(), ErrorCode::BadMessage);
        require!(&message[0..prefix.len()] == prefix, ErrorCode::BadMessage);
        cursor += prefix.len();
        // program id
        require!(cursor + 32 <= message.len(), ErrorCode::BadMessage);
        let msg_program =
            Pubkey::try_from(&message[cursor..cursor + 32]).map_err(|_| ErrorCode::BadMessage)?;
        require_keys_eq!(msg_program, program_id, ErrorCode::BadMessage);
        cursor += 32;
        // domain
        require!(cursor + 32 <= message.len(), ErrorCode::BadMessage);
        let msg_domain: [u8; 32] = message[cursor..cursor + 32]
            .try_into()
            .map_err(|_| ErrorCode::BadMessage)?;
        require!(msg_domain == config.domain, ErrorCode::BadDomain);
        cursor += 32;
        // receipt_len u16
        require!(cursor + 2 <= message.len(), ErrorCode::BadMessage);
        let receipt_len =
            u16::from_le_bytes(message[cursor..cursor + 2].try_into().unwrap()) as usize;
        cursor += 2;
        require!(cursor + receipt_len <= message.len(), ErrorCode::BadMessage);
        let receipt_bytes = &message[cursor..cursor + receipt_len];
        cursor += receipt_len;

        // transition A: prev_seq, prev_avail, prev_reserved (each u64)
        require!(cursor + 24 <= message.len(), ErrorCode::BadMessage);
        let a_prev_seq = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
        cursor += 8;
        let a_prev_avail = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
        cursor += 8;
        let a_prev_reserved = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
        cursor += 8;
        // transition B
        require!(cursor + 24 <= message.len(), ErrorCode::BadMessage);
        let b_prev_seq = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
        cursor += 8;
        let b_prev_avail = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
        cursor += 8;
        let b_prev_reserved = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
        cursor += 8;
        // no trailing bytes
        require!(cursor == message.len(), ErrorCode::BadMessage);

        // ---------- parse receipt ----------
        let r = parse_receipt(receipt_bytes)?;
        // basic receipt checks
        require!(r.receipt_version == 1, ErrorCode::BadReceiptVersion);
        require!(r.mint == config.mint, ErrorCode::BadMint);
        require!(
            now_ts <= r.expiry + RECEIPT_CLOCK_TOLERANCE_SECS,
            ErrorCode::ExpiredReceipt
        );
        require!(r.kind == 0, ErrorCode::BadKind);
        // match payout structural checks
        require!(r.result <= 2, ErrorCode::BadResult);
        require!(
            r.player_a != Pubkey::default() && r.player_b != Pubkey::default(),
            ErrorCode::BadPlayers
        );
        require!(r.player_a != r.player_b, ErrorCode::BadPlayers);
        require!(r.ruleset_hash != [0u8; 32], ErrorCode::BadRuleset);
        require!(r.transcript_hash != [0u8; 32], ErrorCode::BadTranscript);
        require!(r.id != [0u8; 32], ErrorCode::BadId);
        if r.result == 0 || r.result == 1 {
            require!(r.payouts.len() == 1, ErrorCode::BadPayoutCount);
            let winner = if r.result == 0 {
                r.player_a
            } else {
                r.player_b
            };
            require!(r.payouts[0].payee == winner, ErrorCode::BadPayee);
            require!(r.payouts[0].reason == 1, ErrorCode::BadReason);
            require!(
                r.payouts[0].amount > 0 && r.payouts[0].amount <= MAX_MATCH_PAYOUT,
                ErrorCode::AmountTooHigh
            );
        } else {
            require!(r.payouts.len() == 2, ErrorCode::BadPayoutCount);
            require!(r.payouts[0].payee == r.player_a, ErrorCode::BadPayee);
            require!(r.payouts[1].payee == r.player_b, ErrorCode::BadPayee);
            require!(
                r.payouts[0].reason == 2 && r.payouts[1].reason == 2,
                ErrorCode::BadReason
            );
            require!(
                r.payouts[0].payee != r.payouts[1].payee,
                ErrorCode::DuplicatePayee
            );
            require!(
                r.payouts[0].amount > 0 && r.payouts[0].amount <= MAX_MATCH_PAYOUT,
                ErrorCode::AmountTooHigh
            );
            require!(
                r.payouts[1].amount > 0 && r.payouts[1].amount <= MAX_MATCH_PAYOUT,
                ErrorCode::AmountTooHigh
            );
        }

        // ---------- MatchEscrow ----------
        let (escrow_pda, _) =
            Pubkey::find_program_address(&[b"match_escrow", r.id.as_slice()], &program_id);
        require_keys_eq!(
            escrow_pda,
            ctx.accounts.match_escrow.key(),
            ErrorCode::InvalidPda
        );
        if ctx.accounts.match_escrow.to_account_info().data_is_empty() {
            return err!(ErrorCode::AccountMissing);
        }
        require_keys_eq!(
            *ctx.accounts.match_escrow.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        let mut escrow = MatchEscrow::try_deserialize(
            &mut &ctx.accounts.match_escrow.to_account_info().data.borrow()[..],
        )?;
        require!(escrow.version == 1, ErrorCode::BadVersion);
        require!(escrow.match_id == r.id, ErrorCode::MatchSettlementMismatch);
        require!(
            escrow.player_a == r.player_a,
            ErrorCode::MatchSettlementMismatch
        );
        require!(
            escrow.player_b == r.player_b,
            ErrorCode::MatchSettlementMismatch
        );
        require!(escrow.stake == r.stake, ErrorCode::MatchSettlementMismatch);
        require!(escrow.status == 0, ErrorCode::MatchStateInvalid);
        // ---------- stake tier enforcement (E75) ----------
        require!(
            r.stake == 1_000_000 || r.stake == 2_000_000 || r.stake == 5_000_000 || r.stake == 10_000_000,
            ErrorCode::StakeTierInvalid
        );
        // ---------- economics enforcement (E74) ----------
        let pool = r.stake.checked_mul(2).ok_or(ErrorCode::MathOverflow)?;
        let computed_fee = pool.checked_mul(2).ok_or(ErrorCode::MathOverflow)? / 100;
        let computed_winner_payout = pool.checked_sub(computed_fee).ok_or(ErrorCode::MathOverflow)?;
        if r.result == 0 || r.result == 1 {
            require!(r.fee == computed_fee, ErrorCode::EconomicsMismatch);
            require!(r.payouts[0].amount == computed_winner_payout, ErrorCode::EconomicsMismatch);
        } else {
            require!(r.fee == 0, ErrorCode::EconomicsMismatch);
            require!(r.payouts[0].amount == r.stake, ErrorCode::EconomicsMismatch);
            require!(r.payouts[1].amount == r.stake, ErrorCode::EconomicsMismatch);
        }


        // ---------- Fee liability (lazy create) ----------
        let (fee_pda, fee_bump) = Pubkey::find_program_address(&[b"fee_liability"], &program_id);
        require_keys_eq!(
            fee_pda,
            ctx.accounts.fee_liability.key(),
            ErrorCode::InvalidPda
        );
        let fee_was_empty = ctx.accounts.fee_liability.to_account_info().data_is_empty();
        if fee_was_empty {
            // owner check not needed
        } else {
            require_keys_eq!(
                *ctx.accounts.fee_liability.to_account_info().owner,
                crate::ID,
                ErrorCode::InvalidPda
            );
        }
        if fee_was_empty {
            create_pda_prefund_safe(
                &ctx.accounts.payer,
                &ctx.accounts.fee_liability,
                8 + FeeLiability::SIZE,
                &[b"fee_liability"],
                fee_bump,
                &ctx.accounts.system_program,
            )?;
        }
        let mut fee_acc: FeeLiability = if fee_was_empty {
            FeeLiability {
                version: 1,
                bump: fee_bump,
                total: 0,
            }
        } else {
            let f = FeeLiability::try_deserialize(
                &mut &ctx.accounts.fee_liability.to_account_info().data.borrow()[..],
            )?;
            require!(f.version == 1, ErrorCode::BadVersion);
            f
        };

        // ---------- Account states ----------
        let player_a = r.player_a;
        let player_b = r.player_b;
        let (as_a_pda, _) =
            Pubkey::find_program_address(&[b"account", player_a.as_ref()], &program_id);
        require_keys_eq!(
            as_a_pda,
            ctx.accounts.account_state_a.key(),
            ErrorCode::InvalidPda
        );
        let (as_b_pda, _) =
            Pubkey::find_program_address(&[b"account", player_b.as_ref()], &program_id);
        require_keys_eq!(
            as_b_pda,
            ctx.accounts.account_state_b.key(),
            ErrorCode::InvalidPda
        );

        if ctx
            .accounts
            .account_state_a
            .to_account_info()
            .data_is_empty()
        {
            return err!(ErrorCode::AccountMissing);
        }
        if ctx
            .accounts
            .account_state_b
            .to_account_info()
            .data_is_empty()
        {
            return err!(ErrorCode::AccountMissing);
        }
        require_keys_eq!(
            *ctx.accounts.account_state_a.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        require_keys_eq!(
            *ctx.accounts.account_state_b.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );

        let mut st_a = AccountState::try_deserialize(
            &mut &ctx.accounts.account_state_a.to_account_info().data.borrow()[..],
        )?;
        let mut st_b = AccountState::try_deserialize(
            &mut &ctx.accounts.account_state_b.to_account_info().data.borrow()[..],
        )?;
        require!(st_a.version == 2, ErrorCode::BadVersion);
        require!(st_b.version == 2, ErrorCode::BadVersion);
        require!(st_a.wallet == player_a, ErrorCode::WalletMismatch);
        require!(st_b.wallet == player_b, ErrorCode::WalletMismatch);

        // Freeze does not block settle_match per approved settlement spec.

        // transition prev checks
        require!(a_prev_seq == st_a.seq, ErrorCode::StatePrevMismatch);
        require!(a_prev_avail == st_a.available, ErrorCode::StatePrevMismatch);
        require!(
            a_prev_reserved == st_a.reserved,
            ErrorCode::StatePrevMismatch
        );
        require!(b_prev_seq == st_b.seq, ErrorCode::StatePrevMismatch);
        require!(b_prev_avail == st_b.available, ErrorCode::StatePrevMismatch);
        require!(
            b_prev_reserved == st_b.reserved,
            ErrorCode::StatePrevMismatch
        );

        // reserved sufficiency
        require!(st_a.reserved >= r.stake, ErrorCode::StateBalanceUnderflow);
        require!(st_b.reserved >= r.stake, ErrorCode::StateBalanceUnderflow);

        // compute expected new values
        // winner payout amount
        let winner_payout: u64 = if r.result == 0 || r.result == 1 {
            r.payouts[0].amount
        } else {
            0
        };
        // A available delta
        let a_avail_delta: u64 = if r.result == 0 {
            winner_payout
        } else if r.result == 2 {
            r.payouts[0].amount
        } else {
            0
        };
        let b_avail_delta: u64 = if r.result == 1 {
            winner_payout
        } else if r.result == 2 {
            r.payouts[1].amount
        } else {
            0
        };

        let new_avail_a = st_a
            .available
            .checked_add(a_avail_delta)
            .ok_or(ErrorCode::MathOverflow)?;
        let new_reserved_a = st_a
            .reserved
            .checked_sub(r.stake)
            .ok_or(ErrorCode::MathOverflow)?;
        let new_seq_a = st_a.seq.checked_add(1).ok_or(ErrorCode::MathOverflow)?;

        let new_avail_b = st_b
            .available
            .checked_add(b_avail_delta)
            .ok_or(ErrorCode::MathOverflow)?;
        let new_reserved_b = st_b
            .reserved
            .checked_sub(r.stake)
            .ok_or(ErrorCode::MathOverflow)?;
        let new_seq_b = st_b.seq.checked_add(1).ok_or(ErrorCode::MathOverflow)?;

        // fee liability increase
        let new_fee_total = fee_acc
            .total
            .checked_add(r.fee)
            .ok_or(ErrorCode::MathOverflow)?;

        // ---------- writes ----------
        st_a.seq = new_seq_a;
        st_a.available = new_avail_a;
        st_a.reserved = new_reserved_a;
        write_account(
            &ctx.accounts.account_state_a,
            AccountState::DISCRIMINATOR,
            &st_a,
        )?;

        st_b.seq = new_seq_b;
        st_b.available = new_avail_b;
        st_b.reserved = new_reserved_b;
        write_account(
            &ctx.accounts.account_state_b,
            AccountState::DISCRIMINATOR,
            &st_b,
        )?;

        fee_acc.total = new_fee_total;
        write_account(
            &ctx.accounts.fee_liability,
            FeeLiability::DISCRIMINATOR,
            &fee_acc,
        )?;

        escrow.status = 1;
        escrow.reserved_a = 0;
        escrow.reserved_b = 0;
        escrow.closed_at = now_ts;
        write_account(
            &ctx.accounts.match_escrow,
            MatchEscrow::DISCRIMINATOR,
            &escrow,
        )?;

        let clock = Clock::get()?;
        emit!(MatchSettled {
            match_id: r.id,
            result: r.result,
            fee: r.fee,
            slot: clock.slot,
            ts: clock.unix_timestamp,
        });

        Ok(())
    }

    pub fn cancel_match_by_consent(ctx: Context<CancelMatchByConsent>) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        let program_id = crate::ID;

        // load escrow
        if ctx.accounts.match_escrow.to_account_info().data_is_empty() {
            return err!(ErrorCode::AccountMissing);
        }
        require_keys_eq!(
            *ctx.accounts.match_escrow.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        let mut escrow = MatchEscrow::try_deserialize(
            &mut &ctx.accounts.match_escrow.to_account_info().data.borrow()[..],
        )?;
        require!(escrow.version == 1, ErrorCode::BadVersion);
        require!(escrow.match_id != [0u8; 32], ErrorCode::BadId);
        require!(escrow.status == 0, ErrorCode::MatchStateInvalid);

        // canonical MatchEscrow PDA
        let (escrow_pda, _) =
            Pubkey::find_program_address(&[b"match_escrow", escrow.match_id.as_slice()], &program_id);
        require_keys_eq!(escrow_pda, ctx.accounts.match_escrow.key(), ErrorCode::InvalidPda);

        // players must match signers
        require_keys_eq!(ctx.accounts.player_a.key(), escrow.player_a, ErrorCode::WalletMismatch);
        require_keys_eq!(ctx.accounts.player_b.key(), escrow.player_b, ErrorCode::WalletMismatch);

        // account states
        let (as_a_pda, _) = Pubkey::find_program_address(&[b"account", escrow.player_a.as_ref()], &program_id);
        require_keys_eq!(as_a_pda, ctx.accounts.account_state_a.key(), ErrorCode::InvalidPda);
        let (as_b_pda, _) = Pubkey::find_program_address(&[b"account", escrow.player_b.as_ref()], &program_id);
        require_keys_eq!(as_b_pda, ctx.accounts.account_state_b.key(), ErrorCode::InvalidPda);

        if ctx.accounts.account_state_a.to_account_info().data_is_empty() {
            return err!(ErrorCode::AccountMissing);
        }
        if ctx.accounts.account_state_b.to_account_info().data_is_empty() {
            return err!(ErrorCode::AccountMissing);
        }
        require_keys_eq!(
            *ctx.accounts.account_state_a.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        require_keys_eq!(
            *ctx.accounts.account_state_b.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        let mut st_a = AccountState::try_deserialize(
            &mut &ctx.accounts.account_state_a.to_account_info().data.borrow()[..],
        )?;
        let mut st_b = AccountState::try_deserialize(
            &mut &ctx.accounts.account_state_b.to_account_info().data.borrow()[..],
        )?;
        require!(st_a.version == 2, ErrorCode::BadVersion);
        require!(st_b.version == 2, ErrorCode::BadVersion);
        require!(st_a.wallet == escrow.player_a, ErrorCode::WalletMismatch);
        require!(st_b.wallet == escrow.player_b, ErrorCode::WalletMismatch);

        let stake = escrow.stake;
        require!(st_a.reserved >= stake, ErrorCode::StateBalanceUnderflow);
        require!(st_b.reserved >= stake, ErrorCode::StateBalanceUnderflow);

        // Freeze blocks only outgoing payouts (withdraw and exit). A consent
        // cancellation returns reserved funds to available and is not blocked.

        // checked transitions
        let new_reserved_a = st_a.reserved.checked_sub(stake).ok_or(ErrorCode::MathOverflow)?;
        let new_available_a = st_a.available.checked_add(stake).ok_or(ErrorCode::MathOverflow)?;
        let new_seq_a = st_a.seq.checked_add(1).ok_or(ErrorCode::MathOverflow)?;
        let new_reserved_b = st_b.reserved.checked_sub(stake).ok_or(ErrorCode::MathOverflow)?;
        let new_available_b = st_b.available.checked_add(stake).ok_or(ErrorCode::MathOverflow)?;
        let new_seq_b = st_b.seq.checked_add(1).ok_or(ErrorCode::MathOverflow)?;

        st_a.reserved = new_reserved_a;
        st_a.available = new_available_a;
        st_a.seq = new_seq_a;
        write_account(&ctx.accounts.account_state_a, AccountState::DISCRIMINATOR, &st_a)?;

        st_b.reserved = new_reserved_b;
        st_b.available = new_available_b;
        st_b.seq = new_seq_b;
        write_account(&ctx.accounts.account_state_b, AccountState::DISCRIMINATOR, &st_b)?;

        escrow.status = 2;
        escrow.reserved_a = 0;
        escrow.reserved_b = 0;
        escrow.closed_at = now_ts;
        write_account(&ctx.accounts.match_escrow, MatchEscrow::DISCRIMINATOR, &escrow)?;

        let clock = Clock::get()?;
        emit!(MatchCancelled {
            match_id: escrow.match_id,
            player_a: escrow.player_a,
            player_b: escrow.player_b,
            stake,
            slot: clock.slot,
            ts: clock.unix_timestamp,
        });

        Ok(())
    }

    pub fn request_cancel_match(ctx: Context<RequestCancelMatch>, match_id: [u8; 32]) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;

        let (escrow_pda, _) = Pubkey::find_program_address(&[b"match_escrow", match_id.as_slice()], &crate::ID);
        require_keys_eq!(escrow_pda, ctx.accounts.match_escrow.key(), ErrorCode::InvalidPda);

        if ctx.accounts.match_escrow.to_account_info().data_is_empty() {
            return err!(ErrorCode::AccountMissing);
        }
        require_keys_eq!(
            *ctx.accounts.match_escrow.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        let escrow = MatchEscrow::try_deserialize(
            &mut &ctx.accounts.match_escrow.to_account_info().data.borrow()[..],
        )?;
        require!(escrow.version == 1, ErrorCode::BadVersion);
        require!(escrow.match_id == match_id, ErrorCode::MatchSettlementMismatch);
        require!(escrow.status == 0, ErrorCode::MatchStateInvalid);
        require!(match_id != [0u8; 32], ErrorCode::BadId);

        // minimum match age: 24 hours
        require!(
            now_ts - escrow.created_at >= 86400,
            ErrorCode::CancelNotEligible
        );

        // requester must be a participant
        let requester = ctx.accounts.requester.key();
        require!(
            requester == escrow.player_a || requester == escrow.player_b,
            ErrorCode::WalletMismatch
        );

        // cancellation request PDA must not exist
        require!(
            ctx.accounts.cancel_request.to_account_info().data_is_empty(),
            ErrorCode::CancelRequestExists
        );

        let (pda, bump) = Pubkey::find_program_address(
            &[b"match_cancel", match_id.as_slice()],
            &crate::ID,
        );
        require_keys_eq!(pda, ctx.accounts.cancel_request.key(), ErrorCode::InvalidPda);

        create_pda_prefund_safe(
            &ctx.accounts.payer,
            &ctx.accounts.cancel_request,
            8 + MatchCancellation::SIZE,
            &[b"match_cancel", match_id.as_slice()],
            bump,
            &ctx.accounts.system_program,
        )?;

        let challenge_deadline = now_ts.checked_add(604800).ok_or(ErrorCode::MathOverflow)?;
        let req = MatchCancellation {
            version: 1,
            bump,
            match_id,
            requester,
            requested_at: now_ts,
            challenge_deadline,
            disputed: 0,
        };
        write_account(&ctx.accounts.cancel_request, MatchCancellation::DISCRIMINATOR, &req)?;

        let clock = Clock::get()?;
        emit!(CancelRequested {
            match_id,
            requester,
            challenge_deadline,
            slot: clock.slot,
            ts: clock.unix_timestamp,
        });

        Ok(())
    }

    pub fn dispute_cancel_match(ctx: Context<DisputeCancelMatch>, match_id: [u8; 32]) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;

        let (escrow_pda, _) = Pubkey::find_program_address(&[b"match_escrow", match_id.as_slice()], &crate::ID);
        require_keys_eq!(escrow_pda, ctx.accounts.match_escrow.key(), ErrorCode::InvalidPda);

        if ctx.accounts.match_escrow.to_account_info().data_is_empty() {
            return err!(ErrorCode::AccountMissing);
        }
        require_keys_eq!(
            *ctx.accounts.match_escrow.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );

        let (cancel_pda, _) = Pubkey::find_program_address(&[b"match_cancel", match_id.as_slice()], &crate::ID);
        require_keys_eq!(cancel_pda, ctx.accounts.cancel_request.key(), ErrorCode::InvalidPda);
        let escrow = MatchEscrow::try_deserialize(
            &mut &ctx.accounts.match_escrow.to_account_info().data.borrow()[..],
        )?;
        require!(escrow.version == 1, ErrorCode::BadVersion);
        require!(escrow.match_id == match_id, ErrorCode::MatchSettlementMismatch);
        require!(escrow.status == 0, ErrorCode::MatchStateInvalid);

        if ctx.accounts.cancel_request.to_account_info().data_is_empty() {
            return err!(ErrorCode::CancelRequestMissing);
        }
        require_keys_eq!(
            *ctx.accounts.cancel_request.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        let mut req = MatchCancellation::try_deserialize(
            &mut &ctx.accounts.cancel_request.to_account_info().data.borrow()[..],
        )?;
        require!(req.version == 1, ErrorCode::BadVersion);
        require!(req.match_id == match_id, ErrorCode::MatchSettlementMismatch);
        require!(req.disputed == 0, ErrorCode::CancelDisputed);
        require!(now_ts < req.challenge_deadline, ErrorCode::CancelWindowActive);

        let challenger = ctx.accounts.challenger.key();
        // must be the other participant
        let other = if req.requester == escrow.player_a {
            escrow.player_b
        } else if req.requester == escrow.player_b {
            escrow.player_a
        } else {
            return err!(ErrorCode::CancelChallengerMismatch);
        };
        require_keys_eq!(challenger, other, ErrorCode::CancelChallengerMismatch);

        req.disputed = 1;
        write_account(&ctx.accounts.cancel_request, MatchCancellation::DISCRIMINATOR, &req)?;

        let clock = Clock::get()?;
        emit!(CancelDisputed {
            match_id,
            challenger,
            slot: clock.slot,
            ts: clock.unix_timestamp,
        });

        Ok(())
    }

    pub fn finalize_cancel_match(ctx: Context<FinalizeCancelMatch>, match_id: [u8; 32]) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let program_id = crate::ID;

        let (escrow_pda, _) = Pubkey::find_program_address(&[b"match_escrow", match_id.as_slice()], &crate::ID);
        require_keys_eq!(escrow_pda, ctx.accounts.match_escrow.key(), ErrorCode::InvalidPda);

        let (cancel_pda, _) = Pubkey::find_program_address(&[b"match_cancel", match_id.as_slice()], &crate::ID);
        require_keys_eq!(cancel_pda, ctx.accounts.cancel_request.key(), ErrorCode::InvalidPda);

        if ctx.accounts.match_escrow.to_account_info().data_is_empty() {
            return err!(ErrorCode::AccountMissing);
        }
        require_keys_eq!(
            *ctx.accounts.match_escrow.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        let mut escrow = MatchEscrow::try_deserialize(
            &mut &ctx.accounts.match_escrow.to_account_info().data.borrow()[..],
        )?;
        require!(escrow.version == 1, ErrorCode::BadVersion);
        require!(escrow.match_id == match_id, ErrorCode::MatchSettlementMismatch);
        require!(escrow.status == 0, ErrorCode::MatchStateInvalid);

        if ctx.accounts.cancel_request.to_account_info().data_is_empty() {
            return err!(ErrorCode::CancelRequestMissing);
        }
        require_keys_eq!(
            *ctx.accounts.cancel_request.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        let req = MatchCancellation::try_deserialize(
            &mut &ctx.accounts.cancel_request.to_account_info().data.borrow()[..],
        )?;
        require!(req.version == 1, ErrorCode::BadVersion);
        require!(req.match_id == match_id, ErrorCode::MatchSettlementMismatch);
        require!(req.disputed == 0, ErrorCode::CancelDisputed);
        require!(now_ts >= req.challenge_deadline, ErrorCode::CancelWindowActive);

        // account states
        let (as_a_pda, _) = Pubkey::find_program_address(&[b"account", escrow.player_a.as_ref()], &program_id);
        require_keys_eq!(as_a_pda, ctx.accounts.account_state_a.key(), ErrorCode::InvalidPda);
        let (as_b_pda, _) = Pubkey::find_program_address(&[b"account", escrow.player_b.as_ref()], &program_id);
        require_keys_eq!(as_b_pda, ctx.accounts.account_state_b.key(), ErrorCode::InvalidPda);

        if ctx.accounts.account_state_a.to_account_info().data_is_empty() {
            return err!(ErrorCode::AccountMissing);
        }
        if ctx.accounts.account_state_b.to_account_info().data_is_empty() {
            return err!(ErrorCode::AccountMissing);
        }
        require_keys_eq!(
            *ctx.accounts.account_state_a.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        require_keys_eq!(
            *ctx.accounts.account_state_b.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        let mut st_a = AccountState::try_deserialize(
            &mut &ctx.accounts.account_state_a.to_account_info().data.borrow()[..],
        )?;
        let mut st_b = AccountState::try_deserialize(
            &mut &ctx.accounts.account_state_b.to_account_info().data.borrow()[..],
        )?;
        require!(st_a.version == 2, ErrorCode::BadVersion);
        require!(st_b.version == 2, ErrorCode::BadVersion);
        require!(st_a.wallet == escrow.player_a, ErrorCode::WalletMismatch);
        require!(st_b.wallet == escrow.player_b, ErrorCode::WalletMismatch);

        let stake = escrow.stake;
        require!(st_a.reserved >= stake, ErrorCode::StateBalanceUnderflow);
        require!(st_b.reserved >= stake, ErrorCode::StateBalanceUnderflow);

        // Freeze blocks only outgoing payouts (withdraw and exit). Finalizing a
        // cancellation returns reserved funds to available and is not blocked.

        let new_reserved_a = st_a.reserved.checked_sub(stake).ok_or(ErrorCode::MathOverflow)?;
        let new_available_a = st_a.available.checked_add(stake).ok_or(ErrorCode::MathOverflow)?;
        let new_seq_a = st_a.seq.checked_add(1).ok_or(ErrorCode::MathOverflow)?;
        let new_reserved_b = st_b.reserved.checked_sub(stake).ok_or(ErrorCode::MathOverflow)?;
        let new_available_b = st_b.available.checked_add(stake).ok_or(ErrorCode::MathOverflow)?;
        let new_seq_b = st_b.seq.checked_add(1).ok_or(ErrorCode::MathOverflow)?;

        st_a.reserved = new_reserved_a;
        st_a.available = new_available_a;
        st_a.seq = new_seq_a;
        write_account(&ctx.accounts.account_state_a, AccountState::DISCRIMINATOR, &st_a)?;

        st_b.reserved = new_reserved_b;
        st_b.available = new_available_b;
        st_b.seq = new_seq_b;
        write_account(&ctx.accounts.account_state_b, AccountState::DISCRIMINATOR, &st_b)?;

        escrow.status = 2;
        escrow.reserved_a = 0;
        escrow.reserved_b = 0;
        escrow.closed_at = now_ts;
        write_account(&ctx.accounts.match_escrow, MatchEscrow::DISCRIMINATOR, &escrow)?;

        let clock = Clock::get()?;
        emit!(MatchCancelled {
            match_id: escrow.match_id,
            player_a: escrow.player_a,
            player_b: escrow.player_b,
            stake,
            slot: clock.slot,
            ts: clock.unix_timestamp,
        });

        Ok(())
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        let config = &ctx.accounts.config;
        let wallet = ctx.accounts.wallet.key();
        let now_slot = Clock::get()?.slot;
        let now_ts = Clock::get()?.unix_timestamp;

        // paused check (E15)
        require!(!config.paused, ErrorCode::Paused);
        // amount (E16)
        require!(amount > 0, ErrorCode::BadAmount);

        // token program (E10)
        require_keys_eq!(
            ctx.accounts.token_program.key(),
            config.token_program,
            ErrorCode::InvalidTokenProgram
        );

        // vault (E11)
        require_keys_eq!(ctx.accounts.vault.key(), config.vault, ErrorCode::BadVault);
        require!(ctx.accounts.vault.mint == config.mint, ErrorCode::BadMint);
        require_keys_eq!(
            ctx.accounts.vault.owner,
            config.vault_authority,
            ErrorCode::BadVault
        );

        // vault authority PDA: canonical seeds + stored pubkey (E03/E11)
        let (va_pda, _va_bump) =
            Pubkey::find_program_address(&[b"vault_authority"], ctx.program_id);
        require_keys_eq!(
            va_pda,
            ctx.accounts.vault_authority.key(),
            ErrorCode::InvalidPda
        );
        require_keys_eq!(va_pda, config.vault_authority, ErrorCode::BadVault);

        // mint (E09)
        require_keys_eq!(ctx.accounts.mint.key(), config.mint, ErrorCode::BadMint);
        require!(
            ctx.accounts.mint.decimals == config.decimals,
            ErrorCode::BadMint
        );

        // source token account (E09/E12)
        require!(ctx.accounts.source.mint == config.mint, ErrorCode::BadMint);
        require_keys_eq!(ctx.accounts.source.owner, wallet, ErrorCode::BadDestination);

        // AccountState PDA (E03/E67)
        let (account_pda, account_bump) =
            Pubkey::find_program_address(&[b"account", wallet.as_ref()], ctx.program_id);
        require_keys_eq!(
            account_pda,
            ctx.accounts.account_state.key(),
            ErrorCode::InvalidPda
        );

        // Load existing state if present.
        let existing_state: Option<AccountState> =
            if ctx.accounts.account_state.to_account_info().data_is_empty() {
                None
            } else {
                require_keys_eq!(
                    *ctx.accounts.account_state.to_account_info().owner,
                    crate::ID,
                    ErrorCode::InvalidPda
                );
                let st = AccountState::try_deserialize(
                    &mut &ctx.accounts.account_state.to_account_info().data.borrow()[..],
                )?;
                require!(st.version == 2, ErrorCode::BadVersion);
                require!(st.wallet == wallet, ErrorCode::WalletMismatch);
                Some(st)
            };

        // checked addition (E03/E22)
        let new_available = (existing_state.as_ref().map(|s| s.available).unwrap_or(0))
            .checked_add(amount)
            .ok_or(ErrorCode::MathOverflow)?;
        let new_reserved = existing_state.as_ref().map(|s| s.reserved).unwrap_or(0);
        let new_seq = existing_state
            .as_ref()
            .map(|s| s.seq)
            .unwrap_or(0)
            .checked_add(1)
            .ok_or(ErrorCode::MathOverflow)?;

        // Create AccountState if absent (prefund-safe).
        if existing_state.is_none() {
            create_pda_prefund_safe(
                &ctx.accounts.wallet,
                &ctx.accounts.account_state,
                8 + AccountState::SIZE,
                &[b"account", wallet.as_ref()],
                account_bump,
                &ctx.accounts.system_program,
            )?;
        }

        // Write authoritative state before the token transfer.
        let mut st = match existing_state {
            Some(s) => s,
            None => AccountState {
                version: 2,
                bump: account_bump,
                wallet,
                seq: 0,
                available: 0,
                reserved: 0,
                freeze_kind: 0,
                reason_code: 0,
                frozen_by: Pubkey::default(),
                evidence_hash: [0u8; 32],
                applied_slot: 0,
                applied_at: 0,
                frozen_until: 0,
                order_end: 0,
                basis_doc_hash: [0u8; 32],
                r5_market: 0,
                dispute_id: [0u8; 32],
                last_freeze_end: 0,
                last_risk_freeze_by: Pubkey::default(),
                risk_window_start: 0,
                risk_total_secs: 0,
                risk_freeze_count: 0,
            },
        };
        st.version = 2;
        st.bump = account_bump;
        st.wallet = wallet;
        st.seq = new_seq;
        st.available = new_available;
        st.reserved = new_reserved;
        // transfer_checked first (E66 on failure) so a failed transfer leaves
        // AccountState unchanged (atomic deposit).
        let cpi_accounts = TransferChecked {
            from: ctx.accounts.source.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            to: ctx.accounts.vault.to_account_info(),
            authority: ctx.accounts.wallet.to_account_info(),
        };
        let cpi_ctx = CpiContext::new(ctx.accounts.token_program.to_account_info(), cpi_accounts);
        token::transfer_checked(cpi_ctx, amount, config.decimals)
            .map_err(|_| ErrorCode::TokenTransferFailed)?;

        write_account(
            &ctx.accounts.account_state,
            AccountState::DISCRIMINATOR,
            &st,
        )?;

        // event after successful transfer
        let clock = Clock::get()?;
        emit!(DepositEvent {
            wallet,
            amount,
            new_seq,
            new_available,
            new_reserved,
            slot: clock.slot,
            ts: clock.unix_timestamp,
        });

        Ok(())
    }

    pub fn pause(ctx: Context<Pause>) -> Result<()> {
        let config = &ctx.accounts.config;
        // Reject unconfigured role keys defensively.
        require!(config.guardian != Pubkey::default(), ErrorCode::BadGuardian);
        for a in config.admin_keys.iter() {
            require!(*a != Pubkey::default(), ErrorCode::BadAdmins);
        }
        // Count distinct actual transaction signers matching configured roles.
        // Pause succeeds if the Guardian signs alone, or >=3 distinct Admins sign.
        let mut guardian_present = false;
        let mut admin_signers: Vec<Pubkey> = Vec::new();
        for acc in ctx.remaining_accounts.iter() {
            if !acc.is_signer {
                continue;
            }
            let pk = acc.key();
            if pk == config.guardian {
                guardian_present = true;
            } else if config.admin_keys.contains(&pk) && !admin_signers.contains(&pk) {
                admin_signers.push(pk);
            }
            // All other signers (financial, legal, arbitrary) are ignored.
        }
        let authorized = guardian_present || admin_signers.len() >= 3;
        require!(authorized, ErrorCode::Unauthorized);

        let config = &mut ctx.accounts.config;
        config.paused = true;
        let clock = Clock::get()?;
        emit!(Paused {
            slot: clock.slot,
            ts: clock.unix_timestamp,
        });
        Ok(())
    }

    pub fn unpause(ctx: Context<Unpause>) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(config.guardian != Pubkey::default(), ErrorCode::BadGuardian);
        for a in config.admin_keys.iter() {
            require!(*a != Pubkey::default(), ErrorCode::BadAdmins);
        }
        // Unpause requires >=3 distinct configured Admin signers.
        // Guardian, financial signers, legal reviewer and arbitrary signers
        // never count, even if present as transaction signers.
        let mut admin_signers: Vec<Pubkey> = Vec::new();
        for acc in ctx.remaining_accounts.iter() {
            if !acc.is_signer {
                continue;
            }
            let pk = acc.key();
            if config.admin_keys.contains(&pk) && !admin_signers.contains(&pk) {
                admin_signers.push(pk);
            }
        }
        require!(admin_signers.len() >= 3, ErrorCode::Unauthorized);

        let config = &mut ctx.accounts.config;
        config.paused = false;
        let clock = Clock::get()?;
        emit!(Unpaused {
            slot: clock.slot,
            ts: clock.unix_timestamp,
        });
        Ok(())
    }

    // TEST-ONLY helper: populate previous_signers / previous_valid_until_ts so
    // the withdraw previous-signer path can be exercised. Requires two current
    // threshold signers. Compiled only with the non-default `test-instructions`
    // feature; absent from production builds.
    #[cfg(feature = "test-instructions")]
    pub fn set_previous_signers_test(
        ctx: Context<SetPreviousSignersTest>,
        previous: [Pubkey; 3],
        valid_until_ts: i64,
    ) -> Result<()> {
        require!(
            ctx.accounts
                .config
                .signers
                .contains(&ctx.accounts.authority1.key()),
            ErrorCode::Unauthorized
        );
        require!(
            ctx.accounts
                .config
                .signers
                .contains(&ctx.accounts.authority2.key()),
            ErrorCode::Unauthorized
        );
        require!(
            ctx.accounts.authority1.key() != ctx.accounts.authority2.key(),
            ErrorCode::BadSigners
        );
        let config = &mut ctx.accounts.config;
        config.previous_signers = previous;
        config.previous_valid_until_ts = valid_until_ts;
        Ok(())
    }

    #[cfg(feature = "test-instructions")]
    pub fn set_exit_mode_test(ctx: Context<SetExitModeTest>, enabled: bool) -> Result<()> {
        require!(
            ctx.accounts
                .config
                .signers
                .contains(&ctx.accounts.authority.key()),
            ErrorCode::Unauthorized
        );
        let config = &mut ctx.accounts.config;
        config.exit_mode = enabled;
        Ok(())
    }

    // TEST-ONLY helper: set one AccountState.reserved field so the
    // insufficient-reserved settlement path can be exercised with an otherwise
    // valid receipt and valid signer authorization. Requires two current
    // threshold signers. Compiled only with the non-default `test-instructions`
    // feature; absent from production builds.
    #[cfg(feature = "test-instructions")]
    pub fn set_account_reserved_test(
        ctx: Context<SetAccountReservedTest>,
        reserved: u64,
    ) -> Result<()> {
        require!(
            ctx.accounts
                .config
                .signers
                .contains(&ctx.accounts.authority1.key())
                && ctx
                    .accounts
                    .config
                    .signers
                    .contains(&ctx.accounts.authority2.key()),
            ErrorCode::Unauthorized
        );
        require!(
            ctx.accounts.authority1.key() != ctx.accounts.authority2.key(),
            ErrorCode::BadSigners
        );
        require_keys_eq!(
            *ctx.accounts.account_state.to_account_info().owner,
            crate::ID,
            ErrorCode::InvalidPda
        );
        let mut st = AccountState::try_deserialize(
            &mut &ctx.accounts.account_state.to_account_info().data.borrow()[..],
        )?;
        require!(st.version == 2, ErrorCode::BadVersion);
        let (pda, _) =
            Pubkey::find_program_address(&[b"account", st.wallet.as_ref()], ctx.program_id);
        require_keys_eq!(pda, ctx.accounts.account_state.key(), ErrorCode::InvalidPda);
        st.reserved = reserved;
        write_account(
            &ctx.accounts.account_state,
            AccountState::DISCRIMINATOR,
            &st,
        )?;
        Ok(())
    }

    pub fn open_dispute(
        ctx: Context<OpenDispute>,
        dispute_id: [u8; 32],
    ) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        let wallet = ctx.accounts.wallet.key();

        require!(dispute_id != [0u8; 32], ErrorCode::DisputeInvalid);

        let (expected_pda, bump) = dispute_pda(wallet, dispute_id);
        require_keys_eq!(
            expected_pda,
            ctx.accounts.dispute.key(),
            ErrorCode::InvalidPda
        );

        let target_info = ctx.accounts.dispute.to_account_info();
        require!(
            *target_info.owner == anchor_lang::solana_program::system_program::ID,
            ErrorCode::DisputeInvalid
        );
        require!(target_info.data_is_empty(), ErrorCode::DisputeInvalid);

        let rent = Rent::get()?;
        let required = rent.minimum_balance(8 + Dispute::SIZE);
        let dispute_bytes = dispute_id;
        let bump_arr = [bump];
        let seeds: &[&[u8]] = &[b"dispute", wallet.as_ref(), dispute_bytes.as_slice(), &bump_arr];
        let signer = &[seeds];

        if target_info.lamports() == 0 {
            let ix = system_instruction::create_account(
                &ctx.accounts.payer.key(),
                &ctx.accounts.dispute.key(),
                required,
                (8 + Dispute::SIZE) as u64,
                &crate::ID,
            );
            anchor_lang::solana_program::program::invoke_signed(
                &ix,
                &[
                    ctx.accounts.payer.to_account_info(),
                    target_info.clone(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                signer,
            )?;
        } else {
            let topup = required.saturating_sub(target_info.lamports());
            if topup > 0 {
                let ix = system_instruction::transfer(
                    &ctx.accounts.payer.key(),
                    &ctx.accounts.dispute.key(),
                    topup,
                );
                anchor_lang::solana_program::program::invoke(
                    &ix,
                    &[
                        ctx.accounts.payer.to_account_info(),
                        target_info.clone(),
                        ctx.accounts.system_program.to_account_info(),
                    ],
                )?;
            }
            let ix = system_instruction::allocate(
                &ctx.accounts.dispute.key(),
                (8 + Dispute::SIZE) as u64,
            );
            anchor_lang::solana_program::program::invoke_signed(
                &ix,
                &[
                    target_info.clone(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                signer,
            )?;
            let ix = system_instruction::assign(&ctx.accounts.dispute.key(), &crate::ID);
            anchor_lang::solana_program::program::invoke_signed(
                &ix,
                &[
                    target_info.clone(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                signer,
            )?;
        }

        let dispute = Dispute::new_open(wallet, dispute_id, bump, now_ts);
        write_account(&ctx.accounts.dispute, Dispute::DISCRIMINATOR, &dispute)?;

        emit!(DisputeOpened {
            wallet,
            dispute_id,
            slot: now_slot,
            ts: now_ts,
        });

        Ok(())
    }

    pub fn close_dispute(ctx: Context<CloseDispute>) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        let wallet = ctx.accounts.wallet.key();

        let dispute_info = ctx.accounts.dispute.to_account_info();
        require!(*dispute_info.owner == crate::ID, ErrorCode::DisputeInvalid);
        require!(!dispute_info.data_is_empty(), ErrorCode::DisputeInvalid);

        let mut dispute: Dispute = Dispute::try_deserialize(&mut &dispute_info.data.borrow()[..])
            .map_err(|_| ErrorCode::DisputeInvalid)?;
        require!(dispute.version == 1, ErrorCode::BadVersion);
        require_keys_eq!(dispute.wallet, wallet, ErrorCode::DisputeInvalid);

        let (expected_pda, canonical_bump) = dispute_pda(dispute.wallet, dispute.dispute_id);
        require_keys_eq!(expected_pda, ctx.accounts.dispute.key(), ErrorCode::DisputeInvalid);
        require!(dispute.bump == canonical_bump, ErrorCode::DisputeInvalid);
        require!(dispute.status == 1 || dispute.status == 2, ErrorCode::DisputeInvalid);
        require!(dispute.status == 1, ErrorCode::DisputeNotOpen);

        dispute.status = 2;
        dispute.closed_at = now_ts;
        write_account(&ctx.accounts.dispute, Dispute::DISCRIMINATOR, &dispute)?;

        emit!(DisputeClosed {
            wallet,
            dispute_id: dispute.dispute_id,
            slot: now_slot,
            ts: now_ts,
        });

        Ok(())
    }

    pub fn freeze(
        ctx: Context<Freeze>,
        reason_code: u8,
        evidence_hash: [u8; 32],
        duration_secs: u64,
        dispute_id: [u8; 32],
        r5_market: u16,
        basis_doc_hash: [u8; 32],
        order_end_ts: i64,
    ) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;

        let config = &ctx.accounts.config;
        let (expected_config_pda, _) =
            Pubkey::find_program_address(&[b"config"], ctx.program_id);
        require_keys_eq!(
            expected_config_pda,
            ctx.accounts.config.key(),
            ErrorCode::InvalidPda
        );
        require!(config.version == 2, ErrorCode::BadVersion);
        require!(config.guardian != Pubkey::default(), ErrorCode::BadGuardian);
        for a in config.admin_keys.iter() {
            require!(*a != Pubkey::default(), ErrorCode::BadAdmins);
        }

        // common checks
        require!(reason_code >= 1 && reason_code <= 5, ErrorCode::FreezeCodeInvalid);
        require!(evidence_hash != [0u8; 32], ErrorCode::EvidenceInvalid);

        let wallet = ctx.accounts.wallet.key();

        let (expected_state_pda, state_bump) = freeze_pda(wallet);
        require_keys_eq!(expected_state_pda, ctx.accounts.freeze_state.key(), ErrorCode::InvalidPda);

        let (expected_evidence_pda, evidence_bump) = freeze_evidence_pda(wallet, evidence_hash);
        require_keys_eq!(expected_evidence_pda, ctx.accounts.freeze_evidence.key(), ErrorCode::InvalidPda);

        // Evidence PDA must be unused (E48). A system-owned, empty account is
        // an uninitialized prefunded PDA and is allowed.
        let evidence_info = ctx.accounts.freeze_evidence.to_account_info();
        require!(
            *evidence_info.owner == anchor_lang::solana_program::system_program::ID,
            ErrorCode::EvidenceInvalid
        );
        require!(evidence_info.data_is_empty(), ErrorCode::EvidenceInvalid);

        // Load or initialize freeze state. Only a system-owned, empty account
        // is an uninitialized prefunded PDA. A program account must deserialize
        // as FreezeState; malformed data keeps the native Anchor
        // deserialization error. A wrong owner returns E02.
        let freeze_info = ctx.accounts.freeze_state.to_account_info();
        let freeze_owner = *freeze_info.owner;
        let state_was_empty =
            freeze_owner == anchor_lang::solana_program::system_program::ID
                && freeze_info.data_is_empty();
        let mut state: FreezeState = if state_was_empty {
            // defer on-chain creation until all validations pass
            FreezeState::new(wallet, state_bump)
        } else {
            require_keys_eq!(freeze_owner, crate::ID, ErrorCode::InvalidOwner);
            let mut st: FreezeState =
                FreezeState::try_deserialize(&mut &freeze_info.data.borrow()[..])?;
            require!(st.version == 1, ErrorCode::BadVersion);
            require_keys_eq!(st.wallet, wallet, ErrorCode::WalletMismatch);
            require!(st.bump == state_bump, ErrorCode::InvalidPda);
            st
        };

        // collect applicants from remaining accounts
        let mut applicants: Vec<Pubkey> = Vec::new();
        for acc in ctx.remaining_accounts.iter() {
            if !acc.is_signer {
                continue;
            }
            let pk = acc.key();
            if applicants.contains(&pk) {
                continue;
            }
            let is_current_signer = config.signers.contains(&pk);
            let is_previous_signer = config.previous_valid_until_ts > 0
                && now_ts < config.previous_valid_until_ts
                && config.previous_signers.contains(&pk);
            if is_current_signer || is_previous_signer || pk == config.guardian {
                applicants.push(pk);
            }
        }

        let risk_active = state.freeze_kind == 1 && now_ts < state.frozen_until_ts;
        let r5_active = state.freeze_kind == 2
            && (state.order_end_ts == 0 || now_ts < state.order_end_ts);

        let is_r5 = reason_code == 5;

        if !is_r5 {
            // R1-R4
            require!(reason_code >= 1 && reason_code <= 4, ErrorCode::FreezeCodeInvalid);
            require!(duration_secs >= 1 && duration_secs <= RISK_MAX_HOLD_SECS, ErrorCode::FreezeDurationInvalid);
            require!(r5_market == 0, ErrorCode::R5OrderInvalid);
            require!(basis_doc_hash == [0u8; 32], ErrorCode::R5OrderInvalid);
            require!(order_end_ts == 0, ErrorCode::R5OrderInvalid);
            require!(!r5_active, ErrorCode::LegalHoldActive);

            let risk_applicants: Vec<Pubkey> = applicants
                .iter()
                .filter(|pk| {
                    config.signers.contains(pk)
                        || (config.previous_valid_until_ts > 0
                            && now_ts < config.previous_valid_until_ts
                            && config.previous_signers.contains(pk))
                })
                .cloned()
                .collect();

            let first = state.risk_freeze_count == 0;
            if first {
                require!(!risk_active, ErrorCode::FreezeActive);
                require!(risk_applicants.len() == 1, ErrorCode::BadSigners);
                require!(dispute_id == [0u8; 32], ErrorCode::DisputeInvalid);
            } else {
                // 1. previous freeze state and expiry (E51)
                require!(now_ts >= state.last_freeze_end_ts, ErrorCode::RiskRenewalBlocked);
                // An active risk hold cannot coexist with an expired
                // last_freeze_end_ts for state written by this program. Keep
                // E49 for that inconsistent-state case only.
                require!(!risk_active, ErrorCode::FreezeActive);
                // 2. dispute structural identity and wallet binding (E60)
                require!(dispute_id != [0u8; 32], ErrorCode::DisputeInvalid);
                let dispute_acc = ctx.accounts.dispute.as_ref().ok_or(ErrorCode::DisputeInvalid)?;
                let dispute_info = dispute_acc.to_account_info();
                require_keys_eq!(*dispute_info.owner, crate::ID, ErrorCode::DisputeInvalid);
                require!(!dispute_info.data_is_empty(), ErrorCode::DisputeInvalid);
                let dispute: Dispute = Dispute::try_deserialize(&mut &dispute_info.data.borrow()[..])
                    .map_err(|_| ErrorCode::DisputeInvalid)?;
                // Unsupported dispute layout version is E01 (INVALID_VERSION).
                require!(dispute.version == 1, ErrorCode::BadVersion);
                require_keys_eq!(dispute.wallet, wallet, ErrorCode::DisputeInvalid);
                let (exp_pda, canon_bump) = dispute_pda(dispute.wallet, dispute.dispute_id);
                require_keys_eq!(exp_pda, dispute_acc.key(), ErrorCode::DisputeInvalid);
                require!(dispute.bump == canon_bump, ErrorCode::DisputeInvalid);
                require!(dispute.dispute_id == dispute_id, ErrorCode::DisputeInvalid);
                // A status outside {open, closed} is structurally invalid (E60).
                require!(dispute.status == 1 || dispute.status == 2, ErrorCode::DisputeInvalid);
                // 3. dispute OPEN status (E61)
                require!(dispute.status == 1, ErrorCode::DisputeNotOpen);
                // 4. renewal signer-set policy (E51)
                require!(risk_applicants.len() == 2, ErrorCode::RiskRenewalBlocked);
                require!(risk_applicants[0] != risk_applicants[1], ErrorCode::RiskRenewalBlocked);
                // both signers must belong to one valid active signer set;
                // mixed current/previous sets are rejected.
                let all_current = risk_applicants
                    .iter()
                    .all(|pk| config.signers.contains(pk));
                let previous_active = config.previous_valid_until_ts > 0
                    && now_ts < config.previous_valid_until_ts;
                let all_previous = previous_active
                    && risk_applicants
                        .iter()
                        .all(|pk| config.previous_signers.contains(pk));
                require!(all_current || all_previous, ErrorCode::RiskRenewalBlocked);
                // 5. previous-applicant rule (E51), preserved literally from
                // the spec: at least one signer differs from the last risk
                // applicant. With two distinct signers at least one always
                // differs from a single key, so this check adds no restriction
                // beyond distinctness. It is kept as documented.
                require!(
                    risk_applicants[0] != state.last_risk_freeze_by
                        || risk_applicants[1] != state.last_risk_freeze_by,
                    ErrorCode::RiskRenewalBlocked
                );
            }

            // normalize window
            if state.risk_window_start_ts == 0
                || now_ts >= state.risk_window_start_ts.checked_add(RISK_WINDOW_SECS as i64).ok_or(ErrorCode::MathOverflow)?
            {
                state.risk_window_start_ts = now_ts;
                state.risk_total_secs = 0;
            }
            let new_total = state
                .risk_total_secs
                .checked_add(duration_secs)
                .ok_or(ErrorCode::MathOverflow)?;
            require!(new_total <= RISK_MAX_TOTAL_SECS, ErrorCode::RiskCapExceeded);

            // update
            state.risk_total_secs = new_total;
            state.risk_freeze_count = state.risk_freeze_count.checked_add(1).ok_or(ErrorCode::MathOverflow)?;
            state.last_risk_freeze_by = risk_applicants[0];
            state.last_freeze_end_ts = now_ts.checked_add(duration_secs as i64).ok_or(ErrorCode::MathOverflow)?;
            state.freeze_kind = 1;
            state.reason_code = reason_code;
            state.evidence_hash = evidence_hash;
            state.frozen_by = risk_applicants[0];
            state.applied_slot = now_slot;
            state.applied_at_ts = now_ts;
            state.frozen_until_ts = now_ts.checked_add(duration_secs as i64).ok_or(ErrorCode::MathOverflow)?;
            state.dispute_id = dispute_id;
            state.order_end_ts = 0;
            state.basis_doc_hash = [0u8; 32];
            state.r5_market = 0;
        } else {
            // R5
            require!(duration_secs == 0, ErrorCode::FreezeDurationInvalid);
            require!(dispute_id == [0u8; 32], ErrorCode::DisputeInvalid);
            require!(r5_market != 0, ErrorCode::R5OrderInvalid);
            require!(basis_doc_hash != [0u8; 32], ErrorCode::R5OrderInvalid);
            require!(order_end_ts == 0 || order_end_ts > now_ts, ErrorCode::R5OrderInvalid);

            // applicant: active signer or guardian
            let r5_applicants: Vec<Pubkey> = applicants.clone();
            require!(r5_applicants.len() == 1, ErrorCode::BadSigners);

            // cannot shorten active R5
            if r5_active {
                if state.order_end_ts == 0 {
                    require!(order_end_ts == 0, ErrorCode::R5CannotShorten);
                } else {
                    require!(order_end_ts == 0 || order_end_ts >= state.order_end_ts, ErrorCode::R5CannotShorten);
                }
            }

            // if risk hold active, end early
            if risk_active {
                // normalize window
                if state.risk_window_start_ts == 0
                    || now_ts >= state.risk_window_start_ts.checked_add(RISK_WINDOW_SECS as i64).ok_or(ErrorCode::MathOverflow)?
                {
                    state.risk_window_start_ts = now_ts;
                    state.risk_total_secs = 0;
                }
                if now_ts < state.frozen_until_ts {
                    let remaining = state.frozen_until_ts - now_ts;
                    if remaining > 0 {
                        let remaining_u64 = remaining as u64;
                        let deduct = remaining_u64.min(state.risk_total_secs);
                        state.risk_total_secs -= deduct;
                    }
                }
                state.last_freeze_end_ts = now_ts;
            }

            state.freeze_kind = 2;
            state.reason_code = 5;
            state.evidence_hash = evidence_hash;
            state.frozen_by = r5_applicants[0];
            state.applied_slot = now_slot;
            state.applied_at_ts = now_ts;
            state.frozen_until_ts = 0;
            state.order_end_ts = order_end_ts;
            state.basis_doc_hash = basis_doc_hash;
            state.r5_market = r5_market;
            state.dispute_id = [0u8; 32];
        }

        // create evidence account
        let required_ev = Rent::get()?.minimum_balance(8 + FreezeEvidence::SIZE);
        let bump_arr_ev = [evidence_bump];
        let seeds_ev: &[&[u8]] = &[b"freeze_evidence", wallet.as_ref(), evidence_hash.as_slice(), &bump_arr_ev];
        let signer_ev = &[seeds_ev];
        if evidence_info.lamports() == 0 {
            let ix = system_instruction::create_account(
                &ctx.accounts.payer.key(),
                &ctx.accounts.freeze_evidence.key(),
                required_ev,
                (8 + FreezeEvidence::SIZE) as u64,
                &crate::ID,
            );
            anchor_lang::solana_program::program::invoke_signed(
                &ix,
                &[
                    ctx.accounts.payer.to_account_info(),
                    evidence_info.clone(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                signer_ev,
            )?;
        } else {
            let topup = required_ev.saturating_sub(evidence_info.lamports());
            if topup > 0 {
                let ix = system_instruction::transfer(
                    &ctx.accounts.payer.key(),
                    &ctx.accounts.freeze_evidence.key(),
                    topup,
                );
                anchor_lang::solana_program::program::invoke(
                    &ix,
                    &[
                        ctx.accounts.payer.to_account_info(),
                        evidence_info.clone(),
                        ctx.accounts.system_program.to_account_info(),
                    ],
                )?;
            }
            let ix = system_instruction::allocate(
                &ctx.accounts.freeze_evidence.key(),
                (8 + FreezeEvidence::SIZE) as u64,
            );
            anchor_lang::solana_program::program::invoke_signed(
                &ix,
                &[
                    evidence_info.clone(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                signer_ev,
            )?;
            let ix = system_instruction::assign(&ctx.accounts.freeze_evidence.key(), &crate::ID);
            anchor_lang::solana_program::program::invoke_signed(
                &ix,
                &[
                    evidence_info.clone(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                signer_ev,
            )?;
        }

        // create freeze state PDA if it was absent (deferred until all
        // validations have passed, so failed instructions leave no PDA)
        if state_was_empty {
            let rent = Rent::get()?;
            let required = rent.minimum_balance(8 + FreezeState::SIZE);
            let bump_arr = [state_bump];
            let seeds: &[&[u8]] = &[b"freeze", wallet.as_ref(), &bump_arr];
            let signer = &[seeds];
            if freeze_info.lamports() == 0 {
                let ix = system_instruction::create_account(
                    &ctx.accounts.payer.key(),
                    &ctx.accounts.freeze_state.key(),
                    required,
                    (8 + FreezeState::SIZE) as u64,
                    &crate::ID,
                );
                anchor_lang::solana_program::program::invoke_signed(
                    &ix,
                    &[
                        ctx.accounts.payer.to_account_info(),
                        freeze_info.clone(),
                        ctx.accounts.system_program.to_account_info(),
                    ],
                    signer,
                )?;
            } else {
                let topup = required.saturating_sub(freeze_info.lamports());
                if topup > 0 {
                    let ix = system_instruction::transfer(
                        &ctx.accounts.payer.key(),
                        &ctx.accounts.freeze_state.key(),
                        topup,
                    );
                    anchor_lang::solana_program::program::invoke(
                        &ix,
                        &[
                            ctx.accounts.payer.to_account_info(),
                            freeze_info.clone(),
                            ctx.accounts.system_program.to_account_info(),
                        ],
                    )?;
                }
                let ix = system_instruction::allocate(
                    &ctx.accounts.freeze_state.key(),
                    (8 + FreezeState::SIZE) as u64,
                );
                anchor_lang::solana_program::program::invoke_signed(
                    &ix,
                    &[
                        freeze_info.clone(),
                        ctx.accounts.system_program.to_account_info(),
                    ],
                    signer,
                )?;
                let ix = system_instruction::assign(&ctx.accounts.freeze_state.key(), &crate::ID);
                anchor_lang::solana_program::program::invoke_signed(
                    &ix,
                    &[
                        freeze_info.clone(),
                        ctx.accounts.system_program.to_account_info(),
                    ],
                    signer,
                )?;
            }
        }

        // write freeze state
        write_account(&ctx.accounts.freeze_state, FreezeState::DISCRIMINATOR, &state)?;

        // write evidence
        let evidence = FreezeEvidence {
            version: 1,
            bump: evidence_bump,
            wallet,
            evidence_hash,
            reason_code,
            applied_at_ts: now_ts,
        };
        write_account(&ctx.accounts.freeze_evidence, FreezeEvidence::DISCRIMINATOR, &evidence)?;

        emit!(FreezeEvent {
            wallet,
            freeze_kind: state.freeze_kind,
            reason_code: state.reason_code,
            frozen_by: state.frozen_by,
            evidence_hash: state.evidence_hash,
            frozen_until_ts: state.frozen_until_ts,
            order_end_ts: state.order_end_ts,
            slot: now_slot,
            ts: now_ts,
        });

        Ok(())
    }

    // ---------- release instructions (7.10) ----------

    /// Release an R1-R4 risk hold. Any active signer may release. The signer
    /// that applied the hold must supply a non-zero reason hash while the
    /// hold is still active.
    pub fn release_risk(ctx: Context<ReleaseRisk>, reason_hash: [u8; 32]) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        let config = &ctx.accounts.config;
        require!(config.version == 2, ErrorCode::BadVersion);

        let mut st = load_freeze_state_mut(&ctx.accounts.freeze_state)?;
        require!(st.freeze_kind == 1, ErrorCode::NoMatchingHold);

        let signer = ctx.accounts.signer.key();
        let is_current = config.signers.contains(&signer);
        let is_previous = config.previous_valid_until_ts > 0
            && now_ts < config.previous_valid_until_ts
            && config.previous_signers.contains(&signer);
        require!(is_current || is_previous, ErrorCode::Unauthorized);

        let active = now_ts < st.frozen_until_ts;
        if active && signer == st.frozen_by {
            require!(reason_hash != [0u8; 32], ErrorCode::ReleaseReasonRequired);
        }

        if active {
            // normalize the 30-day window
            if st.risk_window_start_ts == 0
                || now_ts
                    >= st
                        .risk_window_start_ts
                        .checked_add(RISK_WINDOW_SECS as i64)
                        .ok_or(ErrorCode::MathOverflow)?
            {
                st.risk_window_start_ts = now_ts;
                st.risk_total_secs = 0;
            }
            let remaining = st.frozen_until_ts - now_ts;
            if remaining > 0 {
                let remaining_u64 = remaining as u64;
                let deduct = remaining_u64.min(st.risk_total_secs);
                st.risk_total_secs -= deduct;
            }
            st.last_freeze_end_ts = now_ts;
        }

        let wallet = st.wallet;
        clear_freeze_fields(&mut st);
        write_account(
            &ctx.accounts.freeze_state,
            FreezeState::DISCRIMINATOR,
            &st,
        )?;

        emit!(ReleaseEvent {
            wallet,
            freeze_kind: 1,
            lift_doc_hash: reason_hash,
            slot: now_slot,
            ts: now_ts,
        });
        Ok(())
    }

    /// Release an R5 legal hold after its order end time has passed. This is
    /// permissionless and only clears the R5 freeze fields.
    pub fn release_r5_auto(ctx: Context<ReleaseR5Auto>) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        require!(ctx.accounts.config.version == 2, ErrorCode::BadVersion);

        let mut st = load_freeze_state_mut(&ctx.accounts.freeze_state)?;
        require!(st.freeze_kind == 2, ErrorCode::NoMatchingHold);
        require!(
            st.order_end_ts != 0 && now_ts >= st.order_end_ts,
            ErrorCode::NoMatchingHold
        );

        let wallet = st.wallet;
        clear_freeze_fields(&mut st);
        write_account(
            &ctx.accounts.freeze_state,
            FreezeState::DISCRIMINATOR,
            &st,
        )?;

        emit!(ReleaseEvent {
            wallet,
            freeze_kind: 2,
            lift_doc_hash: [0u8; 32],
            slot: now_slot,
            ts: now_ts,
        });
        Ok(())
    }

    /// Release an active R5 legal hold with a lift document. Requires two
    /// signers from one active set (at least one non-applicant), the primary
    /// or backup legal reviewer, and a non-zero lift hash that differs from
    /// the basis document hash.
    pub fn release_r5_document(
        ctx: Context<ReleaseR5Document>,
        lift_doc_hash: [u8; 32],
    ) -> Result<()> {
        let now_ts = Clock::get()?.unix_timestamp;
        let now_slot = Clock::get()?.slot;
        let config = &ctx.accounts.config;
        require!(config.version == 2, ErrorCode::BadVersion);

        let mut st = load_freeze_state_mut(&ctx.accounts.freeze_state)?;
        require!(st.freeze_kind == 2, ErrorCode::NoMatchingHold);
        let active = st.order_end_ts == 0 || now_ts < st.order_end_ts;
        require!(active, ErrorCode::NoMatchingHold);

        let s1 = ctx.accounts.first_signer.key();
        let s2 = ctx.accounts.second_signer.key();
        require!(s1 != s2, ErrorCode::R5LiftSigners);
        let current_ok = config.signers.contains(&s1) && config.signers.contains(&s2);
        let previous_ok = config.previous_valid_until_ts > 0
            && now_ts < config.previous_valid_until_ts
            && config.previous_signers.contains(&s1)
            && config.previous_signers.contains(&s2);
        require!(current_ok || previous_ok, ErrorCode::R5LiftSigners);
        require!(
            s1 != st.frozen_by || s2 != st.frozen_by,
            ErrorCode::R5LiftSigners
        );

        let reviewer = ctx.accounts.legal_reviewer.key();
        require!(
            reviewer == config.legal_reviewer || reviewer == config.legal_reviewer_backup,
            ErrorCode::R5LiftDocInvalid
        );
        require!(
            lift_doc_hash != [0u8; 32] && lift_doc_hash != st.basis_doc_hash,
            ErrorCode::R5LiftDocInvalid
        );

        let wallet = st.wallet;
        clear_freeze_fields(&mut st);
        write_account(
            &ctx.accounts.freeze_state,
            FreezeState::DISCRIMINATOR,
            &st,
        )?;

        emit!(ReleaseEvent {
            wallet,
            freeze_kind: 2,
            lift_doc_hash,
            slot: now_slot,
            ts: now_ts,
        });
        Ok(())
    }
}

#[derive(Accounts)]
pub struct ReleaseRisk<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: freeze state PDA, validated in the instruction
    #[account(mut)]
    pub freeze_state: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ReleaseR5Auto<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: freeze state PDA, validated in the instruction
    #[account(mut)]
    pub freeze_state: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ReleaseR5Document<'info> {
    pub first_signer: Signer<'info>,
    pub second_signer: Signer<'info>,
    pub legal_reviewer: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: freeze state PDA, validated in the instruction
    #[account(mut)]
    pub freeze_state: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Freeze<'info> {
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: wallet pubkey, read-only
    pub wallet: UncheckedAccount<'info>,
    /// CHECK: freeze state PDA, created or updated
    #[account(mut)]
    pub freeze_state: UncheckedAccount<'info>,
    /// CHECK: freeze evidence PDA, created
    #[account(mut)]
    pub freeze_evidence: UncheckedAccount<'info>,
    /// CHECK: optional dispute PDA for R1-R4 renewal
    pub dispute: Option<UncheckedAccount<'info>>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct OpenDispute<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub wallet: Signer<'info>,
    /// CHECK: dispute PDA, created in instruction
    #[account(mut)]
    pub dispute: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct CloseDispute<'info> {
    pub wallet: Signer<'info>,
    /// CHECK: dispute PDA, validated in instruction
    #[account(mut)]
    pub dispute: UncheckedAccount<'info>,
}

// ---------- accounts ----------

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub bootstrap_authority: Signer<'info>,
    #[account(init, payer = payer, space = 8 + Config::SIZE, seeds = [b"config"], bump)]
    pub config: Account<'info, Config>,
    #[account(init, payer = payer, space = 8 + EpochHead::SIZE, seeds = [b"epoch_head"], bump)]
    pub epoch_head: Account<'info, EpochHead>,
    /// CHECK: executable program account validated in the instruction
    pub program: UncheckedAccount<'info>,
    /// CHECK: ProgramData PDA validated in the instruction
    pub program_data: UncheckedAccount<'info>,
    /// CHECK: vault authority PDA
    #[account(seeds = [b"vault_authority"], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(init, payer = payer, seeds = [b"vault"], bump, token::mint = mint, token::authority = vault_authority)]
    pub vault: Account<'info, TokenAccount>,
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AnchorEpoch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"epoch_head"], bump)]
    pub epoch_head: Account<'info, EpochHead>,
    /// CHECK: new epoch PDA, validated in the instruction
    #[account(mut)]
    pub new_epoch: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
    /// CHECK: instructions sysvar
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump)]
    pub config: Account<'info, Config>,
    /// CHECK: wallet
    pub wallet: UncheckedAccount<'info>,
    /// CHECK: account state PDA, validated in the instruction
    #[account(mut)]
    pub account_state: UncheckedAccount<'info>,
    /// CHECK: canonical freeze state PDA ["freeze", wallet]; read-only.
    /// Absent (empty system account) means no hold.
    pub freeze_state: UncheckedAccount<'info>,
    /// CHECK: claim PDA, validated in the instruction
    #[account(mut)]
    pub claim: UncheckedAccount<'info>,
    /// CHECK: match settlement PDA, validated in the instruction
    #[account(mut)]
    pub match_settlement: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"vault"], bump)]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: vault authority PDA
    #[account(seeds = [b"vault_authority"], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub destination: Account<'info, TokenAccount>,
    #[account(address = config.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
    /// CHECK: instructions sysvar
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Exit<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump)]
    pub config: Account<'info, Config>,
    /// CHECK: wallet pubkey; does not sign (permissionless exit, D16)
    pub wallet: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"epoch_head"], bump)]
    pub epoch_head: Account<'info, EpochHead>,
    /// CHECK: epoch record PDA, validated in instruction
    #[account(mut)]
    pub epoch_record: UncheckedAccount<'info>,
    /// CHECK: account state PDA, must already exist
    #[account(mut)]
    pub account_state: UncheckedAccount<'info>,
    /// CHECK: canonical freeze state PDA ["freeze", wallet]; read-only.
    /// Absent (empty system account) means no hold.
    pub freeze_state: UncheckedAccount<'info>,
    /// CHECK: claim PDA, validated in instruction
    #[account(mut)]
    pub claim: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"vault"], bump)]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: vault authority PDA
    #[account(seeds = [b"vault_authority"], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub destination: Account<'info, TokenAccount>,
    #[account(address = config.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
    /// CHECK: instructions sysvar
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct OpenExitMode<'info> {
    pub caller: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump)]
    pub config: Account<'info, Config>,
    #[account(seeds = [b"epoch_head"], bump)]
    pub epoch_head: Account<'info, EpochHead>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub wallet: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: vault authority PDA, validated in the instruction
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub source: Account<'info, TokenAccount>,
    pub mint: Account<'info, Mint>,
    /// CHECK: token program, validated in the instruction
    pub token_program: UncheckedAccount<'info>,
    /// CHECK: account state PDA, validated and created in the instruction
    #[account(mut)]
    pub account_state: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct ReserveMatch<'info> {
    #[account(mut)]
    pub player_a: Signer<'info>,
    #[account(mut)]
    pub player_b: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: account state A, validated in the instruction
    #[account(mut)]
    pub account_state_a: UncheckedAccount<'info>,
    /// CHECK: account state B, validated in the instruction
    #[account(mut)]
    pub account_state_b: UncheckedAccount<'info>,
    /// CHECK: match escrow PDA, created in the instruction
    #[account(mut)]
    pub match_escrow: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct SettleMatch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: account state A, validated in the instruction
    #[account(mut)]
    pub account_state_a: UncheckedAccount<'info>,
    /// CHECK: account state B, validated in the instruction
    #[account(mut)]
    pub account_state_b: UncheckedAccount<'info>,
    /// CHECK: match escrow PDA, validated in the instruction
    #[account(mut)]
    pub match_escrow: UncheckedAccount<'info>,
    /// CHECK: fee liability PDA, validated/created in the instruction
    #[account(mut)]
    pub fee_liability: UncheckedAccount<'info>,
    /// CHECK: instructions sysvar
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CancelMatchByConsent<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: player A wallet, must sign and match escrow
    pub player_a: Signer<'info>,
    /// CHECK: player B wallet, must sign and match escrow
    pub player_b: Signer<'info>,
    /// CHECK: account state A
    #[account(mut)]
    pub account_state_a: UncheckedAccount<'info>,
    /// CHECK: account state B
    #[account(mut)]
    pub account_state_b: UncheckedAccount<'info>,
    /// CHECK: match escrow PDA
    #[account(mut)]
    pub match_escrow: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RequestCancelMatch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: requesting player wallet, must sign
    pub requester: Signer<'info>,
    /// CHECK: account state for requester (not written, but checked for freeze? none)
    pub system_program: Program<'info, System>,
    /// CHECK: match escrow PDA
    #[account(mut)]
    pub match_escrow: UncheckedAccount<'info>,
    /// CHECK: cancellation request PDA
    #[account(mut)]
    pub cancel_request: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct DisputeCancelMatch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: challenging player wallet, must sign
    pub challenger: Signer<'info>,
    /// CHECK: match escrow PDA
    pub match_escrow: UncheckedAccount<'info>,
    /// CHECK: cancellation request PDA
    #[account(mut)]
    pub cancel_request: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct FinalizeCancelMatch<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: account state A
    #[account(mut)]
    pub account_state_a: UncheckedAccount<'info>,
    /// CHECK: account state B
    #[account(mut)]
    pub account_state_b: UncheckedAccount<'info>,
    /// CHECK: match escrow PDA
    #[account(mut)]
    pub match_escrow: UncheckedAccount<'info>,
    /// CHECK: cancellation request PDA
    #[account(mut)]
    pub cancel_request: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Pause<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct Unpause<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
}

#[cfg(feature = "test-instructions")]
#[derive(Accounts)]
pub struct SetPreviousSignersTest<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    pub authority1: Signer<'info>,
    pub authority2: Signer<'info>,
}

#[cfg(feature = "test-instructions")]
#[derive(Accounts)]
pub struct SetExitModeTest<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    pub authority: Signer<'info>,
}

#[cfg(feature = "test-instructions")]
#[derive(Accounts)]
pub struct SetAccountReservedTest<'info> {
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    pub authority1: Signer<'info>,
    pub authority2: Signer<'info>,
    /// CHECK: account state PDA, validated in the instruction
    #[account(mut)]
    pub account_state: UncheckedAccount<'info>,
}

// ---------- state structs ----------

#[account]
pub struct Config {
    pub version: u8,
    pub bump: u8,
    pub domain: [u8; 32],
    pub mint: Pubkey,
    pub token_program: Pubkey,
    pub vault: Pubkey,
    pub vault_authority: Pubkey,
    pub vault_authority_bump: u8,
    pub decimals: u8,
    pub signer_set_version: u32,
    pub previous_signer_set_version: u32,
    pub signers: [Pubkey; 3],
    pub previous_signers: [Pubkey; 3],
    pub previous_valid_until_ts: i64,
    pub admin_keys: [Pubkey; 5],
    pub guardian: Pubkey,
    pub legal_reviewer: Pubkey,
    pub paused: bool,
    pub exit_mode: bool,
    pub exit_opened_at: i64,
    pub exit_opened_slot: u64,
    pub exit_opened_by: Pubkey,
    pub exit_delay_secs: u64,
    pub admin_timelock_secs: i64,
    pub signer_overlap_secs: i64,
    pub governance_version: u64,
    pub proposal_nonce: u64,
    pub pending_admin_hash: [u8; 32],
    pub pending_admin_action_type: u8,
    pub pending_admin_eta_ts: i64,
    pub pending_admin_expiry_ts: i64,
    pub fee_liabilities: u64,
    pub legal_reviewer_backup: Pubkey,
}
impl Config {
    pub const SIZE: usize = 775;
}

#[account]
pub struct AccountState {
    pub version: u8,
    pub bump: u8,
    pub wallet: Pubkey,
    pub seq: u64,
    pub available: u64,
    pub reserved: u64,
    pub freeze_kind: u8,
    pub reason_code: u8,
    pub frozen_by: Pubkey,
    pub evidence_hash: [u8; 32],
    pub applied_slot: u64,
    pub applied_at: i64,
    pub frozen_until: i64,
    pub order_end: i64,
    pub basis_doc_hash: [u8; 32],
    pub r5_market: u16,
    pub dispute_id: [u8; 32],
    pub last_freeze_end: i64,
    pub last_risk_freeze_by: Pubkey,
    pub risk_window_start: i64,
    pub risk_total_secs: u64,
    pub risk_freeze_count: u32,
}
impl AccountState {
    pub const SIZE: usize = 282;
}

#[account]
pub struct Claim {
    pub version: u8,
    pub bump: u8,
    pub kind: u8,
    pub id: [u8; 32],
    pub payee: Pubkey,
    pub amount: u64,
    pub new_seq: u64,
    pub new_balance: u64,
    pub source_epoch: u64,
    pub slot: u64,
}
impl Claim {
    pub const SIZE: usize = 107;
}

#[account]
pub struct MatchSettlement {
    pub version: u8,
    pub bump: u8,
    pub match_id: [u8; 32],
    pub player_a: Pubkey,
    pub player_b: Pubkey,
    pub stake: u64,
    pub result: u8,
    pub fee: u64,
    pub ruleset_hash: [u8; 32],
    pub transcript_hash: [u8; 32],
    pub payouts_hash: [u8; 32],
    pub paid_bitmap: u8,
    pub status: u8,
}
impl MatchSettlement {
    pub const SIZE: usize = 213;
}

#[account]
pub struct MatchEscrow {
    pub version: u8,
    pub bump: u8,
    pub match_id: [u8; 32],
    pub player_a: Pubkey,
    pub player_b: Pubkey,
    pub stake: u64,
    pub status: u8,
    pub reserved_a: u64,
    pub reserved_b: u64,
    pub created_at: i64,
    pub closed_at: i64,
}
impl MatchEscrow {
    pub const SIZE: usize = 139;
}

#[account]
pub struct MatchCancellation {
    pub version: u8,
    pub bump: u8,
    pub match_id: [u8; 32],
    pub requester: Pubkey,
    pub requested_at: i64,
    pub challenge_deadline: i64,
    pub disputed: u8,
}
impl MatchCancellation {
    pub const SIZE: usize = 1 + 1 + 32 + 32 + 8 + 8 + 1;
}

#[account]
pub struct FeeLiability {
    pub version: u8,
    pub bump: u8,
    pub total: u64,
}
impl FeeLiability {
    pub const SIZE: usize = 10;
}

#[account]
pub struct EpochHead {
    pub version: u8,
    pub bump: u8,
    pub epoch: u64,
    pub liability_root: [u8; 32],
    pub leaf_count: u64,
    pub total_liabilities: u64,
    pub event_log_head: [u8; 32],
    pub closed_at: i64,
    pub slot: u64,
}
impl EpochHead {
    pub const SIZE: usize = 106;
}

#[account]
pub struct EpochRecord {
    pub version: u8,
    pub bump: u8,
    pub epoch: u64,
    pub prev_epoch: u64,
    pub prev_root: [u8; 32],
    pub liability_root: [u8; 32],
    pub leaf_count: u64,
    pub total_liabilities: u64,
    pub event_log_head: [u8; 32],
    pub closed_at: i64,
    pub slot: u64,
}
impl EpochRecord {
    pub const SIZE: usize = 146;
}

#[account]
pub struct FreezeState {
    pub version: u8,
    pub bump: u8,
    pub wallet: Pubkey,
    pub freeze_kind: u8,
    pub reason_code: u8,
    pub frozen_by: Pubkey,
    pub evidence_hash: [u8; 32],
    pub applied_slot: u64,
    pub applied_at_ts: i64,
    pub frozen_until_ts: i64,
    pub order_end_ts: i64,
    pub basis_doc_hash: [u8; 32],
    pub r5_market: u16,
    pub dispute_id: [u8; 32],
    pub last_freeze_end_ts: i64,
    pub last_risk_freeze_by: Pubkey,
    pub risk_window_start_ts: i64,
    pub risk_total_secs: u64,
    pub risk_freeze_count: u32,
}
impl FreezeState {
    pub const SIZE: usize = 258;

    pub fn new(wallet: Pubkey, bump: u8) -> Self {
        Self {
            version: 1,
            bump,
            wallet,
            freeze_kind: 0,
            reason_code: 0,
            frozen_by: Pubkey::default(),
            evidence_hash: [0u8; 32],
            applied_slot: 0,
            applied_at_ts: 0,
            frozen_until_ts: 0,
            order_end_ts: 0,
            basis_doc_hash: [0u8; 32],
            r5_market: 0,
            dispute_id: [0u8; 32],
            last_freeze_end_ts: 0,
            last_risk_freeze_by: Pubkey::default(),
            risk_window_start_ts: 0,
            risk_total_secs: 0,
            risk_freeze_count: 0,
        }
    }

    pub fn is_active(&self, now_ts: i64) -> bool {
        match self.freeze_kind {
            1 => now_ts < self.frozen_until_ts,
            2 => self.order_end_ts == 0 || now_ts < self.order_end_ts,
            _ => false,
        }
    }

    pub fn is_expired(&self, now_ts: i64) -> bool {
        !self.is_active(now_ts)
    }
}

#[account]
pub struct FreezeEvidence {
    pub version: u8,
    pub bump: u8,
    pub wallet: Pubkey,
    pub evidence_hash: [u8; 32],
    pub reason_code: u8,
    pub applied_at_ts: i64,
}
impl FreezeEvidence {
    pub const SIZE: usize = 75;
}

#[account]
pub struct Dispute {
    pub version: u8,
    pub bump: u8,
    pub wallet: Pubkey,
    pub dispute_id: [u8; 32],
    pub status: u8,
    pub opened_at: i64,
    pub closed_at: i64,
}
impl Dispute {
    pub const SIZE: usize = 83;

    pub fn new_open(wallet: Pubkey, dispute_id: [u8; 32], bump: u8, opened_at: i64) -> Self {
        Self {
            version: 1,
            bump,
            wallet,
            dispute_id,
            status: 1,
            opened_at,
            closed_at: 0,
        }
    }

    pub fn is_open(&self) -> bool {
        self.status == 1
    }

    pub fn is_closed(&self) -> bool {
        self.status == 2
    }
}

// ---------- events ----------

#[event]
pub struct DepositEvent {
    pub wallet: Pubkey,
    pub amount: u64,
    pub new_seq: u64,
    pub new_available: u64,
    pub new_reserved: u64,
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct WithdrawEvent {
    pub wallet: Pubkey,
    pub destination: Pubkey,
    pub amount: u64,
    pub kind: u8,
    pub id: [u8; 32],
    pub new_seq: u64,
    pub new_balance: u64,
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct MatchReserved {
    pub match_id: [u8; 32],
    pub player_a: Pubkey,
    pub player_b: Pubkey,
    pub stake: u64,
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct MatchSettled {
    pub match_id: [u8; 32],
    pub result: u8,
    pub fee: u64,
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct MatchCancelled {
    pub match_id: [u8; 32],
    pub player_a: Pubkey,
    pub player_b: Pubkey,
    pub stake: u64,
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct CancelRequested {
    pub match_id: [u8; 32],
    pub requester: Pubkey,
    pub challenge_deadline: i64,
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct CancelDisputed {
    pub match_id: [u8; 32],
    pub challenger: Pubkey,
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct EpochAnchored {
    pub epoch: u64,
    pub prev_epoch: u64,
    pub liability_root: [u8; 32],
    pub leaf_count: u64,
    pub total_liabilities: u64,
    pub event_log_head: [u8; 32],
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct Paused {
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct Unpaused {
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct ExitEvent {
    pub wallet: Pubkey,
    pub epoch: u64,
    pub leaf: [u8; 32],
    pub payout: u64,
    pub new_seq: u64,
    pub new_available: u64,
    pub reserved: u64,
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct ExitModeOpened {
    pub mode: u8,
    pub opened_at: i64,
    pub opened_slot: u64,
    pub opened_by: Pubkey,
}

#[event]
pub struct FreezeEvent {
    pub wallet: Pubkey,
    pub freeze_kind: u8,
    pub reason_code: u8,
    pub frozen_by: Pubkey,
    pub evidence_hash: [u8; 32],
    pub frozen_until_ts: i64,
    pub order_end_ts: i64,
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct ReleaseEvent {
    pub wallet: Pubkey,
    pub freeze_kind: u8,
    pub lift_doc_hash: [u8; 32],
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct DisputeOpened {
    pub wallet: Pubkey,
    pub dispute_id: [u8; 32],
    pub slot: u64,
    pub ts: i64,
}

#[event]
pub struct DisputeClosed {
    pub wallet: Pubkey,
    pub dispute_id: [u8; 32],
    pub slot: u64,
    pub ts: i64,
}

// ---------- receipt ----------

#[derive(Clone)]
struct Payout {
    payee: Pubkey,
    amount: u64,
    reason: u8,
}

struct Receipt {
    receipt_version: u8,
    kind: u8,
    mint: Pubkey,
    id: [u8; 32],
    player_a: Pubkey,
    player_b: Pubkey,
    stake: u64,
    result: u8,
    fee: u64,
    epoch: u64,
    issued_at: i64,
    expiry: i64,
    nonce: [u8; 16],
    ruleset_hash: [u8; 32],
    transcript_hash: [u8; 32],
    payout_count: u8,
    payouts: Vec<Payout>,
}

fn parse_receipt(data: &[u8]) -> Result<Receipt> {
    let mut c = 0usize;
    let rp = b"pulsar-receipt-v1";
    require!(data.len() >= rp.len(), ErrorCode::BadReceipt);
    require!(&data[0..rp.len()] == rp, ErrorCode::BadReceipt);
    c += rp.len();
    require!(c + 1 <= data.len(), ErrorCode::BadReceipt);
    let receipt_version = data[c];
    c += 1;
    require!(receipt_version == 1, ErrorCode::BadReceiptVersion);
    require!(c + 1 <= data.len(), ErrorCode::BadReceipt);
    let kind = data[c];
    c += 1;
    require!(c + 32 <= data.len(), ErrorCode::BadReceipt);
    let mint = Pubkey::try_from(&data[c..c + 32]).map_err(|_| ErrorCode::BadReceipt)?;
    c += 32;
    require!(c + 32 <= data.len(), ErrorCode::BadReceipt);
    let id: [u8; 32] = data[c..c + 32]
        .try_into()
        .map_err(|_| ErrorCode::BadReceipt)?;
    c += 32;
    require!(c + 32 <= data.len(), ErrorCode::BadReceipt);
    let player_a = Pubkey::try_from(&data[c..c + 32]).map_err(|_| ErrorCode::BadReceipt)?;
    c += 32;
    require!(c + 32 <= data.len(), ErrorCode::BadReceipt);
    let player_b = Pubkey::try_from(&data[c..c + 32]).map_err(|_| ErrorCode::BadReceipt)?;
    c += 32;
    require!(c + 8 <= data.len(), ErrorCode::BadReceipt);
    let stake = u64::from_le_bytes(data[c..c + 8].try_into().unwrap());
    c += 8;
    require!(c + 1 <= data.len(), ErrorCode::BadReceipt);
    let result = data[c];
    c += 1;
    require!(c + 8 <= data.len(), ErrorCode::BadReceipt);
    let fee = u64::from_le_bytes(data[c..c + 8].try_into().unwrap());
    c += 8;
    require!(c + 8 <= data.len(), ErrorCode::BadReceipt);
    let epoch = u64::from_le_bytes(data[c..c + 8].try_into().unwrap());
    c += 8;
    require!(c + 8 <= data.len(), ErrorCode::BadReceipt);
    let issued_at = i64::from_le_bytes(data[c..c + 8].try_into().unwrap());
    c += 8;
    require!(c + 8 <= data.len(), ErrorCode::BadReceipt);
    let expiry = i64::from_le_bytes(data[c..c + 8].try_into().unwrap());
    c += 8;
    require!(c + 16 <= data.len(), ErrorCode::BadReceipt);
    let nonce: [u8; 16] = data[c..c + 16]
        .try_into()
        .map_err(|_| ErrorCode::BadReceipt)?;
    c += 16;
    require!(c + 32 <= data.len(), ErrorCode::BadReceipt);
    let ruleset_hash: [u8; 32] = data[c..c + 32]
        .try_into()
        .map_err(|_| ErrorCode::BadReceipt)?;
    c += 32;
    require!(c + 32 <= data.len(), ErrorCode::BadReceipt);
    let transcript_hash: [u8; 32] = data[c..c + 32]
        .try_into()
        .map_err(|_| ErrorCode::BadReceipt)?;
    c += 32;
    require!(c + 1 <= data.len(), ErrorCode::BadReceipt);
    let payout_count = data[c];
    c += 1;
    // payout list cannot exceed the two-entry draw maximum
    require!(
        payout_count >= 1 && payout_count <= 2,
        ErrorCode::BadPayoutCount
    );
    let mut payouts = Vec::new();
    for _ in 0..payout_count {
        require!(c + 32 <= data.len(), ErrorCode::BadReceipt);
        let payee = Pubkey::try_from(&data[c..c + 32]).map_err(|_| ErrorCode::BadReceipt)?;
        c += 32;
        require!(c + 8 <= data.len(), ErrorCode::BadReceipt);
        let amt = u64::from_le_bytes(data[c..c + 8].try_into().unwrap());
        c += 8;
        require!(c + 1 <= data.len(), ErrorCode::BadReceipt);
        let reason = data[c];
        c += 1;
        payouts.push(Payout {
            payee,
            amount: amt,
            reason,
        });
    }
    require!(c == data.len(), ErrorCode::BadReceipt);
    Ok(Receipt {
        receipt_version,
        kind,
        mint,
        id,
        player_a,
        player_b,
        stake,
        result,
        fee,
        epoch,
        issued_at,
        expiry,
        nonce,
        ruleset_hash,
        transcript_hash,
        payout_count,
        payouts,
    })
}

fn compute_payouts_hash(payout_count: u8, payouts: &[Payout]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"pulsar-payouts-v1");
    hasher.update([payout_count]);
    for p in payouts {
        hasher.update(p.payee.as_ref());
        hasher.update(p.amount.to_le_bytes());
        hasher.update([p.reason]);
    }
    let out = hasher.finalize();
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&out);
    arr
}

// ---------- helpers ----------

/// Parse one Ed25519 precompile instruction. Reject any layout where the
/// signature, public-key or message offsets reference another instruction
/// (index != 0xffff), so the bytes the program parses are the bytes the
/// precompile verified.
fn parse_ed25519(data: &[u8]) -> Result<(Vec<u8>, Vec<Pubkey>)> {
    require!(data.len() >= 2, ErrorCode::BadAuthData);
    let num = data[0] as usize;
    require!(num >= 1, ErrorCode::BadAuthData);
    require!(data[1] == 0, ErrorCode::BadAuthData);
    let header_len = num
        .checked_mul(14)
        .and_then(|n| n.checked_add(2))
        .ok_or(ErrorCode::BadAuthData)?;
    require!(data.len() >= header_len, ErrorCode::BadAuthData);
    let mut pubkeys = Vec::new();
    let mut message: Option<Vec<u8>> = None;
    for i in 0..num {
        let off = 2 + i * 14;
        let sig_off = u16::from_le_bytes([data[off], data[off + 1]]) as usize;
        let sig_ix = u16::from_le_bytes([data[off + 2], data[off + 3]]);
        let pk_off = u16::from_le_bytes([data[off + 4], data[off + 5]]) as usize;
        let pk_ix = u16::from_le_bytes([data[off + 6], data[off + 7]]);
        let msg_off = u16::from_le_bytes([data[off + 8], data[off + 9]]) as usize;
        let msg_size = u16::from_le_bytes([data[off + 10], data[off + 11]]) as usize;
        let msg_ix = u16::from_le_bytes([data[off + 12], data[off + 13]]);
        require!(
            sig_ix == 0xffff && pk_ix == 0xffff && msg_ix == 0xffff,
            ErrorCode::BadAuthData
        );
        require!(sig_off + 64 <= data.len(), ErrorCode::BadAuthData);
        require!(pk_off + 32 <= data.len(), ErrorCode::BadAuthData);
        require!(msg_off + msg_size <= data.len(), ErrorCode::BadAuthData);
        let mut pk = [0u8; 32];
        pk.copy_from_slice(&data[pk_off..pk_off + 32]);
        pubkeys.push(Pubkey::new_from_array(pk));
        let msg = data[msg_off..msg_off + msg_size].to_vec();
        if let Some(prev) = &message {
            require!(*prev == msg, ErrorCode::BadAuthData);
        } else {
            message = Some(msg);
        }
    }
    Ok((message.unwrap(), pubkeys))
}

fn write_account<T: AnchorSerialize>(acc: &UncheckedAccount, disc: &[u8], value: &T) -> Result<()> {
    let mut data = acc.try_borrow_mut_data()?;
    data[0..8].copy_from_slice(disc);
    let mut cursor = &mut data[8..];
    value.serialize(&mut cursor)?;
    Ok(())
}

fn leaf_hash_v3(
    program_id: Pubkey,
    domain: [u8; 32],
    wallet: Pubkey,
    available: u64,
    reserved: u64,
    total: u64,
    seq: u64,
    epoch: u64,
) -> [u8; 32] {
    let mut preimage = Vec::with_capacity(155);
    preimage.extend_from_slice(b"pulsar-liability-v3");
    preimage.extend_from_slice(program_id.as_ref());
    preimage.extend_from_slice(&domain);
    preimage.extend_from_slice(wallet.as_ref());
    preimage.extend_from_slice(&available.to_le_bytes());
    preimage.extend_from_slice(&reserved.to_le_bytes());
    preimage.extend_from_slice(&total.to_le_bytes());
    preimage.extend_from_slice(&seq.to_le_bytes());
    preimage.extend_from_slice(&epoch.to_le_bytes());
    let mut hasher = Sha256::new();
    hasher.update(&preimage);
    hasher.finalize().into()
}

fn node_hash(left: &[u8; 32], right: &[u8; 32]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"pulsar-node-v1");
    hasher.update(left);
    hasher.update(right);
    hasher.finalize().into()
}

/// Validate that an existing account is an uninitialized PDA target.
/// Only a system-owned account with zero data is safe to initialize. A
/// program-owned account is already initialized (or malformed) and is never
/// overwritten. Any other owner or any pre-existing data is rejected.
pub fn validate_uninitialized_pda_target(owner: Pubkey, data_len: usize) -> Result<()> {
    if owner == crate::ID {
        return Err(ErrorCode::AlreadyInitialized.into());
    }
    require_keys_eq!(
        owner,
        anchor_lang::solana_program::system_program::ID,
        ErrorCode::InvalidOwner
    );
    require!(data_len == 0, ErrorCode::InvalidPda);
    Ok(())
}

fn create_pda_prefund_safe<'info>(
    payer: &Signer<'info>,
    target: &UncheckedAccount<'info>,
    space: usize,
    seeds: &[&[u8]],
    bump: u8,
    system_program: &Program<'info, System>,
) -> Result<()> {
    let target_info = target.to_account_info();
    let owner = *target_info.owner;
    let data_len = target_info.data_len();
    validate_uninitialized_pda_target(owner, data_len)?;

    let rent = Rent::get()?;
    let required = rent.minimum_balance(space);
    let current_lamports = target_info.lamports();

    let mut all: Vec<&[u8]> = seeds.to_vec();
    let bump_arr = [bump];
    all.push(&bump_arr);
    let signer: &[&[u8]] = &all;
    let signers = &[signer];

    if current_lamports == 0 {
        let ix = system_instruction::create_account(
            payer.key,
            target.key,
            required,
            space as u64,
            &crate::ID,
        );
        anchor_lang::solana_program::program::invoke_signed(
            &ix,
            &[
                payer.to_account_info(),
                target_info.clone(),
                system_program.to_account_info(),
            ],
            signers,
        )?;
    } else {
        // Prefunded system-owned PDA: top up, allocate the exact space, then
        // assign ownership to this program.
        let topup = required.saturating_sub(current_lamports);
        if topup > 0 {
            let ix = system_instruction::transfer(payer.key, target.key, topup);
            anchor_lang::solana_program::program::invoke(
                &ix,
                &[
                    payer.to_account_info(),
                    target_info.clone(),
                    system_program.to_account_info(),
                ],
            )?;
        }
        let ix = system_instruction::allocate(target.key, space as u64);
        anchor_lang::solana_program::program::invoke_signed(
            &ix,
            &[target_info.clone(), system_program.to_account_info()],
            signers,
        )?;
        let ix = system_instruction::assign(target.key, &crate::ID);
        anchor_lang::solana_program::program::invoke_signed(
            &ix,
            &[target_info.clone(), system_program.to_account_info()],
            signers,
        )?;
    }
    Ok(())
}

/// Load the canonical FreezeState PDA for `wallet` in read-only mode.
/// An absent (system-owned, empty) account means no hold. Any other owner,
/// malformed data, wrong version, wallet or bump fails.
fn load_freeze_state_checked(
    acc: &UncheckedAccount,
    wallet: Pubkey,
) -> Result<Option<FreezeState>> {
    let info = acc.to_account_info();
    let (expected, bump) = freeze_pda(wallet);
    require_keys_eq!(expected, info.key(), ErrorCode::InvalidPda);
    if info.data_is_empty() {
        require_keys_eq!(
            *info.owner,
            anchor_lang::solana_program::system_program::ID,
            ErrorCode::InvalidPda
        );
        return Ok(None);
    }
    require_keys_eq!(*info.owner, crate::ID, ErrorCode::InvalidPda);
    let st: FreezeState = FreezeState::try_deserialize(&mut &info.data.borrow()[..])?;
    require!(st.version == 1, ErrorCode::BadVersion);
    require_keys_eq!(st.wallet, wallet, ErrorCode::WalletMismatch);
    require!(st.bump == bump, ErrorCode::InvalidPda);
    Ok(Some(st))
}

/// Load an existing canonical FreezeState PDA for release instructions.
fn load_freeze_state_mut(acc: &UncheckedAccount) -> Result<FreezeState> {
    let info = acc.to_account_info();
    require!(!info.data_is_empty(), ErrorCode::NoMatchingHold);
    require_keys_eq!(*info.owner, crate::ID, ErrorCode::InvalidOwner);
    let st: FreezeState = FreezeState::try_deserialize(&mut &info.data.borrow()[..])?;
    require!(st.version == 1, ErrorCode::BadVersion);
    let (expected, bump) = freeze_pda(st.wallet);
    require_keys_eq!(expected, info.key(), ErrorCode::InvalidPda);
    require!(st.bump == bump, ErrorCode::InvalidPda);
    Ok(st)
}

/// Clear the active hold fields while preserving risk history and dispute_id.
fn clear_freeze_fields(st: &mut FreezeState) {
    st.freeze_kind = 0;
    st.reason_code = 0;
    st.frozen_by = Pubkey::default();
    st.evidence_hash = [0u8; 32];
    st.applied_slot = 0;
    st.applied_at_ts = 0;
    st.frozen_until_ts = 0;
    st.order_end_ts = 0;
    st.basis_doc_hash = [0u8; 32];
    st.r5_market = 0;
}

// ---------- errors ----------

#[error_code]
pub enum ErrorCode {
    #[msg("E05/E69: bad signers")]
    BadSigners,
    #[msg("E08: bad domain")]
    BadDomain,
    #[msg("E09/E25: bad mint")]
    BadMint,
    #[msg("E69: bad auth index")]
    BadAuthIndex,
    #[msg("E69: bad auth program")]
    BadAuthProgram,
    #[msg("E05/E69: bad signature count")]
    BadSigCount,
    #[msg("E05/E69: signer not active")]
    SignerNotActive,
    #[msg("E69: bad message")]
    BadMessage,
    #[msg("E08: bad credit flag")]
    BadCreditFlag,
    #[msg("E26: expired receipt")]
    ExpiredReceipt,
    #[msg("E24: bad kind")]
    BadKind,
    #[msg("E27: bad result")]
    BadResult,
    #[msg("E27: bad players")]
    BadPlayers,
    #[msg("E27: bad ruleset")]
    BadRuleset,
    #[msg("E27: bad transcript")]
    BadTranscript,
    #[msg("E27: bad id")]
    BadId,
    #[msg("E27: bad payout count")]
    BadPayoutCount,
    #[msg("E27: bad payee")]
    BadPayee,
    #[msg("E27: bad reason")]
    BadReason,
    #[msg("E29: amount too high")]
    AmountTooHigh,
    #[msg("E16: bad amount")]
    BadAmount,
    #[msg("E28: bad payout set")]
    BadPayoutSet,
    #[msg("E27: duplicate payee")]
    DuplicatePayee,
    #[msg("E27: bad economics")]
    BadEconomics,
    #[msg("E74: economics mismatch")]
    EconomicsMismatch,
    #[msg("E75: stake tier invalid")]
    StakeTierInvalid,
    #[msg("E04: wallet must sign")]
    WalletMustSign,
    #[msg("E45: frozen")]
    Frozen,
    #[msg("E17: credit prev mismatch")]
    CreditPrevMismatch,
    #[msg("E18: credit seq not increasing")]
    CreditSeqNotIncreasing,
    #[msg("E19: credit balance decreased")]
    CreditBalanceDecreased,
    #[msg("E17/E46: account missing")]
    AccountMissing,
    #[msg("E17: state prev mismatch")]
    StatePrevMismatch,
    #[msg("E18: state seq not increasing")]
    StateSeqNotIncreasing,
    #[msg("E21: state balance underflow")]
    StateBalanceUnderflow,
    #[msg("E20: amount mismatch")]
    AmountMismatch,
    #[msg("E17: credit withdraw link")]
    CreditWithdrawLink,
    #[msg("E70: match settlement mismatch")]
    MatchSettlementMismatch,
    #[msg("E30: claim exists")]
    ClaimExists,
    #[msg("E03: invalid pda")]
    InvalidPda,
    #[msg("E11: bad vault")]
    BadVault,
    #[msg("E12: bad destination")]
    BadDestination,
    #[msg("E67: wallet mismatch")]
    WalletMismatch,
    #[msg("E27: bad receipt")]
    BadReceipt,
    #[msg("E23: bad receipt version")]
    BadReceiptVersion,
    #[msg("E69: bad auth data")]
    BadAuthData,
    #[msg("E01: bad version")]
    BadVersion,
    #[msg("E15: paused")]
    Paused,
    #[msg("E04: unauthorized")]
    Unauthorized,
    #[msg("E10: invalid token program")]
    InvalidTokenProgram,
    #[msg("E66: token transfer failed")]
    TokenTransferFailed,
    #[msg("E22: math overflow")]
    MathOverflow,
    #[msg("E72: match state invalid")]
    MatchStateInvalid,
    #[msg("E73: exit mode active")]
    ExitModeActive,
    #[msg("E14: init authority")]
    InitAuthority,
    #[msg("E02: invalid owner")]
    InvalidOwner,
    #[msg("E08: invalid parameter")]
    InvalidParameter,
    #[msg("E07: bad admins")]
    BadAdmins,
    #[msg("E07: bad guardian")]
    BadGuardian,
    #[msg("E07: bad legal reviewer")]
    BadLegalReviewer,
    #[msg("E07: bad bootstrap authority")]
    BadBootstrapAuthority,
    #[msg("E07: role conflict")]
    RoleConflict,
    #[msg("E62: admin timelock")]
    AdminTimelock,
    #[msg("E13: already initialized")]
    AlreadyInitialized,
    #[msg("E32: epoch not next")]
    EpochNotNext,
    #[msg("E33: epoch head mismatch")]
    EpochHeadMismatch,
    #[msg("E35: epoch empty invalid")]
    EpochEmptyInvalid,
    #[msg("E36: epoch too many leaves")]
    EpochTooManyLeaves,
    #[msg("E34: epoch not latest")]
    EpochNotLatest,
    #[msg("E37: proof invalid")]
    ProofInvalid,
    #[msg("E38: proof too deep")]
    ProofTooDeep,
    #[msg("E40: leaf state mismatch")]
    LeafStateMismatch,
    #[msg("E41: payout zero")]
    PayoutZero,
    #[msg("E42: exit mode inactive")]
    ExitModeInactive,
    #[msg("E43: exit delay not met")]
    ExitDelayNotMet,
    #[msg("E44: exit already open")]
    ExitAlreadyOpen,
    #[msg("E47: freeze code invalid")]
    FreezeCodeInvalid,
    #[msg("E48: evidence invalid")]
    EvidenceInvalid,
    #[msg("E49: freeze active")]
    FreezeActive,
    #[msg("E50: freeze duration invalid")]
    FreezeDurationInvalid,
    #[msg("E51: risk renewal blocked")]
    RiskRenewalBlocked,
    #[msg("E52: risk cap exceeded")]
    RiskCapExceeded,
    #[msg("E53: legal hold active")]
    LegalHoldActive,
    #[msg("E54: r5 order invalid")]
    R5OrderInvalid,
    #[msg("E55: r5 cannot shorten")]
    R5CannotShorten,
    #[msg("E56: r5 lift signers")]
    R5LiftSigners,
    #[msg("E57: r5 lift doc invalid")]
    R5LiftDocInvalid,
    #[msg("E58: no matching hold")]
    NoMatchingHold,
    #[msg("E59: release reason required")]
    ReleaseReasonRequired,
    #[msg("E60: dispute invalid")]
    DisputeInvalid,
    #[msg("E61: dispute not open")]
    DisputeNotOpen,
    #[msg("E76: match already cancelled")]
    MatchAlreadyCancelled,
    #[msg("E77: cancellation not eligible (match age)")]
    CancelNotEligible,
    #[msg("E78: cancellation request exists")]
    CancelRequestExists,
    #[msg("E79: cancellation request missing")]
    CancelRequestMissing,
    #[msg("E80: cancellation disputed")]
    CancelDisputed,
    #[msg("E81: cancellation challenge window active")]
    CancelWindowActive,
    #[msg("E82: cancellation consent invalid")]
    CancelConsentInvalid,
    #[msg("E83: cancellation challenger mismatch")]
    CancelChallengerMismatch,
}

// ---------- Phase 3 shared helpers ----------

pub fn checked_ts_add(ts: i64, secs: u64) -> Result<i64> {
    let secs_i64 = i64::try_from(secs).map_err(|_| ErrorCode::MathOverflow)?;
    ts.checked_add(secs_i64).ok_or(ErrorCode::MathOverflow.into())
}

pub fn checked_ts_sub(ts: i64, secs: u64) -> Result<i64> {
    let secs_i64 = i64::try_from(secs).map_err(|_| ErrorCode::MathOverflow)?;
    ts.checked_sub(secs_i64).ok_or(ErrorCode::MathOverflow.into())
}

pub fn checked_i64_add(a: i64, b: i64) -> Result<i64> {
    a.checked_add(b).ok_or(ErrorCode::MathOverflow.into())
}

pub fn checked_i64_sub(a: i64, b: i64) -> Result<i64> {
    a.checked_sub(b).ok_or(ErrorCode::MathOverflow.into())
}

pub fn checked_u64_add(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b).ok_or(ErrorCode::MathOverflow.into())
}

pub fn checked_u64_sub(a: u64, b: u64) -> Result<u64> {
    a.checked_sub(b).ok_or(ErrorCode::MathOverflow.into())
}

pub fn freeze_pda(wallet: Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"freeze", wallet.as_ref()], &crate::ID)
}

pub fn freeze_evidence_pda(wallet: Pubkey, evidence_hash: [u8; 32]) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"freeze_evidence", wallet.as_ref(), evidence_hash.as_slice()], &crate::ID)
}

pub fn dispute_pda(wallet: Pubkey, dispute_id: [u8; 32]) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"dispute", wallet.as_ref(), dispute_id.as_slice()], &crate::ID)
}

pub fn validate_canonical_bump(
    expected: Pubkey,
    actual: Pubkey,
    stored_bump: u8,
    canonical_bump: u8,
) -> Result<()> {
    require_keys_eq!(actual, expected, ErrorCode::InvalidPda);
    require!(stored_bump == canonical_bump, ErrorCode::InvalidPda);
    Ok(())
}

pub fn freeze_state_active(state: &FreezeState, now_ts: i64) -> bool {
    state.is_active(now_ts)
}

pub fn freeze_hold_active(state: Option<&FreezeState>, now_ts: i64) -> bool {
    state.map_or(false, |s| s.is_active(now_ts))
}

pub fn has_active_hold(state: Option<&FreezeState>, now_ts: i64) -> bool {
    freeze_hold_active(state, now_ts)
}

pub fn init_freeze_state(state: &mut FreezeState, wallet: Pubkey, bump: u8) {
    *state = FreezeState::new(wallet, bump);
}

pub fn validate_freeze_state(state: &FreezeState, wallet: Pubkey, canonical_bump: u8) -> Result<()> {
    require!(state.version == 1, ErrorCode::BadVersion);
    require_keys_eq!(state.wallet, wallet, ErrorCode::WalletMismatch);
    require!(state.bump == canonical_bump, ErrorCode::InvalidPda);
    Ok(())
}

pub fn validate_dispute(dispute: &Dispute, wallet: Pubkey, canonical_bump: u8) -> Result<()> {
    require!(dispute.version == 1, ErrorCode::BadVersion);
    require_keys_eq!(dispute.wallet, wallet, ErrorCode::WalletMismatch);
    require!(dispute.bump == canonical_bump, ErrorCode::InvalidPda);
    require!(dispute.status == 1 || dispute.status == 2, ErrorCode::DisputeInvalid);
    Ok(())
}

pub fn validate_dispute_status(status: u8) -> Result<()> {
    require!(status == 1 || status == 2, ErrorCode::DisputeInvalid);
    Ok(())
}

pub fn validate_reason_code(code: u8) -> Result<()> {
    require!(code >= 1 && code <= 5, ErrorCode::FreezeCodeInvalid);
    Ok(())
}

pub fn validate_nonzero_pubkey(pk: Pubkey) -> Result<()> {
    require!(pk != Pubkey::default(), ErrorCode::InvalidParameter);
    Ok(())
}

pub fn validate_evidence_hash(hash: [u8; 32]) -> Result<()> {
    require!(hash != [0u8; 32], ErrorCode::EvidenceInvalid);
    Ok(())
}

pub fn r5_hold_active(state: &FreezeState, now_ts: i64) -> bool {
    state.freeze_kind == 2 && (state.order_end_ts == 0 || now_ts < state.order_end_ts)
}

pub fn risk_hold_active(state: &FreezeState, now_ts: i64) -> bool {
    state.freeze_kind == 1 && now_ts < state.frozen_until_ts
}

#[cfg(test)]
mod phase3_unit2_tests {
    use super::*;

    #[test]
    fn freeze_state_size_is_258() {
        assert_eq!(FreezeState::SIZE, 258);
        assert_eq!(8 + FreezeState::SIZE, 266);
    }

    #[test]
    fn freeze_evidence_size_is_75() {
        assert_eq!(FreezeEvidence::SIZE, 75);
        assert_eq!(8 + FreezeEvidence::SIZE, 83);
    }

    #[test]
    fn dispute_size_is_83() {
        assert_eq!(Dispute::SIZE, 83);
        assert_eq!(8 + Dispute::SIZE, 91);
    }

    #[test]
    fn risk_constants_are_correct() {
        assert_eq!(RISK_MAX_HOLD_SECS, 259200);
        assert_eq!(RISK_WINDOW_SECS, 2592000);
        assert_eq!(RISK_MAX_TOTAL_SECS, 518400);
    }

    #[test]
    fn freeze_state_active_boundary() {
        let mut fs = FreezeState::new(Pubkey::default(), 0);
        fs.freeze_kind = 1;
        fs.frozen_until_ts = 100;
        assert!(freeze_state_active(&fs, 99));
        assert!(!freeze_state_active(&fs, 100));
        assert!(!freeze_state_active(&fs, 101));
    }

    #[test]
    fn r5_indefinite_and_finite() {
        let mut fs = FreezeState::new(Pubkey::default(), 0);
        fs.freeze_kind = 2;
        fs.order_end_ts = 0;
        assert!(freeze_state_active(&fs, 0));
        assert!(freeze_state_active(&fs, i64::MAX));
        fs.order_end_ts = 100;
        assert!(freeze_state_active(&fs, 99));
        assert!(!freeze_state_active(&fs, 100));
        assert!(!freeze_state_active(&fs, 101));
    }

    #[test]
    fn missing_freeze_state_means_no_hold() {
        assert!(!freeze_hold_active(None, 10));
        assert!(!has_active_hold(None, 10));
    }

    #[test]
    fn checked_ts_add_overflow() {
        assert!(checked_ts_add(i64::MAX, 1).is_err());
        assert_eq!(checked_ts_add(10, 5).unwrap(), 15);
    }

    #[test]
    fn checked_ts_sub_underflow() {
        assert!(checked_ts_sub(i64::MIN, 1).is_err());
        assert_eq!(checked_ts_sub(10, 5).unwrap(), 5);
    }

    #[test]
    fn checked_u64_overflow() {
        assert!(checked_u64_add(u64::MAX, 1).is_err());
        assert!(checked_u64_sub(0, 1).is_err());
        assert_eq!(checked_u64_add(1, 2).unwrap(), 3);
        assert_eq!(checked_u64_sub(5, 2).unwrap(), 3);
    }

    #[test]
    fn dispute_status_validation() {
        assert!(validate_dispute_status(1).is_ok());
        assert!(validate_dispute_status(2).is_ok());
        assert!(validate_dispute_status(0).is_err());
        assert!(validate_dispute_status(3).is_err());
    }

    #[test]
    fn reason_code_validation() {
        assert!(validate_reason_code(1).is_ok());
        assert!(validate_reason_code(5).is_ok());
        assert!(validate_reason_code(0).is_err());
        assert!(validate_reason_code(6).is_err());
    }

    #[test]
    fn evidence_hash_validation() {
        assert!(validate_evidence_hash([0u8; 32]).is_err());
        assert!(validate_evidence_hash([1u8; 32]).is_ok());
    }

    #[test]
    fn pda_seed_derivation() {
        let wallet = Pubkey::new_from_array([7u8; 32]);
        let (addr, bump) = freeze_pda(wallet);
        let (addr2, bump2) = Pubkey::find_program_address(&[b"freeze", wallet.as_ref()], &crate::ID);
        assert_eq!(addr, addr2);
        assert_eq!(bump, bump2);
        assert!(bump <= 255);
    }

    #[test]
    fn canonical_bump_validation() {
        let pk = Pubkey::new_from_array([1u8; 32]);
        assert!(validate_canonical_bump(pk, pk, 5, 5).is_ok());
        assert!(validate_canonical_bump(pk, pk, 4, 5).is_err());
        let pk2 = Pubkey::new_from_array([2u8; 32]);
        assert!(validate_canonical_bump(pk, pk2, 5, 5).is_err());
    }

    #[test]
    fn dispute_open_closed() {
        let d = Dispute::new_open(Pubkey::default(), [1u8; 32], 1, 42);
        assert!(d.is_open());
        assert!(!d.is_closed());
    }

    #[test]
    fn prefund_target_validation() {
        let system = anchor_lang::solana_program::system_program::ID;
        // Only a system-owned, zero-data account may be initialized.
        assert!(validate_uninitialized_pda_target(system, 0).is_ok());
        assert!(validate_uninitialized_pda_target(system, 1).is_err());
        assert!(validate_uninitialized_pda_target(crate::ID, 0).is_err());
        assert!(validate_uninitialized_pda_target(crate::ID, 100).is_err());
        assert!(validate_uninitialized_pda_target(Pubkey::new_from_array([9u8; 32]), 0).is_err());
    }

    #[test]
    fn clear_freeze_fields_preserves_risk_history() {
        let mut fs = FreezeState::new(Pubkey::new_from_array([4u8; 32]), 3);
        fs.freeze_kind = 2;
        fs.reason_code = 5;
        fs.frozen_by = Pubkey::new_from_array([5u8; 32]);
        fs.evidence_hash = [6u8; 32];
        fs.frozen_until_ts = 99;
        fs.order_end_ts = 123;
        fs.basis_doc_hash = [7u8; 32];
        fs.r5_market = 4;
        fs.dispute_id = [8u8; 32];
        fs.last_risk_freeze_by = Pubkey::new_from_array([10u8; 32]);
        fs.risk_window_start_ts = 50;
        fs.risk_total_secs = 60;
        fs.risk_freeze_count = 2;
        fs.last_freeze_end_ts = 70;

        clear_freeze_fields(&mut fs);

        assert_eq!(fs.freeze_kind, 0);
        assert_eq!(fs.reason_code, 0);
        assert_eq!(fs.frozen_by, Pubkey::default());
        assert_eq!(fs.evidence_hash, [0u8; 32]);
        assert_eq!(fs.frozen_until_ts, 0);
        assert_eq!(fs.order_end_ts, 0);
        assert_eq!(fs.basis_doc_hash, [0u8; 32]);
        assert_eq!(fs.r5_market, 0);
        assert!(!fs.is_active(0));
        assert!(!fs.is_active(i64::MAX));
        // Risk history and dispute binding are preserved.
        assert_eq!(fs.dispute_id, [8u8; 32]);
        assert_eq!(fs.last_risk_freeze_by, Pubkey::new_from_array([10u8; 32]));
        assert_eq!(fs.risk_window_start_ts, 50);
        assert_eq!(fs.risk_total_secs, 60);
        assert_eq!(fs.risk_freeze_count, 2);
        assert_eq!(fs.last_freeze_end_ts, 70);
    }
}
