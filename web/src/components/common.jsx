import { useState } from "react";
import { explainError } from "../lib/errors";
import { readFileBytes, sha256Hex } from "../lib/custody";

export function Addr({ value, name }) {
  if (!value) return <span className="muted">-</span>;
  return (
    <span className="addr" title={value}>
      <code>{value}</code>
      {name ? <span className="tag">{name}</span> : null}
    </span>
  );
}

export function Hash({ value }) {
  return (
    <code className="hash" title={value}>
      {value}
    </code>
  );
}

export const fmtTime = (sec) => (sec ? new Date(Number(sec) * 1000).toLocaleString("ko-KR", { hour12: false }) : "-");

// 트랜잭션 하나를 보내고 진행 상태와 결과를 보여주는 훅
export function useTx() {
  const [state, setState] = useState({ status: "idle" });
  async function run(label, fn) {
    setState({ status: "pending", label });
    try {
      const tx = await fn();
      setState({ status: "mining", label, hash: tx.hash });
      const receipt = await tx.wait();
      setState({ status: "done", label, hash: tx.hash, block: receipt.blockNumber });
      return receipt;
    } catch (e) {
      console.error(e);
      setState({ status: "error", label, error: explainError(e) });
      return null;
    }
  }
  return [state, run, setState];
}

export function TxStatus({ state }) {
  if (!state || state.status === "idle") return null;
  if (state.status === "pending") return <p className="status">⏳ {state.label}: 지갑에서 확인해 주세요…</p>;
  if (state.status === "mining") return <p className="status">⏳ {state.label}: 블록에 담기는 중… <Hash value={state.hash} /></p>;
  if (state.status === "done")
    return <p className="status ok">✅ {state.label}: 완료 (블록 #{state.block})</p>;
  const { category, message, name } = state.error;
  return (
    <p className="status err">
      ❌ {state.label} 실패 <span className="badge">{category}</span> {message}
      {name && <span className="muted"> (원인 코드: {name})</span>}
    </p>
  );
}

// 파일을 고르면 브라우저에서 SHA-256을 계산한다. 파일은 전송하지 않는다.
export function FilePicker({ label, onLoaded }) {
  const [info, setInfo] = useState(null);
  async function onChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setInfo({ name: file.name, hashing: true });
    const bytes = await readFileBytes(file);
    const hash = await sha256Hex(bytes);
    const loaded = { name: file.name, size: bytes.length, bytes, hash };
    setInfo(loaded);
    onLoaded?.(loaded);
  }
  return (
    <div className="field">
      <label>{label}</label>
      <input type="file" onChange={onChange} />
      {info?.hashing && <p className="muted">해시 계산 중…</p>}
      {info?.hash && (
        <p className="muted">
          {info.name} ({info.size.toLocaleString()} 바이트) · SHA-256 <Hash value={info.hash} />
        </p>
      )}
    </div>
  );
}

export function JsonPicker({ label, onLoaded, onError }) {
  async function onChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      onLoaded(await file.text(), file.name);
    } catch (err) {
      onError?.(err.message);
    }
    e.target.value = "";
  }
  return (
    <div className="field">
      <label>{label}</label>
      <input type="file" accept=".json,application/json" onChange={onChange} />
    </div>
  );
}
