// 저장소 접근 제어 확인 (SPEC 12번 6단계 완료 기준). 사용: node storage/check.js  (저장소 A:4001, B:4002가 떠 있어야 함)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { ethers } = require("ethers");
const { login } = require("./client");
const { formatMessage } = require("./siwe");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });

const ROOT = path.resolve(__dirname, "..");
const A = "http://localhost:4001";
const B = "http://localhost:4002";
const rpc = new ethers.JsonRpcProvider(process.env.BESU_RPC_URL || "http://127.0.0.1:8545", 20261, { staticNetwork: true });
const key = (k) => new ethers.Wallet(process.env[k], rpc);
const handlerA = key("DEMO_HANDLER_A_KEY");
const handlerB = key("DEMO_HANDLER_B_KEY");
const outsider = key("DEMO_WITNESS_KEY");
const abi = require(path.join(ROOT, "artifacts/contracts/Custody.sol/Custody.json")).abi;
const address = JSON.parse(fs.readFileSync(path.join(ROOT, "ignition/deployments/chain-20261/deployed_addresses.json"), "utf8"))["CustodyModule#Custody"];
const C = require(path.join(ROOT, "scripts/lib/custody"));
const cred = (n) => {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, "demo/credentials", `${n}.json`), "utf8"));
  return { cred: { ...j.credential, validUntil: BigInt(j.credential.validUntil) }, sig: j.signature };
};
const file = fs.readFileSync(path.join(ROOT, "demo/evidence/disk-image.img"));
const tampered = fs.readFileSync(path.join(ROOT, "demo/evidence/disk-image-tampered.img"));

let failures = 0;
function expect(label, got, want) {
  const ok = got === want;
  if (!ok) failures++;
  console.log(`${ok ? "✔" : "✘"} ${label}: ${got}${ok ? "" : ` (기대 ${want})`}`);
}

async function session(server, wallet) {
  return { Authorization: `Bearer ${(await login(server, wallet)).token}` };
}
const upload = async (server, h, id, body) =>
  (await fetch(`${server}/files/${id}`, { method: "POST", headers: { ...h, "Content-Type": "application/octet-stream" }, body })).status;
async function download(server, h, id) {
  const r = await fetch(`${server}/files/${id}`, { headers: h });
  if (!r.ok) return { status: r.status, error: (await r.json()).error };
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, sha256: "0x" + crypto.createHash("sha256").update(buf).digest("hex") };
}

async function main() {
  const custody = new ethers.Contract(address, abi, rpc);
  const a = cred("handler-a");
  const b = cred("handler-b");
  const fileHash = C.fileHash(file);
  const id = await custody.evidenceId(fileHash, a.cred.caseId);
  if ((await custody.evidences(id)).custodian === ethers.ZeroAddress) {
    await (await custody.connect(handlerA).registerEvidence(fileHash, 1763600000n, "FTK Imager 4.7", "web-server-01", a.cred, a.sig, C.EMPTY_WITNESS)).wait();
  }
  console.log(`증거 ${id}`);

  console.log("— 로그인 (ERC-4361, 일회용 nonce)");
  const n = await (await fetch(`${A}/auth/nonce`)).json();
  const msg = formatMessage({ domain: n.domain, address: handlerA.address, statement: n.statement, uri: n.uri, chainId: n.chainId, nonce: n.nonce, issuedAt: new Date().toISOString(), expirationTime: new Date(Date.now() + 60000).toISOString() });
  const sig = await handlerA.signMessage(msg);
  const post = (server, body) => fetch(`${server}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.status);
  expect("정상 로그인", await post(A, { message: msg, signature: sig }), 200);
  expect("같은 메시지·서명 재사용(nonce 재사용)", await post(A, { message: msg, signature: sig }), 401);
  const n2 = await (await fetch(`${B}/auth/nonce`)).json();
  const msgForB = formatMessage({ domain: n2.domain, address: handlerA.address, statement: n2.statement, uri: n2.uri, chainId: n2.chainId, nonce: n2.nonce, issuedAt: new Date().toISOString(), expirationTime: new Date(Date.now() + 60000).toISOString() });
  expect("저장소 B용 메시지를 저장소 A에 제출", await post(A, { message: msgForB, signature: await handlerA.signMessage(msgForB) }), 401);
  const n3 = await (await fetch(`${A}/auth/nonce`)).json();
  const forged = formatMessage({ domain: n3.domain, address: handlerB.address, statement: n3.statement, uri: n3.uri, chainId: n3.chainId, nonce: n3.nonce, issuedAt: new Date().toISOString(), expirationTime: new Date(Date.now() + 60000).toISOString() });
  expect("다른 사람 주소로 된 메시지에 내 키로 서명", await post(A, { message: forged, signature: await handlerA.signMessage(forged) }), 401);
  expect("로그인 없이 다운로드", (await fetch(`${A}/files/${id}`)).status, 401);

  const hA = await session(A, handlerA);
  const hB = await session(A, handlerB);
  const hX = await session(A, outsider);

  console.log("— 업로드");
  expect("보관자가 아닌 B 담당자의 업로드", await upload(A, hB, id, file), 403);
  expect("보관자가 다른 파일 업로드", await upload(A, hA, id, tampered), 400);
  expect("보관자(A 분석가)가 원본 업로드", await upload(A, hA, id, file), 200);

  console.log("— 인계 요청 전 다운로드");
  const d0 = await download(A, hB, id);
  expect("요청이 없을 때 B 담당자의 다운로드", d0.status, 403);
  console.log(`   서버 응답: ${d0.error}`);
  expect("관계없는 계정의 다운로드", (await download(A, hX, id)).status, 403);
  expect("보관자 본인의 다운로드", (await download(A, hA, id)).status, 200);

  console.log("— A 분석가가 B 담당자에게 인계 요청");
  const nonce = C.randomNonce();
  await (await custody.connect(handlerA).offerTransfer(id, handlerB.address, nonce, C.commitmentOf(file, nonce), a.cred, a.sig)).wait();
  const d1 = await download(A, hB, id);
  expect("요청의 받는 사람(B 담당자) 다운로드", d1.status, 200);
  expect("내려받은 파일 해시 = 등록 해시", d1.sha256, fileHash);
  expect("관계없는 계정의 다운로드", (await download(A, hX, id)).status, 403);

  console.log("— B 담당자가 받은 파일로 수신 확인");
  const e = await custody.evidences(id);
  await (await custody.connect(handlerB).acceptTransfer(id, C.possessionProof(file, e.nonce), b.cred, b.sig)).wait();
  expect("이전 보관자(A 분석가)의 다운로드", (await download(A, hA, id)).status, 403);
  expect("새 보관자(B 담당자)의 다운로드", (await download(A, hB, id)).status, 200);
  const hB2 = await session(B, handlerB);
  expect("새 보관자가 자기 기관 저장소 B에 업로드", await upload(B, hB2, id, file), 200);
  expect("A 분석가가 저장소 B에서 다운로드", (await download(B, await session(B, handlerA), id)).status, 403);

  console.log(failures ? `실패 ${failures}건` : "모두 통과");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
