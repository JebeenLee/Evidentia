// 저장소 사용 예 (시연용 CLI). 서명은 이 컴퓨터에서 하고, 키는 서버로 보내지 않는다.
// 사용:
//   node storage/client.js <서버URL> <키 이름> upload <증거 id> <파일>
//   node storage/client.js <서버URL> <키 이름> download <증거 id> <저장 경로>
// 키 이름은 루트 .env의 DEMO_*_KEY (예: DEMO_HANDLER_A_KEY)
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const { formatMessage } = require("./siwe");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });

async function login(server, wallet) {
  const n = await (await fetch(`${server}/auth/nonce`)).json();
  const now = new Date();
  const message = formatMessage({
    domain: n.domain,
    address: wallet.address,
    statement: n.statement,
    uri: n.uri,
    chainId: n.chainId,
    nonce: n.nonce,
    issuedAt: now.toISOString(),
    expirationTime: new Date(now.getTime() + 5 * 60 * 1000).toISOString(),
  });
  const signature = await wallet.signMessage(message);
  const r = await fetch(`${server}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, signature }) });
  const body = await r.json();
  if (!r.ok) throw new Error(body.error);
  return { token: body.token, message, signature };
}

async function main() {
  const [server, keyName, cmd, id, file] = process.argv.slice(2);
  const wallet = new ethers.Wallet(process.env[keyName]);
  const { token } = await login(server, wallet);
  const headers = { Authorization: `Bearer ${token}` };
  if (cmd === "upload") {
    const r = await fetch(`${server}/files/${id}`, { method: "POST", headers: { ...headers, "Content-Type": "application/octet-stream" }, body: fs.readFileSync(file) });
    console.log(r.status, JSON.stringify(await r.json()));
  } else if (cmd === "download") {
    const r = await fetch(`${server}/files/${id}`, { headers });
    if (!r.ok) return console.log(r.status, JSON.stringify(await r.json()));
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    console.log(r.status, `저장: ${file}`);
  } else {
    console.log("명령: upload | download");
  }
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exitCode = 1; });
module.exports = { login };
