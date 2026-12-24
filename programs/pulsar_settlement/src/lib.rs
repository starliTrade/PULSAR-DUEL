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

#[cfg(test)]
mod config_size_tests {
    use super::*;

    #[test]
    fn config_v2_size_is_743() {
        assert_eq!(Config::SIZE, 743);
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
        // credit prefix
        let mut c_prev_seq = 0u64;
        let mut c_prev_balance = 0u64;
        let mut c_new_seq = 0u64;
        let mut c_new_balance = 0u64;
        if credit_flag == 1 {
            require!(cursor + 32 <= message.len(), ErrorCode::BadMessage);
            c_prev_seq = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
            cursor += 8;
            c_prev_balance = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
            cursor += 8;
            c_new_seq = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
            cursor += 8;
            c_new_balance = u64::from_le_bytes(message[cursor..cursor + 8].try_into().unwrap());
            cursor += 8;
        } else {
            require!(credit_flag == 0, ErrorCode::BadCreditFlag);
        }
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
        require!(r.kind == 0 || r.kind == 1, ErrorCode::BadKind);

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

        if r.kind == 0 {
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
                require!(payout.payee == winner, ErrorCode::BadPayee);
                require!(payout.reason == 1, ErrorCode::BadReason);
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
            }
            require!(amount <= MAX_MATCH_PAYOUT, ErrorCode::AmountTooHigh);
        } else {
            // withdrawal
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
        }

        // ---------- match settlement identity (E70) ----------
        // Load or create the immutable match settlement and verify its identity
        // before the claim check. A changed identity (same payee) must fail E70,
        // while a duplicate claim with the same identity fails E30.
        let mut settlement: Option<MatchSettlement> = None;
        if r.kind == 0 {
            let (ms_pda, ms_bump) = Pubkey::find_program_address(
                &[b"match_settlement", r.id.as_slice()],
                ctx.program_id,
            );
            require_keys_eq!(
                ms_pda,
                ctx.accounts.match_settlement.key(),
                ErrorCode::InvalidPda
            );

            let payouts_hash = compute_payouts_hash(r.payout_count, &r.payouts);

            // owner check (defense-in-depth) when the PDA is already funded
            if !ctx
                .accounts
                .match_settlement
                .to_account_info()
                .data_is_empty()
            {
                require_keys_eq!(
                    *ctx.accounts.match_settlement.to_account_info().owner,
                    crate::ID,
                    ErrorCode::InvalidPda
                );
            }
            if ctx
                .accounts
                .match_settlement
                .to_account_info()
                .data_is_empty()
            {
                create_pda(
                    &ctx.accounts.payer,
                    &ctx.accounts.match_settlement,
                    8 + MatchSettlement::SIZE,
                    &[b"match_settlement", r.id.as_slice()],
                    ms_bump,
                    &ctx.accounts.system_program,
                )?;
                let ms = MatchSettlement {
                    version: 1,
                    bump: ms_bump,
                    match_id: r.id,
                    player_a: r.player_a,
                    player_b: r.player_b,
                    stake: r.stake,
                    result: r.result,
                    fee: r.fee,
                    ruleset_hash: r.ruleset_hash,
                    transcript_hash: r.transcript_hash,
                    payouts_hash,
                    paid_bitmap: 0,
                    status: 0,
                };
                write_account(
                    &ctx.accounts.match_settlement,
                    MatchSettlement::DISCRIMINATOR,
                    &ms,
                )?;
            }

            let ms = MatchSettlement::try_deserialize(
                &mut &ctx
                    .accounts
                    .match_settlement
                    .to_account_info()
                    .data
                    .borrow()[..],
            )?;
            require!(ms.version == 1, ErrorCode::BadVersion);
            require!(
                ms.match_id == r.id
                    && ms.player_a == r.player_a
                    && ms.player_b == r.player_b
                    && ms.stake == r.stake
                    && ms.result == r.result
                    && ms.fee == r.fee
                    && ms.ruleset_hash == r.ruleset_hash
                    && ms.transcript_hash == r.transcript_hash
                    && ms.payouts_hash == payouts_hash,
                ErrorCode::MatchSettlementMismatch
            );
            settlement = Some(ms);
        }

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

        // ---------- frozen check on existing account state ----------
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
        if let Some(s) = &existing_state {
            let active = (s.freeze_kind == 1 && now_ts < s.frozen_until)
                || (s.freeze_kind == 2 && (s.order_end == 0 || now_ts < s.order_end));
            require!(!active, ErrorCode::Frozen);
        }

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

        // ---------- credit / state transition checks ----------
        if credit_flag == 1 {
            let (prev_seq, prev_balance) = match &existing_state {
                None => (0u64, 0u64),
                Some(s) => (s.seq, s.available),
            };
            require!(
                c_prev_seq == prev_seq && c_prev_balance == prev_balance,
                ErrorCode::CreditPrevMismatch
            );
            require!(c_new_seq > c_prev_seq, ErrorCode::CreditSeqNotIncreasing);
            require!(
                c_new_balance >= c_prev_balance,
                ErrorCode::CreditBalanceDecreased
            );
        } else {
            require!(existing_state.is_some(), ErrorCode::AccountMissing);
            let s = existing_state.as_ref().unwrap();
            require!(
                w_prev_seq == s.seq && w_prev_balance == s.available,
                ErrorCode::StatePrevMismatch
            );
        }

        require!(w_new_seq > w_prev_seq, ErrorCode::StateSeqNotIncreasing);
        require!(
            w_prev_balance >= w_new_balance,
            ErrorCode::StateBalanceUnderflow
        );
        require!(
            w_prev_balance - w_new_balance == amount,
            ErrorCode::AmountMismatch
        );
        if credit_flag == 1 {
            require!(
                w_prev_seq == c_new_seq && w_prev_balance == c_new_balance,
                ErrorCode::CreditWithdrawLink
            );
        }

        // ---------- paid bitmap (E70) ----------
        if r.kind == 0 {
            let bit: u8 = if wallet == r.player_a {
                1
            } else if wallet == r.player_b {
                2
            } else {
                0
            };
            require!(bit != 0, ErrorCode::BadPayee);
            let ms = settlement.as_mut().unwrap();
            require!(
                (ms.paid_bitmap & bit) == 0,
                ErrorCode::MatchSettlementMismatch
            );
            ms.paid_bitmap |= bit;
            let required_bits: u8 = if r.result == 2 { 3 } else { bit };
            if (ms.paid_bitmap & required_bits) == required_bits {
                ms.status = 1;
            }
            write_account(
                &ctx.accounts.match_settlement,
                MatchSettlement::DISCRIMINATOR,
                ms,
            )?;
        }

        // ---------- claim write ----------
        create_pda(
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
        let acc_bump =
            Pubkey::find_program_address(&[b"account", wallet.as_ref()], ctx.program_id).1;
        if existing_state.is_none() && credit_flag == 1 {
            create_pda(
                &ctx.accounts.payer,
                &ctx.accounts.account_state,
                8 + AccountState::SIZE,
                &[b"account", wallet.as_ref()],
                acc_bump,
                &ctx.accounts.system_program,
            )?;
        }
        let mut st = match existing_state {
            Some(s) => s,
            None => AccountState {
                version: 2,
                bump: acc_bump,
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

        // frozen check (E45) for both players
        let active_a = (st_a.freeze_kind == 1 && now_ts < st_a.frozen_until)
            || (st_a.freeze_kind == 2 && (st_a.order_end == 0 || now_ts < st_a.order_end));
        require!(!active_a, ErrorCode::Frozen);
        let active_b = (st_b.freeze_kind == 1 && now_ts < st_b.frozen_until)
            || (st_b.freeze_kind == 2 && (st_b.order_end == 0 || now_ts < st_b.order_end));
        require!(!active_b, ErrorCode::Frozen);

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

        // create escrow PDA
        create_pda(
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
            create_pda(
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

        // frozen checks
        let active_a = (st_a.freeze_kind == 1 && now_ts < st_a.frozen_until)
            || (st_a.freeze_kind == 2 && (st_a.order_end == 0 || now_ts < st_a.order_end));
        require!(!active_a, ErrorCode::Frozen);
        let active_b = (st_b.freeze_kind == 1 && now_ts < st_b.frozen_until)
            || (st_b.freeze_kind == 2 && (st_b.order_end == 0 || now_ts < st_b.order_end));
        require!(!active_b, ErrorCode::Frozen);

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

        // Create AccountState if absent.
        if existing_state.is_none() {
            create_pda(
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
}
impl Config {
    pub const SIZE: usize = 743;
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

fn create_pda<'info>(
    payer: &Signer<'info>,
    target: &UncheckedAccount<'info>,
    space: usize,
    seeds: &[&[u8]],
    bump: u8,
    system_program: &Program<'info, System>,
) -> Result<()> {
    let rent = Rent::get()?;
    let lamports = rent.minimum_balance(space);
    let mut all: Vec<&[u8]> = seeds.to_vec();
    let bump_arr = [bump];
    all.push(&bump_arr);
    let signer: &[&[u8]] = &all;
    let signers = &[signer];
    let ix = system_instruction::create_account(
        payer.key,
        target.key,
        lamports,
        space as u64,
        &crate::ID,
    );
    anchor_lang::solana_program::program::invoke_signed(
        &ix,
        &[
            payer.to_account_info(),
            target.to_account_info(),
            system_program.to_account_info(),
        ],
        signers,
    )?;
    Ok(())
}

fn write_account<T: AnchorSerialize>(acc: &UncheckedAccount, disc: &[u8], value: &T) -> Result<()> {
    let mut data = acc.try_borrow_mut_data()?;
    data[0..8].copy_from_slice(disc);
    let mut cursor = &mut data[8..];
    value.serialize(&mut cursor)?;
    Ok(())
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
}
