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
      return "0x4f25";
    case "wallet_switchEthereumChain":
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
  const page = await ctx.newPage();
  page.on("pageerror", (e) => log("페이지 오류:", e.message));
  await page.goto(URL_);
  const credA = path.join(OUT, "cred-a.json"), credB = path.join(OUT, "cred-b.json");

  // B 담당자(현재 보관자): A에게 인계 요청 후 취소
  current = W.handlerB;
  await page.getByRole("button", { name: "취급자", exact: true }).click();
  await page.getByRole("button", { name: "MetaMask 연결" }).click();
  await page.getByText(W.handlerB.address).first().waitFor();
  log("6) B 담당자: 인계 요청 → 취소");
  await field(page, "자격 JSON 불러오기").locator("input[type=file]").setInputFiles(credB);
  await page.locator("td", { hasText: "수사기관 B" }).first().waitFor();
  const held = page.locator(".card", { hasText: "내가 보관 중인 증거" }).locator(".item").first();
  await held.waitFor();
  await held.locator(".field", { hasText: "받을 사람 주소" }).locator("input").fill(W.handlerA.address);
  await held.locator(".field", { hasText: "원본 파일 다시 선택" }).locator("input[type=file]").setInputFiles(EVIDENCE);
  await held.getByText("SHA-256").waitFor();
  await held.getByRole("button", { name: "인계 요청" }).click();
  await expectStatus(page, "인계 요청");
  await page.getByRole("button", { name: "요청 취소" }).click();
  await expectStatus(page, "요청 취소");
  await page.locator(".item", { hasText: "받을 사람 주소" }).waitFor();
  log("  취소 후 다시 인계 요청 입력란이 보인다");

  // 발급자 A: A 분석가의 자격 폐기
  log("7) 발급자 A: 분석가 자격 폐기");
  await page.getByRole("button", { name: "발급자", exact: true }).click();
  await switchAccount(page, W.issuerA, "발급자 A");
  await field(page, "폐기할 자격 JSON").locator("input[type=file]").setInputFiles(credA);
  await page.locator("td", { hasText: "폐기되지 않음" }).waitFor();
  await page.getByRole("button", { name: "폐기", exact: true }).click();
  await expectStatus(page, "자격 폐기");
  log("  " + (await page.locator("tr", { hasText: "폐기 상태" }).innerText()).replace(/\s+/g, " "));
  await snap(page, "issuer-revoked");

  // B 담당자: 본인 자격 폐기
  log("8) B 담당자: 본인 자격 폐기");
  await page.getByRole("button", { name: "취급자", exact: true }).click();
  await switchAccount(page, W.handlerB, "수사기관 B 담당자");
  await field(page, "자격 JSON 불러오기").locator("input[type=file]").setInputFiles(credB);
  await page.locator("td", { hasText: "폐기되지 않음" }).waitFor();
  await page.getByRole("button", { name: "본인 자격 폐기" }).click();
  await expectStatus(page, "본인 자격 폐기");
  log("  " + (await page.locator("tr", { has: page.locator("th", { hasText: "폐기" }) }).first().innerText()).replace(/\s+/g, " "));

  // 운영자: 발급자 해제 버튼과 목록 표시
  log("9) 운영자: 발급자 목록");
  await page.getByRole("button", { name: "운영자", exact: true }).click();
  await switchAccount(page, W.operator, "운영자");
  await page.locator("td", { hasText: "포렌식 업체 A" }).waitFor();
  for (const r of await page.locator(".card", { hasText: "발급자 목록" }).locator("tbody tr").allInnerTexts()) log("   - " + r.replace(/\s+/g, " "));
  await browser.close();
}

main().catch((e) => { console.error("실패:", e.message); process.exit(1); });
