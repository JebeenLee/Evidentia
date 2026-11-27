const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const E = require("../scripts/lib/evidentia");

const CASE = "사건-2026-001";
const OTHER_CASE = "사건-2026-999";
const FILE = ethers.toUtf8Bytes("가상 디스크 이미지 내용");
const TAMPERED = (() => {
  const b = new Uint8Array(FILE);
  b[0] ^= 0x01;
  return b;
})();
const DAY = 24n * 3600n;
const ERR = "EvidentiaErrors";

async function deployFixture() {
  const [operator, issuerA, issuerB, analyst, officer, witness, outsider, rogueIssuer, newKey, delegateKey] =
    await ethers.getSigners();
  const registry = await ethers.deployContract("EthereumDIDRegistry");
  const ev = await ethers.deployContract("Evidentia", [await registry.getAddress(), operator.address]);
  const { chainId } = await ethers.provider.getNetwork();
  const dom = E.domain(chainId, await ev.getAddress());

  const { HANDLER, WITNESS, VIEWER } = E.ROLE;
  await ev.registerIssuer(issuerA.address, "포렌식 업체 A", E.roleMask(HANDLER, WITNESS));
  await ev.registerIssuer(issuerB.address, "수사기관 B", E.roleMask(HANDLER, WITNESS, VIEWER));

  const caseId = E.caseIdOf(CASE);
  const now = BigInt(await time.latest());

  // signer: 서명하는 키, opts.issuer: 자격에 적힐 발급 기관 신원 (기본은 서명 키와 같음)
  async function issue(signer, subject, opts = {}) {
    const cred = {
      id: opts.id ?? E.newCredentialId(),
      issuer: opts.issuer ?? signer.address,
      subject: subject.address ?? subject,
      role: opts.role ?? HANDLER,
      caseId: opts.caseId ?? caseId,
      validFrom: opts.validFrom ?? now - 60n,
      validUntil: opts.validUntil ?? now + 30n * DAY,
    };
    const sig = await E.signCredential(signer, opts.dom ?? dom, cred);
    return { cred, sig };
  }

  const analystCred = await issue(issuerA, analyst);
  const officerCred = await issue(issuerB, officer);

  const hash = E.fileHash(FILE);
  const id = await ev.evidenceId(hash, caseId);
  const acquiredAt = now - 3600n;

  function register(by = analyst, credPair = analystCred, witnessArg = E.EMPTY_WITNESS, fh = hash, acq = acquiredAt) {
    return ev
      .connect(by)
      .registerEvidence(fh, acq, "FTK Imager 4.7", "web-server-01 /dev/sda", credPair.cred, credPair.sig, witnessArg);
  }

  async function offer(nonce = E.randomNonce(), to = officer, from = analyst, credPair = analystCred) {
    await ev
      .connect(from)
      .offerTransfer(id, to.address ?? to, nonce, E.commitmentOf(FILE, nonce), credPair.cred, credPair.sig);
    return nonce;
  }

  async function witnessArg(wSigner, opts = {}) {
    const wIdentity = opts.identity ?? wSigner.address;
    const credPair = opts.credPair ?? (await issue(issuerB, wIdentity, { role: WITNESS }));
    const acq = { fileHash: opts.fileHash ?? hash, caseId, collector: analyst.address, acquiredAt };
    const signature = await E.signAcquisition(wSigner, dom, acq);
    return { witness: wIdentity, signature, cred: credPair.cred, credSignature: credPair.sig };
  }

  return {
    registry, ev, dom, chainId, caseId, now, hash, id, acquiredAt,
    operator, issuerA, issuerB, analyst, officer, witness, outsider, rogueIssuer, newKey, delegateKey,
    issue, analystCred, officerCred, register, offer, witnessArg,
  };
}

describe("Evidentia", function () {
  describe("1. 자격(EIP-712)과 W3C VC", function () {
    it("signTypedData로 만든 자격이 통과하고, 보관자(신원)·실제 키·자격 다이제스트가 이벤트에 남는다", async function () {
      const f = await loadFixture(deployFixture);
      expect(await f.ev.credentialDigest(f.analystCred.cred)).to.equal(E.credentialDigest(f.dom, f.analystCred.cred));
      await expect(f.register())
        .to.emit(f.ev, "EvidenceRegistered")
        .withArgs(
          f.id, f.caseId, f.analyst.address, f.analyst.address, f.hash, f.acquiredAt,
          "FTK Imager 4.7", "web-server-01 /dev/sda",
          E.credentialDigest(f.dom, f.analystCred.cred), f.issuerA.address,
          ethers.ZeroAddress, ethers.ZeroHash, ethers.ZeroAddress,
        );
      const e = await f.ev.evidences(f.id);
      expect(e.custodian).to.equal(f.analyst.address);
      expect(e.fileHash).to.equal(f.hash);
    });

    it("VC로 바꿨다가 되돌리면 같은 자격과 서명이 나오고, 그대로 컨트랙트에 낼 수 있다", async function () {
      const f = await loadFixture(deployFixture);
      const vc = E.toVerifiableCredential({ ...f.analystCred, signature: f.analystCred.sig, dom: f.dom, issuerName: "포렌식 업체 A", caseName: CASE });
      expect(vc["@context"][0]).to.equal("https://www.w3.org/ns/credentials/v2");
      expect(vc.issuer.id).to.equal(E.didOf(f.chainId, f.issuerA.address));
      expect(vc.credentialSubject.id).to.match(/^did:ethr:0x7a69:0x/);
      const back = E.fromVerifiableCredential(JSON.parse(JSON.stringify(vc)));
      expect(back.cred).to.deep.equal({ ...f.analystCred.cred, id: f.analystCred.cred.id.toLowerCase() });
      expect(E.recoverCredentialSigner(back.dom, back.cred, back.signature)).to.equal(f.issuerA.address);
      await expect(f.register(f.analyst, { cred: back.cred, sig: back.signature })).to.emit(f.ev, "EvidenceRegistered");
    });

    it("VC 본문을 고치면(역할, 사건 이름) 불러오기에서 거부된다", async function () {
      const f = await loadFixture(deployFixture);
      const vc = E.toVerifiableCredential({ ...f.analystCred, signature: f.analystCred.sig, dom: f.dom, issuerName: "A", caseName: CASE });
      const roleTampered = JSON.parse(JSON.stringify(vc));
      roleTampered.credentialSubject.role = "viewer";
      expect(() => E.fromVerifiableCredential(roleTampered)).to.throw("서명된 내용이 다르다");
      const nameTampered = JSON.parse(JSON.stringify(vc));
      nameTampered.credentialSubject.case.name = OTHER_CASE;
      expect(() => E.fromVerifiableCredential(nameTampered)).to.throw("사건 이름");
    });

    it("같은 증거를 두 번 등록하면 AlreadyRegistered, 빈 해시는 InvalidFileHash, 미래 수집 일시는 AcquiredInFuture", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      await expect(f.register()).to.be.revertedWithCustomError(f.ev, "AlreadyRegistered");
      await expect(f.register(f.analyst, f.analystCred, E.EMPTY_WITNESS, ethers.ZeroHash)).to.be.revertedWithCustomError(
        f.ev, "InvalidFileHash",
      );
      const future = f.now + 3600n;
      await expect(
        f.register(f.analyst, f.analystCred, E.EMPTY_WITNESS, E.fileHash(TAMPERED), future),
      ).to.be.revertedWithCustomError(f.ev, "AcquiredInFuture");
    });
  });

  describe("2~3. 인계 흐름", function () {
    it("2. 수신 확인 전까지 보관자는 보낸 사람이다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = E.randomNonce();
      await expect(
        f.ev.connect(f.analyst).offerTransfer(f.id, f.officer.address, nonce, E.commitmentOf(FILE, nonce), f.analystCred.cred, f.analystCred.sig),
      )
        .to.emit(f.ev, "TransferRequested")
        .withArgs(
          f.id, f.analyst.address, f.officer.address, f.analyst.address, nonce, E.commitmentOf(FILE, nonce), 0,
          E.credentialDigest(f.dom, f.analystCred.cred), f.issuerA.address,
        );
      const e = await f.ev.evidences(f.id);
      expect(e.custodian).to.equal(f.analyst.address);
      expect(e.pendingTo).to.equal(f.officer.address);
    });

    it("요청 중이면 TransferPending, 보관자가 아니면 NotCustodian, 없는 증거는 EvidenceNotFound, 잘못된 받는 사람·약속값 거부", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      await expect(f.offer(E.randomNonce(), f.officer, f.outsider)).to.be.revertedWithCustomError(f.ev, "NotCustodian");
      const n = E.randomNonce();
      await expect(
        f.ev.connect(f.analyst).offerTransfer(f.id, f.analyst.address, n, E.commitmentOf(FILE, n), f.analystCred.cred, f.analystCred.sig),
      ).to.be.revertedWithCustomError(f.ev, "InvalidRecipient");
      await expect(
        f.ev.connect(f.analyst).offerTransfer(f.id, f.officer.address, n, ethers.ZeroHash, f.analystCred.cred, f.analystCred.sig),
      ).to.be.revertedWithCustomError(f.ev, "InvalidCommitment");
      await f.offer();
      await expect(f.offer()).to.be.revertedWithCustomError(f.ev, "TransferPending");
      await expect(f.ev.cancelTransfer(ethers.ZeroHash)).to.be.revertedWithCustomError(f.ev, "EvidenceNotFound");
    });

    it("3. 정상 인계 후 보관자가 바뀌고 seq가 오른다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = await f.offer();
      await expect(
        f.ev.connect(f.officer).acceptTransfer(f.id, E.possessionProof(FILE, nonce), f.officerCred.cred, f.officerCred.sig),
      )
        .to.emit(f.ev, "TransferCompleted")
        .withArgs(f.id, f.analyst.address, f.officer.address, f.officer.address, 1, E.credentialDigest(f.dom, f.officerCred.cred), f.issuerB.address);
      const e = await f.ev.evidences(f.id);
      expect(e.custodian).to.equal(f.officer.address);
      expect(e.pendingTo).to.equal(ethers.ZeroAddress);
      expect(e.seq).to.equal(1n);
      expect(e.commitment).to.equal(ethers.ZeroHash);
    });
  });

  describe("4~6. 보유 증명", function () {
    it("4. 다른 파일로 계산한 값으로는 PossessionProofMismatch", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = await f.offer();
      await expect(
        f.ev.connect(f.officer).acceptTransfer(f.id, E.possessionProof(TAMPERED, nonce), f.officerCred.cred, f.officerCred.sig),
      ).to.be.revertedWithCustomError(f.ev, "PossessionProofMismatch");
    });

    it("5. 공개된 fileHash를 그대로 내면 PossessionProofMismatch", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      await f.offer();
      await expect(
        f.ev.connect(f.officer).acceptTransfer(f.id, f.hash, f.officerCred.cred, f.officerCred.sig),
      ).to.be.revertedWithCustomError(f.ev, "PossessionProofMismatch");
    });

    it("6. 지정되지 않은 제3자의 수신 확인은 NotRecipient", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = await f.offer();
      const outsiderCred = await f.issue(f.issuerB, f.outsider);
      await expect(
        f.ev.connect(f.outsider).acceptTransfer(f.id, E.possessionProof(FILE, nonce), outsiderCred.cred, outsiderCred.sig),
      ).to.be.revertedWithCustomError(f.ev, "NotRecipient");
    });
  });

  describe("7~8. 자격 거부", function () {
    it("7. 등록되지 않은 발급자의 자격은 NotRegisteredIssuer", async function () {
      const f = await loadFixture(deployFixture);
      const bad = await f.issue(f.rogueIssuer, f.analyst);
      await expect(f.register(f.analyst, bad)).to.be.revertedWithCustomError(f.ev, "NotRegisteredIssuer");
    });

    it("7b. 등록된 기관 이름을 적고 다른 키로 서명하면 InvalidCredentialSignature", async function () {
      const f = await loadFixture(deployFixture);
      const forged = await f.issue(f.rogueIssuer, f.analyst, { issuer: f.issuerA.address });
      await expect(f.register(f.analyst, forged)).to.be.revertedWithCustomError(f.ev, "InvalidCredentialSignature");
    });

    it("8a. 남의 자격은 NotCredentialHolder", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.register(f.outsider, f.analystCred)).to.be.revertedWithCustomError(f.ev, "NotCredentialHolder");
    });

    it("8b. 만료된 자격은 CredentialExpired, 시작 전인 자격은 CredentialNotYetValid", async function () {
      const f = await loadFixture(deployFixture);
      const expired = await f.issue(f.issuerA, f.analyst, { validUntil: f.now - 1n });
      await expect(f.register(f.analyst, expired)).to.be.revertedWithCustomError(f.ev, "CredentialExpired");
      const later = await f.issue(f.issuerA, f.analyst, { validFrom: f.now + DAY });
      await expect(f.register(f.analyst, later)).to.be.revertedWithCustomError(f.ev, "CredentialNotYetValid");
    });

    it("8c. 다른 사건의 자격은 WrongCase", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const otherCase = await f.issue(f.issuerA, f.analyst, { caseId: E.caseIdOf(OTHER_CASE) });
      const n = E.randomNonce();
      await expect(
        f.ev.connect(f.analyst).offerTransfer(f.id, f.officer.address, n, E.commitmentOf(FILE, n), otherCase.cred, otherCase.sig),
      ).to.be.revertedWithCustomError(f.ev, "WrongCase");
    });
  });

  describe("역할 강제", function () {
    it("참관인 자격으로는 등록할 수 없고(WrongRole), 조회자 자격으로는 인계도 수신도 할 수 없다", async function () {
      const f = await loadFixture(deployFixture);
      const asWitness = await f.issue(f.issuerA, f.analyst, { role: E.ROLE.WITNESS });
      await expect(f.register(f.analyst, asWitness)).to.be.revertedWithCustomError(f.ev, "WrongRole");

      await f.register();
      const nonce = await f.offer();
      const viewer = await f.issue(f.issuerB, f.officer, { role: E.ROLE.VIEWER });
      await expect(
        f.ev.connect(f.officer).acceptTransfer(f.id, E.possessionProof(FILE, nonce), viewer.cred, viewer.sig),
      ).to.be.revertedWithCustomError(f.ev, "WrongRole");
    });

    it("기관에 허용되지 않은 역할의 자격은 RoleNotPermittedForIssuer, 운영자가 허용하면 통과한다", async function () {
      const f = await loadFixture(deployFixture);
      const viewerByA = await f.issue(f.issuerA, f.outsider, { role: E.ROLE.VIEWER });
      const [status] = await f.ev.checkCredential(viewerByA.cred, viewerByA.sig);
      expect(E.CREDENTIAL_STATUS[Number(status)]).to.equal("RoleNotPermitted");

      const handlerByA = await f.issue(f.issuerA, f.analyst);
      await f.ev.setIssuerRoles(f.issuerA.address, E.roleMask(E.ROLE.WITNESS));
      await expect(f.register(f.analyst, handlerByA)).to.be.revertedWithCustomError(f.ev, "RoleNotPermittedForIssuer");
      await f.ev.setIssuerRoles(f.issuerA.address, E.roleMask(E.ROLE.HANDLER));
      await expect(f.register(f.analyst, handlerByA)).to.emit(f.ev, "EvidenceRegistered");
    });

    it("역할 마스크가 비었거나 없는 역할이면 InvalidRoleMask", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.ev.registerIssuer(f.rogueIssuer.address, "X", 0)).to.be.revertedWithCustomError(f.ev, "InvalidRoleMask");
      await expect(f.ev.registerIssuer(f.rogueIssuer.address, "X", 1)).to.be.revertedWithCustomError(f.ev, "InvalidRoleMask");
      await expect(f.ev.registerIssuer(f.rogueIssuer.address, "X", 1 << 4)).to.be.revertedWithCustomError(f.ev, "InvalidRoleMask");
    });
  });

  describe("9~11, 13. 자격 폐기", function () {
    it("9. 폐기된 자격으로 등록, 인계 요청, 수신 확인이 모두 CredentialRevoked", async function () {
      const f = await loadFixture(deployFixture);
      const spare = await f.issue(f.issuerA, f.analyst);
      await f.ev.connect(f.issuerA).revokeCredential(spare.cred);
      await expect(f.register(f.analyst, spare)).to.be.revertedWithCustomError(f.ev, "CredentialRevoked");

      await f.register();
      await f.ev.connect(f.issuerA).revokeCredential(f.analystCred.cred);
      await expect(f.offer()).to.be.revertedWithCustomError(f.ev, "CredentialRevoked");
    });

    it("9c. 수신 확인 직전에 받는 사람의 자격이 폐기되면 CredentialRevoked", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = await f.offer();
      await f.ev.connect(f.issuerB).revokeCredential(f.officerCred.cred);
      await expect(
        f.ev.connect(f.officer).acceptTransfer(f.id, E.possessionProof(FILE, nonce), f.officerCred.cred, f.officerCred.sig),
      ).to.be.revertedWithCustomError(f.ev, "CredentialRevoked");
    });

    it("10. 발급자 A는 B가 발급한 자격을 폐기할 수 없다 (NotIssuerController)", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.ev.connect(f.issuerA).revokeCredential(f.officerCred.cred)).to.be.revertedWithCustomError(
        f.ev, "NotIssuerController",
      );
    });

    it("11. 본인 폐기가 동작하고, 남은 본인 폐기를 할 수 없다", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.ev.connect(f.outsider).revokeOwnCredential(f.analystCred.cred)).to.be.revertedWithCustomError(
        f.ev, "NotCredentialHolder",
      );
      const digest = E.credentialDigest(f.dom, f.analystCred.cred);
      await expect(f.ev.connect(f.analyst).revokeOwnCredential(f.analystCred.cred))
        .to.emit(f.ev, "CredentialRevoked")
        .withArgs(digest, f.issuerA.address, f.analyst.address, f.analyst.address, (v) => v > 0n);
      await expect(f.ev.connect(f.analyst).revokeOwnCredential(f.analystCred.cred)).to.be.revertedWithCustomError(
        f.ev, "AlreadyRevoked",
      );
      await expect(f.register()).to.be.revertedWithCustomError(f.ev, "CredentialRevoked");
    });

    it("13. 폐기 뒤에도 과거 이력과 폐기 시각이 조회되고, 새 번호로 재발급하면 다시 쓸 수 있다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const tx = await f.ev.connect(f.issuerA).revokeCredential(f.analystCred.cred);
      const block = await ethers.provider.getBlock((await tx.wait()).blockNumber);
      const digest = E.credentialDigest(f.dom, f.analystCred.cred);
      expect(await f.ev.revokedAt(digest)).to.equal(BigInt(block.timestamp));
      const past = await f.ev.queryFilter(f.ev.filters.EvidenceRegistered(f.id));
      expect(past).to.have.length(1);
      expect(past[0].args.credDigest).to.equal(digest);

      const reissued = await f.issue(f.issuerA, f.analyst, { validFrom: f.analystCred.cred.validFrom, validUntil: f.analystCred.cred.validUntil });
      const n = E.randomNonce();
      await expect(
        f.ev.connect(f.analyst).offerTransfer(f.id, f.officer.address, n, E.commitmentOf(FILE, n), reissued.cred, reissued.sig),
      ).to.emit(f.ev, "TransferRequested");
    });
  });

  describe("12. 발급 기관 해제", function () {
    it("해제된 기관의 자격은 NotRegisteredIssuer, 과거 이벤트와 해제 시각은 조회되고, 해제 뒤에도 자기 자격은 폐기할 수 있다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const tx = await f.ev.removeIssuer(f.issuerA.address);
      const block = await ethers.provider.getBlock((await tx.wait()).blockNumber);
      await expect(f.offer()).to.be.revertedWithCustomError(f.ev, "NotRegisteredIssuer");
      const [name, , registeredAt, removedAt] = await f.ev.getIssuer(f.issuerA.address);
      expect(name).to.equal("포렌식 업체 A");
      expect(registeredAt).to.be.greaterThan(0n);
      expect(removedAt).to.equal(BigInt(block.timestamp));
      expect(await f.ev.queryFilter(f.ev.filters.EvidenceRegistered(f.id))).to.have.length(1);
      await expect(f.ev.connect(f.issuerA).revokeCredential(f.analystCred.cred)).to.emit(f.ev, "CredentialRevoked");
      await expect(f.ev.removeIssuer(f.issuerA.address)).to.be.revertedWithCustomError(f.ev, "NotRegisteredIssuer");
    });
  });

  describe("발급 기관 재등록 (개정 F)", function () {
    it("활성 기관은 다시 등록할 수 없고, 해제된 기관은 새 이름·역할로 재등록된다", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.ev.registerIssuer(f.issuerA.address, "포렌식 업체 A", 2)).to.be.revertedWithCustomError(f.ev, "IssuerAlreadyRegistered");
      await f.ev.removeIssuer(f.issuerA.address);
      const tx = await f.ev.registerIssuer(f.issuerA.address, "포렌식 업체 A (재등록)", E.roleMask(E.ROLE.HANDLER));
      const ts = BigInt((await ethers.provider.getBlock((await tx.wait()).blockNumber)).timestamp);
      await expect(tx).to.emit(f.ev, "IssuerRegistered").withArgs(f.issuerA.address, "포렌식 업체 A (재등록)", E.roleMask(E.ROLE.HANDLER), ts);
      const [name, roleMask, registeredAt, removedAt] = await f.ev.getIssuer(f.issuerA.address);
      expect([name, Number(roleMask), registeredAt, removedAt]).to.deep.equal(["포렌식 업체 A (재등록)", E.roleMask(E.ROLE.HANDLER), ts, 0n]);
      expect(await f.ev.isActiveIssuer(f.issuerA.address)).to.equal(true);
      expect(await f.ev.reinstatedAt(f.issuerA.address)).to.equal(ts);
      expect(await f.ev.reinstatedAt(f.issuerB.address)).to.equal(0n);
      await expect(f.ev.registerIssuer(f.issuerA.address, "X", 2)).to.be.revertedWithCustomError(f.ev, "IssuerAlreadyRegistered");
    });

    it("해제 전에 발급한 자격은 재등록 뒤에도 무효(BeforeReinstatement), 재등록 뒤 효력이 시작되는 자격만 쓸 수 있다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register(); // 해제 전 기록
      await f.ev.removeIssuer(f.issuerA.address);
      const tx = await f.ev.registerIssuer(f.issuerA.address, "포렌식 업체 A", E.roleMask(E.ROLE.HANDLER, E.ROLE.WITNESS));
      const ts = BigInt((await ethers.provider.getBlock((await tx.wait()).blockNumber)).timestamp);
      const st = async (p) => E.CREDENTIAL_STATUS[Number((await f.ev.checkCredential(p.cred, p.sig))[0])];
      expect(await st(f.analystCred)).to.equal("BeforeReinstatement");
      await expect(f.offer()).to.be.revertedWithCustomError(f.ev, "CredentialBeforeReinstatement");
      // 효력 시작을 과거로 적어 다시 서명해도 재등록 전이면 무효
      const backdated = await f.issue(f.issuerA, f.analyst, { validFrom: ts - 1n });
      expect(await st(backdated)).to.equal("BeforeReinstatement");
      const fresh = await f.issue(f.issuerA, f.analyst, { validFrom: ts });
      expect(await st(fresh)).to.equal("Valid");
      await f.offer(E.randomNonce(), f.officer, f.analyst, fresh);
      expect((await f.ev.evidences(f.id)).pendingTo).to.equal(f.officer.address);
      expect(await f.ev.queryFilter(f.ev.filters.IssuerRemoved(f.issuerA.address))).to.have.length(1);
    });
  });

  describe("14. 다른 컨트랙트에서의 서명 재사용", function () {
    it("다른 주소에 배포한 Evidentia에서는 같은 서명이 InvalidCredentialSignature", async function () {
      const f = await loadFixture(deployFixture);
      const other = await ethers.deployContract("Evidentia", [await f.registry.getAddress(), f.operator.address]);
      await other.registerIssuer(f.issuerA.address, "포렌식 업체 A", E.roleMask(E.ROLE.HANDLER));
      const args = [f.hash, f.acquiredAt, "t", "s", f.analystCred.cred, f.analystCred.sig, E.EMPTY_WITNESS];
      await expect(other.connect(f.analyst).registerEvidence(...args)).to.be.revertedWithCustomError(other, "InvalidCredentialSignature");
      const otherDom = E.domain(f.chainId, await other.getAddress());
      const fresh = await f.issue(f.issuerA, f.analyst, { dom: otherDom });
      await expect(other.connect(f.analyst).registerEvidence(f.hash, f.acquiredAt, "t", "s", fresh.cred, fresh.sig, E.EMPTY_WITNESS)).to.emit(
        other, "EvidenceRegistered",
      );
    });
  });

  describe("15. 요청 취소", function () {
    it("취소 뒤 다시 요청할 수 있고, 취소된 요청으로는 수신 확인할 수 없으며, 자격이 폐기돼도 취소는 된다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = await f.offer();
      await f.ev.connect(f.issuerA).revokeCredential(f.analystCred.cred);
      await expect(f.ev.connect(f.outsider).cancelTransfer(f.id)).to.be.revertedWithCustomError(f.ev, "NotCustodian");
      await expect(f.ev.connect(f.analyst).cancelTransfer(f.id))
        .to.emit(f.ev, "TransferCancelled")
        .withArgs(f.id, f.analyst.address, f.officer.address, f.analyst.address, 0);
      await expect(f.ev.connect(f.analyst).cancelTransfer(f.id)).to.be.revertedWithCustomError(f.ev, "NoPendingTransfer");
      await expect(
        f.ev.connect(f.officer).acceptTransfer(f.id, E.possessionProof(FILE, nonce), f.officerCred.cred, f.officerCred.sig),
      ).to.be.revertedWithCustomError(f.ev, "NotRecipient");

      const reissued = await f.issue(f.issuerA, f.analyst);
      const n2 = await f.offer(E.randomNonce(), f.officer, f.analyst, reissued);
      await expect(
        f.ev.connect(f.officer).acceptTransfer(f.id, E.possessionProof(FILE, n2), f.officerCred.cred, f.officerCred.sig),
      ).to.emit(f.ev, "TransferCompleted");
    });
  });

  describe("16. 참관 서명", function () {
    it("정상: 참관인 신원, 참관 자격 다이제스트, 참관 자격의 발급 기관이 이벤트에 남는다", async function () {
      const f = await loadFixture(deployFixture);
      const w = await f.witnessArg(f.witness);
      const tx = await f.register(f.analyst, f.analystCred, w);
      const [ev] = await f.ev.queryFilter(f.ev.filters.EvidenceRegistered(f.id), (await tx.wait()).blockNumber);
      expect(ev.args.witness).to.equal(f.witness.address);
      expect(ev.args.witnessCredDigest).to.equal(E.credentialDigest(f.dom, w.cred));
      expect(ev.args.witnessIssuer).to.equal(f.issuerB.address);
    });

    it("참관인이 등록자 본인이거나, 등록자의 키로 서명한 다른 신원이면 WitnessIsCollector", async function () {
      const f = await loadFixture(deployFixture);
      const self = await f.witnessArg(f.analyst);
      await expect(f.register(f.analyst, f.analystCred, self)).to.be.revertedWithCustomError(f.ev, "WitnessIsCollector");

      // 참관인 신원의 키를 등록자 키로 바꿔 놓고 서명하는 경우
      await f.registry.connect(f.witness).changeOwner(f.witness.address, f.analyst.address);
      const proxy = await f.witnessArg(f.analyst, { identity: f.witness.address });
      await expect(f.register(f.analyst, f.analystCred, proxy)).to.be.revertedWithCustomError(f.ev, "WitnessIsCollector");
    });

    it("참관인의 자격이 무효이면 거부된다 (폐기, 남의 자격, 미등록 발급자, 취급자 역할)", async function () {
      const f = await loadFixture(deployFixture);
      const revokedPair = await f.issue(f.issuerB, f.witness, { role: E.ROLE.WITNESS });
      await f.ev.connect(f.issuerB).revokeCredential(revokedPair.cred);
      await expect(f.register(f.analyst, f.analystCred, await f.witnessArg(f.witness, { credPair: revokedPair }))).to.be.revertedWithCustomError(
        f.ev, "CredentialRevoked",
      );
      const othersPair = await f.issue(f.issuerB, f.outsider, { role: E.ROLE.WITNESS });
      await expect(f.register(f.analyst, f.analystCred, await f.witnessArg(f.witness, { credPair: othersPair }))).to.be.revertedWithCustomError(
        f.ev, "NotCredentialHolder",
      );
      const roguePair = await f.issue(f.rogueIssuer, f.witness, { role: E.ROLE.WITNESS });
      await expect(f.register(f.analyst, f.analystCred, await f.witnessArg(f.witness, { credPair: roguePair }))).to.be.revertedWithCustomError(
        f.ev, "NotRegisteredIssuer",
      );
      const handlerPair = await f.issue(f.issuerB, f.witness);
      await expect(f.register(f.analyst, f.analystCred, await f.witnessArg(f.witness, { credPair: handlerPair }))).to.be.revertedWithCustomError(
        f.ev, "WrongRole",
      );
    });

    it("참관 서명이 다른 해시에 대한 것이면 InvalidWitnessSignature", async function () {
      const f = await loadFixture(deployFixture);
      const w = await f.witnessArg(f.witness, { fileHash: E.fileHash(TAMPERED) });
      await expect(f.register(f.analyst, f.analystCred, w)).to.be.revertedWithCustomError(f.ev, "InvalidWitnessSignature");
    });

    it("비워서 등록할 수 있다", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.register(f.analyst, f.analystCred, E.EMPTY_WITNESS)).to.emit(f.ev, "EvidenceRegistered");
    });
  });

  describe("17. 보고서 연결", function () {
    it("현재 보관자만, 빈 해시가 아닌 보고서만 연결할 수 있다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const report = ethers.sha256(ethers.toUtf8Bytes("분석 보고서"));
      await expect(
        f.ev.connect(f.officer).attachReport(f.id, report, f.officerCred.cred, f.officerCred.sig),
      ).to.be.revertedWithCustomError(f.ev, "NotCustodian");
      await expect(
        f.ev.connect(f.analyst).attachReport(f.id, ethers.ZeroHash, f.analystCred.cred, f.analystCred.sig),
      ).to.be.revertedWithCustomError(f.ev, "InvalidReportHash");
      await expect(f.ev.connect(f.analyst).attachReport(f.id, report, f.analystCred.cred, f.analystCred.sig))
        .to.emit(f.ev, "ReportAttached")
        .withArgs(f.id, report, f.analyst.address, f.analyst.address, E.credentialDigest(f.dom, f.analystCred.cred), f.issuerA.address);
    });
  });

  describe("DID: 키와 신원의 분리 (ERC-1056)", function () {
    it("취급자가 키를 바꾸면 옛 키는 거부되고, 새 키로 같은 자격을 그대로 쓴다. 보관자는 신원으로 남는다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      await f.registry.connect(f.analyst).changeOwner(f.analyst.address, f.newKey.address);

      await expect(f.offer()).to.be.revertedWithCustomError(f.ev, "NotCustodian");
      const nonce = E.randomNonce();
      await expect(
        f.ev.connect(f.newKey).offerTransfer(f.id, f.officer.address, nonce, E.commitmentOf(FILE, nonce), f.analystCred.cred, f.analystCred.sig),
      )
        .to.emit(f.ev, "TransferRequested")
        .withArgs(f.id, f.analyst.address, f.officer.address, f.newKey.address, nonce, E.commitmentOf(FILE, nonce), 0, (v) => true, f.issuerA.address);
      expect((await f.ev.evidences(f.id)).custodian).to.equal(f.analyst.address);
    });

    it("받는 사람이 요청 뒤에 키를 바꿔도 새 키로 수신 확인할 수 있고, 옛 키로는 NotRecipient", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = await f.offer();
      await f.registry.connect(f.officer).changeOwner(f.officer.address, f.newKey.address);
      const proof = E.possessionProof(FILE, nonce);
      await expect(
        f.ev.connect(f.officer).acceptTransfer(f.id, proof, f.officerCred.cred, f.officerCred.sig),
      ).to.be.revertedWithCustomError(f.ev, "NotRecipient");
      await expect(f.ev.connect(f.newKey).acceptTransfer(f.id, proof, f.officerCred.cred, f.officerCred.sig)).to.emit(f.ev, "TransferCompleted");
      expect((await f.ev.evidences(f.id)).custodian).to.equal(f.officer.address);
    });

    it("sigAuth 위임 키는 기간 안에서만 신원 대신 기록할 수 있고, veriKey 위임으로는 트랜잭션을 보낼 수 없다", async function () {
      const f = await loadFixture(deployFixture);
      await f.registry.connect(f.analyst).addDelegate(f.analyst.address, E.DELEGATE.VERI_KEY, f.delegateKey.address, 3600);
      await expect(f.register(f.delegateKey)).to.be.revertedWithCustomError(f.ev, "NotCredentialHolder");

      await f.registry.connect(f.analyst).addDelegate(f.analyst.address, E.DELEGATE.SIG_AUTH, f.delegateKey.address, 3600);
      await expect(f.register(f.delegateKey)).to.emit(f.ev, "EvidenceRegistered");

      await time.increase(3601);
      const r = ethers.sha256(ethers.toUtf8Bytes("r"));
      await expect(
        f.ev.connect(f.delegateKey).attachReport(f.id, r, f.analystCred.cred, f.analystCred.sig),
      ).to.be.revertedWithCustomError(f.ev, "NotCustodian");
    });

    it("발급 기관은 veriKey 위임 키로 자격에 서명할 수 있다", async function () {
      const f = await loadFixture(deployFixture);
      await f.registry.connect(f.issuerA).addDelegate(f.issuerA.address, E.DELEGATE.VERI_KEY, f.delegateKey.address, 30 * 24 * 3600);
      const byDelegate = await f.issue(f.delegateKey, f.analyst, { issuer: f.issuerA.address });
      await expect(f.register(f.analyst, byDelegate)).to.emit(f.ev, "EvidenceRegistered");
    });

    it("발급 기관이 키를 바꾸면 옛 키로 서명한 자격은 무효가 되고, 옛 키를 veriKey로 위임하면 유지된다", async function () {
      const f = await loadFixture(deployFixture);
      await f.registry.connect(f.issuerA).changeOwner(f.issuerA.address, f.newKey.address);
      const [status] = await f.ev.checkCredential(f.analystCred.cred, f.analystCred.sig);
      expect(E.CREDENTIAL_STATUS[Number(status)]).to.equal("BadSignature");
      await expect(f.register()).to.be.revertedWithCustomError(f.ev, "InvalidCredentialSignature");

      await f.registry.connect(f.newKey).addDelegate(f.issuerA.address, E.DELEGATE.VERI_KEY, f.issuerA.address, 30 * 24 * 3600);
      await expect(f.register()).to.emit(f.ev, "EvidenceRegistered");
      // 폐기는 바뀐 키로 한다
      await expect(f.ev.connect(f.issuerA).revokeCredential(f.analystCred.cred)).to.be.revertedWithCustomError(f.ev, "NotIssuerController");
      await expect(f.ev.connect(f.newKey).revokeCredential(f.analystCred.cred)).to.emit(f.ev, "CredentialRevoked");
    });

    it("운영자도 신원이다: 다른 키는 NotOperator, 운영자 키를 바꾸면 새 키로, setOperator로 넘길 수 있다", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.ev.connect(f.outsider).registerIssuer(f.rogueIssuer.address, "X", 2)).to.be.revertedWithCustomError(f.ev, "NotOperator");
      await f.registry.connect(f.operator).changeOwner(f.operator.address, f.newKey.address);
      await expect(f.ev.connect(f.operator).removeIssuer(f.issuerA.address)).to.be.revertedWithCustomError(f.ev, "NotOperator");
      await expect(f.ev.connect(f.newKey).setOperator(f.outsider.address))
        .to.emit(f.ev, "OperatorChanged")
        .withArgs(f.operator.address, f.outsider.address, f.newKey.address);
      await expect(f.ev.connect(f.outsider).removeIssuer(f.issuerA.address)).to.emit(f.ev, "IssuerRemoved");
    });

    it("checkCredential은 상태를 돌려준다 (정상, 미등록 기관, 만료, 폐기)", async function () {
      const f = await loadFixture(deployFixture);
      const st = async (p) => E.CREDENTIAL_STATUS[Number((await f.ev.checkCredential(p.cred, p.sig))[0])];
      expect(await st(f.analystCred)).to.equal("Valid");
      expect(await st(await f.issue(f.rogueIssuer, f.analyst))).to.equal("IssuerNotActive");
      expect(await st(await f.issue(f.issuerA, f.analyst, { validUntil: f.now - 1n }))).to.equal("Expired");
      await f.ev.connect(f.issuerA).revokeCredential(f.analystCred.cred);
      expect(await st(f.analystCred)).to.equal("Revoked");
    });

    it("did:ethr 식별자를 만들고 해석한다", async function () {
      const addr = "0x1a1d000000000000000000000000000000078fe0";
      const did = E.didOf(20261, addr);
      expect(did).to.equal(`did:ethr:0x4f25:${ethers.getAddress(addr)}`);
      const p = E.parseDid(did);
      expect(p.chainId).to.equal(20261n);
      expect(p.address).to.equal(ethers.getAddress(addr));
      expect(() => E.parseDid("did:web:example.com")).to.throw();
    });
  });
});
