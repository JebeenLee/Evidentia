// 저장소 접근 제어 확인. 저장소 A(4001)와 B(4002)가 떠 있어야 한다. 사용: npm run storage:check
// 시연 계정과 겹치지 않도록 새 지갑을 만들어 운영자 키로 잔액을 보내고, 확인용 기관·사건·파일을 매번 새로 만든다 (여러 번 돌려도 된다).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { ethers } = require("ethers");
const { login } = require("./client");
const { formatMessage } = require("./siwe");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });

const ROOT = path.resolve(__dirname, "..");
const E = require(path.join(ROOT, "scripts/lib/evidentia"));
const A = "http://localhost:4001";
const B = "http://localhost:4002";
const CHAIN_ID = 20261;
const rpc = new ethers.JsonRpcProvider(process.env.BESU_RPC_URL || "http://127.0.0.1:8545", CHAIN_ID, { staticNetwork: true });
const operator = new ethers.Wallet(process.env.DEMO_OPERATOR_KEY, rpc);
const deployed = JSON.parse(fs.readFileSync(path.join(ROOT, "ignition/deployments/chain-20261/deployed_addresses.json"), "utf8"));
const abi = (rel) => require(path.join(ROOT, "artifacts", rel)).abi;
const ev = new ethers.Contract(deployed["EvidentiaModule#Evidentia"], abi("contracts/Evidentia.sol/Evidentia.json"), operator);
const regAbi = abi("ethr-did-registry/contracts/EthereumDIDRegistry.sol/EthereumDIDRegistry.json");
const registry = new ethers.Contract(deployed["EvidentiaModule#EthereumDIDRegistry"], regAbi, rpc);
const dom = E.domain(CHAIN_ID, ev.target);

let failures = 0;
function expect(label, got, want) {
  const ok = got === want;
  if (!ok) failures++;
  console.log(`${ok ? "✔" : "✘"} ${label}: ${got}${ok ? "" : ` (기대 ${want})`}`);
}

const header = async (server, wallet, did) => ({ Authorization: `Bearer ${(await login(server, wallet, did)).token}` });
const upload = async (server, h, id, body) =>
  (await fetch(`${server}/files/${id}`, { method: "POST", headers: { ...h, "Content-Type": "application/octet-stream" }, body })).status;
async function download(server, h, id) {
  const r = await fetch(`${server}/files/${id}`, { headers: h });
  return { status: r.status, body: r.ok ? Buffer.from(await r.arrayBuffer()) : null };
}
async function loginStatus(server, wallet, fields = {}, did) {
  const n = await (await fetch(`${server}/auth/nonce`)).json();
  const message = formatMessage({
    domain: n.domain,
    address: wallet.address,
    statement: n.statement,
    uri: n.uri,
    chainId: n.chainId,
    nonce: n.nonce,
    issuedAt: new Date().toISOString(),
    expirationTime: new Date(Date.now() + 300000).toISOString(),
    resources: did ? [did] : [],
    ...fields,
  });
  const signature = await wallet.signMessage(message);
  const post = () => fetch(`${server}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, signature }) });
  return { first: (await post()).status, again: (await post()).status };
}

async function fund() {
  const w = ethers.Wallet.createRandom().connect(rpc);
  await (await operator.sendTransaction({ to: w.address, value: ethers.parseEther("5") })).wait();
  return w;
}

async function main() {
  const issuer = await fund();
  const handlerA = await fund();
  const handlerB = await fund();
  const outsider = await fund();
  const newKey = await fund();
  await (await ev.registerIssuer(issuer.address, "저장소 확인용 기관", E.roleMask(E.ROLE.HANDLER))).wait();
  const caseName = `저장소-확인-${Date.now()}`;
  const caseId = E.caseIdOf(caseName);
  const now = BigInt((await rpc.getBlock("latest")).timestamp);
  const credOf = async (subject) => {
    const cred = { id: E.newCredentialId(), issuer: issuer.address, subject: subject.address, role: E.ROLE.HANDLER, caseId, validFrom: now - 60n, validUntil: now + 86400n };
    return { cred, sig: await E.signCredential(issuer, dom, cred) };
  };
  const credA = await credOf(handlerA);
  const credB = await credOf(handlerB);

  const file = crypto.randomBytes(64 * 1024);
  const tampered = Buffer.from(file);
  tampered[100] ^= 1;
  const fileHash = E.fileHash(file);
  await (await ev.connect(handlerA).registerEvidence(fileHash, now - 10n, "t", "s", credA.cred, credA.sig, E.EMPTY_WITNESS)).wait();
  const id = await ev.evidenceId(fileHash, caseId);
  console.log(`확인용 증거 ${id}`);

  const hA = await header(A, handlerA);
  const hB = await header(B, handlerB);
  const hOut = await header(A, outsider);
  expect("A 저장소: 보관자가 아닌 사람의 업로드", await upload(A, hOut, id, file), 403);
  expect("A 저장소: 보관자의 다른 파일 업로드", await upload(A, hA, id, tampered), 400);
  expect("A 저장소: 보관자 A의 원본 업로드", await upload(A, hA, id, file), 200);
  expect("B 저장소: 보관자 A의 원본 업로드", await upload(B, await header(B, handlerA), id, file), 200);

  expect("인계 요청 전 B의 다운로드 (완료 기준)", (await download(A, await header(A, handlerB), id)).status, 403);
  expect("외부인의 다운로드", (await download(A, await header(A, outsider), id)).status, 403);

  const nonce = E.randomNonce();
  await (await ev.connect(handlerA).offerTransfer(id, handlerB.address, nonce, E.commitmentOf(file, nonce), credA.cred, credA.sig)).wait();
  const got = await download(A, await header(A, handlerB), id);
  expect("인계 요청을 받은 B의 다운로드", got.status, 200);
  expect("받은 파일의 해시가 등록 해시와 같음", got.body && E.fileHash(got.body) === fileHash, true);

  await (await ev.connect(handlerB).acceptTransfer(id, E.possessionProof(got.body, nonce), credB.cred, credB.sig)).wait();
  expect("수신 확인 뒤 이전 보관자 A의 다운로드", (await download(A, hA, id)).status, 403);
  expect("수신 확인 뒤 보관자 B의 다운로드", (await download(B, hB, id)).status, 200);

  console.log("\n[DID 로그인]");
  const normal = await loginStatus(A, outsider);
  expect("정상 로그인", normal.first, 200);
  expect("같은 nonce 재사용", normal.again, 401);
  expect("다른 저장소용 메시지", (await loginStatus(A, outsider, { domain: "localhost:4002", uri: B })).first, 401);
  expect("남의 DID로 로그인", (await loginStatus(A, outsider, {}, E.didOf(CHAIN_ID, handlerB.address))).first, 401);
  expect("로그인 없이 다운로드", (await download(A, {}, id)).status, 401);

  console.log("\n[DID 키 교체]");
  await (await registry.connect(handlerB).changeOwner(handlerB.address, newKey.address)).wait();
  expect("키 교체 뒤 옛 키의 세션", (await download(B, hB, id)).status, 401);
  expect("옛 키로 다시 로그인", (await loginStatus(B, handlerB, {}, E.didOf(CHAIN_ID, handlerB.address))).first, 401);
  const hNew = await header(B, newKey, E.didOf(CHAIN_ID, handlerB.address));
  expect("새 키로 같은 DID 로그인 후 보관자 다운로드", (await download(B, hNew, id)).status, 200);

  console.log(failures ? `\n${failures}개 실패` : "\n모두 통과");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
