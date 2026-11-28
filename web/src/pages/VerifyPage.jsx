// 블록체인 기록 확인: 증거 ID·거래 해시, 또는 파일 + 사건 이름으로 증거를 찾아 기관 노드 4개의 기록을 비교한다
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ethers } from "ethers";
import { api } from "../lib/api";
import { caseIdOf } from "../lib/evidentia";
import { Alert, Card, Did, Field, FilePicker, Hash, Loadable, PageHeader, useLoad } from "../components/ui";
import { ChainCheck } from "../components/chaincheck";

const isHash = (v) => /^0x[0-9a-fA-F]{64}$/.test(v);
const evidenceIdOf = (fileHash, caseId) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bytes32", "bytes32"], [fileHash, caseId]));

export default function VerifyPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [file, setFile] = useState(null);
  const [caseName, setCaseName] = useState("");
  const [finding, setFinding] = useState(null); // 찾는 중 / 못 찾음 안내
  const cases = useLoad(() => api("/api/cases"), []);

  const open = (evidenceId) => navigate(`/verify/${evidenceId}`);

  async function findByText() {
    const v = text.trim();
    setFinding({ busy: true });
    try {
      // 증거 ID로 먼저 찾고, 없으면 거래 해시로 본다
      await api(`/api/evidence/${v}`);
      setFinding(null);
      return open(v);
    } catch {
      // 증거 ID가 아니면 아래로
    }
    try {
      const r = await api(`/api/tx/${v}`);
      setFinding(null);
      open(r.evidenceId);
    } catch (e) {
      setFinding({ error: e.message });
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
        <Card title="증거 ID 또는 거래 해시로 찾기" subtitle="증거 화면의 증거 ID나, MetaMask 활동 탭의 거래 해시를 붙여 넣으세요">
          <Field label="증거 ID 또는 거래 해시" error={text.trim() && !isHash(text.trim()) ? "0x로 시작하는 64자리 16진수입니다" : null}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="0x…" />
          </Field>
          <button className="primary" disabled={!isHash(text.trim()) || finding?.busy} onClick={findByText}>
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
