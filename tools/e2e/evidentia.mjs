// Evidentia 웹 화면을 처음부터 끝까지 수행한다 (C단계 완료 기준: 시나리오 1~4, E단계: 신청·승인·철회·거절, F단계: 자동 갱신·재등록·키 교체 표시).
// MetaMask 대신 사람마다 테스트용 EIP-1193 지갑(shim)을 넣은 브라우저 컨텍스트를 쓴다. 지갑의 RPC는 게이트웨이 /rpc다.
// 준비: besu:reset → deploy:besu → gateway 실행 → demo:setup → web dev(5173)
// 사용: node tools/e2e/evidentia.mjs <프로젝트 경로>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { ethers } from "ethers";
import dotenv from "dotenv";

const ROOT = path.resolve(process.argv[2] || ".");
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "out", "evidentia");
fs.mkdirSync(OUT, { recursive: true });
const env = dotenv.parse(fs.readFileSync(path.join(ROOT, ".env")));
const GATEWAY = process.env.GATEWAY_URL || "http://localhost:4000";
const WEB = process.env.WEB_URL || "http://localhost:5173/";
const CASE = "사건-2026-001";
const EVIDENCE = path.join(ROOT, "demo", "evidence", "disk-image.img");
const TAMPERED = path.join(ROOT, "demo", "evidence", "disk-image-tampered.img");
const REPORT = path.join(ROOT, "demo", "evidence", "analysis-report.txt");
const rpc = new ethers.JsonRpcProvider(`${GATEWAY}/rpc`, 20261, { staticNetwork: true, batchMaxCount: 1 });
const DID = (a) => `did:ethr:0x4f25:${a}`;
const readWebEnv = () => dotenv.parse(fs.readFileSync(path.join(ROOT, "web", ".env")));

const log = (...a) => console.log(...a);
let shot = 0;
const snap = (page, name) => page.screenshot({ path: path.join(OUT, `${String(++shot).padStart(2, "0")}-${name}.png`), fullPage: true });

const SHIM = `
(() => {
  const listeners = {};
  window.__emit = (ev, arg) => (listeners[ev] || []).forEach((f) => f(arg));
  window.ethereum = {
    request: async ({ method, params }) => {
      const r = await window.__wallet(method, params || []);
      if (r && r.__error) { const e = new Error(r.message); e.code = r.code; e.data = r.data; throw e; }
      return r;
    },
    on: (ev, f) => { (listeners[ev] ||= []).push(f); },
    removeListener: (ev, f) => { listeners[ev] = (listeners[ev] || []).filter((x) => x !== f); },
  };
})();`;

const browser = await chromium.launch();
const actors = [];
const pageErrors = [];
const walletCalls = new Set();

async function actor(label, key) {
  const wallet = new ethers.Wallet(key, rpc);
  let connected = false;
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ctx.exposeFunction("__wallet", async (method, params) => {
    walletCalls.add(method);
    try {
      switch (method) {
        case "eth_requestAccounts":
          connected = true;
          return [wallet.address.toLowerCase()];
        case "eth_accounts":
          return connected ? [wallet.address.toLowerCase()] : [];
        case "eth_chainId":
          return "0x4f25";
        case "wallet_switchEthereumChain":
        case "wallet_addEthereumChain":
          return null;
        case "personal_sign":
          return wallet.signMessage(ethers.getBytes(params[0]));
        case "eth_signTypedData_v4": {
          const typed = JSON.parse(params[1]);
          const { EIP712Domain, ...types } = typed.types;
          return wallet.signTypedData(typed.domain, types, typed.message);
        }
        case "eth_sendTransaction": {
          const t = params[0];
          const tx = await wallet.sendTransaction({ to: t.to, data: t.data, value: t.value ?? 0, gasLimit: t.gas ?? undefined });
          return tx.hash;
        }
        default:
          return await rpc.send(method, params);
      }
    } catch (e) {
      return { __error: true, message: e.shortMessage || e.message, code: e.error?.code ?? e.code ?? -32603, data: e.error?.data ?? e.data ?? e.info?.error?.data };
    }
  });
  await ctx.addInitScript(SHIM);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(`${label}: ${e.message}`));
  await page.goto(WEB);
  const a = { label, wallet, page, ctx, did: DID(wallet.address) };
  actors.push(a);
  return a;
}

// has 안의 로케이터는 바깥 요소 기준으로 다시 찾으므로 page에서 만든다
const field = (scope, label) => {
  const page = "goto" in scope ? scope : scope.page();
  return scope.locator("label.field", { has: page.locator(".field-label", { hasText: label }) });
};

async function login(a) {
  const { page } = a;
  await page.goto(`${WEB}#/login`);
  const connect = page.getByRole("button", { name: "MetaMask 연결" });
  if (await connect.isVisible().catch(() => false)) await connect.click();
  await page.getByText("연결됨").waitFor();
  await page.getByRole("button", { name: /서명 및 로그인/ }).click();
  await page.getByRole("heading", { name: "대시보드" }).waitFor();
  const roles = await page.locator(".topbar .badge").allInnerTexts();
  log(`— ${a.label} 로그인: 역할 ${roles.join(", ")}`);
  return roles;
}

async function logout(a) {
  await a.page.getByRole("button", { name: "로그아웃" }).click();
  await a.page.getByRole("heading", { name: "DID로 로그인" }).waitFor();
}

async function go(a, hash) {
  await a.page.goto(`${WEB}#${hash}`);
}

async function expectAction(scope, label, { fail = false } = {}) {
  const ok = scope.locator(".action.ok", { hasText: label });
  const err = scope.locator(".action.error", { hasText: label });
  await Promise.race([ok.first().waitFor({ timeout: 60000 }), err.first().waitFor({ timeout: 60000 })]);
  if (fail) {
    if (!(await err.count())) throw new Error(`${label}: 실패해야 하는데 성공했다`);
    const t = (await err.first().innerText()).replace(/\s+/g, " ");
    log(`  ✔ (예상된 거부) ${t}`);
    return t;
  }
  if (await err.count()) throw new Error(`${label} 실패 표시: ${(await err.first().innerText()).replace(/\s+/g, " ")}`);
  log(`  ✔ ${(await ok.first().innerText()).replace(/\s+/g, " ")}`);
}

/// 요청함에 온 자격을 모두 지갑에 담고 다시 로그인한다
async function acceptCredentials(a) {
  await go(a, "/inbox");
  await a.page.locator(".card").first().waitFor();
  const buttons = a.page.getByRole("button", { name: "내 지갑에 담기" });
  const n = await buttons.count();
  for (let i = 0; i < n; i++) {
    await buttons.first().click();
    await a.page.waitForTimeout(300);
  }
  log(`  ${a.label}: 요청함의 자격 ${n}개를 지갑에 담음`);
  await logout(a);
  return login(a);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
  log(`  ✔ ${msg}`);
}

try {
  const operator = await actor("운영자", env.DEMO_OPERATOR_KEY);
  const issuerA = await actor("발급 기관 A", env.DEMO_ISSUER_A_KEY);
  const issuerB = await actor("발급 기관 B", env.DEMO_ISSUER_B_KEY);
  const analyst = await actor("업체 A 분석가", env.DEMO_HANDLER_A_KEY);
  const officer = await actor("수사기관 B 담당자", env.DEMO_HANDLER_B_KEY);
  const witness = await actor("참관인", env.DEMO_WITNESS_KEY);
  const viewer = await actor("조회자(검사)", env.DEMO_VIEWER_KEY);
  const outsider = await actor("외부인", ethers.Wallet.createRandom().privateKey);
  const newOrg = await actor("신규 기관", ethers.Wallet.createRandom().privateKey);

  log("\n[1] 운영자: 발급 기관 목록");
  assert((await login(operator)).includes("운영자"), "운영자 역할로 로그인");
  await go(operator, "/admin/issuers");
  await operator.page.getByText("수사기관 B").first().waitFor();
  assert((await operator.page.locator("tbody tr").count()) === 2, "등록된 발급 기관 2곳이 보임");
  await snap(operator.page, "operator-issuers");

  log("\n[2] 분석가: 역할 없이 로그인해 발급 기관 A에 자격 신청");
  assert((await login(analyst)).join() === "역할 없음", "자격 없이 로그인하면 역할 없음");
  await go(analyst, "/register");
  await analyst.page.getByText("이 화면을 볼 자격이 없습니다").waitFor();
  log("  ✔ 자격이 없으면 증거 등록 화면이 막힘");
  await go(analyst, "/apply");
  await field(analyst.page, "발급 기관").locator("select").selectOption({ label: "포렌식 업체 A" });
  await field(analyst.page, "사건 이름").locator("input").fill(CASE);
  await field(analyst.page, "이름·소속").locator("input").fill("김분석 (포렌식 업체 A 분석팀)");
  await field(analyst.page, "신청 사유").locator("textarea").first().fill("사건-2026-001 디스크 이미지 수집·분석 담당");
  await analyst.page.getByRole("button", { name: "자격 신청 보내기" }).click();
  await expectAction(analyst.page, "자격 신청");
  await analyst.page.locator(".review-item", { hasText: "취급자 자격" }).locator(".badge", { hasText: "대기" }).waitFor();
  log("  ✔ 내 신청 내역에 '대기'");
  await snap(analyst.page, "analyst-applied");

  log("\n[3] 발급 기관 A: 신청을 검토 및 발급");
  assert((await login(issuerA)).includes("발급 기관"), "발급 기관 역할로 로그인");
  await issuerA.page.getByText("검토할 신청 1건").waitFor();
  log("  ✔ 대시보드에 '검토할 신청 1건'");
  await go(issuerA, "/issue");
  await issuerA.page.getByRole("button", { name: "검토 및 발급" }).click();
  await issuerA.page.getByText("DID 확인됨").waitFor();
  assert((await field(issuerA.page, "받을 사람의 DID").locator("input").inputValue()) === analyst.did, "신청자 DID가 발급 폼에 채워짐");
  assert((await field(issuerA.page, "사건 이름").locator("input").inputValue()) === CASE, "사건 이름이 발급 폼에 채워짐");
  await issuerA.page.getByRole("button", { name: "서명 및 전송" }).click();
  await expectAction(issuerA.page, "자격 발급");
  await issuerA.page.getByText("신청을 승인하고").waitFor();
  await snap(issuerA.page, "issuer-issued");

  log("\n[3-1] 분석가: 승인 확인, 자격을 지갑에 담고 다시 로그인");
  // 새로 고침하지 않고 기다린다 (신청 화면은 몇 초마다 다시 불러온다)
  await analyst.page.locator(".review-item", { hasText: "취급자 자격" }).locator(".badge", { hasText: "승인" }).waitFor({ timeout: 20000 });
  log("  ✔ 새로 고침 없이 내 신청 내역이 '승인'으로 바뀜 (자동 갱신)");
  assert((await acceptCredentials(analyst)).includes("취급자"), "자격을 제시하면 취급자 역할");
  await snap(analyst.page, "analyst-dashboard");

  log("\n[4] 분석가: 등록하면서 참관 서명 요청");
  await go(analyst, "/register");
  await field(analyst.page, "증거 파일").locator("input[type=file]").setInputFiles(EVIDENCE);
  await analyst.page.getByText("SHA-256").first().waitFor();
  await field(analyst.page, "수집 도구").locator("input").fill("FTK Imager 4.7");
  await field(analyst.page, "대상 시스템").locator("input").fill("web-server-01 /dev/sda (가상)");
  await field(analyst.page, "참관인 DID").locator("input").fill(witness.did);
  await analyst.page.getByRole("button", { name: "참관 서명 요청 보내기" }).click();
  await expectAction(analyst.page, "참관 요청");

  log("\n[5] 참관인: 자격을 담고, 참관 서명");
  await login(witness);
  assert((await acceptCredentials(witness)).includes("참관인"), "참관인 역할");
  await go(witness, "/witness");
  await witness.page.getByRole("button", { name: "확인 및 서명" }).click();
  await expectAction(witness.page, "참관 서명");
  await snap(witness.page, "witness-signed");

  log("\n[6] 분석가: 참관 서명을 첨부해 등록");
  await analyst.page.reload();
  await analyst.page.getByText("서명 도착").waitFor({ timeout: 20000 });
  await analyst.page.getByRole("button", { name: "등록", exact: true }).click();
  await expectAction(analyst.page, "증거 등록");
  await analyst.page.getByRole("link", { name: "증거 화면으로 가기 →" }).click();
  await analyst.page.getByText("보관자 작업").waitFor();
  const evidenceUrl = analyst.page.url();
  const evidenceHash = evidenceUrl.split("#")[1];
  log(`  증거 화면: ${evidenceHash}`);

  log("\n[7] 분석가: 인계 요청 (시나리오 2 준비)");
  await field(analyst.page, "받을 사람 DID").locator("input").fill(officer.did);
  await field(analyst.page, "넘길 원본 파일 다시 선택").locator("input[type=file]").setInputFiles(EVIDENCE);
  await analyst.page.getByText("등록된 해시와 같음").first().waitFor();
  await analyst.page.getByRole("button", { name: "인계 요청" }).click();
  await expectAction(analyst.page, "인계 요청");
  await snap(analyst.page, "analyst-offered");

  log("\n[8] 조회자: 수신 미확인 표시와 파일 변경 감지 (시나리오 2, 4)");
  await login(viewer);
  assert((await acceptCredentials(viewer)).includes("조회자"), "조회자 역할");
  await go(viewer, "/cases");
  await viewer.page.getByRole("link", { name: CASE }).click();
  await viewer.page.locator("tbody tr a").first().click();
  await viewer.page.getByText("수신 미확인").first().waitFor();
  log("  ✔ 현재 보관자는 보낸 사람 그대로이고 '수신 미확인'");
  await field(viewer.page, "확인할 파일").locator("input[type=file]").setInputFiles(TAMPERED);
  await viewer.page.getByText("해시 불일치").waitFor();
  log("  ✔ 한 바이트 바꾼 파일은 '해시 불일치'");
  assert((await viewer.page.locator(".card", { hasText: "보관자 작업" }).count()) === 0, "조회자에게는 보관자 작업이 보이지 않음");
  await snap(viewer.page, "viewer-pending-tampered");

  log("\n[9] 수사기관 B 담당자: 변경된 파일로 수신 확인 → 거부, 원본으로 → 성공 (시나리오 4, 1)");
  await login(officer);
  assert((await acceptCredentials(officer)).includes("취급자"), "취급자 역할");
  await go(officer, "/transfers");
  await officer.page.getByRole("link", { name: "수신 확인하러 가기" }).click();
  const recv = officer.page.locator(".card", { hasText: "나에게 온 인계 요청" });
  await field(recv, "받은 파일").locator("input[type=file]").setInputFiles(TAMPERED);
  await recv.getByText("등록된 파일과 다릅니다").waitFor();
  await recv.getByRole("button", { name: "수신 확인" }).click();
  const t = await expectAction(recv, "수신 확인", { fail: true });
  assert(t.includes("파일 변경") && t.includes("PossessionProofMismatch"), "거부 사유가 '파일 변경 · PossessionProofMismatch'");
  await snap(officer.page, "officer-tampered-rejected");
  await field(recv, "받은 파일").locator("input[type=file]").setInputFiles(EVIDENCE);
  await recv.getByText("등록된 해시와 같음").waitFor();
  await recv.getByRole("button", { name: "수신 확인" }).click();
  await officer.page.getByText("수신 확인 완료").waitFor({ timeout: 60000 });
  log("  ✔ " + (await officer.page.locator(".alert.ok", { hasText: "수신 확인 완료" }).innerText()).replace(/\s+/g, " "));
  await officer.page.getByText("보관자 작업").waitFor();
  log("  ✔ 이제 담당자 B가 보관자");

  log("\n[10] 담당자 B: 분석 보고서 연결");
  const custodianCard = officer.page.locator(".card", { hasText: "보관자 작업" });
  await field(custodianCard, "보고서 파일").locator("input[type=file]").setInputFiles(REPORT);
  await custodianCard.getByText("SHA-256").waitFor();
  await custodianCard.getByRole("button", { name: "보고서 연결" }).click();
  await expectAction(custodianCard, "보고서 연결");

  log("\n[11] 발급 기관 A: 분석가 자격 폐기 (시나리오 3)");
  await go(issuerA, "/issue");
  await issuerA.page.locator(".vc-list li").first().waitFor();
  // A가 분석가에게 발급한 자격(신청을 수락해 화면에서 발급한 것)을 폐기한다
  issuerA.page.on("dialog", (d) => d.accept());
  let revoked = 0;
  while ((await issuerA.page.getByRole("button", { name: "폐기", exact: true }).count()) > 0) {
    await issuerA.page.getByRole("button", { name: "폐기", exact: true }).first().click();
    await expectAction(issuerA.page, "자격 폐기");
    revoked += 1;
    await issuerA.page.waitForTimeout(500);
  }
  assert(revoked === 1, `발급 기관 A가 분석가 자격 ${revoked}개 폐기 (신청으로 받은 자격)`);

  log("\n[12] 조회자: 이력 확인");
  await viewer.page.goto(evidenceUrl);
  await viewer.page.reload(); // 같은 주소라 새로 불러오지 않으므로 다시 읽는다
  await viewer.page.locator(".timeline > li").nth(3).waitFor();
  const items = await viewer.page.locator(".timeline > li").allInnerTexts();
  for (const it of items) log("   · " + it.replace(/\s+/g, " ").slice(0, 200));
  assert(items.length === 4, "이력 4줄 (등록, 인계 요청, 수신 확인, 보고서 연결)");
  assert(items[0].includes("참관 서명: 다른 기관"), "등록 줄에 '참관 서명: 다른 기관' (참관 자격 발급 B ≠ 등록자 자격 발급 A)");
  assert(/폐기/.test(items[0]) && /기록 당시/.test(items[0]), "등록 줄: 기록 당시 유효 / 지금 폐기");
  assert(!items[0].includes("현재 보관자"), "이력 표시 확인");
  await snap(viewer.page, "viewer-history");
  await viewer.page.getByRole("button", { name: "노드에서 직접 확인" }).click();
  await viewer.page.getByText("기관 노드 4개의 기록이 모두 같습니다").waitFor({ timeout: 20000 });
  assert((await viewer.page.locator("table.chain-check tbody tr", { hasText: "일치" }).count()) === 4, "블록체인 기록 확인: 노드 4개 모두 '일치'");
  assert((await viewer.page.locator("ol.chain-record li").count()) === 4, "노드가 돌려준 기록 4건 (등록·인계 요청·수신 확인·보고서)");
  await snap(viewer.page, "viewer-chain-check");
  // 메뉴의 "블록체인 기록 확인": 파일 + 사건 이름으로, 그리고 증거 ID로 찾기
  await viewer.page.getByRole("link", { name: "블록체인 기록 확인" }).click();
  await field(viewer.page, "증거 파일").locator("input[type=file]").setInputFiles(EVIDENCE);
  await viewer.page.getByText("SHA-256").first().waitFor();
  const fileCard = viewer.page.locator(".card", { hasText: "파일과 사건으로 찾기" });
  await field(fileCard, "사건 이름").locator("input").fill(CASE);
  await fileCard.getByRole("button", { name: "찾기" }).click();
  await viewer.page.getByText("기관 노드 4개의 기록이 모두 같습니다").waitFor({ timeout: 20000 });
  log("  ✔ 기록 확인 화면: 파일 + 사건 이름으로 찾으면 바로 노드 4개 비교 (모두 같음)");
  await snap(viewer.page, "viewer-verify-page");
  await viewer.page.goto(`${WEB}#/verify`);
  const idBox = () => field(viewer.page, "증거 ID · 거래 해시 · 사건 ID · 사건 이름").locator("input");
  const idFind = () => viewer.page.locator(".card", { hasText: "ID로 찾기" }).getByRole("button", { name: "찾기" }).click();
  await idBox().fill(evidenceHash.split("/").pop());
  await idFind();
  await viewer.page.getByText("기관 노드 4개의 기록이 모두 같습니다").waitFor({ timeout: 20000 });
  log("  ✔ 기록 확인 화면: 증거 ID로 찾기");
  await viewer.page.goto(`${WEB}#/verify`);
  await idBox().fill(ethers.keccak256(ethers.toUtf8Bytes(CASE)));
  await idFind();
  await viewer.page.getByText("증거 1건 모두 기관 노드 4개의 기록이 같습니다").waitFor({ timeout: 20000 });
  assert((await viewer.page.locator("table.chain-check tbody tr", { hasText: "일치 4/4" }).count()) === 1, "기록 확인 화면: 사건 ID로 찾으면 사건의 증거마다 노드 비교 (1건, 4/4)");
  await snap(viewer.page, "viewer-verify-case");
  await viewer.page.goto(`${WEB}#/verify`);
  await idBox().fill(CASE);
  await idFind();
  await viewer.page.getByText("증거 1건 모두 기관 노드 4개의 기록이 같습니다").waitFor({ timeout: 20000 });
  log("  ✔ 기록 확인 화면: 사건 이름으로도 같은 결과");

  log("\n[13] 분석가: 폐기된 자격 → 세션에서 취급자 역할이 사라짐");
  await analyst.page.goto(`${WEB}#/`);
  await analyst.page.reload();
  await analyst.page.getByRole("heading", { name: "대시보드" }).waitFor();
  await analyst.page.getByText("폐기").first().waitFor();
  const aRoles = await analyst.page.locator(".topbar .badge").allInnerTexts();
  assert(!aRoles.includes("취급자"), `폐기 뒤 분석가 역할: ${aRoles.join(", ")}`);

  log("\n[14] 외부인: 자격 없이 증거 주소로 직접 접근");
  await login(outsider);
  await outsider.page.goto(evidenceUrl);
  await outsider.page.getByText("증거가 없거나 볼 권한이 없습니다").waitFor();
  log("  ✔ '증거가 없거나 볼 권한이 없습니다' (게이트웨이 404)");
  await go(outsider, "/cases");
  await outsider.page.getByText("이 화면을 볼 자격이 없습니다").waitFor();
  log("  ✔ 사건 조회 메뉴도 막힘");
  await snap(outsider.page, "outsider-denied");

  log("\n[15] 신규 기관: 운영자에게 기관 등록 신청 → 거절 → 다시 신청 → 등록");
  const applyOrg = async (reason) => {
    await go(newOrg, "/apply");
    await field(newOrg.page, "기관 이름").locator("input").fill("포렌식 업체 C");
    await field(newOrg.page, "연락처").locator("input").fill("담당자 박담당, lab-c@example.test");
    await newOrg.page.locator(".card", { hasText: "기관 등록 신청" }).locator("label.check", { hasText: "참관인" }).locator("input").check();
    await newOrg.page.locator(".card", { hasText: "기관 등록 신청" }).locator("textarea").fill(reason);
    await newOrg.page.getByRole("button", { name: "기관 등록 신청 보내기" }).click();
    await expectAction(newOrg.page, "기관 등록 신청");
  };
  await login(newOrg);
  await applyOrg("디지털 포렌식 분석 업무 수행");
  await go(operator, "/");
  await operator.page.getByText("검토할 신청 1건").waitFor();
  await go(operator, "/admin/issuers");
  const reviewCard = operator.page.locator(".card", { hasText: "기관 등록 신청" });
  await reviewCard.getByRole("button", { name: "거절", exact: true }).click();
  await reviewCard.getByLabel("거절 사유").fill("사업자 등록 서류 미제출");
  await reviewCard.getByRole("button", { name: "거절 확정" }).click();
  await reviewCard.getByText("대기 중인 신청이 없습니다").waitFor();
  log("  ✔ 운영자가 사유를 적어 거절");
  await newOrg.page.getByText("거절 사유: 사업자 등록 서류 미제출").waitFor({ timeout: 20000 });
  log("  ✔ 새로 고침 없이 신청한 기관 화면에 거절 사유가 보임");
  await applyOrg("디지털 포렌식 분석 업무 수행, 사업자 등록 서류 이메일로 제출함");
  await operator.page.reload();
  await reviewCard.getByRole("button", { name: "검토 및 등록" }).click();
  assert((await field(operator.page, "기관 DID 또는 주소").locator("input").inputValue()) === newOrg.did, "신청한 DID가 등록 폼에 채워짐");
  await operator.page.locator(".card", { hasText: "발급 기관 등록" }).locator("label.check", { hasText: "참관인" }).locator("input").uncheck();
  await operator.page.getByRole("button", { name: "등록", exact: true }).click();
  await expectAction(operator.page, "발급 기관 등록");
  await operator.page.locator("tbody tr", { hasText: "포렌식 업체 C" }).waitFor();
  assert((await operator.page.locator("tbody tr").count()) === 3, "등록된 발급 기관이 3곳");
  await snap(operator.page, "operator-approved-issuer");
  await newOrg.page.locator(".topbar .badge", { hasText: "발급 기관" }).waitFor({ timeout: 30000 });
  log("  ✔ 다시 로그인하거나 새로 고침하지 않아도 발급 기관 역할이 생김 (요청마다 체인 재확인 + 세션 자동 갱신)");
  await newOrg.page.getByRole("link", { name: "자격 발급" }).waitFor();
  log("  ✔ 메뉴에 '자격 발급'이 열림");
  await newOrg.page.locator(".review-item", { hasText: "포렌식 업체 C" }).getByText("체인에 등록됨 (역할 취급자)").first().waitFor({ timeout: 20000 });
  log("  ✔ 승인된 신청에 운영자가 조정한 역할(취급자만)이 보임");

  log("\n[16] 외부인: 자격 신청 → 철회, 다시 신청 → 발급 기관 A가 거절");
  const CASE2 = "사건-2026-002";
  const applyCred = async (reason) => {
    await go(outsider, "/apply");
    await field(outsider.page, "발급 기관").locator("select").selectOption({ label: "포렌식 업체 A" });
    await field(outsider.page, "사건 이름").locator("input").fill(CASE2);
    await field(outsider.page, "이름·소속").locator("input").fill("이외부 (소속 미확인)");
    await field(outsider.page, "신청 사유").locator("textarea").first().fill(reason);
    await outsider.page.getByRole("button", { name: "자격 신청 보내기" }).click();
    await expectAction(outsider.page, "자격 신청");
  };
  const myItem = () => outsider.page.locator(".review-item", { hasText: CASE2 });
  await applyCred("분석 보조 참여 희망");
  await myItem().locator(".badge", { hasText: "대기" }).waitFor();
  await myItem().getByRole("button", { name: "철회" }).click();
  await myItem().locator(".badge", { hasText: "철회" }).waitFor();
  assert((await myItem().getByRole("button", { name: "철회" }).count()) === 0, "철회 버튼을 누르면 '철회'로 바뀌고 버튼이 사라짐");
  await applyCred("분석 보조 참여 희망 (재신청)");
  await myItem().locator(".badge", { hasText: "대기" }).waitFor();
  log("  ✔ 철회 뒤 같은 사건으로 다시 신청할 수 있음");
  await go(issuerA, "/issue");
  await issuerA.page.reload();
  const credReview = issuerA.page.locator(".card", { hasText: "이 기관에 들어온 신청입니다" });
  const item = credReview.locator(".review-item", { hasText: "이외부" }).first();
  await item.getByRole("button", { name: "거절", exact: true }).click();
  await item.getByLabel("거절 사유").fill("소속 확인 불가");
  await item.getByRole("button", { name: "거절 확정" }).click();
  await credReview.getByText("대기 중인 신청이 없습니다").waitFor();
  log("  ✔ 발급 기관 A가 자격 발급 화면에서 사유를 적어 거절");
  await myItem().getByText("거절 사유: 소속 확인 불가").waitFor({ timeout: 20000 });
  log("  ✔ 새로 고침 없이 신청자 화면에 거절 사유가 보임");
  const outRoles = await outsider.page.locator(".topbar .badge").allInnerTexts();
  assert(outRoles.join() === "역할 없음", "거절되면 자격이 오지 않아 역할 없음 그대로");
  await snap(outsider.page, "outsider-rejected");

  log("\n[17] 운영자: 포렌식 업체 C 해제 → 기관이 다시 신청 → 운영자가 다시 등록");
  operator.page.on("dialog", (d) => d.accept());
  await go(operator, "/admin/issuers");
  const rowC = operator.page.locator("tbody tr", { hasText: "포렌식 업체 C" });
  await rowC.getByRole("button", { name: "해제" }).click();
  await expectAction(operator.page, "기관 해제");
  await rowC.locator(".badge", { hasText: "해제" }).waitFor();
  await newOrg.page.locator(".topbar .badge", { hasText: "발급 기관" }).waitFor({ state: "detached", timeout: 30000 });
  log("  ✔ 해제되자 기관 화면에서 발급 기관 역할이 사라짐 (새로 고침 없음)");
  await newOrg.page.locator(".card", { hasText: "기관 등록 신청" }).locator("textarea").waitFor({ timeout: 20000 });
  await applyOrg("해제 사유(서류 만료) 해소, 갱신 서류 제출");
  await operator.page.locator(".card", { hasText: "기관 등록 신청" }).getByRole("button", { name: "검토 및 등록" }).waitFor({ timeout: 20000 });
  log("  ✔ 운영자 화면에 재등록 신청이 새로 고침 없이 나타남");
  await operator.page.locator(".card", { hasText: "기관 등록 신청" }).getByRole("button", { name: "검토 및 등록" }).click();
  await operator.page.getByText("해제된 기관입니다: 포렌식 업체 C").waitFor();
  log("  ✔ 해제된 기관이라는 경고와 '해제 전 자격은 무효로 남음' 안내");
  await operator.page.locator(".card", { hasText: "발급 기관 등록" }).getByRole("button", { name: "다시 등록", exact: true }).click();
  await expectAction(operator.page, "발급 기관 등록");
  await rowC.getByText("(재등록)").waitFor();
  assert((await operator.page.locator("tbody tr").count()) === 3, "재등록해도 목록에는 한 줄 (발급 기관 3곳)");
  await newOrg.page.locator(".topbar .badge", { hasText: "발급 기관" }).waitFor({ timeout: 30000 });
  await newOrg.page.locator(".review-item", { hasText: "포렌식 업체 C" }).getByText(/체인에 재등록됨/).first().waitFor({ timeout: 20000 });
  log("  ✔ 기관 화면: 발급 기관 역할이 돌아오고 신청이 '체인에 재등록됨'");
  await snap(operator.page, "operator-reinstated");

  log("\n[18] 수사기관 B가 DID 키를 교체 → 이력의 '지금' 상태에 서명 무효로 표시");
  const reg = new ethers.Contract(readWebEnv().VITE_DID_REGISTRY_ADDRESS, ["function changeOwner(address identity, address newOwner)"], issuerB.wallet);
  await (await reg.changeOwner(issuerB.wallet.address, ethers.Wallet.createRandom().address)).wait();
  // 조회자의 자격도 수사기관 B가 옛 키로 서명한 것이므로 함께 무효가 된다
  await viewer.page.goto(evidenceUrl);
  await viewer.page.reload();
  await viewer.page.getByText("증거가 없거나 볼 권한이 없습니다").waitFor();
  assert((await viewer.page.locator(".topbar .badge").allInnerTexts()).join() === "역할 없음", "조회자 자격(수사기관 B가 옛 키로 서명)도 무효 → 조회 권한이 사라짐");
  await operator.page.goto(evidenceUrl);
  await operator.page.reload();
  await operator.page.locator(".timeline > li").nth(3).waitFor();
  const after = await operator.page.locator(".timeline > li").allInnerTexts();
  assert(after[0].includes("서명 무효 (발급 기관 키 교체·위임 만료)"), "등록 줄의 참관 자격(수사기관 B 발급): 지금 '서명 무효 (발급 기관 키 교체)'");
  assert(after[2].includes("서명 무효 (발급 기관 키 교체·위임 만료)") && after[2].includes("기록 당시"), "수신 확인 줄(담당자 B, 수사기관 B 발급): 기록 당시 유효 / 지금 서명 무효");
  assert(/폐기/.test(after[1]) && !after[1].includes("서명 무효"), "인계 요청 줄(분석가, 포렌식 업체 A 발급): 지금 폐기 그대로");
  await snap(operator.page, "operator-history-key-rotated");

  log(`\n지갑 호출 종류: ${[...walletCalls].sort().join(", ")}`);
  if (pageErrors.length) {
    log("페이지 오류:");
    for (const e of pageErrors) log("  " + e);
    throw new Error("페이지 오류가 있었다");
  }
  log(`스크린샷: ${OUT}`);
  log("모두 통과");
} catch (e) {
  console.error("실패:", e.message);
  for (const a of actors) await a.page.screenshot({ path: path.join(OUT, `FAIL-${a.label}.png`), fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
