// Evidentia 게이트웨이
// - DID 로그인: ERC-4361 메시지에 DID와 제시할 자격(VC) id를 적어 서명 (VP의 소유자 서명 역할)
// - 사건별 조회 API: 유효한 자격이 있는 사건만 보여준다 (운영자는 전체)
// - RPC 방화벽: MetaMask가 쓰는 RPC. 기록을 읽는 메서드는 막는다
// - 요청함: 자격 전달, 참관 서명 요청·응답
// 서버에는 개인키가 없고 체인에 쓰지 않는다.
import crypto from "node:crypto";
import express from "express";
import { ethers } from "ethers";
import * as C from "./lib/config.js";
import { parseMessage } from "./lib/siwe.js";
import * as chain from "./lib/chain.js";
import { handleRpc, stats as rpcStats, ALLOWED_METHODS } from "./lib/rpc-firewall.js";
import * as store from "./lib/store.js";

const { E } = chain;
const nonces = new Map(); // nonce -> 만료 시각 (한 번 쓰면 지운다)
const sessions = new Map(); // token -> { identity, signer, vcs, exp }
const contexts = new Map(); // token -> { at, ctx } (짧게 캐시)

const log = (...a) => console.log(new Date().toISOString(), "[gateway]", ...a);
const fail = (res, status, message, extra = {}) => res.status(status).json({ error: message, ...extra });
const isBytes32 = (s) => /^0x[0-9a-fA-F]{64}$/.test(String(s));

// ---------- 공통 미들웨어 ----------

function rateLimit(limitPerMin) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip;
    const now = Date.now();
    const h = hits.get(key)?.filter((t) => now - t < 60_000) ?? [];
    h.push(now);
    hits.set(key, h);
    if (h.length > limitPerMin) return fail(res, 429, "요청이 너무 많습니다. 잠시 뒤 다시 시도하세요");
    next();
  };
}

function webCors(req, res, next) {
  const origin = req.headers.origin;
  if (origin && C.WEB_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  } else if (origin) {
    return fail(res, 403, "허용되지 않은 출처입니다");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
}

const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  next();
});

// ---------- RPC 방화벽 (MetaMask용, 인증 없음) ----------

app.options("/rpc", (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.sendStatus(204);
});
app.post("/rpc", rateLimit(1200), express.json({ limit: "512kb" }), async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  const out = await handleRpc(req.body);
  const denied = [].concat(out).filter((r) => r.error?.code === -32601);
  if (denied.length) log("RPC 거부", denied.map((d) => d.error.message.split(": ")[1]).join(", "), req.ip);
  res.json(out);
});

app.get("/health", (req, res) =>
  res.json({ ok: true, chainId: C.CHAIN_ID, evidentia: C.EVIDENTIA_ADDRESS, didRegistry: C.REGISTRY_ADDRESS, rpc: { allowed: ALLOWED_METHODS, ...rpcStats } }),
);

// ---------- DID 로그인 ----------

app.use(["/auth", "/api"], webCors);

app.get("/auth/challenge", rateLimit(60), (req, res) => {
  const nonce = crypto.randomBytes(16).toString("hex");
  nonces.set(nonce, Date.now() + C.NONCE_TTL_MS);
  const issuedAt = new Date().toISOString();
  res.json({
    domain: C.DOMAIN,
    uri: C.PUBLIC_ORIGIN,
    chainId: C.CHAIN_ID,
    nonce,
    issuedAt,
    expirationTime: new Date(Date.now() + C.NONCE_TTL_MS).toISOString(),
    statement: "Evidentia에 DID로 로그인하고, 아래 자격을 제시합니다.",
  });
});

app.post("/auth/login", rateLimit(60), express.json({ limit: "512kb" }), async (req, res) => {
  const { message, signature, credentials = [] } = req.body || {};
  try {
    const m = parseMessage(message);
    if (m.domain !== C.DOMAIN || m.uri !== C.PUBLIC_ORIGIN) return fail(res, 401, "다른 서비스용 로그인 메시지입니다");
    if (m.version !== "1" || Number(m.chainId) !== C.CHAIN_ID) return fail(res, 401, "버전 또는 체인 ID가 다릅니다");
    const nonceExp = nonces.get(m.nonce);
    nonces.delete(m.nonce);
    if (!nonceExp || nonceExp < Date.now()) return fail(res, 401, "nonce가 없거나 이미 사용·만료되었습니다");
    if (!m.expirationTime || Date.parse(m.expirationTime) < Date.now()) return fail(res, 401, "로그인 메시지가 만료되었습니다");

    const signer = ethers.verifyMessage(message, signature);
    if (signer !== ethers.getAddress(m.address)) return fail(res, 401, "서명한 키가 메시지의 주소와 다릅니다");

    // 로그인할 신원: Resources의 did:ethr. 없으면 서명 키 자신
    const didRes = m.resources.filter((r) => r.startsWith("did:"));
    if (didRes.length > 1) return fail(res, 401, "DID는 하나만 적을 수 있습니다");
    let identity = signer;
    if (didRes.length === 1) {
      const p = E.parseDid(didRes[0]);
      if (p.chainId !== BigInt(C.CHAIN_ID)) return fail(res, 401, "다른 체인의 DID입니다");
      identity = p.address;
    }
    // DID 문서의 authentication: 소유 키 또는 sigAuth 위임 키
    if (!(await chain.isController(identity, signer))) return fail(res, 401, "이 키는 해당 DID를 대신할 수 없습니다 (DID 문서의 인증 키가 아님)");

    // 제시한 자격: 서명된 메시지의 Resources에 적힌 자격 id와 정확히 같아야 한다
    const listed = m.resources.filter((r) => r.startsWith("urn:evidentia:credential:")).sort();
    const presented = credentials.map((vc) => vc?.id).sort();
    if (JSON.stringify(listed) !== JSON.stringify(presented)) return fail(res, 401, "서명한 자격 목록과 제출한 자격이 다릅니다");
    const vcs = [];
    for (const vc of credentials) {
      const info = await chain.inspectVc(vc);
      if (info.cred && info.cred.subject !== identity) return fail(res, 401, "다른 사람의 자격이 섞여 있습니다");
      if (info.caseName && info.cred) store.rememberCaseName(info.cred.caseId, info.caseName);
      vcs.push(vc);
    }

    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(token, { identity, signer, vcs, exp: Date.now() + C.SESSION_TTL_MS });
    const ctx = await context(token);
    log("로그인", chain.didOf(identity), `키 ${signer}`, `역할 ${ctx.roles.join(",") || "없음"}`);
    res.json({ token, expiresInSec: C.SESSION_TTL_MS / 1000, me: summary(ctx) });
  } catch (e) {
    fail(res, 401, `로그인 실패: ${e.message}`);
  }
});

app.post("/auth/logout", (req, res) => {
  const token = bearer(req);
  sessions.delete(token);
  contexts.delete(token);
  res.json({ ok: true });
});

const bearer = (req) => (req.headers.authorization || "").replace(/^Bearer /, "");

/// 요청마다 체인에서 다시 확인한 역할과 자격 (키 교체, 폐기, 기관 해제가 바로 반영된다)
async function context(token) {
  const cached = contexts.get(token);
  if (cached && Date.now() - cached.at < 3000) return cached.ctx;
  const s = sessions.get(token);
  if (!s || s.exp < Date.now()) return null;
  if (!(await chain.isController(s.identity, s.signer))) {
    sessions.delete(token);
    return null;
  }
  const [operator, issuer] = await Promise.all([chain.isOperator(s.identity), chain.issuerInfo(s.identity)]);
  const credentials = [];
  for (const vc of s.vcs) {
    const info = await chain.inspectVc(vc);
    credentials.push({
      id: vc.id,
      status: info.status,
      valid: info.ok,
      role: info.cred ? E.ROLE_NAME[info.cred.role] : null,
      caseId: info.cred?.caseId ?? null,
      caseName: info.caseName,
      issuer: info.cred ? await chain.issuerInfo(info.cred.issuer) : null,
      validFrom: vc.validFrom,
      validUntil: vc.validUntil,
      digest: info.digest ?? null,
    });
  }
  const valid = credentials.filter((c) => c.valid);
  const roles = [];
  if (operator) roles.push("operator");
  if (issuer?.registered && issuer.active) roles.push("issuer");
  for (const r of ["handler", "witness", "viewer"]) if (valid.some((c) => c.role === r)) roles.push(r);
  const ctx = { token, identity: s.identity, did: chain.didOf(s.identity), signer: s.signer, operator, issuer: issuer?.registered ? issuer : null, credentials, roles, vcs: s.vcs };
  contexts.set(token, { at: Date.now(), ctx });
  return ctx;
}

function summary(ctx) {
  const { token, vcs, ...rest } = ctx;
  return rest;
}

async function auth(req, res, next) {
  try {
    const ctx = await context(bearer(req));
    if (!ctx) return fail(res, 401, "로그인이 필요합니다 (세션 만료 또는 DID 키 변경)");
    req.ctx = ctx;
    next();
  } catch (e) {
    next(e);
  }
}

const casesOf = (ctx) => new Set(ctx.credentials.filter((c) => c.valid).map((c) => c.caseId));
const canSeeCase = (ctx, caseId) => ctx.operator || casesOf(ctx).has(caseId);
const validCred = (ctx, caseId, role) => ctx.credentials.find((c) => c.valid && c.caseId === caseId && c.role === role);

// ---------- 조회 API ----------

const api = express.Router();
api.use(rateLimit(600), auth);

api.get("/me", async (req, res) => {
  const { didDocument } = await chain.resolveDid(req.ctx.identity);
  res.json({ ...summary(req.ctx), didDocument });
});

api.get("/issuers", async (req, res) => {
  res.json(await chain.listIssuers());
});

api.get("/resolve/:did", async (req, res) => {
  let p;
  try {
    p = E.parseDid(req.params.did);
  } catch (e) {
    return fail(res, 400, e.message);
  }
  if (p.chainId !== BigInt(C.CHAIN_ID)) return fail(res, 400, "다른 체인의 DID입니다");
  const r = await chain.resolveDid(p.address);
  res.json({ did: chain.didOf(p.address), controller: await chain.registry.identityOwner(p.address), ...r, issuer: await chain.issuerInfo(p.address) });
});

api.get("/cases", async (req, res) => {
  const ids = req.ctx.operator ? new Set([...(await chain.allCaseIds()), ...casesOf(req.ctx)]) : casesOf(req.ctx);
  const out = [];
  for (const caseId of ids) {
    const list = await chain.caseEvidence(caseId);
    out.push({
      caseId,
      name: store.caseName(caseId),
      evidenceCount: list.length,
      myRoles: req.ctx.credentials.filter((c) => c.valid && c.caseId === caseId).map((c) => c.role),
    });
  }
  res.json(out);
});

api.get("/cases/:caseId/evidence", async (req, res) => {
  const { caseId } = req.params;
  if (!isBytes32(caseId)) return fail(res, 400, "사건 ID 형식이 아닙니다");
  if (!canSeeCase(req.ctx, caseId)) return fail(res, 403, "이 사건의 자격이 없습니다");
  res.json({ caseId, name: store.caseName(caseId), evidence: await chain.caseEvidence(caseId) });
});

api.get("/evidence/:id", async (req, res) => {
  const { id } = req.params;
  if (!isBytes32(id)) return fail(res, 400, "증거 ID 형식이 아닙니다");
  const state = await chain.evidenceState(id);
  // 권한이 없으면 있는지 없는지도 알려주지 않는다
  const involved = state && (state.custodian === req.ctx.identity || state.pendingTo === req.ctx.identity);
  if (!state || !(canSeeCase(req.ctx, state.caseId) || involved)) return fail(res, 404, "증거가 없거나 볼 권한이 없습니다");
  res.json({ state: { ...state, caseName: store.caseName(state.caseId) }, history: await chain.readHistory(id) });
});

api.get("/my-evidence", async (req, res) => {
  const { held, incoming } = await chain.evidenceFor(req.ctx.identity);
  const named = (list) => list.map((s) => ({ ...s, caseName: store.caseName(s.caseId) }));
  res.json({ held: named(held), incoming: named(incoming) });
});

// ---------- 요청함 ----------

api.get("/messages", (req, res) => {
  res.json({ inbox: store.inbox(req.ctx.identity), outbox: store.outbox(req.ctx.identity) });
});

api.post("/messages/:id/read", (req, res) => {
  const m = store.getMessage(req.params.id);
  if (!m || m.to !== req.ctx.identity) return fail(res, 404, "메시지가 없습니다");
  res.json(store.markRead(m.id));
});

api.post("/messages", express.json({ limit: "512kb" }), async (req, res) => {
  const { kind, payload = {}, replyTo } = req.body || {};
  const me = req.ctx;
  try {
    if (kind === "credential") {
      // 발급 기관이 자격을 소유자에게 전달한다
      if (!me.issuer?.active) return fail(res, 403, "발급 기관만 자격을 보낼 수 있습니다");
      const info = await chain.inspectVc(payload.vc);
      if (!info.cred) return fail(res, 400, `자격 형식 오류: ${info.reason}`);
      if (info.cred.issuer !== me.identity) return fail(res, 403, "다른 기관이 발급한 자격은 보낼 수 없습니다");
      if (!info.ok) return fail(res, 400, `유효하지 않은 자격입니다 (${info.status})`);
      store.rememberCaseName(info.cred.caseId, info.caseName);
      const m = store.addMessage({ from: me.identity, to: info.cred.subject, kind, payload: { vc: payload.vc } });
      log("자격 전달", me.did, "→", chain.didOf(info.cred.subject));
      return res.json(m);
    }

    if (kind === "witness-request") {
      // 등록자가 참관인에게 참관 서명을 요청한다
      const { caseId, caseName, fileHash, acquiredAt, tool, target, fileName } = payload;
      const witness = E.parseDid(payload.witnessDid);
      if (witness.chainId !== BigInt(C.CHAIN_ID)) return fail(res, 400, "다른 체인의 DID입니다");
      if (!isBytes32(caseId) || !isBytes32(fileHash)) return fail(res, 400, "사건 ID나 파일 해시 형식이 아닙니다");
      if (caseName && E.caseIdOf(caseName) !== caseId) return fail(res, 400, "사건 이름과 사건 ID가 맞지 않습니다");
      if (!validCred(me, caseId, "handler")) return fail(res, 403, "이 사건의 취급자 자격이 없습니다");
      if (witness.address === me.identity) return fail(res, 400, "본인에게 참관을 요청할 수 없습니다");
      const request = { caseId, caseName, fileHash, collector: me.identity, acquiredAt: String(acquiredAt), tool, target, fileName };
      const m = store.addMessage({ from: me.identity, to: witness.address, kind, payload: request });
      return res.json(m);
    }

    if (kind === "witness-response" || kind === "witness-decline") {
      const reqMsg = store.getMessage(replyTo);
      if (!reqMsg || reqMsg.kind !== "witness-request" || reqMsg.to !== me.identity) return fail(res, 404, "응답할 참관 요청이 없습니다");
      if (kind === "witness-decline") {
        return res.json(store.addMessage({ from: me.identity, to: reqMsg.from, kind, payload: { reason: String(payload.reason || "") }, replyTo }));
      }
      const r = reqMsg.payload;
      const info = await chain.inspectVc(payload.credentialVc);
      if (!info.ok) return fail(res, 400, `참관인 자격이 유효하지 않습니다 (${info.status})`);
      if (info.cred.subject !== me.identity || info.cred.caseId !== r.caseId || info.cred.role !== E.ROLE.WITNESS) {
        return fail(res, 400, "이 사건의 본인 참관인 자격이 아닙니다");
      }
      const acq = { fileHash: r.fileHash, caseId: r.caseId, collector: r.collector, acquiredAt: BigInt(r.acquiredAt) };
      const signer = ethers.verifyTypedData(chain.DOMAIN712, E.ACQUISITION_TYPES, acq, payload.signature);
      if (!(await chain.evidentia.isSigner(me.identity, signer))) return fail(res, 400, "참관 서명의 키가 참관인 DID의 키가 아닙니다");
      const m = store.addMessage({
        from: me.identity,
        to: reqMsg.from,
        kind,
        replyTo,
        payload: { request: r, witness: me.identity, signature: payload.signature, credentialVc: payload.credentialVc },
      });
      return res.json(m);
    }

    return fail(res, 400, "알 수 없는 메시지 종류입니다");
  } catch (e) {
    return fail(res, 400, e.message);
  }
});

/// 발급 기관이 보낸 자격과 현재 상태
api.get("/issued", async (req, res) => {
  if (!req.ctx.issuer) return fail(res, 403, "발급 기관이 아닙니다");
  const sent = store.outbox(req.ctx.identity).filter((m) => m.kind === "credential");
  const out = [];
  for (const m of sent) {
    const info = await chain.inspectVc(m.payload.vc);
    out.push({ messageId: m.id, sentAt: m.createdAt, readAt: m.readAt, vc: m.payload.vc, status: info.status });
  }
  res.json(out);
});

app.use("/api", api);

app.use((err, req, res, next) => {
  log("오류", req.method, req.path, err.message);
  fail(res, 500, "게이트웨이 내부 오류");
});

app.listen(C.PORT, "127.0.0.1", () => {
  log(`${C.PUBLIC_ORIGIN} 시작`);
  log(`노드 ${C.NODE_RPC} · Evidentia ${C.EVIDENTIA_ADDRESS} · DID 레지스트리 ${C.REGISTRY_ADDRESS}`);
  log(`MetaMask RPC: ${C.PUBLIC_ORIGIN}/rpc (허용 메서드 ${ALLOWED_METHODS.length}개)`);
});
