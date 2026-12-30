const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { Keypair, PublicKey } = require("@solana/web3.js");

const PROGRAM_ID = new PublicKey("3UfkM42kEKmuKG4fnPXQExaT3MipqNoA58FLX1wQPGaG");

function sha256Discriminator(name) {
  return crypto.createHash("sha256").update(`account:${name}`).digest().subarray(0, 8);
}

function writeJson(file, pubkey, data, owner) {
  const out = {
    pubkey: pubkey.toBase58(),
    account: {
      lamports: 1_000_000_000,
      data: [Buffer.from(data).toString("base64"), "base64"],
      owner: owner.toBase58(),
      executable: false,
      rentEpoch: 0,
    },
  };
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
}

function findPda(seeds) {
  return PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
}

function u64(buf, off, n) {
  buf.writeBigUInt64LE(BigInt(n), off);
}
function i64(buf, off, n) {
  buf.writeBigInt64LE(BigInt(n), off);
}

// ---------- AccountState fixtures used by freeze/payout tests ----------
// The legacy AccountState freeze fields are reserved and MUST be zero in v1.
// Holds are enforced only from the canonical FreezeState PDA.
const activeWallet = Keypair.fromSeed(Buffer.alloc(32, 0x51));
const expiredWallet = Keypair.fromSeed(Buffer.alloc(32, 0x52));

function accountStateData(wallet) {
  const disc = sha256Discriminator("AccountState");
  const buf = Buffer.alloc(290);
  let o = 0;
  disc.copy(buf, o); o += 8;
  buf.writeUInt8(2, o); o += 1; // version
  buf.writeUInt8(255, o); o += 1; // bump
  wallet.toBuffer().copy(buf, o); o += 32;
  u64(buf, o, 2); o += 8; // seq
  u64(buf, o, 5_000_000); o += 8; // available
  u64(buf, o, 0); o += 8; // reserved
  buf.writeUInt8(0, o); o += 1; // freeze_kind (reserved zero)
  buf.writeUInt8(0, o); o += 1; // reason_code (reserved zero)
  Buffer.alloc(32).copy(buf, o); o += 32; // frozen_by
  Buffer.alloc(32).copy(buf, o); o += 32; // evidence_hash
  u64(buf, o, 0); o += 8; // applied_slot
  i64(buf, o, 0); o += 8; // applied_at
  i64(buf, o, 0); o += 8; // frozen_until
  i64(buf, o, 0); o += 8; // order_end
  Buffer.alloc(32).copy(buf, o); o += 32; // basis_doc_hash
  buf.writeUInt16LE(0, o); o += 2; // r5_market
  Buffer.alloc(32).copy(buf, o); o += 32; // dispute_id
  i64(buf, o, 0); o += 8; // last_freeze_end
  Buffer.alloc(32).copy(buf, o); o += 32; // last_risk_freeze_by
  i64(buf, o, 0); o += 8; // risk_window_start
  u64(buf, o, 0); o += 8; // risk_total_secs
  buf.writeUInt32LE(0, o); o += 4; // risk_freeze_count
  if (o !== 290) throw new Error(`AccountState size ${o}`);
  return buf;
}

const activeStatePda = findPda([Buffer.from("account"), activeWallet.publicKey.toBuffer()]);
writeJson(
  path.join(__dirname, "frozen_active.json"),
  activeStatePda,
  accountStateData(activeWallet.publicKey),
  PROGRAM_ID
);

const expiredStatePda = findPda([Buffer.from("account"), expiredWallet.publicKey.toBuffer()]);
writeJson(
  path.join(__dirname, "frozen_expired.json"),
  expiredStatePda,
  accountStateData(expiredWallet.publicKey),
  PROGRAM_ID
);

// ---------- BadVersion MatchSettlement fixture ----------
const badA = Keypair.fromSeed(Buffer.alloc(32, 0x53));
const badB = Keypair.fromSeed(Buffer.alloc(32, 0x54));
const matchId = Buffer.alloc(32, 0xee);
const msPda = findPda([Buffer.from("match_settlement"), matchId]);

const disc = sha256Discriminator("MatchSettlement");
const msBuf = Buffer.alloc(221);
let o = 0;
disc.copy(msBuf, o); o += 8;
msBuf.writeUInt8(2, o); o += 1; // version (BadVersion)
msBuf.writeUInt8(255, o); o += 1; // bump
matchId.copy(msBuf, o); o += 32;
badA.publicKey.toBuffer().copy(msBuf, o); o += 32;
badB.publicKey.toBuffer().copy(msBuf, o); o += 32;
u64(msBuf, o, 1_000_000); o += 8; // stake
msBuf.writeUInt8(0, o); o += 1; // result
u64(msBuf, o, 40_000); o += 8; // fee
Buffer.alloc(32, 3).copy(msBuf, o); o += 32; // ruleset_hash
Buffer.alloc(32, 4).copy(msBuf, o); o += 32; // transcript_hash
Buffer.alloc(32, 5).copy(msBuf, o); o += 32; // payouts_hash
msBuf.writeUInt8(0, o); o += 1; // paid_bitmap
msBuf.writeUInt8(0, o); o += 1; // status
if (o !== 221) throw new Error(`MatchSettlement size ${o}`);
writeJson(path.join(__dirname, "bad_version_settlement.json"), msPda, msBuf, PROGRAM_ID);

// ---------- Unit 4 fixtures: FreezeState / Dispute ----------
const SYSTEM_PROGRAM_ID = new PublicKey("11111111111111111111111111111111");
const WRONG_OWNER_ID = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const FREEZE_DISCRIMINATOR = sha256Discriminator("FreezeState");
const DISPUTE_DISCRIMINATOR = sha256Discriminator("Dispute");

function freezePda(wallet) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("freeze"), wallet.toBuffer()],
    PROGRAM_ID
  );
}
function disputePda(wallet, id) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("dispute"), wallet.toBuffer(), id],
    PROGRAM_ID
  );
}

function freezeStateData(wallet, bump, opts = {}) {
  const buf = Buffer.alloc(266);
  (opts.discriminator ?? FREEZE_DISCRIMINATOR).copy(buf, 0);
  buf.writeUInt8(opts.version ?? 1, 8);
  buf.writeUInt8(opts.bump ?? bump, 9);
  (opts.storedWallet ?? wallet.publicKey).toBuffer().copy(buf, 10);
  buf.writeUInt8(1, 42); // freeze_kind = risk
  buf.writeUInt8(1, 43); // reason_code
  i64(buf, 116, 1); // applied_at_ts
  i64(buf, 124, 1); // frozen_until_ts (expired)
  i64(buf, 206, opts.lastFreezeEnd ?? 1); // last_freeze_end_ts
  i64(buf, 246, opts.riskWindowStart ?? 0); // risk_window_start_ts
  u64(buf, 254, opts.riskTotal ?? 0); // risk_total_secs
  buf.writeUInt32LE(opts.riskCount ?? 1, 262); // risk_freeze_count
  return buf;
}

function disputeData(wallet, id, bump, opts = {}) {
  const buf = Buffer.alloc(91);
  (opts.discriminator ?? DISPUTE_DISCRIMINATOR).copy(buf, 0);
  buf.writeUInt8(opts.version ?? 1, 8);
  buf.writeUInt8(opts.bump ?? bump, 9);
  (opts.storedWallet ?? wallet.publicKey).toBuffer().copy(buf, 10);
  (opts.storedId ?? id).copy(buf, 42);
  buf.writeUInt8(opts.status ?? 1, 74);
  i64(buf, 75, 1); // opened_at
  i64(buf, 83, 0); // closed_at
  return buf;
}

function fsWallet(seed) {
  return Keypair.fromSeed(Buffer.alloc(32, seed));
}

// FreezeState corruption fixtures. Each wallet has one fixture account at its
// freeze PDA, so freeze() loads it and fails at the targeted check.
function writeFreezeFixture(file, seed, opts, mutate) {
  const wallet = fsWallet(seed);
  const [pda, bump] = freezePda(wallet.publicKey);
  let data = freezeStateData(wallet, bump, opts);
  let owner = PROGRAM_ID;
  if (mutate) ({ data, owner } = mutate(data, pda, bump, wallet));
  writeJson(path.join(__dirname, file), pda, data, owner);
  return { wallet: wallet.publicKey, pda };
}

writeFreezeFixture("unit4_fs_wrong_version.json", 0x60, { version: 9 });
const fsWrongBump = fsWallet(0x61);
{
  const [pda, bump] = freezePda(fsWrongBump.publicKey);
  writeJson(
    path.join(__dirname, "unit4_fs_wrong_bump.json"),
    pda,
    freezeStateData(fsWrongBump, bump, { bump: (bump + 1) & 0xff }),
    PROGRAM_ID
  );
}
writeFreezeFixture("unit4_fs_wrong_wallet.json", 0x62, {
  storedWallet: fsWallet(0x70).publicKey,
});
writeFreezeFixture("unit4_fs_wrong_owner.json", 0x63, {}, (data) => ({
  data,
  owner: WRONG_OWNER_ID,
}));
writeFreezeFixture("unit4_fs_malformed_disc.json", 0x64, {
  discriminator: Buffer.alloc(8, 0xaa),
});
writeFreezeFixture("unit4_fs_truncated.json", 0x65, {}, (_data, _pda, _bump, wallet) => {
  const [pda] = freezePda(wallet.publicKey);
  return {
    data: Buffer.concat([FREEZE_DISCRIMINATOR, Buffer.alloc(10)]),
    owner: PROGRAM_ID,
    pda,
  };
});
writeFreezeFixture("unit4_fs_empty_program.json", 0x66, {}, () => ({
  data: Buffer.alloc(0),
  owner: PROGRAM_ID,
}));

// Shared valid FreezeState for the dispute-fixture wallet, plus corrupt or
// valid-but-mismatched Dispute fixtures under distinct dispute IDs.
const disputeWallet = fsWallet(0x67);
{
  const [pda, bump] = freezePda(disputeWallet.publicKey);
  writeJson(
    path.join(__dirname, "unit4_fs_for_disputes.json"),
    pda,
    freezeStateData(disputeWallet, bump),
    PROGRAM_ID
  );
}

function writeDisputeFixture(file, idByte, opts, mutate) {
  const id = Buffer.alloc(32, idByte);
  const [pda, bump] = disputePda(disputeWallet.publicKey, id);
  let data = disputeData(disputeWallet, id, bump, opts);
  let owner = PROGRAM_ID;
  if (mutate) ({ data, owner } = mutate(data, pda, bump, id));
  writeJson(path.join(__dirname, file), pda, data, owner);
}

writeDisputeFixture("unit4_dispute_wrong_version.json", 0x81, { version: 9 });
const disputeWrongBumpId = Buffer.alloc(32, 0x82);
{
  const [pda, bump] = disputePda(disputeWallet.publicKey, disputeWrongBumpId);
  writeJson(
    path.join(__dirname, "unit4_dispute_wrong_bump.json"),
    pda,
    disputeData(disputeWallet, disputeWrongBumpId, bump, { bump: (bump + 1) & 0xff }),
    PROGRAM_ID
  );
}
writeDisputeFixture("unit4_dispute_wrong_wallet.json", 0x83, {
  storedWallet: fsWallet(0x71).publicKey,
});
writeDisputeFixture("unit4_dispute_invalid_status.json", 0x84, { status: 3 });
writeDisputeFixture("unit4_dispute_wrong_owner.json", 0x85, {}, (data) => ({
  data,
  owner: WRONG_OWNER_ID,
}));
writeDisputeFixture("unit4_dispute_malformed_disc.json", 0x86, {
  discriminator: Buffer.alloc(8, 0xbb),
});
writeDisputeFixture("unit4_dispute_pda_mismatch.json", 0x87, {
  storedId: Buffer.alloc(32, 0x88),
});
writeDisputeFixture("unit4_dispute_bad_status_high.json", 0x89, { status: 4 });

// Risk-window / cap fixtures. risk_window_start_ts is far in the future so the
// window is not normalized; the stored risk_total_secs is then used directly.
const FAR_FUTURE = 4102444800;
writeFreezeFixture("unit4_fs_cap_boundary.json", 0x68, {
  riskCount: 7,
  riskTotal: "518399",
  riskWindowStart: FAR_FUTURE,
});
writeFreezeFixture("unit4_fs_cap_over.json", 0x69, {
  riskCount: 7,
  riskTotal: "518400",
  riskWindowStart: FAR_FUTURE,
});
writeFreezeFixture("unit4_fs_old_window.json", 0x6a, {
  riskCount: 7,
  riskTotal: "518400",
  riskWindowStart: 1,
});
writeFreezeFixture("unit4_fs_total_overflow.json", 0x6b, {
  riskCount: 7,
  riskTotal: "18446744073709551615",
  riskWindowStart: FAR_FUTURE,
});

console.log("generated fixtures");

// ---------- Unit 5 challenge lifecycle fixtures ----------
const challengePlayerA = Keypair.fromSeed(Buffer.alloc(32, 0xa1));
const challengePlayerB = Keypair.fromSeed(Buffer.alloc(32, 0xa2));
const CHALLENGE_STAKE = 1_000_000;
let challengeMatchId = Buffer.alloc(32, 0xd0);

function challengeAccountStateData(wallet, reserved, available) {
  const disc = sha256Discriminator("AccountState");
  const buf = Buffer.alloc(290);
  let o = 0;
  disc.copy(buf, o); o += 8;
  buf.writeUInt8(2, o); o += 1; // version
  const [pda, bump] = PublicKey.findProgramAddressSync([Buffer.from("account"), wallet.toBuffer()], PROGRAM_ID);
  buf.writeUInt8(bump, o); o += 1; // bump
  wallet.toBuffer().copy(buf, o); o += 32;
  u64(buf, o, 1); o += 8; // seq
  u64(buf, o, available); o += 8; // available
  u64(buf, o, reserved); o += 8; // reserved
  buf.writeUInt8(0, o); o += 1; // freeze_kind
  buf.writeUInt8(0, o); o += 1; // reason_code
  Buffer.alloc(32).copy(buf, o); o += 32; // frozen_by
  Buffer.alloc(32).copy(buf, o); o += 32; // evidence_hash
  u64(buf, o, 0); o += 8; // applied_slot
  i64(buf, o, 0); o += 8; // applied_at
  i64(buf, o, 0); o += 8; // frozen_until
  i64(buf, o, 0); o += 8; // order_end
  Buffer.alloc(32).copy(buf, o); o += 32; // basis_doc_hash
  buf.writeUInt16LE(0, o); o += 2; // r5_market
  Buffer.alloc(32).copy(buf, o); o += 32; // dispute_id
  i64(buf, o, 0); o += 8; // last_freeze_end
  Buffer.alloc(32).copy(buf, o); o += 32; // last_risk_freeze_by
  i64(buf, o, 0); o += 8; // risk_window_start
  u64(buf, o, 0); o += 8; // risk_total_secs
  buf.writeUInt32LE(0, o); o += 4; // risk_freeze_count
  if (o !== 290) throw new Error(`challenge AccountState size ${o}`);
  return buf;
}

function challengeEscrowData(status, reservedA, reservedB, createdAt, closedAt) {
  const [escrowPda, bump] = PublicKey.findProgramAddressSync([Buffer.from("match_escrow"), challengeMatchId], PROGRAM_ID);
  const buf = Buffer.alloc(8 + 139);
  sha256Discriminator("MatchEscrow").copy(buf, 0);
  let o = 8;
  buf.writeUInt8(1, o); o += 1; // version
  buf.writeUInt8(bump, o); o += 1; // bump
  challengeMatchId.copy(buf, o); o += 32;
  challengePlayerA.publicKey.toBuffer().copy(buf, o); o += 32;
  challengePlayerB.publicKey.toBuffer().copy(buf, o); o += 32;
  u64(buf, o, CHALLENGE_STAKE); o += 8; // stake
  buf.writeUInt8(status, o); o += 1; // status
  u64(buf, o, reservedA); o += 8; // reserved_a
  u64(buf, o, reservedB); o += 8; // reserved_b
  i64(buf, o, createdAt); o += 8; // created_at
  i64(buf, o, closedAt); o += 8; // closed_at
  if (o !== 8 + 139) throw new Error(`challenge MatchEscrow size ${o}`);
  return { pda: escrowPda, bump, buf };
}

function challengeCancelData(disputed, challengeDeadline, requester) {
  const [cancelPda, bump] = PublicKey.findProgramAddressSync([Buffer.from("match_cancel"), challengeMatchId], PROGRAM_ID);
  const buf = Buffer.alloc(8 + 83);
  sha256Discriminator("MatchCancellation").copy(buf, 0);
  let o = 8;
  buf.writeUInt8(1, o); o += 1; // version
  buf.writeUInt8(bump, o); o += 1; // bump
  challengeMatchId.copy(buf, o); o += 32;
  (requester ?? challengePlayerA.publicKey).toBuffer().copy(buf, o); o += 32;
  i64(buf, o, 1); o += 8; // requested_at
  i64(buf, o, challengeDeadline); o += 8; // challenge_deadline
  buf.writeUInt8(disputed, o); o += 1; // disputed
  if (o !== 8 + 83) throw new Error(`challenge MatchCancellation size ${o}`);
  return { pda: cancelPda, bump, buf };
}

const challengeAsA = PublicKey.findProgramAddressSync([Buffer.from("account"), challengePlayerA.publicKey.toBuffer()], PROGRAM_ID)[0];
const challengeAsB = PublicKey.findProgramAddressSync([Buffer.from("account"), challengePlayerB.publicKey.toBuffer()], PROGRAM_ID)[0];

// Old match: created_at 0, status 0, reserved stakes.
{
  const { pda, buf } = challengeEscrowData(0, CHALLENGE_STAKE, CHALLENGE_STAKE, 0, 0);
  writeJson(path.join(__dirname, "unit5_challenge_old_match.json"), pda, buf, PROGRAM_ID);
}
writeJson(path.join(__dirname, "unit5_challenge_as_a.json"), challengeAsA, challengeAccountStateData(challengePlayerA.publicKey, CHALLENGE_STAKE, 4_000_000), PROGRAM_ID);
writeJson(path.join(__dirname, "unit5_challenge_as_b.json"), challengeAsB, challengeAccountStateData(challengePlayerB.publicKey, CHALLENGE_STAKE, 4_000_000), PROGRAM_ID);

// Open-window cancellation: disputed 0, deadline far future.
challengeMatchId = Buffer.alloc(32, 0xde);
{
  const { pda, buf } = challengeEscrowData(0, CHALLENGE_STAKE, CHALLENGE_STAKE, 0, 0);
  writeJson(path.join(__dirname, "unit5_challenge_open_escrow.json"), pda, buf, PROGRAM_ID);
}
{
  const { pda, buf } = challengeCancelData(0, 4102444800, challengePlayerA.publicKey);
  writeJson(path.join(__dirname, "unit5_challenge_open_cancel.json"), pda, buf, PROGRAM_ID);
}

// Window-closed cancellation: disputed 0, deadline in the past.
challengeMatchId = Buffer.alloc(32, 0xdf);
{
  const { pda, buf } = challengeEscrowData(0, CHALLENGE_STAKE, CHALLENGE_STAKE, 0, 0);
  writeJson(path.join(__dirname, "unit5_challenge_closed_escrow.json"), pda, buf, PROGRAM_ID);
}
{
  const { pda, buf } = challengeCancelData(0, 1, challengePlayerA.publicKey);
  writeJson(path.join(__dirname, "unit5_challenge_closed_cancel.json"), pda, buf, PROGRAM_ID);
}

// Disputed cancellation: disputed 1, deadline far future.
challengeMatchId = Buffer.alloc(32, 0xe0);
{
  const { pda, buf } = challengeEscrowData(0, CHALLENGE_STAKE, CHALLENGE_STAKE, 0, 0);
  writeJson(path.join(__dirname, "unit5_challenge_disputed_escrow.json"), pda, buf, PROGRAM_ID);
}
{
  const { pda, buf } = challengeCancelData(1, 4102444800, challengePlayerA.publicKey);
  writeJson(path.join(__dirname, "unit5_challenge_disputed_cancel.json"), pda, buf, PROGRAM_ID);
}

// Settled match: status 1, reserved released.
challengeMatchId = Buffer.alloc(32, 0xf0);
{
  const { pda, buf } = challengeEscrowData(1, 0, 0, 0, 1);
  writeJson(path.join(__dirname, "unit5_challenge_settled_escrow.json"), pda, buf, PROGRAM_ID);
}
{
  const { pda, buf } = challengeCancelData(0, 4102444800, challengePlayerA.publicKey);
  writeJson(path.join(__dirname, "unit5_challenge_settled_cancel.json"), pda, buf, PROGRAM_ID);
}

console.log("challenge player A:", challengePlayerA.publicKey.toBase58());
console.log("challenge player B:", challengePlayerB.publicKey.toBase58());
console.log("challenge match id:", challengeMatchId.toString("hex"));
