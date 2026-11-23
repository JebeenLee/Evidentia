const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const C = require("../scripts/lib/custody");

const CASE = "사건-2026-001";
const OTHER_CASE = "사건-2026-999";
const FILE = ethers.toUtf8Bytes("가상 디스크 이미지 내용");
const TAMPERED = (() => {
  const b = new Uint8Array(FILE);
  b[0] ^= 0x01;
  return b;
})();

async function deployFixture() {
  const [operator, issuerA, issuerB, analyst, officer, witness, outsider, rogueIssuer] = await ethers.getSigners();
  const custody = await ethers.deployContract("Custody", operator);
  await custody.waitForDeployment();
  const { chainId } = await ethers.provider.getNetwork();
  const dom = C.domain(chainId, await custody.getAddress());

  await custody.registerIssuer(issuerA.address, "포렌식 업체 A");
  await custody.registerIssuer(issuerB.address, "수사기관 B");

  const caseId = C.caseIdOf(CASE);
  const validUntil = BigInt(await time.latest()) + 30n * 24n * 3600n;

  async function issue(issuer, holder, opts = {}) {
    const cred = {
      holder: holder.address,
      caseId: opts.caseId ?? caseId,
      role: opts.role ?? C.ROLE.HANDLER,
      validUntil: opts.validUntil ?? validUntil,
    };
    const sig = await C.signCredential(issuer, opts.dom ?? dom, cred);
    return { cred, sig };
  }

  const analystCred = await issue(issuerA, analyst);
  const officerCred = await issue(issuerB, officer);

  const hash = C.fileHash(FILE);
  const id = await custody.evidenceId(hash, caseId);
  const acquiredAt = BigInt(await time.latest()) - 3600n;

  async function register(by = analyst, credPair = analystCred, witnessArg = C.EMPTY_WITNESS, fh = hash) {
    return custody
      .connect(by)
      .registerEvidence(fh, acquiredAt, "FTK Imager 4.7", "web-server-01 /dev/sda", credPair.cred, credPair.sig, witnessArg);
  }

  async function offer(nonce = C.randomNonce(), to = officer, from = analyst, credPair = analystCred) {
    await custody.connect(from).offerTransfer(id, to.address, nonce, C.commitmentOf(FILE, nonce), credPair.cred, credPair.sig);
    return nonce;
  }

  return {
    custody, dom, caseId, validUntil, hash, id, acquiredAt,
    operator, issuerA, issuerB, analyst, officer, witness, outsider, rogueIssuer,
    issue, analystCred, officerCred, register, offer,
  };
}

describe("Custody", function () {
  describe("1. EIP-712 자격 서명 검증", function () {
    it("프런트와 같은 signTypedData로 만든 서명이 통과하고, 다이제스트가 이벤트에 남는다", async function () {
      const f = await loadFixture(deployFixture);
      expect(await f.custody.credentialDigest(f.analystCred.cred)).to.equal(C.credentialDigest(f.dom, f.analystCred.cred));
      await expect(f.register())
        .to.emit(f.custody, "EvidenceRegistered")
        .withArgs(
          f.id, f.caseId, f.analyst.address, f.hash, f.acquiredAt, "FTK Imager 4.7", "web-server-01 /dev/sda",
          C.credentialDigest(f.dom, f.analystCred.cred), f.issuerA.address,
          ethers.ZeroAddress, ethers.ZeroHash, ethers.ZeroAddress,
        );
      const e = await f.custody.evidences(f.id);
      expect(e.custodian).to.equal(f.analyst.address);
      expect(e.fileHash).to.equal(f.hash);
    });

    it("같은 증거를 두 번 등록하면 AlreadyRegistered", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      await expect(f.register()).to.be.revertedWithCustomError(f.custody, "AlreadyRegistered");
    });
  });

  describe("2~3. 인계 흐름", function () {
    it("2. 수신 확인 전까지 보관자는 보낸 사람이다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = C.randomNonce();
      await expect(
        f.custody.connect(f.analyst).offerTransfer(f.id, f.officer.address, nonce, C.commitmentOf(FILE, nonce), f.analystCred.cred, f.analystCred.sig),
      ).to.emit(f.custody, "TransferRequested");
      const e = await f.custody.evidences(f.id);
      expect(e.custodian).to.equal(f.analyst.address);
      expect(e.pendingTo).to.equal(f.officer.address);
      expect(e.nonce).to.equal(nonce);
      expect(e.requestedAt).to.be.greaterThan(0n);
      expect(e.seq).to.equal(0n);
    });

    it("진행 중인 요청이 있으면 TransferPending, 보관자가 아니면 NotCustodian", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      await f.offer();
      await expect(f.offer()).to.be.revertedWithCustomError(f.custody, "TransferPending");
      await expect(f.offer(C.randomNonce(), f.analyst, f.officer, f.officerCred)).to.be.revertedWithCustomError(f.custody, "NotCustodian");
    });

    it("3. 정상 인계 후 보관자가 바뀌고 seq가 오른다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = await f.offer();
      const proof = C.possessionProof(FILE, nonce);
      await expect(f.custody.connect(f.officer).acceptTransfer(f.id, proof, f.officerCred.cred, f.officerCred.sig))
        .to.emit(f.custody, "TransferCompleted")
        .withArgs(f.id, f.analyst.address, f.officer.address, 1n, C.credentialDigest(f.dom, f.officerCred.cred), f.issuerB.address);
      const e = await f.custody.evidences(f.id);
      expect(e.custodian).to.equal(f.officer.address);
      expect(e.pendingTo).to.equal(ethers.ZeroAddress);
      expect(e.nonce).to.equal(ethers.ZeroHash);
      expect(e.commitment).to.equal(ethers.ZeroHash);
      expect(e.requestedAt).to.equal(0n);
      expect(e.seq).to.equal(1n);
      // 이전 보관자는 더 이상 인계를 요청할 수 없다
      await expect(f.offer()).to.be.revertedWithCustomError(f.custody, "NotCustodian");
    });
  });

  describe("4~6. 보유 증명", function () {
    it("4. 다른 파일로 계산한 값으로는 PossessionProofMismatch", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = await f.offer();
      const proof = C.possessionProof(TAMPERED, nonce);
      await expect(
        f.custody.connect(f.officer).acceptTransfer(f.id, proof, f.officerCred.cred, f.officerCred.sig),
      ).to.be.revertedWithCustomError(f.custody, "PossessionProofMismatch");
      expect((await f.custody.evidences(f.id)).custodian).to.equal(f.analyst.address);
    });

    it("5. 공개된 fileHash를 그대로 내면 PossessionProofMismatch", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      await f.offer();
      await expect(
        f.custody.connect(f.officer).acceptTransfer(f.id, f.hash, f.officerCred.cred, f.officerCred.sig),
      ).to.be.revertedWithCustomError(f.custody, "PossessionProofMismatch");
    });

    it("6. 지정되지 않은 제3자의 수신 확인은 NotRecipient", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = await f.offer();
      const outsiderCred = await f.issue(f.issuerB, f.outsider);
      await expect(
        f.custody.connect(f.outsider).acceptTransfer(f.id, C.possessionProof(FILE, nonce), outsiderCred.cred, outsiderCred.sig),
      ).to.be.revertedWithCustomError(f.custody, "NotRecipient");
    });
  });

  describe("7~8. 자격 거부", function () {
    it("7. 등록되지 않은 발급자가 서명한 자격은 NotRegisteredIssuer", async function () {
      const f = await loadFixture(deployFixture);
      const fake = await f.issue(f.rogueIssuer, f.analyst);
      await expect(f.register(f.analyst, fake)).to.be.revertedWithCustomError(f.custody, "NotRegisteredIssuer");
    });

    it("8a. 남의 자격은 NotCredentialHolder", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.register(f.outsider, f.analystCred)).to.be.revertedWithCustomError(f.custody, "NotCredentialHolder");
    });

    it("8b. 만료된 자격은 CredentialExpired", async function () {
      const f = await loadFixture(deployFixture);
      const shortLived = await f.issue(f.issuerA, f.analyst, { validUntil: BigInt(await time.latest()) + 60n });
      await time.increase(120);
      await expect(f.register(f.analyst, shortLived)).to.be.revertedWithCustomError(f.custody, "CredentialExpired");
    });

    it("8c. 다른 사건의 자격은 WrongCase", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      await f.offer();
      const otherCase = await f.issue(f.issuerB, f.officer, { caseId: C.caseIdOf(OTHER_CASE) });
      const e = await f.custody.evidences(f.id);
      await expect(
        f.custody.connect(f.officer).acceptTransfer(f.id, C.possessionProof(FILE, e.nonce), otherCase.cred, otherCase.sig),
      ).to.be.revertedWithCustomError(f.custody, "WrongCase");
    });
  });

  describe("9~11, 13. 자격 폐기", function () {
    it("9a. 폐기된 자격으로 등록하면 CredentialRevoked", async function () {
      const f = await loadFixture(deployFixture);
      await f.custody.connect(f.issuerA).revokeCredential(f.analystCred.cred);
      await expect(f.register()).to.be.revertedWithCustomError(f.custody, "CredentialRevoked");
    });

    it("9b. 폐기된 자격으로 인계 요청하면 CredentialRevoked", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      await f.custody.connect(f.issuerA).revokeCredential(f.analystCred.cred);
      await expect(f.offer()).to.be.revertedWithCustomError(f.custody, "CredentialRevoked");
    });

    it("9c. 폐기된 자격으로 수신 확인하면 CredentialRevoked", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const nonce = await f.offer();
      await f.custody.connect(f.issuerB).revokeCredential(f.officerCred.cred);
      await expect(
        f.custody.connect(f.officer).acceptTransfer(f.id, C.possessionProof(FILE, nonce), f.officerCred.cred, f.officerCred.sig),
      ).to.be.revertedWithCustomError(f.custody, "CredentialRevoked");
    });

    it("10. 발급자 A가 발급자 B의 자격을 폐기해도 B의 자격은 그대로 유효하다", async function () {
      const f = await loadFixture(deployFixture);
      const digest = C.credentialDigest(f.dom, f.officerCred.cred);
      // A의 호출은 (A, 다이제스트) 칸에만 기록된다
      await f.custody.connect(f.issuerA).revokeCredential(f.officerCred.cred);
      expect(await f.custody.revokedAt(f.issuerB.address, digest)).to.equal(0n);
      await f.register();
      const nonce = await f.offer();
      await expect(
        f.custody.connect(f.officer).acceptTransfer(f.id, C.possessionProof(FILE, nonce), f.officerCred.cred, f.officerCred.sig),
      ).to.emit(f.custody, "TransferCompleted");
      // 발급자가 아닌 주소는 폐기 함수를 호출할 수 없다
      await expect(f.custody.connect(f.outsider).revokeCredential(f.officerCred.cred)).to.be.revertedWithCustomError(
        f.custody,
        "NotRegisteredIssuer",
      );
    });

    it("11. 본인 폐기가 동작하고, 남이 본인 폐기를 할 수 없다", async function () {
      const f = await loadFixture(deployFixture);
      const digest = C.credentialDigest(f.dom, f.analystCred.cred);
      await expect(f.custody.connect(f.outsider).revokeOwnCredential(f.analystCred.cred)).to.be.revertedWithCustomError(
        f.custody,
        "NotCredentialHolder",
      );
      await expect(f.custody.connect(f.analyst).revokeOwnCredential(f.analystCred.cred))
        .to.emit(f.custody, "CredentialRevoked")
        .withArgs(digest, ethers.ZeroAddress, f.analyst.address, (v) => v > 0n);
      expect(await f.custody.revokedAt(f.issuerA.address, digest)).to.be.greaterThan(0n);
      await expect(f.register()).to.be.revertedWithCustomError(f.custody, "CredentialRevoked");
    });

    it("13. 폐기 뒤에도 과거 이력과 폐기 시각이 조회된다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const digest = C.credentialDigest(f.dom, f.analystCred.cred);
      const tx = await f.custody.connect(f.issuerA).revokeCredential(f.analystCred.cred);
      const block = await ethers.provider.getBlock((await tx.wait()).blockNumber);

      const past = await f.custody.queryFilter(f.custody.filters.EvidenceRegistered(f.id));
      expect(past).to.have.length(1);
      expect(past[0].args.credDigest).to.equal(digest);
      expect(past[0].args.issuer).to.equal(f.issuerA.address);
      expect(await f.custody.revokedAt(past[0].args.issuer, past[0].args.credDigest)).to.equal(BigInt(block.timestamp));
      // 기록 당시에는 유효했다: 기록 블록 시각 < 폐기 시각
      const regBlock = await ethers.provider.getBlock(past[0].blockNumber);
      expect(BigInt(regBlock.timestamp)).to.be.lessThan(BigInt(block.timestamp));
      await expect(f.custody.connect(f.issuerA).revokeCredential(f.analystCred.cred)).to.be.revertedWithCustomError(
        f.custody,
        "AlreadyRevoked",
      );
    });
  });

  describe("12. 발급자 해제", function () {
    it("해제된 발급자의 자격은 NotRegisteredIssuer, 과거 이벤트와 해제 시각은 조회된다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      await expect(f.custody.connect(f.outsider).removeIssuer(f.issuerA.address)).to.be.revertedWithCustomError(
        f.custody,
        "OwnableUnauthorizedAccount",
      );
      const tx = await f.custody.removeIssuer(f.issuerA.address);
      const block = await ethers.provider.getBlock((await tx.wait()).blockNumber);

      const [name, registeredAt, removedAt] = await f.custody.getIssuer(f.issuerA.address);
      expect(name).to.equal("포렌식 업체 A");
      expect(registeredAt).to.be.greaterThan(0n);
      expect(removedAt).to.equal(BigInt(block.timestamp));

      await expect(f.offer()).to.be.revertedWithCustomError(f.custody, "NotRegisteredIssuer");

      const past = await f.custody.queryFilter(f.custody.filters.EvidenceRegistered(f.id));
      expect(past).to.have.length(1);
      expect(past[0].args.issuer).to.equal(f.issuerA.address);
      expect(await f.custody.queryFilter(f.custody.filters.IssuerRemoved(f.issuerA.address))).to.have.length(1);
      // 해제된 발급자는 다시 등록할 수 없다(기록 보존)
      await expect(f.custody.registerIssuer(f.issuerA.address, "다시")).to.be.revertedWithCustomError(
        f.custody,
        "IssuerAlreadyRegistered",
      );
    });
  });

  describe("14. 다른 컨트랙트에서의 서명 재사용", function () {
    it("다른 주소에 배포한 컨트랙트에서는 같은 서명이 NotRegisteredIssuer", async function () {
      const f = await loadFixture(deployFixture);
      const other = await ethers.deployContract("Custody", f.operator);
      await other.registerIssuer(f.issuerA.address, "포렌식 업체 A");
      await expect(
        other
          .connect(f.analyst)
          .registerEvidence(f.hash, f.acquiredAt, "t", "s", f.analystCred.cred, f.analystCred.sig, C.EMPTY_WITNESS),
      ).to.be.revertedWithCustomError(other, "NotRegisteredIssuer");
      // 그 컨트랙트의 도메인으로 서명하면 통과한다
      const otherDom = C.domain(f.dom.chainId, await other.getAddress());
      const ok = await f.issue(f.issuerA, f.analyst, { dom: otherDom });
      await expect(
        other.connect(f.analyst).registerEvidence(f.hash, f.acquiredAt, "t", "s", ok.cred, ok.sig, C.EMPTY_WITNESS),
      ).to.emit(other, "EvidenceRegistered");
    });
  });

  describe("15. 요청 취소", function () {
    it("취소 뒤 다시 요청할 수 있고, 취소된 요청으로는 수신 확인할 수 없다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const oldNonce = await f.offer();
      await expect(f.custody.connect(f.officer).cancelTransfer(f.id)).to.be.revertedWithCustomError(f.custody, "NotCustodian");
      await expect(f.custody.connect(f.analyst).cancelTransfer(f.id))
        .to.emit(f.custody, "TransferCancelled")
        .withArgs(f.id, f.analyst.address, f.officer.address, 0n);
      let e = await f.custody.evidences(f.id);
      expect(e.custodian).to.equal(f.analyst.address);
      expect(e.pendingTo).to.equal(ethers.ZeroAddress);
      await expect(f.custody.connect(f.analyst).cancelTransfer(f.id)).to.be.revertedWithCustomError(f.custody, "NoPendingTransfer");
      await expect(
        f.custody.connect(f.officer).acceptTransfer(f.id, C.possessionProof(FILE, oldNonce), f.officerCred.cred, f.officerCred.sig),
      ).to.be.revertedWithCustomError(f.custody, "NotRecipient");

      const nonce = await f.offer();
      e = await f.custody.evidences(f.id);
      expect(e.pendingTo).to.equal(f.officer.address);
      await expect(
        f.custody.connect(f.officer).acceptTransfer(f.id, C.possessionProof(FILE, nonce), f.officerCred.cred, f.officerCred.sig),
      ).to.emit(f.custody, "TransferCompleted");
    });
  });

  describe("16. 참관 서명", function () {
    async function witnessFor(f, signer, credPair) {
      const acq = { fileHash: f.hash, caseId: f.caseId, collector: f.analyst.address, acquiredAt: f.acquiredAt };
      const signature = await C.signAcquisition(signer, f.dom, acq);
      return { signature, cred: credPair.cred, credSignature: credPair.sig };
    }

    it("정상: 참관인 주소, 참관 자격 다이제스트, 참관인의 발급자가 이벤트에 남는다", async function () {
      const f = await loadFixture(deployFixture);
      const wCred = await f.issue(f.issuerB, f.witness, { role: C.ROLE.WITNESS });
      const w = await witnessFor(f, f.witness, wCred);
      const tx = await f.register(f.analyst, f.analystCred, w);
      const [ev] = await f.custody.queryFilter(f.custody.filters.EvidenceRegistered(f.id), (await tx.wait()).blockNumber);
      expect(ev.args.witness).to.equal(f.witness.address);
      expect(ev.args.witnessCredDigest).to.equal(C.credentialDigest(f.dom, wCred.cred));
      expect(ev.args.witnessIssuer).to.equal(f.issuerB.address);
    });

    it("참관인이 등록자 본인이면 WitnessIsCollector", async function () {
      const f = await loadFixture(deployFixture);
      const w = await witnessFor(f, f.analyst, f.analystCred);
      await expect(f.register(f.analyst, f.analystCred, w)).to.be.revertedWithCustomError(f.custody, "WitnessIsCollector");
    });

    it("참관인의 자격이 무효이면 거부된다 (폐기 → CredentialRevoked, 남의 자격 → NotCredentialHolder, 미등록 발급자 → NotRegisteredIssuer)", async function () {
      const f = await loadFixture(deployFixture);
      const wCred = await f.issue(f.issuerB, f.witness, { role: C.ROLE.WITNESS });
      await f.custody.connect(f.issuerB).revokeCredential(wCred.cred);
      await expect(f.register(f.analyst, f.analystCred, await witnessFor(f, f.witness, wCred))).to.be.revertedWithCustomError(
        f.custody,
        "CredentialRevoked",
      );

      const outsiderCred = await f.issue(f.issuerB, f.outsider, { role: C.ROLE.WITNESS });
      await expect(
        f.register(f.analyst, f.analystCred, await witnessFor(f, f.witness, outsiderCred)),
      ).to.be.revertedWithCustomError(f.custody, "NotCredentialHolder");

      const rogue = await f.issue(f.rogueIssuer, f.witness, { role: C.ROLE.WITNESS });
      await expect(f.register(f.analyst, f.analystCred, await witnessFor(f, f.witness, rogue))).to.be.revertedWithCustomError(
        f.custody,
        "NotRegisteredIssuer",
      );
    });

    it("참관 서명이 다른 해시에 대한 것이면 복원 주소가 달라져 거부된다", async function () {
      const f = await loadFixture(deployFixture);
      const wCred = await f.issue(f.issuerB, f.witness, { role: C.ROLE.WITNESS });
      const w = await witnessFor(f, f.witness, wCred);
      await expect(f.register(f.analyst, f.analystCred, w, C.fileHash(TAMPERED))).to.be.revertedWithCustomError(
        f.custody,
        "NotCredentialHolder",
      );
    });

    it("비워서 등록할 수 있다", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.register(f.analyst, f.analystCred, C.EMPTY_WITNESS))
        .to.emit(f.custody, "EvidenceRegistered")
        .withArgs(f.id, f.caseId, f.analyst.address, f.hash, f.acquiredAt, (v) => true, (v) => true, (v) => true, (v) => true,
          ethers.ZeroAddress, ethers.ZeroHash, ethers.ZeroAddress);
    });
  });

  describe("17. 보고서 연결", function () {
    it("현재 보관자만 보고서를 연결할 수 있다", async function () {
      const f = await loadFixture(deployFixture);
      await f.register();
      const reportHash = C.fileHash(ethers.toUtf8Bytes("분석 보고서"));
      await expect(
        f.custody.connect(f.officer).attachReport(f.id, reportHash, f.officerCred.cred, f.officerCred.sig),
      ).to.be.revertedWithCustomError(f.custody, "NotCustodian");
      await expect(f.custody.connect(f.analyst).attachReport(f.id, reportHash, f.analystCred.cred, f.analystCred.sig))
        .to.emit(f.custody, "ReportAttached")
        .withArgs(f.id, reportHash, f.analyst.address, C.credentialDigest(f.dom, f.analystCred.cred), f.issuerA.address);

      const nonce = await f.offer();
      await f.custody.connect(f.officer).acceptTransfer(f.id, C.possessionProof(FILE, nonce), f.officerCred.cred, f.officerCred.sig);
      await expect(
        f.custody.connect(f.analyst).attachReport(f.id, reportHash, f.analystCred.cred, f.analystCred.sig),
      ).to.be.revertedWithCustomError(f.custody, "NotCustodian");
      await expect(
        f.custody.connect(f.officer).attachReport(f.id, reportHash, f.officerCred.cred, f.officerCred.sig),
      ).to.emit(f.custody, "ReportAttached");
    });
  });
});
