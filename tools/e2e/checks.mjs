// 시나리오 1을 웹 화면에서 끝까지 수행한다. MetaMask 대신 테스트용 EIP-1193 지갑(shim)을 페이지에 주입한다.
// 사용: node scenario1.mjs <프로젝트 경로>
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { ethers } from "ethers";
import dotenv from "dotenv";

const ROOT = process.argv[2];
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), "out");
fs.mkdirSync(OUT, { recursive: true });
const env = dotenv.parse(fs.readFileSync(path.join(ROOT, ".env")));
const rpc = new ethers.JsonRpcProvider("http://127.0.0.1:8545", 20261, { staticNetwork: true });
const W = {
  operator: new ethers.Wallet(env.DEMO_OPERATOR_KEY, rpc),
  issuerA: new ethers.Wallet(env.DEMO_ISSUER_A_KEY, rpc),
  issuerB: new ethers.Wallet(env.DEMO_ISSUER_B_KEY, rpc),
  handlerA: new ethers.Wallet(env.DEMO_HANDLER_A_KEY, rpc),
  handlerB: new ethers.Wallet(env.DEMO_HANDLER_B_KEY, rpc),
};
const EVIDENCE = path.join(ROOT, "demo", "evidence", "disk-image.img");
const URL_ = "http://localhost:5173/";
const CASE = "사건-2026-001";

let current = W.operator;
let connected = false;
let chainHex = "0x1";
let added = false;
let addParams = null;
let page;
const emit = (ev, arg) => page?.evaluate(([e, a]) => window.__emit(e, a), [ev, arg]);
const calls = [];

async function walletRequest(method, params) {
  calls.push(method);
  switch (method) {
    case "eth_requestAccounts":
      connected = true;
      return [current.address.toLowerCase()];
    case "eth_accounts":
      return connected ? [current.address.toLowerCase()] : [];
    case "eth_chainId":
      return chainHex;
    case "wallet_switchEthereumChain": {
      if (!added) { const e = new Error("Unrecognized chain ID"); e.code = 4902; throw e; }
      chainHex = params[0].chainId;
      await emit("chainChanged", chainHex);
      return null;
    }
    case "wallet_addEthereumChain":
      addParams = params[0];
      added = true;
      chainHex = params[0].chainId;
      await emit("chainChanged", chainHex);
      return null;
    case "eth_signTypedData_v4": {
      const typed = JSON.parse(params[1]);
      const { EIP712Domain, ...types } = typed.types;
      return current.signTypedData(typed.domain, types, typed.message);
    }
    case "eth_sendTransaction": {
      const t = params[0];
      const tx = await current.sendTransaction({ to: t.to, data: t.data, value: t.value ?? 0, gasLimit: t.gas ?? undefined });
      return tx.hash;
    }
    default:
      return rpc.send(method, params);
  }
}

const SHIM = `
(() => {
  const listeners = {};
  window.__emit = (ev, arg) => (listeners[ev] || []).forEach((f) => f(arg));
  window.ethereum = {
    isMetaMask: false,
    request: async ({ method, params }) => {
      const r = await window.__wallet(method, params || []);
      if (r && r.__error) { const e = new Error(r.message); e.code = r.code; e.data = r.data; throw e; }
      return r;
    },
    on: (ev, f) => { (listeners[ev] ||= []).push(f); },
    removeListener: (ev, f) => { listeners[ev] = (listeners[ev] || []).filter((x) => x !== f); },
  };
})();`;

const log = (...a) => console.log(...a);
let shot = 0;
async function snap(page, name) {
  const f = path.join(OUT, `${String(++shot).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path: f, fullPage: true });
}

async function switchAccount(page, w, label) {
  current = w;
  await page.evaluate((a) => window.__emit("accountsChanged", [a]), w.address.toLowerCase());
  await page.getByText(w.address).first().waitFor();
  log(`— 계정 전환: ${label} ${w.address}`);
}

const field = (page, label) => page.locator(".field", { has: page.locator("label", { hasText: label }) });

async function expectStatus(scope, label) {
  const ok = scope.locator(".status.ok", { hasText: label });
  const err = scope.locator(".status.err", { hasText: label });
  await Promise.race([ok.first().waitFor({ timeout: 60000 }), err.first().waitFor({ timeout: 60000 })]);
  if (await err.count()) throw new Error(`${label} 실패 표시: ${await err.first().innerText()}`);
  log(`  ✔ 화면 표시: ${(await ok.first().innerText()).replace(/\s+/g, " ")}`);
}

async function main() {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
  await ctx.exposeFunction("__wallet", async (m, p) => {
    try { return await walletRequest(m, p); }
    catch (e) { return { __error: true, message: e.shortMessage || e.message, code: e.error?.code ?? e.code ?? -32603, data: e.error?.data ?? e.data }; }
  });
  await ctx.addInitScript(SHIM);
  page = await ctx.newPage();
  page.on("pageerror", (e) => log("페이지 오류:", e.message));
  await page.goto(URL_);
  const demoA = path.join(ROOT, "demo/credentials/handler-a.json"), demoB = path.join(ROOT, "demo/credentials/handler-b.json");

  // a. 다른 네트워크(체인 1)에서 연결: 전환 요청 → 4902 → 네트워크 추가 요청
  current = W.handlerA;
  await page.getByRole("button", { name: "취급자", exact: true }).click();
  await page.getByRole("button", { name: "MetaMask 연결" }).click();
  await page.getByText(W.handlerA.address).first().waitFor();
  log("a) 체인 1에서 시작 → 지갑 호출 순서: " + calls.filter((c) => c.startsWith("wallet_") || c === "eth_requestAccounts").join(" → "));
  log("   wallet_addEthereumChain 인자: " + JSON.stringify(addParams));
  log("   현재 지갑 체인: " + parseInt(chainHex, 16) + ", 경고 표시: " + (await page.locator(".warn", { hasText: "다른 네트워크" }).count()));

  // b. demo-setup이 만든 자격 JSON으로 등록, 인계 요청
  log("b) demo/credentials/handler-a.json으로 등록·인계 요청");
  await field(page, "자격 JSON 불러오기").locator("input[type=file]").setInputFiles(demoA);
  await page.locator("td", { hasText: "포렌식 업체 A" }).first().waitFor();
  await field(page, "증거 파일").locator("input[type=file]").setInputFiles(EVIDENCE);
  await page.locator(".card", { hasText: "증거 등록" }).getByText("SHA-256").waitFor();
  await field(page, "수집 일시 (신고)").locator("input").fill("2026-11-20T09:30:00");
  await field(page, "수집 도구").locator("input").fill("FTK Imager 4.7");
  await field(page, "대상 시스템").locator("input").fill("web-server-01 /dev/sda (가상)");
  const regCard = page.locator(".card", { hasText: "증거 등록" });
  await regCard.getByRole("button", { name: "등록", exact: true }).click();
  await expectStatus(regCard, "증거 등록");
  const held = page.locator(".card", { hasText: "내가 보관 중인 증거" }).locator(".item").first();
  await held.waitFor();
  await held.locator(".field", { hasText: "받을 사람 주소" }).locator("input").fill(W.handlerB.address);
  await held.locator(".field", { hasText: "원본 파일 다시 선택" }).locator("input[type=file]").setInputFiles(EVIDENCE);
  await held.getByText("SHA-256").waitFor();
  await held.getByRole("button", { name: "인계 요청" }).click();
  await expectStatus(page, "인계 요청");

  // c. 요청만 한 상태의 검증 화면, 25초 유지
  const plain = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const vp = await plain.newPage();
  await vp.goto(URL_);
  await field(vp, "사건 이름").locator("input").fill(CASE);
  await vp.getByRole("button", { name: "조회" }).click();
  await vp.getByRole("button", { name: "선택" }).first().click();
  await field(vp, "넘겨받은 파일").locator("input[type=file]").setInputFiles(EVIDENCE);
  await vp.locator(".status.ok", { hasText: "해시 일치" }).waitFor();
  const row = (t) => vp.locator("tr", { has: vp.locator("th", { hasText: t }) }).innerText().then((x) => x.replace(/\s+/g, " "));
  log("c) 요청만 한 상태의 검증 화면");
  log("   " + (await row("현재 보관자")));
  log("   " + (await row("진행 중인 인계")));
  await snap(vp, "verify-pending");
  let flicker = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    if ((await vp.locator(".card", { hasText: "3. 현재 상태" }).count()) === 0) flicker++;
    await vp.waitForTimeout(250);
  }
  const fileStill = await field(vp, "넘겨받은 파일").locator("input[type=file]").evaluate((el) => el.files.length);
  log(`   25초 유지(자동 새로고침 2회): 카드가 사라진 횟수 ${flicker}, 파일 선택 유지 ${fileStill === 1}, 해시 일치 표시 ${await vp.locator(".status.ok", { hasText: "해시 일치" }).count()}`);

  // d. B가 demo 자격으로 수신 확인 → 열어 둔 검증 화면이 저절로 갱신되는지
  log("d) demo/credentials/handler-b.json으로 수신 확인");
  await switchAccount(page, W.handlerB, "수사기관 B 담당자");
  await field(page, "자격 JSON 불러오기").locator("input[type=file]").setInputFiles(demoB);
  await page.locator("td", { hasText: "수사기관 B" }).first().waitFor();
  const inc = page.locator(".card", { hasText: "나에게 온 인계 요청" }).locator(".item").first();
  await inc.waitFor();
  await inc.locator("input[type=file]").setInputFiles(EVIDENCE);
  await inc.getByText("SHA-256").waitFor();
  await inc.getByRole("button", { name: "수신 확인" }).click();
  await expectStatus(page, "수신 확인");
  await vp.locator("tr", { has: vp.locator("th", { hasText: "현재 보관자" }) }).getByText(W.handlerB.address).waitFor({ timeout: 15000 });
  log("   검증 화면(새로고침 없이): " + (await row("현재 보관자")) + " / " + (await row("진행 중인 인계")));

  // e. 운영자: 발급자 B 해제
  log("e) 운영자: 발급자 B 해제");
  await page.getByRole("button", { name: "운영자", exact: true }).click();
  await switchAccount(page, W.operator, "운영자");
  const rowB = page.locator("tr", { hasText: "수사기관 B" });
  await rowB.getByRole("button", { name: "해제" }).click();
  await expectStatus(page, "발급자 해제");
  await page.locator("tr", { hasText: "수사기관 B" }).getByText("해제됨").waitFor();
  log("   " + (await page.locator("tr", { hasText: "수사기관 B" }).innerText()).replace(/\s+/g, " "));
  await browser.close();
}

main().catch((e) => { console.error("실패:", e.message); process.exit(1); });
