// 테스트와 시연 스크립트에서 공통으로 쓰는 EIP-712 서명·해시 도우미. 웹도 같은 방식으로 만든다.
const { ethers } = require("ethers");

const CREDENTIAL_TYPES = {
  Credential: [
    { name: "holder", type: "address" },
    { name: "caseId", type: "bytes32" },
    { name: "role", type: "uint8" },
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

const ROLE = { HANDLER: 1, WITNESS: 2 };

function domain(chainId, verifyingContract) {
  return { name: "CustodyChain", version: "1", chainId, verifyingContract };
}

function caseIdOf(caseName) {
  return ethers.keccak256(ethers.toUtf8Bytes(caseName));
}

async function signCredential(issuer, dom, cred) {
  return issuer.signTypedData(dom, CREDENTIAL_TYPES, cred);
}

function credentialDigest(dom, cred) {
  return ethers.TypedDataEncoder.hash(dom, CREDENTIAL_TYPES, cred);
}

async function signAcquisition(witness, dom, acq) {
  return witness.signTypedData(dom, ACQUISITION_TYPES, acq);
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

const EMPTY_WITNESS = {
  signature: "0x",
  cred: { holder: ethers.ZeroAddress, caseId: ethers.ZeroHash, role: 0, validUntil: 0 },
  credSignature: "0x",
};

module.exports = {
  CREDENTIAL_TYPES,
  ACQUISITION_TYPES,
  ROLE,
  domain,
  caseIdOf,
  signCredential,
  credentialDigest,
  signAcquisition,
  fileHash,
  possessionProof,
  commitmentOf,
  randomNonce,
  EMPTY_WITNESS,
};
