// 사용: npx hardhat run scripts/probe-mcopy.js --network besu
const { ethers, network } = require("hardhat");

async function main() {
  const probe = await ethers.deployContract("McopyProbe");
  const receipt = await probe.deploymentTransaction().wait();
  console.log(`[${network.name}] McopyProbe 배포: ${await probe.getAddress()} (블록 ${receipt.blockNumber})`);
  const v = ethers.id("mcopy-probe");
  const out = await probe.copy(v);
  console.log(`copy(${v.slice(0, 10)}…) = ${out.slice(0, 10)}… → ${out === v ? "MCOPY 동작함" : "값 불일치"}`);

  // OpenZeppelin EIP712를 쓰는 실제 컨트랙트도 배포·호출해 본다
  const custody = await ethers.deployContract("Custody");
  await custody.deploymentTransaction().wait();
  const [, , , handler] = await ethers.getSigners();
  const d = await custody.credentialDigest({ holder: handler.address, caseId: ethers.ZeroHash, role: 1, validUntil: 1 });
  console.log(`Custody 배포 후 credentialDigest 호출 성공: ${d.slice(0, 18)}…`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
