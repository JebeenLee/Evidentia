import { useState } from "react";
import { Link } from "react-router";
import { useSession } from "../session";
import { api } from "../lib/api";
import { addVc, listVcs } from "../lib/vcstore";
import { Badge, Card, Did, Empty, Hash, Loadable, PageHeader, fmtTime, useLoad } from "../components/ui";
import { VcDetail, VcSummary } from "../components/vc";

const KIND = {
  credential: ["자격 도착", "brand"],
  "witness-request": ["참관 서명 요청", "warn"],
  "witness-response": ["참관 서명 응답", "ok"],
  "witness-decline": ["참관 거절", "danger"],
};

export default function InboxPage() {
  const s = useSession();
  const [tab, setTab] = useState("inbox");
  const [, bump] = useState(0);
  const data = useLoad(async () => {
    const [messages, issuers] = await Promise.all([api("/api/messages"), api("/api/issuers")]);
    return { messages, names: Object.fromEntries(issuers.map((i) => [i.address, i.name])) };
  }, []);

  return (
    <>
      <PageHeader title="요청함" description="자격 전달과 참관 서명 요청·응답을 게이트웨이를 통해 주고받습니다. 보낸 사람과 받는 사람만 볼 수 있습니다." />
      <div className="tabs">
        <button className={tab === "inbox" ? "tab active" : "tab"} onClick={() => setTab("inbox")}>
          받은 메시지
        </button>
        <button className={tab === "outbox" ? "tab active" : "tab"} onClick={() => setTab("outbox")}>
          보낸 메시지
        </button>
      </div>
      <Loadable state={data}>
        {({ messages, names }) => {
          const list = [...messages[tab]].reverse();
          if (!list.length) return <Empty>메시지가 없습니다.</Empty>;
          return list.map((m) => {
            const [label, tone] = KIND[m.kind] || [m.kind, "neutral"];
            const other = tab === "inbox" ? m.from : m.to;
            return (
              <Card
                key={m.id}
                className={!m.readAt && tab === "inbox" ? "unread" : ""}
                title={
                  <>
                    <Badge tone={tone}>{label}</Badge> {tab === "inbox" ? "보낸 사람" : "받는 사람"} <Did value={other} name={names[other]} />
                  </>
                }
                subtitle={`${new Date(m.createdAt).toLocaleString("ko-KR")}${m.readAt ? " · 읽음" : ""}`}
              >
                <MessageBody m={m} tab={tab} onChange={() => bump((x) => x + 1)} />
                {tab === "inbox" && !m.readAt && (
                  <button className="link" onClick={() => api(`/api/messages/${m.id}/read`, { method: "POST" }).then(() => data.reload(true))}>
                    읽음으로 표시
                  </button>
                )}
              </Card>
            );
          });
        }}
      </Loadable>
    </>
  );

  function MessageBody({ m, tab: t, onChange }) {
    if (m.kind === "credential") {
      const vc = m.payload.vc;
      const inWallet = listVcs(s.me.did).some((v) => v.id === vc.id);
      return (
        <>
          <VcSummary vc={vc} />
          <VcDetail vc={vc} />
          {t === "inbox" &&
            (inWallet ? (
              <Badge tone="ok">지갑에 담김 · 다시 로그인하면 제시할 수 있습니다</Badge>
            ) : (
              <button
                className="primary"
                onClick={async () => {
                  addVc(s.me.did, vc);
                  await api(`/api/messages/${m.id}/read`, { method: "POST" });
                  onChange();
                  data.reload(true);
                }}
              >
                내 지갑에 담기
              </button>
            ))}
        </>
      );
    }
    if (m.kind === "witness-request") {
      const r = m.payload;
      return (
        <>
          <p>
            사건 <strong>{r.caseName}</strong> · 파일 {r.fileName || ""} <Hash value={r.fileHash} /> · 신고 수집 일시 {fmtTime(r.acquiredAt)}
          </p>
          {t === "inbox" && <Link to="/witness">참관 서명 화면에서 확인하고 서명하기 →</Link>}
        </>
      );
    }
    if (m.kind === "witness-response") {
      return (
        <>
          <p>
            사건 <strong>{m.payload.request.caseName}</strong> · 파일 <Hash value={m.payload.request.fileHash} />에 참관인이 서명했습니다.
          </p>
          {t === "inbox" && <Link to="/register">증거 등록에서 첨부하기 →</Link>}
        </>
      );
    }
    if (m.kind === "witness-decline") return <p>참관인이 거절했습니다. 사유: {m.payload.reason || "(없음)"}</p>;
    return null;
  }
}
