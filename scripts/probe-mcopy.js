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
  const registry = await ethers.deployContract("EthereumDIDRegistry");
  const [operator] = await ethers.getSigners();
  const ev = await ethers.deployContract("Evidentia", [await registry.getAddress(), operator.address]);
  await ev.deploymentTransaction().wait();
  const d = await ev.credentialDigest({ id: ethers.ZeroHash, issuer: operator.address, subject: operator.address, role: 1, caseId: ethers.ZeroHash, validFrom: 0, validUntil: 1 });
  console.log(`Evidentia 배포 후 credentialDigest 호출 성공: ${d.slice(0, 18)}…`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
