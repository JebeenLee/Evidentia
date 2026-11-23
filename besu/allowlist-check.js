// 허용 목록 확인(7단계): 목록에 있는 계정은 보낼 수 있고, 잔액이 있어도 목록에 없는 계정은 거부되는지. 사용: node besu/allowlist-check.js
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
require("dotenv").config({ path: path.join(ROOT, ".env"), quiet: true });
const { ethers } = require("ethers");
(async () => {
  const results = [];
  for (const port of [8545, 8546]) {
    const rpc = new ethers.JsonRpcProvider(`http://127.0.0.1:${port}`, 20261, { staticNetwork: true });
    const operator = new ethers.Wallet(process.env.DEMO_OPERATOR_KEY, rpc);
    const stranger = ethers.Wallet.createRandom().connect(rpc);
    const r1 = await (await operator.sendTransaction({ to: stranger.address, value: ethers.parseEther("1") })).wait();
    console.log(`[RPC ${port}] 허용된 운영자 → 목록 밖 계정에 1 ETH 송금: 성공 (블록 ${r1.blockNumber}), 목록 밖 계정 잔액 ${ethers.formatEther(await rpc.getBalance(stranger.address))} ETH`);
    try {
      await (await stranger.sendTransaction({ to: operator.address, value: 1n })).wait();
      console.log(`[RPC ${port}] 목록 밖 계정의 트랜잭션: 성공 (거부되지 않음!)`);
      results.push(false);
    } catch (e) {
      const msg = e.error?.message || e.info?.error?.message || e.shortMessage || e.message;
      console.log(`[RPC ${port}] 목록 밖 계정의 트랜잭션: 거부 — ${msg}`);
      results.push(/not authorized/i.test(msg));
    }
    // 목록 밖 계정이 컨트랙트 호출(트랜잭션)을 보내는 경우
    try {
      const abi = require(path.join(ROOT, "artifacts/contracts/Evidentia.sol/Evidentia.json")).abi;
      const addr = require(path.join(ROOT, "ignition/deployments/chain-20261/deployed_addresses.json"))["EvidentiaModule#Evidentia"];
      const c = new ethers.Contract(addr, abi, stranger);
      const cred = { id: ethers.ZeroHash, issuer: stranger.address, subject: stranger.address, role: 1, caseId: ethers.ZeroHash, validFrom: 0, validUntil: 1 };
      await (await c.revokeOwnCredential(cred, { gasLimit: 100000 })).wait();
      console.log(`[RPC ${port}] 목록 밖 계정의 컨트랙트 트랜잭션: 성공 (거부되지 않음!)`);
      results.push(false);
    } catch (e) {
      const msg = e.error?.message || e.info?.error?.message || e.shortMessage || e.message;
      console.log(`[RPC ${port}] 목록 밖 계정의 컨트랙트 트랜잭션: 거부 — ${msg}`);
      results.push(/not authorized/i.test(msg));
    }
    rpc.destroy();
  }
  const expectOn = process.argv[2] !== "--expect-off";
  const ok = expectOn ? results.every(Boolean) : results.every((r) => r === false);
  console.log(`허용 목록 ${expectOn ? "켜짐" : "꺼짐"} 기대: ${ok ? "통과" : "실패"}`);
  process.exitCode = ok ? 0 : 1;
})();
