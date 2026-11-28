// 외부(MetaMask)에 여는 JSON-RPC. 트랜잭션을 보내는 데 필요한 메서드만 노드로 넘기고,
// 체인 기록을 읽을 수 있는 메서드(eth_getLogs, eth_call, eth_getStorageAt 등)는 막는다.
// 가스 추정과 트랜잭션 전송은 받는 주소가 Evidentia나 DID 레지스트리일 때만 넘긴다.
// (계약 생성 코드를 가스 추정에 넣거나 읽기용 컨트랙트를 배포하면 상태를 읽어 낼 수 있기 때문)
import { Transaction } from "ethers";
import { NODE_RPC, EVIDENTIA_ADDRESS, REGISTRY_ADDRESS } from "./config.js";

const TARGETS = new Set([EVIDENTIA_ADDRESS, REGISTRY_ADDRESS].map((a) => a.toLowerCase()));

const ALLOWED = new Set([
  "eth_chainId",
  "net_version",
  "web3_clientVersion",
  "eth_syncing",
  "eth_blockNumber",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_getBalance",
  "eth_getTransactionCount",
  "eth_getCode",
  "eth_estimateGas",
  "eth_sendRawTransaction",
  // 자기가 보낸 트랜잭션의 결과 확인용. 블록의 트랜잭션 목록을 지워 해시를 열거할 수 없게 한다.
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
]);

const BLOCK_METHODS = new Set(["eth_getBlockByNumber", "eth_getBlockByHash"]);

export const stats = { forwarded: 0, denied: 0, deniedMethods: {}, deniedTargets: 0 };

/// 가스 추정·전송의 받는 주소를 꺼낸다. 계약 생성이거나 형식이 틀리면 null
function targetOf(call) {
  try {
    if (call.method === "eth_estimateGas") {
      const to = call.params?.[0]?.to;
      return typeof to === "string" ? to.toLowerCase() : null;
    }
    if (call.method === "eth_sendRawTransaction") return Transaction.from(call.params?.[0]).to?.toLowerCase() ?? null;
  } catch {
    return null;
  }
  return undefined; // 받는 주소를 따지지 않는 메서드
}

function denyTarget(id, method) {
  stats.denied += 1;
  stats.deniedTargets += 1;
  return { jsonrpc: "2.0", id: id ?? null, error: { code: -32602, message: `Evidentia 게이트웨이: ${method}는 Evidentia와 DID 레지스트리로 보내는 것만 허용합니다 (계약 생성 불가)` } };
}

function deny(id, method) {
  stats.denied += 1;
  stats.deniedMethods[method] = (stats.deniedMethods[method] || 0) + 1;
  return { jsonrpc: "2.0", id: id ?? null, error: { code: -32601, message: `Evidentia 게이트웨이: ${method} 메서드는 허용되지 않습니다` } };
}

async function forward(call) {
  const params = Array.isArray(call.params) ? [...call.params] : [];
  if (BLOCK_METHODS.has(call.method)) params[1] = false;
  const res = await fetch(NODE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: call.id ?? 1, method: call.method, params }),
  });
  const body = await res.json();
  if (BLOCK_METHODS.has(call.method) && body.result) body.result = { ...body.result, transactions: [] };
  stats.forwarded += 1;
  return { ...body, id: call.id ?? null };
}

async function handleOne(call) {
  if (!call || call.jsonrpc !== "2.0" || typeof call.method !== "string") {
    return { jsonrpc: "2.0", id: call?.id ?? null, error: { code: -32600, message: "Invalid Request" } };
  }
  if (!ALLOWED.has(call.method)) return deny(call.id, call.method);
  const target = targetOf(call);
  if (target !== undefined && !TARGETS.has(target)) return denyTarget(call.id, call.method);
  try {
    return await forward(call);
  } catch {
    return { jsonrpc: "2.0", id: call.id ?? null, error: { code: -32603, message: "노드에 연결할 수 없습니다" } };
  }
}

export async function handleRpc(body) {
  if (Array.isArray(body)) {
    if (body.length > 20) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "배치는 20개까지" } };
    return Promise.all(body.map(handleOne));
  }
  return handleOne(body);
}

export const ALLOWED_METHODS = [...ALLOWED];
