// 시연 준비: 발급 기관 등록, 시연용 자격(W3C VC) 발급, 가상 증거 파일 생성. 여러 번 실행해도 된다.
// 게이트웨이가 켜져 있으면 발급한 자격을 각 소유자의 요청함으로도 보낸다.
// 사용: npx hardhat run scripts/demo-setup.js --network besu   (사건 이름은 DEMO_CASE로 바꿀 수 있다)
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const E = require("./lib/evidentia");
const { ROOT, evidentiaAddresses } = require("./lib/deployment");
const { ensureDemoKeys } = require("../besu/demo-keys");

const CASE_NAME = process.env.DEMO_CASE || "사건-2026-001";
const VALID_DAYS = 90;
const GATEWAY = process.env.GATEWAY_URL || "http://localhost:4000";
const OUT = path.join(ROOT, "demo");

async function gatewayLogin(wallet) {
  const ch = await (await fetch(`${GATEWAY}/auth/challenge`)).json();
  const lines = [
    `${ch.domain} wants you to sign in with your Ethereum account:`,
    wallet.address,
    "",
    ch.statement,
    "",
    `URI: ${ch.uri}`,
    "Version: 1",
    `Chain ID: ${ch.chainId}`,
    `Nonce: ${ch.nonce}`,
    `Issued At: ${ch.issuedAt}`,
    `Expiration Time: ${ch.expirationTime}`,
  ];
  const message = lines.join("\n");
  const res = await fetch(`${GATEWAY}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message, signature: await wallet.signMessage(message), credentials: [] }),
  });
  if (!res.ok) throw new Error((await res.json()).error);
  return (await res.json()).token;
}

async function main() {
  const keys = Object.fromEntries(ensureDemoKeys().map((a) => [a.envKey, a]));
  const provider = ethers.provider;
  const w = (k) => new ethers.Wallet(keys[k].key, provider);
  const operator = w("DEMO_OPERATOR_KEY");
  const issuerA = w("DEMO_ISSUER_A_KEY");
  const issuerB = w("DEMO_ISSUER_B_KEY");
  const handlerA = w("DEMO_HANDLER_A_KEY");
  const handlerB = w("DEMO_HANDLER_B_KEY");
  const witness = w("DEMO_WITNESS_KEY");
  const viewer = w("DEMO_VIEWER_KEY");

  const { chainId } = await provider.getNetwork();
  const { evidentia: address } = evidentiaAddresses(chainId);
  const ev = await ethers.getContractAt("Evidentia", address, operator);
  console.log(`[${network.name}] chainId ${chainId}, Evidentia ${address}`);

  const issuers = [
    [issuerA, "포렌식 업체 A", E.roleMask(E.ROLE.HANDLER, E.ROLE.WITNESS)],
    [issuerB, "수사기관 B", E.roleMask(E.ROLE.HANDLER, E.ROLE.WITNESS, E.ROLE.VIEWER)],
  ];
  for (const [signer, name, mask] of issuers) {
    const [, , registeredAt, removedAt] = await ev.getIssuer(signer.address);
    if (registeredAt === 0n) {
      await (await ev.registerIssuer(signer.address, name, mask)).wait();
      console.log(`발급 기관 등록: ${name} ${E.didOf(chainId, signer.address)}`);
    } else {
      console.log(`발급 기관 이미 등록됨: ${name}${removedAt ? " (해제됨)" : ""}`);
    }
  }

  const dom = E.domain(chainId, address);
  const caseId = E.caseIdOf(CASE_NAME);
  const now = BigInt((await provider.getBlock("latest")).timestamp);
  const plan = [
    ["handler-a", handlerA, issuerA, "포렌식 업체 A", E.ROLE.HANDLER, "업체 A의 분석가"],
    // 시나리오 3에서 폐기한 뒤 이어서 시연할 재발급 자격 (자격 번호가 달라 별개의 자격이다)
    ["handler-a-reissued", handlerA, issuerA, "포렌식 업체 A", E.ROLE.HANDLER, "업체 A의 분석가 (재발급)"],
    ["handler-b", handlerB, issuerB, "수사기관 B", E.ROLE.HANDLER, "수사기관 B의 담당자"],
    ["witness", witness, issuerB, "수사기관 B", E.ROLE.WITNESS, "피해 기업 담당자 (참관인)"],
    ["viewer", viewer, issuerB, "수사기관 B", E.ROLE.VIEWER, "검찰 담당 검사 (조회자)"],
  ];

  const credDir = path.join(OUT, "credentials");
  fs.mkdirSync(credDir, { recursive: true });
  const issued = [];
  for (const [file, subject, issuer, issuerName, role, label] of plan) {
    const cred = { id: E.newCredentialId(), issuer: issuer.address, subject: subject.address, role, caseId, validFrom: now - 60n, validUntil: now + BigInt(VALID_DAYS * 86400) };
    const signature = await E.signCredential(issuer, dom, cred);
    const vc = E.toVerifiableCredential({ cred, signature, dom, issuerName, caseName: CASE_NAME });
    fs.writeFileSync(path.join(credDir, `${file}.json`), JSON.stringify(vc, null, 2) + "\n");
    issued.push({ file, vc, issuer, label });
    console.log(`자격 VC: demo/credentials/${file}.json (${label}, 발급: ${issuerName})`);
  }

  // 게이트웨이 요청함으로도 보낸다.
  // 분석가 자격(handler-a, handler-a-reissued)은 보내지 않는다: 시연에서 분석가가 화면으로 신청하고 기관 A가 수락해 받는다.
  // 파일은 남겨 두므로 스크립트 시연(demo:transfer)이나 비상시에 파일로 불러올 수 있다.
  const NOT_DELIVERED = ["handler-a", "handler-a-reissued"];
  const toDeliver = issued.filter((x) => !NOT_DELIVERED.includes(x.file));
  try {
    const tokens = new Map();
    for (const { file, vc, issuer } of toDeliver) {
      if (!tokens.has(issuer.address)) tokens.set(issuer.address, await gatewayLogin(issuer));
      const res = await fetch(`${GATEWAY}/api/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tokens.get(issuer.address)}` },
        body: JSON.stringify({ kind: "credential", payload: { vc } }),
      });
      if (!res.ok) throw new Error(`${file}: ${(await res.json()).error}`);
    }
    console.log(`게이트웨이(${GATEWAY}) 요청함으로 자격 ${toDeliver.length}개를 보냈다. 분석가 자격은 화면에서 신청해 받는다.`);
  } catch (e) {
    console.log(`게이트웨이 요청함 전달은 건너뜀 (${e.message}). VC 파일을 직접 불러오면 된다.`);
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
  fs.writeFileSync(path.join(evDir, "analysis-report.txt"), `분석 보고서 (가상)\n사건: ${CASE_NAME}\n대상: disk-image.img ${E.fileHash(img)}\n`);
  console.log(`가상 증거 파일: demo/evidence/disk-image.img  SHA-256 ${E.fileHash(img)}`);
  console.log(`변경본(한 바이트): demo/evidence/disk-image-tampered.img  SHA-256 ${E.fileHash(tampered)}`);

  console.log("\n시연 계정 DID:");
  for (const [k, a] of Object.entries(keys)) console.log(`  ${a.label.padEnd(22)} ${E.didOf(chainId, a.address)}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
