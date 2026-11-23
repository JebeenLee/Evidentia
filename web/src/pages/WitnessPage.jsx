import { useState } from "react";
import { useSession } from "../session";
import { api } from "../lib/api";
import { CHAIN_ID, EVIDENTIA_ADDRESS } from "../lib/config";
import { ACQUISITION_TYPES, domain } from "../lib/evidentia";
import { getSigner } from "../lib/wallet";
import { ActionStatus, Alert, Badge, Card, Did, Empty, Field, FilePicker, Hash, Loadable, PageHeader, fmtTime, useAction, useLoad } from "../components/ui";

export default function WitnessPage() {
  const data = useLoad(async () => {
    const [messages, issuers] = await Promise.all([api("/api/messages"), api("/api/issuers")]);
    return { messages, names: Object.fromEntries(issuers.map((i) => [i.address, i.name])) };
  }, []);
  return (
    <>
      <PageHeader
        title="참관 서명"
        description="증거 확보를 지켜봤다면, 등록될 파일 해시·사건·등록자·수집 일시에 함께 서명합니다. 내용이 하나라도 다르면 체인이 서명을 거부합니다."
      />
      <Loadable state={data}>
        {({ messages, names }) => {
          const answered = new Set(messages.outbox.map((m) => m.replyTo).filter(Boolean));
          const reqs = messages.inbox.filter((m) => m.kind === "witness-request").reverse();
          if (!reqs.length) return <Empty>받은 참관 요청이 없습니다.</Empty>;
          return reqs.map((m) => (
            <Request key={m.id} m={m} names={names} answered={answered.has(m.id)} onDone={() => data.reload(true)} />
          ));
        }}
      </Loadable>
    </>
  );
}

function Request({ m, names, answered, onDone }) {
  const s = useSession();
  const r = m.payload;
  const action = useAction();
  const [file, setFile] = useState(null);
  const [reason, setReason] = useState("");
  const cred = s.credentialFor(r.caseId, "witness");
  return (
    <Card
      title={
        <>
          사건 {r.caseName} {answered ? <Badge tone="ok">응답함</Badge> : <Badge tone="warn">응답 대기</Badge>}
        </>
      }
      subtitle={`${new Date(m.createdAt).toLocaleString("ko-KR")} 요청`}
    >
      <dl className="kv">
        <dt>등록자</dt>
        <dd>
          <Did value={r.collector} name={names[r.collector]} />
        </dd>
        <dt>파일</dt>
        <dd>
          {r.fileName} · SHA-256 <Hash value={r.fileHash} full />
        </dd>
        <dt>신고 수집 일시</dt>
        <dd>{fmtTime(r.acquiredAt)}</dd>
        <dt>도구 · 대상</dt>
        <dd>
          {r.tool || "—"} · {r.target || "—"}
        </dd>
      </dl>
      {!answered && (
        <>
          <FilePicker label="(선택) 현장에서 받은 사본으로 해시 확인" expectHash={r.fileHash} onLoaded={setFile} />
          {!cred && <Alert tone="warn">이 사건의 참관인 자격을 제시하지 않았습니다. 자격을 받아 지갑에 담고 다시 로그인하세요.</Alert>}
          <div className="row-gap">
            <button
              className="primary"
              disabled={!cred || action.busy || (file && file.hash !== r.fileHash)}
              onClick={() =>
                action.run("참관 서명", async (report) => {
                  report("MetaMask에서 서명할 내용(파일 해시, 사건, 등록자, 수집 일시)을 확인하세요.");
                  const signer = await getSigner(s.me.signer);
                  const signature = await signer.signTypedData(domain(CHAIN_ID, EVIDENTIA_ADDRESS), ACQUISITION_TYPES, {
                    fileHash: r.fileHash,
                    caseId: r.caseId,
                    collector: r.collector,
                    acquiredAt: BigInt(r.acquiredAt),
                  });
                  await api("/api/messages", { method: "POST", body: { kind: "witness-response", replyTo: m.id, payload: { signature, credentialVc: cred.vc } } });
                  onDone();
                  return "등록자에게 서명을 보냈습니다.";
                })
              }
            >
              확인했고 서명합니다
            </button>
            <Field label="거절 사유">
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 현장에 없었음" />
            </Field>
            <button
              className="ghost danger"
              disabled={action.busy}
              onClick={() =>
                action.run("거절", async () => {
                  await api("/api/messages", { method: "POST", body: { kind: "witness-decline", replyTo: m.id, payload: { reason } } });
                  onDone();
                  return "거절을 알렸습니다.";
                })
              }
            >
              거절
            </button>
          </div>
        </>
      )}
      <ActionStatus status={action.status} />
    </Card>
  );
}
