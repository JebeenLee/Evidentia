import { Badge, CredentialStatusBadge, Did } from "./ui";

const ROLE_KO = { handler: "취급자", witness: "참관인", viewer: "조회자" };
const day = (iso) => new Date(iso).toLocaleDateString("ko-KR");

export function VcSummary({ vc, status }) {
  const sub = vc.credentialSubject || {};
  const expired = Date.parse(vc.validUntil) < Date.now();
  return (
    <span className="vc-summary">
      <Badge tone="brand">{ROLE_KO[sub.role] || sub.role}</Badge>
      <strong>{sub.case?.name || "이름 없는 사건"}</strong>
      <span className="muted small">
        발급 {vc.issuer?.name || "?"} · {day(vc.validFrom)} ~ {day(vc.validUntil)}
      </span>
      {status ? <CredentialStatusBadge status={status} /> : expired && <Badge tone="warn">만료</Badge>}
    </span>
  );
}

export function VcDetail({ vc }) {
  return (
    <dl className="kv">
      <dt>자격 id</dt>
      <dd className="mono small">{vc.id}</dd>
      <dt>발급 기관</dt>
      <dd>
        <Did value={vc.issuer?.id} name={vc.issuer?.name} />
      </dd>
      <dt>소유자</dt>
      <dd>
        <Did value={vc.credentialSubject?.id} />
      </dd>
      <dt>역할 · 사건</dt>
      <dd>
        {ROLE_KO[vc.credentialSubject?.role]} · {vc.credentialSubject?.case?.name} <span className="mono small muted">{vc.credentialSubject?.case?.id}</span>
      </dd>
      <dt>유효기간</dt>
      <dd>
        {new Date(vc.validFrom).toLocaleString("ko-KR")} ~ {new Date(vc.validUntil).toLocaleString("ko-KR")}
      </dd>
      <dt>서명</dt>
      <dd className="small">
        {vc.proof?.type} · {vc.proof?.verificationMethod}
      </dd>
    </dl>
  );
}
