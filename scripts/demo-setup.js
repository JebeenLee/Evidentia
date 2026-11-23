// 시연 준비: 발급자 등록, 시연용 자격 JSON과 가상 증거 파일 생성. 여러 번 실행해도 된다.
// 사용: npx hardhat run scripts/demo-setup.js --network besu   (사건 이름은 DEMO_CASE로 바꿀 수 있다)
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const C = require("./lib/custody");
const { ROOT, custodyAddress } = require("./lib/deployment");

const CASE_NAME = process.env.DEMO_CASE || "사건-2026-001";
const VALID_DAYS = 30;
const OUT = path.join(ROOT, "demo");

async function main() {
  const [operator, issuerA, issuerB, handlerA, handlerB, witness] = await ethers.getSigners();
  if (!witness) throw new Error("시연용 계정 6개가 필요하다 (.env의 DEMO_*_KEY)");
  const { chainId } = await ethers.provider.getNetwork();
  const address = custodyAddress(chainId);
  const custody = await ethers.getContractAt("Custody", address, operator);
  console.log(`[${network.name}] chainId ${chainId}, Custody ${address}`);

  const issuers = [
    [issuerA, "포렌식 업체 A"],
    [issuerB, "수사기관 B"],
  ];
  for (const [signer, name] of issuers) {
    const [, registeredAt, removedAt] = await custody.getIssuer(signer.address);
    if (registeredAt === 0n) {
      await (await custody.registerIssuer(signer.address, name)).wait();
      console.log(`발급자 등록: ${name} ${signer.address}`);
    } else {
      console.log(`발급자 이미 등록됨: ${name} ${signer.address}${removedAt ? " (해제됨)" : ""}`);
    }
  }

  const dom = C.domain(chainId, address);
  const caseId = C.caseIdOf(CASE_NAME);
  const latest = await ethers.provider.getBlock("latest");
  const validUntil = BigInt(latest.timestamp) + BigInt(VALID_DAYS * 24 * 3600);
  const plan = [
    ["handler-a", handlerA, issuerA, "포렌식 업체 A", C.ROLE.HANDLER, "업체 A의 분석가"],
    // 시나리오 3에서 폐기한 뒤 이어서 시연할 수 있도록 재발급 자격 (유효기간이 1초 달라 다이제스트가 다르다)
    ["handler-a-reissued", handlerA, issuerA, "포렌식 업체 A", C.ROLE.HANDLER, "업체 A의 분석가 (재발급)", 1n],
    ["handler-b", handlerB, issuerB, "수사기관 B", C.ROLE.HANDLER, "수사기관 B의 담당자"],
    ["witness", witness, issuerB, "수사기관 B", C.ROLE.WITNESS, "피해 기업 담당자 (참관인)"],
  ];

  const credDir = path.join(OUT, "credentials");
  fs.mkdirSync(credDir, { recursive: true });
  for (const [file, holder, issuer, issuerName, role, label, extra = 0n] of plan) {
    const cred = { holder: holder.address, caseId, role, validUntil: validUntil + extra };
    const signature = await C.signCredential(issuer, dom, cred);
    const json = {
      type: "CustodyCredential",
      label,
      caseName: CASE_NAME,
      issuer: issuer.address,
      issuerName,
      credential: { ...cred, validUntil: cred.validUntil.toString() },
      signature,
      digest: C.credentialDigest(dom, cred),
      domain: { ...dom, chainId: chainId.toString() },
    };
    fs.writeFileSync(path.join(credDir, `${file}.json`), JSON.stringify(json, null, 2) + "\n");
    console.log(`자격 JSON: demo/credentials/${file}.json (${label}, 발급: ${issuerName})`);
  }

  // 가상 디스크 이미지(64 KiB, 고정 내용)와 한 바이트를 바꾼 사본
  const evDir = path.join(OUT, "evidence");
  fs.mkdirSync(evDir, { recursive: true });
  const chunks = [];
  for (let i = 0; chunks.length * 32 < 65536; i++) chunks.push(ethers.getBytes(ethers.id(`virtual-disk-block-${i}`)));
  const img = ethers.getBytes(ethers.concat(chunks));
  const tampered = new Uint8Array(img);
  tampered[4096] ^= 0x01;
  fs.writeFileSync(path.join(evDir, "disk-image.img"), img);
  fs.writeFileSync(path.join(evDir, "disk-image-tampered.img"), tampered);
  console.log(`가상 증거 파일: demo/evidence/disk-image.img  SHA-256 ${C.fileHash(img)}`);
  console.log(`변경본(한 바이트): demo/evidence/disk-image-tampered.img  SHA-256 ${C.fileHash(tampered)}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
