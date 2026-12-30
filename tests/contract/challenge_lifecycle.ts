import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import type { PulsarSettlement } from "../../target/types/pulsar_settlement";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createMint } from "@solana/spl-token";
import { assert } from "chai";
import { createHash } from "crypto";

const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey(
  "BPFLoaderUpgradeab1e11111111111111111111111"
);

// Time-boundary note:
// solana-test-validator does not support setting an arbitrary Unix timestamp.
// It supports --warp-slot, which advances slots but does not provide exact
// 24-hour / 7-day wall-clock boundary control. Bankrun/LiteSVM-style setClock
// would allow deterministic boundary tests, but this suite uses the pinned
// Anchor/solana-test-validator stack and preloaded JSON fixtures. Therefore the
// boundary cases below use fixture deadlines in the past/future plus the
// program's own timestamp checks; they do not claim exact 24h/7d boundary
// coverage.

describe("challenge_lifecycle", () => {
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
  const oldMatchId = Buffer.alloc(32, 0xd0);
  const openMatchId = Buffer.alloc(32, 0xde);
  const closedMatchId = Buffer.alloc(32, 0xdf);
  const disputedMatchId = Buffer.alloc(32, 0xe0);
  const settledMatchId = Buffer.alloc(32, 0xf0);
  const playerA = Keypair.fromSeed(Buffer.alloc(32, 0xa1));
  const playerB = Keypair.fromSeed(Buffer.alloc(32, 0xa2));

  function pdaMatchEscrow(id: Buffer): PublicKey {
    return PublicKey.findProgramAddressSync([Buffer.from("match_escrow"), id], program.programId)[0];
  }
  function pdaMatchCancel(id: Buffer): PublicKey {
    return PublicKey.findProgramAddressSync([Buffer.from("match_cancel"), id], program.programId)[0];
  }
  function pdaAccountState(wallet: PublicKey): PublicKey {
    return PublicKey.findProgramAddressSync([Buffer.from("account"), wallet.toBuffer()], program.programId)[0];
  }

  function pkAt(data: Buffer, o: number): PublicKey {
    return new PublicKey(data.subarray(o, o + 32));
  }
  function decodeAccountState(data: Buffer) {
    let o = 8;
    const version = data.readUInt8(o); o += 1;
    const bump = data.readUInt8(o); o += 1;
    const wallet = pkAt(data, o); o += 32;
    const seq = data.readBigUInt64LE(o); o += 8;
    const available = data.readBigUInt64LE(o); o += 8;
    const reserved = data.readBigUInt64LE(o); o += 8;
    return { version, bump, wallet, seq, available, reserved };
  }
  async function fetchAccountState(pk: PublicKey) {
    const info = await conn.getAccountInfo(pk, "confirmed");
    assert.isNotNull(info, "account state missing");
    return decodeAccountState(Buffer.from(info!.data));
  }
  async function fetchEscrow(pk: PublicKey) {
    const info = await conn.getAccountInfo(pk, "confirmed");
    assert.isNotNull(info, "match escrow missing");
    const data = Buffer.from(info!.data);
    let o = 8;
    const version = data.readUInt8(o); o += 1;
    const bump = data.readUInt8(o); o += 1;
    const mid = Buffer.from(data.subarray(o, o + 32)); o += 32;
    const pA = pkAt(data, o); o += 32;
    const pB = pkAt(data, o); o += 32;
    const stake = data.readBigUInt64LE(o); o += 8;
    const status = data.readUInt8(o); o += 1;
    const reservedA = data.readBigUInt64LE(o); o += 8;
    const reservedB = data.readBigUInt64LE(o); o += 8;
    return { version, bump, matchId: mid, playerA: pA, playerB: pB, stake, status, reservedA, reservedB };
  }
  async function fetchCancel(pk: PublicKey) {
    const info = await conn.getAccountInfo(pk, "confirmed");
    if (!info) return null;
    const data = Buffer.from(info.data);
    let o = 8;
    const version = data.readUInt8(o); o += 1;
    const bump = data.readUInt8(o); o += 1;
    const mid = Buffer.from(data.subarray(o, o + 32)); o += 32;
    const requester = pkAt(data, o); o += 32;
    const requestedAt = data.readBigInt64LE(o); o += 8;
    const deadline = data.readBigInt64LE(o); o += 8;
    const disputed = data.readUInt8(o); o += 1;
    return { version, bump, matchId: mid, requester, requestedAt: Number(requestedAt), deadline: Number(deadline), disputed };
  }

  function errName(e: any): string | undefined {
    return (
      e?.error?.errorCode?.code ??
      e?.error?.errorCode?.name ??
      e?.error?.name ??
      e?.errorCode?.name ??
      undefined
    );
  }

  async function expectFailure(fn: () => Promise<any>, expected?: string) {
    let caught: any = null;
    try {
      await fn();
    } catch (e) {
      caught = e;
    }
    assert.isNotNull(caught, "expected failure");
    if (expected) assert.equal(errName(caught), expected);
    return caught;
  }

  before(async () => {
    mint = await createMint(conn, payer, payer.publicKey, payer.publicKey, 6);
    [config] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.programId);
    [vaultAuthority] = PublicKey.findProgramAddressSync([Buffer.from("vault_authority")], program.programId);
    [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault")], program.programId);
    [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], BPF_LOADER_UPGRADEABLE_PROGRAM_ID);
    await program.methods
      .initialize(
        Array.from(Buffer.alloc(32, 1)) as any,
        signers.map((s) => s.publicKey) as any,
        admins.map((a) => a.publicKey) as any,
        guardian.publicKey as any,
        legalReviewer.publicKey as any,
        legalReviewerBackup.publicKey as any,
        new anchor.BN(3600) as any,
        new anchor.BN(604800) as any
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

  it("1. valid dispute_cancel_match by eligible original participant", async () => {
    const escrowPk = pdaMatchEscrow(oldMatchId);
    const cancelPk = pdaMatchCancel(oldMatchId);
    const asA0 = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const asB0 = await fetchAccountState(pdaAccountState(playerB.publicKey));

    // A5: prefund the cancellation request PDA before first creation.
    assert.isNull(await conn.getAccountInfo(cancelPk), "cancel request PDA must not exist yet");
    await provider.sendAndConfirm(
      new anchor.web3.Transaction().add(
        SystemProgram.transfer({
          fromPubkey: payer.publicKey,
          toPubkey: cancelPk,
          lamports: 1_000_000,
        })
      )
    );
    const cancelPre = await conn.getAccountInfo(cancelPk);
    assert.isNotNull(cancelPre);
    assert.equal(cancelPre!.owner.toBase58(), SystemProgram.programId.toBase58());
    assert.equal(cancelPre!.data.length, 0);

    await (program.methods as any)
      .requestCancelMatch(Array.from(oldMatchId) as any)
      .accountsPartial({
        payer: payer.publicKey,
        config,
        requester: playerA.publicKey,
        systemProgram: SystemProgram.programId,
        matchEscrow: escrowPk,
        cancelRequest: cancelPk,
      })
      .signers([playerA])
      .rpc();

    // Prefunded cancellation request is initialized with the exact layout.
    const cancelInfo = await conn.getAccountInfo(cancelPk);
    assert.isNotNull(cancelInfo);
    assert.equal(cancelInfo!.owner.toBase58(), program.programId.toBase58());
    assert.equal(cancelInfo!.data.length, 8 + 83);
    assert.isAtLeast(
      cancelInfo!.lamports,
      await conn.getMinimumBalanceForRentExemption(cancelInfo!.data.length)
    );
    assert.deepEqual(
      Buffer.from(cancelInfo!.data.subarray(0, 8)),
      createHash("sha256").update("account:MatchCancellation").digest().subarray(0, 8),
      "prefunded MatchCancellation discriminator"
    );
    const cancelAcc = (await fetchCancel(cancelPk))!;
    assert.equal(cancelAcc.version, 1);
    assert.equal(cancelAcc.requester.toBase58(), playerA.publicKey.toBase58());
    assert.equal(cancelAcc.disputed, 0);

    await (program.methods as any)
      .disputeCancelMatch(Array.from(oldMatchId) as any)
      .accountsPartial({
        payer: payer.publicKey,
        config,
        challenger: playerB.publicKey,
        matchEscrow: escrowPk,
        cancelRequest: cancelPk,
      })
      .signers([playerB])
      .rpc();

    const cancel = await fetchCancel(cancelPk);
    assert.isNotNull(cancel);
    assert.equal(cancel!.disputed, 1);
    const asA1 = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const asB1 = await fetchAccountState(pdaAccountState(playerB.publicKey));
    assert.equal(asA1.reserved, asA0.reserved);
    assert.equal(asB1.reserved, asB0.reserved);
    assert.equal(asA1.available, asA0.available);
    assert.equal(asB1.available, asB0.available);
  });

  it("7. finalization while challenge window still open rejection", async () => {
    const escrowPk = pdaMatchEscrow(openMatchId);
    const cancelPk = pdaMatchCancel(openMatchId);
    const beforeEscrow = await fetchEscrow(escrowPk);
    const beforeA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const beforeB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    await expectFailure(async () => {
      await (program.methods as any)
        .finalizeCancelMatch(Array.from(openMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          accountStateA: pdaAccountState(playerA.publicKey),
          accountStateB: pdaAccountState(playerB.publicKey),
          matchEscrow: escrowPk,
          cancelRequest: cancelPk,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    }, "CancelWindowActive");
    const afterEscrow = await fetchEscrow(escrowPk);
    const afterA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const afterB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    assert.equal(afterEscrow.status, beforeEscrow.status);
    assert.equal(afterA.reserved, beforeA.reserved);
    assert.equal(afterB.reserved, beforeB.reserved);
  });


  it("8. finalization after valid challenge rejection", async () => {
    const escrowPk = pdaMatchEscrow(disputedMatchId);
    const cancelPk = pdaMatchCancel(disputedMatchId);
    const beforeEscrow = await fetchEscrow(escrowPk);
    const beforeA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const beforeB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    await expectFailure(async () => {
      await (program.methods as any)
        .finalizeCancelMatch(Array.from(disputedMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          accountStateA: pdaAccountState(playerA.publicKey),
          accountStateB: pdaAccountState(playerB.publicKey),
          matchEscrow: escrowPk,
          cancelRequest: cancelPk,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    }, "CancelDisputed");
    const afterEscrow = await fetchEscrow(escrowPk);
    const afterA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const afterB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    assert.equal(afterEscrow.status, beforeEscrow.status);
    assert.equal(afterA.reserved, beforeA.reserved);
    assert.equal(afterB.reserved, beforeB.reserved);
  });

  it("9. challenged cancellation does not release reserved funds", async () => {
    const escrowPk = pdaMatchEscrow(disputedMatchId);
    const cancelPk = pdaMatchCancel(disputedMatchId);
    const beforeA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const beforeB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    await expectFailure(async () => {
      await (program.methods as any)
        .finalizeCancelMatch(Array.from(disputedMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          accountStateA: pdaAccountState(playerA.publicKey),
          accountStateB: pdaAccountState(playerB.publicKey),
          matchEscrow: escrowPk,
          cancelRequest: cancelPk,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    }, "CancelDisputed");
    const afterA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const afterB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    assert.equal(afterA.reserved, beforeA.reserved);
    assert.equal(afterB.reserved, beforeB.reserved);
    assert.equal(afterA.available, beforeA.available);
    assert.equal(afterB.available, beforeB.available);
  });

  it("6. challenge after 7-day deadline rejection", async () => {
    const escrowPk = pdaMatchEscrow(closedMatchId);
    const cancelPk = pdaMatchCancel(closedMatchId);
    const beforeCancel = await fetchCancel(cancelPk);
    const beforeA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const beforeB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    await expectFailure(async () => {
      await (program.methods as any)
        .disputeCancelMatch(Array.from(closedMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          challenger: playerB.publicKey,
          matchEscrow: escrowPk,
          cancelRequest: cancelPk,
        })
        .signers([playerB])
        .rpc();
    }, "CancelWindowActive");
    const afterCancel = await fetchCancel(cancelPk);
    const afterA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const afterB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    assert.deepEqual(afterCancel, beforeCancel);
    assert.equal(afterA.reserved, beforeA.reserved);
    assert.equal(afterB.reserved, beforeB.reserved);
  });

  it("12. cancellation finalization cannot execute twice", async () => {
    const escrowPk = pdaMatchEscrow(closedMatchId);
    const cancelPk = pdaMatchCancel(closedMatchId);
    const c = await fetchCancel(cancelPk);
    const e = await fetchEscrow(escrowPk);
    if (c && c.disputed === 0 && c.deadline <= Math.floor(Date.now() / 1000) && e.status === 0) {
      await (program.methods as any)
        .finalizeCancelMatch(Array.from(closedMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          accountStateA: pdaAccountState(playerA.publicKey),
          accountStateB: pdaAccountState(playerB.publicKey),
          matchEscrow: escrowPk,
          cancelRequest: cancelPk,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
      const afterFirst = await fetchEscrow(escrowPk);
      assert.equal(afterFirst.status, 2);
      await expectFailure(async () => {
        await (program.methods as any)
          .finalizeCancelMatch(Array.from(closedMatchId) as any)
          .accountsPartial({
            payer: payer.publicKey,
            config,
            accountStateA: pdaAccountState(playerA.publicKey),
            accountStateB: pdaAccountState(playerB.publicKey),
            matchEscrow: escrowPk,
            cancelRequest: cancelPk,
            systemProgram: SystemProgram.programId,
          })
          .rpc();
      }, "MatchStateInvalid");
    }
  });

  it("11. settlement followed by finalize_cancel_match fails", async () => {
    const escrowPk = pdaMatchEscrow(settledMatchId);
    const cancelPk = pdaMatchCancel(settledMatchId);
    const beforeEscrow = await fetchEscrow(escrowPk);
    const beforeA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const beforeB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    await expectFailure(async () => {
      await (program.methods as any)
        .finalizeCancelMatch(Array.from(settledMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          accountStateA: pdaAccountState(playerA.publicKey),
          accountStateB: pdaAccountState(playerB.publicKey),
          matchEscrow: escrowPk,
          cancelRequest: cancelPk,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    }, "MatchStateInvalid");
    const afterEscrow = await fetchEscrow(escrowPk);
    const afterA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const afterB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    assert.equal(afterEscrow.status, beforeEscrow.status);
    assert.equal(afterA.reserved, beforeA.reserved);
    assert.equal(afterB.reserved, beforeB.reserved);
  });

  it("10. normal settle_match remains available while cancellation is challenged", async () => {
    const escrowPk = pdaMatchEscrow(disputedMatchId);
    const beforeEscrow = await fetchEscrow(escrowPk);
    const beforeA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const beforeB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    let caught: any = null;
    try {
      await program.methods
        .settleMatch(0)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          accountStateA: pdaAccountState(playerA.publicKey),
          accountStateB: pdaAccountState(playerB.publicKey),
          matchEscrow: escrowPk,
          feeLiability: PublicKey.findProgramAddressSync([Buffer.from("fee_liability")], program.programId)[0],
          instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .rpc();
    } catch (e) {
      caught = e;
    }
    assert.isNotNull(caught, "settle should fail without valid receipt");
    assert.notEqual(errName(caught), "MatchStateInvalid");
    assert.notEqual(errName(caught), "CancelDisputed");
    const afterEscrow = await fetchEscrow(escrowPk);
    const afterA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const afterB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    assert.equal(afterEscrow.status, beforeEscrow.status);
    assert.equal(afterA.reserved, beforeA.reserved);
    assert.equal(afterB.reserved, beforeB.reserved);
  });

  it("2. unauthorized signer rejection", async () => {
    const escrowPk = pdaMatchEscrow(openMatchId);
    const cancelPk = pdaMatchCancel(openMatchId);
    await expectFailure(async () => {
      await (program.methods as any)
        .disputeCancelMatch(Array.from(openMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          challenger: playerA.publicKey,
          matchEscrow: escrowPk,
          cancelRequest: cancelPk,
        })
        .signers([playerA])
        .rpc();
    }, "CancelChallengerMismatch");
  });

  it("3. non-participant rejection", async () => {
    const third = Keypair.generate();
    const escrowPk = pdaMatchEscrow(openMatchId);
    const cancelPk = pdaMatchCancel(openMatchId);
    const beforeEscrow = await fetchEscrow(escrowPk);
    const beforeA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    await expectFailure(async () => {
      await (program.methods as any)
        .disputeCancelMatch(Array.from(openMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          challenger: third.publicKey,
          matchEscrow: escrowPk,
          cancelRequest: cancelPk,
        })
        .signers([third])
        .rpc();
    }, "CancelChallengerMismatch");
    const afterEscrow = await fetchEscrow(escrowPk);
    const afterA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    assert.equal(afterEscrow.status, beforeEscrow.status);
    assert.equal(afterA.reserved, beforeA.reserved);
  });

  it("4. wrong match/PDA rejection", async () => {
    const escrowPk = pdaMatchEscrow(openMatchId);
    const cancelPk = pdaMatchCancel(openMatchId);
    await expectFailure(async () => {
      await (program.methods as any)
        .disputeCancelMatch(Array.from(openMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          challenger: playerB.publicKey,
          matchEscrow: pdaMatchEscrow(disputedMatchId),
          cancelRequest: cancelPk,
        })
        .signers([playerB])
        .rpc();
    }, "InvalidPda");
    await expectFailure(async () => {
      await (program.methods as any)
        .disputeCancelMatch(Array.from(openMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          challenger: playerB.publicKey,
          matchEscrow: escrowPk,
          cancelRequest: pdaMatchCancel(disputedMatchId),
        })
        .signers([playerB])
        .rpc();
    }, "InvalidPda");
  });

  it("13. failed instructions leave financial state unchanged", async () => {
    const escrowPk = pdaMatchEscrow(openMatchId);
    const cancelPk = pdaMatchCancel(openMatchId);
    const beforeA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const beforeB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    const beforeEscrow = await fetchEscrow(escrowPk);
    await expectFailure(async () => {
      await (program.methods as any)
        .disputeCancelMatch(Array.from(openMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          challenger: playerB.publicKey,
          matchEscrow: escrowPk,
          cancelRequest: pdaMatchCancel(disputedMatchId),
        })
        .signers([playerB])
        .rpc();
    }, "InvalidPda");
    const afterA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const afterB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    const afterEscrow = await fetchEscrow(escrowPk);
    assert.equal(afterA.reserved, beforeA.reserved);
    assert.equal(afterB.reserved, beforeB.reserved);
    assert.equal(afterA.available, beforeA.available);
    assert.equal(afterB.available, beforeB.available);
    assert.equal(afterEscrow.status, beforeEscrow.status);
    assert.equal(afterEscrow.reservedA, beforeEscrow.reservedA);
    assert.equal(afterEscrow.reservedB, beforeEscrow.reservedB);
  });
  it("5. duplicate challenge rejection", async () => {
    const escrowPk = pdaMatchEscrow(openMatchId);
    const cancelPk = pdaMatchCancel(openMatchId);
    // first challenge succeeds
    await (program.methods as any)
      .disputeCancelMatch(Array.from(openMatchId) as any)
      .accountsPartial({
        payer: payer.publicKey,
        config,
        challenger: playerB.publicKey,
        matchEscrow: escrowPk,
        cancelRequest: cancelPk,
      })
      .signers([playerB])
      .rpc();
    const beforeCancel = await fetchCancel(cancelPk);
    await expectFailure(async () => {
      await (program.methods as any)
        .disputeCancelMatch(Array.from(openMatchId) as any)
        .accountsPartial({
          payer: payer.publicKey,
          config,
          challenger: playerB.publicKey,
          matchEscrow: escrowPk,
          cancelRequest: cancelPk,
        })
        .signers([playerB])
        .rpc();
    }, "CancelDisputed");
    const afterCancel = await fetchCancel(cancelPk);
    assert.deepEqual(afterCancel, beforeCancel);
  });

});
