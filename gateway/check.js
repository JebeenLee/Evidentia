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
  const oCases = await api(oToken, "GET", "/api/cases");
  check("자격 없는 사람: 사건 목록이 비어 있음", oCases.status === 200 && oCases.body.length === 0);
  const oEv = await api(oToken, "GET", `/api/evidence/${id}`);
  check("자격 없는 사람: 증거 조회는 404 (있는지도 알려주지 않음)", oEv.status === 404);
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

  // ---------- 6. DID 키 교체 ----------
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

  console.log(`\n${pass}개 통과, ${failCount}개 실패`);
  process.exit(failCount ? 1 : 0);
}

main().catch((e) => {
  console.error("확인 중 오류:", e);
  process.exit(1);
});
