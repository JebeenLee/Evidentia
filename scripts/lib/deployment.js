// Ignition 배포 기록에서 컨트랙트 주소를 읽는다. 환경변수가 있으면 그것을 쓴다.
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");

function deployed(chainId) {
  const file = path.join(ROOT, "ignition", "deployments", `chain-${chainId}`, "deployed_addresses.json");
  if (!fs.existsSync(file)) throw new Error(`배포 기록이 없다: ${path.relative(ROOT, file)}. 먼저 배포하라.`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function evidentiaAddresses(chainId) {
  if (process.env.EVIDENTIA_ADDRESS && process.env.DID_REGISTRY_ADDRESS) {
    return { evidentia: process.env.EVIDENTIA_ADDRESS, registry: process.env.DID_REGISTRY_ADDRESS };
  }
  const d = deployed(chainId);
  const evidentia = d["EvidentiaModule#Evidentia"];
  const registry = d["EvidentiaModule#EthereumDIDRegistry"];
  if (!evidentia || !registry) throw new Error("배포 기록에 EvidentiaModule이 없다");
  return { evidentia, registry };
}

module.exports = { ROOT, evidentiaAddresses };
