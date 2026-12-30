import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import type { PulsarSettlement } from "../../target/types/pulsar_settlement";
import {
  Connection,
  Ed25519Program,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createMint, createAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { assert } from "chai";
import { createHash } from "crypto";
import { ed25519 } from "@noble/curves/ed25519";

const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey(
  "BPFLoaderUpgradeab1e11111111111111111111111"
);

const signers = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
const admins = Array.from({ length: 5 }, () => Keypair.generate());
const guardian = Keypair.generate();
const legalReviewer = Keypair.generate();
const legalReviewerBackup = Keypair.generate();

const playerA = Keypair.fromSeed(Buffer.alloc(32, 0xa1));
const playerB = Keypair.fromSeed(Buffer.alloc(32, 0xa2));

let baseProvider: anchor.AnchorProvider;
let provider: anchor.AnchorProvider;
let program: Program<PulsarSettlement>;
let payer: any;
let conn: Connection;
let mint: PublicKey;
let config: PublicKey;
let vault: PublicKey;
let vaultAuthority: PublicKey;
let programData: PublicKey;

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
  if (!info) throw new Error("account state missing");
  return decodeAccountState(Buffer.from(info.data));
}
async function fetchEscrow(pk: PublicKey) {
  const info = await conn.getAccountInfo(pk, "confirmed");
  if (!info) throw new Error("match escrow missing");
  const data = Buffer.from(info.data);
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
    undefined
  );
}
function errorLogs(e: any): string[] {
  const candidates = [
    e?.transactionLogs,
    e?.logs,
    e?.transactionError?.logs,
    e?.error?.logs,
    e?.error?.transactionLogs,
  ];
  for (const c of candidates) {
    if (Array.isArray(c)) return c.map((v) => String(v));
    if (typeof c === "string") return c.split("\n");
  }
  return [];
}
function idlErrorCode(name: string): number | undefined {
  const errors = ((program as any)?.idl?.errors ?? []) as { code: number; name: string }[];
  return errors.find((e) => e.name === name)?.code;
}
function idlErrorName(code: number): string | undefined {
  const errors = ((program as any)?.idl?.errors ?? []) as { code: number; name: string }[];
  return errors.find((e) => e.code === code)?.name;
}
type ObservedProgramError = {
  name?: string;
  code?: number;
  customCode?: number;
  instructionIndex?: number;
  logs: string[];
  detail: string;
};
function observeProgramError(e: any): ObservedProgramError {
  const logs = errorLogs(e);
  const detail = [
    `constructor=${e?.constructor?.name ?? typeof e}`,
    `message=${String(e?.message ?? "")}`,
    `transactionMessage=${String(e?.transactionError?.message ?? e?.transactionMessage ?? "")}`,
    `name=${String(e?.name ?? "")}`,
    `logs=${logs.join("\n")}`,
  ].join("\n");
  const text = [
    logs.join("\n"),
    String(e?.message ?? ""),
    String(e?.transactionError?.message ?? e?.transactionMessage ?? ""),
  ].join("\n");
  const anchor = text.match(/Error Code:\s*(\w+)\.\s*Error Number:\s*(\d+)/);
  const custom = text.match(/custom program error: 0x([0-9a-fA-F]+)/);
  const ix = text.match(/Error processing Instruction (\d+)/);
  const customCode = custom ? parseInt(custom[1], 16) : undefined;
  const directName = errName(e);
  const name =
    directName ??
    anchor?.[1] ??
    (customCode !== undefined ? idlErrorName(customCode) : undefined);
  const code = anchor ? Number(anchor[2]) : customCode;
  return {
    name,
    code,
    customCode,
    instructionIndex: ix ? Number(ix[1]) : undefined,
    logs,
    detail,
  };
}
async function expectFailure(fn: () => Promise<any>, expected?: string) {
  let caught: any = null;
  try { await fn(); } catch (e) { caught = e; }
  assert.isNotNull(caught, "expected failure");
  if (expected) assert.equal(errName(caught), expected);
  return caught;
}

function u64Buf(n: number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}
function i64Buf(n: number | bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n));
  return b;
}
function buildEd25519Ix(
  pubkeys: Uint8Array[],
  message: Buffer,
  sigs: Uint8Array[]
): TransactionInstruction {
  const num = sigs.length;
  const headerSize = 2 + num * 14;
  let cursor = headerSize;
  const sigOffs: number[] = [];
  const pkOffs: number[] = [];
  for (let i = 0; i < num; i++) {
    sigOffs.push(cursor);
    cursor += 64;
    pkOffs.push(cursor);
    cursor += 32;
  }
  const msgOff = cursor;
  const total = cursor + message.length;
  const buf = Buffer.alloc(total);
  buf[0] = num;
  buf[1] = 0;
  let o = 2;
  for (let i = 0; i < num; i++) {
    buf.writeUInt16LE(sigOffs[i], o);
    o += 2;
    buf.writeUInt16LE(0xffff, o);
    o += 2;
    buf.writeUInt16LE(pkOffs[i], o);
    o += 2;
    buf.writeUInt16LE(0xffff, o);
    o += 2;
    buf.writeUInt16LE(msgOff, o);
    o += 2;
    buf.writeUInt16LE(message.length, o);
    o += 2;
    buf.writeUInt16LE(0xffff, o);
    o += 2;
  }
  for (let i = 0; i < num; i++) {
    Buffer.from(sigs[i]).copy(buf, sigOffs[i]);
    Buffer.from(pubkeys[i]).copy(buf, pkOffs[i]);
  }
  Buffer.from(message).copy(buf, msgOff);
  return new TransactionInstruction({
    keys: [],
    programId: Ed25519Program.programId,
    data: buf,
  });
}

const STAKE = 1_000_000;
const oldMatchId = Buffer.alloc(32, 0xd0);
const disputedMatchId = Buffer.alloc(32, 0xe0);

describe("D17: disputed cancellation consent recovery flow", () => {
  before(async () => {
    baseProvider = anchor.AnchorProvider.env();
    provider = new anchor.AnchorProvider(
      new Connection(baseProvider.connection.rpcEndpoint, { commitment: "confirmed" }),
      baseProvider.wallet,
      { commitment: "confirmed", preflightCommitment: "confirmed" }
    );
    anchor.setProvider(provider);
    program = anchor.workspace.PulsarSettlement as Program<PulsarSettlement>;
    payer = (provider.wallet as anchor.Wallet).payer;
    conn = provider.connection;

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

  it("D17.1 request_cancel_match and dispute_cancel_match sets disputed=1 with reserved unchanged", async () => {
    // A5: prefund cancellation request PDA before first creation.
    const cancelPk = pdaMatchCancel(oldMatchId);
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

    await (program.methods as any)
      .requestCancelMatch(Array.from(oldMatchId) as any)
      .accountsPartial({
        payer: payer.publicKey,
        config,
        requester: playerA.publicKey,
        systemProgram: SystemProgram.programId,
        matchEscrow: pdaMatchEscrow(oldMatchId),
        cancelRequest: cancelPk,
      })
      .signers([playerA])
      .rpc();

    const cancelPre = await fetchCancel(cancelPk);
    assert.isNotNull(cancelPre);
    assert.equal(cancelPre!.disputed, 0);

    // Capture balances before the challenge, then challenge, then capture after.
    const asA0 = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const asB0 = await fetchAccountState(pdaAccountState(playerB.publicKey));

    await (program.methods as any)
      .disputeCancelMatch(Array.from(oldMatchId) as any)
      .accountsPartial({
        payer: payer.publicKey,
        config,
        challenger: playerB.publicKey,
        matchEscrow: pdaMatchEscrow(oldMatchId),
        cancelRequest: cancelPk,
      })
      .signers([playerB])
      .rpc();

    const cancel = await fetchCancel(cancelPk);
    assert.isNotNull(cancel);
    assert.equal(cancel!.disputed, 1, "disputed flag should be 1 after challenge");

    const asA1 = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const asB1 = await fetchAccountState(pdaAccountState(playerB.publicKey));
    assert.equal(asA1.reserved, asA0.reserved, "reserved A unchanged after dispute");
    assert.equal(asB1.reserved, asB0.reserved, "reserved B unchanged after dispute");
    assert.equal(asA1.available, asA0.available, "available A unchanged after dispute");
    assert.equal(asB1.available, asB0.available, "available B unchanged after dispute");
    assert.equal(asA1.seq, asA0.seq, "seq A unchanged after dispute");
    assert.equal(asB1.seq, asB0.seq, "seq B unchanged after dispute");
  });

  it("D17.2 cancel_match_by_consent on disputed match decreases reserved, increases available, increments seq", async () => {
    const escrowPk = pdaMatchEscrow(oldMatchId);
    const cancelPk = pdaMatchCancel(oldMatchId);
    const feePda = PublicKey.findProgramAddressSync([Buffer.from("fee_liability")], program.programId)[0];

    // Check balances before consent cancel
    const beforeA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const beforeB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    const beforeEscrow = await fetchEscrow(escrowPk);
    const feeBefore = await conn.getAccountInfo(feePda);

    // Execute cancel_match_by_consent with both signers
    await (program.methods as any)
      .cancelMatchByConsent()
      .accountsPartial({
        payer: payer.publicKey,
        config,
        playerA: playerA.publicKey,
        playerB: playerB.publicKey,
        accountStateA: pdaAccountState(playerA.publicKey),
        accountStateB: pdaAccountState(playerB.publicKey),
        matchEscrow: escrowPk,
        systemProgram: SystemProgram.programId,
      })
      .signers([playerA, playerB])
      .rpc();

    // Verify reserved decreased by exactly stake
    const afterA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const afterB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    const afterEscrow = await fetchEscrow(escrowPk);
    assert.equal(
      afterA.reserved,
      beforeA.reserved - BigInt(STAKE),
      "reserved A should decrease by stake"
    );
    assert.equal(
      afterB.reserved,
      beforeB.reserved - BigInt(STAKE),
      "reserved B should decrease by stake"
    );

    // Verify available increased by exactly stake
    assert.equal(
      afterA.available,
      beforeA.available + BigInt(STAKE),
      "available A should increase by stake"
    );
    assert.equal(
      afterB.available,
      beforeB.available + BigInt(STAKE),
      "available B should increase by stake"
    );

    // Verify seq incremented exactly once
    assert.equal(afterA.seq, beforeA.seq + 1n, "seq A should increment by 1");
    assert.equal(afterB.seq, beforeB.seq + 1n, "seq B should increment by 1");

    // Verify escrow status became cancelled (2)
    assert.equal(afterEscrow.status, 2, "escrow status should be 2 (cancelled)");

    // Verify both reserved_a and reserved_b zeroed in escrow
    assert.equal(afterEscrow.reservedA, 0n, "escrow reservedA should be 0");
    assert.equal(afterEscrow.reservedB, 0n, "escrow reservedB should be 0");

    // Verify fee liability unchanged. Guard against an absent account making an
    // undefined-versus-undefined comparison pass: presence must be unchanged and,
    // when present, the stored bytes (including total) must be identical.
    const feeAfter = await conn.getAccountInfo(feePda);
    assert.equal(
      feeAfter === null,
      feeBefore === null,
      "fee liability account presence should be unchanged"
    );
    if (feeBefore !== null) {
      assert.isNotNull(feeAfter, "fee liability account should remain present");
      assert.deepEqual(
        feeAfter!.data,
        feeBefore.data,
        "fee liability data should be unchanged"
      );
    }
  });

  it("D17.3 replay of consent cancel fails", async () => {
    // Second consent cancel should fail (MatchStateInvalid because escrow status 2)
    await expectFailure(
      async () =>
        (program.methods as any)
          .cancelMatchByConsent()
          .accountsPartial({
            payer: payer.publicKey,
            config,
            playerA: playerA.publicKey,
            playerB: playerB.publicKey,
            accountStateA: pdaAccountState(playerA.publicKey),
            accountStateB: pdaAccountState(playerB.publicKey),
            matchEscrow: pdaMatchEscrow(oldMatchId),
            systemProgram: SystemProgram.programId,
          })
          .signers([playerA, playerB])
          .rpc(),
      "MatchStateInvalid"
    );
  });

  it("D17.4 settle_match with valid authorization rejected on cancelled escrow (MatchStateInvalid)", async () => {
    const feePda = PublicKey.findProgramAddressSync([Buffer.from("fee_liability")], program.programId)[0];
    const escrowPk = pdaMatchEscrow(oldMatchId);
    const beforeEscrow = await fetchEscrow(escrowPk);
    const beforeA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const beforeB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    const feeBefore = await conn.getAccountInfo(feePda);

    // Build a structurally valid settle receipt for the already-cancelled match.
    // Result 2 (draw) keeps fee 0 and refunds stake to each player, which
    // satisfies the economics checks that run before the escrow-status gate.
    const now = Math.floor(Date.now() / 1000);
    const receipt = Buffer.concat([
      Buffer.from("pulsar-receipt-v1"),
      Buffer.from([1]), // receipt_version
      Buffer.from([0]), // kind = match payout
      mint.toBuffer(),
      oldMatchId,
      playerA.publicKey.toBuffer(),
      playerB.publicKey.toBuffer(),
      u64Buf(STAKE),
      Buffer.from([2]), // result = draw
      u64Buf(0), // fee
      u64Buf(1), // epoch
      i64Buf(now),
      i64Buf(now + 3600),
      Buffer.alloc(16, 7), // nonce
      Buffer.alloc(32, 3), // ruleset_hash (nonzero)
      Buffer.alloc(32, 4), // transcript_hash (nonzero)
      Buffer.from([2]), // payout count
      playerA.publicKey.toBuffer(),
      u64Buf(STAKE),
      Buffer.from([2]), // reason = draw refund
      playerB.publicKey.toBuffer(),
      u64Buf(STAKE),
      Buffer.from([2]),
    ]);

    const domain = Buffer.alloc(32, 1);
    const msg = Buffer.concat([
      Buffer.from("pulsar-settle-v1"),
      program.programId.toBuffer(),
      domain,
      Buffer.from([receipt.length & 0xff, (receipt.length >> 8) & 0xff]),
      receipt,
      u64Buf(beforeA.seq),
      u64Buf(beforeA.available),
      u64Buf(beforeA.reserved),
      u64Buf(beforeB.seq),
      u64Buf(beforeB.available),
      u64Buf(beforeB.reserved),
    ]);

    const keys = signers.slice(0, 2).map((k) => k.publicKey.toBytes());
    const sigs = signers.slice(0, 2).map((k) =>
      ed25519.sign(msg, k.secretKey.slice(0, 32))
    );
    const edIx = buildEd25519Ix(keys, msg, sigs);

    const settleIx = await (program.methods as any)
      .settleMatch(0)
      .accountsPartial({
        payer: payer.publicKey,
        config,
        accountStateA: pdaAccountState(playerA.publicKey),
        accountStateB: pdaAccountState(playerB.publicKey),
        matchEscrow: escrowPk,
        feeLiability: feePda,
        instructions: anchor.web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    let caught: any = null;
    try {
      const tx = new anchor.web3.Transaction().add(edIx, settleIx);
      await provider.sendAndConfirm(tx);
    } catch (e) {
      caught = e;
    }
    assert.isNotNull(caught, "settle should fail after consent cancel");
    const observed = observeProgramError(caught);
    const expectedCode = idlErrorCode("MatchStateInvalid");
    assert.isNumber(
      expectedCode,
      `IDL must define MatchStateInvalid. observed:\n${observed.detail}`
    );
    assert.equal(
      observed.name,
      "MatchStateInvalid",
      `settle must fail with MatchStateInvalid on cancelled escrow. observed:\n${observed.detail}`
    );
    assert.equal(
      observed.code,
      expectedCode,
      `settle error code must be MatchStateInvalid (${expectedCode}). observed:\n${observed.detail}`
    );
    if (observed.customCode !== undefined) {
      assert.equal(
        observed.customCode,
        expectedCode,
        `custom program error must be MatchStateInvalid (${expectedCode}). observed:\n${observed.detail}`
      );
    }
    if (observed.logs.length > 0) {
      assert.include(
        observed.logs.join("\n"),
        `custom program error: 0x${expectedCode!.toString(16)}`,
        `program logs must show MatchStateInvalid custom error. observed:\n${observed.detail}`
      );
    }
    if (observed.instructionIndex !== undefined) {
      assert.equal(
        observed.instructionIndex,
        1,
        `settle_match instruction 1 must fail after Ed25519 instruction 0 succeeds. observed:\n${observed.detail}`
      );
    }
    assert.notEqual(observed.name, "CancelDisputed");

    // State preservation after the failed settlement attempt.
    const afterEscrow = await fetchEscrow(escrowPk);
    const afterA = await fetchAccountState(pdaAccountState(playerA.publicKey));
    const afterB = await fetchAccountState(pdaAccountState(playerB.publicKey));
    const feeAfter = await conn.getAccountInfo(feePda);

    assert.equal(afterEscrow.version, beforeEscrow.version);
    assert.equal(afterEscrow.bump, beforeEscrow.bump);
    assert.deepEqual(afterEscrow.matchId, beforeEscrow.matchId);
    assert.equal(afterEscrow.playerA.toBase58(), beforeEscrow.playerA.toBase58());
    assert.equal(afterEscrow.playerB.toBase58(), beforeEscrow.playerB.toBase58());
    assert.equal(afterEscrow.stake, beforeEscrow.stake);
    assert.equal(afterEscrow.status, beforeEscrow.status);
    assert.equal(afterEscrow.reservedA, beforeEscrow.reservedA);
    assert.equal(afterEscrow.reservedB, beforeEscrow.reservedB);

    assert.equal(afterA.version, beforeA.version);
    assert.equal(afterA.bump, beforeA.bump);
    assert.equal(afterA.wallet.toBase58(), beforeA.wallet.toBase58());
    assert.equal(afterA.seq, beforeA.seq);
    assert.equal(afterA.available, beforeA.available);
    assert.equal(afterA.reserved, beforeA.reserved);

    assert.equal(afterB.version, beforeB.version);
    assert.equal(afterB.bump, beforeB.bump);
    assert.equal(afterB.wallet.toBase58(), beforeB.wallet.toBase58());
    assert.equal(afterB.seq, beforeB.seq);
    assert.equal(afterB.available, beforeB.available);
    assert.equal(afterB.reserved, beforeB.reserved);

    assert.equal(feeAfter === null, feeBefore === null, "fee liability presence unchanged");
    if (feeBefore !== null) {
      assert.isNotNull(feeAfter, "fee liability account remains present");
      assert.deepEqual(feeAfter!.data, feeBefore.data, "fee liability data unchanged");
    }
  });

});
