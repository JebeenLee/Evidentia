import { HashRouter, Link, Navigate, NavLink, Outlet, Route, Routes } from "react-router";
import { SessionProvider, useSession } from "./session";
import { Alert, Badge, Did, RoleBadges, Spinner } from "./components/ui";
import LoginPage from "./pages/LoginPage";
import HomePage from "./pages/HomePage";
import IdentityPage from "./pages/IdentityPage";
import InboxPage from "./pages/InboxPage";
import IssuersPage from "./pages/IssuersPage";
import IssuePage from "./pages/IssuePage";
import CasesPage from "./pages/CasesPage";
import CasePage from "./pages/CasePage";
import EvidencePage from "./pages/EvidencePage";
import RegisterPage from "./pages/RegisterPage";
import TransfersPage from "./pages/TransfersPage";
import WitnessPage from "./pages/WitnessPage";
import ApplyPage from "./pages/ApplyPage";
import VerifyPage from "./pages/VerifyPage";

// 메뉴: roles 중 하나라도 있으면 보인다 (없으면 모두에게)
const NAV = [
  { to: "/", label: "대시보드", end: true },
  { to: "/identity", label: "내 DID와 자격" },
  { to: "/inbox", label: "요청함" },
  { to: "/apply", label: "자격·기관 신청" },
  { section: "운영" },
  { to: "/admin/issuers", label: "발급 기관 관리", roles: ["operator"] },
  { to: "/issue", label: "자격 발급", roles: ["issuer"] },
  { section: "증거" },
  { to: "/cases", label: "사건과 증거 조회", roles: ["operator", "handler", "witness", "viewer"] },
  { to: "/register", label: "증거 등록", roles: ["handler"] },
  { to: "/transfers", label: "보관·인계", roles: ["handler"] },
  { to: "/witness", label: "참관 서명", roles: ["witness"] },
  { to: "/verify", label: "블록체인 기록 확인", roles: ["operator", "handler", "witness", "viewer"] },
];

function Shell() {
  const s = useSession();
  if (s.status === "loading") {
    return (
      <div className="center-screen">
        <Spinner /> 세션 확인 중…
      </div>
    );
  }
  if (s.status !== "in") return <Navigate to="/login" replace />;
  const visible = NAV.filter((n) => n.section || !n.roles || s.hasRole(...n.roles));
  const items = visible.filter((n, i) => !n.section || (visible[i + 1] && !visible[i + 1].section));
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">E</span>
          <div>
            <strong>Evidentia</strong>
            <span>디지털 증거 인계 이력</span>
          </div>
        </div>
        <nav>
          {items.map((n, i) =>
            n.section ? (
              <div key={i} className="nav-section">
                {n.section}
              </div>
            ) : (
              <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => (isActive ? "nav-item active" : "nav-item")}>
                {n.label}
              </NavLink>
            ),
          )}
        </nav>
        <div className="sidebar-foot muted small">등록한 뒤 파일이 바뀌지 않았는지와 누가 언제 다뤘는지를 확인하는 보조 검증 도구입니다.</div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="who">
            <Did value={s.me.did} name={s.me.issuer?.name} />
            <RoleBadges roles={s.me.roles} />
          </div>
          <button className="ghost" onClick={() => s.logout()}>
            로그아웃
          </button>
        </header>
        {s.keyMismatch && (
          <Alert tone="warn" title="MetaMask 계정이 로그인한 키와 다릅니다">
            계정을 바꾸는 중입니다. 화면이 그대로면 MetaMask에서 이 사이트에 연결된 계정인지 확인하세요. 서명과 트랜잭션은 로그인한 키(<code>{s.me.signer}</code>)로 합니다.
          </Alert>
        )}
        {/* 계정을 바꾸면 화면 상태(입력 중인 폼 등)를 새로 시작한다 */}
        <main className="content" key={s.me.did + s.me.signer}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function RequireRole({ roles, children }) {
  const s = useSession();
  if (!s.hasRole(...roles)) {
    return (
      <Alert tone="warn" title="이 화면을 볼 자격이 없습니다">
        필요한 역할: {roles.map((r) => <Badge key={r}>{r}</Badge>)} · <Link to="/apply">자격·기관 신청</Link>에서 발급 기관에 자격을 신청하고, 받은 자격을 <strong>요청함</strong>에서 지갑에 담은 뒤 다시 로그인하세요.
      </Alert>
    );
  }
  return children;
}

export default function App() {
  return (
    <SessionProvider>
      <HashRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<Shell />}>
            <Route index element={<HomePage />} />
            <Route path="identity" element={<IdentityPage />} />
            <Route path="inbox" element={<InboxPage />} />
            <Route path="apply" element={<ApplyPage />} />
            <Route path="admin/issuers" element={<RequireRole roles={["operator"]}><IssuersPage /></RequireRole>} />
            <Route path="issue" element={<RequireRole roles={["issuer"]}><IssuePage /></RequireRole>} />
            <Route path="cases" element={<RequireRole roles={["operator", "handler", "witness", "viewer"]}><CasesPage /></RequireRole>} />
            <Route path="cases/:caseId" element={<RequireRole roles={["operator", "handler", "witness", "viewer"]}><CasePage /></RequireRole>} />
            <Route path="evidence/:id" element={<EvidencePage />} />
            <Route path="register" element={<RequireRole roles={["handler"]}><RegisterPage /></RequireRole>} />
            <Route path="transfers" element={<RequireRole roles={["handler"]}><TransfersPage /></RequireRole>} />
            <Route path="witness" element={<RequireRole roles={["witness"]}><WitnessPage /></RequireRole>} />
            <Route path="verify" element={<RequireRole roles={["operator", "handler", "witness", "viewer"]}><VerifyPage /></RequireRole>} />
            <Route path="verify/case/:caseId" element={<RequireRole roles={["operator", "handler", "witness", "viewer"]}><VerifyPage /></RequireRole>} />
            <Route path="verify/:id" element={<RequireRole roles={["operator", "handler", "witness", "viewer"]}><VerifyPage /></RequireRole>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </HashRouter>
    </SessionProvider>
  );
}
