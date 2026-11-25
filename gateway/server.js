// Evidentia 게이트웨이: 라우터를 조립하고 서버를 띄운다
// - routes/rpc.js       RPC 방화벽 /rpc (MetaMask용), /health
// - routes/auth.js      DID 로그인 /auth (ERC-4361 서명 + 자격 제시 = VP)
// - routes/identity.js  /api/me, /api/resolve/:did, /api/issuers, /api/issued
// - routes/cases.js     /api/cases, /api/cases/:caseId/evidence, /api/evidence/:id, /api/my-evidence
// - routes/messages.js  /api/messages (자격 전달, 참관 서명 요청·응답)
// - routes/applications.js  /api/applications (기관 등록 신청, 자격 신청, 거절·철회)
// 서버에는 개인키가 없고 체인에 쓰지 않는다.
import express from "express";
import * as C from "./lib/config.js";
import { ALLOWED_METHODS } from "./lib/rpc-firewall.js";
import { log, fail, rateLimit, webCors, securityHeaders } from "./lib/http.js";
import { auth } from "./lib/session.js";
import rpcRoutes from "./routes/rpc.js";
import authRoutes from "./routes/auth.js";
import identityRoutes from "./routes/identity.js";
import caseRoutes from "./routes/cases.js";
import messageRoutes from "./routes/messages.js";
import applicationRoutes from "./routes/applications.js";

const app = express();
app.disable("x-powered-by");
app.use(securityHeaders);

app.use(rpcRoutes);

app.use(["/auth", "/api"], webCors);
app.use("/auth", authRoutes);

const api = express.Router();
api.use(rateLimit(600), auth);
api.use(identityRoutes);
api.use(caseRoutes);
api.use(messageRoutes);
api.use(applicationRoutes);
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
