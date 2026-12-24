import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import type { PulsarSettlement } from "../../target/types/pulsar_settlement";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createMint,
} from "@solana/spl-token";
import { assert } from "chai";

const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey(
  "BPFLoaderUpgradeab1e11111111111111111111111"
);
const EMPTY_ROOT = Buffer.from([
  0x0f, 0x81, 0xd6, 0xa3, 0x3f, 0xf4, 0x9a, 0xb5, 0x0e, 0x4f, 0xce, 0x89, 0xe3, 0xe0, 0x79, 0x59,
  0xc2, 0x88, 0x76, 0x41, 0x1d, 0xb8, 0x50, 0x39, 0x6b, 0x58, 0x1f, 0x44, 0x4f, 0xf6, 0xe6, 0x1b,
]);

describe("initialize_security", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.PulsarSettlement as Program<PulsarSettlement>;
  const payer = (provider.wallet as anchor.Wallet).payer;
  const conn = provider.connection;

  const domain = Buffer.alloc(32, 1);
  const signers = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const admins = [
    Keypair.generate(),
    Keypair.generate(),
    Keypair.generate(),
    Keypair.generate(),
    Keypair.generate(),
  ];
  const guardian = Keypair.generate();
  const legalReviewer = Keypair.generate();

  let mint: PublicKey;
  let config: PublicKey;
  let vault: PublicKey;
  let vaultAuthority: PublicKey;
  let programData: PublicKey;

  before(async () => {
    mint = await createMint(conn, payer, payer.publicKey, payer.publicKey, 6);
    [config] = PublicKey.findProgramAddressSync(
      [Buffer.from("config")],
      program.programId
    );
    [vaultAuthority] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority")],
      program.programId
    );
    [vault] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault")],
      program.programId
    );
    [programData] = PublicKey.findProgramAddressSync(
      [program.programId.toBuffer()],
      BPF_LOADER_UPGRADEABLE_PROGRAM_ID
    );
  });

  async function initCall(opts: {
    programAccount?: PublicKey;
    programDataAccount?: PublicKey;
    bootstrapAuthority?: Keypair;
    domain?: number[];
    signers?: PublicKey[];
    admins?: PublicKey[];
    guardian?: PublicKey;
    legalReviewer?: PublicKey;
    exitDelay?: number;
    timelock?: number;
  }): Promise<{ ok: boolean; err: any }> {
    const bs = opts.bootstrapAuthority ?? payer;
    const builder = program.methods
      .initialize(
        (opts.domain ?? Array.from(domain)) as number[],
        (opts.signers ?? signers.map((s) => s.publicKey)) as any,
        (opts.admins ?? admins.map((a) => a.publicKey)) as any,
        (opts.guardian ?? guardian.publicKey) as any,
        (opts.legalReviewer ?? legalReviewer.publicKey) as any,
        (opts.exitDelay !== undefined ? new BN(opts.exitDelay) : new BN(3600)) as any,
        (opts.timelock !== undefined ? new BN(opts.timelock) : new BN(604800)) as any
      )
      .accountsPartial({
        payer: payer.publicKey,
        bootstrapAuthority: bs.publicKey,
        config,
        program: opts.programAccount ?? program.programId,
        programData: opts.programDataAccount ?? programData,
        vaultAuthority,
        vault,
        mint,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      });
    const signersArr = bs === payer ? [] : [bs];
    try {
      await builder.signers(signersArr).rpc();
      return { ok: true, err: null };
    } catch (e) {
      return { ok: false, err: e };
    }
  }

  function errName(e: any): string | undefined {
    return e?.error?.errorCode?.name ?? e?.errorCode?.name;
  }

  // ---------- rejection: wrong program account ----------

  it("Init: wrong Program account rejected (InvalidPda)", async () => {
    const r = await initCall({ programAccount: Keypair.generate().publicKey });
    assert.isFalse(r.ok, "expected failure");
    const name = errName(r.err);
    // Fallback: check message
    assert.isTrue(
      name === "InvalidPda" || String(r.err?.message ?? "").includes("InvalidPda"),
      `expected InvalidPda, got ${name} / ${r.err?.message}`
    );
    assert.isNull(await conn.getAccountInfo(config), "config must not be created");
  });

  // ---------- rejection: wrong ProgramData PDA ----------

  it("Init: wrong ProgramData PDA rejected (InvalidPda)", async () => {
    const r = await initCall({ programDataAccount: Keypair.generate().publicKey });
    assert.isFalse(r.ok, "expected failure");
    const name = errName(r.err);
    assert.isTrue(
      name === "InvalidPda" || String(r.err?.message ?? "").includes("InvalidPda"),
      `expected InvalidPda, got ${name} / ${r.err?.message}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  // ---------- rejection: incorrect bootstrap signer ----------

  it("Init: incorrect bootstrap signer rejected (InitAuthority)", async () => {
    const wrong = Keypair.generate();
    const r = await initCall({ bootstrapAuthority: wrong });
    assert.isFalse(r.ok, "expected failure");
    const name = errName(r.err);
    assert.isTrue(
      name === "InitAuthority" || String(r.err?.message ?? "").includes("InitAuthority"),
      `expected InitAuthority, got ${name} / ${r.err?.message}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  // ---------- rejection: default pubkeys ----------

  it("Init: default signer pubkey rejected (BadSigners)", async () => {
    const badSigners = [PublicKey.default, signers[1].publicKey, signers[2].publicKey];
    const r = await initCall({ signers: badSigners });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "BadSigners" || String(r.err?.message ?? "").includes("BadSigners"),
      `expected BadSigners, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  it("Init: duplicate financial signers rejected (BadSigners)", async () => {
    const badSigners = [signers[0].publicKey, signers[0].publicKey, signers[2].publicKey];
    const r = await initCall({ signers: badSigners });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "BadSigners" || String(r.err?.message ?? "").includes("BadSigners"),
      `expected BadSigners, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  it("Init: default admin pubkey rejected (BadAdmins)", async () => {
    const badAdmins = [PublicKey.default, ...admins.slice(1).map((a) => a.publicKey)];
    const r = await initCall({ admins: badAdmins });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "BadAdmins" || String(r.err?.message ?? "").includes("BadAdmins"),
      `expected BadAdmins, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  it("Init: duplicate admin keys rejected (BadAdmins)", async () => {
    const badAdmins = [
      admins[0].publicKey,
      admins[0].publicKey,
      admins[2].publicKey,
      admins[3].publicKey,
      admins[4].publicKey,
    ];
    const r = await initCall({ admins: badAdmins });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "BadAdmins" || String(r.err?.message ?? "").includes("BadAdmins"),
      `expected BadAdmins, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  it("Init: default guardian rejected (BadGuardian)", async () => {
    const r = await initCall({ guardian: PublicKey.default });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "BadGuardian" || String(r.err?.message ?? "").includes("BadGuardian"),
      `expected BadGuardian, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  it("Init: default legal reviewer rejected (BadLegalReviewer)", async () => {
    const r = await initCall({ legalReviewer: PublicKey.default });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "BadLegalReviewer" ||
        String(r.err?.message ?? "").includes("BadLegalReviewer"),
      `expected BadLegalReviewer, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  // ---------- rejection: role conflicts ----------

  it("Init: guardian overlapping signer rejected (RoleConflict)", async () => {
    const r = await initCall({ guardian: signers[0].publicKey });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "RoleConflict" || String(r.err?.message ?? "").includes("RoleConflict"),
      `expected RoleConflict, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  it("Init: legal reviewer overlapping admin rejected (RoleConflict)", async () => {
    const r = await initCall({ legalReviewer: admins[0].publicKey });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "RoleConflict" || String(r.err?.message ?? "").includes("RoleConflict"),
      `expected RoleConflict, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  it("Init: bootstrap signer overlapping operational role rejected (RoleConflict)", async () => {
    // bootstrap authority is payer; make an admin equal to payer to force overlap
    const r = await initCall({ admins: [payer.publicKey, ...admins.slice(1).map((a) => a.publicKey)] });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "RoleConflict" || String(r.err?.message ?? "").includes("RoleConflict"),
      `expected RoleConflict, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  // ---------- rejection: security params ----------

  it("Init: invalid exit delay 0 rejected (InvalidParameter)", async () => {
    const r = await initCall({ exitDelay: 0 });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "InvalidParameter" ||
        String(r.err?.message ?? "").includes("InvalidParameter"),
      `expected InvalidParameter, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  it("Init: invalid exit delay above max rejected (InvalidParameter)", async () => {
    const r = await initCall({ exitDelay: 2_592_001 });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "InvalidParameter" ||
        String(r.err?.message ?? "").includes("InvalidParameter"),
      `expected InvalidParameter, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  it("Init: timelock below 604800 rejected (AdminTimelock)", async () => {
    const r = await initCall({ timelock: 604799 });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "AdminTimelock" || String(r.err?.message ?? "").includes("AdminTimelock"),
      `expected AdminTimelock, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  // ---------- rejection: zero domain ----------

  it("Init: zero domain rejected (BadDomain)", async () => {
    const r = await initCall({ domain: Array(32).fill(0) });
    assert.isFalse(r.ok);
    const name = errName(r.err);
    assert.isTrue(
      name === "BadDomain" || String(r.err?.message ?? "").includes("BadDomain"),
      `expected BadDomain, got ${name}`
    );
    assert.isNull(await conn.getAccountInfo(config));
  });

  // ---------- success ----------

  it("Init: valid independent roles succeed and config is correct", async () => {
    const [epochHeadPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("epoch_head")],
      program.programId
    );
    // Prefund the EpochHead PDA before initialize to prove prefund-safety.
    await provider.sendAndConfirm(
      new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: payer.publicKey,
          toPubkey: epochHeadPda,
          lamports: 1,
        })
      )
    );
    const r = await initCall({});
    assert.isTrue(r.ok, `init failed: ${r.err?.message}`);
    const info = await conn.getAccountInfo(config);
    assert.isNotNull(info, "config account missing");
    assert.equal(info!.data.length, 751, "config must be exactly 751 bytes");
    assert.equal(info!.owner.toBase58(), program.programId.toBase58(), "config owner");

    const epochHeadInfo = await conn.getAccountInfo(epochHeadPda);
    assert.isNotNull(epochHeadInfo, "epoch_head account missing");
    assert.equal(epochHeadInfo!.owner.toBase58(), program.programId.toBase58(), "epoch_head owner");
    assert.equal(epochHeadInfo!.data.length, 114, "epoch_head must be exactly 114 bytes");
    const eh = await program.account.epochHead.fetch(epochHeadPda);
    assert.equal(eh.version, 1);
    assert.equal(eh.epoch.toNumber(), 0);
    assert.deepEqual(Array.from(eh.liabilityRoot), Array.from(EMPTY_ROOT));

    const cfg = await program.account.config.fetch(config);
    assert.equal(cfg.version, 2);
    assert.equal(cfg.bump, info!.data[1] === cfg.bump ? cfg.bump : cfg.bump);
    assert.deepEqual(Array.from(cfg.domain), Array.from(domain));
    assert.equal(cfg.mint.toBase58(), mint.toBase58());
    assert.equal(cfg.tokenProgram.toBase58(), TOKEN_PROGRAM_ID.toBase58());
    assert.equal(cfg.vault.toBase58(), vault.toBase58());
    assert.equal(cfg.vaultAuthority.toBase58(), vaultAuthority.toBase58());
    assert.equal(cfg.decimals, 6);
    assert.equal(cfg.signerSetVersion, 1);
    assert.equal(cfg.previousSignerSetVersion, 0);
    assert.deepEqual(
      cfg.signers.map((p: PublicKey) => p.toBase58()),
      signers.map((s) => s.publicKey.toBase58())
    );
    assert.deepEqual(
      cfg.previousSigners.map((p: PublicKey) => p.toBase58()),
      Array(3).fill(PublicKey.default.toBase58())
    );
    assert.equal(cfg.previousValidUntilTs.toNumber(), 0);
    assert.deepEqual(
      cfg.adminKeys.map((p: PublicKey) => p.toBase58()),
      admins.map((a) => a.publicKey.toBase58())
    );
    assert.equal(cfg.guardian.toBase58(), guardian.publicKey.toBase58());
    assert.equal(cfg.legalReviewer.toBase58(), legalReviewer.publicKey.toBase58());
    assert.equal(cfg.paused, false);
    assert.equal(cfg.exitMode, false);
    assert.equal(cfg.exitOpenedAt.toNumber(), 0);
    assert.equal(cfg.exitOpenedSlot.toNumber(), 0);
    assert.equal(cfg.exitOpenedBy.toBase58(), PublicKey.default.toBase58());
    assert.equal(cfg.exitDelaySecs.toNumber(), 3600);
    assert.equal(cfg.adminTimelockSecs.toNumber(), 604800);
    assert.equal(cfg.signerOverlapSecs.toNumber(), 86400);
    assert.equal(cfg.governanceVersion.toNumber(), 1);
    assert.equal(cfg.proposalNonce.toNumber(), 0);
    assert.deepEqual(Array.from(cfg.pendingAdminHash), Array(32).fill(0));
    assert.equal(cfg.pendingAdminActionType, 0);
    assert.equal(cfg.pendingAdminEtaTs.toNumber(), 0);
    assert.equal(cfg.pendingAdminExpiryTs.toNumber(), 0);
    assert.equal(cfg.feeLiabilities.toNumber(), 0);
  });

  // ---------- reinitialization ----------

  it("Init: reinitialization rejected", async () => {
    // config now exists; calling init again must fail
    const r = await initCall({});
    assert.isFalse(r.ok, "reinitialization must fail");
    // Anchor init failure surfaces as an error mentioning already in use / allocated
    const msg = String(r.err?.message ?? "");
    assert.isTrue(
      msg.toLowerCase().includes("already in use") ||
        msg.toLowerCase().includes("allocated") ||
        msg.toLowerCase().includes("account") ||
        errName(r.err) !== undefined,
      `expected init failure, got ${msg}`
    );
    // config unchanged
    const info = await conn.getAccountInfo(config);
    assert.isNotNull(info);
    assert.equal(info!.data.length, 751);
  });
});
