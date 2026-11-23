// scripts/lib/custody.js와 같은 계산을 브라우저에서 한다. 파일은 어디로도 보내지 않는다.
import { ethers } from "ethers";

export const CREDENTIAL_TYPES = {
  Credential: [
    { name: "holder", type: "address" },
    { name: "caseId", type: "bytes32" },
    { name: "role", type: "uint8" },
    { name: "validUntil", type: "uint64" },
  ],
};

export const ROLE_LABEL = { 1: "취급자", 2: "참관인" };

export const EMPTY_WITNESS = {
  signature: "0x",
  cred: { holder: ethers.ZeroAddress, caseId: ethers.ZeroHash, role: 0, validUntil: 0 },
  credSignature: "0x",
};

export function domain(chainId, verifyingContract) {
  return { name: "CustodyChain", version: "1", chainId: BigInt(chainId), verifyingContract };
}

export const caseIdOf = (caseName) => ethers.keccak256(ethers.toUtf8Bytes(caseName));

export async function readFileBytes(file) {
  return new Uint8Array(await file.arrayBuffer());
}

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return ethers.hexlify(new Uint8Array(digest));
}

export async function possessionProof(fileBytes, nonce) {
  const nonceBytes = ethers.getBytes(nonce);
  const buf = new Uint8Array(fileBytes.length + nonceBytes.length);
  buf.set(fileBytes, 0);
  buf.set(nonceBytes, fileBytes.length);
  return sha256Hex(buf);
}

export async function commitmentOf(fileBytes, nonce) {
  return ethers.keccak256(await possessionProof(fileBytes, nonce));
}

export const randomNonce = () => ethers.hexlify(crypto.getRandomValues(new Uint8Array(32)));

export const credentialDigest = (dom, cred) => ethers.TypedDataEncoder.hash(dom, CREDENTIAL_TYPES, cred);

// 자격 JSON (scripts/demo-setup.js와 같은 형식)
export function buildCredentialJson({ cred, signature, caseName, issuer, issuerName, dom, label }) {
  return {
    type: "CustodyCredential",
    label: label || `${ROLE_LABEL[cred.role] || "역할 " + cred.role} 자격`,
    caseName,
    issuer,
    issuerName,
    credential: { holder: cred.holder, caseId: cred.caseId, role: Number(cred.role), validUntil: cred.validUntil.toString() },
    signature,
    digest: credentialDigest(dom, cred),
    domain: { name: dom.name, version: dom.version, chainId: dom.chainId.toString(), verifyingContract: dom.verifyingContract },
  };
}

export function parseCredentialJson(text) {
  const json = JSON.parse(text);
  const c = json?.credential;
  if (json?.type !== "CustodyCredential" || !c || !json.signature) throw new Error("자격 JSON 형식이 아닙니다.");
  return {
    json,
    cred: { holder: ethers.getAddress(c.holder), caseId: c.caseId, role: Number(c.role), validUntil: BigInt(c.validUntil) },
    sig: json.signature,
  };
}

export function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// JSON에 적힌 값 대신 서명에서 발급자를 복원하고 다이제스트를 다시 계산한다.
export function inspectCredential(dom, parsed) {
  const issuer = ethers.verifyTypedData(dom, CREDENTIAL_TYPES, parsed.cred, parsed.sig);
  return { issuer, digest: credentialDigest(dom, parsed.cred) };
}

export const ACQUISITION_TYPES = {
  Acquisition: [
    { name: "fileHash", type: "bytes32" },
    { name: "caseId", type: "bytes32" },
    { name: "collector", type: "address" },
    { name: "acquiredAt", type: "uint64" },
  ],
};

// 등록자가 만들어 참관인에게 넘기는 서명 요청
export function buildWitnessRequest({ caseName, fileHash, caseId, collector, acquiredAt, tool, target, dom }) {
  return {
    type: "AcquisitionSignRequest",
    caseName,
    acquisition: { fileHash, caseId, collector, acquiredAt: acquiredAt.toString() },
    tool,
    target,
    domain: { name: dom.name, version: dom.version, chainId: dom.chainId.toString(), verifyingContract: dom.verifyingContract },
  };
}

export function parseAcquisition(a) {
  return { fileHash: a.fileHash, caseId: a.caseId, collector: ethers.getAddress(a.collector), acquiredAt: BigInt(a.acquiredAt) };
}

export function parseWitnessRequest(text) {
  const json = JSON.parse(text);
  if (json?.type !== "AcquisitionSignRequest" || !json.acquisition) throw new Error("참관 서명 요청 JSON 형식이 아닙니다.");
  return { json, acquisition: parseAcquisition(json.acquisition) };
}

// 참관인이 서명해 돌려주는 결과: 요청 + 참관 서명 + 참관인의 자격 JSON
export function buildWitnessResult({ request, witness, signature, credentialJson }) {
  return { type: "AcquisitionWitness", request, witness, signature, credential: credentialJson };
}

export function parseWitnessResult(dom, text) {
  const json = JSON.parse(text);
  if (json?.type !== "AcquisitionWitness" || !json.request || !json.signature || !json.credential) throw new Error("참관 서명 결과 JSON 형식이 아닙니다.");
  const acquisition = parseAcquisition(json.request.acquisition);
  const witness = ethers.verifyTypedData(dom, ACQUISITION_TYPES, acquisition, json.signature);
  const cred = parseCredentialJson(JSON.stringify(json.credential));
  return { json, acquisition, witness, signature: json.signature, cred };
}
