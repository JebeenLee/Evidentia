// 신원과 발급 기관 (/api 아래, 로그인 필요)
//   GET /api/me             내 DID 문서, 역할, 자격
//   GET /api/resolve/:did   DID 문서 해석
//   GET /api/issuers        발급 기관 목록
//   GET /api/issued         (발급 기관) 내가 보낸 자격과 현재 상태
import express from "express";
import * as C from "../lib/config.js";
import * as chain from "../lib/chain.js";
import * as store from "../lib/store.js";
import { fail } from "../lib/http.js";
import { summary } from "../lib/session.js";

const { E } = chain;
const router = express.Router();

router.get("/me", async (req, res) => {
  const { didDocument } = await chain.resolveDid(req.ctx.identity);
  res.json({ ...summary(req.ctx), didDocument });
});

router.get("/resolve/:did", async (req, res) => {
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

router.get("/issuers", async (req, res) => {
  res.json(await chain.listIssuers());
});

router.get("/issued", async (req, res) => {
  if (!req.ctx.issuer) return fail(res, 403, "발급 기관이 아닙니다");
  const sent = store.outbox(req.ctx.identity).filter((m) => m.kind === "credential");
  const out = [];
  for (const m of sent) {
    const info = await chain.inspectVc(m.payload.vc);
    out.push({ messageId: m.id, sentAt: m.createdAt, readAt: m.readAt, vc: m.payload.vc, status: info.status });
  }
  res.json(out);
});

export default router;
