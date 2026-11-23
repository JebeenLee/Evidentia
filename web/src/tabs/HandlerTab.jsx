import { useCallback, useEffect, useState } from "react";
import { ethers } from "ethers";
import { CHAIN_ID, CONTRACT_ADDRESS } from "../lib/config";
import { getSigner, issuerInfo, readContract, writeContract } from "../lib/chain";
import { evidenceState } from "../lib/history";
import {
  ACQUISITION_TYPES,
  buildWitnessRequest,
  buildWitnessResult,
  downloadJson,
  parseWitnessRequest,
  parseWitnessResult,
  EMPTY_WITNESS,
  ROLE_LABEL,
  commitmentOf,
  domain,
  inspectCredential,
  parseCredentialJson,
  possessionProof,
  randomNonce,
} from "../lib/custody";
import { Addr, FilePicker, Hash, JsonPicker, TxStatus, fmtTime, useTx } from "../components/common";

const dom = domain(CHAIN_ID, CONTRACT_ADDRESS);

async function loadCredential(text) {
  const p = parseCredentialJson(text);
  const { issuer, digest } = inspectCredential(dom, p);
  const info = await issuerInfo(issuer);
  const revokedAt = Number(await readContract.revokedAt(issuer, digest));
  return { ...p, issuer, issuerName: info?.name || null, issuerActive: !!info && info.registeredAt > 0 && info.removedAt === 0, digest, revokedAt };
}

// 나와 관련된 증거: 등록했거나 넘겨받은 것 중 지금 보관 중인 것, 그리고 나에게 온 요청
async function loadMyEvidence(me) {
  const ids = new Set();
  for (const l of await readContract.queryFilter(readContract.filters.EvidenceRegistered(null, null, me), 0, "latest")) ids.add(l.args.id);
  for (const l of await readContract.queryFilter(readContract.filters.TransferCompleted(null, null, me), 0, "latest")) ids.add(l.args.id);
  const incomingIds = new Set();
  for (const l of await readContract.queryFilter(readContract.filters.TransferRequested(null, null, me), 0, "latest")) incomingIds.add(l.args.id);

  const held = [];
  for (const id of ids) {
    const e = await evidenceState(id);
    if (e.custodian === me) held.push(e);
  }
  const incoming = [];
  for (const id of incomingIds) {
    const e = await evidenceState(id);
    if (e.pendingTo === me) incoming.push(e);
  }
  return { held, incoming };
}

function CredentialCard({ wallet, cred, setCred }) {
  const [tx, runTx] = useTx();
  const [err, setErr] = useState(null);

  async function onLoaded(text) {
    setErr(null);
    try {
      setCred(await loadCredential(text));
    } catch (e) {
      setErr(e.message);
    }
  }

  async function selfRevoke() {
    const r = await runTx("본인 자격 폐기", async () => (await writeContract()).contract.revokeOwnCredential(cred.cred));
    if (r) setCred({ ...cred, revokedAt: Number(await readContract.revokedAt(cred.issuer, cred.digest)) });
  }

  const now = Math.floor(Date.now() / 1000);
  return (
    <div className="card">
      <h3>내 자격</h3>
      <JsonPicker label="자격 JSON 불러오기" onLoaded={onLoaded} />
      {err && <p className="status err">❌ {err}</p>}
      {cred && (
        <>
          <table>
            <tbody>
              <tr>
                <th>소유자</th>
                <td>
                  <Addr value={cred.cred.holder} />
                  {wallet.account && wallet.account !== cred.cred.holder && <span className="warn"> · 연결된 계정의 자격이 아닙니다</span>}
                </td>
              </tr>
              <tr>
                <th>사건</th>
                <td>
                  {cred.json.caseName} <span className="muted">({ROLE_LABEL[cred.cred.role] || cred.cred.role})</span>
                </td>
              </tr>
              <tr>
                <th>발급자</th>
                <td>
                  <Addr value={cred.issuer} name={cred.issuerName || "등록되지 않은 발급자"} />
                  {cred.issuerName && !cred.issuerActive && <span className="bad"> · 해제된 발급자</span>}
                </td>
              </tr>
              <tr>
                <th>유효기간</th>
                <td>
                  {fmtTime(cred.cred.validUntil)}까지 {Number(cred.cred.validUntil) < now && <span className="bad">· 만료됨</span>}
                </td>
              </tr>
              <tr>
                <th>폐기</th>
                <td>{cred.revokedAt ? <span className="bad">폐기됨 ({fmtTime(cred.revokedAt)})</span> : "폐기되지 않음"}</td>
              </tr>
            </tbody>
          </table>
          <button className="danger" onClick={selfRevoke} disabled={!!cred.revokedAt || wallet.account !== cred.cred.holder}>
            본인 자격 폐기
          </button>
          <TxStatus state={tx} />
        </>
      )}
    </div>
  );
}

const tsOf = (local) => (local ? Math.floor(new Date(local).getTime() / 1000) : null);
const toLocalInput = (sec) => {
  const d = new Date(Number(sec) * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

async function inspectWitness(parsed, issuerOfRegistrant) {
  const { issuer, digest } = inspectCredential(dom, parsed.cred);
  const info = await issuerInfo(issuer);
  const revokedAt = Number(await readContract.revokedAt(issuer, digest));
  return { ...parsed, credIssuer: issuer, credIssuerName: info?.name || null, revokedAt, sameOrg: issuer === issuerOfRegistrant };
}

function RegisterCard({ wallet, cred, onDone }) {
  const [file, setFile] = useState(null);
  const [acquiredAt, setAcquiredAt] = useState("");
  const [tool, setTool] = useState("");
  const [target, setTarget] = useState("");
  const [witness, setWitness] = useState(null);
  const [witnessErr, setWitnessErr] = useState(null);
  const [registeredId, setRegisteredId] = useState(null);
  const [tx, runTx] = useTx();

  const ts = tsOf(acquiredAt);
  const base = cred && file && ts && tool.trim() && target.trim() && wallet.account;

  // 첨부한 참관 서명이 지금 입력과 맞는지
  const witnessProblems = [];
  if (witness && base) {
    const a = witness.acquisition;
    if (a.fileHash !== file.hash) witnessProblems.push("파일 해시");
    if (a.caseId !== cred.cred.caseId) witnessProblems.push("사건");
    if (a.collector !== wallet.account) witnessProblems.push("등록자 주소");
    if (a.acquiredAt !== BigInt(ts)) witnessProblems.push("수집 일시");
    if (witness.witness !== witness.cred.cred.holder) witnessProblems.push("참관인 자격의 소유자");
  }

  function makeRequest() {
    const req = buildWitnessRequest({
      caseName: cred.json.caseName,
      fileHash: file.hash,
      caseId: cred.cred.caseId,
      collector: wallet.account,
      acquiredAt: ts,
      tool,
      target,
      dom,
    });
    downloadJson(`witness-request-${file.hash.slice(2, 10)}.json`, req);
  }

  async function attach(text) {
    setWitnessErr(null);
    try {
      const parsed = parseWitnessResult(dom, text);
      setWitness(await inspectWitness(parsed, cred?.issuer));
      setAcquiredAt(toLocalInput(parsed.acquisition.acquiredAt));
      if (parsed.json.request.tool && !tool) setTool(parsed.json.request.tool);
      if (parsed.json.request.target && !target) setTarget(parsed.json.request.target);
    } catch (e) {
      setWitness(null);
      setWitnessErr(e.message);
    }
  }

  async function register() {
    const id = await readContract.evidenceId(file.hash, cred.cred.caseId);
    const witnessArg = witness ? { signature: witness.signature, cred: witness.cred.cred, credSignature: witness.cred.sig } : EMPTY_WITNESS;
    const r = await runTx("증거 등록", async () =>
      (await writeContract()).contract.registerEvidence(file.hash, BigInt(ts), tool, target, cred.cred, cred.sig, witnessArg),
    );
    if (r) {
      setRegisteredId(id);
      setWitness(null); // 참관 서명은 이 등록에만 쓴다
      onDone();
    }
  }

  return (
    <div className="card">
      <h3>증거 등록</h3>
      <p className="muted">파일은 이 브라우저 안에서만 해시를 계산하고, 어디로도 전송하지 않습니다.</p>
      <FilePicker label="증거 파일" onLoaded={setFile} />
      <div className="row">
        <div className="field">
          <label>수집 일시 (신고)</label>
          <input type="datetime-local" step="1" value={acquiredAt} onChange={(e) => setAcquiredAt(e.target.value)} />
        </div>
        <div className="field">
          <label>수집 도구</label>
          <input value={tool} onChange={(e) => setTool(e.target.value)} placeholder="예: FTK Imager 4.7" />
        </div>
        <div className="field">
          <label>대상 시스템</label>
          <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="예: web-server-01 /dev/sda" />
        </div>
      </div>

      <div className="sub">
        <h4>참관 서명 (선택)</h4>
        <p className="muted">
          ① 서명 요청 JSON을 내려받아 참관인에게 전달 → ② 참관인이 아래 "참관 서명 (참관인용)"에서 서명한 결과 JSON을 받아 첨부 → ③ 등록. 첨부하지
          않으면 참관 서명 없이 등록됩니다.
        </p>
        <button className="secondary" onClick={makeRequest} disabled={!base}>
          ① 서명 요청 JSON 내려받기
        </button>
        <JsonPicker label="② 참관 서명 결과 JSON 첨부" onLoaded={attach} />
        {witnessErr && <p className="status err">❌ {witnessErr}</p>}
        {witness && (
          <p className={witnessProblems.length ? "status err" : "status ok"}>
            참관인 <Addr value={witness.witness} /> · 자격 발급자 <Addr value={witness.credIssuer} name={witness.credIssuerName || "등록되지 않은 발급자"} />{" "}
            {cred && <span className="badge neutral">{witness.sameOrg ? "등록자와 같은 기관" : "등록자와 다른 기관"}</span>}
            {witness.revokedAt > 0 && <span className="badge">참관인 자격 폐기됨</span>}
            {witnessProblems.length > 0 && <> · 지금 입력과 다른 항목: {witnessProblems.join(", ")}</>}{" "}
            <button className="secondary small" onClick={() => setWitness(null)}>
              첨부 해제
            </button>
          </p>
        )}
      </div>

      <button onClick={register} disabled={!base || witnessProblems.length > 0}>
        등록{witness ? " (참관 서명 포함)" : ""}
      </button>
      {!cred && <p className="muted">먼저 자격 JSON을 불러오세요.</p>}
      <TxStatus state={tx} />
      {registeredId && tx.status === "done" && (
        <p className="muted">
          증거 id <Hash value={registeredId} />
        </p>
      )}
    </div>
  );
}

// 참관인이 서명 요청 JSON을 불러와 서명하고 결과를 내려받는다
function WitnessCard({ wallet }) {
  const [req, setReq] = useState(null);
  const [wcred, setWcred] = useState(null);
  const [err, setErr] = useState(null);
  const [done, setDone] = useState(null);

  async function loadReq(text) {
    setErr(null);
    setDone(null);
    try {
      const r = parseWitnessRequest(text);
      if (r.json.domain?.verifyingContract?.toLowerCase() !== CONTRACT_ADDRESS.toLowerCase()) throw new Error("다른 컨트랙트용 요청입니다.");
      setReq(r);
    } catch (e) {
      setErr(e.message);
    }
  }

  async function loadCred(text) {
    setErr(null);
    try {
      setWcred(await loadCredential(text));
    } catch (e) {
      setErr(e.message);
    }
  }

  async function sign() {
    setErr(null);
    try {
      const signer = await getSigner();
      const signature = await signer.signTypedData(dom, ACQUISITION_TYPES, req.acquisition);
      const result = buildWitnessResult({ request: req.json, witness: await signer.getAddress(), signature, credentialJson: wcred.json });
      downloadJson(`witness-signed-${req.acquisition.fileHash.slice(2, 10)}.json`, result);
      setDone(result);
    } catch (e) {
      setErr(e?.code === "ACTION_REJECTED" ? "서명을 거부했습니다." : e?.shortMessage || e?.message);
    }
  }

  const caseMismatch = req && wcred && wcred.cred.caseId !== req.acquisition.caseId;
  const notMine = wcred && wallet.account && wcred.cred.holder !== wallet.account;
  return (
    <div className="card">
      <h3>참관 서명 (참관인용)</h3>
      <p className="muted">증거 확보를 지켜본 사람이 등록자가 만든 서명 요청에 서명합니다. 서명하는 값은 파일 해시, 사건, 등록자, 수집 일시입니다.</p>
      <div className="row">
        <JsonPicker label="서명 요청 JSON" onLoaded={loadReq} />
        <JsonPicker label="참관인 본인의 자격 JSON" onLoaded={loadCred} />
      </div>
      {req && (
        <table>
          <tbody>
            <tr>
              <th>사건</th>
              <td>{req.json.caseName}</td>
            </tr>
            <tr>
              <th>파일 해시</th>
              <td>
                <Hash value={req.acquisition.fileHash} />
              </td>
            </tr>
            <tr>
              <th>등록자</th>
              <td>
                <Addr value={req.acquisition.collector} />
              </td>
            </tr>
            <tr>
              <th>수집 일시</th>
              <td>{fmtTime(req.acquisition.acquiredAt)}</td>
            </tr>
            <tr>
              <th>도구 / 대상</th>
              <td>
                {req.json.tool} / {req.json.target}
              </td>
            </tr>
          </tbody>
        </table>
      )}
      {wcred && (
        <p className="muted">
          참관인 자격: <Addr value={wcred.cred.holder} /> · 발급자 <Addr value={wcred.issuer} name={wcred.issuerName || "등록되지 않은 발급자"} />
          {wcred.revokedAt > 0 && <span className="bad"> · 폐기됨</span>}
        </p>
      )}
      {caseMismatch && <p className="warn">자격의 사건이 요청의 사건과 다릅니다.</p>}
      {notMine && <p className="warn">연결된 계정의 자격이 아닙니다.</p>}
      {req && wallet.account === req.acquisition.collector && <p className="warn">등록자 본인은 참관 서명을 할 수 없습니다 (등록이 거부됩니다).</p>}
      <button onClick={sign} disabled={!req || !wcred}>
        서명하고 결과 JSON 내려받기
      </button>
      {err && <p className="status err">❌ {err}</p>}
      {done && <p className="status ok">✅ 참관 서명을 만들었습니다. 내려받은 결과 JSON을 등록자에게 전달하세요.</p>}
    </div>
  );
}

function HeldItem({ e, cred, onDone, runTx }) {
  const [to, setTo] = useState("");
  const [file, setFile] = useState(null);
  const [report, setReport] = useState(null);
  const pending = e.pendingTo !== ethers.ZeroAddress;
  const fileMatches = file && file.hash === e.fileHash;
  const caseMatches = cred && cred.cred.caseId === e.caseId;

  async function offer() {
    const nonce = randomNonce();
    const commitment = await commitmentOf(file.bytes, nonce);
    const r = await runTx("인계 요청", async () =>
      (await writeContract()).contract.offerTransfer(e.id, ethers.getAddress(to), nonce, commitment, cred.cred, cred.sig),
    );
    if (r) onDone();
  }

  async function attachReport() {
    const r = await runTx("보고서 연결", async () => (await writeContract()).contract.attachReport(e.id, report.hash, cred.cred, cred.sig));
    if (r) onDone();
  }

  async function cancel() {
    const r = await runTx("요청 취소", async () => (await writeContract()).contract.cancelTransfer(e.id));
    if (r) onDone();
  }

  return (
    <div className="item">
      <p>
        증거 id <Hash value={e.id} />
        <br />
        파일 해시 <Hash value={e.fileHash} /> · 인계 {e.seq}회 {cred && !caseMatches && <span className="warn">· 불러온 자격과 사건이 다릅니다</span>}
      </p>
      {pending ? (
        <>
          <p>
            <span className="warn">인계 요청 중</span> → <Addr value={e.pendingTo} /> ({fmtTime(e.requestedAt)}), 받는 쪽의 수신 확인을 기다리는 중
          </p>
          <button className="secondary" onClick={cancel}>
            요청 취소
          </button>
        </>
      ) : (
        <>
          <div className="row">
            <div className="field">
              <label>받을 사람 주소</label>
              <input value={to} onChange={(ev) => setTo(ev.target.value.trim())} placeholder="0x…" />
            </div>
          </div>
          <FilePicker label="원본 파일 다시 선택 (보유 증명용 commitment 계산)" onLoaded={setFile} />
          {file && !fileMatches && <p className="status err">❌ 선택한 파일의 해시가 등록된 해시와 다릅니다. 원본 파일을 선택하세요.</p>}
          <button onClick={offer} disabled={!cred || !ethers.isAddress(to) || !fileMatches}>
            인계 요청
          </button>
        </>
      )}
      <div className="sub">
        <FilePicker label="분석 보고서 연결 (보고서 파일의 해시만 기록)" onLoaded={setReport} />
        <button className="secondary" onClick={attachReport} disabled={!cred || !report}>
          보고서 연결
        </button>
      </div>
    </div>
  );
}

function IncomingItem({ e, cred, onDone, runTx }) {
  const [file, setFile] = useState(null);
  const caseMatches = cred && cred.cred.caseId === e.caseId;

  async function accept() {
    // 받는 쪽은 체인에서 nonce를 읽고, 실제로 받은 파일로 proof를 계산한다
    const { nonce } = await evidenceState(e.id);
    const proof = await possessionProof(file.bytes, nonce);
    const r = await runTx("수신 확인", async () => (await writeContract()).contract.acceptTransfer(e.id, proof, cred.cred, cred.sig));
    if (r) onDone();
  }

  return (
    <div className="item">
      <p>
        증거 id <Hash value={e.id} />
        <br />
        보낸 사람 <Addr value={e.custodian} /> · 요청 시각 {fmtTime(e.requestedAt)}
        <br />
        등록된 파일 해시 <Hash value={e.fileHash} /> {cred && !caseMatches && <span className="warn">· 불러온 자격과 사건이 다릅니다</span>}
      </p>
      <FilePicker label="받은 파일 선택" onLoaded={setFile} />
      {file && file.hash !== e.fileHash && (
        <p className="warn">선택한 파일의 해시가 등록된 해시와 다릅니다. 이 파일로 수신 확인하면 보유 증명에서 거부됩니다.</p>
      )}
      <button onClick={accept} disabled={!cred || !file}>
        수신 확인
      </button>
    </div>
  );
}

export default function HandlerTab({ wallet }) {
  const [cred, setCred] = useState(null);
  const [lists, setLists] = useState({ held: [], incoming: [] });
  const [loading, setLoading] = useState(false);
  // 목록의 항목은 새로고침 때 다시 그려지므로, 인계 관련 결과는 목록 위에 표시한다
  const [heldTx, runHeldTx] = useTx();
  const [incomingTx, runIncomingTx] = useTx();

  const refresh = useCallback(async () => {
    if (!wallet.account) return setLists({ held: [], incoming: [] });
    setLoading(true);
    try {
      setLists(await loadMyEvidence(wallet.account));
    } finally {
      setLoading(false);
    }
  }, [wallet.account]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <section>
      <h2>취급자</h2>
      <p className="muted">
        연결된 계정: <Addr value={wallet.account} />
      </p>
      <CredentialCard wallet={wallet} cred={cred} setCred={setCred} />
      <RegisterCard wallet={wallet} cred={cred} onDone={refresh} />
      <WitnessCard wallet={wallet} />

      <div className="card">
        <h3>
          내가 보관 중인 증거{" "}
          <button className="secondary small" onClick={refresh}>
            새로고침
          </button>
        </h3>
        <TxStatus state={heldTx} />
        {loading && <p className="muted">불러오는 중…</p>}
        {lists.held.map((e) => (
          <HeldItem key={e.id} e={e} cred={cred} onDone={refresh} runTx={runHeldTx} />
        ))}
        {!loading && lists.held.length === 0 && <p className="muted">보관 중인 증거가 없습니다.</p>}
      </div>

      <div className="card">
        <h3>나에게 온 인계 요청</h3>
        <TxStatus state={incomingTx} />
        {lists.incoming.map((e) => (
          <IncomingItem key={e.id} e={e} cred={cred} onDone={refresh} runTx={runIncomingTx} />
        ))}
        {!loading && lists.incoming.length === 0 && <p className="muted">받을 요청이 없습니다.</p>}
      </div>
    </section>
  );
}
