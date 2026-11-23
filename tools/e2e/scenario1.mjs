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
    try {
      return await walletRequest(m, p);
    } catch (e) {
      return { __error: true, message: e.shortMessage || e.message, code: e.error?.code ?? e.code ?? -32603, data: e.error?.data ?? e.data };
    }
  });
  await ctx.addInitScript(SHIM);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => log("페이지 오류:", e.message));
  await page.goto(URL_);

  // 1. 운영자: 발급자 두 곳 등록
  await page.getByRole("button", { name: "운영자", exact: true }).click();
  await page.getByRole("button", { name: "MetaMask 연결" }).click();
  await page.getByText(W.operator.address).first().waitFor();
  log("1) 운영자 탭");
  for (const [w, name] of [[W.issuerA, "포렌식 업체 A"], [W.issuerB, "수사기관 B"]]) {
    await field(page, "발급자 주소").locator("input").fill(w.address);
    await field(page, "기관 이름").locator("input").fill(name);
    await page.getByRole("button", { name: "등록", exact: true }).click();
    await expectStatus(page, "발급자 등록");
    await page.locator("td", { hasText: name }).first().waitFor();
  }
  await snap(page, "operator-issuers");

  // 2. 발급자 A, B: 자격 발급 (JSON 내려받기)
  await page.getByRole("button", { name: "발급자", exact: true }).click();
  const creds = {};
  for (const [issuer, holder, key, label] of [
    [W.issuerA, W.handlerA, "a", "발급자 A"],
    [W.issuerB, W.handlerB, "b", "발급자 B"],
  ]) {
    await switchAccount(page, issuer, label);
    await field(page, "취급자 주소").locator("input").fill(holder.address);
    await field(page, "사건 이름").locator("input").fill(CASE);
    const dl = page.waitForEvent("download");
    await page.getByRole("button", { name: "서명하고 자격 JSON 내려받기" }).click();
    const d = await dl;
    creds[key] = path.join(OUT, `cred-${key}.json`);
    await d.saveAs(creds[key]);
    await expectStatus(page, "자격을 발급했습니다");
    log(`  내려받은 자격 JSON: ${d.suggestedFilename()}`);
  }
  await snap(page, "issuer-issued");

  // 3. 업체 A 분석가: 자격 불러오기, 등록, 인계 요청
  await page.getByRole("button", { name: "취급자", exact: true }).click();
  await switchAccount(page, W.handlerA, "업체 A 분석가");
  log("3) 취급자 탭 (업체 A 분석가)");
  await field(page, "자격 JSON 불러오기").locator("input[type=file]").setInputFiles(creds.a);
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
  await page.locator(".item", { hasText: "인계 요청 중" }).waitFor();
  await snap(page, "handler-a-offered");

  // 4. 수사기관 B 담당자: 수신 확인
  await switchAccount(page, W.handlerB, "수사기관 B 담당자");
  log("4) 취급자 탭 (수사기관 B 담당자)");
  await field(page, "자격 JSON 불러오기").locator("input[type=file]").setInputFiles(creds.b);
  await page.locator("td", { hasText: "수사기관 B" }).first().waitFor();
  const inc = page.locator(".card", { hasText: "나에게 온 인계 요청" }).locator(".item").first();
  await inc.waitFor();
  await inc.locator("input[type=file]").setInputFiles(EVIDENCE);
  await inc.getByText("SHA-256").waitFor();
  await inc.getByRole("button", { name: "수신 확인" }).click();
  await expectStatus(page, "수신 확인");
  await page.locator(".card", { hasText: "내가 보관 중인 증거" }).locator(".item").first().waitFor();
  await snap(page, "handler-b-accepted");

  // 5. 검증: 지갑이 없는 별도 브라우저 컨텍스트
  const plain = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const vp = await plain.newPage();
  await vp.goto(URL_);
  log(`5) 검증 탭 (지갑 없음: window.ethereum = ${await vp.evaluate(() => typeof window.ethereum)})`);
  await field(vp, "사건 이름").locator("input").fill(CASE);
  await vp.getByRole("button", { name: "조회" }).click();
  await vp.getByRole("button", { name: "선택" }).first().click();
  await field(vp, "넘겨받은 파일").locator("input[type=file]").setInputFiles(EVIDENCE);
  await vp.locator(".status.ok", { hasText: "해시 일치" }).waitFor();
  const histTable = vp.locator(".card", { hasText: "4. 이력" }).locator("table");
  await histTable.locator("tbody tr").nth(2).waitFor();
  const custodian = await vp.locator("tr", { has: vp.locator("th", { hasText: "현재 보관자" }) }).innerText();
  const pending = await vp.locator("tr", { has: vp.locator("th", { hasText: "진행 중인 인계" }) }).innerText();
  log("  " + (await vp.locator(".status").first().innerText()));
  log("  " + custodian.replace(/\s+/g, " "));
  log("  " + pending.replace(/\s+/g, " "));
  const rows = await histTable.locator("tbody tr").allInnerTexts();
  log("  이력:");
  for (const r of rows) log("   - " + r.replace(/\s+/g, " ").slice(0, 230));
  await snap(vp, "verify");

  if (!custodian.includes(W.handlerB.address)) throw new Error("현재 보관자가 B 담당자가 아니다");
  if (rows.length !== 3) throw new Error(`이력 줄 수 ${rows.length}`);
  log(`지갑 호출 종류: ${[...new Set(calls)].join(", ")}`);
  log(`스크린샷: ${OUT}`);
  await browser.close();
}

main().catch((e) => {
  console.error("실패:", e.message);
  process.exit(1);
});
