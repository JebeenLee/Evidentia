import { useEffect, useState } from "react";
import { ethers } from "ethers";
import { readContract } from "../lib/chain";
import { EVENT_LABEL, evidenceState, readHistory } from "../lib/history";
import { caseIdOf } from "../lib/custody";
import { Addr, FilePicker, Hash, fmtTime } from "../components/common";

// 지갑을 쓰지 않는다. 모든 조회는 VITE_RPC_URL의 읽기 전용 provider로 한다.

function fmtDuration(sec) {
  const s = Math.abs(sec);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [];
  if (d) parts.push(`${d}일`);
  if (h) parts.push(`${h}시간`);
  if (m || parts.length === 0) parts.push(`${m}분`);
  return parts.join(" ");
}

function CredStatus({ c }) {
  if (!c) return <span className="muted">자격 기록 없음</span>;
  return (
    <span className="credstatus">
      기록 당시 {c.atRecord ? <span className="badge ok">유효</span> : <span className="badge">무효</span>} / 현재{" "}
      {c.currentlyValid && <span className="badge ok">유효</span>}
      {c.revokedAt > 0 && <span className="badge">폐기 ({fmtTime(c.revokedAt)})</span>}
      {c.removedAt > 0 && <span className="badge warnb">발급자 해제 ({fmtTime(c.removedAt)})</span>}
    </span>
  );
}

function WitnessInfo({ r }) {
  const w = r.witness;
  if (!w) return <span className="badge neutral">참관 서명 없음</span>;
  const same = r.args.witnessIssuer === r.args.issuer;
  return (
    <>
      <span className={same ? "badge warnb" : "badge ok"}>참관 서명: {same ? "같은 기관" : "다른 기관"}</span> 참관인 <Addr value={w.address} /> · 자격
      발급자 <Addr value={w.issuer?.address} name={w.issuer?.name} /> · <CredStatus c={w} />
    </>
  );
}

function HistoryRow({ r }) {
  const a = r.args;
  let who = null;
  let detail = null;
  switch (r.name) {
    case "EvidenceRegistered": {
      const gap = r.time - Number(a.acquiredAt);
      who = a.custodian;
      detail = (
        <>
          신고된 수집 일시 {fmtTime(a.acquiredAt)} · 등록까지 {gap >= 0 ? fmtDuration(gap) : `${fmtDuration(gap)} (수집 일시가 등록보다 늦음)`}
          <br />
          도구 {a.tool} · 대상 {a.target}
          <br />
          <WitnessInfo r={r} />
        </>
      );
      break;
    }
    case "TransferRequested":
      who = a.from;
      detail = (
        <>
          받을 사람 <Addr value={a.to} />
        </>
      );
      break;
    case "TransferCancelled":
      who = a.from;
      detail = (
        <>
          취소된 요청의 받을 사람 <Addr value={a.to} />
        </>
      );
      break;
    case "TransferCompleted":
      who = a.to;
      detail = (
        <>
          보낸 사람 <Addr value={a.from} /> → 받은 사람(보유 증명 통과) · 인계 {a.seq.toString()}회째
        </>
      );
      break;
    case "ReportAttached":
      who = a.custodian;
      detail = (
        <>
          보고서 해시 <Hash value={a.reportHash} />
        </>
      );
      break;
  }
  return (
    <tr>
      <td>
        <strong>{EVENT_LABEL[r.name]}</strong>
        <br />
        <span className="muted">블록 #{r.blockNumber}</span>
      </td>
      <td>{fmtTime(r.time)}</td>
      <td>
        <Addr value={who} />
        {r.issuer ? (
          <>
            <br />
            <span className="muted">자격 발급자</span> <Addr value={r.issuer.address} name={r.issuer.name} />
          </>
        ) : null}
      </td>
      <td>
        {r.name === "TransferCancelled" ? <span className="muted">취소에는 자격 기록 없음</span> : <CredStatus c={r.cred} />}
      </td>
      <td>{detail}</td>
    </tr>
  );
}

export default function VerifyTab() {
  const [caseName, setCaseName] = useState("사건-2026-001");
  const [list, setList] = useState(null);
  const [selected, setSelected] = useState(null);
  const [state, setState] = useState(null);
  const [history, setHistory] = useState(null);
  const [file, setFile] = useState(null);
  const [err, setErr] = useState(null);

  async function search() {
    setErr(null);
    setSelected(null);
    setState(null);
    setHistory(null);
    setFile(null);
    try {
      const caseId = caseIdOf(caseName.trim());
      const logs = await readContract.queryFilter(readContract.filters.EvidenceRegistered(null, caseId), 0, "latest");
      setList(logs.map((l) => ({ id: l.args.id, fileHash: l.args.fileHash, custodian: l.args.custodian, blockNumber: l.blockNumber })));
    } catch (e) {
      setErr(e.shortMessage || e.message);
    }
  }

  // 다른 증거를 고르면 화면을 비우고, 같은 증거의 주기적 새로고침은 비우지 않고 값만 바꾼다
  async function open(id, refresh = false) {
    if (!refresh) {
      setSelected(id);
      setState(null);
      setHistory(null);
      setFile(null);
    }
    try {
      setState(await evidenceState(id));
      setHistory(await readHistory(id));
    } catch (e) {
      setErr(e.shortMessage || e.message);
    }
  }

  useEffect(() => {
    if (!selected) return;
    const t = setInterval(() => open(selected, true), 10000);
    return () => clearInterval(t);
  }, [selected]);

  const pending = state && state.pendingTo !== ethers.ZeroAddress;

  return (
    <section>
      <h2>검증</h2>
      <p className="muted">지갑 없이 동작합니다. 파일은 이 브라우저 안에서만 해시를 계산합니다.</p>

      <div className="card">
        <h3>1. 사건의 증거 찾기</h3>
        <div className="row">
          <div className="field">
            <label>사건 이름</label>
            <input value={caseName} onChange={(e) => setCaseName(e.target.value)} />
          </div>
        </div>
        <button onClick={search} disabled={!caseName.trim()}>
          조회
        </button>
        {err && <p className="status err">❌ {err}</p>}
        {list && (
          <table>
            <thead>
              <tr>
                <th>증거 id</th>
                <th>등록된 파일 해시</th>
                <th>등록 블록</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {list.map((x) => (
                <tr key={x.id} className={x.id === selected ? "selected" : ""}>
                  <td>
                    <Hash value={x.id} />
                  </td>
                  <td>
                    <Hash value={x.fileHash} />
                  </td>
                  <td>#{x.blockNumber}</td>
                  <td>
                    <button className="secondary small" onClick={() => open(x.id)}>
                      선택
                    </button>
                  </td>
                </tr>
              ))}
              {list.length === 0 && (
                <tr>
                  <td colSpan={4} className="muted">
                    이 사건으로 등록된 증거가 없습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>

      {state && (
        <>
          <div className="card">
            <h3>2. 파일 비교</h3>
            <FilePicker key={state.id} label="넘겨받은 파일" onLoaded={setFile} />
            {file &&
              (file.hash === state.fileHash ? (
                <p className="status ok">✅ 해시 일치: 등록된 뒤로 이 파일은 바뀌지 않았습니다.</p>
              ) : (
                <p className="status err">
                  ❌ 해시 불일치: 등록된 해시 <Hash value={state.fileHash} />와 다릅니다.
                </p>
              ))}
          </div>

          <div className="card">
            <h3>3. 현재 상태</h3>
            <table>
              <tbody>
                <tr>
                  <th>증거 id</th>
                  <td>
                    <Hash value={state.id} />
                  </td>
                </tr>
                <tr>
                  <th>등록된 파일 해시</th>
                  <td>
                    <Hash value={state.fileHash} />
                  </td>
                </tr>
                <tr>
                  <th>현재 보관자</th>
                  <td>
                    <Addr value={state.custodian} /> · 인계 {state.seq}회
                    {pending && <span className="badge warnb">수신 미확인</span>}
                    {pending && <span className="muted"> 인계를 요청했지만 받는 사람이 아직 수신 확인을 하지 않아, 보관자는 보낸 사람 그대로입니다.</span>}
                  </td>
                </tr>
                <tr>
                  <th>진행 중인 인계</th>
                  <td>
                    {pending ? (
                      <>
                        <Addr value={state.custodian} /> → <Addr value={state.pendingTo} /> ({fmtTime(state.requestedAt)} 요청) <span className="badge warnb">수신 미확인</span>
                      </>
                    ) : (
                      "없음"
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="card">
            <h3>4. 이력 (시간순)</h3>
            {!history ? (
              <p className="muted">불러오는 중…</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>기록</th>
                    <th>블록 시각</th>
                    <th>누가</th>
                    <th>그 기록에 쓴 자격</th>
                    <th>내용</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((r) => (
                    <HistoryRow key={r.txHash + r.logIndex} r={r} />
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </section>
  );
}
