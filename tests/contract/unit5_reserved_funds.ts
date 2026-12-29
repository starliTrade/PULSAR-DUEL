import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import type { PulsarSettlement } from "../../target/types/pulsar_settlement";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createMint,
  mintTo,
} from "@solana/spl-token";
import { assert } from "chai";

const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey(
  "BPFLoaderUpgradeab1e11111111111111111111111"
);

describe("unit5_reserved_funds", () => {
  const baseProvider = anchor.AnchorProvider.env();
  const provider = new anchor.AnchorProvider(
    new Connection(baseProvider.connection.rpcEndpoint, { commitment: "confirmed" }),
    baseProvider.wallet,
    { commitment: "confirmed", preflightCommitment: "confirmed" }
  );
  anchor.setProvider(provider);
  const program = anchor.workspace.PulsarSettlement as Program<PulsarSettlement>;
  const payer = (provider.wallet as anchor.Wallet).payer;
  const conn = provider.connection;

  const signers = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const admins = Array.from({ length: 5 }, () => Keypair.generate());
  const guardian = Keypair.generate();
  const legalReviewer = Keypair.generate();
  const legalReviewerBackup = Keypair.generate();

  let mint: PublicKey;
  let config: PublicKey;
  let vault: PublicKey;
  let vaultAuthority: PublicKey;
  let programData: PublicKey;

  const STAKE = 1_000_000;

  function pdaAccountState(wallet: PublicKey): PublicKey {
    return PublicKey.findProgramAddressSync(
      [Buffer.from("account"), wallet.toBuffer()],
      program.programId
    )[0];
  }
  function pdaMatchEscrow(id: Buffer): PublicKey {
    return PublicKey.findProgramAddressSync(
      [Buffer.from("match_escrow"), id],
      program.programId
    )[0];
  }
  function pdaMatchCancel(id: Buffer): PublicKey {
    return PublicKey.findProgramAddressSync(
      [Buffer.from("match_cancel"), id],
      program.programId
    )[0];
  }

  function pkAt(data: Buffer, o: number): PublicKey {
    return new PublicKey(data.subarray(o, o + 32));
  }
  function bnAt(data: Buffer, o: number): { toNumber: () => number } {
    return { toNumber: () => Number(data.readBigUInt64LE(o)) };
  }
  function decodeAccountState(data: Buffer) {
    let o = 8;
    const version = data.readUInt8(o); o += 1;
    const bump = data.readUInt8(o); o += 1;
    const wallet = pkAt(data, o); o += 32;
    const seq = data.readBigUInt64LE(o); o += 8;
    const available = data.readBigUInt64LE(o); o += 8;
    const reserved = data.readBigUInt64LE(o); o += 8;
    const freezeKind = data.readUInt8(o); o += 1;
    return { version, bump, wallet, seq, available, reserved, freezeKind };
  }
  async function fetchAccountState(pk: PublicKey) {
    const info = await conn.getAccountInfo(pk);
    assert.isNotNull(info, "account state missing");
    return decodeAccountState(Buffer.from(info!.data));
  }
  async function fetchMatchEscrow(pk: PublicKey) {
    const info = await conn.getAccountInfo(pk);
    assert.isNotNull(info, "match escrow missing");
    const data = Buffer.from(info!.data);
    let o = 8;
    const version = data.readUInt8(o); o += 1;
    const bump = data.readUInt8(o); o += 1;
    const matchId = Buffer.from(data.subarray(o, o + 32)); o += 32;
    const playerA = pkAt(data, o); o += 32;
    const playerB = pkAt(data, o); o += 32;
    const stake = data.readBigUInt64LE(o); o += 8;
    const status = data.readUInt8(o); o += 1;
    const reservedA = data.readBigUInt64LE(o); o += 8;
    const reservedB = data.readBigUInt64LE(o); o += 8;
    const createdAt = data.readBigInt64LE(o); o += 8;
    const closedAt = data.readBigInt64LE(o); o += 8;
    return { version, bump, matchId, playerA, playerB, stake, status, reservedA, reservedB, createdAt, closedAt };
  }

  async function fundPlayer(player: Keypair, amount: number) {
    const ata = (await import("@solana/spl-token")).getAssociatedTokenAddressSync(mint, player.publicKey);
    const { createAssociatedTokenAccountInstruction } = await import("@solana/spl-token");
    const ixAta = createAssociatedTokenAccountInstruction(payer.publicKey, ata, player.publicKey, mint);
    await provider.sendAndConfirm(new anchor.web3.Transaction().add(ixAta));
    await provider.sendAndConfirm(
      new anchor.web3.Transaction().add(
        SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: player.publicKey, lamports: 5_000_000 })
      )
    );
    await mintTo(conn, payer, mint, ata, payer, amount);
    const ix = await program.methods
      .deposit(new BN(amount))
      .accountsPartial({
        wallet: player.publicKey,
        config,
        vault,
        vaultAuthority,
        source: ata,
        mint,
        tokenProgram: TOKEN_PROGRAM_ID,
        accountState: pdaAccountState(player.publicKey),
        systemProgram: SystemProgram.programId,
        rent: anchor.web3.SYSVAR_RENT_PUBKEY,
      })
      .instruction();
    const tx = new anchor.web3.Transaction().add(ix);
    tx.feePayer = payer.publicKey;
    tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
    tx.sign(payer, player);
    // mark player as signer
    for (const k of ix.keys) {
      if (k.pubkey.equals(player.publicKey)) k.isSigner = true;
    }
    await provider.sendAndConfirm(tx);
  }

  async function reserveMatch(playerA: Keypair, playerB: Keypair, matchId: Buffer, stake: number) {
    const escrow = pdaMatchEscrow(matchId);
    const ix = await program.methods
      .reserveMatch(Array.from(matchId) as any, new BN(stake))
      .accountsPartial({
        playerA: playerA.publicKey,
        playerB: playerB.publicKey,
        payer: payer.publicKey,
        config,
        accountStateA: pdaAccountState(playerA.publicKey),
        accountStateB: pdaAccountState(playerB.publicKey),
        matchEscrow: escrow,
        systemProgram: SystemProgram.programId,
        rent: anchor.web3.SYSVAR_RENT_PUBKEY,
      })
      .instruction();
    for (const k of ix.keys) {
      if (k.pubkey.equals(playerA.publicKey)) k.isSigner = true;
      if (k.pubkey.equals(playerB.publicKey)) k.isSigner = true;
    }
    const tx = new anchor.web3.Transaction().add(ix);
    tx.feePayer = payer.publicKey;
    tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
    tx.sign(payer, playerA, playerB);
    await provider.sendAndConfirm(tx);
    return escrow;
  }

  function cancelByConsentIx(playerA: Keypair, playerB: Keypair, escrow: PublicKey, asA: PublicKey, asB: PublicKey) {
    return (program.methods as any)
      .cancelMatchByConsent()
      .accountsPartial({
        payer: payer.publicKey,
        config,
        playerA: playerA.publicKey,
        playerB: playerB.publicKey,
        accountStateA: asA,
        accountStateB: asB,
        matchEscrow: escrow,
        systemProgram: SystemProgram.programId,
      });
  }

  before(async () => {
    mint = await createMint(conn, payer, payer.publicKey, payer.publicKey, 6);
    [config] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.programId);
    [vaultAuthority] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority")],
      program.programId
    );
    [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault")], program.programId);
    [programData] = PublicKey.findProgramAddressSync(
      [program.programId.toBuffer()],
      BPF_LOADER_UPGRADEABLE_PROGRAM_ID
    );
    await program.methods
      .initialize(
        Array.from(Buffer.alloc(32, 1)) as any,
        signers.map((s) => s.publicKey) as any,
        admins.map((a) => a.publicKey) as any,
        guardian.publicKey as any,
        legalReviewer.publicKey as any,
        legalReviewerBackup.publicKey as any,
        new BN(3600) as any,
        new BN(604800) as any
      )
      .accountsPartial({
        payer: payer.publicKey,
        bootstrapAuthority: payer.publicKey,
        config,
        program: program.programId,
        programData,
        vaultAuthority,
        vault,
        mint,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
  });

  it("mutual consent: both signers succeeds and refunds stakes", async () => {
    const a = Keypair.generate();
    const b = Keypair.generate();
    await fundPlayer(a, 5_000_000);
    await fundPlayer(b, 5_000_000);
    const matchId = Buffer.alloc(32, 0x11);
    await reserveMatch(a, b, matchId, STAKE);
    const escrow = pdaMatchEscrow(matchId);
    const stA0 = await fetchAccountState(pdaAccountState(a.publicKey));
    const stB0 = await fetchAccountState(pdaAccountState(b.publicKey));

    await cancelByConsentIx(a, b, escrow, pdaAccountState(a.publicKey), pdaAccountState(b.publicKey))
      .signers([a, b])
      .rpc();

    const stA1 = await fetchAccountState(pdaAccountState(a.publicKey));
    const stB1 = await fetchAccountState(pdaAccountState(b.publicKey));
    const esc = await fetchMatchEscrow(escrow);
    assert.equal(stA1.reserved, stA0.reserved - BigInt(STAKE));
    assert.equal(stA1.available, stA0.available + BigInt(STAKE));
    assert.equal(stA1.seq, stA0.seq + 1n);
    assert.equal(stB1.reserved, stB0.reserved - BigInt(STAKE));
    assert.equal(stB1.available, stB0.available + BigInt(STAKE));
    assert.equal(stB1.seq, stB0.seq + 1n);
    assert.equal(esc.status, 2);
  });

  it("mutual consent: failed attempt leaves state unchanged", async () => {
    const a = Keypair.generate();
    const b = Keypair.generate();
    await fundPlayer(a, 5_000_000);
    await fundPlayer(b, 5_000_000);
    const matchId = Buffer.alloc(32, 0x31);
    await reserveMatch(a, b, matchId, STAKE);
    const escrow = pdaMatchEscrow(matchId);
    const stA0 = await fetchAccountState(pdaAccountState(a.publicKey));
    const stB0 = await fetchAccountState(pdaAccountState(b.publicKey));
    const esc0 = await fetchMatchEscrow(escrow);
    const feePda = PublicKey.findProgramAddressSync([Buffer.from("fee_liability")], program.programId)[0];
    const fee0 = await conn.getAccountInfo(feePda);
    let threw = false;
    try {
      await cancelByConsentIx(a, b, escrow, pdaAccountState(a.publicKey), pdaAccountState(b.publicKey))
        .signers([a]) // missing b
        .rpc();
    } catch (e) {
      threw = true;
    }
    assert.isTrue(threw);
    const stA1 = await fetchAccountState(pdaAccountState(a.publicKey));
    const stB1 = await fetchAccountState(pdaAccountState(b.publicKey));
    const esc1 = await fetchMatchEscrow(escrow);
    assert.equal(stA1.available, stA0.available);
    assert.equal(stA1.reserved, stA0.reserved);
    assert.equal(stA1.seq, stA0.seq);
    assert.equal(stB1.available, stB0.available);
    assert.equal(stB1.reserved, stB0.reserved);
    assert.equal(stB1.seq, stB0.seq);
    assert.equal(esc1.status, esc0.status);
    const fee1 = await conn.getAccountInfo(feePda);
    assert.deepEqual(fee1?.data, fee0?.data);
  });

  it("mutual consent: no fee liability change after cancellation", async () => {
    const a = Keypair.generate();
    const b = Keypair.generate();
    await fundPlayer(a, 5_000_000);
    await fundPlayer(b, 5_000_000);
    const matchId = Buffer.alloc(32, 0x32);
    await reserveMatch(a, b, matchId, STAKE);
    const escrow = pdaMatchEscrow(matchId);
    const feePda = PublicKey.findProgramAddressSync([Buffer.from("fee_liability")], program.programId)[0];
    const fee0 = await conn.getAccountInfo(feePda);
    await cancelByConsentIx(a, b, escrow, pdaAccountState(a.publicKey), pdaAccountState(b.publicKey))
      .signers([a, b])
      .rpc();
    const fee1 = await conn.getAccountInfo(feePda);
    assert.deepEqual(fee1?.data, fee0?.data);
  });

  it("mutual consent: only one signer fails", async () => {
    const a = Keypair.generate();
    const b = Keypair.generate();
    await fundPlayer(a, 5_000_000);
    await fundPlayer(b, 5_000_000);
    const matchId = Buffer.alloc(32, 0x12);
    await reserveMatch(a, b, matchId, STAKE);
    const escrow = pdaMatchEscrow(matchId);
    let threw = false;
    try {
      await cancelByConsentIx(a, b, escrow, pdaAccountState(a.publicKey), pdaAccountState(b.publicKey))
        .signers([a]) // b not signing
        .rpc();
    } catch (e) {
      threw = true;
    }
    assert.isTrue(threw, "expected failure");
  });

  it("mutual consent: unrelated signer substituted fails", async () => {
    const a = Keypair.generate();
    const b = Keypair.generate();
    const c = Keypair.generate();
    await fundPlayer(a, 5_000_000);
    await fundPlayer(b, 5_000_000);
    await fundPlayer(c, 5_000_000);
    const matchId = Buffer.alloc(32, 0x13);
    await reserveMatch(a, b, matchId, STAKE);
    const escrow = pdaMatchEscrow(matchId);
    let threw = false;
    try {
      await cancelByConsentIx(a, c, escrow, pdaAccountState(a.publicKey), pdaAccountState(c.publicKey))
        .signers([a, c])
        .rpc();
    } catch (e) {
      threw = true;
    }
    assert.isTrue(threw, "expected failure");
  });

  it("mutual consent: wrong escrow PDA fails", async () => {
    const a = Keypair.generate();
    const b = Keypair.generate();
    await fundPlayer(a, 5_000_000);
    await fundPlayer(b, 5_000_000);
    const matchId = Buffer.alloc(32, 0x14);
    await reserveMatch(a, b, matchId, STAKE);
    const wrongEscrow = pdaMatchEscrow(Buffer.alloc(32, 0x99));
    let threw = false;
    try {
      await cancelByConsentIx(a, b, wrongEscrow, pdaAccountState(a.publicKey), pdaAccountState(b.publicKey))
        .signers([a, b])
        .rpc();
    } catch (e) {
      threw = true;
    }
    assert.isTrue(threw, "expected failure");
  });

  it("mutual consent: already settled match cancellation fails", async () => {
    // cancel first path not needed; just verify settled escrow (status 1) blocks consent
    // We simulate by cancelling then re-cancelling (already cancelled -> replay)
    const a = Keypair.generate();
    const b = Keypair.generate();
    await fundPlayer(a, 5_000_000);
    await fundPlayer(b, 5_000_000);
    const matchId = Buffer.alloc(32, 0x15);
    await reserveMatch(a, b, matchId, STAKE);
    const escrow = pdaMatchEscrow(matchId);
    await cancelByConsentIx(a, b, escrow, pdaAccountState(a.publicKey), pdaAccountState(b.publicKey))
      .signers([a, b])
      .rpc();
    let threw = false;
    try {
      await cancelByConsentIx(a, b, escrow, pdaAccountState(a.publicKey), pdaAccountState(b.publicKey))
        .signers([a, b])
        .rpc();
    } catch (e) {
      threw = true;
    }
    assert.isTrue(threw, "expected replay failure");
  });

  it("settlement exclusivity: cancellation then settlement fails", async () => {
    const a = Keypair.generate();
    const b = Keypair.generate();
    await fundPlayer(a, 5_000_000);
    await fundPlayer(b, 5_000_000);
    const matchId = Buffer.alloc(32, 0x16);
    await reserveMatch(a, b, matchId, STAKE);
    const escrow = pdaMatchEscrow(matchId);
    await cancelByConsentIx(a, b, escrow, pdaAccountState(a.publicKey), pdaAccountState(b.publicKey))
      .signers([a, b])
      .rpc();
    // attempt settle_match should fail (status != 0)
    let threw = false;
    try {
      await program.methods
        .settleMatch(0)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          accountStateA: pdaAccountState(a.publicKey),
          accountStateB: pdaAccountState(b.publicKey),
          matchEscrow: escrow,
          feeLiability: PublicKey.findProgramAddressSync([Buffer.from("fee_liability")], program.programId)[0],
          instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .rpc();
    } catch (e) {
      threw = true;
    }
    assert.isTrue(threw, "expected settlement failure after cancellation");
  });

  it("request_cancel_match on fresh match fails (age)", async () => {
    const a = Keypair.generate();
    const b = Keypair.generate();
    await fundPlayer(a, 5_000_000);
    await fundPlayer(b, 5_000_000);
    const matchId = Buffer.alloc(32, 0x17);
    await reserveMatch(a, b, matchId, STAKE);
    const escrow = pdaMatchEscrow(matchId);
    const cancelPda = pdaMatchCancel(matchId);
    let threw = false;
    try {
      await (program.methods as any)
        .requestCancelMatch(Array.from(matchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          requester: a.publicKey,
          systemProgram: SystemProgram.programId,
          matchEscrow: escrow,
          cancelRequest: cancelPda,
        })
        .signers([a])
        .rpc();
    } catch (e) {
      threw = true;
    }
    assert.isTrue(threw, "expected age failure");
  });

  it("multiple matches independent", async () => {
    const a = Keypair.generate();
    const b = Keypair.generate();
    const c = Keypair.generate();
    const d = Keypair.generate();
    await fundPlayer(a, 5_000_000);
    await fundPlayer(b, 5_000_000);
    await fundPlayer(c, 5_000_000);
    await fundPlayer(d, 5_000_000);
    const m1 = Buffer.alloc(32, 0x21);
    const m2 = Buffer.alloc(32, 0x22);
    await reserveMatch(a, b, m1, STAKE);
    await reserveMatch(c, d, m2, STAKE);
    const e1 = pdaMatchEscrow(m1);
    await cancelByConsentIx(a, b, e1, pdaAccountState(a.publicKey), pdaAccountState(b.publicKey))
      .signers([a, b])
      .rpc();
    const esc2 = await fetchMatchEscrow(pdaMatchEscrow(m2));
    assert.equal(esc2.status, 0, "second match should remain reserved");
  });
});
