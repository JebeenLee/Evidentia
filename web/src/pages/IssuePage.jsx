import { useState } from "react";
import { useSession } from "../session";
import { api } from "../lib/api";
import { CHAIN_ID, EVIDENTIA_ADDRESS } from "../lib/config";
import { caseIdOf, domain, fromVerifiableCredential, newCredentialId, parseDid, ROLE_BY_NAME, signCredential, toVerifiableCredential } from "../lib/evidentia";
import { evidentiaWith, getSigner } from "../lib/wallet";
import { downloadJson } from "../lib/vcstore";
import { ActionStatus, Alert, Card, Did, Empty, Field, Loadable, PageHeader, sendTx, useAction, useLoad, usePoll } from "../components/ui";
import { VcSummary } from "../components/vc";
import { ReviewItem } from "../components/applications";

const ROLE_KO = { handler: "취급자 (등록·인계·수신)", witness: "참관인 (등록 때 함께 서명)", viewer: "조회자 (사건 조회만)" };
const toLocal = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export default function IssuePage() {
  const s = useSession();
  const me = s.me;
  const action = useAction();
  const issued = useLoad(() => api("/api/issued"), []);
  const [subject, setSubject] = useState("");
  const [subjectInfo, setSubjectInfo] = useState(null);
  const [role, setRole] = useState(me.issuer.roles[0]);
  const [caseName, setCaseName] = useState("");
  const [from, setFrom] = useState(toLocal(new Date()));
  const [until, setUntil] = useState(toLocal(new Date(Date.now() + 90 * 86400000)));
  const [lastVc, setLastVc] = useState(null);
  const apps = useLoad(() => api("/api/applications"), []);
  usePoll(apps.reload);
  const [fromApp, setFromApp] = useState(null);

  async function lookup(value = subject) {
    setSubjectInfo(null);
    try {
      const p = parseDid(value.trim());
      if (p.chainId !== BigInt(CHAIN_ID)) throw new Error("다른 체인의 DID입니다");
      setSubjectInfo(await api(`/api/resolve/${encodeURIComponent(value.trim())}`));
    } catch (e) {
      setSubjectInfo({ error: e.message });
    }
  }

  function acceptApplication(a) {
    const p = a.payload;
    setFromApp(a);
    setSubject(a.applicantDid);
    lookup(a.applicantDid);
    setRole(p.role);
    setCaseName(p.caseName);
    setFrom(toLocal(new Date()));
    if (p.validUntil) setUntil(toLocal(new Date(p.validUntil)));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function clearApplication() {
    setFromApp(null);
    setSubject("");
    setSubjectInfo(null);
    setCaseName("");
  }

  const ready = subjectInfo?.did && caseName.trim() && role && Date.parse(until) > Date.parse(from);

  function issue() {
    return action.run("자격 발급", async (report) => {
      const dom = domain(CHAIN_ID, EVIDENTIA_ADDRESS);
      const cred = {
        id: newCredentialId(),
        issuer: me.identity,
        subject: parseDid(subjectInfo.did).address,
        role: ROLE_BY_NAME[role],
        caseId: caseIdOf(caseName.trim()),
        // 재등록한 기관은 재등록 시각보다 앞선 효력 시작을 쓸 수 없다 (컨트랙트가 BeforeReinstatement로 거부)
        validFrom: BigInt(Math.max(Math.floor(Date.parse(from) / 1000), me.issuer.reinstatedAt || 0)),
        validUntil: BigInt(Math.floor(Date.parse(until) / 1000)),
      };
      report("MetaMask에서 자격 내용을 확인하고 서명하세요 (EIP-712, 수수료 없음).");
      const signature = await signCredential(await getSigner(me.signer), dom, cred);
      const vc = toVerifiableCredential({ cred, signature, dom, issuerName: me.issuer.name, caseName: caseName.trim() });
      setLastVc(vc);
      report("게이트웨이가 체인에서 자격을 확인하고 소유자의 요청함으로 보내는 중…");
      await api("/api/messages", { method: "POST", body: { kind: "credential", payload: { vc, ...(fromApp ? { applicationId: fromApp.id } : {}) } } });
      const wasApp = Boolean(fromApp);
      setFromApp(null);
      await Promise.all([issued.reload(true), apps.reload(true)]);
      return wasApp ? "신청을 승인하고 자격을 신청자의 요청함으로 보냈습니다." : "소유자의 요청함으로 보냈습니다.";
    });
  }

  return (
    <>
      <PageHeader
        title="자격 발급"
        description={`${me.issuer.name}의 키로 자격(VC)에 서명해 소유자에게 보냅니다. 자격 자체는 체인에 올리지 않고, 쓸 때마다 함께 제출됩니다.`}
      />
      <Card title="새 자격" subtitle="자격 신청을 수락하면 신청 내용이 채워집니다">
        {fromApp && (
          <Alert tone="info" title={`${fromApp.payload.applicantName}의 신청 내용으로 채웠습니다`}>
            신청한 DID·역할·사건은 바꿀 수 없습니다. 효력 기간을 확인하고 서명하세요.{" "}
            <button className="link" onClick={clearApplication}>
              취소
            </button>
          </Alert>
        )}
        <div className="grid two">
          <Field label="받을 사람의 DID" hint="받을 사람에게 대시보드의 DID를 받아 붙여 넣으세요" error={subjectInfo?.error}>
            <input value={subject} readOnly={Boolean(fromApp)} onChange={(e) => setSubject(e.target.value)} onBlur={() => lookup()} placeholder={`did:ethr:0x${CHAIN_ID.toString(16)}:0x…`} />
          </Field>
          <div>
            {subjectInfo?.did && (
              <Alert tone="ok" title="DID 확인됨">
                <Did value={subjectInfo.did} /> · 현재 키 <code>{subjectInfo.controller}</code>
                {subjectInfo.issuer?.registered && <div>참고: 이 DID는 발급 기관({subjectInfo.issuer.name})입니다.</div>}
              </Alert>
            )}
          </div>
          <Field label="역할" hint="운영자가 이 기관에 허용한 역할만 고를 수 있습니다">
            <select value={role} disabled={Boolean(fromApp)} onChange={(e) => setRole(e.target.value)}>
              {me.issuer.roles.map((r) => (
                <option key={r} value={r}>
                  {ROLE_KO[r]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="사건 이름" hint="사건 ID = keccak256(사건 이름). 띄어쓰기까지 같아야 같은 사건입니다">
            <input value={caseName} readOnly={Boolean(fromApp)} onChange={(e) => setCaseName(e.target.value)} placeholder="사건-2026-001" />
          </Field>
          <Field label="효력 시작">
            <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="효력 끝">
            <input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
          </Field>
        </div>
        <div className="row-gap">
          <button className="primary" disabled={!ready || action.busy} onClick={issue}>
            서명 및 전송
          </button>
          {lastVc && (
            <button className="ghost" onClick={() => downloadJson(`credential-${lastVc.credentialSubject.role}-${lastVc.id.slice(-8)}.json`, lastVc)}>
              방금 발급한 VC JSON 내려받기
            </button>
          )}
        </div>
        <ActionStatus status={action.status} />
      </Card>

      <Card title="자격 신청" subtitle="이 기관에 들어온 신청입니다. 신청자가 실제 소속원인지 확인한 뒤 수락하세요">
        <Loadable state={apps}>
          {({ toReview }) => {
            const pending = toReview.filter((a) => a.status === "pending");
            const done = toReview.filter((a) => a.status !== "pending").slice(0, 5);
            return (
              <>
                {pending.length === 0 ? <Empty>대기 중인 신청이 없습니다.</Empty> : pending.map((a) => <ReviewItem key={a.id} a={a} acceptLabel="검토 및 발급" onAccept={acceptApplication} onChanged={() => apps.reload(true)} busy={action.busy} />)}
                {done.length > 0 && (
                  <details>
                    <summary className="muted small">최근 처리한 신청 {done.length}건</summary>
                    {done.map((a) => <ReviewItem key={a.id} a={a} onChanged={() => apps.reload(true)} />)}
                  </details>
                )}
              </>
            );
          }}
        </Loadable>
      </Card>

      <Card title="발급한 자격" subtitle="상태는 지금 체인에서 확인한 값입니다">
        <Loadable state={issued}>
          {(list) =>
            list.length === 0 ? (
              <Empty>아직 발급한 자격이 없습니다.</Empty>
            ) : (
              <ul className="vc-list">
                {[...list].reverse().map((x) => (
                  <li key={x.messageId} className="row-between">
                    <span>
                      <VcSummary vc={x.vc} status={x.status} /> → <Did value={x.vc.credentialSubject.id} />
                      <span className="muted small"> {x.readAt ? "· 소유자 확인함" : "· 소유자 미확인"}</span>
                    </span>
                    <span className="row-gap">
                      <button className="link" onClick={() => downloadJson(`credential-${x.vc.id.slice(-8)}.json`, x.vc)}>
                        JSON
                      </button>
                      {x.status !== "Revoked" && (
                        <button
                          className="link danger"
                          disabled={action.busy}
                          onClick={() =>
                            window.confirm("이 자격을 폐기합니다. 폐기 전에 남긴 기록은 그대로 남고, 이후로는 쓸 수 없습니다. 계속할까요?") &&
                            action.run("자격 폐기", async (report) => {
                              const { cred } = fromVerifiableCredential(x.vc);
                              const ev = await evidentiaWith(me.signer);
                              const msg = await sendTx(ev.revokeCredential(cred), report);
                              await issued.reload(true);
                              return msg;
                            })
                          }
                        >
                          폐기
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )
          }
        </Loadable>
      </Card>
    </>
  );
}
