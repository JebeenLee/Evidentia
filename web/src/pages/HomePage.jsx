import { Link } from "react-router";
import { useSession } from "../session";
import { api } from "../lib/api";
import { listVcs } from "../lib/vcstore";
import { Alert, Card, CredentialStatusBadge, Did, Empty, Loadable, PageHeader, RoleBadges, useLoad, usePoll } from "../components/ui";

const ROLE_KO = { handler: "취급자", witness: "참관인", viewer: "조회자" };

export default function HomePage() {
  const s = useSession();
  const me = s.me;
  const data = useLoad(async () => {
    const [messages, mine, apps] = await Promise.all([api("/api/messages"), s.hasRole("handler") ? api("/api/my-evidence") : Promise.resolve(null), api("/api/applications")]);
    return { messages, mine, apps };
  }, [me.did]);
  usePoll(data.reload, 8000);

  return (
    <>
      <PageHeader title="대시보드" description="로그인한 DID와 제시한 자격으로 체인에서 확인한 역할에 맞는 일만 보입니다." />
      <div className="grid two">
        <Card title="내 신원">
          <dl className="kv">
            <dt>DID</dt>
            <dd>
              <Did value={me.did} full />
            </dd>
            <dt>서명 키</dt>
            <dd className="mono small">{me.signer}</dd>
            <dt>역할</dt>
            <dd>
              <RoleBadges roles={me.roles} />
            </dd>
            {me.issuer && (
              <>
                <dt>발급 기관</dt>
                <dd>
                  {me.issuer.name} {me.issuer.active ? "" : "(해제됨)"}
                </dd>
              </>
            )}
          </dl>
        </Card>
        <Card title="제시한 자격" actions={<Link to="/identity">자격 관리 →</Link>}>
          {me.credentials.length === 0 ? (
            <Empty>제시한 자격이 없습니다.</Empty>
          ) : (
            <ul className="plain">
              {me.credentials.map((c) => (
                <li key={c.id} className="row-between">
                  <span>
                    <strong>{ROLE_KO[c.role] || "?"}</strong> · {c.caseName || "사건"} <span className="muted small">발급 {c.issuer?.name}</span>
                  </span>
                  <CredentialStatusBadge status={c.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Loadable state={data}>
        {({ messages, mine }) => {
          const unread = messages.inbox.filter((m) => !m.readAt);
          const newCreds = messages.inbox.filter((m) => m.kind === "credential" && !listVcs(me.did).some((v) => v.id === m.payload.vc.id));
          const witnessReqs = messages.inbox.filter(
            (m) => m.kind === "witness-request" && !messages.outbox.some((o) => o.replyTo === m.id),
          );
          const witnessResps = messages.inbox.filter((m) => m.kind === "witness-response" && !m.readAt);
          const tasks = [];
          if (newCreds.length) tasks.push({ to: "/inbox", text: `새 자격 ${newCreds.length}개가 도착했습니다. 지갑에 담은 뒤 다시 로그인하면 쓸 수 있습니다.` });
          if (mine?.incoming.length) tasks.push({ to: "/transfers", text: `나에게 온 인계 요청 ${mine.incoming.length}건. 받은 파일로 수신 확인하세요.` });
          if (s.hasRole("witness") && witnessReqs.length) tasks.push({ to: "/witness", text: `참관 서명 요청 ${witnessReqs.length}건` });
          if (witnessResps.length) tasks.push({ to: "/register", text: `참관 서명 응답 ${witnessResps.length}건이 도착했습니다. 증거 등록에 첨부하세요.` });
          return (
            <>
              <Card title="할 일" subtitle={`읽지 않은 메시지 ${unread.length}건`}>
                {tasks.length === 0 ? (
                  <Empty>지금 처리할 일이 없습니다.</Empty>
                ) : (
                  <ul className="tasks">
                    {tasks.map((t) => (
                      <li key={t.text}>
                        <Link to={t.to}>{t.text}</Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              {mine && (
                <Card title="내가 보관 중인 증거" actions={<Link to="/transfers">보관·인계 →</Link>}>
                  {mine.held.length === 0 ? (
                    <Empty>보관 중인 증거가 없습니다.</Empty>
                  ) : (
                    <ul className="plain">
                      {mine.held.map((e) => (
                        <li key={e.id} className="row-between">
                          <Link to={`/evidence/${e.id}`}>{e.caseName || "사건"} · 증거 {e.id.slice(0, 10)}…</Link>
                          {e.pendingTo ? <span className="badge warn">인계 요청 중</span> : <span className="badge ok">보관 중</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              )}
            </>
          );
        }}
      </Loadable>

      {data.data?.apps && <ApplicationNotices apps={data.data.apps} me={me} />}

      {me.roles.length === 0 && (
        <Alert tone="info" title="아직 역할이 없습니다">
          <Link to="/apply">자격·기관 신청</Link>에서 소속 기관에 자격을 신청하세요. 수락되면 자격이 요청함으로 도착합니다. 기관이라면 같은 화면에서 운영자에게 발급 기관 등록을 신청할 수 있습니다.
        </Alert>
      )}
    </>
  );
}

function ApplicationNotices({ apps, me }) {
  const toReview = apps.toReview.filter((a) => a.status === "pending");
  const pendingMine = apps.mine.filter((a) => a.status === "pending").length;
  return (
    <>
      {toReview.length > 0 && (
        <Alert tone="warn" title={`검토할 신청 ${toReview.length}건`}>
          <Link to={me.operator ? "/admin/issuers" : "/issue"}>{me.operator ? "발급 기관 관리" : "자격 발급"}</Link> 화면에서 확인하고 수락하거나 거절하세요.
        </Alert>
      )}
      {pendingMine > 0 && (
        <Alert tone="info" title={`대기 중인 내 신청 ${pendingMine}건`}>
          <Link to="/apply">자격·기관 신청</Link>에서 상태를 확인할 수 있습니다.
        </Alert>
      )}
    </>
  );
}
