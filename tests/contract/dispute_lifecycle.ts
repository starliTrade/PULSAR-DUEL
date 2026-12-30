import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import type { PulsarSettlement } from "../../target/types/pulsar_settlement";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { assert } from "chai";

describe("dispute_lifecycle", () => {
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

  const keyFromSeed = (byte: number) => Keypair.fromSeed(Buffer.alloc(32, byte));
  const disputeFixtureWallet = keyFromSeed(0x67);
  const wrongWalletFixture = keyFromSeed(0x71).publicKey;
  const did = (byte: number) => Buffer.alloc(32, byte);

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

  async function accountInfoSnapshot(pk: PublicKey) {
    const info = await conn.getAccountInfo(pk, "confirmed");
    if (!info) return null;
    return {
      lamports: info.lamports,
      data: Buffer.from(info.data).toString("base64"),
      owner: info.owner.toBase58(),
    };
  }

  function decodeDispute(data: Buffer) {
    let o = 8;
    const version = data.readUInt8(o); o += 1;
    const bump = data.readUInt8(o); o += 1;
    const wallet = new PublicKey(data.subarray(o, o + 32)); o += 32;
    const disputeId = Buffer.from(data.subarray(o, o + 32)); o += 32;
    const status = data.readUInt8(o); o += 1;
    const openedAt = data.readBigInt64LE(o); o += 8;
    const closedAt = data.readBigInt64LE(o); o += 8;
    return { version, bump, wallet, disputeId, status, openedAt, closedAt };
  }

  async function fetchDispute(pda: PublicKey) {
    const info = await conn.getAccountInfo(pda, "confirmed");
    if (!info) return null;
    return decodeDispute(Buffer.from(info.data));
  }

  async function accountStatePdaSnapshot(wallet: PublicKey) {
    return accountInfoSnapshot(accountStatePda(wallet));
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
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  }

  async function expectCloseFailure(
    wallet: Keypair,
    pda: PublicKey,
    expectedName: string
  ) {
    const beforeDispute = await accountInfoSnapshot(pda);
    const beforeState = await accountStatePdaSnapshot(wallet.publicKey);
    let caught: any = null;
    try {
      await program.methods
        .closeDispute()
        .accountsPartial({ wallet: wallet.publicKey, dispute: pda })
        .signers([wallet])
        .rpc();
    } catch (e) {
      caught = e;
    }
    assert.isNotNull(caught, `close must fail with ${expectedName}`);
    assert.equal(errName(caught), expectedName);
    assert.deepEqual(
      await accountInfoSnapshot(pda),
      beforeDispute,
      "dispute account must remain unchanged"
    );
    assert.deepEqual(
      await accountStatePdaSnapshot(wallet.publicKey),
      beforeState,
      "AccountState must remain unchanged"
    );
  }

  it("opens a dispute with exact fields and emits DisputeOpened", async () => {
    const wallet = Keypair.generate();
    const id = did(10);
    const pda = disputePda(wallet.publicKey, id);
    const beforeState = await accountStatePdaSnapshot(wallet.publicKey);

    const sig = await program.methods
      .openDispute(Array.from(id))
      .accountsPartial({
        payer: payer.publicKey,
        wallet: wallet.publicKey,
        dispute: pda,
        systemProgram: SystemProgram.programId,
      })
      .signers([wallet])
      .rpc();

    const opened = await fetchDispute(pda);
    assert.isNotNull(opened);
    assert.equal(opened!.wallet.toBase58(), wallet.publicKey.toBase58());
    assert.deepEqual(Array.from(opened!.disputeId), Array.from(id));
    assert.equal(opened!.version, 1);
    assert.equal(opened!.status, 1);
    assert.equal(Number(opened!.closedAt), 0);
    assert.isAbove(Number(opened!.openedAt), 0);

    const ev = await eventFromSig(sig, "disputeOpened");
    assert.isNotNull(ev, "DisputeOpened event must be emitted");
    assert.equal(ev.wallet.toBase58(), wallet.publicKey.toBase58());
    assert.deepEqual(Array.from(ev.disputeId), Array.from(id));
    assert.equal(ev.ts.toString(), opened!.openedAt.toString());
    assert.isAbove(Number(ev.slot), 0);

    const afterState = await accountStatePdaSnapshot(wallet.publicKey);
    assert.deepEqual(afterState, beforeState, "AccountState must remain unchanged");
  });

  it("closes a dispute, records closed_at, emits DisputeClosed, and keeps the account allocated", async () => {
    const wallet = Keypair.generate();
    const id = did(11);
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

    const opened = await fetchDispute(pda);
    assert.isNotNull(opened);

    const sig = await program.methods
      .closeDispute()
      .accountsPartial({
        wallet: wallet.publicKey,
        dispute: pda,
      })
      .signers([wallet])
      .rpc();

    const closed = await fetchDispute(pda);
    assert.isNotNull(closed);
    assert.equal(closed!.status, 2);
    assert.isAbove(Number(closed!.closedAt), 0);
    assert.isAtLeast(Number(closed!.closedAt), Number(opened!.openedAt));

    const info = await conn.getAccountInfo(pda, "confirmed");
    assert.isNotNull(info, "closed dispute account must remain allocated");

    const ev = await eventFromSig(sig, "disputeClosed");
    assert.isNotNull(ev, "DisputeClosed event must be emitted");
    assert.equal(ev.wallet.toBase58(), wallet.publicKey.toBase58());
    assert.deepEqual(Array.from(ev.disputeId), Array.from(id));
    assert.equal(ev.ts.toString(), closed!.closedAt.toString());
  });

  it("rejects a zero dispute id with DisputeInvalid and creates no account", async () => {
    const wallet = Keypair.generate();
    const id = did(0);
    const pda = disputePda(wallet.publicKey, id);
    const beforeState = await accountStatePdaSnapshot(wallet.publicKey);

    let caught: any = null;
    try {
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
    } catch (e) {
      caught = e;
    }
    assert.isNotNull(caught, "zero dispute id must fail");
    assert.equal(errName(caught), "DisputeInvalid");

    assert.isNull(await conn.getAccountInfo(pda, "confirmed"), "no account may be created on failure");
    assert.deepEqual(await accountStatePdaSnapshot(wallet.publicKey), beforeState);
  });

  it("rejects a dispute account that is not the canonical PDA with InvalidPda", async () => {
    const wallet = Keypair.generate();
    const id = did(19);
    const wrongAccount = Keypair.generate().publicKey;

    let caught: any = null;
    try {
      await program.methods
        .openDispute(Array.from(id))
        .accountsPartial({
          payer: payer.publicKey,
          wallet: wallet.publicKey,
          dispute: wrongAccount,
          systemProgram: SystemProgram.programId,
        })
        .signers([wallet])
        .rpc();
    } catch (e) {
      caught = e;
    }
    assert.isNotNull(caught, "wrong dispute PDA must fail");
    assert.equal(errName(caught), "InvalidPda");
    assert.isNull(await conn.getAccountInfo(wrongAccount, "confirmed"), "no account may be created");
    assert.isNull(await conn.getAccountInfo(disputePda(wallet.publicKey, id), "confirmed"));
  });

  it("opens a prefunded dispute PDA and marks it open", async () => {
    const wallet = Keypair.generate();
    const id = did(20);
    const pda = disputePda(wallet.publicKey, id);

    const fundTx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: pda,
        lamports: 1_000_000,
      })
    );
    await provider.sendAndConfirm(fundTx, [payer]);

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

    const opened = await fetchDispute(pda);
    assert.isNotNull(opened, "prefunded dispute PDA must be initialized");
    assert.equal(opened!.status, 1);
    assert.equal(opened!.version, 1);
    assert.equal(opened!.wallet.toBase58(), wallet.publicKey.toBase58());
    assert.deepEqual(Array.from(opened!.disputeId), Array.from(id));

    const info = await conn.getAccountInfo(pda, "confirmed");
    assert.equal(info!.owner.toBase58(), program.programId.toBase58());
    assert.equal(info!.data.length, 8 + 83);
  });

  it("rejects a pre-existing dispute PDA (duplicate opening) with DisputeInvalid", async () => {
    const wallet = Keypair.generate();
    const id = did(12);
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

    const before = await accountInfoSnapshot(pda);

    let caught: any = null;
    try {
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
    } catch (e) {
      caught = e;
    }
    assert.isNotNull(caught, "duplicate opening must fail");
    assert.equal(errName(caught), "DisputeInvalid");
    assert.deepEqual(await accountInfoSnapshot(pda), before, "dispute must remain unchanged");
  });

  it("rejects open_dispute on a wrong-owner account with DisputeInvalid", async () => {
    const id = did(0x85);
    const pda = disputePda(disputeFixtureWallet.publicKey, id);
    const before = await accountInfoSnapshot(pda);
    const beforeState = await accountStatePdaSnapshot(disputeFixtureWallet.publicKey);

    let caught: any = null;
    try {
      await program.methods
        .openDispute(Array.from(id))
        .accountsPartial({
          payer: payer.publicKey,
          wallet: disputeFixtureWallet.publicKey,
          dispute: pda,
          systemProgram: SystemProgram.programId,
        })
        .signers([disputeFixtureWallet])
        .rpc();
    } catch (e) {
      caught = e;
    }
    assert.isNotNull(caught);
    assert.equal(errName(caught), "DisputeInvalid");
    assert.deepEqual(await accountInfoSnapshot(pda), before);
    assert.deepEqual(await accountStatePdaSnapshot(disputeFixtureWallet.publicKey), beforeState);
  });

  it("rejects cross-wallet close with DisputeInvalid and leaves the original dispute unchanged", async () => {
    const walletA = Keypair.generate();
    const walletB = Keypair.generate();
    const id = did(13);
    const pda = disputePda(walletA.publicKey, id);

    await program.methods
      .openDispute(Array.from(id))
      .accountsPartial({
        payer: payer.publicKey,
        wallet: walletA.publicKey,
        dispute: pda,
        systemProgram: SystemProgram.programId,
      })
      .signers([walletA])
      .rpc();

    await expectCloseFailure(walletB, pda, "DisputeInvalid");
  });

  it("rejects closing a random account with DisputeInvalid", async () => {
    const wallet = Keypair.generate();
    const id = did(14);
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

    await expectCloseFailure(wallet, Keypair.generate().publicKey, "DisputeInvalid");
  });

  it("rejects close on a wrong-owner dispute fixture with DisputeInvalid", async () => {
    await expectCloseFailure(
      disputeFixtureWallet,
      disputePda(disputeFixtureWallet.publicKey, did(0x85)),
      "DisputeInvalid"
    );
  });

  it("rejects close on a malformed-discriminator dispute fixture with DisputeInvalid", async () => {
    await expectCloseFailure(
      disputeFixtureWallet,
      disputePda(disputeFixtureWallet.publicKey, did(0x86)),
      "DisputeInvalid"
    );
  });

  it("rejects close on a wrong-bump dispute fixture with DisputeInvalid", async () => {
    await expectCloseFailure(
      disputeFixtureWallet,
      disputePda(disputeFixtureWallet.publicKey, did(0x82)),
      "DisputeInvalid"
    );
  });

  it("rejects close on a wrong stored wallet fixture with DisputeInvalid", async () => {
    assert.isNotNull(wrongWalletFixture);
    await expectCloseFailure(
      disputeFixtureWallet,
      disputePda(disputeFixtureWallet.publicKey, did(0x83)),
      "DisputeInvalid"
    );
  });

  it("rejects close on a PDA-mismatched dispute fixture with DisputeInvalid", async () => {
    await expectCloseFailure(
      disputeFixtureWallet,
      disputePda(disputeFixtureWallet.publicKey, did(0x87)),
      "DisputeInvalid"
    );
  });

  it("rejects close on invalid status values with DisputeInvalid", async () => {
    await expectCloseFailure(
      disputeFixtureWallet,
      disputePda(disputeFixtureWallet.publicKey, did(0x84)),
      "DisputeInvalid"
    );
    await expectCloseFailure(
      disputeFixtureWallet,
      disputePda(disputeFixtureWallet.publicKey, did(0x89)),
      "DisputeInvalid"
    );
  });

  it("rejects close on an unsupported dispute version with BadVersion (E01)", async () => {
    await expectCloseFailure(
      disputeFixtureWallet,
      disputePda(disputeFixtureWallet.publicKey, did(0x81)),
      "BadVersion"
    );
  });

  it("rejects closing an already closed dispute with DisputeNotOpen", async () => {
    const wallet = Keypair.generate();
    const id = did(15);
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

    await program.methods
      .closeDispute()
      .accountsPartial({
        wallet: wallet.publicKey,
        dispute: pda,
      })
      .signers([wallet])
      .rpc();

    await expectCloseFailure(wallet, pda, "DisputeNotOpen");
  });

  it("does not allow reopening a closed dispute id (DisputeInvalid)", async () => {
    const wallet = Keypair.generate();
    const id = did(16);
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

    await program.methods
      .closeDispute()
      .accountsPartial({
        wallet: wallet.publicKey,
        dispute: pda,
      })
      .signers([wallet])
      .rpc();

    const closedBefore = await accountInfoSnapshot(pda);

    let caught: any = null;
    try {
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
    } catch (e) {
      caught = e;
    }
    assert.isNotNull(caught, "reopening closed id must fail");
    assert.equal(errName(caught), "DisputeInvalid");
    assert.deepEqual(await accountInfoSnapshot(pda), closedBefore);
  });

  it("preserves AccountState across open and close", async () => {
    const wallet = Keypair.generate();
    const id = did(17);
    const pda = disputePda(wallet.publicKey, id);
    const asPda = accountStatePda(wallet.publicKey);

    const before = await accountInfoSnapshot(asPda);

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

    const afterOpen = await accountInfoSnapshot(asPda);
    assert.deepEqual(afterOpen, before, "AccountState must remain unchanged after open");

    await program.methods
      .closeDispute()
      .accountsPartial({
        wallet: wallet.publicKey,
        dispute: pda,
      })
      .signers([wallet])
      .rpc();

    const afterClose = await accountInfoSnapshot(asPda);
    assert.deepEqual(afterClose, before, "AccountState must remain unchanged after close");
  });

  it("records nonzero timestamps consistent with transaction context", async () => {
    const wallet = Keypair.generate();
    const id = did(18);
    const pda = disputePda(wallet.publicKey, id);

    const openSig = await program.methods
      .openDispute(Array.from(id))
      .accountsPartial({
        payer: payer.publicKey,
        wallet: wallet.publicKey,
        dispute: pda,
        systemProgram: SystemProgram.programId,
      })
      .signers([wallet])
      .rpc();

    const opened = await fetchDispute(pda);
    assert.isNotNull(opened);
    assert.isAbove(Number(opened!.openedAt), 0);

    const closeSig = await program.methods
      .closeDispute()
      .accountsPartial({
        wallet: wallet.publicKey,
        dispute: pda,
      })
      .signers([wallet])
      .rpc();

    const closed = await fetchDispute(pda);
    assert.isNotNull(closed);
    assert.isAbove(Number(closed!.closedAt), 0);
    assert.isAtLeast(Number(closed!.closedAt), Number(opened!.openedAt));

    const openEv = await eventFromSig(openSig, "disputeOpened");
    const closeEv = await eventFromSig(closeSig, "disputeClosed");
    assert.isNotNull(openEv);
    assert.isNotNull(closeEv);
    assert.equal(openEv.ts.toString(), opened!.openedAt.toString());
    assert.equal(closeEv.ts.toString(), closed!.closedAt.toString());
  });
});
