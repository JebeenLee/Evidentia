// 시나리오 2~4와 자격 거부 이유 구분, 재발급 뒤 정상 인계까지 화면에서 이어서 수행
import { clickFresh, W, CRED, EVIDENCE, TAMPERED, log, start, snap, field, tab, connect, switchAccount, expectOk, expectFail, loadCred, openVerify, rowText, historyRows } from "./harness.mjs";

const { browser, page, vp, state } = await start();
try {
  // 준비: 분석가가 등록하고 B 담당자에게 인계 요청
  await tab(page, "취급자");
  await connect(page, state, W.handlerA);
  await loadCred(page, CRED("handler-a"));
  await field(page, "증거 파일").locator("input[type=file]").setInputFiles(EVIDENCE);
  await page.locator(".card", { hasText: "증거 등록" }).getByText("SHA-256").waitFor();
  await field(page, "수집 일시 (신고)").locator("input").fill("2026-11-20T09:30:00");
  await field(page, "수집 도구").locator("input").fill("FTK Imager 4.7");
  await field(page, "대상 시스템").locator("input").fill("web-server-01 /dev/sda (가상)");
  const reg = page.locator(".card", { hasText: "증거 등록" });
  await reg.getByRole("button", { name: "등록", exact: true }).click();
  await expectOk(reg, "증거 등록");
  const held = () => page.locator(".card", { hasText: "내가 보관 중인 증거" }).locator(".item").first();
  async function offer(credFile) {
    await held().locator(".field", { hasText: "받을 사람 주소" }).locator("input").fill(W.handlerB.address);
    await held().locator(".field", { hasText: "원본 파일 다시 선택" }).locator("input[type=file]").setInputFiles(EVIDENCE);
    await held().getByText("SHA-256").waitFor();
    await clickFresh(page.locator(".card", { hasText: "내가 보관 중인 증거" }), held().getByRole("button", { name: "인계 요청" }));
  }
  await offer();
  await expectOk(page, "인계 요청");

  // 시나리오 2: 요청만 한 상태
  log("[시나리오 2] 수신 미확인");
  await openVerify(vp, EVIDENCE);
  log("  " + (await rowText(vp, "현재 보관자")));
  log("  " + (await rowText(vp, "진행 중인 인계")));
  if (!(await rowText(vp, "현재 보관자")).includes(W.handlerA.address) || !(await rowText(vp, "현재 보관자")).includes("수신 미확인")) throw new Error("수신 미확인 표시 없음");
  await snap(vp, "s2-verify-pending");

  // 시나리오 4: 파일 변경
  log("[시나리오 4] 파일 변경");
  await switchAccount(page, state, W.handlerB, "수사기관 B 담당자");
  await loadCred(page, CRED("handler-b"));
  const inc = page.locator(".card", { hasText: "나에게 온 인계 요청" }).locator(".item").first();
  await inc.locator("input[type=file]").setInputFiles(TAMPERED);
  await inc.getByText("보유 증명에서 거부됩니다").waitFor();
  await inc.getByRole("button", { name: "수신 확인" }).click();
  await expectFail(page, "수신 확인", ["파일 변경", "보유 증명 불일치", "PossessionProofMismatch"]);
  await snap(page, "s4-accept-tampered");
  await field(vp, "넘겨받은 파일").locator("input[type=file]").setInputFiles(TAMPERED);
  await vp.locator(".status.err", { hasText: "해시 불일치" }).waitFor();
  log("  ✔ 검증 화면: " + (await vp.locator(".status.err", { hasText: "해시 불일치" }).innerText()).replace(/\s+/g, " ").slice(0, 60) + "…");
  await snap(vp, "s4-verify-tampered");

  // 시나리오 3: 자격 없음 (폐기)
  log("[시나리오 3] 자격 폐기 뒤 요청");
  await switchAccount(page, state, W.handlerA, "업체 A 분석가");
  await loadCred(page, CRED("handler-a"));
  await page.getByRole("button", { name: "요청 취소" }).click();
  await expectOk(page, "요청 취소");
  await tab(page, "발급자");
  await switchAccount(page, state, W.issuerA, "발급자 A");
  await field(page, "폐기할 자격 JSON").locator("input[type=file]").setInputFiles(CRED("handler-a"));
  await page.locator("td", { hasText: "폐기되지 않음" }).waitFor();
  await page.getByRole("button", { name: "폐기", exact: true }).click();
  await expectOk(page, "자격 폐기");
  await tab(page, "취급자");
  await switchAccount(page, state, W.handlerA, "업체 A 분석가");
  await loadCred(page, CRED("handler-a"));
  await page.locator("td", { hasText: "폐기됨" }).first().waitFor();
  await offer();
  await expectFail(page, "인계 요청", ["자격 없음", "폐기", "CredentialRevoked"]);
  await snap(page, "s3-offer-revoked");

  // 자격 없음의 다른 이유: 등록되지 않은 발급자 (참관인 계정이 발급자 행세)
  log("[자격 없음] 등록되지 않은 발급자의 자격");
  await tab(page, "발급자");
  await switchAccount(page, state, W.witness, "미등록 계정");
  await field(page, "취급자 주소").locator("input").fill(W.handlerA.address);
  const dl = page.waitForEvent("download");
  await page.getByRole("button", { name: "서명하고 자격 JSON 내려받기" }).click();
  const rogue = `${process.env.TMPDIR || "/tmp"}/rogue-cred.json`;
  await (await dl).saveAs(rogue);
  await tab(page, "취급자");
  await switchAccount(page, state, W.handlerA, "업체 A 분석가");
  await loadCred(page, rogue);
  await offer();
  await expectFail(page, "인계 요청", ["자격 없음", "등록된 발급자가 아니거나", "NotRegisteredIssuer"]);

  // 자격 없음의 다른 이유: 남의 자격
  log("[자격 없음] 남의 자격");
  await loadCred(page, CRED("handler-b"));
  await offer();
  await expectFail(page, "인계 요청", ["자격 없음", "연결된 계정의 것이 아닙니다", "NotCredentialHolder"]);

  // 재발급 자격으로 이어서 정상 인계
  log("[이어서] 재발급 자격으로 인계 → 수신 확인");
  await loadCred(page, CRED("handler-a-reissued"));
  await offer();
  await expectOk(page, "인계 요청");
  await switchAccount(page, state, W.handlerB, "수사기관 B 담당자");
  await loadCred(page, CRED("handler-b"));
  await inc.locator("input[type=file]").setInputFiles(EVIDENCE);
  await inc.getByText("SHA-256").waitFor();
  await clickFresh(page.locator(".card", { hasText: "나에게 온 인계 요청" }), inc.getByRole("button", { name: "수신 확인" }));
  await expectOk(page, "수신 확인");

  // 검증 화면: 기록 당시 유효 / 현재 폐기 구분
  await vp.reload();
  await openVerify(vp, EVIDENCE);
  await vp.locator(".card", { hasText: "4. 이력" }).locator("tbody tr").nth(4).waitFor();
  log("[검증 화면 이력]");
  const rows = await historyRows(vp);
  for (const r of rows) log("  - " + r.replace(/0x[0-9a-fA-F]{40}/g, (m) => m.slice(0, 8) + "…").slice(0, 200));
  if (!rows[0].includes("기록 당시 유효") || !rows[0].includes("폐기 (")) throw new Error("등록 줄에 기록 당시 유효/현재 폐기 없음");
  if (!rows[3].includes("현재 유효")) throw new Error("재발급 자격 줄이 현재 유효가 아님");
  await snap(vp, "s3-verify-history");
  log("완료");
} finally {
  await browser.close();
}
