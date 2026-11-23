// 시나리오 1(정상 인계)을 스크립트로 실행한다: 분석가 등록 → 담당자 B에게 인계 요청 → 변경 파일로 수신 시도(거부) → 원본으로 수신 확인.
// 사용: npx hardhat run scripts/demo-transfer.js --network besu   (demo:setup 뒤, 새 체인에서 한 번)
const { ethers } = require("hardhat");
const E = require("./lib/evidentia");
const { evidentiaAddresses } = require("./lib/deployment");
const { loadCredential, loadEvidence } = require("./lib/demo-files");
const { readHistory, describe } = require("./lib/history");

async function main() {
  const [, , , handlerA, handlerB] = await ethers.getSigners();
  const { chainId } = await ethers.provider.getNetwork();
  const ev = await ethers.getContractAt("Evidentia", evidentiaAddresses(chainId).evidentia);
  const a = loadCredential("handler-a");
  const b = loadCredential("handler-b");
  const file = loadEvidence();
  const tampered = loadEvidence("disk-image-tampered.img");
  const fileHash = E.fileHash(file);
  const id = await ev.evidenceId(fileHash, a.cred.caseId);
  const errName = (e) => ev.interface.parseError(e.data ?? e.info?.error?.data)?.name ?? e.shortMessage;

  console.log(`분석가 ${E.didOf(chainId, handlerA.address)}`);
  console.log(`담당자 ${E.didOf(chainId, handlerB.address)}`);
  if ((await ev.evidences(id)).custodian === ethers.ZeroAddress) {
    const acquiredAt = BigInt((await ethers.provider.getBlock("latest")).timestamp) - 3600n;
    const rc = await (await ev.connect(handlerA).registerEvidence(fileHash, acquiredAt, "FTK Imager 4.7", "web-server-01 /dev/sda (가상)", a.cred, a.sig, E.EMPTY_WITNESS)).wait();
    console.log(`1) 등록: 블록 #${rc.blockNumber}, 증거 ${id}`);
  } else {
    console.log(`1) 이미 등록된 증거 ${id}`);
  }

  const nonce = E.randomNonce();
  const rc2 = await (await ev.connect(handlerA).offerTransfer(id, handlerB.address, nonce, E.commitmentOf(file, nonce), a.cred, a.sig)).wait();
  console.log(`2) 인계 요청: 블록 #${rc2.blockNumber}. 보관자는 아직 ${(await ev.evidences(id)).custodian === handlerA.address ? "분석가" : "?"}`);

  try {
    await ev.connect(handlerB).acceptTransfer.staticCall(id, E.possessionProof(tampered, nonce), b.cred, b.sig);
    console.log("3) 변경 파일로 수신 확인: 통과함 (문제!)");
  } catch (e) {
    console.log(`3) 변경 파일로 수신 확인: 거부 (${errName(e)})`);
  }

  const rc3 = await (await ev.connect(handlerB).acceptTransfer(id, E.possessionProof(file, nonce), b.cred, b.sig)).wait();
  const after = await ev.evidences(id);
  console.log(`4) 원본으로 수신 확인: 블록 #${rc3.blockNumber}. 보관자 ${after.custodian === handlerB.address ? "담당자 B" : after.custodian}, 인계 ${after.seq}회`);

  console.log("\n이력:");
  for (const h of await readHistory(ev, id)) console.log(`  #${h.blockNumber} ${describe(h)}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
