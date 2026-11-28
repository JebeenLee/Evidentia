// 노드(내부망) 읽기 전용 접근. 게이트웨이는 체인에 쓰지 않는다.
import { createRequire } from "node:module";
import { ethers } from "ethers";
import { Resolver } from "did-resolver";
import { getResolver } from "ethr-did-resolver";
import { NODE_RPC, NODE_RPCS, CHAIN_ID, EVIDENTIA_ADDRESS, REGISTRY_ADDRESS, EVIDENTIA_ABI, REGISTRY_ABI } from "./config.js";

const require = createRequire(import.meta.url);
export const E = require("../../scripts/lib/evidentia.js");

export const provider = new ethers.JsonRpcProvider(NODE_RPC, CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 });
export const evidentia = new ethers.Contract(EVIDENTIA_ADDRESS, EVIDENTIA_ABI, provider);
export const registry = new ethers.Contract(REGISTRY_ADDRESS, REGISTRY_ABI, provider);
export const DOMAIN712 = E.domain(CHAIN_ID, EVIDENTIA_ADDRESS);
export const didResolver = new Resolver(getResolver({ networks: [{ chainId: CHAIN_ID, rpcUrl: NODE_RPC, registry: REGISTRY_ADDRESS }] }));

export const didOf = (address) => E.didOf(CHAIN_ID, address);
export const ZERO = ethers.ZeroAddress;

// ---------- 블록 시각, 발급 기관 ----------

const blockTimes = new Map();
export async function blockTime(n) {
  if (!blockTimes.has(n)) blockTimes.set(n, (await provider.getBlock(n)).timestamp);
  return blockTimes.get(n);
}

export async function issuerInfo(address) {
  if (!address || address === ZERO) return null;
  const [[name, roleMask, registeredAt, removedAt], reinstatedAt] = await Promise.all([evidentia.getIssuer(address), evidentia.reinstatedAt(address)]);
  if (registeredAt === 0n) return { address, did: didOf(address), name: null, registered: false };
  return {
    address,
    did: didOf(address),
    name,
    roleMask: Number(roleMask),
    roles: [1, 2, 3].filter((r) => Number(roleMask) & (1 << r)).map((r) => E.ROLE_NAME[r]),
    registeredAt: Number(registeredAt),
    removedAt: Number(removedAt),
    reinstatedAt: Number(reinstatedAt), // 0이 아니면 재등록한 기관. 이보다 앞서 효력이 시작되는 자격은 무효
    active: removedAt === 0n,
    registered: true,
  };
}

export async function listIssuers() {
  const logs = await evidentia.queryFilter(evidentia.filters.IssuerRegistered(), 0, "latest");
  const addresses = [...new Set(logs.map((l) => l.args.issuer))]; // 재등록하면 같은 기관의 이벤트가 또 생긴다
  return Promise.all(addresses.map((a) => issuerInfo(a)));
}

// ---------- 신원과 자격 ----------

export async function isController(identity, key) {
  return evidentia.isController(identity, key);
}

export async function resolveDid(address) {
  const r = await didResolver.resolve(didOf(address));
  return { didDocument: r.didDocument, metadata: r.didDocumentMetadata };
}

/// VC JSON을 검사한다: 형식, 서명 도메인(이 체인의 이 컨트랙트), 체인 상태(checkCredential).
export async function inspectVc(vc) {
  let parsed;
  try {
    parsed = E.fromVerifiableCredential(vc);
  } catch (e) {
    return { ok: false, status: "Malformed", reason: e.message };
  }
  const { cred, signature, dom } = parsed;
  if (
    dom.name !== DOMAIN712.name ||
    dom.version !== DOMAIN712.version ||
    dom.chainId !== DOMAIN712.chainId ||
    dom.verifyingContract !== DOMAIN712.verifyingContract
  ) {
    return { ok: false, status: "WrongDomain", reason: "다른 체인이나 다른 컨트랙트용 자격입니다", cred };
  }
  const [statusIdx, digest] = await evidentia.checkCredential(cred, signature);
  const status = E.CREDENTIAL_STATUS[Number(statusIdx)];
  return { ok: status === "Valid", status, cred, signature, digest, caseName: vc.credentialSubject?.case?.name ?? null };
}

// ---------- 기록에 쓰인 자격의 지금 상태 ----------

const txCalls = new Map();
/// 기록을 남긴 트랜잭션의 입력(함수와 인자). Evidentia를 직접 부른 트랜잭션만 해석한다
async function txCall(hash) {
  if (!txCalls.has(hash)) {
    let call = null;
    try {
      const tx = await provider.getTransaction(hash);
      if (tx?.to && tx.to.toLowerCase() === EVIDENTIA_ADDRESS.toLowerCase()) call = evidentia.interface.parseTransaction({ data: tx.data, value: tx.value });
    } catch {
      call = null;
    }
    txCalls.set(hash, call);
  }
  return txCalls.get(hash);
}

const plainCred = (c) => ({ id: c.id, issuer: c.issuer, subject: c.subject, role: c.role, caseId: c.caseId, validFrom: c.validFrom, validUntil: c.validUntil });

/// 트랜잭션 입력에서 그 기록이 쓴 자격과 서명을 꺼낸다 (which: "main" | "witness")
async function credentialOf(txHash, which) {
  const call = await txCall(txHash);
  if (!call) return null;
  if (which === "witness") return call.name === "registerEvidence" ? { cred: plainCred(call.args.witness.cred), sig: call.args.witness.credSignature } : null;
  if (!["registerEvidence", "offerTransfer", "acceptTransfer", "attachReport"].includes(call.name)) return null;
  return { cred: plainCred(call.args.cred), sig: call.args.sig };
}

/// 기록에 쓰인 자격의 상태. 기록 당시는 유효했다(그 블록에서 컨트랙트 검사를 통과했다).
/// 지금 상태는 트랜잭션 입력의 자격과 서명으로 checkCredential을 다시 불러 정한다.
/// 그래서 폐기, 기관 해제, 만료, 재등록 전 자격, 역할 변경, 발급 기관의 키 교체(서명 무효)가 모두 반영된다.
/// 트랜잭션 입력을 읽지 못하면 이벤트로 알 수 있는 폐기와 기관 해제만 반영한다(source: "events").
export async function credentialStatusAt(issuerAddr, digest, txHash, which = "main") {
  const issuer = await issuerInfo(issuerAddr);
  const revokedAt = Number(await evidentia.revokedAt(digest));
  const removedAt = issuer?.removedAt || 0;
  let currentStatus = null;
  let validUntil = null;
  const pair = txHash ? await credentialOf(txHash, which) : null;
  if (pair) {
    const [st, d] = await evidentia.checkCredential(pair.cred, pair.sig);
    if (d === digest) {
      currentStatus = E.CREDENTIAL_STATUS[Number(st)];
      validUntil = Number(pair.cred.validUntil);
    }
  }
  const source = currentStatus ? "transaction" : "events";
  if (!currentStatus) currentStatus = removedAt ? "IssuerNotActive" : revokedAt ? "Revoked" : "Valid";
  return {
    issuer,
    digest,
    revokedAt,
    removedAt,
    validUntil,
    atRecord: true,
    currentStatus,
    source,
    currentlyValid: currentStatus === "Valid",
  };
}

// ---------- 증거 ----------

export const EVENT_NAMES = ["EvidenceRegistered", "TransferRequested", "TransferCancelled", "TransferCompleted", "ReportAttached"];

export async function evidenceState(id) {
  const e = await evidentia.evidences(id);
  if (e.custodian === ZERO) return null;
  return {
    id,
    fileHash: e.fileHash,
    caseId: e.caseId,
    custodian: e.custodian,
    custodianDid: didOf(e.custodian),
    pendingTo: e.pendingTo === ZERO ? null : e.pendingTo,
    pendingToDid: e.pendingTo === ZERO ? null : didOf(e.pendingTo),
    nonce: e.nonce,
    commitment: e.commitment,
    requestedAt: Number(e.requestedAt),
    seq: Number(e.seq),
  };
}

const plainArgs = (args) => {
  const out = {};
  for (const [k, v] of Object.entries(args.toObject())) out[k] = typeof v === "bigint" ? v.toString() : v;
  return out;
};

export async function readHistory(id) {
  const rows = [];
  for (const name of EVENT_NAMES) {
    const logs = await evidentia.queryFilter(evidentia.filters[name](id), 0, "latest");
    for (const l of logs) rows.push({ name, blockNumber: l.blockNumber, logIndex: l.index, txHash: l.transactionHash, args: plainArgs(l.args) });
  }
  rows.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  for (const r of rows) {
    r.time = await blockTime(r.blockNumber);
    r.cred = r.args.credDigest ? await credentialStatusAt(r.args.issuer, r.args.credDigest, r.txHash) : null;
    r.witness =
      r.name === "EvidenceRegistered" && r.args.witness !== ZERO
        ? { address: r.args.witness, did: didOf(r.args.witness), ...(await credentialStatusAt(r.args.witnessIssuer, r.args.witnessCredDigest, r.txHash, "witness")) }
        : null;
  }
  return rows;
}

/// 사건의 증거 목록 (등록 이벤트 기준)
export async function caseEvidence(caseId) {
  const logs = await evidentia.queryFilter(evidentia.filters.EvidenceRegistered(null, caseId), 0, "latest");
  const out = [];
  for (const l of logs) {
    const state = await evidenceState(l.args.id);
    out.push({ ...state, registeredBlock: l.blockNumber, registeredAt: await blockTime(l.blockNumber), acquiredAt: Number(l.args.acquiredAt), tool: l.args.tool, target: l.args.target });
  }
  return out;
}

/// 체인에 증거가 있는 사건 ID 전체 (운영자용)
export async function allCaseIds() {
  const logs = await evidentia.queryFilter(evidentia.filters.EvidenceRegistered(), 0, "latest");
  return [...new Set(logs.map((l) => l.args.caseId))];
}

/// 이 신원이 지금 보관 중이거나 받을 차례인 증거
export async function evidenceFor(identity) {
  const ids = new Set();
  for (const l of await evidentia.queryFilter(evidentia.filters.EvidenceRegistered(null, null, identity), 0, "latest")) ids.add(l.args.id);
  for (const l of await evidentia.queryFilter(evidentia.filters.TransferRequested(null, null, identity), 0, "latest")) ids.add(l.args.id);
  for (const l of await evidentia.queryFilter(evidentia.filters.TransferCompleted(null, null, identity), 0, "latest")) ids.add(l.args.id);
  const held = [];
  const incoming = [];
  for (const id of ids) {
    const s = await evidenceState(id);
    if (!s) continue;
    if (s.custodian === identity) held.push(s);
    else if (s.pendingTo === identity) incoming.push(s);
  }
  return { held, incoming };
}

export async function isOperator(identity) {
  return (await evidentia.operator()) === identity;
}

/// 거래 해시 → 그 거래가 남긴 Evidentia 증거 기록의 증거 ID (없으면 null)
export async function evidenceOfTx(hash) {
  const rc = await provider.getTransactionReceipt(hash);
  if (!rc) return null;
  for (const log of rc.logs) {
    if (log.address.toLowerCase() !== EVIDENTIA_ADDRESS.toLowerCase()) continue;
    let parsed = null;
    try {
      parsed = evidentia.interface.parseLog(log);
    } catch {
      parsed = null;
    }
    if (parsed && EVENT_NAMES.includes(parsed.name)) return { id: parsed.args.id, event: parsed.name, blockNumber: rc.blockNumber };
  }
  return null;
}

// ---------- 기관 노드끼리 기록 비교 (블록체인 기록 확인) ----------

const nodeClients = NODE_RPCS.map(({ name, url }) => {
  const p = new ethers.JsonRpcProvider(url, CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 });
  return { name, provider: p, evidentia: new ethers.Contract(EVIDENTIA_ADDRESS, EVIDENTIA_ABI, p) };
});

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);

async function nodeRecord(n, id) {
  const latestBlock = await n.provider.getBlockNumber();
  const events = [];
  for (const name of EVENT_NAMES) {
    const logs = await n.evidentia.queryFilter(n.evidentia.filters[name](id), 0, "latest");
    for (const l of logs) events.push({ name, blockNumber: l.blockNumber, logIndex: l.index, txHash: l.transactionHash, blockHash: l.blockHash });
  }
  events.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  const e = await n.evidentia.evidences(id);
  return { latestBlock, events, custodian: e.custodian, seq: Number(e.seq), pendingTo: e.pendingTo === ZERO ? null : e.pendingTo };
}

/// 노드마다 이 증거의 이벤트(이름·블록 번호·거래 해시·블록 해시)와 현재 상태를 직접 묻고 비교한다.
/// 가장 많은 노드가 가진 기록을 기준으로, 노드마다 일치 여부를 붙인다. 응답이 없는 노드는 ok:false.
export async function verifyAcrossNodes(id) {
  const nodes = await Promise.all(
    nodeClients.map(async (n) => {
      try {
        return { name: n.name, ok: true, ...(await withTimeout(nodeRecord(n, id), 5000)) };
      } catch {
        return { name: n.name, ok: false, error: "응답 없음" }; // 내부망 주소는 밖으로 알리지 않는다
      }
    }),
  );
  const sig = (x) => JSON.stringify([x.events.map((e) => [e.name, e.blockNumber, e.txHash, e.blockHash]), x.custodian, x.seq, x.pendingTo]);
  const counts = new Map();
  for (const x of nodes.filter((x) => x.ok)) counts.set(sig(x), (counts.get(sig(x)) || 0) + 1);
  const majority = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  for (const x of nodes) if (x.ok) x.matches = sig(x) === majority;
  const responded = nodes.filter((x) => x.ok).length;
  const agreeing = nodes.filter((x) => x.ok && x.matches).length;
  return {
    checkedAt: Math.floor(Date.now() / 1000),
    total: nodes.length,
    responded,
    agreeing,
    allAgree: responded === nodes.length && agreeing === nodes.length,
    record: majority ? nodes.find((x) => x.ok && x.matches).events : [],
    nodes: nodes.map(({ events, ...rest }) => ({ ...rest, eventCount: events ? events.length : null })),
  };
}
