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

// ---------- frozen AccountState fixtures ----------
const activeWallet = Keypair.fromSeed(Buffer.alloc(32, 0x51));
const expiredWallet = Keypair.fromSeed(Buffer.alloc(32, 0x52));

function accountStateData(wallet, freezeKind, frozenUntil) {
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
  buf.writeUInt8(freezeKind, o); o += 1; // freeze_kind
  buf.writeUInt8(1, o); o += 1; // reason_code
  Buffer.alloc(32).copy(buf, o); o += 32; // frozen_by
  Buffer.alloc(32).copy(buf, o); o += 32; // evidence_hash
  u64(buf, o, 0); o += 8; // applied_slot
  i64(buf, o, 0); o += 8; // applied_at
  i64(buf, o, frozenUntil); o += 8; // frozen_until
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
  accountStateData(activeWallet.publicKey, 1, 4102444800),
  PROGRAM_ID
);

const expiredStatePda = findPda([Buffer.from("account"), expiredWallet.publicKey.toBuffer()]);
writeJson(
  path.join(__dirname, "frozen_expired.json"),
  expiredStatePda,
  accountStateData(expiredWallet.publicKey, 1, 1),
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

console.log("generated fixtures");
console.log("active wallet:", activeWallet.publicKey.toBase58());
console.log("expired wallet:", expiredWallet.publicKey.toBase58());
console.log("bad version match PDA:", msPda.toBase58());
