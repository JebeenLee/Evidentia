import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ethers } from "ethers";
import { useSession } from "../session";
import { api } from "../lib/api";
import { CHAIN_ID } from "../lib/config";
import { commitmentOf, parseDid, possessionProof, randomNonce } from "../lib/evidentia";
import { evidentiaWith } from "../lib/wallet";
import {
  ActionStatus,
  Alert,
  Badge,
  Card,
  Did,
  Field,
  FilePicker,
  Hash,
  Loadable,
  PageHeader,
  fmtDuration,
  fmtTime,
  sendTx,
  useAction,
  useLoad,
} from "../components/ui";

const LABEL = {
  EvidenceRegistered: "등록",
  TransferRequested: "인계 요청",
  TransferCancelled: "요청 취소",
  TransferCompleted: "수신 확인",
  ReportAttached: "보고서 연결",
};

export default function EvidencePage() {
  const { id } = useParams();
  const data = useLoad(async () => {
    const [ev, issuers] = await Promise.all([api(`/api/evidence/${id}`), api("/api/issuers")]);
    return { ...ev, names: Object.fromEntries(issuers.map((i) => [i.address, i.name])) };
  }, [id]);
  useEffect(() => {
    const t = setInterval(() => data.reload(true), 10000);
    return () => clearInterval(t);
  }, [data.reload]);

  return (
    <Loadable state={data}>
      {(d) => <EvidenceView d={d} reload={() => data.reload(true)} />}
    </Loadable>
  );
}

function EvidenceView({ d, reload }) {
  const s = useSession();
  const { state, history, names } = d;
  const [file, setFile] = useState(null);
  const [notice, setNotice] = useState(null);
  const me = s.me.identity;
  const isCustodian = state.custodian === me;
  const isRecipient = state.pendingTo === me;

  return (
    <>
      <PageHeader
        title={`증거 ${state.id.slice(0, 12)}…`}
        description={
          <>
            사건{" "}
            <Link to={`/cases/${state.caseId}`}>
              <strong>{state.caseName || "사건"}</strong>
            </Link>{" "}
            · 증거 ID <Hash value={state.id} />
          </>
        }
      />

      {notice && (
        <Alert tone="ok" title={notice.title}>
          {notice.text}
        </Alert>
      )}
      <div className="grid two">
        <Card title="파일 대조" subtitle="넘겨받은 파일이 등록된 파일과 같은지 확인합니다">
          <FilePicker label="확인할 파일" expectHash={state.fileHash} onLoaded={setFile} />
          {file &&
            (file.hash === state.fileHash ? (
              <Alert tone="ok" title="해시 일치">
                등록한 뒤로 이 파일은 바뀌지 않았습니다.
              </Alert>
            ) : (
              <Alert tone="danger" title="해시 불일치">
                등록된 해시 <Hash value={state.fileHash} />와 다릅니다. 파일이 바뀌었거나 다른 파일입니다.
              </Alert>
            ))}
        </Card>

        <Card title="현재 상태">
          <dl className="kv">
            <dt>등록된 파일 해시</dt>
            <dd>
              <Hash value={state.fileHash} full />
            </dd>
            <dt>현재 보관자</dt>
            <dd>
              <Did value={state.custodian} name={names[state.custodian]} /> · 인계 {state.seq}회{" "}
              {isCustodian && <Badge tone="brand">나</Badge>}
            </dd>
            <dt>진행 중인 인계</dt>
            <dd>
              {state.pendingTo ? (
                <>
                  → <Did value={state.pendingTo} /> <Badge tone="warn">수신 미확인</Badge>
                  <div className="muted small">
                    {fmtTime(state.requestedAt)}에 요청. 받는 사람이 수신 확인을 하기 전까지 보관자는 보낸 사람 그대로입니다.
                  </div>
                </>
              ) : (
                "없음"
              )}
            </dd>
          </dl>
        </Card>
      </div>

      {isCustodian && <CustodianActions state={state} reload={reload} />}
      {isRecipient && <RecipientActions state={state} reload={reload} onDone={(text) => setNotice({ title: "수신 확인 완료", text })} />}

      <Card title="이력" subtitle="블록에 기록된 순서. 각 기록이 쓴 자격의 기록 당시 상태와 지금 상태를 함께 보여줍니다.">
        <ol className="timeline">
          {history.map((r) => (
            <HistoryItem key={r.txHash + r.logIndex} r={r} names={names} />
          ))}
        </ol>
      </Card>

      <ChainCheck id={state.id} names={names} />
    </>
  );
}

const NODE_KO = { police: "수사기관", prosecution: "검찰", court: "법원", "forensic-lab": "포렌식 기관" };

/// 블록체인 기록 확인: 게이트웨이가 기관 노드마다 직접 물어 이 증거의 기록이 같은지 비교한 결과
function ChainCheck({ id, names }) {
  const [state, setState] = useState({ busy: false, data: null, error: null });
  async function run() {
    setState({ busy: true, data: null, error: null });
    try {
      setState({ busy: false, data: await api(`/api/evidence/${id}/verify`), error: null });
    } catch (e) {
      setState({ busy: false, data: null, error: e.message });
    }
  }
  const d = state.data;
  return (
    <Card title="블록체인 기록 확인" subtitle="기관마다 따로 운영하는 노드에 이 증거의 기록을 직접 물어, 모두 같은 장부를 갖고 있는지 비교합니다">
      <button className="primary" onClick={run} disabled={state.busy}>
        {state.busy ? "노드에 묻는 중…" : d ? "다시 확인" : `노드에서 직접 확인`}
      </button>
      {state.error && <Alert tone="danger" title="확인하지 못했습니다">{state.error}</Alert>}
      {d && (
        <>
          {d.allAgree ? (
            <Alert tone="ok" title={`기관 노드 ${d.total}개의 기록이 모두 같습니다`}>
              이 증거의 기록 {d.record.length}건(블록 번호·거래 해시·블록 해시)과 현재 보관자가 노드마다 같습니다. {fmtTime(d.checkedAt)} 확인.
            </Alert>
          ) : (
            <Alert tone="warn" title={`노드 ${d.total}개 중 ${d.agreeing}개가 같은 기록입니다`}>
              응답한 노드 {d.responded}개 · 다르거나 응답이 없는 노드는 아래 표에 표시됩니다. 블록은 4개 중 3개가 동의해야 확정되므로, 노드 1개가 멈춰도 기록은 유지됩니다.
            </Alert>
          )}
          <table className="chain-check">
            <thead>
              <tr>
                <th>노드</th>
                <th>최신 블록</th>
                <th>이 증거의 기록</th>
                <th>현재 보관자</th>
                <th>결과</th>
              </tr>
            </thead>
            <tbody>
              {d.nodes.map((n) => (
                <tr key={n.name}>
                  <td>
                    <strong>{NODE_KO[n.name] || n.name}</strong> <span className="muted small mono">{n.name}</span>
                  </td>
                  <td className="mono">{n.ok ? `#${n.latestBlock}` : "—"}</td>
                  <td>{n.ok ? `${n.eventCount}건` : "—"}</td>
                  <td>{n.ok ? <Did value={n.custodian} name={names[n.custodian]} /> : "—"}</td>
                  <td>{!n.ok ? <Badge tone="danger">{n.error}</Badge> : n.matches ? <Badge tone="ok">일치</Badge> : <Badge tone="danger">다름</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.record.length > 0 && (
            <ol className="chain-record">
              {d.record.map((e) => (
                <li key={e.txHash + e.logIndex}>
                  <strong>{LABEL[e.name] || e.name}</strong> · 블록 #{e.blockNumber} · 거래 <Hash value={e.txHash} /> · 블록 해시 <Hash value={e.blockHash} />
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </Card>
  );
}

// 기록 당시에는 컨트랙트 검사를 통과했으므로, 지금 서명이 무효라면 발급 기관의 키가 바뀐 것이다
const NOW_LABEL = {
  BadSignature: "서명 무효 (발급 기관 키 교체·위임 만료)",
  RoleNotPermitted: "기관 역할 변경으로 허용 안 됨",
  BeforeReinstatement: "기관 재등록 전 자격",
};

function CredState({ c }) {
  if (!c) return null;
  const st = c.currentStatus;
  return (
    <span className="cred-state">
      자격 발급 <Did value={c.issuer?.address} name={c.issuer?.name} /> · 기록 당시 <Badge tone="ok">유효</Badge> · 지금{" "}
      {st === "Valid" && <Badge tone="ok">유효</Badge>}
      {c.revokedAt > 0 && <Badge tone="danger">폐기 {fmtTime(c.revokedAt)}</Badge>}
      {st === "IssuerNotActive" && <Badge tone="danger">기관 해제 {c.removedAt > 0 && fmtTime(c.removedAt)}</Badge>}
      {st === "Expired" && <Badge tone="warn">만료 {c.validUntil && fmtTime(c.validUntil)}</Badge>}
      {NOW_LABEL[st] && <Badge tone="danger">{NOW_LABEL[st]}</Badge>}
    </span>
  );
}

function HistoryItem({ r, names }) {
  const a = r.args;
  const who = { EvidenceRegistered: a.custodian, TransferRequested: a.from, TransferCancelled: a.from, TransferCompleted: a.to, ReportAttached: a.custodian }[r.name];
  let body = null;
  if (r.name === "EvidenceRegistered") {
    const gap = r.time - Number(a.acquiredAt);
    const sameOrg = r.witness && r.witness.issuer?.address === a.issuer;
    body = (
      <>
        <div>
          신고 수집 일시 {fmtTime(a.acquiredAt)} · 등록까지 {fmtDuration(gap)}
          {gap < 0 && <Badge tone="warn">수집 일시가 등록보다 늦음</Badge>}
        </div>
        <div>
          도구 {a.tool} · 대상 {a.target}
        </div>
        <div>
          {r.witness ? (
            <>
              <Badge tone={sameOrg ? "warn" : "ok"}>참관 서명: {sameOrg ? "같은 기관" : "다른 기관"}</Badge> 참관인 <Did value={r.witness.address} /> · <CredState c={r.witness} />
            </>
          ) : (
            <Badge>참관 서명 없음</Badge>
          )}
        </div>
      </>
    );
  } else if (r.name === "TransferRequested") {
    body = (
      <div>
        받을 사람 <Did value={a.to} name={names[a.to]} />
      </div>
    );
  } else if (r.name === "TransferCancelled") {
    body = (
      <div>
        취소된 요청의 받을 사람 <Did value={a.to} />
      </div>
    );
  } else if (r.name === "TransferCompleted") {
    body = (
      <div>
        보낸 사람 <Did value={a.from} name={names[a.from]} /> → 받은 사람이 보유 증명을 통과 · 인계 {a.seq}회째
      </div>
    );
  } else if (r.name === "ReportAttached") {
    body = (
      <div>
        보고서 해시 <Hash value={a.reportHash} />
      </div>
    );
  }
  const keyDiffers = a.actor && who && a.actor !== who;
  return (
    <li className={`tl ${r.name}`}>
      <div className="tl-head">
        <strong>{LABEL[r.name]}</strong>
        <span className="muted small">
          {fmtTime(r.time)} · 블록 #{r.blockNumber}
        </span>
      </div>
      <div className="tl-who">
        <Did value={who} name={names[who]} />
        {keyDiffers && <span className="muted small"> (키 {a.actor.slice(0, 8)}… 사용: 위임 또는 교체된 키)</span>}
      </div>
      {r.name !== "TransferCancelled" && <CredState c={r.cred} />}
      <div className="tl-body">{body}</div>
    </li>
  );
}

function toIdentity(text) {
  const t = text.trim();
  if (ethers.isAddress(t)) return ethers.getAddress(t);
  const p = parseDid(t);
  if (p.chainId !== BigInt(CHAIN_ID)) throw new Error("다른 체인의 DID입니다");
  return p.address;
}

function CustodianActions({ state, reload }) {
  const s = useSession();
  const action = useAction();
  const [to, setTo] = useState("");
  const [file, setFile] = useState(null);
  const [report, setReport] = useState(null);
  const cred = s.credentialFor(state.caseId, "handler");
  let toAddr = null;
  let toError = null;
  try {
    toAddr = to ? toIdentity(to) : null;
  } catch (e) {
    toError = e.message;
  }

  const send = (label, fn) =>
    action.run(label, async (rep) => {
      const ev = await evidentiaWith(s.me.signer);
      const msg = await sendTx(fn(ev), rep);
      reload();
      return msg;
    });

  return (
    <Card title="보관자 작업" subtitle="인계 요청, 요청 취소, 분석 보고서 연결">
      {!cred && (
        <Alert tone="warn" title="이 사건의 유효한 취급자 자격을 제시하지 않았습니다">
          자격이 폐기·만료됐다면 인계 요청과 보고서 연결은 할 수 없고, 걸린 요청 취소만 할 수 있습니다.
        </Alert>
      )}
      {state.pendingTo ? (
        <div className="row-gap">
          <span>
            <Did value={state.pendingTo} />에게 인계 요청 중입니다.
          </span>
          <button className="ghost danger" disabled={action.busy} onClick={() => send("요청 취소", (ev) => ev.cancelTransfer(state.id))}>
            요청 취소
          </button>
        </div>
      ) : (
        <div className="grid two">
          <div>
            <h4>인계 요청</h4>
            <Field label="받을 사람 DID" error={toError}>
              <input value={to} onChange={(e) => setTo(e.target.value)} placeholder={`did:ethr:0x${CHAIN_ID.toString(16)}:0x…`} />
            </Field>
            <FilePicker label="넘길 원본 파일 다시 선택" hint="보유 증명 값을 만들려면 파일이 필요합니다" expectHash={state.fileHash} onLoaded={setFile} />
            <button
              className="primary"
              disabled={!cred || !toAddr || !file || file.hash !== state.fileHash || action.busy}
              onClick={() =>
                send("인계 요청", (ev) => {
                  const nonce = randomNonce();
                  return ev.offerTransfer(state.id, toAddr, nonce, commitmentOf(file.bytes, nonce), cred.cred, cred.signature);
                })
              }
            >
              인계 요청
            </button>
          </div>
          <div>
            <h4>분석 보고서 연결</h4>
            <FilePicker label="보고서 파일" hint="보고서 파일의 해시만 체인에 남습니다" onLoaded={setReport} />
            <button
              disabled={!cred || !report || action.busy}
              onClick={() => send("보고서 연결", (ev) => ev.attachReport(state.id, report.hash, cred.cred, cred.signature))}
            >
              보고서 연결
            </button>
          </div>
        </div>
      )}
      <ActionStatus status={action.status} />
    </Card>
  );
}

function RecipientActions({ state, reload, onDone }) {
  const s = useSession();
  const action = useAction();
  const [file, setFile] = useState(null);
  const cred = s.credentialFor(state.caseId, "handler");
  return (
    <Card title="나에게 온 인계 요청" subtitle="받은 파일로 보유 증명을 만들어 수신을 확인합니다. 파일이 다르면 체인이 거부합니다.">
      {!cred && <Alert tone="warn">이 사건의 유효한 취급자 자격을 제시하지 않아 수신 확인을 할 수 없습니다.</Alert>}
      <FilePicker label="받은 파일" expectHash={state.fileHash} onLoaded={setFile} />
      {file && file.hash !== state.fileHash && (
        <Alert tone="danger" title="등록된 파일과 다릅니다">
          이 파일로 수신 확인하면 보유 증명이 맞지 않아 거부됩니다.
        </Alert>
      )}
      <button
        className="primary"
        disabled={!cred || !file || action.busy}
        onClick={() =>
          action.run("수신 확인", async (rep) => {
            const ev = await evidentiaWith(s.me.signer);
            const msg = await sendTx(ev.acceptTransfer(state.id, possessionProof(file.bytes, state.nonce), cred.cred, cred.signature), rep);
            onDone(`보유 증명이 맞아 이제 내가 보관자입니다. ${msg}`);
            reload();
            return msg;
          })
        }
      >
        수신 확인
      </button>
      <ActionStatus status={action.status} />
    </Card>
  );
}
