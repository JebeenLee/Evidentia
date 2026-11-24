// DID 로그인 (/auth 아래에 붙는다)
//   GET  /auth/challenge   로그인 메시지 재료와 nonce
//   POST /auth/login       ERC-4361 서명 + 제시한 VC 확인 → 세션 토큰
//   POST /auth/logout
import express from "express";
import { ethers } from "ethers";
import * as C from "../lib/config.js";
import * as chain from "../lib/chain.js";
import * as store from "../lib/store.js";
import { parseMessage } from "../lib/siwe.js";
import { fail, log, rateLimit } from "../lib/http.js";
import { issueNonce, consumeNonce, createSession, endSession, context, summary, bearer } from "../lib/session.js";

const { E } = chain;
const router = express.Router();

router.get("/challenge", rateLimit(60), (req, res) => {
  const nonce = issueNonce();
  res.json({
    domain: C.DOMAIN,
    uri: C.PUBLIC_ORIGIN,
    chainId: C.CHAIN_ID,
    nonce,
    issuedAt: new Date().toISOString(),
    expirationTime: new Date(Date.now() + C.NONCE_TTL_MS).toISOString(),
    statement: "Evidentia에 DID로 로그인하고, 아래 자격을 제시합니다.",
  });
});

router.post("/login", rateLimit(60), express.json({ limit: "512kb" }), async (req, res) => {
  const { message, signature, credentials = [] } = req.body || {};
  try {
    const m = parseMessage(message);
    if (m.domain !== C.DOMAIN || m.uri !== C.PUBLIC_ORIGIN) return fail(res, 401, "다른 서비스용 로그인 메시지입니다");
    if (m.version !== "1" || Number(m.chainId) !== C.CHAIN_ID) return fail(res, 401, "버전 또는 체인 ID가 다릅니다");
    if (!consumeNonce(m.nonce)) return fail(res, 401, "nonce가 없거나 이미 사용·만료되었습니다");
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

    const token = createSession({ identity, signer, vcs });
    const ctx = await context(token);
    log("로그인", chain.didOf(identity), `키 ${signer}`, `역할 ${ctx.roles.join(",") || "없음"}`);
    res.json({ token, expiresInSec: C.SESSION_TTL_MS / 1000, me: summary(ctx) });
  } catch (e) {
    fail(res, 401, `로그인 실패: ${e.message}`);
  }
});

router.post("/logout", (req, res) => {
  endSession(bearer(req));
  res.json({ ok: true });
});

export default router;
