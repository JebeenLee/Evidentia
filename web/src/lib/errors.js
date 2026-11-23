// 컨트랙트의 커스텀 에러를 찾아 한국어 메시지로 바꾼다.
import { iface } from "./chain";

const CRED = "자격 없음";
const FILE = "파일 변경";
const STATE = "처리 불가";
const WITNESS = "참관 서명 거부";

export const ERROR_INFO = {
  NotRegisteredIssuer: [CRED, "자격을 발급한 기관이 등록된 발급자가 아니거나 해제되었습니다. (서명이 이 컨트랙트용이 아니어도 이렇게 나옵니다)"],
  NotCredentialHolder: [CRED, "이 자격은 연결된 계정의 것이 아닙니다. 본인에게 발급된 자격 JSON을 불러오세요."],
  WrongCase: [CRED, "자격의 사건이 이 증거의 사건과 다릅니다."],
  CredentialExpired: [CRED, "자격의 유효기간이 지났습니다."],
  CredentialRevoked: [CRED, "자격이 폐기되었습니다 (발급 기관 또는 본인이 폐기)."],
  PossessionProofMismatch: [FILE, "보유 증명 불일치: 선택한 파일이 보낸 사람이 인계를 요청한 파일과 다릅니다. 파일이 바뀌었거나 다른 파일입니다."],
  AlreadyRegistered: [STATE, "같은 사건에 같은 파일(해시)이 이미 등록되어 있습니다."],
  NotCustodian: [STATE, "현재 보관자만 할 수 있습니다."],
  TransferPending: [STATE, "이미 진행 중인 인계 요청이 있습니다. 먼저 취소하세요."],
  NoPendingTransfer: [STATE, "진행 중인 인계 요청이 없습니다."],
  InvalidRecipient: [STATE, "받을 사람 주소가 올바르지 않습니다 (0 주소 또는 본인)."],
  NotRecipient: [STATE, "이 인계 요청의 받는 사람이 아닙니다."],
  IssuerAlreadyRegistered: [STATE, "이미 등록된(또는 해제된) 발급자 주소입니다."],
  AlreadyRevoked: [STATE, "이미 폐기된 자격입니다."],
  InvalidWitnessSignature: [WITNESS, "참관 서명의 형식이 올바르지 않습니다."],
  WitnessIsCollector: [WITNESS, "참관인이 등록자 본인입니다. 다른 사람이 참관 서명을 해야 합니다."],
  OwnableUnauthorizedAccount: [STATE, "운영자(컨트랙트 owner)만 할 수 있습니다."],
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
          const parsed = iface.parseError(v);
          if (parsed) return parsed.name;
        } catch {
          /* 에러 데이터가 아님 */
        }
      } else if (v && typeof v === "object") stack.push(v);
    }
    // MetaMask는 오류 본문을 JSON 문자열로 감싸기도 한다
    if (typeof cur.body === "string") {
      try {
        stack.push(JSON.parse(cur.body));
      } catch {
        /* 무시 */
      }
    }
  }
  return null;
}

export function explainError(err) {
  const name = findRevertName(err);
  if (name) {
    const [category, message] = ERROR_INFO[name] || [STATE, "컨트랙트가 거부했습니다."];
    return { name, category, message };
  }
  if (err?.code === "ACTION_REJECTED" || err?.code === 4001 || err?.info?.error?.code === 4001)
    return { name: null, category: "취소", message: "지갑에서 요청을 거부했습니다." };
  const text = err?.shortMessage || err?.message || String(err);
  if (/Sender account not authorized/i.test(JSON.stringify(err) || ""))
    return { name: null, category: "네트워크 거부", message: "이 계정은 네트워크의 허용 목록에 없어 트랜잭션을 보낼 수 없습니다." };
  return { name: null, category: "오류", message: text };
}
