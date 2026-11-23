// 노드(내부망) 읽기 전용 접근. 게이트웨이는 체인에 쓰지 않는다.
import { createRequire } from "node:module";
import { ethers } from "ethers";
import { Resolver } from "did-resolver";
import { getResolver } from "ethr-did-resolver";
import { NODE_RPC, CHAIN_ID, EVIDENTIA_ADDRESS, REGISTRY_ADDRESS, EVIDENTIA_ABI, REGISTRY_ABI } from "./config.js";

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
  const [name, roleMask, registeredAt, removedAt] = await evidentia.getIssuer(address);
  if (registeredAt === 0n) return { address, did: didOf(address), name: null, registered: false };
  return {
    address,
    did: didOf(address),
    name,
    roleMask: Number(roleMask),
    roles: [1, 2, 3].filter((r) => Number(roleMask) & (1 << r)).map((r) => E.ROLE_NAME[r]),
    registeredAt: Number(registeredAt),
    removedAt: Number(removedAt),
    active: removedAt === 0n,
    registered: true,
  };
}

export async function listIssuers() {
  const logs = await evidentia.queryFilter(evidentia.filters.IssuerRegistered(), 0, "latest");
  return Promise.all(logs.map((l) => issuerInfo(l.args.issuer)));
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

/// 기록에 쓰인 자격의 상태. 기록 당시(블록 시각)와 현재를 나눠 본다.
/// 이벤트에는 다이제스트만 있으므로, 발급 기관의 키 교체로 무효가 된 경우는 여기서 알 수 없다.
export async function credentialStatusAt(issuerAddr, digest) {
  const issuer = await issuerInfo(issuerAddr);
  const revokedAt = Number(await evidentia.revokedAt(digest));
  const removedAt = issuer?.removedAt || 0;
  const atRecord = true; // 기록이 체인에 남았다는 것은 그 블록에서 컨트랙트 검사를 통과했다는 뜻
  return {
    issuer,
    digest,
    revokedAt,
    removedAt,
    atRecord,
    currentlyValid: revokedAt === 0 && removedAt === 0,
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
    r.cred = r.args.credDigest ? await credentialStatusAt(r.args.issuer, r.args.credDigest, r.time) : null;
    r.witness =
      r.name === "EvidenceRegistered" && r.args.witness !== ZERO
        ? { address: r.args.witness, did: didOf(r.args.witness), ...(await credentialStatusAt(r.args.witnessIssuer, r.args.witnessCredDigest, r.time)) }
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
