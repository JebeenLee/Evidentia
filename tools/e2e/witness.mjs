// 5단계: 참관 서명(다른 기관 / 같은 기관 / 본인 거부 / 없음)과 보고서 연결을 화면에서 수행하고 검증 화면에서 구분되는지 본다
import path from "node:path";
import { clickFresh, W, CRED, EVIDENCE, TAMPERED, CASE, log, start, snap, field, tab, connect, switchAccount, expectOk, expectFail, loadCred } from "./harness.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const THIRD = path.join(HERE, "files/third.img");
const REPORT = path.join(HERE, "files/report.txt");
const { browser, page, vp, state } = await start();
const reg = () => page.locator(".card", { has: page.locator("h3", { hasText: "증거 등록" }) });
const wcard = () => page.locator(".card", { has: page.locator("h3", { hasText: "참관 서명 (참관인용)" }) });
const save = async (p, name) => { const f = path.join(HERE, "out", name); await p.saveAs(f); return f; };

async function fillRegister(file, when) {
  await reg().locator(".field", { hasText: "증거 파일" }).locator("input[type=file]").setInputFiles(file);
  await reg().getByText("SHA-256").waitFor();
  await field(page, "수집 일시 (신고)").locator("input").fill(when);
  await field(page, "수집 도구").locator("input").fill("FTK Imager 4.7");
  await field(page, "대상 시스템").locator("input").fill("web-server-01 /dev/sda (가상)");
}
async function downloadRequest(name) {
  const dl = page.waitForEvent("download");
  await reg().getByRole("button", { name: "① 서명 요청 JSON 내려받기" }).click();
  return save(await dl, name);
}
async function witnessSign(account, label, reqFile, credFile, outName, issuerName) {
  await switchAccount(page, state, account, label);
  await wcard().locator(".field", { hasText: "서명 요청 JSON" }).locator("input[type=file]").setInputFiles(reqFile);
  await wcard().locator(".field", { hasText: "참관인 본인의 자격 JSON" }).locator("input[type=file]").setInputFiles(credFile);
  await wcard().locator("p.muted", { hasText: "참관인 자격:" }).filter({ hasText: issuerName }).filter({ hasText: account.address }).waitFor();
  const dl = page.waitForEvent("download");
  await wcard().getByRole("button", { name: "서명하고 결과 JSON 내려받기" }).click();
  const f = await save(await dl, outName);
  await wcard().locator(".status.ok").waitFor();
  return f;
}
async function attachAndRegister(resultFile, expectBadge) {
  await reg().locator(".field", { hasText: "② 참관 서명 결과 JSON 첨부" }).locator("input[type=file]").setInputFiles(resultFile);
  const st = reg().locator(".sub .status").first();
  await st.waitFor();
  log("  첨부 표시: " + (await st.innerText()).replace(/\s+/g, " ").replace(/0x[0-9a-fA-F]{40}/g, (m) => m.slice(0, 8) + "…"));
  if (expectBadge && !(await st.innerText()).includes(expectBadge)) throw new Error("첨부 표시에 " + expectBadge + " 없음");
  await clickFresh(reg(), reg().getByRole("button", { name: /^등록/ }));
}

try {
  // 같은 기관 참관용 자격: 발급자 A가 참관인에게 발급
  await tab(page, "발급자");
  await connect(page, state, W.issuerA);
  await field(page, "취급자 주소").locator("input").fill(W.witness.address);
  await page.locator(".field", { hasText: "역할" }).locator("select").selectOption("2");
  let dl = page.waitForEvent("download");
  await page.getByRole("button", { name: "서명하고 자격 JSON 내려받기" }).click();
  const witnessCredA = await save(await dl, "witness-cred-by-A.json");
  log("참관인 자격(발급자 A) 발급");

  await tab(page, "취급자");
  // 1) 다른 기관 참관 (참관인 자격 발급자: 수사기관 B)
  log("1) 참관 서명 - 다른 기관");
  await switchAccount(page, state, W.handlerA, "업체 A 분석가");
  await loadCred(page, CRED("handler-a"));
  await fillRegister(EVIDENCE, "2026-11-20T09:30:00");
  const req1 = await downloadRequest("req1.json");
  const res1 = await witnessSign(W.witness, "참관인", req1, CRED("witness"), "res1.json", "수사기관 B");
  await switchAccount(page, state, W.handlerA, "업체 A 분석가");
  await attachAndRegister(res1, "다른 기관");
  await expectOk(reg(), "증거 등록");

  // 2) 같은 기관 참관 (참관인 자격 발급자: 포렌식 업체 A)
  log("2) 참관 서명 - 같은 기관");
  await fillRegister(THIRD, "2026-11-20T10:00:00");
  const req2 = await downloadRequest("req2.json");
  const res2 = await witnessSign(W.witness, "참관인", req2, witnessCredA, "res2.json", "포렌식 업체 A");
  await switchAccount(page, state, W.handlerA, "업체 A 분석가");
  await attachAndRegister(res2, "같은 기관");
  await expectOk(reg(), "증거 등록");

  // 3) 등록자 본인이 참관 서명 → 거부
  log("3) 참관인이 등록자 본인");
  await fillRegister(TAMPERED, "2026-11-20T10:30:00");
  const req3 = await downloadRequest("req3.json");
  const res3 = await witnessSign(W.handlerA, "업체 A 분석가(본인)", req3, CRED("handler-a"), "res3.json", "포렌식 업체 A");
  await attachAndRegister(res3);
  await expectFail(reg(), "증거 등록", ["WitnessIsCollector", "참관인이 등록자 본인"]);

  // 4) 참관 서명 없이 등록
  log("4) 참관 서명 없음");
  await reg().getByRole("button", { name: "첨부 해제" }).click();
  await clickFresh(reg(), reg().getByRole("button", { name: "등록", exact: true }));
  await expectOk(reg(), "증거 등록");

  // 5) 보고서 연결 (보관자만)
  log("5) 보고서 연결");
  const item = page.locator(".card", { hasText: "내가 보관 중인 증거" }).locator(".item").first();
  await item.locator(".field", { hasText: "분석 보고서 연결" }).locator("input[type=file]").setInputFiles(REPORT);
  await item.getByText("SHA-256").last().waitFor();
  await clickFresh(page.locator(".card", { hasText: "내가 보관 중인 증거" }), item.getByRole("button", { name: "보고서 연결" }));
  await expectOk(page.locator(".card", { hasText: "내가 보관 중인 증거" }), "보고서 연결");
  await snap(page, "handler-witness-report");

  // 검증 화면
  log("6) 검증 화면 - 등록 줄의 참관 서명 구분");
  await field(vp, "사건 이름").locator("input").fill(CASE);
  await vp.getByRole("button", { name: "조회" }).click();
  await vp.getByRole("button", { name: "선택" }).nth(2).waitFor();
  const n = await vp.getByRole("button", { name: "선택" }).count();
  const seen = [];
  for (let i = 0; i < n; i++) {
    const id = (await vp.locator("tbody tr").nth(i).locator("code").first().innerText()).trim();
    await vp.getByRole("button", { name: "선택" }).nth(i).click();
    await vp.locator("tr", { has: vp.locator("th", { hasText: "증거 id" }) }).getByText(id).waitFor();
    const rows = vp.locator(".card", { hasText: "4. 이력" }).locator("tbody tr");
    await rows.first().waitFor();
    const regRow = (await rows.first().innerText()).replace(/\s+/g, " ");
    const m = regRow.match(/참관 서명[^·]*?(없음|같은 기관|다른 기관)/);
    const hasReport = (await rows.allInnerTexts()).some((t) => t.includes("보고서 연결"));
    seen.push(m?.[1]);
    log(`  증거 ${i + 1}: ${m?.[0]}${hasReport ? " · 보고서 연결 줄 있음" : ""}`);
    await snap(vp, `verify-evidence-${i + 1}`);
  }
  for (const k of ["없음", "같은 기관", "다른 기관"]) if (!seen.includes(k)) throw new Error("검증 화면에서 " + k + " 구분이 안 보임");

  // 7) 발급자 해제 뒤 참관인 자격 상태
  log("7) 운영자가 수사기관 B 해제 → 참관인 자격 상태");
  await tab(page, "운영자");
  await switchAccount(page, state, W.operator, "운영자");
  await clickFresh(page.locator(".card", { hasText: "발급자 등록" }), page.locator("tr", { hasText: "수사기관 B" }).getByRole("button", { name: "해제" }));
  await expectOk(page, "발급자 해제");
  for (let i = 0; i < n; i++) {
    const id = (await vp.locator("tbody tr").nth(i).locator("code").first().innerText()).trim();
    await vp.getByRole("button", { name: "선택" }).nth(i).click();
    await vp.locator("tr", { has: vp.locator("th", { hasText: "증거 id" }) }).getByText(id).waitFor();
    const first = vp.locator(".card", { hasText: "4. 이력" }).locator("tbody tr").first();
    await first.waitFor();
    const t = (await first.innerText()).replace(/\s+/g, " ");
    if (t.includes("다른 기관")) {
      const w = t.slice(t.indexOf("참관 서명:"));
      log("  " + w.replace(/0x[0-9a-fA-F]{40}/g, (m) => m.slice(0, 8) + "…"));
      if (!w.includes("발급자 해제")) throw new Error("참관인 자격에 발급자 해제 표시 없음");
    }
  }
  log("완료");
} finally {
  await browser.close();
}
