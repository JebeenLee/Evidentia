// 계정 허용 목록(permissions_config.toml)을 루트 .env의 시연용 계정으로 만든다. (선택 기능, SPEC 9.2/12번 7단계)
// 사용: node besu/allowlist.js   → 켜기: npm run besu:allowlist:on / 끄기: npm run besu:allowlist:off
const fs = require("fs");
const path = require("path");
const { Wallet } = require("ethers");

const ROOT = path.resolve(__dirname, "..");
const KEYS = ["DEMO_OPERATOR_KEY", "DEMO_ISSUER_A_KEY", "DEMO_ISSUER_B_KEY", "DEMO_HANDLER_A_KEY", "DEMO_HANDLER_B_KEY", "DEMO_WITNESS_KEY"];

function writeAllowlist() {
  const env = {};
  for (const line of fs.readFileSync(path.join(ROOT, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(\S+)/);
    if (m) env[m[1]] = m[2];
  }
  const addrs = KEYS.filter((k) => env[k]).map((k) => new Wallet(env[k]).address);
  const toml = `# 트랜잭션을 보낼 수 있는 계정 (besu/allowlist.js가 생성)\naccounts-allowlist=[${addrs.map((a) => `"${a}"`).join(",")}]\n`;
  fs.writeFileSync(path.join(__dirname, "permissions_config.toml"), toml);
  return addrs;
}

if (require.main === module) {
  const addrs = writeAllowlist();
  console.log(`besu/permissions_config.toml: 허용 계정 ${addrs.length}개`);
  for (const a of addrs) console.log("  " + a);
}
module.exports = { writeAllowlist };
