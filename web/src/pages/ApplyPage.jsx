import { useState } from "react";
import { useSession } from "../session";
import { api } from "../lib/api";
import { ActionStatus, Alert, Card, Empty, Field, Loadable, PageHeader, useAction, useLoad, usePoll } from "../components/ui";
import { ApplicationBody, ApplicationStatus, ROLE_KO } from "../components/applications";

const ALL_ROLES = ["handler", "witness", "viewer"];
const ROLE_HINT = { handler: "증거 등록·인계·수신", witness: "등록 때 함께 서명", viewer: "사건 조회만" };

function CredentialForm({ issuers, onSent }) {
  const s = useSession();
  const action = useAction();
  const choices = issuers.filter((i) => i.active && i.address !== s.me.identity);
  const [issuerDid, setIssuerDid] = useState(choices[0]?.did ?? "");
  const issuer = choices.find((i) => i.did === issuerDid);
  const [role, setRole] = useState("");
  const [caseName, setCaseName] = useState("");
  const [until, setUntil] = useState("");
  const [applicantName, setApplicantName] = useState("");
  const [reason, setReason] = useState("");
  const roleValue = issuer?.roles.includes(role) ? role : issuer?.roles[0] ?? "";
  const ready = issuer && roleValue && caseName.trim() && applicantName.trim() && reason.trim();

  const send = () =>
    action.run("자격 신청", async (report) => {
      report("게이트웨이로 신청을 보내는 중…");
      await api("/api/applications", {
        method: "POST",
        body: { kind: "credential", payload: { issuerDid, role: roleValue, caseName: caseName.trim(), validUntil: until || null, applicantName, reason } },
      });
      setCaseName("");
      setReason("");
      await onSent();
      return `${issuer.name}에 신청했습니다. 수락되면 자격이 요청함으로 도착합니다.`;
    });

  if (!choices.length) return <Empty>신청할 수 있는 발급 기관이 없습니다.</Empty>;
  return (
    <>
      <div className="grid two">
        <Field label="발급 기관" hint="소속 기관이나 사건을 맡긴 기관을 고르세요">
          <select value={issuerDid} onChange={(e) => setIssuerDid(e.target.value)}>
            {choices.map((i) => (
              <option key={i.did} value={i.did}>
                {i.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="역할" hint="이 기관이 발급할 수 있는 역할만 보입니다">
          <select value={roleValue} onChange={(e) => setRole(e.target.value)}>
            {issuer?.roles.map((r) => (
              <option key={r} value={r}>
                {ROLE_KO[r]} ({ROLE_HINT[r]})
              </option>
            ))}
          </select>
        </Field>
        <Field label="사건 이름" hint="기관에서 받은 사건 이름을 띄어쓰기까지 그대로 적으세요">
          <input value={caseName} onChange={(e) => setCaseName(e.target.value)} placeholder="사건-2026-001" />
        </Field>
        <Field label="희망 종료일" hint="비워 두면 발급 기관이 정합니다">
          <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
        </Field>
        <Field label="이름·소속" hint="발급 기관이 신청자를 확인하는 데 씁니다">
          <input value={applicantName} onChange={(e) => setApplicantName(e.target.value)} placeholder="예: 홍길동 (포렌식 업체 A 분석팀)" />
        </Field>
      </div>
      <Field label="신청 사유">
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 사건-2026-001 디스크 이미지 수집·분석 담당" />
      </Field>
      <button className="primary" disabled={!ready || action.busy} onClick={send}>
        자격 신청 보내기
      </button>
      <ActionStatus status={action.status} />
    </>
  );
}

function IssuerForm({ onSent, pending }) {
  const action = useAction();
  const [name, setName] = useState("");
  const [roles, setRoles] = useState(["handler"]);
  const [contact, setContact] = useState("");
  const [reason, setReason] = useState("");
  const ready = name.trim() && roles.length && contact.trim() && reason.trim();

  const send = () =>
    action.run("기관 등록 신청", async (report) => {
      report("게이트웨이로 신청을 보내는 중…");
      await api("/api/applications", { method: "POST", body: { kind: "issuer", payload: { name, roles, contact, reason } } });
      await onSent();
      return "운영자에게 신청했습니다. 운영자가 체인에 등록하면 발급 기관 메뉴가 열립니다.";
    });

  // 보낸 뒤에도 결과 문구가 남도록 이 컴포넌트는 그대로 두고 폼만 바꾼다
  if (pending) {
    return (
      <>
        <Empty>대기 중인 기관 등록 신청이 있습니다. 아래 내역에서 확인하세요.</Empty>
        <ActionStatus status={action.status} />
      </>
    );
  }
  return (
    <>
      <div className="grid two">
        <Field label="기관 이름">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 포렌식 업체 C" />
        </Field>
        <Field label="연락처" hint="운영자가 서류 확인을 위해 연락합니다">
          <input value={contact} onChange={(e) => setContact(e.target.value)} placeholder="담당자 이름, 전화 또는 이메일" />
        </Field>
      </div>
      <Field label="발급하려는 역할" hint="운영자가 확인 뒤 조정할 수 있습니다">
        <div className="row-gap">
          {ALL_ROLES.map((r) => (
            <label key={r} className="check">
              <input type="checkbox" checked={roles.includes(r)} onChange={(e) => setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r))} />
              {ROLE_KO[r]}
            </label>
          ))}
        </div>
      </Field>
      <Field label="신청 사유">
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 디지털 포렌식 분석 업무 수행 기관, 사업자 등록 서류 별도 제출" />
      </Field>
      <button className="primary" disabled={!ready || action.busy} onClick={send}>
        기관 등록 신청 보내기
      </button>
      <ActionStatus status={action.status} />
    </>
  );
}

export default function ApplyPage() {
  const s = useSession();
  const data = useLoad(async () => {
    const [issuers, apps] = await Promise.all([api("/api/issuers"), api("/api/applications")]);
    return { issuers, mine: apps.mine };
  }, [s.me.did]);
  usePoll(data.reload);
  const reload = () => data.reload(true);

  const [withdrawError, setWithdrawError] = useState(null);
  const withdraw = async (id) => {
    setWithdrawError(null);
    try {
      await api(`/api/applications/${id}/withdraw`, { method: "POST" });
    } catch (e) {
      setWithdrawError(e.message);
    }
    await reload();
  };

  return (
    <>
      <PageHeader
        title="자격·기관 신청"
        description="발급 기관에 사건별 자격을 신청하거나, 운영자에게 발급 기관 등록을 신청합니다. 신청 내역은 게이트웨이에만 두고 체인에는 올리지 않습니다."
      />
      <Alert tone="info" title="신원 확인은 화면 밖에서 합니다">
        이 DID가 실제로 신청한 사람이나 기관인지는 발급 기관과 운영자가 서류나 연락으로 따로 확인합니다. 시스템은 신청한 DID만 확인합니다.
      </Alert>
      <Loadable state={data}>
        {({ issuers, mine }) => {
          const pendingIssuer = mine.some((a) => a.kind === "issuer" && a.status === "pending");
          return (
            <>
              <Card title="자격 신청" subtitle="수락되면 발급 기관이 서명한 자격(VC)이 요청함으로 도착합니다">
                <CredentialForm issuers={issuers} onSent={reload} />
              </Card>

              {!s.me.issuer?.active && (
                <Card title="기관 등록 신청" subtitle="소속원에게 자격을 발급하려는 기관이 운영자에게 신청합니다">
                  <IssuerForm onSent={reload} pending={pendingIssuer} />
                </Card>
              )}

              <Card title="내 신청 내역">
                {withdrawError && <Alert tone="danger" title="철회하지 못했습니다">{withdrawError}</Alert>}
                {mine.length === 0 ? (
                  <Empty>신청한 내역이 없습니다.</Empty>
                ) : (
                  mine.map((a) => (
                    <div key={a.id} className="review-item">
                      <div className="row-between">
                        <ApplicationStatus a={a} />
                        {a.status === "pending" && (
                          <button className="small ghost" onClick={() => withdraw(a.id)}>
                            철회
                          </button>
                        )}
                      </div>
                      <ApplicationBody a={a} />
                    </div>
                  ))
                )}
              </Card>
            </>
          );
        }}
      </Loadable>
    </>
  );
}
