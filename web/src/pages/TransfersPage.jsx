import { Link } from "react-router";
import { api } from "../lib/api";
import { Badge, Card, Did, Empty, Hash, Loadable, PageHeader, fmtTime, useLoad } from "../components/ui";

function List({ items, incoming }) {
  if (!items.length) return <Empty>{incoming ? "나에게 온 인계 요청이 없습니다." : "보관 중인 증거가 없습니다."}</Empty>;
  return (
    <table>
      <thead>
        <tr>
          <th>증거</th>
          <th>사건</th>
          <th>파일 해시</th>
          <th>{incoming ? "보낸 사람" : "상태"}</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {items.map((e) => (
          <tr key={e.id}>
            <td>{e.id.slice(0, 12)}…</td>
            <td>{e.caseName || "사건"}</td>
            <td>
              <Hash value={e.fileHash} />
            </td>
            <td>
              {incoming ? (
                <>
                  <Did value={e.custodian} /> <span className="muted small">{fmtTime(e.requestedAt)} 요청</span>
                </>
              ) : e.pendingTo ? (
                <>
                  <Badge tone="warn">인계 요청 중</Badge> → <Did value={e.pendingTo} />
                </>
              ) : (
                <Badge tone="ok">보관 중 · 인계 {e.seq}회</Badge>
              )}
            </td>
            <td>
              <Link className="button small" to={`/evidence/${e.id}`}>
                {incoming ? "수신 확인하러 가기" : "열기"}
              </Link>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function TransfersPage() {
  const data = useLoad(() => api("/api/my-evidence"), []);
  return (
    <>
      <PageHeader title="보관·인계" description="내 DID가 보관자이거나 받을 사람으로 지정된 증거입니다." />
      <Loadable state={data}>
        {(d) => (
          <>
            <Card title={`나에게 온 인계 요청 (${d.incoming.length})`}>
              <List items={d.incoming} incoming />
            </Card>
            <Card title={`내가 보관 중인 증거 (${d.held.length})`}>
              <List items={d.held} />
            </Card>
          </>
        )}
      </Loadable>
    </>
  );
}
