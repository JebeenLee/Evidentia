import { useEffect, useMemo, useState } from "react";
import { Navigate } from "react-router";
import { useSession } from "../session";
import { CHAIN_ID } from "../lib/config";
import { chooseAccounts, connect, getSigner, hasWallet } from "../lib/wallet";
import { loginWithDid } from "../lib/api";
import { addVc, listVcs, readJsonFile, removeVc } from "../lib/vcstore";
import { didOf, parseDid } from "../lib/evidentia";
import { explainError } from "../lib/errors";
import { Alert, Badge, Field, Spinner } from "../components/ui";
import { VcSummary } from "../components/vc";

export default function LoginPage() {
  const s = useSession();
  // MetaMask에서 이미 연결된 계정이 있으면 그 계정을 바로 쓴다 (계정을 바꾸면 따라간다)
  const [connected, setConnected] = useState(null);
  const key = s.account ?? connected;
  const [customDid, setCustomDid] = useState(false);
  const [didText, setDidText] = useState("");
  const [vcs, setVcs] = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const did = useMemo(() => {
    try {
      if (customDid) {
        const p = parseDid(didText);
        if (p.chainId !== BigInt(CHAIN_ID)) return { error: `체인 ${CHAIN_ID}(0x${CHAIN_ID.toString(16)})의 DID가 아닙니다` };
        return { value: didOf(CHAIN_ID, p.address) };
      }
      return key ? { value: didOf(CHAIN_ID, key) } : {};
    } catch (e) {
      return { error: e.message };
    }
  }, [customDid, didText, key]);

  useEffect(() => {
    if (!did.value) return setVcs([]);
    const list = listVcs(did.value);
    setVcs(list);
    setSelected(new Set(list.filter((v) => Date.parse(v.validUntil) > Date.now()).map((v) => v.id)));
  }, [did.value]);

  if (s.status === "in") return <Navigate to="/" replace />;

  async function onConnect() {
    setError(null);
    try {
      setConnected(await connect());
    } catch (e) {
      setError(explainError(e).message);
    }
  }

  async function onChoose() {
    setError(null);
    try {
      setConnected(await chooseAccounts());
    } catch (e) {
      setError(explainError(e).message);
    }
  }

  async function onImport(e) {
    setError(null);
    for (const file of e.target.files || []) {
      try {
        const json = await readJsonFile(file);
        for (const vc of Array.isArray(json) ? json : [json]) {
          if (vc.credentialSubject?.id?.toLowerCase() !== did.value.toLowerCase()) {
            setError(`${file.name}: 이 DID(${did.value})에게 발급된 자격이 아닙니다.`);
            continue;
          }
          addVc(did.value, vc);
        }
      } catch (err) {
        setError(`${file.name}: JSON을 읽을 수 없습니다 (${err.message})`);
      }
    }
    const list = listVcs(did.value);
    setVcs(list);
    setSelected(new Set(list.map((v) => v.id)));
    e.target.value = "";
  }

  async function onLogin() {
    setBusy(true);
    setError(null);
    try {
      const signer = await getSigner(key);
      const presented = vcs.filter((v) => selected.has(v.id));
      await loginWithDid(signer, did.value, presented);
      // 세션을 불러오면 로그인 화면이 대시보드로 넘긴다 (여기서 따로 이동하면 늦게 도착한 이동이 다른 화면을 덮을 수 있다)
      await s.refresh();
    } catch (e) {
      setError(explainError(e).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login-hero">
        <span className="brand-mark big">E</span>
        <h1>Evidentia</h1>
        <p>디지털 증거를 누가 언제 다뤘는지, 등록한 뒤 바뀌지 않았는지 DID와 블록체인으로 확인합니다.</p>
        <ol className="steps">
          <li>MetaMask로 키를 연결합니다.</li>
          <li>로그인할 DID와, 제시할 자격(VC)을 고릅니다.</li>
          <li>한 번 서명하면 게이트웨이가 DID 문서와 자격을 체인에서 확인하고, 자격에 맞는 화면만 엽니다.</li>
        </ol>
        <p className="muted small">기존 증거 관리 절차를 보완하는 검증 수단이며, 법적 효력을 대신하지 않습니다.</p>
      </div>

      <div className="login-panel card">
        <h2>DID로 로그인</h2>
        {s.notice && <Alert tone="warn">{s.notice}</Alert>}
        {!hasWallet() && <Alert tone="danger" title="MetaMask가 필요합니다">브라우저에 MetaMask 확장을 설치하세요.</Alert>}

        <div className="step">
          <div className="step-no">1</div>
          <div className="step-body">
            <strong>키 연결</strong>
            {key ? (
              <>
                <p>
                  서명 키 <code>{key}</code> <Badge tone="ok">연결됨</Badge>
                </p>
                <p className="muted small">
                  다른 계정으로 로그인하려면 MetaMask에서 계정을 바꾸세요.{" "}
                  <button className="link" onClick={onChoose}>
                    이 사이트에 연결할 계정 고르기
                  </button>
                </p>
              </>
            ) : (
              <button onClick={onConnect} disabled={!hasWallet()}>
                MetaMask 연결
              </button>
            )}
          </div>
        </div>

        <div className={`step ${key ? "" : "disabled"}`}>
          <div className="step-no">2</div>
          <div className="step-body">
            <strong>로그인할 DID</strong>
            <p className="mono small">{did.value || "—"}</p>
            <label className="check">
              <input type="checkbox" checked={customDid} onChange={(e) => setCustomDid(e.target.checked)} disabled={!key} />
              다른 DID로 로그인 (DID의 키를 교체했거나, 위임받은 키인 경우)
            </label>
            {customDid && (
              <Field label="DID" error={did.error}>
                <input value={didText} onChange={(e) => setDidText(e.target.value)} placeholder={`did:ethr:0x${CHAIN_ID.toString(16)}:0x…`} />
              </Field>
            )}
          </div>
        </div>

        <div className={`step ${did.value ? "" : "disabled"}`}>
          <div className="step-no">3</div>
          <div className="step-body">
            <strong>제시할 자격</strong>
            <p className="muted small">이 브라우저 지갑에 있는 이 DID의 자격입니다. 발급 기관에서 받은 VC JSON을 불러오거나, 로그인 뒤 요청함에서 받을 수 있습니다.</p>
            {vcs.length === 0 ? (
              <p className="muted">지갑에 자격이 없습니다. 자격 없이 로그인하면 운영자·발급 기관이 아닌 경우 볼 수 있는 화면이 없습니다.</p>
            ) : (
              <ul className="vc-pick">
                {vcs.map((vc) => (
                  <li key={vc.id}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={selected.has(vc.id)}
                        onChange={(e) => {
                          const n = new Set(selected);
                          if (e.target.checked) n.add(vc.id);
                          else n.delete(vc.id);
                          setSelected(n);
                        }}
                      />
                      <VcSummary vc={vc} />
                    </label>
                    <button
                      className="link danger"
                      onClick={() => setVcs(removeVc(did.value, vc.id))}
                      title="이 브라우저 지갑에서만 지웁니다 (폐기가 아닙니다)"
                    >
                      지갑에서 빼기
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <label className="file-button">
              VC JSON 불러오기
              <input type="file" accept="application/json,.json" multiple onChange={onImport} disabled={!did.value} />
            </label>
          </div>
        </div>

        {error && <Alert tone="danger">{error}</Alert>}
        <button className="primary wide" onClick={onLogin} disabled={!key || !did.value || busy}>
          {busy ? (
            <>
              <Spinner /> 서명하고 확인하는 중…
            </>
          ) : (
            `서명 및 로그인 (자격 ${selected.size}개 제시)`
          )}
        </button>
        <p className="muted small">서명 메시지에는 로그인할 DID와 제시하는 자격의 id가 적힙니다. 트랜잭션이 아니므로 수수료가 들지 않습니다.</p>
      </div>
    </div>
  );
}
