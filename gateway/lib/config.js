// 게이트웨이 설정. 서버에는 개인키를 두지 않으므로 루트 .env를 읽지 않고 환경변수만 쓴다.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const env = process.env;

export const PORT = Number(env.GATEWAY_PORT || 4000);
export const PUBLIC_ORIGIN = env.GATEWAY_ORIGIN || `http://localhost:${PORT}`;
export const DOMAIN = new URL(PUBLIC_ORIGIN).host;
// 노드 RPC는 기관 내부망 전용이라는 가정. 게이트웨이만 직접 붙는다.
export const NODE_RPC = env.NODE_RPC_URL || "http://127.0.0.1:8545";
// 기록 확인(여러 기관 노드 비교)에 쓰는 노드 목록. "이름=URL" 쉼표 목록
export const NODE_RPCS = (env.NODE_RPCS || "police=http://127.0.0.1:8545,prosecution=http://127.0.0.1:8546,court=http://127.0.0.1:8547,forensic-lab=http://127.0.0.1:8548")
  .split(",")
  .map((x) => x.trim())
  .filter(Boolean)
  .map((x) => {
    const i = x.indexOf("=");
    return { name: x.slice(0, i), url: x.slice(i + 1) };
  });
export const CHAIN_ID = Number(env.CHAIN_ID || 20261);
// 웹 화면의 출처. /api는 이 출처에서만 부를 수 있다.
export const WEB_ORIGINS = (env.WEB_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173").split(",");
export const DATA_DIR = path.resolve(ROOT, env.GATEWAY_DATA_DIR || "gateway/data");
export const NONCE_TTL_MS = 5 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 60 * 1000;

function deployed() {
  const f = path.join(ROOT, "ignition", "deployments", `chain-${CHAIN_ID}`, "deployed_addresses.json");
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
}
const d = deployed();
export const EVIDENTIA_ADDRESS = env.EVIDENTIA_ADDRESS || d["EvidentiaModule#Evidentia"];
export const REGISTRY_ADDRESS = env.DID_REGISTRY_ADDRESS || d["EvidentiaModule#EthereumDIDRegistry"];
if (!EVIDENTIA_ADDRESS || !REGISTRY_ADDRESS) {
  throw new Error(`chain-${CHAIN_ID} 배포 기록에 Evidentia가 없습니다. 먼저 배포하세요.`);
}

const artifact = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, "artifacts", rel), "utf8")).abi;
export const EVIDENTIA_ABI = artifact("contracts/Evidentia.sol/Evidentia.json");
export const REGISTRY_ABI = artifact("ethr-did-registry/contracts/EthereumDIDRegistry.sol/EthereumDIDRegistry.json");
