// 컨트랙트의 커스텀 에러를 찾아 분류와 한국어 문구로 바꾼다.
import { evidentiaInterface } from "./wallet";

const CRED = "자격 없음";
const FILE = "파일 변경";
const STATE = "처리 불가";
const WITNESS = "참관 서명 거부";
const AUTH = "권한 없음";

export const ERROR_INFO = {
  NotOperator: [AUTH, "운영자 DID의 키만 할 수 있습니다."],
  InvalidIdentity: [STATE, "DID(주소)가 비어 있거나 올바르지 않습니다."],
  InvalidRoleMask: [STATE, "허용 역할을 하나 이상 골라야 합니다."],
  IssuerAlreadyRegistered: [STATE, "이미 활성 발급 기관입니다. 해제된 기관만 다시 등록할 수 있습니다."],
  CredentialBeforeReinstatement: [CRED, "기관이 다시 등록되기 전에 효력이 시작된 자격입니다. 재등록 뒤에 새로 발급받아야 합니다."],
  NotRegisteredIssuer: [CRED, "자격을 발급한 기관이 등록되지 않았거나 해제되었습니다."],
  NotIssuerController: [AUTH, "이 자격을 발급한 기관 DID의 키만 폐기할 수 있습니다."],
  InvalidCredentialSignature: [CRED, "자격의 서명이 발급 기관 DID의 키가 아닙니다 (위조이거나, 기관이 키를 바꾼 뒤 옛 키로 서명한 자격)."],
  RoleNotPermittedForIssuer: [CRED, "이 기관은 이 역할의 자격을 발급할 수 없습니다."],
  CredentialNotYetValid: [CRED, "자격의 시작 시각이 아직 오지 않았습니다."],
  CredentialExpired: [CRED, "자격의 유효기간이 지났습니다."],
  CredentialRevoked: [CRED, "자격이 폐기되었습니다 (발급 기관 또는 본인이 폐기)."],
  NotCredentialHolder: [CRED, "이 자격은 로그인한 DID의 것이 아니거나, 지금 키가 이 DID를 대신할 수 없습니다."],
  WrongCase: [CRED, "자격의 사건이 이 증거의 사건과 다릅니다."],
  WrongRole: [CRED, "이 일을 할 수 있는 역할의 자격이 아닙니다 (예: 참관인 자격으로 등록)."],
  AlreadyRevoked: [STATE, "이미 폐기된 자격입니다."],
  InvalidFileHash: [STATE, "파일 해시가 비어 있습니다."],
  AcquiredInFuture: [STATE, "신고한 수집 일시가 현재보다 미래입니다."],
  AlreadyRegistered: [STATE, "같은 사건에 같은 파일(해시)이 이미 등록되어 있습니다."],
  InvalidWitnessSignature: [WITNESS, "참관 서명이 이 등록 내용에 대한 참관인 DID의 서명이 아닙니다."],
  WitnessIsCollector: [WITNESS, "참관인이 등록자 본인이거나 등록자의 키로 서명했습니다. 다른 사람이 참관해야 합니다."],
  EvidenceNotFound: [STATE, "등록되지 않은 증거입니다."],
  NotCustodian: [STATE, "현재 보관자만 할 수 있습니다."],
  TransferPending: [STATE, "이미 진행 중인 인계 요청이 있습니다. 먼저 취소하세요."],
  NoPendingTransfer: [STATE, "진행 중인 인계 요청이 없습니다."],
  InvalidRecipient: [STATE, "받을 사람 DID가 올바르지 않습니다 (비어 있거나 본인)."],
  InvalidCommitment: [STATE, "보유 증명 값이 비어 있습니다."],
  NotRecipient: [STATE, "이 인계 요청의 받는 사람이 아니거나, 지금 키가 받는 사람 DID를 대신할 수 없습니다."],
  PossessionProofMismatch: [FILE, "보유 증명 불일치: 선택한 파일이 보낸 사람이 넘기려던 파일과 다릅니다."],
  InvalidReportHash: [STATE, "보고서 해시가 비어 있습니다."],
};

function findRevertName(err) {
  const seen = new Set();
  const stack = [err];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object" || seen.has(cur)) continue;
    seen.add(cur);
    if (cur.revert?.name) return cur.revert.name;
    for (const v of Object.values(cur)) {
      if (typeof v === "string" && /^0x[0-9a-fA-F]{8}/.test(v)) {
        try {
          const parsed = evidentiaInterface.parseError(v);
          if (parsed) return parsed.name;
        } catch {}
      } else if (v && typeof v === "object") {
        stack.push(v);
      }
    }
  }
  return null;
}

/// { category, message, code } 로 바꾼다
export function explainError(err) {
  const name = findRevertName(err);
  if (name && ERROR_INFO[name]) return { category: ERROR_INFO[name][0], message: ERROR_INFO[name][1], code: name };
  const text = `${err?.shortMessage || ""} ${err?.message || ""} ${err?.info?.error?.message || ""}`;
  if (err?.code === "ACTION_REJECTED" || err?.code === 4001 || /user rejected|User denied/i.test(text)) {
    return { category: "취소됨", message: "MetaMask에서 요청을 거절했습니다.", code: null };
  }
  if (/bad_actor/.test(text)) return { category: AUTH, message: "DID의 현재 키만 할 수 있습니다 (DID 레지스트리).", code: "bad_actor" };
  if (/not authorized to send/i.test(text)) return { category: "네트워크 거부", message: "허용 목록에 없는 계정이라 노드가 트랜잭션을 거부했습니다.", code: null };
  if (/허용되지 않습니다/.test(text)) return { category: "네트워크 거부", message: "게이트웨이 RPC 방화벽이 막은 요청입니다.", code: null };
  return { category: "오류", message: err?.shortMessage || err?.message || String(err), code: null };
}
