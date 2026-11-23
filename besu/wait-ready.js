// 노드 4개가 RPC에 응답하고, 서로 3개씩 연결되고, 블록이 올라갈 때까지 기다린다.
// 사용: node besu/wait-ready.js [제한초=180]
const { NODES } = require("./network");

const limit = Number(process.argv[2] || 180) * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(port, method) {
  const res = await fetch(`http://127.0.0.1:${port}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params: [], id: 1 }),
    signal: AbortSignal.timeout(2000),
  });
  return parseInt((await res.json()).result, 16);
}

async function snapshot() {
  return Promise.all(
    NODES.map(async (n) => {
      try {
        return { name: n.name, block: await rpc(n.rpcPort, "eth_blockNumber"), peers: await rpc(n.rpcPort, "net_peerCount") };
      } catch {
        return { name: n.name, block: null, peers: null };
      }
    }),
  );
}

async function main() {
  const start = Date.now();
  let prev = null;
  let stable = 0;
  while (Date.now() - start < limit) {
    const s = await snapshot();
    const allUp = s.every((n) => n.block !== null && n.peers === NODES.length - 1);
    const advancing = prev && s.every((n, i) => n.block > prev[i].block);
    stable = allUp && advancing ? stable + 1 : 0;
    if (stable >= 2) {
      console.log(`Besu 준비됨 (${((Date.now() - start) / 1000).toFixed(0)}초): ` + s.map((n) => `${n.name} #${n.block}`).join(", "));
      return;
    }
    prev = s;
    await sleep(3000);
  }
  console.error("Besu가 제한 시간 안에 준비되지 않았다: " + JSON.stringify(await snapshot()));
  process.exitCode = 1;
}

main();
