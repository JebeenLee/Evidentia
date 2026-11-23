import { Link, useParams } from "react-router";
import { useSession } from "../session";
import { api } from "../lib/api";
import { Badge, Card, Did, Empty, Hash, Loadable, PageHeader, fmtTime, useLoad } from "../components/ui";

export default function CasePage() {
  const { caseId } = useParams();
  const s = useSession();
  const data = useLoad(() => api(`/api/cases/${caseId}/evidence`), [caseId]);
  return (
    <Loadable state={data}>
      {(d) => (
        <>
          <PageHeader
            title={d.name || "사건"}
            description={
              <>
                사건 ID <Hash value={caseId} full />
              </>
            }
            actions={
              s.credentialFor(caseId, "handler") && (
                <Link className="button primary" to={`/register?case=${encodeURIComponent(d.name || "")}`}>
                  이 사건에 증거 등록
                </Link>
              )
            }
          />
          <Card title={`증거 ${d.evidence.length}건`}>
            {d.evidence.length === 0 ? (
              <Empty>등록된 증거가 없습니다.</Empty>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>증거</th>
                    <th>파일 해시</th>
                    <th>현재 보관자</th>
                    <th>상태</th>
                    <th>등록 (블록 시각)</th>
                  </tr>
                </thead>
                <tbody>
                  {d.evidence.map((e) => (
                    <tr key={e.id}>
                      <td>
                        <Link to={`/evidence/${e.id}`}>{e.id.slice(0, 12)}…</Link>
                        <div className="muted small">
                          {e.tool} · {e.target}
                        </div>
                      </td>
                      <td>
                        <Hash value={e.fileHash} />
                      </td>
                      <td>
                        <Did value={e.custodian} />
                      </td>
                      <td>{e.pendingTo ? <Badge tone="warn">수신 미확인</Badge> : <Badge tone="ok">보관 중 · 인계 {e.seq}회</Badge>}</td>
                      <td className="small">{fmtTime(e.registeredAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </>
      )}
    </Loadable>
  );
}
