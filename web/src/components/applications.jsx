// 신청 내역 표시와 검토(거절) 공통 부품
import { useState } from "react";
import { api } from "../lib/api";
import { Badge, Did } from "./ui";

export const ROLE_KO = { handler: "취급자", witness: "참관인", viewer: "조회자" };
const STATUS = { pending: ["대기", "warn"], approved: ["승인", "ok"], rejected: ["거절", "danger"], withdrawn: ["철회", "neutral"] };
const fmt = (iso) => (iso ? new Date(iso).toLocaleString("ko-KR") : "");

export function ApplicationStatus({ a }) {
  const [label, tone] = STATUS[a.status] || [a.status, "neutral"];
  return <Badge tone={tone}>{label}</Badge>;
}

/// 신청 내용 요약 (신청자 화면과 검토자 화면 공통)
export function ApplicationBody({ a, showApplicant = false }) {
  const p = a.payload;
  return (
    <>
      {showApplicant && (
        <p>
          신청자 <Did value={a.applicantDid} />
          {a.kind === "credential" && <> · {p.applicantName}</>}
        </p>
      )}
      {a.kind === "issuer" ? (
        <p>
          <strong>{p.reapply ? "기관 재등록" : "기관 등록"}</strong> · {p.name} · 원하는 역할 {p.roles.map((r) => ROLE_KO[r]).join(", ")} · 연락처 {p.contact}
        </p>
      ) : (
        <p>
          <strong>{ROLE_KO[p.role]} 자격</strong> · 사건 {p.caseName} · 발급 기관 {p.issuerName}
          {p.validUntil && <> · 희망 종료 {fmt(p.validUntil)}</>}
        </p>
      )}
      <p className="muted small">사유: {p.reason}</p>
      <p className="muted small">
        신청 {fmt(a.createdAt)}
        {a.decidedAt && <> · 처리 {fmt(a.decidedAt)}</>}
        {a.status === "approved" && a.kind === "issuer" && a.result && <> · 체인에 {a.result.reinstated ? "재등록됨" : "등록됨"} (역할 {a.result.roles.map((r) => ROLE_KO[r]).join(", ")})</>}
        {a.status === "approved" && a.kind === "credential" && <> · 자격이 요청함으로 전달됨</>}
        {a.status === "rejected" && <> · 거절 사유: {a.reason}</>}
      </p>
    </>
  );
}

/// 검토자용: 대기 중인 신청 하나. onAccept는 수락(폼 채우기 등), 거절은 여기서 처리한다
export function ReviewItem({ a, acceptLabel, onAccept, onChanged, busy }) {
  const [reason, setReason] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [error, setError] = useState(null);
  async function reject() {
    setError(null);
    try {
      await api(`/api/applications/${a.id}/reject`, { method: "POST", body: { reason } });
      await onChanged();
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <div className="review-item">
      <div className="row-between">
        <ApplicationStatus a={a} />
        {a.status === "pending" && (
          <span className="row-gap">
            <button className="small primary" disabled={busy} onClick={() => onAccept(a)}>
              {acceptLabel}
            </button>
            <button className="small ghost" onClick={() => setRejecting(!rejecting)}>
              거절
            </button>
          </span>
        )}
      </div>
      <ApplicationBody a={a} showApplicant />
      {rejecting && a.status === "pending" && (
        <div className="reject-row">
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="거절 사유 (신청자에게 보입니다)" aria-label="거절 사유" />
          <button className="small danger" disabled={!reason.trim()} onClick={reject}>
            거절 확정
          </button>
        </div>
      )}
      {error && <p className="field-error">{error}</p>}
    </div>
  );
}
