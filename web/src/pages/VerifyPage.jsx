// 블록체인 기록 확인: 증거 ID·거래 해시, 또는 파일 + 사건 이름으로 증거를 찾아 기관 노드 4개의 기록을 비교한다
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ethers } from "ethers";
import { api } from "../lib/api";
import { caseIdOf } from "../lib/evidentia";
import { Alert, Badge, Card, Did, Field, FilePicker, Hash, Loadable, PageHeader, useLoad } from "../components/ui";
import { ChainCheck } from "../components/chaincheck";

const isHash = (v) => /^0x[0-9a-fA-F]{64}$/.test(v);
const evidenceIdOf = (fileHash, caseId) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bytes32", "bytes32"], [fileHash, caseId]));

export default function VerifyPage() {
  const { id, caseId } = useParams();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [file, setFile] = useState(null);
  const [caseName, setCaseName] = useState("");
  const [finding, setFinding] = useState(null); // 찾는 중 / 못 찾음 안내
  const cases = useLoad(() => api("/api/cases"), []);

  const open = (evidenceId) => navigate(`/verify/${evidenceId}`);

  async function findByText() {
    const v = text.trim();
    // 16진수가 아니면 사건 이름으로 보고 사건 ID를 계산한다
    if (!isHash(v)) {
      setFinding(null);
      return navigate(`/verify/case/${caseIdOf(v)}`);
    }
    setFinding({ busy: true });
    // 증거 ID → 거래 해시 → 사건 ID 순서로 찾는다
    try {
      await api(`/api/evidence/${v}`);
      setFinding(null);
      return open(v);
    } catch {
      // 증거 ID가 아니면 아래로
    }
    try {
      const r = await api(`/api/tx/${v}`);
      setFinding(null);
      return open(r.evidenceId);
    } catch {
      // 거래 해시도 아니면 아래로
    }
    try {
      await api(`/api/cases/${v}/evidence`);
      setFinding(null);
      return navigate(`/verify/case/${v}`);
    } catch {
      setFinding({ error: "증거 ID, 거래 해시, 사건 ID 어느 것으로도 찾지 못했습니다. 없거나 볼 권한이 없습니다." });
    }
  }

  function findByFile() {
    setFinding(null);
    open(evidenceIdOf(file.hash, caseIdOf(caseName.trim())));
  }

  return (
    <>
      <PageHeader
        title="블록체인 기록 확인"
        description="증거가 블록체인에 기록됐는지, 기관마다 따로 운영하는 노드 4개가 모두 같은 기록을 갖고 있는지 확인합니다. 자격이 있는 사건의 증거만 확인할 수 있습니다."
      />
      <div className="grid two">
        <Card title="ID로 찾기" subtitle="증거 ID, 거래 해시(MetaMask 활동 탭), 사건 ID, 또는 사건 이름을 넣으세요">
          <Field label="증거 ID · 거래 해시 · 사건 ID · 사건 이름" hint="사건으로 찾으면 그 사건의 증거를 모두 확인합니다">
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="0x… 또는 사건-2026-001" list="verify-cases" />
          </Field>
          <button className="primary" disabled={!text.trim() || finding?.busy} onClick={findByText}>
            {finding?.busy ? "찾는 중…" : "찾기"}
          </button>
        </Card>
        <Card title="파일과 사건으로 찾기" subtitle="파일 지문과 사건 이름으로 증거 ID를 계산합니다. 파일은 보내지 않습니다">
          <FilePicker label="증거 파일" onLoaded={setFile} />
          <Field label="사건 이름" hint="띄어쓰기까지 같아야 같은 사건입니다">
            <input value={caseName} onChange={(e) => setCaseName(e.target.value)} list="verify-cases" placeholder="사건-2026-001" />
            <datalist id="verify-cases">
              {(cases.data || []).filter((c) => c.name).map((c) => (
                <option key={c.caseId} value={c.name} />
              ))}
            </datalist>
          </Field>
          <button className="primary" disabled={!file?.hash || !caseName.trim()} onClick={findByFile}>
            찾기
          </button>
        </Card>
      </div>
      {finding?.error && <Alert tone="danger" title="찾지 못했습니다">{finding.error}</Alert>}
      {id && <Result key={id} id={id} />}
      {caseId && <CaseResult key={caseId} caseId={caseId} />}
    </>
  );
}

function Result({ id }) {
  const ev = useLoad(() => api(`/api/evidence/${id}`), [id]);
  if (ev.error) {
    return (
      <Alert tone="danger" title="찾지 못했습니다">
        {ev.error.message} 파일로 찾았다면, 등록된 파일과 다르거나 사건 이름이 다를 수 있습니다.
      </Alert>
    );
  }
  return (
    <Loadable state={ev}>
      {({ state, history }) => (
        <>
          <Card title="찾은 증거" subtitle="블록체인에 기록된 증거입니다">
            <dl className="kv">
              <dt>증거 ID</dt>
              <dd>
                <Hash value={state.id} full />
              </dd>
              <dt>사건</dt>
              <dd>{state.caseName || <Hash value={state.caseId} />}</dd>
              <dt>파일 지문</dt>
              <dd>
                <Hash value={state.fileHash} />
              </dd>
              <dt>현재 보관자</dt>
              <dd>
                <Did value={state.custodian} /> · 인계 {state.seq}회 · 기록 {history.length}건
              </dd>
            </dl>
            <Link to={`/evidence/${state.id}`}>증거 화면에서 이력 보기 →</Link>
          </Card>
          <ChainCheck id={state.id} autoRun />
        </>
      )}
    </Loadable>
  );
}

/// 사건의 증거마다 노드 4개 비교 결과를 한 줄씩
function CaseResult({ caseId }) {
  const data = useLoad(async () => {
    const c = await api(`/api/cases/${caseId}/evidence`);
    const checks = await Promise.all(c.evidence.map((e) => api(`/api/evidence/${e.id}/verify`).catch((err) => ({ error: err.message }))));
    return { ...c, checks };
  }, [caseId]);
  if (data.error) return <Alert tone="danger" title="찾지 못했습니다">사건이 없거나 볼 권한이 없습니다. 사건 이름은 띄어쓰기까지 같아야 합니다.</Alert>;
  return (
    <Loadable state={data}>
      {({ name, evidence, checks }) => {
        const agree = checks.filter((c) => c.allAgree).length;
        return (
          <Card title={name || "사건"} subtitle={`사건 ID ${caseId.slice(0, 10)}…${caseId.slice(-6)} · 노드에 직접 물어 증거마다 비교한 결과`}>
            {evidence.length === 0 ? (
              <Alert tone="warn" title="이 사건에 등록된 증거가 없습니다">증거가 등록되면 여기서 확인할 수 있습니다.</Alert>
            ) : agree === evidence.length ? (
              <Alert tone="ok" title={`증거 ${evidence.length}건 모두 기관 노드 4개의 기록이 같습니다`}>각 증거를 누르면 블록 번호·거래 해시·블록 해시까지 볼 수 있습니다.</Alert>
            ) : (
              <Alert tone="warn" title={`증거 ${evidence.length}건 중 ${agree}건만 노드 4개 기록이 모두 같습니다`}>아래에서 다른 증거를 눌러 어느 노드가 다른지 확인하세요.</Alert>
            )}
            {evidence.length > 0 && (
              <table className="chain-check">
                <thead>
                  <tr>
                    <th>증거</th>
                    <th>파일 지문</th>
                    <th>현재 보관자</th>
                    <th>노드 비교</th>
                  </tr>
                </thead>
                <tbody>
                  {evidence.map((e, i) => {
                    const c = checks[i];
                    return (
                      <tr key={e.id}>
                        <td>
                          <Link to={`/verify/${e.id}`}>{e.id.slice(0, 10)}…</Link>
                        </td>
                        <td>
                          <Hash value={e.fileHash} />
                        </td>
                        <td>
                          <Did value={e.custodian} />
                        </td>
                        <td>
                          {c.error ? (
                            <Badge tone="danger">확인 실패</Badge>
                          ) : c.allAgree ? (
                            <Badge tone="ok">일치 {c.agreeing}/{c.total}</Badge>
                          ) : (
                            <Badge tone="warn">
                              {c.agreeing}/{c.total} 일치
                            </Badge>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </Card>
        );
      }}
    </Loadable>
  );
}
