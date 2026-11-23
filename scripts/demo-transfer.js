// 시나리오 1(정상 인계)을 스크립트로 끝까지 실행한다: 업체 A 분석가 등록 → 수사기관 B 담당자에게 인계 요청 → 수신 확인 → 이력 조회.
// 사용: npx hardhat run scripts/demo-transfer.js --network besu   (먼저 demo-setup.js를 실행)
const { ethers, network } = require("hardhat");
const C = require("./lib/custody");
const { custodyAddress } = require("./lib/deployment");
const { loadCredential, loadEvidence } = require("./lib/demo-files");
const { readHistory, describe } = require("./lib/history");

let iface;

async function send(label, txPromise) {
  try {
    const receipt = await (await txPromise).wait();
    console.log(`  ✔ ${label} (블록 ${receipt.blockNumber}, gas ${receipt.gasUsed})`);
    return receipt;
  } catch (e) {
    // hardhat-ethers는 e.revert를 채우지 않으므로 e.data(커스텀 에러 데이터)를 직접 해석한다
    let name = e.revert?.name;
    if (!name && e.data) name = iface.parseError(e.data)?.name;
    name = name || e.shortMessage || e.message;
    throw new Error(`${label} 실패: ${name}`);
  }
}

async function main() {
  const [, , , handlerA, handlerB] = await ethers.getSigners();
  const { chainId } = await ethers.provider.getNetwork();
  const custody = await ethers.getContractAt("Custody", custodyAddress(chainId));
  iface = custody.interface;
  console.log(`[${network.name}] Custody ${await custody.getAddress()}`);

  const a = loadCredential("handler-a");
  const b = loadCredential("handler-b");
  const file = loadEvidence();
  const fileHash = C.fileHash(file);
  const id = await custody.evidenceId(fileHash, a.cred.caseId);
  console.log(`사건 ${a.json.caseName}, 파일 SHA-256 ${fileHash}`);
  console.log(`증거 id ${id}`);

  if ((await custody.evidences(id)).custodian !== ethers.ZeroAddress) {
    throw new Error("이 증거는 이미 등록돼 있다. 리허설을 다시 하려면 npm run besu:reset 후 배포·준비부터 다시 하거나 DEMO_CASE를 바꿔 demo-setup부터 실행하라.");
  }

  const latest = await ethers.provider.getBlock("latest");
  const acquiredAt = BigInt(latest.timestamp) - 3600n;
  await send(
    "1) 업체 A 분석가가 증거 등록",
    custody.connect(handlerA).registerEvidence(fileHash, acquiredAt, "FTK Imager 4.7", "web-server-01 /dev/sda (가상)", a.cred, a.sig, C.EMPTY_WITNESS),
  );

  const nonce = C.randomNonce();
  await send(
    "2) 수사기관 B 담당자에게 인계 요청",
    custody.connect(handlerA).offerTransfer(id, handlerB.address, nonce, C.commitmentOf(file, nonce), a.cred, a.sig),
  );
  let e = await custody.evidences(id);
  console.log(`     요청 중 보관자: ${e.custodian} (보낸 사람), 받을 사람: ${e.pendingTo}`);

  // 받는 쪽은 체인에서 nonce를 읽고, 자기가 받은 파일로 proof를 계산한다
  const received = loadEvidence();
  const proof = C.possessionProof(received, e.nonce);
  await send("3) 수사기관 B 담당자가 수신 확인", custody.connect(handlerB).acceptTransfer(id, proof, b.cred, b.sig));
  e = await custody.evidences(id);
  console.log(`     현재 보관자: ${e.custodian}, seq ${e.seq}, 진행 중 요청 ${e.pendingTo === ethers.ZeroAddress ? "없음" : e.pendingTo}`);

  console.log("4) 이력");
  for (const h of await readHistory(custody, id)) {
    const blk = await ethers.provider.getBlock(h.blockNumber);
    console.log(`   #${h.blockNumber} ${new Date(blk.timestamp * 1000).toISOString()}  ${describe(h)}`);
  }
}

main().catch((e) => {
  console.error(e.message || e);
  process.exitCode = 1;
});
