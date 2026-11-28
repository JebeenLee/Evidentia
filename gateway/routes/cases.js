// 사건과 증거 조회 (/api 아래, 로그인 필요). 유효한 자격이 있는 사건만 보여준다 (운영자는 전체)
//   GET /api/cases                    내가 볼 수 있는 사건
//   GET /api/cases/:caseId/evidence   사건의 증거 목록
//   GET /api/evidence/:id             증거 상태와 이력 (권한이 없으면 404)
//   GET /api/evidence/:id/verify      기관 노드 4개에 직접 물어 기록이 같은지 비교 (권한은 위와 같음)
//   GET /api/tx/:hash                 거래 해시 → 그 거래가 남긴 증거 기록의 증거 ID (볼 권한이 있을 때만)
//   GET /api/my-evidence              내가 보관 중이거나 인계 요청을 받은 증거
import express from "express";
import * as chain from "../lib/chain.js";
import * as store from "../lib/store.js";
import { fail, isBytes32 } from "../lib/http.js";
import { casesOf, canSeeCase } from "../lib/session.js";

const router = express.Router();

router.get("/cases", async (req, res) => {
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

router.get("/cases/:caseId/evidence", async (req, res) => {
  const { caseId } = req.params;
  if (!isBytes32(caseId)) return fail(res, 400, "사건 ID 형식이 아닙니다");
  if (!canSeeCase(req.ctx, caseId)) return fail(res, 403, "이 사건의 자격이 없습니다");
  res.json({ caseId, name: store.caseName(caseId), evidence: await chain.caseEvidence(caseId) });
});

/// 볼 수 있는 증거면 상태를, 아니면 null (권한이 없으면 있는지 없는지도 알려주지 않는다)
async function visibleEvidence(req, id) {
  const state = await chain.evidenceState(id);
  const involved = state && (state.custodian === req.ctx.identity || state.pendingTo === req.ctx.identity);
  return state && (canSeeCase(req.ctx, state.caseId) || involved) ? state : null;
}

router.get("/evidence/:id", async (req, res) => {
  const { id } = req.params;
  if (!isBytes32(id)) return fail(res, 400, "증거 ID 형식이 아닙니다");
  const state = await visibleEvidence(req, id);
  if (!state) return fail(res, 404, "증거가 없거나 볼 권한이 없습니다");
  res.json({ state: { ...state, caseName: store.caseName(state.caseId) }, history: await chain.readHistory(id) });
});

router.get("/evidence/:id/verify", async (req, res) => {
  const { id } = req.params;
  if (!isBytes32(id)) return fail(res, 400, "증거 ID 형식이 아닙니다");
  if (!(await visibleEvidence(req, id))) return fail(res, 404, "증거가 없거나 볼 권한이 없습니다");
  res.json(await chain.verifyAcrossNodes(id));
});

router.get("/tx/:hash", async (req, res) => {
  const { hash } = req.params;
  if (!isBytes32(hash)) return fail(res, 400, "거래 해시 형식이 아닙니다");
  const found = await chain.evidenceOfTx(hash);
  if (!found || !(await visibleEvidence(req, found.id))) return fail(res, 404, "증거가 없거나 볼 권한이 없습니다");
  res.json({ evidenceId: found.id, event: found.event, blockNumber: found.blockNumber });
});

router.get("/my-evidence", async (req, res) => {
  const { held, incoming } = await chain.evidenceFor(req.ctx.identity);
  const named = (list) => list.map((s) => ({ ...s, caseName: store.caseName(s.caseId) }));
  res.json({ held: named(held), incoming: named(incoming) });
});

export default router;
