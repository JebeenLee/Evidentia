// 배포된 Custody 주소를 웹의 .env(web/.env)에 반영한다. 사용: node scripts/sync-web-env.js [chainId] [rpcUrl]
const fs = require("fs");
const path = require("path");
const { ROOT, custodyAddress } = require("./lib/deployment");

const chainId = process.argv[2] || "20261";
const rpcUrl = process.argv[3] || "http://127.0.0.1:8545";
const address = custodyAddress(chainId);
const file = path.join(ROOT, "web", ".env");
fs.mkdirSync(path.dirname(file), { recursive: true });

const values = { VITE_RPC_URL: rpcUrl, VITE_CHAIN_ID: chainId, VITE_CONTRACT_ADDRESS: address };
let lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "") : [];
for (const [k, v] of Object.entries(values)) {
  const i = lines.findIndex((l) => l.startsWith(`${k}=`));
  if (i >= 0) lines[i] = `${k}=${v}`;
  else lines.push(`${k}=${v}`);
}
fs.writeFileSync(file, lines.join("\n") + "\n");
console.log(`web/.env 갱신: VITE_RPC_URL=${rpcUrl} VITE_CHAIN_ID=${chainId} VITE_CONTRACT_ADDRESS=${address}`);
