// 신청·승인 (/api 아래, 로그인 필요). 역할이 없는 DID도 신청할 수 있다
//   GET  /api/applications              { mine: 내 신청, toReview: 내가 검토할 신청 }
//   POST /api/applications              kind: issuer(기관 등록 → 운영자) | credential(자격 → 발급 기관)
//   POST /api/applications/:id/withdraw 신청자가 대기 중인 신청을 철회
//   POST /api/applications/:id/reject   검토자가 사유를 적어 거절
// 수락:
//   - 기관 신청: 운영자가 registerIssuer를 실행한다. 체인에 등록되면 승인으로 본다(읽을 때 체인에서 확인)
//   - 자격 신청: 발급 기관이 VC를 보낼 때 applicationId를 함께 보낸다(routes/messages.js)
import express from "express";
import * as C from "../lib/config.js";
import * as chain from "../lib/chain.js";
import * as store from "../lib/store.js";
import { fail, log } from "../lib/http.js";

const { E } = chain;
const router = express.Router();
const ROLES = ["handler", "witness", "viewer"];
const MAX_PENDING = 5;

const text = (v, max) => (typeof v === "string" ? v.trim() : "").slice(0, max + 1);

// 블록 시각과 게이트웨이 시계의 차이를 이만큼 허용한다
const CLOCK_SKEW_MS = 30_000;

/// 기관 신청은 체인에서 승인 여부를 정한다: 신청한 뒤에 등록(또는 재등록)되어 지금 활성이면 승인
async function sync(a) {
  if (a.kind === "issuer" && a.status === "pending") {
    const info = await chain.issuerInfo(a.applicant);
    if (info?.registered && info.active && info.registeredAt * 1000 >= Date.parse(a.createdAt) - CLOCK_SKEW_MS) {
      store.decideApplication(a.id, { status: "approved", decidedBy: null, result: { name: info.name, roles: info.roles, registeredAt: info.registeredAt, reinstated: info.reinstatedAt > 0 } });
    }
  }
  return a;
}

const view = (a) => ({ ...a, applicantDid: chain.didOf(a.applicant), reviewerDid: a.reviewer ? chain.didOf(a.reviewer) : null });

async function listFor(pred) {
  const list = store.listApplications(pred);
  for (const a of list) await sync(a);
  return list.map(view).reverse();
}

router.get("/applications", async (req, res) => {
  const me = req.ctx;
  const mine = await listFor((a) => a.applicant === me.identity);
  const toReview = await listFor(
    (a) => (a.kind === "issuer" && me.operator) || (a.kind === "credential" && me.issuer?.active && a.reviewer === me.identity),
  );
  res.json({ mine, toReview });
});

router.post("/applications", express.json({ limit: "64kb" }), async (req, res) => {
  const me = req.ctx;
  const { kind, payload = {} } = req.body || {};
  const pending = store.listApplications((a) => a.applicant === me.identity && a.status === "pending");
  if (pending.length >= MAX_PENDING) return fail(res, 409, `대기 중인 신청이 ${MAX_PENDING}개를 넘을 수 없습니다. 처리되거나 철회한 뒤 다시 신청하세요`);
  try {
    if (kind === "issuer") {
      const name = text(payload.name, 100);
      const contact = text(payload.contact, 200);
      const reason = text(payload.reason, 1000);
      const roles = [...new Set(Array.isArray(payload.roles) ? payload.roles : [])];
      if (me.issuer?.active) return fail(res, 400, "이미 활성 발급 기관입니다");
      if (!name || name.length > 100) return fail(res, 400, "기관 이름을 100자 이내로 적으세요");
      if (!roles.length || roles.some((r) => !ROLES.includes(r))) return fail(res, 400, "원하는 역할을 하나 이상 고르세요");
      if (!contact || contact.length > 200) return fail(res, 400, "연락처를 200자 이내로 적으세요");
      if (!reason || reason.length > 1000) return fail(res, 400, "신청 사유를 1000자 이내로 적으세요");
      if (pending.some((a) => a.kind === "issuer")) return fail(res, 409, "이미 대기 중인 기관 등록 신청이 있습니다");
      const a = store.addApplication({ kind, applicant: me.identity, payload: { name, roles, contact, reason, reapply: Boolean(me.issuer) } });
      log("기관 등록 신청", me.did, name);
      return res.json(view(a));
    }

    if (kind === "credential") {
      const target = E.parseDid(String(payload.issuerDid || ""));
      if (target.chainId !== BigInt(C.CHAIN_ID)) return fail(res, 400, "다른 체인의 DID입니다");
      const issuer = await chain.issuerInfo(target.address);
      if (!issuer?.registered || !issuer.active) return fail(res, 400, "활성 발급 기관이 아닙니다");
      if (target.address === me.identity) return fail(res, 400, "자기 기관에 자격을 신청할 수 없습니다");
      const role = String(payload.role || "");
      if (!issuer.roles.includes(role)) return fail(res, 400, "이 기관이 발급할 수 없는 역할입니다");
      const caseName = text(payload.caseName, 200);
      const applicantName = text(payload.applicantName, 100);
      const reason = text(payload.reason, 1000);
      if (!caseName || caseName.length > 200) return fail(res, 400, "사건 이름을 200자 이내로 적으세요");
      if (!applicantName || applicantName.length > 100) return fail(res, 400, "이름·소속을 100자 이내로 적으세요");
      if (!reason || reason.length > 1000) return fail(res, 400, "신청 사유를 1000자 이내로 적으세요");
      let validUntil = null;
      if (payload.validUntil) {
        const t = Date.parse(payload.validUntil);
        if (Number.isNaN(t) || t <= Date.now()) return fail(res, 400, "희망 종료일은 지금보다 뒤여야 합니다");
        validUntil = new Date(t).toISOString();
      }
      const caseId = E.caseIdOf(caseName);
      const dup = pending.some((a) => a.kind === "credential" && a.reviewer === target.address && a.payload.caseId === caseId && a.payload.role === role);
      if (dup) return fail(res, 409, "같은 기관·사건·역할로 대기 중인 신청이 있습니다");
      const a = store.addApplication({
        kind,
        applicant: me.identity,
        reviewer: target.address,
        payload: { issuerName: issuer.name, role, caseName, caseId, validUntil, applicantName, reason },
      });
      log("자격 신청", me.did, "→", issuer.name, role, caseName);
      return res.json(view(a));
    }

    return fail(res, 400, "알 수 없는 신청 종류입니다");
  } catch (e) {
    return fail(res, 400, e.message);
  }
});

router.post("/applications/:id/withdraw", async (req, res) => {
  const a = store.getApplication(req.params.id);
  if (!a || a.applicant !== req.ctx.identity) return fail(res, 404, "신청이 없습니다");
  await sync(a);
  if (a.status !== "pending") return fail(res, 409, "이미 처리된 신청입니다");
  res.json(view(store.decideApplication(a.id, { status: "withdrawn", decidedBy: req.ctx.identity })));
});

router.post("/applications/:id/reject", express.json({ limit: "16kb" }), async (req, res) => {
  const me = req.ctx;
  const a = store.getApplication(req.params.id);
  const canReview = a && ((a.kind === "issuer" && me.operator) || (a.kind === "credential" && me.issuer?.active && a.reviewer === me.identity));
  if (!canReview) return fail(res, 404, "검토할 신청이 없습니다");
  await sync(a);
  if (a.status !== "pending") return fail(res, 409, "이미 처리된 신청입니다");
  const reason = text(req.body?.reason, 500);
  if (!reason || reason.length > 500) return fail(res, 400, "거절 사유를 500자 이내로 적으세요");
  log("신청 거절", a.kind, chain.didOf(a.applicant), "by", me.did);
  res.json(view(store.decideApplication(a.id, { status: "rejected", decidedBy: me.identity, reason })));
});

export default router;
