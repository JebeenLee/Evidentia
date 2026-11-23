import { Link } from "react-router";
import { useSession } from "../session";
import { api } from "../lib/api";
import { Badge, Card, Empty, Hash, Loadable, PageHeader, useLoad } from "../components/ui";

const ROLE_KO = { handler: "취급자", witness: "참관인", viewer: "조회자" };

export default function CasesPage() {
  const s = useSession();
  const cases = useLoad(() => api("/api/cases"), []);
  return (
    <>
      <PageHeader
        title="사건과 증거 조회"
        description={s.me.operator ? "운영자는 증거가 등록된 모든 사건을 봅니다." : "유효한 자격이 있는 사건만 보입니다. 자격이 폐기되거나 만료되면 바로 사라집니다."}
      />
      <Card>
        <Loadable state={cases}>
          {(list) =>
            list.length === 0 ? (
              <Empty>볼 수 있는 사건이 없습니다.</Empty>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>사건</th>
                    <th>사건 ID</th>
                    <th>증거</th>
                    <th>내 자격</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((c) => (
                    <tr key={c.caseId}>
                      <td>
                        <Link to={`/cases/${c.caseId}`}>{c.name || "(이름 모름)"}</Link>
                      </td>
                      <td>
                        <Hash value={c.caseId} />
                      </td>
                      <td>{c.evidenceCount}건</td>
                      <td>
                        {c.myRoles.length ? c.myRoles.map((r) => <Badge key={r} tone="brand">{ROLE_KO[r]}</Badge>) : <Badge>운영자 조회</Badge>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          }
        </Loadable>
      </Card>
    </>
  );
}
