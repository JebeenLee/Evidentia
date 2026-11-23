// Ignition 배포 기록에서 Custody 주소를 읽는다. CUSTODY_ADDRESS 환경변수가 있으면 그것을 쓴다.
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");

function custodyAddress(chainId) {
  if (process.env.CUSTODY_ADDRESS) return process.env.CUSTODY_ADDRESS;
  const file = path.join(ROOT, "ignition", "deployments", `chain-${chainId}`, "deployed_addresses.json");
  if (!fs.existsSync(file)) throw new Error(`배포 기록이 없다: ${path.relative(ROOT, file)}. 먼저 배포하라.`);
  const addr = JSON.parse(fs.readFileSync(file, "utf8"))["CustodyModule#Custody"];
  if (!addr) throw new Error("배포 기록에 CustodyModule#Custody가 없다");
  return addr;
}

module.exports = { ROOT, custodyAddress };
