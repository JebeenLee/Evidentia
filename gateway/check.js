// 게이트웨이 확인 스크립트 (B단계 완료 기준). 게이트웨이와 Besu가 떠 있어야 한다.
// 시연 계정과 겹치지 않도록 새 지갑을 만들어 운영자 키로 잔액을 보내고, 확인용 발급 기관·사건을 따로 만든다.
// 이 스크립트는 개발 도구라서 루트 .env의 운영자 키를 읽는다 (게이트웨이 서버는 읽지 않는다).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { ethers } from "ethers";
import { formatMessage } from "./lib/siwe.js";
import * as C from "./lib/config.js";

const require = createRequire(import.meta.url);
const E = require("../scripts/lib/evidentia.js");
const GW = process.env.GATEWAY_URL || C.PUBLIC_ORIGIN;

const env = Object.fromEntries(
  fs.readFileSync(path.join(C.ROOT, ".env"), "utf8").split("\n").map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l.trim())).filter(Boolean).map((m) => [m[1], m[2]]),
);
const node = new ethers.JsonRpcProvider(C.NODE_RPC, C.CHAIN_ID, { staticNetwork: true });
const viaGateway = new ethers.JsonRpcProvider(`${GW}/rpc`, C.CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 });
const operator = new ethers.Wallet(env.DEMO_OPERATOR_KEY, node);
const evAbi = C.EVIDENTIA_ABI;
const regAbi = C.REGISTRY_ABI;
const ev = new ethers.Contract(C.EVIDENTIA_ADDRESS, evAbi, operator);
const dom = E.domain(C.CHAIN_ID, C.EVIDENTIA_ADDRESS);

let pass = 0;
let failCount = 0;
function check(label, cond, detail = "") {
  if (cond) pass += 1;
  else failCount += 1;
  console.log(`${cond ? "✔" : "✘"} ${label}${detail ? `  (${detail})` : ""}`);
}

async function rpc(body, origin) {
  const r = await fetch(`${GW}/rpc`, { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
  return r.json();
}

async function api(token, method, p, body, extraHeaders = {}) {
  const r = await fetch(`${GW}${p}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await r.json();
  } catch {}
  return { status: r.status, body: json };
}

async function login(key, { identity, vcs = [], tamper } = {}) {
  const ch = (await api(null, "GET", "/auth/challenge")).body;
  const resources = [...(identity ? [E.didOf(C.CHAIN_ID, identity)] : []), ...vcs.map((v) => v.id)];
  const fields = { ...ch, address: key.address, resources };
  if (tamper) tamper(fields);
  const message = formatMessage(fields);
  const signature = await key.signMessage(message);
  return api(null, "POST", "/auth/login", { message, signature, credentials: tamper?.credentials ?? vcs });
}

async function fund(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const w = ethers.Wallet.createRandom().connect(node);
    await (await operator.sendTransaction({ to: w.address, value: ethers.parseEther("5") })).wait();
    out.push(w);
  }
  return out;
}

async function main() {
  const health = await api(null, "GET", "/health");
  check("게이트웨이 응답", health.status === 200, `Evidentia ${health.body?.evidentia}`);

  // ---------- 1. RPC 방화벽 ----------
  console.log("\n[RPC 방화벽]");
  const cid = await rpc({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] });
  check("eth_chainId 통과", cid.result === "0x4f25", cid.result);
  for (const method of ["eth_getLogs", "eth_call", "eth_getStorageAt", "eth_getTransactionByBlockNumberAndIndex", "eth_newFilter", "debug_traceTransaction", "eth_getBlockReceipts", "admin_peers"]) {
    const r = await rpc({ jsonrpc: "2.0", id: 2, method, params: method === "eth_getLogs" ? [{ fromBlock: "0x0", address: C.EVIDENTIA_ADDRESS }] : [] });
    check(`${method} 거부`, r.error?.code === -32601);
  }
  const blk = await rpc({ jsonrpc: "2.0", id: 3, method: "eth_getBlockByNumber", params: ["latest", true] });
  check("블록 조회는 되지만 트랜잭션 목록은 비어 있음", blk.result?.number && Array.isArray(blk.result.transactions) && blk.result.transactions.length === 0);
  const batch = await rpc([
    { jsonrpc: "2.0", id: 4, method: "eth_blockNumber", params: [] },
    { jsonrpc: "2.0", id: 5, method: "eth_getLogs", params: [{}] },
  ]);
  check("배치 안의 거부 메서드도 거부", batch[0].result && batch[1].error?.code === -32601);

  // 가스 추정·전송으로 상태를 읽어 내는 우회: 받는 주소가 우리 컨트랙트가 아니면 거부
  const readerCode = "0x63" + ethers.id("operator()").slice(2, 10) + "60e01b600052" + "6020600060046000" + "73" + C.EVIDENTIA_ADDRESS.slice(2).toLowerCase() + "5afa50" + "60206000fd";
  const est = await rpc({ jsonrpc: "2.0", id: 6, method: "eth_estimateGas", params: [{ data: readerCode }] });
  check("계약 생성 코드로 가스 추정(상태 읽기 우회)은 거부", est.error?.code === -32602 && !est.error?.data, est.error?.message);
  const estOther = await rpc({ jsonrpc: "2.0", id: 7, method: "eth_estimateGas", params: [{ to: ethers.Wallet.createRandom().address, data: "0x" }] });
  check("다른 주소로 보내는 가스 추정은 거부", estOther.error?.code === -32602);
  const estOk = await rpc({ jsonrpc: "2.0", id: 8, method: "eth_estimateGas", params: [{ to: C.EVIDENTIA_ADDRESS, data: ev.interface.encodeFunctionData("cancelTransfer", [ethers.ZeroHash]) }] });
  check("Evidentia로 보내는 가스 추정은 통과 (되돌림 사유만 받음)", estOk.error?.code !== -32602 && estOk.error?.code !== -32601, estOk.error?.message ?? estOk.result);
  const deployer = ethers.Wallet.createRandom();
  const rawDeploy = await deployer.signTransaction({ chainId: C.CHAIN_ID, nonce: 0, gasLimit: 200000, gasPrice: 0, data: readerCode });
  const dep = await rpc({ jsonrpc: "2.0", id: 9, method: "eth_sendRawTransaction", params: [rawDeploy] });
  check("계약을 배포하는 트랜잭션은 거부", dep.error?.code === -32602, dep.error?.message);
  const rawOther = await deployer.signTransaction({ chainId: C.CHAIN_ID, nonce: 0, gasLimit: 21000, gasPrice: 0, to: ethers.Wallet.createRandom().address });
  check("다른 주소로 보내는 트랜잭션은 거부", (await rpc({ jsonrpc: "2.0", id: 10, method: "eth_sendRawTransaction", params: [rawOther] })).error?.code === -32602);

  // ---------- 준비: 확인용 기관과 사람 ----------
  const [issuerX, issuerY, handler, handler2, witness, viewer, outsider, newKey] = await fund(8);
  const caseName = `게이트웨이-확인-${Date.now()}`;
  const caseId = E.caseIdOf(caseName);
  await (await ev.registerIssuer(issuerX.address, "확인용 업체 X", E.roleMask(1, 2))).wait();
  await (await ev.registerIssuer(issuerY.address, "확인용 수사기관 Y", E.roleMask(1, 2, 3))).wait();
  const now = BigInt((await node.getBlock("latest")).timestamp);
  async function vcFor(issuer, issuerName, subject, role) {
    const cred = { id: E.newCredentialId(), issuer: issuer.address, subject: subject.address, role, caseId, validFrom: now - 60n, validUntil: now + 86400n };
    const signature = await E.signCredential(issuer, dom, cred);
    return { vc: E.toVerifiableCredential({ cred, signature, dom, issuerName, caseName }), cred, signature };
  }
  const hVc = await vcFor(issuerX, "확인용 업체 X", handler, E.ROLE.HANDLER);
  const h2Vc = await vcFor(issuerY, "확인용 수사기관 Y", handler2, E.ROLE.HANDLER);
  const wVc = await vcFor(issuerY, "확인용 수사기관 Y", witness, E.ROLE.WITNESS);
  const vVc = await vcFor(issuerY, "확인용 수사기관 Y", viewer, E.ROLE.VIEWER);

  // ---------- 2. 게이트웨이 RPC로 실제 기록 ----------
  console.log("\n[게이트웨이 RPC로 트랜잭션]");
  const handlerGw = handler.connect(viaGateway);
  const evGw = new ethers.Contract(C.EVIDENTIA_ADDRESS, evAbi, handlerGw);
  const file = ethers.randomBytes(2048);
  const fileHash = E.fileHash(file);
  try {
    await evGw.registerEvidence.estimateGas(fileHash, now - 10n, "t", "s", h2Vc.cred, h2Vc.signature, E.EMPTY_WITNESS);
    check("게이트웨이 RPC로도 되돌림 사유를 받음", false, "거부되어야 하는데 통과");
  } catch (e) {
    const name = ev.interface.parseError(e.data ?? e.info?.error?.data)?.name;
    check("게이트웨이 RPC로도 되돌림 사유를 받음 (남의 자격 → NotCredentialHolder)", name === "NotCredentialHolder", name);
  }
  const rc = await (await evGw.registerEvidence(fileHash, now - 10n, "FTK", "server", hVc.cred, hVc.signature, E.EMPTY_WITNESS)).wait();
  check("게이트웨이 RPC로 등록 트랜잭션 전송·확인", rc.status === 1, `블록 ${rc.blockNumber}`);
  const id = await ev.evidenceId(fileHash, caseId);

  // ---------- 3. DID 로그인 ----------
  console.log("\n[DID 로그인]");
  const hLogin = await login(handler, { identity: handler.address, vcs: [hVc.vc] });
  check("취급자: DID + 자격 제시로 로그인", hLogin.status === 200 && hLogin.body.me.roles.includes("handler"), hLogin.body?.me?.roles?.join(","));
  const hToken = hLogin.body?.token;

  const wrongDomain = await login(outsider, { tamper: (f) => (f.domain = "evil.example") });
  check("다른 서비스용 메시지는 401", wrongDomain.status === 401, wrongDomain.body?.error);

  {
    const ch = (await api(null, "GET", "/auth/challenge")).body;
    const message = formatMessage({ ...ch, address: outsider.address });
    const signature = await outsider.signMessage(message);
    const first = await api(null, "POST", "/auth/login", { message, signature, credentials: [] });
    const again = await api(null, "POST", "/auth/login", { message, signature, credentials: [] });
    check("자격 없는 사람도 로그인은 되지만 역할 없음", first.status === 200 && first.body.me.roles.length === 0);
    check("nonce 재사용은 401", again.status === 401, again.body?.error);
  }

  {
    const ch = (await api(null, "GET", "/auth/challenge")).body;
    const message = formatMessage({ ...ch, address: handler.address, resources: [E.didOf(C.CHAIN_ID, handler.address)] });
    const signature = await handler.signMessage(message);
    const r = await api(null, "POST", "/auth/login", { message, signature, credentials: [hVc.vc] });
    check("서명한 자격 목록과 다른 자격을 내면 401", r.status === 401, r.body?.error);
  }

  const stolen = await login(outsider, { identity: outsider.address, vcs: [hVc.vc] });
  check("남의 자격을 제시하면 401", stolen.status === 401, stolen.body?.error);

  const impostor = await login(outsider, { identity: handler.address, vcs: [] });
  check("남의 DID로 로그인하면 401 (DID 문서의 인증 키가 아님)", impostor.status === 401, impostor.body?.error);

  // ---------- 4. 사건별 조회 권한 ----------
  console.log("\n[사건별 조회 권한]");
  const oToken = (await login(outsider)).body.token;
  const hCases = await api(hToken, "GET", "/api/cases");
  check("취급자: 자기 사건이 목록에 보임", hCases.body?.some((c) => c.caseId === caseId && c.name === caseName));
  const hEv = await api(hToken, "GET", `/api/evidence/${id}`);
  check("취급자: 증거 상태와 이력 조회", hEv.status === 200 && hEv.body.history.length === 1 && hEv.body.state.custodian === handler.address);
  const hv = await api(hToken, "GET", `/api/evidence/${id}/verify`);
  check("기록 확인: 기관 노드 4개가 모두 응답하고 기록이 같음", hv.status === 200 && hv.body.total === 4 && hv.body.allAgree === true, `${hv.body?.agreeing}/${hv.body?.total}`);
  check(
    "기록 확인: 노드가 돌려준 기록(거래 해시)이 이력과 같음",
    hv.body?.record?.length === hEv.body.history.length && hv.body.record.every((e, i) => e.txHash === hEv.body.history[i].txHash && /^0x[0-9a-f]{64}$/.test(e.blockHash)),
  );
  const oCases = await api(oToken, "GET", "/api/cases");
  check("자격 없는 사람: 사건 목록이 비어 있음", oCases.status === 200 && oCases.body.length === 0);
  const oEv = await api(oToken, "GET", `/api/evidence/${id}`);
  check("자격 없는 사람: 증거 조회는 404 (있는지도 알려주지 않음)", oEv.status === 404);
  check("자격 없는 사람: 기록 확인도 404", (await api(oToken, "GET", `/api/evidence/${id}/verify`)).status === 404);
  const byTx = await api(hToken, "GET", `/api/tx/${rc.hash}`);
  check("거래 해시로 증거 찾기: 등록 거래 → 증거 ID", byTx.status === 200 && byTx.body.evidenceId === id && byTx.body.event === "EvidenceRegistered", byTx.body?.error);
  check("거래 해시로 증거 찾기: 자격 없는 사람은 404", (await api(oToken, "GET", `/api/tx/${rc.hash}`)).status === 404);
  check("거래 해시로 증거 찾기: 없는 거래는 404", (await api(hToken, "GET", `/api/tx/${ethers.hexlify(ethers.randomBytes(32))}`)).status === 404);
  const oCase = await api(oToken, "GET", `/api/cases/${caseId}/evidence`);
  check("자격 없는 사람: 사건 증거 목록은 403", oCase.status === 403);
  const noToken = await api(null, "GET", `/api/cases`);
  check("로그인 없이 조회하면 401", noToken.status === 401);

  const vLogin = await login(viewer, { identity: viewer.address, vcs: [vVc.vc] });
  const vToken = vLogin.body?.token;
  check("조회자 자격으로 로그인, 역할 viewer", vLogin.body?.me?.roles?.includes("viewer"));
  check("조회자: 사건 증거 조회", (await api(vToken, "GET", `/api/cases/${caseId}/evidence`)).body?.evidence?.length === 1);
  await (await new ethers.Contract(C.EVIDENTIA_ADDRESS, evAbi, issuerY).revokeCredential(vVc.cred)).wait();
  await new Promise((r) => setTimeout(r, 3100));
  const afterRevoke = await api(vToken, "GET", `/api/cases/${caseId}/evidence`);
  check("조회자 자격을 폐기하면 같은 세션에서 바로 403", afterRevoke.status === 403);

  const opToken = (await login(operator)).body.token;
  const opCases = await api(opToken, "GET", "/api/cases");
  check("운영자: 자격 없이도 모든 사건이 보임", opCases.body?.some((c) => c.caseId === caseId));

  const evil = await api(hToken, "GET", "/api/cases", null, { origin: "https://evil.example" });
  check("허용되지 않은 출처(브라우저)에서 /api 호출은 403", evil.status === 403);

  // ---------- 5. 요청함: 자격 전달, 참관 요청·응답 ----------
  console.log("\n[요청함]");
  const yToken = (await login(issuerY)).body.token;
  const send = await api(yToken, "POST", "/api/messages", { kind: "credential", payload: { vc: h2Vc.vc } });
  check("발급 기관이 소유자에게 자격 전달", send.status === 200 && send.body.to === handler2.address);
  const forged = await api(hToken, "POST", "/api/messages", { kind: "credential", payload: { vc: h2Vc.vc } });
  check("발급 기관이 아닌 사람의 자격 전달은 403", forged.status === 403);
  const h2Token = (await login(handler2)).body.token;
  const h2Inbox = await api(h2Token, "GET", "/api/messages");
  check("받는 사람의 요청함에 자격이 도착", h2Inbox.body?.inbox?.some((m) => m.kind === "credential" && m.payload.vc.id === h2Vc.vc.id));
  check("남의 요청함은 보이지 않음", (await api(oToken, "GET", "/api/messages")).body.inbox.length === 0);
  const issued = await api(yToken, "GET", "/api/issued");
  check("발급 기관: 보낸 자격과 상태 목록", issued.body?.some((x) => x.vc.id === h2Vc.vc.id && x.status === "Valid"));

  const file2 = ethers.randomBytes(512);
  const acquiredAt = now - 5n;
  const wreq = await api(hToken, "POST", "/api/messages", {
    kind: "witness-request",
    payload: { caseId, caseName, fileHash: E.fileHash(file2), acquiredAt: acquiredAt.toString(), tool: "t", target: "s", witnessDid: E.didOf(C.CHAIN_ID, witness.address) },
  });
  check("취급자가 참관인에게 참관 요청", wreq.status === 200);
  const wToken = (await login(witness, { identity: witness.address, vcs: [wVc.vc] })).body.token;
  const acq = { fileHash: E.fileHash(file2), caseId, collector: handler.address, acquiredAt };
  const badSig = await E.signAcquisition(outsider, dom, acq);
  const badResp = await api(wToken, "POST", "/api/messages", { kind: "witness-response", replyTo: wreq.body.id, payload: { signature: badSig, credentialVc: wVc.vc } });
  check("참관인 DID의 키가 아닌 서명은 거부", badResp.status === 400, badResp.body?.error);
  const sig = await E.signAcquisition(witness, dom, acq);
  const resp = await api(wToken, "POST", "/api/messages", { kind: "witness-response", replyTo: wreq.body.id, payload: { signature: sig, credentialVc: wVc.vc } });
  check("참관인이 서명해 응답", resp.status === 200 && resp.body.to === handler.address);
  const back = (await api(hToken, "GET", "/api/messages")).body.inbox.find((m) => m.kind === "witness-response");
  const wArg = { witness: back.payload.witness, signature: back.payload.signature, cred: wVc.cred, credSignature: wVc.signature };
  const rc2 = await (await evGw.registerEvidence(E.fileHash(file2), acquiredAt, "t", "s", hVc.cred, hVc.signature, wArg)).wait();
  check("받은 참관 서명으로 등록 성공", rc2.status === 1);

  // ---------- 6. 신청·승인 ----------
  console.log("\n[신청·승인]");
  async function vcCase(issuer, issuerName, subject, role, cName) {
    const cred = { id: E.newCredentialId(), issuer: issuer.address, subject: subject.address, role, caseId: E.caseIdOf(cName), validFrom: now - 60n, validUntil: now + 86400n };
    const signature = await E.signCredential(issuer, dom, cred);
    return { vc: E.toVerifiableCredential({ cred, signature, dom, issuerName, caseName: cName }), cred, signature };
  }
  const applicant = ethers.Wallet.createRandom();
  const apToken = (await login(applicant)).body.token;
  const xToken = (await login(issuerX)).body.token;
  const appCase = `신청-확인-${Date.now()}`;
  const credApp = (over = {}, token = apToken) =>
    api(token, "POST", "/api/applications", {
      kind: "credential",
      payload: { issuerDid: E.didOf(C.CHAIN_ID, issuerX.address), role: "handler", caseName: appCase, applicantName: "확인용 분석가 (업체 X)", reason: "사건 분석 담당", ...over },
    });
  const a1 = await credApp();
  check("역할 없는 사용자가 발급 기관에 자격 신청", a1.status === 200 && a1.body.status === "pending", a1.body?.error);
  check("같은 기관·사건·역할로 다시 신청하면 409", (await credApp()).status === 409);
  check("기관에 허용되지 않은 역할 신청은 400", (await credApp({ role: "viewer" })).status === 400);
  check("발급 기관이 아닌 DID에 신청하면 400", (await credApp({ issuerDid: E.didOf(C.CHAIN_ID, outsider.address) })).status === 400);
  check("사유 없이 신청하면 400", (await credApp({ role: "witness", reason: "" })).status === 400);
  check("대상 발급 기관의 검토 목록에 보임", (await api(xToken, "GET", "/api/applications")).body?.toReview?.some((a) => a.id === a1.body.id));
  check("다른 발급 기관의 검토 목록에는 없음", !(await api(yToken, "GET", "/api/applications")).body.toReview.some((a) => a.id === a1.body.id));
  check("다른 발급 기관은 거절할 수 없음 (404)", (await api(yToken, "POST", `/api/applications/${a1.body.id}/reject`, { reason: "x" })).status === 404);
  const wrongVc = await vcCase(issuerX, "확인용 업체 X", outsider, E.ROLE.HANDLER, appCase);
  const bad = await api(xToken, "POST", "/api/messages", { kind: "credential", payload: { vc: wrongVc.vc, applicationId: a1.body.id } });
  check("신청자가 아닌 사람의 자격으로는 승인되지 않음 (400)", bad.status === 400, bad.body?.error);
  const goodVc = await vcCase(issuerX, "확인용 업체 X", applicant, E.ROLE.HANDLER, appCase);
  const okSend = await api(xToken, "POST", "/api/messages", { kind: "credential", payload: { vc: goodVc.vc, applicationId: a1.body.id } });
  check("신청 내용대로 발급하면 신청자 요청함으로 전달", okSend.status === 200 && okSend.body.to === applicant.address, okSend.body?.error);
  const mine1 = (await api(apToken, "GET", "/api/applications")).body.mine.find((a) => a.id === a1.body.id);
  check("신청자 화면에서 승인으로 바뀜", mine1?.status === "approved" && mine1.result?.vcId === goodVc.vc.id);
  const again = await api(xToken, "POST", "/api/messages", { kind: "credential", payload: { vc: goodVc.vc, applicationId: a1.body.id } });
  check("이미 승인된 신청으로 다시 발급하면 409", again.status === 409);

  const a2 = await credApp({ role: "witness" });
  check("거절 사유 없이 거절하면 400", (await api(xToken, "POST", `/api/applications/${a2.body.id}/reject`, { reason: "  " })).status === 400);
  const rj = await api(xToken, "POST", `/api/applications/${a2.body.id}/reject`, { reason: "소속을 확인할 수 없음" });
  check("발급 기관이 사유를 적어 거절", rj.status === 200 && rj.body.status === "rejected");
  const mine2 = (await api(apToken, "GET", "/api/applications")).body.mine.find((a) => a.id === a2.body.id);
  check("신청자에게 거절 사유가 보임", mine2?.status === "rejected" && mine2.reason === "소속을 확인할 수 없음");
  const a3 = await credApp({ role: "witness" });
  check("거절된 뒤에는 같은 내용으로 다시 신청 가능", a3.status === 200);
  check("다른 사람은 철회할 수 없음 (404)", (await api(oToken, "POST", `/api/applications/${a3.body.id}/withdraw`)).status === 404);
  const wd = await api(apToken, "POST", `/api/applications/${a3.body.id}/withdraw`);
  check("신청자가 대기 중인 신청을 철회", wd.status === 200 && wd.body.status === "withdrawn");
  check("철회한 신청은 거절할 수 없음 (409)", (await api(xToken, "POST", `/api/applications/${a3.body.id}/reject`, { reason: "x" })).status === 409);

  {
    const spam = ethers.Wallet.createRandom();
    const sToken = (await login(spam)).body.token;
    let lastStatus = 0;
    for (let i = 0; i < 6; i++) lastStatus = (await credApp({ caseName: `${appCase}-${i}` }, sToken)).status;
    check("대기 중인 신청은 DID당 5개까지 (6번째 409)", lastStatus === 409);
  }

  const org = ethers.Wallet.createRandom();
  const orgToken = (await login(org)).body.token;
  const orgApp = (over = {}, token = orgToken) =>
    api(token, "POST", "/api/applications", { kind: "issuer", payload: { name: "확인용 신규 기관", roles: ["handler", "witness"], contact: "lab@example.test", reason: "포렌식 분석 업무", ...over } });
  const o1 = await orgApp();
  check("기관이 운영자에게 등록 신청", o1.status === 200 && o1.body.status === "pending", o1.body?.error);
  check("대기 중인 기관 신청이 있으면 다시 신청할 수 없음 (409)", (await orgApp()).status === 409);
  check("없는 역할로 기관 신청하면 400", (await orgApp({ roles: ["admin"] }, apToken)).status === 400);
  check("이미 발급 기관인 DID는 기관 신청 400", (await orgApp({}, xToken)).status === 400);
  check("발급 기관의 검토 목록에는 기관 신청이 없음", !(await api(xToken, "GET", "/api/applications")).body.toReview.some((a) => a.id === o1.body.id));
  check("운영자의 검토 목록에 기관 신청이 보임", (await api(opToken, "GET", "/api/applications")).body.toReview.some((a) => a.id === o1.body.id));
  check("운영자가 아닌 사람은 기관 신청을 거절할 수 없음 (404)", (await api(xToken, "POST", `/api/applications/${o1.body.id}/reject`, { reason: "x" })).status === 404);
  const beforeChain = (await api(orgToken, "GET", "/api/applications")).body.mine.find((a) => a.id === o1.body.id);
  check("체인에 등록하기 전에는 대기 중", beforeChain?.status === "pending");
  await (await ev.registerIssuer(org.address, "확인용 신규 기관", E.roleMask(E.ROLE.HANDLER))).wait();
  const afterChain = (await api(orgToken, "GET", "/api/applications")).body.mine.find((a) => a.id === o1.body.id);
  check("체인에 등록되면 승인, 운영자가 조정한 역할이 보임", afterChain?.status === "approved" && afterChain.result?.roles?.join() === "handler", afterChain?.result?.roles?.join());
  check("승인된 기관 신청은 거절할 수 없음 (409)", (await api(opToken, "POST", `/api/applications/${o1.body.id}/reject`, { reason: "x" })).status === 409);
  const orgAgain = await login(org);
  check("다시 로그인하면 발급 기관 역할", orgAgain.body?.me?.roles?.includes("issuer"));

  // ---------- 7. DID 키 교체 ----------
  console.log("\n[DID 키 교체]");
  const reg = new ethers.Contract(C.REGISTRY_ADDRESS, regAbi, handler);
  await (await reg.changeOwner(handler.address, newKey.address)).wait();
  await new Promise((r) => setTimeout(r, 3100));
  check("키를 바꾸면 옛 키의 세션은 바로 401", (await api(hToken, "GET", "/api/cases")).status === 401);
  const oldKeyLogin = await login(handler, { identity: handler.address, vcs: [hVc.vc] });
  check("옛 키로 다시 로그인하면 401", oldKeyLogin.status === 401);
  const newLogin = await login(newKey, { identity: handler.address, vcs: [hVc.vc] });
  check("새 키로 같은 DID·같은 자격 로그인", newLogin.status === 200 && newLogin.body.me.roles.includes("handler"));
  const me = await api(newLogin.body.token, "GET", "/api/me");
  const vm = me.body?.didDocument?.verificationMethod?.[0]?.blockchainAccountId ?? "";
  check("DID 문서(ethr-did-resolver)의 컨트롤러가 새 키", vm.toLowerCase().endsWith(newKey.address.toLowerCase()), vm);

  // ---------- 8. 기관 재등록과 이력의 지금 상태 ----------
  console.log("\n[기관 재등록과 이력의 지금 상태]");
  const histOf = async (eid) => (await api(opToken, "GET", `/api/evidence/${eid}`)).body.history;
  const id2 = await ev.evidenceId(E.fileHash(file2), caseId);
  let h1 = await histOf(id);
  check("이력의 지금 상태를 트랜잭션 입력의 자격으로 확인 (유효)", h1[0].cred.currentStatus === "Valid" && h1[0].cred.source === "transaction", `${h1[0].cred.currentStatus}/${h1[0].cred.source}`);
  await (await ev.removeIssuer(issuerX.address)).wait();
  h1 = await histOf(id);
  check("기관을 해제하면 지금 상태가 기관 해제", h1[0].cred.currentStatus === "IssuerNotActive" && h1[0].cred.removedAt > 0, h1[0].cred.currentStatus);
  await new Promise((r) => setTimeout(r, 3100));
  const re = await orgApp({ name: "확인용 업체 X", reason: "해제 사유 해소, 다시 등록 신청" }, xToken);
  check("해제된 기관은 다시 기관 등록 신청 가능", re.status === 200 && re.body.payload.reapply === true, re.body?.error);
  const reBefore = (await api(xToken, "GET", "/api/applications")).body.mine.find((a) => a.id === re.body.id);
  check("재등록 전에는 대기 중 (예전 등록은 승인으로 치지 않음)", reBefore?.status === "pending");
  await (await ev.registerIssuer(issuerX.address, "확인용 업체 X", E.roleMask(1, 2))).wait();
  const reAfter = (await api(xToken, "GET", "/api/applications")).body.mine.find((a) => a.id === re.body.id);
  check("재등록되면 신청이 승인 (재등록 표시)", reAfter?.status === "approved" && reAfter.result?.reinstated === true, reAfter?.status);
  const issuersNow = (await api(opToken, "GET", "/api/issuers")).body.filter((i) => i.address === issuerX.address);
  check("발급 기관 목록에 재등록 기관이 한 번만, 재등록 시각과 함께", issuersNow.length === 1 && issuersNow[0].active && issuersNow[0].reinstatedAt > 0, `${issuersNow.length}건`);
  h1 = await histOf(id);
  check("해제 전 자격으로 남긴 기록: 지금 상태는 재등록 전 자격", h1[0].cred.currentStatus === "BeforeReinstatement", h1[0].cred.currentStatus);
  const issuedX = (await api(xToken, "GET", "/api/issued")).body ?? [];
  check("재등록 전에 보낸 자격은 발급 목록에서도 재등록 전 자격", issuedX.length > 0 && issuedX.every((x) => x.status === "BeforeReinstatement"), issuedX.map((x) => x.status).join(","));
  let h2 = await histOf(id2);
  check("참관 자격(기관 Y)은 지금 유효", h2[0].witness?.currentStatus === "Valid", h2[0].witness?.currentStatus);
  const [yNewKey] = await fund(1);
  await (await new ethers.Contract(C.REGISTRY_ADDRESS, regAbi, issuerY).changeOwner(issuerY.address, yNewKey.address)).wait();
  h2 = await histOf(id2);
  check("발급 기관 Y가 키를 바꾸면 옛 키로 서명한 참관 자격의 지금 상태가 서명 무효", h2[0].witness?.currentStatus === "BadSignature", h2[0].witness?.currentStatus);
  check("기록 당시 상태는 그대로 유효", h2[0].witness?.atRecord === true);

  console.log(`\n${pass}개 통과, ${failCount}개 실패`);
  process.exit(failCount ? 1 : 0);
}

main().catch((e) => {
  console.error("확인 중 오류:", e);
  process.exit(1);
});
