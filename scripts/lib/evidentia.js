// Evidentia 공통 도우미: did:ethr 식별자, EIP-712 자격·참관 서명, W3C VC 변환, 보유 증명.
// 테스트, 시연 스크립트, 게이트웨이가 쓴다. 웹(web/src/lib)도 같은 규칙으로 만든다.
const { ethers } = require("ethers");

const ROLE = { HANDLER: 1, WITNESS: 2, VIEWER: 3 };
const ROLE_NAME = { 1: "handler", 2: "witness", 3: "viewer" };
const ROLE_BY_NAME = { handler: 1, witness: 2, viewer: 3 };

const CREDENTIAL_TYPES = {
  Credential: [
    { name: "id", type: "bytes32" },
    { name: "issuer", type: "address" },
    { name: "subject", type: "address" },
    { name: "role", type: "uint8" },
    { name: "caseId", type: "bytes32" },
    { name: "validFrom", type: "uint64" },
    { name: "validUntil", type: "uint64" },
  ],
};

const ACQUISITION_TYPES = {
  Acquisition: [
    { name: "fileHash", type: "bytes32" },
    { name: "caseId", type: "bytes32" },
    { name: "collector", type: "address" },
    { name: "acquiredAt", type: "uint64" },
  ],
};

// ERC-1056 위임 종류 (컨트랙트의 bytes32 "sigAuth", "veriKey"와 같은 값)
const DELEGATE = {
  SIG_AUTH: ethers.encodeBytes32String("sigAuth"),
  VERI_KEY: ethers.encodeBytes32String("veriKey"),
};

// 컨트랙트 checkCredential의 CredentialStatus 순서
const CREDENTIAL_STATUS = ["Valid", "IssuerNotActive", "BadSignature", "RoleNotPermitted", "NotYetValid", "Expired", "Revoked", "BeforeReinstatement"];

const VC_TYPE = "EvidentiaCaseCredential";
const PROOF_TYPE = "EvidentiaEip712Signature";

function roleMask(...roles) {
  return roles.reduce((m, r) => m | (1 << r), 0);
}

function domain(chainId, verifyingContract) {
  return { name: "Evidentia", version: "1", chainId: BigInt(chainId), verifyingContract };
}

// ---------- did:ethr ----------

// did:ethr:<0x체인ID>:<주소>. ethr-did-resolver는 네트워크 자리에 16진수 체인 ID를 받는다.
function didOf(chainId, address) {
  return `did:ethr:0x${BigInt(chainId).toString(16)}:${ethers.getAddress(address)}`;
}

function parseDid(did) {
  const m = /^did:ethr:(?:(0x[0-9a-fA-F]+|[a-zA-Z0-9_-]+):)?(0x[0-9a-fA-F]{40})$/.exec(String(did).trim());
  if (!m) throw new Error(`did:ethr 형식이 아니다: ${did}`);
  const network = m[1];
  const chainId = network && network.startsWith("0x") ? BigInt(network) : undefined;
  return { network, chainId, address: ethers.getAddress(m[2]) };
}

// ---------- 해시, 사건 ----------

function caseIdOf(caseName) {
  return ethers.keccak256(ethers.toUtf8Bytes(caseName));
}

function newCredentialId() {
  return ethers.hexlify(ethers.randomBytes(32));
}

function fileHash(bytes) {
  return ethers.sha256(bytes);
}

function possessionProof(fileBytes, nonce) {
  return ethers.sha256(ethers.concat([fileBytes, nonce]));
}

function commitmentOf(fileBytes, nonce) {
  return ethers.keccak256(possessionProof(fileBytes, nonce));
}

function randomNonce() {
  return ethers.hexlify(ethers.randomBytes(32));
}

// ---------- 서명 ----------

async function signCredential(signer, dom, cred) {
  return signer.signTypedData(dom, CREDENTIAL_TYPES, cred);
}

function credentialDigest(dom, cred) {
  return ethers.TypedDataEncoder.hash(dom, CREDENTIAL_TYPES, cred);
}

function recoverCredentialSigner(dom, cred, sig) {
  return ethers.verifyTypedData(dom, CREDENTIAL_TYPES, cred, sig);
}

async function signAcquisition(signer, dom, acq) {
  return signer.signTypedData(dom, ACQUISITION_TYPES, acq);
}

const EMPTY_CREDENTIAL = {
  id: ethers.ZeroHash,
  issuer: ethers.ZeroAddress,
  subject: ethers.ZeroAddress,
  role: 0,
  caseId: ethers.ZeroHash,
  validFrom: 0,
  validUntil: 0,
};

const EMPTY_WITNESS = { witness: ethers.ZeroAddress, signature: "0x", cred: EMPTY_CREDENTIAL, credSignature: "0x" };

// ---------- W3C Verifiable Credential ----------
// VC 데이터 모델 2.0의 모양을 따른다. proof는 EIP-712 서명이고, 서명 대상은 컨트랙트가 직접 검증할 수 있는
// Credential 필드다. 이름(기관 이름, 사건 이름)은 서명 대상이 아니므로 화면은 체인(기관 이름)과
// 해시(사건 이름 → caseId)로 다시 확인해야 한다.

const iso = (sec) => new Date(Number(sec) * 1000).toISOString();
const sec = (isoText) => {
  const ms = Date.parse(isoText);
  if (Number.isNaN(ms) || ms % 1000 !== 0) throw new Error(`시각 형식 오류: ${isoText}`);
  return BigInt(ms / 1000);
};

function toVerifiableCredential({ cred, signature, dom, issuerName, caseName, created }) {
  const chainId = dom.chainId;
  const message = {
    id: cred.id,
    issuer: ethers.getAddress(cred.issuer),
    subject: ethers.getAddress(cred.subject),
    role: Number(cred.role),
    caseId: cred.caseId,
    validFrom: cred.validFrom.toString(),
    validUntil: cred.validUntil.toString(),
  };
  return {
    "@context": ["https://www.w3.org/ns/credentials/v2"],
    id: `urn:evidentia:credential:${cred.id}`,
    type: ["VerifiableCredential", VC_TYPE],
    issuer: { id: didOf(chainId, cred.issuer), name: issuerName },
    validFrom: iso(cred.validFrom),
    validUntil: iso(cred.validUntil),
    credentialSubject: {
      id: didOf(chainId, cred.subject),
      role: ROLE_NAME[Number(cred.role)],
      case: { id: cred.caseId, name: caseName },
    },
    proof: {
      type: PROOF_TYPE,
      created: created ?? new Date().toISOString(),
      proofPurpose: "assertionMethod",
      verificationMethod: `${didOf(chainId, cred.issuer)}#controller`,
      eip712: {
        domain: { ...dom, chainId: dom.chainId.toString() },
        primaryType: "Credential",
        types: CREDENTIAL_TYPES,
        message,
      },
      proofValue: signature,
    },
  };
}

/// VC JSON에서 컨트랙트에 낼 Credential과 서명을 꺼낸다. 본문과 proof.eip712.message가 어긋나면 거부한다.
function fromVerifiableCredential(vc) {
  if (!vc || !Array.isArray(vc.type) || !vc.type.includes(VC_TYPE)) throw new Error("Evidentia 자격(VC)이 아니다");
  if (!vc.proof || vc.proof.type !== PROOF_TYPE) throw new Error("지원하지 않는 proof 형식");
  const issuer = parseDid(typeof vc.issuer === "string" ? vc.issuer : vc.issuer.id);
  const subject = parseDid(vc.credentialSubject.id);
  const role = ROLE_BY_NAME[vc.credentialSubject.role];
  if (!role) throw new Error(`알 수 없는 역할: ${vc.credentialSubject.role}`);
  const idMatch = /^urn:evidentia:credential:(0x[0-9a-fA-F]{64})$/.exec(vc.id);
  if (!idMatch) throw new Error("자격 id 형식 오류");
  const d = vc.proof.eip712.domain;
  const dom = { name: d.name, version: d.version, chainId: BigInt(d.chainId), verifyingContract: ethers.getAddress(d.verifyingContract) };
  if (issuer.chainId !== dom.chainId || subject.chainId !== dom.chainId) throw new Error("DID의 체인과 서명 도메인의 체인이 다르다");
  const cred = {
    id: idMatch[1].toLowerCase(),
    issuer: issuer.address,
    subject: subject.address,
    role,
    caseId: vc.credentialSubject.case.id,
    validFrom: sec(vc.validFrom),
    validUntil: sec(vc.validUntil),
  };
  const m = vc.proof.eip712.message;
  const same =
    m.id.toLowerCase() === cred.id &&
    ethers.getAddress(m.issuer) === cred.issuer &&
    ethers.getAddress(m.subject) === cred.subject &&
    Number(m.role) === cred.role &&
    m.caseId.toLowerCase() === cred.caseId.toLowerCase() &&
    BigInt(m.validFrom) === cred.validFrom &&
    BigInt(m.validUntil) === cred.validUntil;
  if (!same) throw new Error("VC 본문과 서명된 내용이 다르다");
  if (vc.credentialSubject.case.name !== undefined && caseIdOf(vc.credentialSubject.case.name) !== cred.caseId) {
    throw new Error("사건 이름과 사건 ID가 맞지 않는다");
  }
  return { cred, signature: vc.proof.proofValue, dom };
}

module.exports = {
  ROLE,
  ROLE_NAME,
  ROLE_BY_NAME,
  CREDENTIAL_TYPES,
  ACQUISITION_TYPES,
  DELEGATE,
  CREDENTIAL_STATUS,
  VC_TYPE,
  PROOF_TYPE,
  roleMask,
  domain,
  didOf,
  parseDid,
  caseIdOf,
  newCredentialId,
  fileHash,
  possessionProof,
  commitmentOf,
  randomNonce,
  signCredential,
  credentialDigest,
  recoverCredentialSigner,
  signAcquisition,
  EMPTY_CREDENTIAL,
  EMPTY_WITNESS,
  toVerifiableCredential,
  fromVerifiableCredential,
};
