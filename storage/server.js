// 기관별 증거 파일 저장소. DID로 로그인하고, 체인(Evidentia)을 읽어 내려받을 권한을 정한다.
// 서버에는 개인키가 없고 루트 .env도 읽지 않는다. 설정은 환경변수로만 받는다.
// 사용: PORT=4001 ORG_NAME="포렌식 업체 A" STORAGE_DIR=storage/data/org-a node storage/server.js
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { ethers } = require("ethers");
const { parseMessage } = require("./siwe");

const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.PORT || 4001);
const ORG_NAME = process.env.ORG_NAME || `기관 저장소 ${PORT}`;
const ORIGIN = process.env.PUBLIC_ORIGIN || `http://localhost:${PORT}`;
const DOMAIN = new URL(ORIGIN).host;
const RPC_URL = process.env.STORAGE_RPC_URL || "http://127.0.0.1:8545"; // 기관 내부망의 노드
const CHAIN_ID = Number(process.env.STORAGE_CHAIN_ID || 20261);
const STORAGE_DIR = path.resolve(ROOT, process.env.STORAGE_DIR || `storage/data/${PORT}`);
const NONCE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 30 * 60 * 1000;

function evidentiaAddress() {
  if (process.env.EVIDENTIA_ADDRESS) return process.env.EVIDENTIA_ADDRESS;
  const f = path.join(ROOT, "ignition", "deployments", `chain-${CHAIN_ID}`, "deployed_addresses.json");
  return JSON.parse(fs.readFileSync(f, "utf8"))["EvidentiaModule#Evidentia"];
}

const abi = require(path.join(ROOT, "artifacts/contracts/Evidentia.sol/Evidentia.json")).abi;
const provider = new ethers.JsonRpcProvider(RPC_URL, CHAIN_ID, { staticNetwork: true });
const evidentia = new ethers.Contract(evidentiaAddress(), abi, provider);
fs.mkdirSync(STORAGE_DIR, { recursive: true });

const nonces = new Map(); // nonce -> 만료 시각 (한 번 쓰면 지운다)
const sessions = new Map(); // token -> { identity, signer, exp }

const log = (...a) => console.log(new Date().toISOString(), `[${ORG_NAME}]`, ...a);
const fail = (res, status, message) => res.status(status).json({ error: message });
const isId = (s) => /^0x[0-9a-fA-F]{64}$/.test(s);
const didOf = (a) => `did:ethr:0x${CHAIN_ID.toString(16)}:${a}`;

function parseDid(did) {
  const m = /^did:ethr:(0x[0-9a-fA-F]+):(0x[0-9a-fA-F]{40})$/.exec(did);
  if (!m) throw new Error(`did:ethr 형식이 아닙니다: ${did}`);
  if (BigInt(m[1]) !== BigInt(CHAIN_ID)) throw new Error("다른 체인의 DID입니다");
  return ethers.getAddress(m[2]);
}

const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.get("/", (req, res) => res.json({ org: ORG_NAME, domain: DOMAIN, chainId: CHAIN_ID, evidentia: evidentia.target }));

app.get("/auth/nonce", (req, res) => {
  const nonce = crypto.randomBytes(12).toString("hex");
  nonces.set(nonce, Date.now() + NONCE_TTL_MS);
  res.json({ nonce, domain: DOMAIN, uri: ORIGIN, chainId: CHAIN_ID, statement: `${ORG_NAME} 증거 저장소에 DID로 로그인합니다.` });
});

app.post("/auth/login", express.json(), async (req, res) => {
  const { message, signature } = req.body || {};
  try {
    const m = parseMessage(message);
    if (m.domain !== DOMAIN || m.uri !== ORIGIN) return fail(res, 401, "다른 저장소용 로그인 메시지입니다");
    if (m.version !== "1" || Number(m.chainId) !== CHAIN_ID) return fail(res, 401, "버전 또는 체인 ID가 다릅니다");
    const nonceExp = nonces.get(m.nonce);
    nonces.delete(m.nonce); // 일회용: 성공하든 실패하든 다시 쓸 수 없다
    if (!nonceExp || nonceExp < Date.now()) return fail(res, 401, "nonce가 없거나 이미 사용·만료되었습니다");
    if (!m.expirationTime || Date.parse(m.expirationTime) < Date.now()) return fail(res, 401, "로그인 메시지가 만료되었습니다");
    const signer = ethers.verifyMessage(message, signature);
    if (signer !== ethers.getAddress(m.address)) return fail(res, 401, "서명한 키가 메시지의 주소와 다릅니다");
    const dids = m.resources.filter((r) => r.startsWith("did:"));
    const identity = dids.length ? parseDid(dids[0]) : signer;
    // DID 문서의 인증 키(소유 키 또는 sigAuth 위임)인지 체인에서 확인한다
    if (!(await evidentia.isController(identity, signer))) return fail(res, 401, "이 키는 해당 DID를 대신할 수 없습니다");
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(token, { identity, signer, exp: Date.now() + SESSION_TTL_MS });
    log("로그인", didOf(identity), `키 ${signer}`);
    res.json({ token, did: didOf(identity), expiresInSec: SESSION_TTL_MS / 1000 });
  } catch (e) {
    fail(res, 401, `로그인 실패: ${e.message}`);
  }
});

async function auth(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  const s = sessions.get(token);
  if (!s || s.exp < Date.now()) return fail(res, 401, "로그인이 필요합니다");
  // DID 키가 바뀌면 옛 키의 세션은 바로 끝낸다
  if (!(await evidentia.isController(s.identity, s.signer))) {
    sessions.delete(token);
    return fail(res, 401, "DID 키가 바뀌었습니다. 다시 로그인하세요");
  }
  req.identity = s.identity;
  next();
}

async function evidence(id) {
  const e = await evidentia.evidences(id);
  return { fileHash: e.fileHash, custodian: e.custodian, pendingTo: e.pendingTo };
}

// 업로드: 현재 보관자만, 등록된 해시와 같은 파일만
app.post("/files/:id", auth, express.raw({ type: "application/octet-stream", limit: "1gb" }), async (req, res) => {
  const { id } = req.params;
  if (!isId(id)) return fail(res, 400, "증거 id 형식이 아닙니다");
  const e = await evidence(id);
  if (e.custodian === ethers.ZeroAddress) return fail(res, 404, "체인에 등록되지 않은 증거입니다");
  if (e.custodian !== req.identity) {
    log("업로드 거부(보관자 아님)", didOf(req.identity), id);
    return fail(res, 403, "현재 보관자만 업로드할 수 있습니다");
  }
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const hash = "0x" + crypto.createHash("sha256").update(body).digest("hex");
  if (hash !== e.fileHash) return fail(res, 400, `파일 해시가 등록된 해시와 다릅니다 (${hash})`);
  fs.writeFileSync(path.join(STORAGE_DIR, `${id}.bin`), body);
  log("업로드", didOf(req.identity), id, `${body.length}바이트`);
  res.json({ ok: true, id, size: body.length, sha256: hash });
});

// 다운로드: 체인에서 현재 보관자이거나 진행 중인 인계의 받는 사람일 때만
app.get("/files/:id", auth, async (req, res) => {
  const { id } = req.params;
  if (!isId(id)) return fail(res, 400, "증거 id 형식이 아닙니다");
  const e = await evidence(id);
  const role = req.identity === e.custodian ? "현재 보관자" : req.identity === e.pendingTo ? "인계 요청의 받는 사람" : null;
  if (!role) {
    log("다운로드 거부", didOf(req.identity), id);
    return fail(res, 403, "현재 보관자나 진행 중인 인계 요청의 받는 사람만 내려받을 수 있습니다");
  }
  const f = path.join(STORAGE_DIR, `${id}.bin`);
  if (!fs.existsSync(f)) return fail(res, 404, "이 저장소에 없는 파일입니다");
  log("다운로드", didOf(req.identity), `(${role})`, id);
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("X-Access-Role", encodeURIComponent(role));
  res.send(fs.readFileSync(f));
});

app.listen(PORT, "127.0.0.1", () => log(`${ORIGIN} 시작 (Evidentia ${evidentia.target}, 노드 ${RPC_URL}, 저장 위치 ${path.relative(ROOT, STORAGE_DIR)})`));
