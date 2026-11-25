// 요청함 (/api 아래, 로그인 필요): 자격 전달, 참관 서명 요청·응답·거절
//   GET  /api/messages            받은·보낸 메시지
//   POST /api/messages            kind: credential(applicationId를 주면 자격 신청 승인) | witness-request | witness-response | witness-decline
//   POST /api/messages/:id/read   읽음 표시
import express from "express";
import { ethers } from "ethers";
import * as C from "../lib/config.js";
import * as chain from "../lib/chain.js";
import * as store from "../lib/store.js";
import { fail, log, isBytes32 } from "../lib/http.js";
import { validCred } from "../lib/session.js";

const { E } = chain;
const router = express.Router();

router.get("/messages", (req, res) => {
  res.json({ inbox: store.inbox(req.ctx.identity), outbox: store.outbox(req.ctx.identity) });
});

router.post("/messages/:id/read", (req, res) => {
  const m = store.getMessage(req.params.id);
  if (!m || m.to !== req.ctx.identity) return fail(res, 404, "메시지가 없습니다");
  res.json(store.markRead(m.id));
});

/// 발급 기관이 자격을 소유자에게 전달한다
async function sendCredential(me, payload, res) {
  if (!me.issuer?.active) return fail(res, 403, "발급 기관만 자격을 보낼 수 있습니다");
  const info = await chain.inspectVc(payload.vc);
  if (!info.cred) return fail(res, 400, `자격 형식 오류: ${info.reason}`);
  if (info.cred.issuer !== me.identity) return fail(res, 403, "다른 기관이 발급한 자격은 보낼 수 없습니다");
  if (!info.ok) return fail(res, 400, `유효하지 않은 자격입니다 (${info.status})`);
  // 자격 신청에 대한 발급이면 신청 내용과 같은지 확인하고 신청을 승인으로 닫는다
  let application = null;
  if (payload.applicationId) {
    application = store.getApplication(payload.applicationId);
    if (!application || application.kind !== "credential" || application.reviewer !== me.identity) return fail(res, 404, "검토할 자격 신청이 없습니다");
    if (application.status !== "pending") return fail(res, 409, "이미 처리된 신청입니다");
    const p = application.payload;
    if (info.cred.subject !== application.applicant || info.cred.caseId !== p.caseId || info.cred.role !== E.ROLE_BY_NAME[p.role]) {
      return fail(res, 400, "자격의 소유자·사건·역할이 신청 내용과 다릅니다");
    }
  }
  store.rememberCaseName(info.cred.caseId, info.caseName);
  const m = store.addMessage({ from: me.identity, to: info.cred.subject, kind: "credential", payload: { vc: payload.vc } });
  if (application) {
    store.decideApplication(application.id, { status: "approved", decidedBy: me.identity, result: { vcId: payload.vc.id, messageId: m.id, validUntil: payload.vc.validUntil } });
  }
  log("자격 전달", me.did, "→", chain.didOf(info.cred.subject), application ? "(신청 승인)" : "");
  return res.json(m);
}

/// 등록자가 참관인에게 참관 서명을 요청한다
function requestWitness(me, payload, res) {
  const { caseId, caseName, fileHash, acquiredAt, tool, target, fileName } = payload;
  const witness = E.parseDid(payload.witnessDid);
  if (witness.chainId !== BigInt(C.CHAIN_ID)) return fail(res, 400, "다른 체인의 DID입니다");
  if (!isBytes32(caseId) || !isBytes32(fileHash)) return fail(res, 400, "사건 ID나 파일 해시 형식이 아닙니다");
  if (caseName && E.caseIdOf(caseName) !== caseId) return fail(res, 400, "사건 이름과 사건 ID가 맞지 않습니다");
  if (!validCred(me, caseId, "handler")) return fail(res, 403, "이 사건의 취급자 자격이 없습니다");
  if (witness.address === me.identity) return fail(res, 400, "본인에게 참관을 요청할 수 없습니다");
  const request = { caseId, caseName, fileHash, collector: me.identity, acquiredAt: String(acquiredAt), tool, target, fileName };
  return res.json(store.addMessage({ from: me.identity, to: witness.address, kind: "witness-request", payload: request }));
}

/// 참관인이 요청에 서명해 응답하거나 거절한다
async function answerWitness(me, kind, payload, replyTo, res) {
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
  return res.json(
    store.addMessage({
      from: me.identity,
      to: reqMsg.from,
      kind,
      replyTo,
      payload: { request: r, witness: me.identity, signature: payload.signature, credentialVc: payload.credentialVc },
    }),
  );
}

router.post("/messages", express.json({ limit: "512kb" }), async (req, res) => {
  const { kind, payload = {}, replyTo } = req.body || {};
  try {
    if (kind === "credential") return await sendCredential(req.ctx, payload, res);
    if (kind === "witness-request") return requestWitness(req.ctx, payload, res);
    if (kind === "witness-response" || kind === "witness-decline") return await answerWitness(req.ctx, kind, payload, replyTo, res);
    return fail(res, 400, "알 수 없는 메시지 종류입니다");
  } catch (e) {
    return fail(res, 400, e.message);
  }
});

export default router;
