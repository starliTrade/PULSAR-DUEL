import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import type { PulsarSettlement } from "../../target/types/pulsar_settlement";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createMint } from "@solana/spl-token";
import { assert } from "chai";

const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey(
  "BPFLoaderUpgradeab1e11111111111111111111111"
);

describe("freeze_lifecycle", () => {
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
  const previousSet = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const admins = Array.from({ length: 5 }, () => Keypair.generate());
  const guardian = Keypair.generate();
  const legalReviewer = Keypair.generate();
  const legalReviewerBackup = Keypair.generate();
  const unauthorized = Keypair.generate();

  const keyFromSeed = (byte: number) => Keypair.fromSeed(Buffer.alloc(32, byte));
  const FIXTURE = {
    fsWrongVersion: keyFromSeed(0x60).publicKey,
    fsWrongBump: keyFromSeed(0x61).publicKey,
    fsWrongWallet: keyFromSeed(0x62).publicKey,
    fsWrongOwner: keyFromSeed(0x63).publicKey,
    fsMalformedDisc: keyFromSeed(0x64).publicKey,
    fsTruncated: keyFromSeed(0x65).publicKey,
    fsEmptyProgram: keyFromSeed(0x66).publicKey,
    disputeWallet: keyFromSeed(0x67),
    capBoundary: keyFromSeed(0x68),
    capOver: keyFromSeed(0x69),
    oldWindow: keyFromSeed(0x6a),
    totalOverflow: keyFromSeed(0x6b),
  };

  const ZERO = Buffer.alloc(32, 0);
  const hash = (byte: number) => Buffer.alloc(32, byte);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  let mint: PublicKey;
  let config: PublicKey;
  let vault: PublicKey;
  let vaultAuthority: PublicKey;
  let programData: PublicKey;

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

  function freezePda(wallet: PublicKey): PublicKey {
    return PublicKey.findProgramAddressSync(
      [Buffer.from("freeze"), wallet.toBuffer()],
      program.programId
    )[0];
  }

  function evidencePda(wallet: PublicKey, ev: Buffer): PublicKey {
    return PublicKey.findProgramAddressSync(
      [Buffer.from("freeze_evidence"), wallet.toBuffer(), ev],
      program.programId
    )[0];
  }

  function disputePda(wallet: PublicKey, id: Buffer): PublicKey {
    return PublicKey.findProgramAddressSync(
      [Buffer.from("dispute"), wallet.toBuffer(), id],
      program.programId
    )[0];
  }

  function accountStatePda(wallet: PublicKey): PublicKey {
    return PublicKey.findProgramAddressSync(
      [Buffer.from("account"), wallet.toBuffer()],
      program.programId
    )[0];
  }

  async function chainNow(): Promise<number> {
    const slot = await conn.getSlot("confirmed");
    const t = await conn.getBlockTime(slot);
    return t ?? Math.floor(Date.now() / 1000);
  }

  function decodeFreezeState(data: Buffer) {
    let o = 8;
    const version = data.readUInt8(o); o += 1;
    const bump = data.readUInt8(o); o += 1;
    const wallet = new PublicKey(data.subarray(o, o + 32)); o += 32;
    const freezeKind = data.readUInt8(o); o += 1;
    const reasonCode = data.readUInt8(o); o += 1;
    const frozenBy = new PublicKey(data.subarray(o, o + 32)); o += 32;
    const evidenceHash = Buffer.from(data.subarray(o, o + 32)); o += 32;
    const appliedSlot = data.readBigUInt64LE(o); o += 8;
    const appliedAt = data.readBigInt64LE(o); o += 8;
    const frozenUntil = data.readBigInt64LE(o); o += 8;
    const orderEnd = data.readBigInt64LE(o); o += 8;
    const basisDocHash = Buffer.from(data.subarray(o, o + 32)); o += 32;
    const r5Market = data.readUInt16LE(o); o += 2;
    const disputeId = Buffer.from(data.subarray(o, o + 32)); o += 32;
    const lastFreezeEnd = data.readBigInt64LE(o); o += 8;
    const lastRiskFreezeBy = new PublicKey(data.subarray(o, o + 32)); o += 32;
    const riskWindowStart = data.readBigInt64LE(o); o += 8;
    const riskTotal = data.readBigUInt64LE(o); o += 8;
    const riskCount = data.readUInt32LE(o); o += 4;
    return {
      version, bump, wallet, freezeKind, reasonCode, frozenBy, evidenceHash,
      appliedSlot, appliedAt, frozenUntil, orderEnd, basisDocHash, r5Market,
      disputeId, lastFreezeEnd, lastRiskFreezeBy, riskWindowStart, riskTotal,
      riskCount,
    };
  }

  function decodeEvidence(data: Buffer) {
    let o = 8;
    const version = data.readUInt8(o); o += 1;
    const bump = data.readUInt8(o); o += 1;
    const wallet = new PublicKey(data.subarray(o, o + 32)); o += 32;
    const evidenceHash = Buffer.from(data.subarray(o, o + 32)); o += 32;
    const reasonCode = data.readUInt8(o); o += 1;
    const appliedAt = data.readBigInt64LE(o); o += 8;
    return { version, bump, wallet, evidenceHash, reasonCode, appliedAt };
  }

  async function rawAccount(pk: PublicKey) {
    const info = await conn.getAccountInfo(pk, "confirmed");
    if (!info) return null;
    return {
      lamports: info.lamports,
      data: Buffer.from(info.data).toString("base64"),
      owner: info.owner.toBase58(),
    };
  }

  async function fetchState(wallet: PublicKey) {
    const info = await conn.getAccountInfo(freezePda(wallet), "confirmed");
    if (!info) return null;
    return decodeFreezeState(Buffer.from(info.data));
  }

  async function fetchEvidence(wallet: PublicKey, ev: Buffer) {
    const info = await conn.getAccountInfo(evidencePda(wallet, ev), "confirmed");
    if (!info) return null;
    return decodeEvidence(Buffer.from(info.data));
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

  async function eventFromSig(sig: string, name: string): Promise<any> {
    for (let i = 0; i < 40; i++) {
      const tx = await conn.getTransaction(sig, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      if (tx) {
        for (const log of tx.meta?.logMessages ?? []) {
          if (!log.startsWith("Program data:")) continue;
          const decoded = program.coder.events.decode(log.slice("Program data: ".length));
          if (decoded && decoded.name === name) return decoded.data;
        }
        return null;
      }
      await sleep(250);
    }
    return null;
  }

  interface FreezeOpts {
    wallet: PublicKey;
    reason?: number;
    ev: Buffer;
    duration?: number;
    disputeId?: Buffer;
    r5Market?: number;
    basis?: Buffer;
    orderEnd?: number;
    applicants?: Keypair[];
    dispute?: PublicKey | null;
    freezeState?: PublicKey;
    freezeEvidence?: PublicKey;
  }

  async function freezeTx(o: FreezeOpts) {
    const statePk = o.freezeState ?? freezePda(o.wallet);
    const evPk = o.freezeEvidence ?? evidencePda(o.wallet, o.ev);
    const kpMap = new Map<string, Keypair>();
    kpMap.set(payer.publicKey.toBase58(), payer);
    for (const k of o.applicants ?? []) kpMap.set(k.publicKey.toBase58(), k);
    return program.methods
      .freeze(
        o.reason ?? 1,
        Array.from(o.ev),
        new BN(o.duration ?? 0),
        Array.from(o.disputeId ?? ZERO),
        o.r5Market ?? 0,
        Array.from(o.basis ?? ZERO),
        new BN(o.orderEnd ?? 0)
      )
      .accountsPartial({
        config,
        wallet: o.wallet,
        freezeState: statePk,
        freezeEvidence: evPk,
        dispute: o.dispute ?? null,
        payer: payer.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .remainingAccounts(
        (o.applicants ?? []).map((k) => ({
          pubkey: k.publicKey,
          isSigner: true,
          isWritable: false,
        }))
      )
      .signers([...kpMap.values()])
      .rpc();
  }

  async function expectFreezeFailure(o: FreezeOpts, expectedName: string) {
    const statePk = o.freezeState ?? freezePda(o.wallet);
    const evPk = o.freezeEvidence ?? evidencePda(o.wallet, o.ev);
    const beforeState = await rawAccount(statePk);
    const beforeEvidence = await rawAccount(evPk);
    const beforeAccountState = await rawAccount(accountStatePda(o.wallet));
    let caught: any = null;
    try {
      await freezeTx(o);
    } catch (e) {
      caught = e;
    }
    assert.isNotNull(caught, `freeze must fail with ${expectedName}`);
    assert.equal(errName(caught), expectedName);
    assert.deepEqual(await rawAccount(statePk), beforeState, "FreezeState must be unchanged");
    assert.deepEqual(await rawAccount(evPk), beforeEvidence, "FreezeEvidence must be unchanged");
    assert.deepEqual(
      await rawAccount(accountStatePda(o.wallet)),
      beforeAccountState,
      "AccountState must be unchanged"
    );
  }

  async function openDispute(wallet: Keypair, id: Buffer): Promise<PublicKey> {
    const pda = disputePda(wallet.publicKey, id);
    await program.methods
      .openDispute(Array.from(id))
      .accountsPartial({
        payer: payer.publicKey,
        wallet: wallet.publicKey,
        dispute: pda,
        systemProgram: SystemProgram.programId,
      })
      .signers([wallet])
      .rpc();
    return pda;
  }

  async function closeDispute(wallet: Keypair, pda: PublicKey): Promise<void> {
    await program.methods
      .closeDispute()
      .accountsPartial({ wallet: wallet.publicKey, dispute: pda })
      .signers([wallet])
      .rpc();
  }

  async function setPrevious(previous: Keypair[], validUntil: number) {
    await program.methods
      .setPreviousSignersTest(
        previous.map((k) => k.publicKey) as any,
        new BN(validUntil)
      )
      .accountsPartial({
        config,
        authority1: signers[0].publicKey,
        authority2: signers[1].publicKey,
      })
      .signers([signers[0], signers[1]])
      .rpc();
  }

  async function resetPrevious() {
    await setPrevious(
      [Keypair.generate(), Keypair.generate(), Keypair.generate()],
      0
    );
  }

  async function setupRenewable(seed: number) {
    const walletKp = Keypair.generate();
    const wallet = walletKp.publicKey;
    const ev = hash(0x40 + seed);
    await freezeTx({
      wallet,
      reason: 1,
      ev,
      duration: 1,
      applicants: [signers[0]],
    });
    const id = hash(0x80 + seed);
    const dPda = await openDispute(walletKp, id);
    await sleep(1100);
    return { walletKp, wallet, id, dPda };
  }

  // ---------- INITIAL R1-R4 ----------

  describe("initial R1-R4", () => {
    it("accepts every valid R1-R4 reason code with exact state, evidence, and event", async () => {
      for (const code of [1, 2, 3, 4]) {
        const wallet = Keypair.generate().publicKey;
        const ev = hash(0x10 + code);
        const sig = await freezeTx({
          wallet,
          reason: code,
          ev,
          duration: 3600,
          applicants: [signers[0]],
        });
        const st = await fetchState(wallet);
        assert.isNotNull(st);
        assert.equal(st!.version, 1);
        assert.equal(st!.bump, PublicKey.findProgramAddressSync(
          [Buffer.from("freeze"), wallet.toBuffer()],
          program.programId
        )[1]);
        assert.equal(st!.wallet.toBase58(), wallet.toBase58());
        assert.equal(st!.freezeKind, 1);
        assert.equal(st!.reasonCode, code);
        assert.equal(st!.frozenBy.toBase58(), signers[0].publicKey.toBase58());
        assert.deepEqual(Array.from(st!.evidenceHash), Array.from(ev));
        assert.equal(st!.frozenUntil.toString(), (st!.appliedAt + 3600n).toString());
        assert.equal(st!.orderEnd.toString(), "0");
        assert.equal(st!.r5Market, 0);
        assert.deepEqual(Array.from(st!.basisDocHash), Array.from(ZERO));
        assert.deepEqual(Array.from(st!.disputeId), Array.from(ZERO));
        assert.equal(st!.lastFreezeEnd.toString(), st!.frozenUntil.toString());
        assert.equal(st!.lastRiskFreezeBy.toBase58(), signers[0].publicKey.toBase58());
        assert.equal(st!.riskWindowStart.toString(), st!.appliedAt.toString());
        assert.equal(st!.riskTotal.toString(), "3600");
        assert.equal(st!.riskCount, 1);

        const evidence = await fetchEvidence(wallet, ev);
        assert.isNotNull(evidence);
        assert.equal(evidence!.version, 1);
        assert.equal(evidence!.wallet.toBase58(), wallet.toBase58());
        assert.deepEqual(Array.from(evidence!.evidenceHash), Array.from(ev));
        assert.equal(evidence!.reasonCode, code);
        assert.equal(evidence!.appliedAt.toString(), st!.appliedAt.toString());
        assert.isNull(await rawAccount(accountStatePda(wallet)), "AccountState must not be created");

        if (code === 1) {
          const evt = await eventFromSig(sig, "freezeEvent");
          assert.isNotNull(evt, "FreezeEvent must be emitted");
          assert.equal(evt.wallet.toBase58(), wallet.toBase58());
          assert.equal(evt.freezeKind, 1);
          assert.equal(evt.reasonCode, 1);
          assert.equal(evt.frozenBy.toBase58(), signers[0].publicKey.toBase58());
          assert.deepEqual(Array.from(evt.evidenceHash), Array.from(ev));
          assert.equal(evt.frozenUntilTs.toString(), st!.frozenUntil.toString());
          assert.equal(evt.orderEndTs.toString(), "0");
          assert.equal(evt.slot.toString(), st!.appliedSlot.toString());
          assert.equal(evt.ts.toString(), st!.appliedAt.toString());
        }
      }
    });

    it("accepts duration 1 and duration 259200 at the range boundaries", async () => {
      const walletMin = Keypair.generate().publicKey;
      const evMin = hash(0x1b);
      await freezeTx({ wallet: walletMin, reason: 1, ev: evMin, duration: 1, applicants: [signers[0]] });
      const stMin = await fetchState(walletMin);
      assert.isNotNull(stMin);
      assert.equal(stMin!.frozenUntil.toString(), (stMin!.appliedAt + 1n).toString());
      assert.equal(stMin!.riskTotal.toString(), "1");

      const walletMax = Keypair.generate().publicKey;
      const evMax = hash(0x1c);
      await freezeTx({ wallet: walletMax, reason: 4, ev: evMax, duration: 259200, applicants: [signers[2]] });
      const stMax = await fetchState(walletMax);
      assert.isNotNull(stMax);
      assert.equal(stMax!.frozenUntil.toString(), (stMax!.appliedAt + 259200n).toString());
      assert.equal(stMax!.riskTotal.toString(), "259200");
    });

    it("rejects durations 0 and 259201 with FreezeDurationInvalid (E50)", async () => {
      for (const duration of [0, 259201]) {
        const wallet = Keypair.generate().publicKey;
        await expectFreezeFailure(
          {
            wallet,
            reason: 1,
            ev: hash(0x1d + (duration === 0 ? 0 : 1)),
            duration,
            applicants: [signers[0]],
          },
          "FreezeDurationInvalid"
        );
        assert.isNull(await rawAccount(freezePda(wallet)));
        assert.isNull(await rawAccount(evidencePda(wallet, hash(0x1d + (duration === 0 ? 0 : 1)))));
      }
    });

    it("rejects non-zero R5-only parameters for R1-R4 with R5OrderInvalid (E54)", async () => {
      const cases = [
        { market: 1, basis: ZERO, orderEnd: 0 },
        { market: 0, basis: hash(0xaa), orderEnd: 0 },
        { market: 0, basis: ZERO, orderEnd: 4102444800 },
      ];
      let i = 0;
      for (const c of cases) {
        const wallet = Keypair.generate().publicKey;
        await expectFreezeFailure(
          {
            wallet,
            reason: 1,
            ev: hash(0x21 + i),
            duration: 3600,
            r5Market: c.market,
            basis: c.basis,
            orderEnd: c.orderEnd,
            applicants: [signers[0]],
          },
          "R5OrderInvalid"
        );
        i++;
      }
    });

    it("rejects invalid reason codes 0 and 6 with FreezeCodeInvalid (E47)", async () => {
      let i = 0;
      for (const reason of [0, 6]) {
        const wallet = Keypair.generate().publicKey;
        await expectFreezeFailure(
          {
            wallet,
            reason,
            ev: hash(0x25 + i),
            duration: 3600,
            applicants: [signers[0]],
          },
          "FreezeCodeInvalid"
        );
        i++;
      }
    });

    it("rejects zero evidence hash with EvidenceInvalid (E48)", async () => {
      const wallet = Keypair.generate().publicKey;
      await expectFreezeFailure(
        { wallet, reason: 1, ev: ZERO, duration: 3600, applicants: [signers[0]] },
        "EvidenceInvalid"
      );
      assert.isNull(await rawAccount(freezePda(wallet)));
    });

    it("rejects guardian-only, admin-only, and arbitrary signers with BadSigners (E05)", async () => {
      const cases: { kp: Keypair; label: string }[] = [
        { kp: guardian, label: "guardian only" },
        { kp: admins[0], label: "admin only" },
        { kp: unauthorized, label: "unauthorized signer" },
      ];
      let i = 0;
      for (const c of cases) {
        const wallet = Keypair.generate().publicKey;
        await expectFreezeFailure(
          {
            wallet,
            reason: 1,
            ev: hash(0x29 + i),
            duration: 3600,
            applicants: [c.kp],
          },
          "BadSigners"
        );
        assert.isNull(await rawAccount(freezePda(wallet)), c.label);
        i++;
      }
    });

    it("rejects empty and two-signer initial R1-R4 requests with BadSigners (E05)", async () => {
      const walletEmpty = Keypair.generate().publicKey;
      await expectFreezeFailure(
        { wallet: walletEmpty, reason: 1, ev: hash(0x2c), duration: 3600, applicants: [] },
        "BadSigners"
      );

      const walletTwo = Keypair.generate().publicKey;
      await expectFreezeFailure(
        {
          wallet: walletTwo,
          reason: 1,
          ev: hash(0x2d),
          duration: 3600,
          applicants: [signers[0], signers[1]],
        },
        "BadSigners"
      );
    });

    it("treats duplicate copies of one active signer as a single applicant for R1-R4", async () => {
      const wallet = Keypair.generate().publicKey;
      const ev = hash(0x2e);
      await freezeTx({
        wallet,
        reason: 1,
        ev,
        duration: 60,
        applicants: [signers[0], signers[0]],
      });
      const st = await fetchState(wallet);
      assert.isNotNull(st);
      assert.equal(st!.frozenBy.toBase58(), signers[0].publicKey.toBase58());
      assert.equal(st!.riskCount, 1);
      assert.equal(st!.riskTotal.toString(), "60");
    });

    it("rejects a non-zero dispute_id on the first R1-R4 freeze with DisputeInvalid (E60)", async () => {
      const wallet = Keypair.generate().publicKey;
      await expectFreezeFailure(
        {
          wallet,
          reason: 1,
          ev: hash(0x2f),
          duration: 3600,
          disputeId: hash(0x37),
          applicants: [signers[0]],
        },
        "DisputeInvalid"
      );
    });

    it("rejects evidence reuse with EvidenceInvalid (E48) and keeps state unchanged", async () => {
      const wallet = Keypair.generate().publicKey;
      const ev = hash(0x30);
      await freezeTx({ wallet, reason: 1, ev, duration: 3600, applicants: [signers[0]] });
      await expectFreezeFailure(
        { wallet, reason: 2, ev, duration: 3600, applicants: [signers[1]] },
        "EvidenceInvalid"
      );
    });

    it("rejects renewal while the previous risk hold is active with RiskRenewalBlocked (E51)", async () => {
      const wallet = Keypair.generate().publicKey;
      const ev1 = hash(0x31);
      await freezeTx({ wallet, reason: 1, ev: ev1, duration: 3600, applicants: [signers[0]] });
      await expectFreezeFailure(
        {
          wallet,
          reason: 1,
          ev: hash(0x32),
          duration: 3600,
          disputeId: hash(0x33),
          applicants: [signers[0], signers[1]],
          dispute: null,
        },
        "RiskRenewalBlocked"
      );
    });

    it("rejects R1-R4 while an R5 hold is active with LegalHoldActive (E53)", async () => {
      const wallet = Keypair.generate().publicKey;
      const ev1 = hash(0x34);
      const orderEnd = (await chainNow()) + 3600;
      await freezeTx({
        wallet,
        reason: 5,
        ev: ev1,
        duration: 0,
        r5Market: 3,
        basis: hash(0x35),
        orderEnd,
        applicants: [guardian],
      });
      await expectFreezeFailure(
        {
          wallet,
          reason: 1,
          ev: hash(0x36),
          duration: 3600,
          applicants: [signers[0]],
        },
        "LegalHoldActive"
      );
    });
  });

  // ---------- RENEWAL ----------

  describe("R1-R4 renewal", () => {
    it("accepts a valid renewal with two current signers and updates state exactly", async () => {
      const s = await setupRenewable(1);
      const ev2 = hash(0x46);
      await freezeTx({
        wallet: s.wallet,
        reason: 2,
        ev: ev2,
        duration: 3600,
        disputeId: s.id,
        applicants: [signers[0], signers[1]],
        dispute: s.dPda,
      });
      const st = await fetchState(s.wallet);
      assert.isNotNull(st);
      assert.equal(st!.freezeKind, 1);
      assert.equal(st!.reasonCode, 2);
      assert.equal(st!.frozenBy.toBase58(), signers[0].publicKey.toBase58());
      assert.equal(st!.lastRiskFreezeBy.toBase58(), signers[0].publicKey.toBase58());
      assert.equal(st!.frozenUntil.toString(), (st!.appliedAt + 3600n).toString());
      assert.equal(st!.lastFreezeEnd.toString(), st!.frozenUntil.toString());
      assert.deepEqual(Array.from(st!.disputeId), Array.from(s.id));
      assert.equal(st!.riskCount, 2);
      assert.equal(st!.riskTotal.toString(), "3601");
      const evidence = await fetchEvidence(s.wallet, ev2);
      assert.isNotNull(evidence);
      assert.equal(evidence!.reasonCode, 2);
    });

    it("accepts a renewal where the previous applicant is one of the two signers", async () => {
      const s = await setupRenewable(2);
      const ev2 = hash(0x47);
      await freezeTx({
        wallet: s.wallet,
        reason: 1,
        ev: ev2,
        duration: 60,
        disputeId: s.id,
        applicants: [signers[0], signers[1]],
        dispute: s.dPda,
      });
      const st = await fetchState(s.wallet);
      assert.isNotNull(st);
      assert.equal(st!.riskCount, 2);
      assert.equal(st!.frozenBy.toBase58(), signers[0].publicKey.toBase58());
    });

    it("rejects zero, duplicate, three-signer, unauthorized, and guardian signers with RiskRenewalBlocked (E51)", async () => {
      const s = await setupRenewable(3);
      await expectFreezeFailure(
        {
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x52),
          duration: 60,
          disputeId: s.id,
          applicants: [],
          dispute: s.dPda,
        },
        "RiskRenewalBlocked"
      );
      await expectFreezeFailure(
        {
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x48),
          duration: 60,
          disputeId: s.id,
          applicants: [signers[0], signers[0]],
          dispute: s.dPda,
        },
        "RiskRenewalBlocked"
      );
      await expectFreezeFailure(
        {
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x49),
          duration: 60,
          disputeId: s.id,
          applicants: [signers[0], signers[1], signers[2]],
          dispute: s.dPda,
        },
        "RiskRenewalBlocked"
      );
      await expectFreezeFailure(
        {
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x4a),
          duration: 60,
          disputeId: s.id,
          applicants: [signers[0], unauthorized],
          dispute: s.dPda,
        },
        "RiskRenewalBlocked"
      );
      await expectFreezeFailure(
        {
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x4b),
          duration: 60,
          disputeId: s.id,
          applicants: [signers[0], guardian],
          dispute: s.dPda,
        },
        "RiskRenewalBlocked"
      );
    });

    it("rejects mixed current and previous signer sets with RiskRenewalBlocked (E51)", async () => {
      const validUntil = (await chainNow()) + 3600;
      await setPrevious(previousSet, validUntil);
      try {
        const s = await setupRenewable(4);
        await expectFreezeFailure(
          {
            wallet: s.wallet,
            reason: 1,
            ev: hash(0x4c),
            duration: 60,
            disputeId: s.id,
            applicants: [signers[0], previousSet[0]],
            dispute: s.dPda,
          },
          "RiskRenewalBlocked"
        );
      } finally {
        await resetPrevious();
      }
    });

    it("accepts a previous signer pair during the overlap", async () => {
      const validUntil = (await chainNow()) + 3600;
      await setPrevious(previousSet, validUntil);
      try {
        const s = await setupRenewable(5);
        await freezeTx({
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x4d),
          duration: 60,
          disputeId: s.id,
          applicants: [previousSet[0], previousSet[1]],
          dispute: s.dPda,
        });
        const st = await fetchState(s.wallet);
        assert.isNotNull(st);
        assert.equal(st!.riskCount, 2);
        assert.equal(st!.frozenBy.toBase58(), previousSet[0].publicKey.toBase58());
        assert.equal(st!.lastRiskFreezeBy.toBase58(), previousSet[0].publicKey.toBase58());
      } finally {
        await resetPrevious();
      }
    });

    it("rejects expired previous signers with E51 and then accepts the current set", async () => {
      const expiredUntil = (await chainNow()) - 10;
      await setPrevious(previousSet, expiredUntil);
      try {
        const s = await setupRenewable(6);
        await expectFreezeFailure(
          {
            wallet: s.wallet,
            reason: 1,
            ev: hash(0x4e),
            duration: 60,
            disputeId: s.id,
            applicants: [previousSet[0], previousSet[1]],
            dispute: s.dPda,
          },
          "RiskRenewalBlocked"
        );
        await freezeTx({
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x4f),
          duration: 60,
          disputeId: s.id,
          applicants: [signers[0], signers[1]],
          dispute: s.dPda,
        });
        const st = await fetchState(s.wallet);
        assert.isNotNull(st);
        assert.equal(st!.riskCount, 2);
      } finally {
        await resetPrevious();
      }
    });

    it("enforces the overlap boundary: previous signer works before, fails after", async () => {
      const validUntil = (await chainNow()) + 3;
      await setPrevious(previousSet, validUntil);
      try {
        const wallet1 = Keypair.generate().publicKey;
        await freezeTx({
          wallet: wallet1,
          reason: 1,
          ev: hash(0x50),
          duration: 3600,
          applicants: [previousSet[0]],
        });
        assert.isNotNull(await fetchState(wallet1));
        await sleep(3800);
        const wallet2 = Keypair.generate().publicKey;
        await expectFreezeFailure(
          {
            wallet: wallet2,
            reason: 1,
            ev: hash(0x51),
            duration: 3600,
            applicants: [previousSet[0]],
          },
          "BadSigners"
        );
      } finally {
        await resetPrevious();
      }
    });

    it("rejects renewal without a dispute account with DisputeInvalid (E60)", async () => {
      const s = await setupRenewable(7);
      await expectFreezeFailure(
        {
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x55),
          duration: 60,
          disputeId: s.id,
          applicants: [signers[0], signers[1]],
          dispute: null,
        },
        "DisputeInvalid"
      );
    });

    it("rejects renewal with a zero dispute_id with DisputeInvalid (E60)", async () => {
      const s = await setupRenewable(8);
      await expectFreezeFailure(
        {
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x56),
          duration: 60,
          disputeId: ZERO,
          applicants: [signers[0], signers[1]],
          dispute: null,
        },
        "DisputeInvalid"
      );
    });

    it("rejects renewal with a dispute bound to another wallet with DisputeInvalid (E60)", async () => {
      const s = await setupRenewable(9);
      const other = Keypair.generate();
      const otherId = hash(0x57);
      const otherPda = await openDispute(other, otherId);
      await expectFreezeFailure(
        {
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x58),
          duration: 60,
          disputeId: otherId,
          applicants: [signers[0], signers[1]],
          dispute: otherPda,
        },
        "DisputeInvalid"
      );
    });

    it("rejects renewal when the dispute_id argument does not match the dispute account with DisputeInvalid (E60)", async () => {
      const s = await setupRenewable(10);
      await expectFreezeFailure(
        {
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x59),
          duration: 60,
          disputeId: hash(0x5a),
          applicants: [signers[0], signers[1]],
          dispute: s.dPda,
        },
        "DisputeInvalid"
      );
    });

    it("rejects renewal with a closed dispute with DisputeNotOpen (E61)", async () => {
      const s = await setupRenewable(11);
      await closeDispute(s.walletKp, s.dPda);
      await expectFreezeFailure(
        {
          wallet: s.wallet,
          reason: 1,
          ev: hash(0x5b),
          duration: 60,
          disputeId: s.id,
          applicants: [signers[0], signers[1]],
          dispute: s.dPda,
        },
        "DisputeNotOpen"
      );
    });

    it("keeps E60 before signer-policy E51 and E61 before signer-policy E51", async () => {
      const s1 = await setupRenewable(12);
      const other = Keypair.generate();
      const otherId = hash(0x5c);
      const otherPda = await openDispute(other, otherId);
      await expectFreezeFailure(
        {
          wallet: s1.wallet,
          reason: 1,
          ev: hash(0x5d),
          duration: 60,
          disputeId: otherId,
          applicants: [signers[0]],
          dispute: otherPda,
        },
        "DisputeInvalid"
      );

      const s2 = await setupRenewable(13);
      await closeDispute(s2.walletKp, s2.dPda);
      await expectFreezeFailure(
        {
          wallet: s2.wallet,
          reason: 1,
          ev: hash(0x5e),
          duration: 60,
          disputeId: s2.id,
          applicants: [signers[0]],
          dispute: s2.dPda,
        },
        "DisputeNotOpen"
      );
    });

    it("rejects structurally invalid dispute fixtures with exact E60/E01 codes", async () => {
      const wd = FIXTURE.disputeWallet;
      const cases = [
        { idByte: 0x81, expected: "BadVersion" },
        { idByte: 0x82, expected: "DisputeInvalid" },
        { idByte: 0x83, expected: "DisputeInvalid" },
        { idByte: 0x84, expected: "DisputeInvalid" },
        { idByte: 0x85, expected: "DisputeInvalid" },
        { idByte: 0x86, expected: "DisputeInvalid" },
        { idByte: 0x87, expected: "DisputeInvalid" },
        { idByte: 0x89, expected: "DisputeInvalid" },
      ];
      let i = 0;
      for (const c of cases) {
        const id = hash(c.idByte);
        const dPda = disputePda(wd.publicKey, id);
        await expectFreezeFailure(
          {
            wallet: wd.publicKey,
            reason: 1,
            ev: hash(0x90 + i),
            duration: 1,
            disputeId: id,
            applicants: [signers[0], signers[1]],
            dispute: dPda,
          },
          c.expected
        );
        i++;
      }
    });

    it("keeps E60 before E51 signer failure using a structurally invalid dispute fixture", async () => {
      const wd = FIXTURE.disputeWallet;
      const id = hash(0x83);
      await expectFreezeFailure(
        {
          wallet: wd.publicKey,
          reason: 1,
          ev: hash(0xa0),
          duration: 1,
          disputeId: id,
          applicants: [signers[0]],
          dispute: disputePda(wd.publicKey, id),
        },
        "DisputeInvalid"
      );
    });

    it("accepts risk_total exactly at the 144-hour cap and preserves history", async () => {
      const w = FIXTURE.capBoundary;
      const id = hash(0xb1);
      const dPda = await openDispute(w, id);
      const ev = hash(0xb2);
      await freezeTx({
        wallet: w.publicKey,
        reason: 1,
        ev,
        duration: 1,
        disputeId: id,
        applicants: [signers[0], signers[1]],
        dispute: dPda,
      });
      const st = await fetchState(w.publicKey);
      assert.isNotNull(st);
      assert.equal(st!.riskTotal.toString(), "518400");
      assert.equal(st!.riskCount, 8);
      assert.equal(st!.riskWindowStart.toString(), "4102444800");
      assert.equal(st!.lastRiskFreezeBy.toBase58(), signers[0].publicKey.toBase58());
      assert.equal(st!.frozenUntil.toString(), (st!.appliedAt + 1n).toString());
    });

    it("rejects renewal above the 144-hour cap with RiskCapExceeded (E52)", async () => {
      const w = FIXTURE.capOver;
      const id = hash(0xb3);
      const dPda = await openDispute(w, id);
      await expectFreezeFailure(
        {
          wallet: w.publicKey,
          reason: 1,
          ev: hash(0xb4),
          duration: 1,
          disputeId: id,
          applicants: [signers[0], signers[1]],
          dispute: dPda,
        },
        "RiskCapExceeded"
      );
    });

    it("normalizes an expired 30-day risk window before applying the cap", async () => {
      const w = FIXTURE.oldWindow;
      const id = hash(0xb5);
      const dPda = await openDispute(w, id);
      const ev = hash(0xb6);
      await freezeTx({
        wallet: w.publicKey,
        reason: 1,
        ev,
        duration: 3600,
        disputeId: id,
        applicants: [signers[0], signers[1]],
        dispute: dPda,
      });
      const st = await fetchState(w.publicKey);
      assert.isNotNull(st);
      assert.equal(st!.riskTotal.toString(), "3600");
      assert.equal(st!.riskCount, 8);
      assert.equal(st!.riskWindowStart.toString(), st!.appliedAt.toString());
    });

    it("rejects risk_total_secs overflow with MathOverflow (E22)", async () => {
      const w = FIXTURE.totalOverflow;
      const id = hash(0xb7);
      const dPda = await openDispute(w, id);
      await expectFreezeFailure(
        {
          wallet: w.publicKey,
          reason: 1,
          ev: hash(0xb8),
          duration: 1,
          disputeId: id,
          applicants: [signers[0], signers[1]],
          dispute: dPda,
        },
        "MathOverflow"
      );
    });
  });

  // ---------- R5 ----------

  describe("R5", () => {
    it("accepts a finite R5 by the guardian with exact state and FreezeEvent", async () => {
      const wallet = Keypair.generate().publicKey;
      const ev = hash(0xc1);
      const basis = hash(0xc2);
      const orderEnd = (await chainNow()) + 3600;
      const sig = await freezeTx({
        wallet,
        reason: 5,
        ev,
        duration: 0,
        r5Market: 7,
        basis,
        orderEnd,
        applicants: [guardian],
      });
      const st = await fetchState(wallet);
      assert.isNotNull(st);
      assert.equal(st!.version, 1);
      assert.equal(st!.freezeKind, 2);
      assert.equal(st!.reasonCode, 5);
      assert.equal(st!.frozenBy.toBase58(), guardian.publicKey.toBase58());
      assert.deepEqual(Array.from(st!.evidenceHash), Array.from(ev));
      assert.equal(st!.frozenUntil.toString(), "0");
      assert.equal(st!.orderEnd.toString(), String(orderEnd));
      assert.deepEqual(Array.from(st!.basisDocHash), Array.from(basis));
      assert.equal(st!.r5Market, 7);
      assert.deepEqual(Array.from(st!.disputeId), Array.from(ZERO));
      assert.equal(st!.lastFreezeEnd.toString(), "0");
      assert.equal(st!.riskTotal.toString(), "0");
      assert.equal(st!.riskCount, 0);
      assert.equal(st!.riskWindowStart.toString(), "0");
      assert.equal(st!.lastRiskFreezeBy.toBase58(), PublicKey.default.toBase58());
      assert.isNull(await rawAccount(accountStatePda(wallet)), "AccountState must not be created");

      const evidence = await fetchEvidence(wallet, ev);
      assert.isNotNull(evidence);
      assert.equal(evidence!.reasonCode, 5);
      assert.equal(evidence!.wallet.toBase58(), wallet.toBase58());

      const evt = await eventFromSig(sig, "freezeEvent");
      assert.isNotNull(evt, "FreezeEvent must be emitted");
      assert.equal(evt.wallet.toBase58(), wallet.toBase58());
      assert.equal(evt.freezeKind, 2);
      assert.equal(evt.reasonCode, 5);
      assert.equal(evt.frozenBy.toBase58(), guardian.publicKey.toBase58());
      assert.deepEqual(Array.from(evt.evidenceHash), Array.from(ev));
      assert.equal(evt.frozenUntilTs.toString(), "0");
      assert.equal(evt.orderEndTs.toString(), String(orderEnd));
      assert.equal(evt.ts.toString(), st!.appliedAt.toString());
      assert.equal(evt.slot.toString(), st!.appliedSlot.toString());
    });

    it("accepts an indefinite R5 by a financial signer", async () => {
      const wallet = Keypair.generate().publicKey;
      const ev = hash(0xc3);
      const basis = hash(0xc4);
      await freezeTx({
        wallet,
        reason: 5,
        ev,
        duration: 0,
        r5Market: 2,
        basis,
        orderEnd: 0,
        applicants: [signers[1]],
      });
      const st = await fetchState(wallet);
      assert.isNotNull(st);
      assert.equal(st!.freezeKind, 2);
      assert.equal(st!.frozenBy.toBase58(), signers[1].publicKey.toBase58());
      assert.equal(st!.orderEnd.toString(), "0");
      assert.equal(st!.frozenUntil.toString(), "0");
      assert.equal(st!.r5Market, 2);
      assert.deepEqual(Array.from(st!.basisDocHash), Array.from(basis));
    });

    it("rejects admin-only and multi-applicant R5 requests with BadSigners (E05)", async () => {
      const cases: Keypair[][] = [
        [admins[0]],
        [signers[0], guardian],
        [signers[0], signers[1]],
        [guardian, signers[0]],
      ];
      let i = 0;
      for (const applicants of cases) {
        const wallet = Keypair.generate().publicKey;
        await expectFreezeFailure(
          {
            wallet,
            reason: 5,
            ev: hash(0xc5 + i),
            duration: 0,
            r5Market: 1,
            basis: hash(0xd0 + i),
            orderEnd: 0,
            applicants,
          },
          "BadSigners"
        );
        i++;
      }
    });

    it("rejects invalid R5 parameters with exact error codes", async () => {
      const now = await chainNow();
      const cases: { opts: Partial<FreezeOpts>; expected: string }[] = [
        { opts: { duration: 1 }, expected: "FreezeDurationInvalid" },
        { opts: { disputeId: hash(0xd5) }, expected: "DisputeInvalid" },
        { opts: { r5Market: 0 }, expected: "R5OrderInvalid" },
        { opts: { basis: ZERO }, expected: "R5OrderInvalid" },
        { opts: { orderEnd: now - 100 }, expected: "R5OrderInvalid" },
      ];
      let i = 0;
      for (const c of cases) {
        const wallet = Keypair.generate().publicKey;
        await expectFreezeFailure(
          {
            wallet,
            reason: 5,
            ev: hash(0xd6 + i),
            duration: 0,
            r5Market: 4,
            basis: hash(0xe0 + i),
            orderEnd: 0,
            applicants: [signers[0]],
            ...c.opts,
          },
          c.expected
        );
        i++;
      }
    });

    it("rejects shortening an active R5 hold with R5CannotShorten (E55) and allows extending it", async () => {
      const wallet = Keypair.generate().publicKey;
      const oldEnd = (await chainNow()) + 5000;
      await freezeTx({
        wallet,
        reason: 5,
        ev: hash(0xe6),
        duration: 0,
        r5Market: 1,
        basis: hash(0xe7),
        orderEnd: oldEnd,
        applicants: [guardian],
      });
      await expectFreezeFailure(
        {
          wallet,
          reason: 5,
          ev: hash(0xe8),
          duration: 0,
          r5Market: 1,
          basis: hash(0xe9),
          orderEnd: oldEnd - 100,
          applicants: [signers[0]],
        },
        "R5CannotShorten"
      );

      const newEnd = oldEnd + 1000;
      await freezeTx({
        wallet,
        reason: 5,
        ev: hash(0xea),
        duration: 0,
        r5Market: 1,
        basis: hash(0xeb),
        orderEnd: newEnd,
        applicants: [signers[0]],
      });
      const st = await fetchState(wallet);
      assert.isNotNull(st);
      assert.equal(st!.orderEnd.toString(), String(newEnd));
      assert.equal(st!.frozenBy.toBase58(), signers[0].publicKey.toBase58());

      const wallet2 = Keypair.generate().publicKey;
      await freezeTx({
        wallet: wallet2,
        reason: 5,
        ev: hash(0xec),
        duration: 0,
        r5Market: 1,
        basis: hash(0xed),
        orderEnd: 0,
        applicants: [guardian],
      });
      await expectFreezeFailure(
        {
          wallet: wallet2,
          reason: 5,
          ev: hash(0xee),
          duration: 0,
          r5Market: 1,
          basis: hash(0xef),
          orderEnd: (await chainNow()) + 1000,
          applicants: [signers[0]],
        },
        "R5CannotShorten"
      );
    });

    it("replaces an active R1-R4 hold, deducts exact unused risk time, and preserves risk history", async () => {
      const wallet = Keypair.generate().publicKey;
      await freezeTx({
        wallet,
        reason: 1,
        ev: hash(0xf0),
        duration: 3600,
        applicants: [signers[0]],
      });
      const r1 = await fetchState(wallet);
      assert.isNotNull(r1);
      const orderEnd = (await chainNow()) + 7200;
      await freezeTx({
        wallet,
        reason: 5,
        ev: hash(0xf1),
        duration: 0,
        r5Market: 5,
        basis: hash(0xf2),
        orderEnd,
        applicants: [guardian],
      });
      const st = await fetchState(wallet);
      assert.isNotNull(st);
      assert.equal(st!.freezeKind, 2);
      assert.equal(st!.reasonCode, 5);
      assert.equal(st!.frozenUntil.toString(), "0");
      assert.equal(st!.orderEnd.toString(), String(orderEnd));
      assert.equal(st!.riskCount, r1!.riskCount);
      assert.equal(st!.lastRiskFreezeBy.toBase58(), r1!.lastRiskFreezeBy.toBase58());
      assert.equal(st!.riskWindowStart.toString(), r1!.riskWindowStart.toString());
      assert.equal(st!.lastFreezeEnd.toString(), st!.appliedAt.toString());
      const expectedAfter = r1!.riskTotal - (r1!.frozenUntil - st!.appliedAt);
      assert.equal(st!.riskTotal.toString(), expectedAfter.toString());
      assert.isTrue(st!.riskTotal <= r1!.riskTotal);
      assert.isFalse(expectedAfter < 0n);
    });

    it("does not count R5 time in risk totals or block a later first R1-R4 freeze after expiry", async () => {
      const wallet = Keypair.generate().publicKey;
      const orderEnd = (await chainNow()) + 2;
      await freezeTx({
        wallet,
        reason: 5,
        ev: hash(0xf3),
        duration: 0,
        r5Market: 1,
        basis: hash(0xf4),
        orderEnd,
        applicants: [signers[0]],
      });
      const r5 = await fetchState(wallet);
      assert.isNotNull(r5);
      assert.equal(r5!.riskTotal.toString(), "0");
      assert.equal(r5!.riskCount, 0);
      assert.equal(r5!.riskWindowStart.toString(), "0");
      await sleep(2500);
      await freezeTx({
        wallet,
        reason: 1,
        ev: hash(0xf5),
        duration: 100,
        applicants: [signers[1]],
      });
      const st = await fetchState(wallet);
      assert.isNotNull(st);
      assert.equal(st!.freezeKind, 1);
      assert.equal(st!.riskTotal.toString(), "100");
      assert.equal(st!.riskCount, 1);
      assert.equal(st!.reasonCode, 1);
    });
  });

  // ---------- ACCOUNT SECURITY AND ATOMICITY ----------

  describe("account security and atomicity", () => {
    it("rejects malformed FreezeState accounts with native Anchor errors", async () => {
      const cases = [
        { wallet: FIXTURE.fsEmptyProgram, expected: "AccountDiscriminatorNotFound" },
        { wallet: FIXTURE.fsMalformedDisc, expected: "AccountDiscriminatorMismatch" },
        { wallet: FIXTURE.fsTruncated, expected: "AccountDidNotDeserialize" },
      ];
      let i = 0;
      for (const c of cases) {
        await expectFreezeFailure(
          {
            wallet: c.wallet,
            reason: 1,
            ev: hash(0x10 + i),
            duration: 60,
            applicants: [signers[0]],
          },
          c.expected
        );
        i++;
      }
    });

    it("rejects wrong version, owner, wallet, and bump on FreezeState with exact codes", async () => {
      const cases = [
        { wallet: FIXTURE.fsWrongVersion, expected: "BadVersion" },
        { wallet: FIXTURE.fsWrongOwner, expected: "InvalidOwner" },
        { wallet: FIXTURE.fsWrongWallet, expected: "WalletMismatch" },
        { wallet: FIXTURE.fsWrongBump, expected: "InvalidPda" },
      ];
      let i = 0;
      for (const c of cases) {
        await expectFreezeFailure(
          {
            wallet: c.wallet,
            reason: 1,
            ev: hash(0x14 + i),
            duration: 60,
            applicants: [signers[0]],
          },
          c.expected
        );
        i++;
      }
    });

    it("initializes a prefunded FreezeState PDA and a prefunded FreezeEvidence PDA", async () => {
      const wallet = Keypair.generate().publicKey;
      const ev = hash(0x18);
      const statePk = freezePda(wallet);
      const evPk = evidencePda(wallet, ev);
      const fundTx = new Transaction().add(
        SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: statePk, lamports: 1_000_000 }),
        SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: evPk, lamports: 1_000_000 })
      );
      await provider.sendAndConfirm(fundTx, [payer]);

      await freezeTx({
        wallet,
        reason: 3,
        ev,
        duration: 120,
        applicants: [signers[2]],
      });
      const st = await fetchState(wallet);
      assert.isNotNull(st);
      assert.equal(st!.reasonCode, 3);
      assert.equal(st!.frozenBy.toBase58(), signers[2].publicKey.toBase58());
      const stateInfo = await conn.getAccountInfo(statePk, "confirmed");
      assert.equal(stateInfo!.owner.toBase58(), program.programId.toBase58());
      assert.equal(stateInfo!.data.length, 8 + 258);
      const evInfo = await conn.getAccountInfo(evPk, "confirmed");
      assert.equal(evInfo!.owner.toBase58(), program.programId.toBase58());
      assert.equal(evInfo!.data.length, 8 + 75);
      const evidence = await fetchEvidence(wallet, ev);
      assert.equal(evidence!.reasonCode, 3);
    });

    it("rejects cross-wallet substitution of FreezeState and FreezeEvidence PDAs with InvalidPda (E03)", async () => {
      const walletA = Keypair.generate().publicKey;
      const walletB = Keypair.generate().publicKey;
      const ev = hash(0x19);
      await expectFreezeFailure(
        {
          wallet: walletA,
          reason: 1,
          ev,
          duration: 60,
          applicants: [signers[0]],
          freezeState: freezePda(walletB),
        },
        "InvalidPda"
      );
      await expectFreezeFailure(
        {
          wallet: walletA,
          reason: 1,
          ev,
          duration: 60,
          applicants: [signers[0]],
          freezeEvidence: evidencePda(walletB, ev),
        },
        "InvalidPda"
      );
      assert.isNull(await rawAccount(freezePda(walletA)));
      assert.isNull(await rawAccount(evidencePda(walletA, ev)));
      assert.isNull(await rawAccount(freezePda(walletB)));
      assert.isNull(await rawAccount(evidencePda(walletB, ev)));
    });

    it("does not create or modify AccountState on freeze for a wallet that already has AccountState", async () => {
      const wallet = keyFromSeed(0x52).publicKey;
      const stateAccount = accountStatePda(wallet);
      const beforeAccountState = await rawAccount(stateAccount);
      assert.isNotNull(beforeAccountState, "AccountState fixture must exist");
      const ev = hash(0x1a);
      await freezeTx({
        wallet,
        reason: 1,
        ev,
        duration: 1800,
        applicants: [signers[0]],
      });
      const st = await fetchState(wallet);
      assert.isNotNull(st);
      assert.equal(st!.frozenUntil.toString(), (st!.appliedAt + 1800n).toString());
      assert.deepEqual(
        await rawAccount(stateAccount),
        beforeAccountState,
        "AccountState bytes must not change"
      );
    });

    it("leaves no partial accounts when the first freeze fails validation", async () => {
      const wallet = Keypair.generate().publicKey;
      const ev = hash(0x1a);
      await expectFreezeFailure(
        {
          wallet,
          reason: 1,
          ev,
          duration: 0,
          applicants: [signers[0]],
        },
        "FreezeDurationInvalid"
      );
      assert.isNull(await rawAccount(freezePda(wallet)));
      assert.isNull(await rawAccount(evidencePda(wallet, ev)));
      assert.isNull(await rawAccount(accountStatePda(wallet)));
    });
  });

  // ---------- Release instructions (A4) ----------

  describe("release instructions", () => {
    const ZERO_HASH = Buffer.alloc(32, 0);

    async function releaseRisk(signer: Keypair, wallet: PublicKey, reason: Buffer) {
      return (program.methods as any)
        .releaseRisk(Array.from(reason))
        .accountsPartial({
          signer: signer.publicKey,
          config,
          freezeState: freezePda(wallet),
        })
        .signers([signer])
        .rpc();
    }

    async function releaseR5Auto(payerKp: Keypair, wallet: PublicKey) {
      return (program.methods as any)
        .releaseR5Auto()
        .accountsPartial({
          payer: payerKp.publicKey,
          config,
          freezeState: freezePda(wallet),
        })
        .signers([payerKp])
        .rpc();
    }

    async function releaseR5Doc(
      s1: Keypair,
      s2: Keypair,
      reviewer: Keypair,
      wallet: PublicKey,
      doc: Buffer
    ) {
      return (program.methods as any)
        .releaseR5Document(Array.from(doc))
        .accountsPartial({
          firstSigner: s1.publicKey,
          secondSigner: s2.publicKey,
          legalReviewer: reviewer.publicKey,
          payer: payer.publicKey,
          config,
          freezeState: freezePda(wallet),
        })
        .signers([s1, s2, reviewer])
        .rpc();
    }

    async function expectReleaseFailure(
      fn: () => Promise<any>,
      wallet: PublicKey,
      expected: string
    ) {
      const before = await rawAccount(freezePda(wallet));
      let caught: any = null;
      try {
        await fn();
      } catch (e) {
        caught = e;
      }
      assert.isNotNull(caught, `expected release failure ${expected}`);
      assert.equal(errName(caught), expected);
      assert.deepEqual(
        await rawAccount(freezePda(wallet)),
        before,
        "FreezeState must be unchanged on failed release"
      );
    }

    it("release_risk: applicant needs a reason while active; another active signer releases with zero hash", async () => {
      const wallet = Keypair.generate().publicKey;
      const ev = hash(0xe1);
      await freezeTx({
        wallet,
        reason: 2,
        ev,
        duration: 3600,
        applicants: [signers[0]],
      });
      await expectReleaseFailure(
        () => releaseRisk(signers[0], wallet, ZERO_HASH),
        wallet,
        "ReleaseReasonRequired"
      );
      const sig = await releaseRisk(signers[0], wallet, hash(0xe2));
      const st = await fetchState(wallet);
      assert.isNotNull(st);
      assert.equal(st!.freezeKind, 0);
      assert.equal(st!.reasonCode, 0);
      assert.equal(st!.frozenBy.toBase58(), PublicKey.default.toBase58());
      assert.equal(st!.frozenUntil.toString(), "0");
      assert.equal(st!.orderEnd.toString(), "0");
      assert.equal(st!.riskCount, 1, "risk_freeze_count is preserved");
      assert.equal(st!.lastRiskFreezeBy.toBase58(), signers[0].publicKey.toBase58());
      assert.isTrue(BigInt(st!.riskTotal.toString()) <= 3600n);
      assert.isTrue(st!.lastFreezeEnd > 0n, "last_freeze_end_ts updated on active release");
      const evt = await eventFromSig(sig, "releaseEvent");
      assert.isNotNull(evt, "ReleaseEvent must be emitted");
      assert.equal(evt.wallet.toBase58(), wallet.toBase58());
      assert.equal(evt.freezeKind, 1);
      assert.deepEqual(Array.from(evt.liftDocHash), Array.from(hash(0xe2)));
      // Replay/duplicate release fails with E58.
      await expectReleaseFailure(
        () => releaseRisk(signers[1], wallet, ZERO_HASH),
        wallet,
        "NoMatchingHold"
      );

      // Another active signer may release with a zero reason hash.
      const wallet2 = Keypair.generate().publicKey;
      await freezeTx({
        wallet: wallet2,
        reason: 3,
        ev: hash(0xe3),
        duration: 3600,
        applicants: [signers[0]],
      });
      await releaseRisk(signers[1], wallet2, ZERO_HASH);
      const st2 = await fetchState(wallet2);
      assert.isNotNull(st2);
      assert.equal(st2!.freezeKind, 0);
      assert.equal(st2!.riskCount, 1);

      // Unauthorized signer is rejected and leaves the hold unchanged.
      const wallet3 = Keypair.generate().publicKey;
      await freezeTx({
        wallet: wallet3,
        reason: 1,
        ev: hash(0xe4),
        duration: 3600,
        applicants: [signers[0]],
      });
      await expectReleaseFailure(
        () => releaseRisk(unauthorized, wallet3, hash(0xe5)),
        wallet3,
        "Unauthorized"
      );
      assert.equal((await fetchState(wallet3))!.freezeKind, 1);

      // release_risk rejects an R5 hold with E58.
      const r5Wallet = Keypair.generate().publicKey;
      await freezeTx({
        wallet: r5Wallet,
        reason: 5,
        ev: hash(0xe6),
        duration: 0,
        r5Market: 1,
        basis: hash(0xe7),
        orderEnd: 0,
        applicants: [signers[0]],
      });
      await expectReleaseFailure(
        () => releaseRisk(signers[1], r5Wallet, ZERO_HASH),
        r5Wallet,
        "NoMatchingHold"
      );
    });

    it("release_risk: expired hold releases without reason and does not change risk time", async () => {
      const wallet = Keypair.generate().publicKey;
      await freezeTx({
        wallet,
        reason: 1,
        ev: hash(0xe8),
        duration: 1,
        applicants: [signers[0]],
      });
      await sleep(2200);
      const before = await fetchState(wallet);
      assert.isNotNull(before);
      await releaseRisk(signers[0], wallet, ZERO_HASH);
      const after = await fetchState(wallet);
      assert.isNotNull(after);
      assert.equal(after!.freezeKind, 0);
      assert.equal(after!.riskTotal.toString(), before!.riskTotal.toString());
      assert.equal(after!.lastFreezeEnd.toString(), before!.lastFreezeEnd.toString());
      assert.equal(after!.riskCount, before!.riskCount);
    });

    it("release_risk: accepts a previous signer during the overlap", async () => {
      const wallet = Keypair.generate().publicKey;
      const now = await chainNow();
      await setPrevious(previousSet, now + 3600);
      try {
        await freezeTx({
          wallet,
          reason: 1,
          ev: hash(0xe9),
          duration: 3600,
          applicants: [previousSet[0]],
        });
        await releaseRisk(previousSet[1], wallet, ZERO_HASH);
        assert.equal((await fetchState(wallet))!.freezeKind, 0);
      } finally {
        await resetPrevious();
      }
    });

    it("release_r5_auto: releases finite R5 only after order_end, permissionlessly; replay fails E58", async () => {
      const wallet = Keypair.generate().publicKey;
      const basis = hash(0xf2);
      const orderEnd = (await chainNow()) + 2;
      await freezeTx({
        wallet,
        reason: 5,
        ev: hash(0xf1),
        duration: 0,
        r5Market: 4,
        basis,
        orderEnd,
        applicants: [signers[0]],
      });
      // Before order_end: E58, state unchanged. The caller is an arbitrary
      // funded outsider (payer), which shows the instruction is permissionless.
      await expectReleaseFailure(
        () => releaseR5Auto(unauthorized, wallet),
        wallet,
        "NoMatchingHold"
      );
      await sleep(3200);
      const sig = await releaseR5Auto(unauthorized, wallet);
      const st = await fetchState(wallet);
      assert.isNotNull(st);
      assert.equal(st!.freezeKind, 0);
      assert.equal(st!.reasonCode, 0);
      assert.equal(st!.orderEnd.toString(), "0");
      assert.equal(st!.basisDocHash.toString("hex"), ZERO_HASH.toString("hex"));
      assert.equal(st!.r5Market, 0);
      assert.equal(st!.riskCount, 0);
      assert.equal(st!.riskTotal.toString(), "0");
      assert.equal(st!.disputeId.toString("hex"), ZERO.toString("hex"));
      const evt = await eventFromSig(sig, "releaseEvent");
      assert.isNotNull(evt, "ReleaseEvent must be emitted");
      assert.equal(evt.freezeKind, 2);
      assert.deepEqual(Array.from(evt.liftDocHash), Array.from(ZERO_HASH));
      // Replay after release fails with E58.
      await expectReleaseFailure(
        () => releaseR5Auto(unauthorized, wallet),
        wallet,
        "NoMatchingHold"
      );

      // Indefinite R5 never auto-releases.
      const indefinite = Keypair.generate().publicKey;
      await freezeTx({
        wallet: indefinite,
        reason: 5,
        ev: hash(0xf3),
        duration: 0,
        r5Market: 5,
        basis: hash(0xf4),
        orderEnd: 0,
        applicants: [signers[0]],
      });
      await expectReleaseFailure(
        () => releaseR5Auto(unauthorized, indefinite),
        indefinite,
        "NoMatchingHold"
      );

      // A risk hold is not an R5 hold.
      const riskWallet = Keypair.generate().publicKey;
      await freezeTx({
        wallet: riskWallet,
        reason: 1,
        ev: hash(0xf5),
        duration: 3600,
        applicants: [signers[0]],
      });
      await expectReleaseFailure(
        () => releaseR5Auto(unauthorized, riskWallet),
        riskWallet,
        "NoMatchingHold"
      );
    });

    it("release_r5_document: releases an active indefinite R5 with two signers and the primary reviewer", async () => {
      const wallet = Keypair.generate().publicKey;
      const basis = hash(0xa1);
      await freezeTx({
        wallet,
        reason: 5,
        ev: hash(0xa2),
        duration: 0,
        r5Market: 3,
        basis,
        orderEnd: 0,
        applicants: [signers[0]],
      });
      const doc = hash(0xa3);

      // Invalid reviewer.
      await expectReleaseFailure(
        () => releaseR5Doc(signers[0], signers[1], admins[0], wallet, doc),
        wallet,
        "R5LiftDocInvalid"
      );
      // Zero lift hash and lift hash equal to the basis document.
      await expectReleaseFailure(
        () => releaseR5Doc(signers[0], signers[1], legalReviewer, wallet, ZERO_HASH),
        wallet,
        "R5LiftDocInvalid"
      );
      await expectReleaseFailure(
        () => releaseR5Doc(signers[0], signers[1], legalReviewer, wallet, basis),
        wallet,
        "R5LiftDocInvalid"
      );
      // Single signer (same key twice), unauthorized second signer, and
      // guardian/admin are rejected by the signer-set policy.
      await expectReleaseFailure(
        () => releaseR5Doc(signers[0], signers[0], legalReviewer, wallet, doc),
        wallet,
        "R5LiftSigners"
      );
      await expectReleaseFailure(
        () => releaseR5Doc(signers[0], unauthorized, legalReviewer, wallet, doc),
        wallet,
        "R5LiftSigners"
      );
      await expectReleaseFailure(
        () => releaseR5Doc(guardian, signers[1], legalReviewer, wallet, doc),
        wallet,
        "R5LiftSigners"
      );

      // Valid documented lift of an indefinite hold.
      const sig = await releaseR5Doc(signers[0], signers[1], legalReviewer, wallet, doc);
      const st = await fetchState(wallet);
      assert.isNotNull(st);
      assert.equal(st!.freezeKind, 0);
      assert.equal(st!.reasonCode, 0);
      assert.equal(st!.orderEnd.toString(), "0");
      assert.equal(st!.basisDocHash.toString("hex"), ZERO_HASH.toString("hex"));
      assert.equal(st!.r5Market, 0);
      assert.equal(st!.riskCount, 0);
      assert.equal(st!.riskTotal.toString(), "0");
      const evt = await eventFromSig(sig, "releaseEvent");
      assert.isNotNull(evt, "ReleaseEvent must be emitted");
      assert.equal(evt.wallet.toBase58(), wallet.toBase58());
      assert.equal(evt.freezeKind, 2);
      assert.deepEqual(Array.from(evt.liftDocHash), Array.from(doc));
      // Duplicate release fails with E58.
      await expectReleaseFailure(
        () => releaseR5Doc(signers[0], signers[1], legalReviewer, wallet, hash(0xa4)),
        wallet,
        "NoMatchingHold"
      );
    });

    it("release_r5_document: backup reviewer works; expired R5 rejects document release with E58", async () => {
      const wallet = Keypair.generate().publicKey;
      await freezeTx({
        wallet,
        reason: 5,
        ev: hash(0xb1),
        duration: 0,
        r5Market: 6,
        basis: hash(0xb2),
        orderEnd: 0,
        applicants: [guardian],
      });
      const doc = hash(0xb3);
      await releaseR5Doc(signers[0], signers[1], legalReviewerBackup, wallet, doc);
      assert.equal((await fetchState(wallet))!.freezeKind, 0);

      // Finite R5 that has already expired: document release is E58; the
      // automatic release path is the only valid path.
      const expiredWallet = Keypair.generate().publicKey;
      const orderEnd = (await chainNow()) + 2;
      await freezeTx({
        wallet: expiredWallet,
        reason: 5,
        ev: hash(0xb4),
        duration: 0,
        r5Market: 6,
        basis: hash(0xb5),
        orderEnd,
        applicants: [signers[0]],
      });
      await sleep(3200);
      await expectReleaseFailure(
        () => releaseR5Doc(signers[0], signers[1], legalReviewer, expiredWallet, hash(0xb6)),
        expiredWallet,
        "NoMatchingHold"
      );

      // release_r5_document rejects a risk hold with E58.
      const riskWallet = Keypair.generate().publicKey;
      await freezeTx({
        wallet: riskWallet,
        reason: 1,
        ev: hash(0xb7),
        duration: 3600,
        applicants: [signers[0]],
      });
      await expectReleaseFailure(
        () => releaseR5Doc(signers[0], signers[1], legalReviewer, riskWallet, hash(0xb8)),
        riskWallet,
        "NoMatchingHold"
      );
    });
  });
});
