// 배포된 Evidentia·DID 레지스트리 주소를 웹의 .env(web/.env)에 반영한다.
// 사용: node scripts/sync-web-env.js [chainId] [gatewayUrl]
const fs = require("fs");
const path = require("path");
const { ROOT, evidentiaAddresses } = require("./lib/deployment");

const chainId = process.argv[2] || "20261";
const gateway = process.argv[3] || "http://localhost:4000";
const { evidentia, registry } = evidentiaAddresses(chainId);
const file = path.join(ROOT, "web", ".env");

const values = { VITE_GATEWAY_URL: gateway, VITE_CHAIN_ID: chainId, VITE_EVIDENTIA_ADDRESS: evidentia, VITE_DID_REGISTRY_ADDRESS: registry };
const obsolete = ["VITE_RPC_URL", "VITE_CONTRACT_ADDRESS"];
let lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l && !obsolete.some((k) => l.startsWith(`${k}=`))) : [];
for (const [k, v] of Object.entries(values)) {
  const i = lines.findIndex((l) => l.startsWith(`${k}=`));
  if (i >= 0) lines[i] = `${k}=${v}`;
  else lines.push(`${k}=${v}`);
}
fs.writeFileSync(file, lines.join("\n") + "\n");
console.log(`web/.env 갱신: 게이트웨이 ${gateway}, 체인 ${chainId}, Evidentia ${evidentia}, DID 레지스트리 ${registry}`);
