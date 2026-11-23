// 시연용 계정 키를 루트 .env에 만든다 (없는 것만). 키는 화면에 출력하지 않는다.
const fs = require("fs");
const path = require("path");
const { Wallet } = require("ethers");

const ENV_FILE = path.join(__dirname, "..", ".env");

// funded: 제네시스에서 잔액을 받는 계정. 조회자는 트랜잭션을 보내지 않으므로 잔액이 필요 없다.
const DEMO_ACCOUNTS = [
  ["DEMO_OPERATOR_KEY", "운영자 (수사기관)", true],
  ["DEMO_ISSUER_A_KEY", "발급 기관: 포렌식 업체 A", true],
  ["DEMO_ISSUER_B_KEY", "발급 기관: 수사기관 B", true],
  ["DEMO_HANDLER_A_KEY", "취급자: 업체 A의 분석가", true],
  ["DEMO_HANDLER_B_KEY", "취급자: 수사기관 B의 담당자", true],
  ["DEMO_WITNESS_KEY", "참관인: 피해 기업 담당자", true],
  ["DEMO_VIEWER_KEY", "조회자: 검찰 담당 검사", false],
];

function readEnv() {
  if (!fs.existsSync(ENV_FILE)) return {};
  const out = {};
  for (const line of fs.readFileSync(ENV_FILE, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function ensureDemoKeys() {
  const env = readEnv();
  const missing = DEMO_ACCOUNTS.filter(([k]) => !env[k]);
  if (missing.length) {
    let text = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, "utf8") : "";
    if (text && !text.endsWith("\n")) text += "\n";
    text += "\n# 시연 전용 계정 (자동 생성). 공개 네트워크에서 쓰지 말 것\n";
    for (const [k, label] of missing) text += `# ${label}\n${k}=${Wallet.createRandom().privateKey}\n`;
    fs.writeFileSync(ENV_FILE, text, { mode: 0o600 });
    console.log(`.env에 시연용 키 ${missing.length}개를 새로 만들었다 (${missing.map(([k]) => k).join(", ")}).`);
  }
  const fresh = readEnv();
  return DEMO_ACCOUNTS.map(([k, label, funded]) => ({ envKey: k, label, funded, key: fresh[k], address: new Wallet(fresh[k]).address }));
}

module.exports = { DEMO_ACCOUNTS, ensureDemoKeys, readEnv };
