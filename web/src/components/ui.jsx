import { useCallback, useEffect, useRef, useState } from "react";
import { CHAIN_ID } from "../lib/config";
import { didOf } from "../lib/evidentia";
import { explainError } from "../lib/errors";
import { readFileBytes, sha256Hex } from "../lib/files";

export const ROLE_LABEL = { operator: "운영자", issuer: "발급 기관", handler: "취급자", witness: "참관인", viewer: "조회자" };

export function Badge({ tone = "neutral", children, title }) {
  return (
    <span className={`badge ${tone}`} title={title}>
      {children}
    </span>
  );
}

export function RoleBadges({ roles }) {
  if (!roles?.length) return <Badge>역할 없음</Badge>;
  return roles.map((r) => (
    <Badge key={r} tone="brand">
      {ROLE_LABEL[r] || r}
    </Badge>
  ));
}

function short(v, head = 6, tail = 4) {
  return v.length > head + tail + 2 ? `${v.slice(0, head)}…${v.slice(-tail)}` : v;
}

export function Copyable({ text, children, className = "" }) {
  const [copied, setCopied] = useState(false);
  return (
    <span
      className={`copyable ${className}`}
      title={`${text}\n(눌러서 복사)`}
      onClick={() => {
        navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
    >
      {children}
      {copied && <span className="copied">복사됨</span>}
    </span>
  );
}

/// 주소나 DID를 did:ethr로 보여준다. name이 있으면 이름을 앞에.
export function Did({ value, name, full = false }) {
  if (!value) return <span className="muted">—</span>;
  const did = value.startsWith("did:") ? value : didOf(CHAIN_ID, value);
  const addr = did.split(":").pop();
  return (
    <Copyable text={did} className="did">
      {name && <strong className="did-name">{name}</strong>}
      <code>{full ? did : `did:ethr:…${short(addr, 6, 4).slice(0)}`}</code>
    </Copyable>
  );
}

export function Hash({ value, full = false }) {
  if (!value) return <span className="muted">—</span>;
  return (
    <Copyable text={value} className="hash">
      <code>{full ? value : short(value, 10, 6)}</code>
    </Copyable>
  );
}

export function fmtTime(sec) {
  if (!sec) return "—";
  return new Date(Number(sec) * 1000).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "medium" });
}

export function fmtDuration(sec) {
  const s = Math.abs(Number(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [];
  if (d) parts.push(`${d}일`);
  if (h) parts.push(`${h}시간`);
  if (m || !parts.length) parts.push(`${m}분`);
  return parts.join(" ");
}

export function Card({ title, subtitle, actions, children, className = "" }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <header className="card-head">
          <div>
            {title && <h3>{title}</h3>}
            {subtitle && <p className="muted small">{subtitle}</p>}
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, description, actions }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {description && <p className="muted">{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>;
}

export function Field({ label, hint, children, error }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && !error && <span className="field-hint">{hint}</span>}
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}

export function Alert({ tone = "info", title, children }) {
  return (
    <div className={`alert ${tone}`}>
      {title && <strong>{title}</strong>}
      <div>{children}</div>
    </div>
  );
}

export function Spinner() {
  return <span className="spinner" aria-label="불러오는 중" />;
}

/// 비동기 데이터 불러오기
export function useLoad(fn, deps = []) {
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const reload = useCallback(async (quiet = false) => {
    if (!quiet) setState((s) => ({ ...s, loading: true }));
    try {
      const data = await fnRef.current();
      setState({ loading: false, data, error: null });
    } catch (e) {
      setState((s) => ({ loading: false, data: s.data, error: e }));
    }
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    reload();
  }, deps);
  return { ...state, reload };
}

/// 화면이 보이는 동안 ms마다 조용히 다시 불러온다 (승인·거절, 역할 변화가 새로 고침 없이 보이게)
export function usePoll(reload, ms = 5000) {
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) reload(true);
    }, ms);
    return () => clearInterval(t);
  }, [reload, ms]);
}

export function Loadable({ state, children }) {
  if (state.loading && !state.data) {
    return (
      <div className="loading">
        <Spinner /> 불러오는 중…
      </div>
    );
  }
  if (state.error && !state.data) return <Alert tone="danger" title="불러오지 못했습니다">{state.error.message}</Alert>;
  return children(state.data);
}

/// 트랜잭션·서명 실행 상태
export function useAction() {
  const [status, setStatus] = useState(null);
  const run = useCallback(async (label, fn) => {
    setStatus({ phase: "pending", label, message: "MetaMask에서 확인하세요…" });
    try {
      const result = await fn((message) => setStatus({ phase: "pending", label, message }));
      setStatus({ phase: "ok", label, message: typeof result === "string" ? result : "완료되었습니다." });
      return result;
    } catch (e) {
      setStatus({ phase: "error", label, ...explainError(e) });
      return undefined;
    }
  }, []);
  return { status, run, reset: () => setStatus(null), busy: status?.phase === "pending" };
}

export function ActionStatus({ status }) {
  if (!status) return null;
  if (status.phase === "pending") {
    return (
      <div className="action pending">
        <Spinner /> <strong>{status.label}</strong> {status.message}
      </div>
    );
  }
  if (status.phase === "ok") {
    return (
      <div className="action ok">
        ✓ <strong>{status.label}</strong> {status.message}
      </div>
    );
  }
  return (
    <div className="action error">
      <Badge tone="danger">{status.category}</Badge> <strong>{status.label} 실패</strong> {status.message}
      {status.code && <span className="muted small"> (원인 코드 {status.code})</span>}
    </div>
  );
}

/// 트랜잭션을 보내고 블록에 담길 때까지 기다린다
export async function sendTx(promise, report) {
  const tx = await promise;
  report?.(`트랜잭션 전송됨 (${tx.hash.slice(0, 10)}…). 블록에 담기기를 기다리는 중…`);
  const rc = await tx.wait();
  return `블록 #${rc.blockNumber}에 기록되었습니다.`;
}

export function FilePicker({ label = "파일", hint, onLoaded, expectHash }) {
  const [info, setInfo] = useState(null);
  const inputRef = useRef(null);
  function clear() {
    if (inputRef.current) inputRef.current.value = "";
    setInfo(null);
    onLoaded?.(null);
  }
  async function onChange(e) {
    const file = e.target.files?.[0];
    if (!file) return clear(); // 파일 창에서 취소하면 선택도 비운다
    setInfo({ name: file.name, hashing: true });
    const bytes = await readFileBytes(file);
    const hash = await sha256Hex(bytes);
    const loaded = { name: file.name, size: bytes.length, bytes, hash };
    setInfo(loaded);
    onLoaded?.(loaded);
  }
  const mismatch = expectHash && info?.hash && info.hash !== expectHash;
  return (
    <Field label={label} hint={hint ?? "파일은 이 브라우저 안에서만 해시를 계산하고 어디로도 보내지 않습니다."}>
      <span className="file-row">
        <input type="file" ref={inputRef} onChange={onChange} />
        {info && (
          <button type="button" className="small ghost" onClick={clear} title="고른 파일을 비웁니다">
            선택 해제
          </button>
        )}
      </span>
      {info?.hashing && (
        <span className="field-hint">
          <Spinner /> 해시 계산 중…
        </span>
      )}
      {info?.hash && (
        <span className={`file-info ${mismatch ? "bad" : expectHash ? "good" : ""}`}>
          {info.name} · {info.size.toLocaleString()} 바이트 · SHA-256 <Hash value={info.hash} />
          {expectHash && (mismatch ? <Badge tone="danger">등록된 해시와 다름</Badge> : <Badge tone="ok">등록된 해시와 같음</Badge>)}
        </span>
      )}
    </Field>
  );
}

export function CredentialStatusBadge({ status }) {
  const map = {
    Valid: ["ok", "유효"],
    IssuerNotActive: ["danger", "기관 해제·미등록"],
    BadSignature: ["danger", "서명 무효"],
    RoleNotPermitted: ["danger", "허용되지 않은 역할"],
    NotYetValid: ["warn", "시작 전"],
    Expired: ["warn", "만료"],
    Revoked: ["danger", "폐기"],
    BeforeReinstatement: ["danger", "기관 재등록 전 자격"],
    WrongDomain: ["danger", "다른 서비스용"],
    Malformed: ["danger", "형식 오류"],
  };
  const [tone, label] = map[status] || ["neutral", status || "확인 안 됨"];
  return <Badge tone={tone}>{label}</Badge>;
}
