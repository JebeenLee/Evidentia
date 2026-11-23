import { ethers } from "ethers";
import { readContract, blockTime, issuerInfo } from "./chain";

// 기록에 쓰인 자격의 상태. 기록 당시(블록 시각 기준)와 현재를 나눠 본다.
export async function credentialStatus(issuerAddr, digest, recordTime) {
  const issuer = await issuerInfo(issuerAddr);
  const revokedAt = Number(await readContract.revokedAt(issuerAddr, digest));
  const removedAt = issuer?.removedAt || 0;
  const atRecord = (revokedAt === 0 || revokedAt > recordTime) && (removedAt === 0 || removedAt > recordTime) && (issuer?.registeredAt || 0) <= recordTime;
  return { issuer, digest, revokedAt, removedAt, atRecord, currentlyValid: revokedAt === 0 && removedAt === 0 };
}

export const EVENT_LABEL = {
  EvidenceRegistered: "등록",
  TransferRequested: "인계 요청",
  TransferCancelled: "요청 취소",
  TransferCompleted: "수신 확인",
  ReportAttached: "보고서 연결",
};

// 증거 id의 이력을 블록 순서대로. 각 줄에 블록 시각과 자격 발급자 정보를 붙인다.
export async function readHistory(id) {
  const rows = [];
  for (const name of Object.keys(EVENT_LABEL)) {
    const logs = await readContract.queryFilter(readContract.filters[name](id), 0, "latest");
    for (const l of logs) rows.push({ name, blockNumber: l.blockNumber, logIndex: l.index, txHash: l.transactionHash, args: l.args });
  }
  rows.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  for (const r of rows) {
    r.time = await blockTime(r.blockNumber);
    r.issuer = r.args.issuer ? await issuerInfo(r.args.issuer) : null;
    r.cred = r.args.credDigest ? await credentialStatus(r.args.issuer, r.args.credDigest, r.time) : null;
    r.witness =
      r.name === "EvidenceRegistered" && r.args.witness !== ethers.ZeroAddress
        ? { address: r.args.witness, ...(await credentialStatus(r.args.witnessIssuer, r.args.witnessCredDigest, r.time)) }
        : null;
  }
  return rows;
}

export async function evidenceState(id) {
  const e = await readContract.evidences(id);
  return {
    id,
    fileHash: e.fileHash,
    caseId: e.caseId,
    custodian: e.custodian,
    pendingTo: e.pendingTo,
    nonce: e.nonce,
    commitment: e.commitment,
    requestedAt: Number(e.requestedAt),
    seq: Number(e.seq),
  };
}
