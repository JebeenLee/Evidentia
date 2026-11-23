// 테스트 전용: MetaMask 대신 EIP-1193 shim을 주입한 브라우저. 키는 프로젝트 .env에서 읽고 페이지에는 넣지 않는다.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { ethers } from "ethers";
import dotenv from "dotenv";

export const ROOT = process.argv[2];
export const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), "out", path.basename(process.argv[1], ".mjs"));
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const env = dotenv.parse(fs.readFileSync(path.join(ROOT, ".env")));
export const rpc = new ethers.JsonRpcProvider("http://127.0.0.1:8545", 20261, { staticNetwork: true });
export const W = {
  operator: new ethers.Wallet(env.DEMO_OPERATOR_KEY, rpc),
  issuerA: new ethers.Wallet(env.DEMO_ISSUER_A_KEY, rpc),
  issuerB: new ethers.Wallet(env.DEMO_ISSUER_B_KEY, rpc),
  handlerA: new ethers.Wallet(env.DEMO_HANDLER_A_KEY, rpc),
  handlerB: new ethers.Wallet(env.DEMO_HANDLER_B_KEY, rpc),
  witness: new ethers.Wallet(env.DEMO_WITNESS_KEY, rpc),
};
export const EVIDENCE = path.join(ROOT, "demo", "evidence", "disk-image.img");
export const TAMPERED = path.join(ROOT, "demo", "evidence", "disk-image-tampered.img");
export const CRED = (n) => path.join(ROOT, "demo", "credentials", `${n}.json`);
export const URL_ = "http://localhost:5173/";
export const CASE = "사건-2026-001";
export const log = (...a) => console.log(...a);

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

export async function start() {
  const state = { current: W.operator, connected: false };
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
  await ctx.exposeFunction("__wallet", async (method, params) => {
    try {
      switch (method) {
        case "eth_requestAccounts":
          state.connected = true;
          return [state.current.address.toLowerCase()];
        case "eth_accounts":
          return state.connected ? [state.current.address.toLowerCase()] : [];
        case "eth_chainId":
          return "0x4f25";
        case "wallet_switchEthereumChain":
          return null;
        case "eth_signTypedData_v4": {
          const typed = JSON.parse(params[1]);
          const { EIP712Domain, ...types } = typed.types;
          return state.current.signTypedData(typed.domain, types, typed.message);
        }
        case "eth_sendTransaction": {
          const t = params[0];
          return (await state.current.sendTransaction({ to: t.to, data: t.data, value: t.value ?? 0, gasLimit: t.gas ?? undefined })).hash;
        }
        default:
          return await rpc.send(method, params);
      }
    } catch (e) {
      // MetaMask와 비슷하게 { code, message, data: { code, message, data } } 형태로 감싸서 돌려준다
      const inner = e.error ?? e.info?.error ?? e;
      return { __error: true, message: "Internal JSON-RPC error.", code: -32603, data: { code: inner.code ?? 3, message: inner.message, data: inner.data } };
    }
  });
  await ctx.addInitScript(SHIM);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => log("페이지 오류:", e.message));
  await page.goto(URL_);
  const plain = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const vp = await plain.newPage();
  await vp.goto(URL_);
  return { browser, page, vp, state };
}

let shot = 0;
export async function snap(p, name) {
  await p.screenshot({ path: path.join(OUT, `${String(++shot).padStart(2, "0")}-${name}.png`), fullPage: true });
}

export const field = (p, label) => p.locator(".field", { has: p.locator("label", { hasText: label }) });
export const tab = (p, name) => p.getByRole("button", { name, exact: true }).click();

export async function connect(page, state, w) {
  state.current = w;
  await page.getByRole("button", { name: "MetaMask 연결" }).click();
  await page.getByText(w.address).first().waitFor();
}

export async function switchAccount(page, state, w, label) {
  state.current = w;
  await page.evaluate((a) => window.__emit("accountsChanged", [a]), w.address.toLowerCase());
  await page.getByText(w.address).first().waitFor();
  log(`— 계정 전환: ${label}`);
}

// 버튼을 누르기 전의 상태 문구를 기억했다가, 바뀐 뒤에만 결과를 읽는다
export async function clickFresh(scope, button) {
  const before = await scope.locator(".status").allInnerTexts();
  await button.click();
  const t0 = Date.now();
  while (Date.now() - t0 < 10000) {
    const now = await scope.locator(".status").allInnerTexts();
    if (JSON.stringify(now) !== JSON.stringify(before)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function waitStatus(scope, label) {
  const ok = scope.locator(".status.ok", { hasText: label }).first();
  const err = scope.locator(".status.err", { hasText: label }).first();
  await Promise.race([ok.waitFor({ timeout: 60000 }), err.waitFor({ timeout: 60000 })]);
  return (await err.count()) ? { ok: false, text: (await err.innerText()).replace(/\s+/g, " ") } : { ok: true, text: (await ok.innerText()).replace(/\s+/g, " ") };
}

export async function expectOk(scope, label) {
  const r = await waitStatus(scope, label);
  if (!r.ok) throw new Error(`${label}이(가) 실패로 표시됨: ${r.text}`);
  log(`  ✔ ${r.text}`);
}

export async function expectFail(scope, label, mustInclude) {
  const r = await waitStatus(scope, label);
  if (r.ok) throw new Error(`${label}이(가) 성공해 버렸다`);
  for (const m of mustInclude) if (!r.text.includes(m)) throw new Error(`실패 메시지에 "${m}" 없음: ${r.text}`);
  log(`  ✔ 거부 표시: ${r.text}`);
}

export async function loadCred(page, file) {
  await field(page, "자격 JSON 불러오기").locator("input[type=file]").setInputFiles(file);
  await page.locator(".card", { hasText: "내 자격" }).locator("th", { hasText: "발급자" }).waitFor();
}

export async function openVerify(vp, file) {
  await field(vp, "사건 이름").locator("input").fill(CASE);
  await vp.getByRole("button", { name: "조회" }).click();
  await vp.getByRole("button", { name: "선택" }).first().click();
  await vp.locator(".card", { hasText: "4. 이력" }).locator("tbody tr").first().waitFor();
  if (file) await field(vp, "넘겨받은 파일").locator("input[type=file]").setInputFiles(file);
}

export const rowText = async (vp, th) =>
  (await vp.locator("tr", { has: vp.locator("th", { hasText: th }) }).first().innerText()).replace(/\s+/g, " ");

export async function historyRows(vp) {
  return (await vp.locator(".card", { hasText: "4. 이력" }).locator("tbody tr").allInnerTexts()).map((r) => r.replace(/\s+/g, " "));
}
