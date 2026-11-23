// 노드마다 같은 이력이 나오는지 비교한다. 사용: node scripts/check-history.js [포트...] (기본 8545~8548)
require("dotenv").config({ quiet: true });
const { ethers } = require("ethers");
const C = require("./lib/custody");
const { custodyAddress } = require("./lib/deployment");
const { loadCredential, loadEvidence } = require("./lib/demo-files");
const { readHistory } = require("./lib/history");
const abi = require("../artifacts/contracts/Custody.sol/Custody.json").abi;

async function main() {
  const ports = process.argv.slice(2).length ? process.argv.slice(2) : ["8545", "8546", "8547", "8548"];
  const address = custodyAddress(20261);
  const caseId = loadCredential("handler-a").cred.caseId;
  const fileHash = C.fileHash(loadEvidence());
  const results = [];
  for (const port of ports) {
    const provider = new ethers.JsonRpcProvider(`http://127.0.0.1:${port}`, 20261, { staticNetwork: true });
    try {
      const custody = new ethers.Contract(address, abi, provider);
      const id = await custody.evidenceId(fileHash, caseId);
      const hist = await readHistory(custody, id);
      const e = await custody.evidences(id);
      const summary = hist.map((h) => `${h.name}@${h.blockNumber}:${h.txHash}`).join(",");
      results.push(summary);
      console.log(`포트 ${port}: 블록 ${await provider.getBlockNumber()}, 이벤트 ${hist.length}개 [${hist.map((h) => `${h.name}#${h.blockNumber}`).join(", ")}], 보관자 ${e.custodian}, seq ${e.seq}`);
    } catch (err) {
      console.log(`포트 ${port}: 조회 실패 (${err.shortMessage || err.code || err.message})`);
    } finally {
      provider.destroy();
    }
  }
  const ok = results.length > 0 && results.every((r) => r === results[0]);
  console.log(ok ? `응답한 노드 ${results.length}개의 이력(블록 번호·트랜잭션 해시)이 모두 같다.` : "노드 사이에 이력이 다르다!");
  if (!ok) process.exitCode = 1;
}

main();
