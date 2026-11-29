// 공개 시연: 노트북의 게이트웨이를 ngrok 고정 주소로 연다 (웹은 Vercel, 노드는 이 컴퓨터의 Docker).
// 루트 .env의 PUBLIC_GATEWAY_URL(ngrok 고정 주소)과 PUBLIC_WEB_URL(Vercel 주소)을 쓴다. 개인키는 게이트웨이에 넘기지 않는다.
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");

const root = path.resolve(__dirname, "..");
const env = fs.existsSync(path.join(root, ".env")) ? dotenv.parse(fs.readFileSync(path.join(root, ".env"))) : {};
const gatewayUrl = (process.env.PUBLIC_GATEWAY_URL || env.PUBLIC_GATEWAY_URL || "").replace(/\/$/, "");
const webUrl = (process.env.PUBLIC_WEB_URL || env.PUBLIC_WEB_URL || "").replace(/\/$/, "");
if (!gatewayUrl.startsWith("https://")) {
  console.error("루트 .env에 PUBLIC_GATEWAY_URL=https://<ngrok 고정 주소> 를 넣으세요 (dashboard.ngrok.com/domains)");
  process.exit(1);
}
if (spawnSync("ngrok", ["version"]).status !== 0) {
  console.error("ngrok이 없습니다: brew install ngrok 후 ngrok config add-authtoken <토큰>");
  process.exit(1);
}

const webOrigins = [webUrl, "http://localhost:5173", "http://127.0.0.1:5173"].filter(Boolean).join(",");
const children = [
  spawn("node", ["gateway/server.js"], {
    cwd: root,
    stdio: "inherit",
    // 게이트웨이에는 공개 주소와 허용할 웹 출처만 넘긴다 (루트 .env의 개인키는 넘기지 않음)
    env: { ...process.env, GATEWAY_ORIGIN: gatewayUrl, WEB_ORIGINS: webOrigins },
  }),
  spawn("ngrok", ["http", "4000", `--url=${gatewayUrl}`, "--log=stdout", "--log-level=warn"], { cwd: root, stdio: "inherit" }),
];
console.log(`[public] 웹 ${webUrl || "(PUBLIC_WEB_URL 없음: 로컬 웹만 허용)"} → 게이트웨이 ${gatewayUrl}`);
console.log(`[public] MetaMask 네트워크 RPC: ${gatewayUrl}/rpc · 체인 ID 20261 · 끄려면 Ctrl+C`);

const stop = () => children.forEach((c) => c.kill("SIGTERM"));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
children.forEach((c) => c.on("exit", (code) => { stop(); process.exitCode = code ?? 0; }));
