// 로그인 nonce, 세션, 요청마다 체인에서 다시 확인하는 역할·자격(context)
import crypto from "node:crypto";
import * as C from "./config.js";
import * as chain from "./chain.js";
import { fail } from "./http.js";

const { E } = chain;
const nonces = new Map(); // nonce -> 만료 시각 (한 번 쓰면 지운다)
const sessions = new Map(); // token -> { identity, signer, vcs, exp }
const contexts = new Map(); // token -> { at, ctx } (짧게 캐시)

export function issueNonce() {
  const nonce = crypto.randomBytes(16).toString("hex");
  nonces.set(nonce, Date.now() + C.NONCE_TTL_MS);
  return nonce;
}

/// nonce는 한 번만 쓸 수 있다. 유효했으면 true
export function consumeNonce(nonce) {
  const exp = nonces.get(nonce);
  nonces.delete(nonce);
  return Boolean(exp && exp >= Date.now());
}

export function createSession({ identity, signer, vcs }) {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { identity, signer, vcs, exp: Date.now() + C.SESSION_TTL_MS });
  return token;
}

export function endSession(token) {
  sessions.delete(token);
  contexts.delete(token);
}

export const bearer = (req) => (req.headers.authorization || "").replace(/^Bearer /, "");

/// 요청마다 체인에서 다시 확인한 역할과 자격 (키 교체, 폐기, 기관 해제가 바로 반영된다)
export async function context(token) {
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

/// 응답에 내보낼 세션 정보 (토큰과 VC 원문은 뺀다)
export function summary(ctx) {
  const { token, vcs, ...rest } = ctx;
  return rest;
}

/// 로그인 필요 미들웨어. req.ctx에 context를 넣는다
export async function auth(req, res, next) {
  try {
    const ctx = await context(bearer(req));
    if (!ctx) return fail(res, 401, "로그인이 필요합니다 (세션 만료 또는 DID 키 변경)");
    req.ctx = ctx;
    next();
  } catch (e) {
    next(e);
  }
}

export const casesOf = (ctx) => new Set(ctx.credentials.filter((c) => c.valid).map((c) => c.caseId));
export const canSeeCase = (ctx, caseId) => ctx.operator || casesOf(ctx).has(caseId);
export const validCred = (ctx, caseId, role) => ctx.credentials.find((c) => c.valid && c.caseId === caseId && c.role === role);
