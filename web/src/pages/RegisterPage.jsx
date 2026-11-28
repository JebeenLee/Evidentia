import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ethers } from "ethers";
import { useSession } from "../session";
import { api } from "../lib/api";
import { CHAIN_ID } from "../lib/config";
import { EMPTY_WITNESS, caseIdOf, didOf, fromVerifiableCredential, parseDid } from "../lib/evidentia";
import { evidentiaWith } from "../lib/wallet";
import { ActionStatus, Alert, Badge, Card, Did, Field, FilePicker, Hash, PageHeader, fmtTime, sendTx, useAction, useLoad } from "../components/ui";

const toLocal = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const draftKey = (did) => `evidentia.draft.${did.toLowerCase()}`;
const evidenceIdOf = (fileHash, caseId) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bytes32", "bytes32"], [fileHash, caseId]));

export default function RegisterPage() {
  const s = useSession();
  const me = s.me;
  const [params] = useSearchParams();
  const handlerCases = me.credentials.filter((c) => c.valid && c.role === "handler");
  const saved = useMemo(() => JSON.parse(localStorage.getItem(draftKey(me.did)) || "null"), [me.did]);

  const [caseId, setCaseId] = useState(saved?.caseId || handlerCases.find((c) => c.caseName === params.get("case"))?.caseId || handlerCases[0]?.caseId || "");
  const [file, setFile] = useState(saved?.file || null); // { name, size, hash } (파일 내용은 저장하지 않는다)
  const [acquired, setAcquired] = useState(saved?.acquired || toLocal(new Date()));
  const [tool, setTool] = useState(saved?.tool || "");
  const [target, setTarget] = useState(saved?.target || "");
  const [witnessDid, setWitnessDid] = useState(saved?.witnessDid || "");
  const [requestId, setRequestId] = useState(saved?.requestId || null);
  const [done, setDone] = useState(null);
  const action = useAction();
  const reqAction = useAction();

  const caseInfo = handlerCases.find((c) => c.caseId === caseId);
  const acquiredAt = Math.floor(Date.parse(acquired) / 1000);
  const cred = caseId ? s.credentialFor(caseId, "handler") : null;

  useEffect(() => {
    const draft = { caseId, file: file && { name: file.name, size: file.size, hash: file.hash }, acquired, tool, target, witnessDid, requestId };
    localStorage.setItem(draftKey(me.did), JSON.stringify(draft));
  }, [caseId, file, acquired, tool, target, witnessDid, requestId, me.did]);

  const messages = useLoad(() => api("/api/messages"), [requestId]);
  useEffect(() => {
    if (!requestId) return;
    const t = setInterval(() => messages.reload(true), 5000);
    return () => clearInterval(t);
  }, [requestId, messages.reload]);

  const sentRequest = messages.data?.outbox.find((m) => m.id === requestId);
  const reply = messages.data?.inbox.find((m) => m.replyTo === requestId);
  const response = reply?.kind === "witness-response" ? reply : null;
  // 요청을 보낸 뒤 입력을 바꾸면 참관 서명이 맞지 않는다
  const requestMatches =
    sentRequest &&
    sentRequest.payload.fileHash === file?.hash &&
    sentRequest.payload.caseId === caseId &&
    Number(sentRequest.payload.acquiredAt) === acquiredAt;

  let witnessErr = null;
  let witnessAddr = null;
  try {
    if (witnessDid) {
      const p = parseDid(witnessDid.trim());
      if (p.chainId !== BigInt(CHAIN_ID)) throw new Error("다른 체인의 DID입니다");
      if (p.address === me.identity) throw new Error("본인은 참관인이 될 수 없습니다");
      witnessAddr = p.address;
    }
  } catch (e) {
    witnessErr = e.message;
  }

  function resetDraft() {
    localStorage.removeItem(draftKey(me.did));
    setFile(null);
    setTool("");
    setTarget("");
    setWitnessDid("");
    setRequestId(null);
    setAcquired(toLocal(new Date()));
  }

  if (!handlerCases.length) {
    return (
      <>
        <PageHeader title="증거 등록" />
        <Alert tone="warn">유효한 취급자 자격이 없습니다.</Alert>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="증거 등록"
        description="파일의 SHA-256 지문과 수집 정보를 블록체인에 기록합니다. 파일 자체는 올라가지 않습니다. 등록 시각은 블록 시각으로 남습니다."
        actions={
          <button className="ghost" onClick={resetDraft}>
            새로 쓰기
          </button>
        }
      />
      {done && (
        <Alert tone="ok" title="등록되었습니다">
          <Link to={`/evidence/${done}`}>증거 화면으로 가기 →</Link>
        </Alert>
      )}
      <Card title="1. 증거 정보">
        <div className="grid two">
          <Field label="사건" hint="이 사건의 취급자 자격으로 등록합니다">
            <select value={caseId} onChange={(e) => setCaseId(e.target.value)}>
              {handlerCases.map((c) => (
                <option key={c.caseId} value={c.caseId}>
                  {c.caseName} (발급 {c.issuer?.name})
                </option>
              ))}
            </select>
          </Field>
          <Field label="신고하는 수집 일시" hint="블록 시각과의 차이가 검증 화면에 표시됩니다">
            <input type="datetime-local" value={acquired} onChange={(e) => setAcquired(e.target.value)} />
          </Field>
          <Field label="수집 도구">
            <input value={tool} onChange={(e) => setTool(e.target.value)} placeholder="예: FTK Imager 4.7" />
          </Field>
          <Field label="대상 시스템">
            <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="예: web-server-01 /dev/sda" />
          </Field>
        </div>
        <FilePicker label="증거 파일" onLoaded={(f) => setFile(f)} />
        {file && !file.bytes && (
          <p className="muted small">
            저장된 초안: {file.name} · <Hash value={file.hash} /> (등록에는 해시만 쓰므로 파일을 다시 고르지 않아도 됩니다)
          </p>
        )}
      </Card>

      <Card title="2. 참관 서명 (선택)" subtitle="증거 확보를 지켜본 사람(예: 피해 기업 담당자)이 같은 해시에 서명하면, 서로 다른 두 주체가 확인한 기록이 됩니다.">
        {!requestId ? (
          <>
            <Field label="참관인 DID" error={witnessErr}>
              <input value={witnessDid} onChange={(e) => setWitnessDid(e.target.value)} placeholder={`did:ethr:0x${CHAIN_ID.toString(16)}:0x…`} />
            </Field>
            <button
              disabled={!witnessAddr || !file || !caseInfo || !acquiredAt || reqAction.busy}
              onClick={() =>
                reqAction.run("참관 요청", async () => {
                  const m = await api("/api/messages", {
                    method: "POST",
                    body: {
                      kind: "witness-request",
                      payload: { caseId, caseName: caseInfo.caseName, fileHash: file.hash, fileName: file.name, acquiredAt: String(acquiredAt), tool, target, witnessDid: didOf(CHAIN_ID, witnessAddr) },
                    },
                  });
                  setRequestId(m.id);
                  return "참관인의 요청함으로 보냈습니다. 서명이 오면 여기에 표시됩니다.";
                })
              }
            >
              참관 서명 요청 보내기
            </button>
          </>
        ) : (
          <>
            <p>
              참관인 <Did value={sentRequest?.to || witnessDid} />에게 요청을 보냈습니다.{" "}
              {response ? <Badge tone="ok">서명 도착</Badge> : reply?.kind === "witness-decline" ? <Badge tone="danger">거절됨</Badge> : <Badge tone="warn">응답 기다리는 중</Badge>}
            </p>
            {reply?.kind === "witness-decline" && <Alert tone="danger">사유: {reply.payload.reason || "(없음)"}</Alert>}
            {sentRequest && !requestMatches && (
              <Alert tone="danger" title="요청을 보낸 뒤 입력이 바뀌었습니다">
                참관 서명은 요청 당시의 파일 해시·사건·수집 일시({fmtTime(sentRequest.payload.acquiredAt)})에 대한 것입니다. 입력을 되돌리거나 요청을 다시 보내세요.
              </Alert>
            )}
            <button className="link" onClick={() => setRequestId(null)}>
              참관 없이 진행하거나 다시 요청하기
            </button>
          </>
        )}
        <ActionStatus status={reqAction.status} />
      </Card>

      <Card title="3. 등록">
        {!cred && <Alert tone="warn">이 사건의 취급자 자격을 찾을 수 없습니다. 지갑에 담고 다시 로그인하세요.</Alert>}
        <p className="muted small">
          {response && requestMatches ? "참관 서명을 첨부해 등록합니다." : "참관 서명 없이 등록합니다."} 등록한 뒤에는 보관자로 기록되고, 파일 해시는 바꿀 수 없습니다.
        </p>
        <button
          className="primary"
          disabled={!cred || !file || !acquiredAt || action.busy || (requestId && !response && !reply) || (response && !requestMatches)}
          onClick={() =>
            action.run("증거 등록", async (rep) => {
              let witness = EMPTY_WITNESS;
              if (response && requestMatches) {
                const w = fromVerifiableCredential(response.payload.credentialVc);
                witness = { witness: response.payload.witness, signature: response.payload.signature, cred: w.cred, credSignature: w.signature };
              }
              const ev = await evidentiaWith(me.signer);
              const msg = await sendTx(ev.registerEvidence(file.hash, BigInt(acquiredAt), tool, target, cred.cred, cred.signature, witness), rep);
              setDone(evidenceIdOf(file.hash, caseIdOf(caseInfo.caseName)));
              // 첨부한 참관 응답은 처리했으므로 읽음으로 (대시보드 할 일에서 빠진다)
              if (reply && !reply.readAt) await api(`/api/messages/${reply.id}/read`, { method: "POST" }).catch(() => {});
              resetDraft();
              return msg;
            })
          }
        >
          등록
        </button>
        {requestId && !reply && <p className="muted small">참관 서명을 기다리는 중입니다. 참관 없이 등록하려면 위에서 "참관 없이 진행"을 누르세요.</p>}
        <ActionStatus status={action.status} />
      </Card>
    </>
  );
}
