// 블록체인 기록 확인: 게이트웨이가 기관 노드마다 직접 물어 이 증거의 기록이 같은지 비교한 결과
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { Alert, Badge, Card, Did, Hash, fmtTime } from "./ui";

const LABEL = {
  EvidenceRegistered: "등록",
  TransferRequested: "인계 요청",
  TransferCancelled: "요청 취소",
  TransferCompleted: "수신 확인",
  ReportAttached: "보고서 연결",
};
const NODE_KO = { police: "수사기관", prosecution: "검찰", court: "법원", "forensic-lab": "포렌식 기관" };

/// 블록체인 기록 확인: 게이트웨이가 기관 노드마다 직접 물어 이 증거의 기록이 같은지 비교한 결과
export function ChainCheck({ id, names = {}, autoRun = false }) {
  const [state, setState] = useState({ busy: false, data: null, error: null });
  async function run() {
    setState({ busy: true, data: null, error: null });
    try {
      setState({ busy: false, data: await api(`/api/evidence/${id}/verify`), error: null });
    } catch (e) {
      setState({ busy: false, data: null, error: e.message });
    }
  }
  useEffect(() => {
    if (autoRun) run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, autoRun]);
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

