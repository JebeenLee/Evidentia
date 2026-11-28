// 로그인 상태. 역할은 게이트웨이가 체인에서 확인한 값(/api/me)만 쓴다.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { ethers } from "ethers";
import { api, forgetToken, getToken, logout as apiLogout, switchToAccount } from "./lib/api";
import { listVcs } from "./lib/vcstore";
import { fromVerifiableCredential } from "./lib/evidentia";
import { hasWallet } from "./lib/wallet";

const SessionContext = createContext(null);

export function SessionProvider({ children }) {
  const [state, setState] = useState({ status: getToken() ? "loading" : "out", me: null, notice: null });
  const [account, setAccount] = useState(null);

  const refresh = useCallback(async () => {
    if (!getToken()) return setState((s) => ({ ...s, status: "out", me: null }));
    try {
      const me = await api("/api/me");
      setState({ status: "in", me, notice: null });
    } catch (e) {
      setState({ status: "out", me: null, notice: e.message });
    }
  }, []);

  useEffect(() => {
    refresh();
    const onUnauthorized = () => {
      forgetToken();
      setState({ status: "out", me: null, notice: "세션이 끝났습니다. 자격이 바뀌었거나 DID 키가 교체됐을 수 있습니다. 다시 로그인하세요." });
    };
    window.addEventListener("evidentia:unauthorized", onUnauthorized);
    return () => window.removeEventListener("evidentia:unauthorized", onUnauthorized);
  }, [refresh]);

  // 로그인 중에는 역할을 주기적으로 다시 확인한다 (기관 등록·해제, 자격 폐기가 새로 고침 없이 반영).
  // 일시적인 네트워크 오류로는 로그아웃시키지 않는다. 세션이 끝나면 api가 401 이벤트를 보낸다.
  const loggedIn = state.status === "in";
  useEffect(() => {
    if (!loggedIn) return;
    const t = setInterval(async () => {
      if (document.hidden || !getToken()) return;
      try {
        const me = await api("/api/me");
        setState((s) => (s.status === "in" && JSON.stringify(s.me) !== JSON.stringify(me) ? { ...s, me } : s));
      } catch {
        // 무시
      }
    }, 10000);
    return () => clearInterval(t);
  }, [loggedIn]);

  // MetaMask에서 계정을 바꾸면: 그 계정으로 로그인해 둔 세션이 이 탭에 있으면 바로 넘어가고,
  // 없으면 로그인 화면으로 간다 (새 계정이 연결된 상태라 서명 한 번이면 된다).
  const signer = state.me?.signer ?? null;
  useEffect(() => {
    if (!account || account === signer) return;
    const saved = switchToAccount(account); // 세션이 없으면 토큰이 비워진다
    if (signer || saved) refresh(); // 로그인 중이었거나(→ 로그인 화면) 그 계정의 세션이 있으면(→ 그 세션)
  }, [account, signer, refresh]);

  useEffect(() => {
    if (!hasWallet()) return;
    const onAccounts = (accs) => setAccount(accs?.[0] ? ethers.getAddress(accs[0]) : null);
    window.ethereum.request({ method: "eth_accounts" }).then(onAccounts).catch(() => {});
    window.ethereum.on?.("accountsChanged", onAccounts);
    return () => window.ethereum.removeListener?.("accountsChanged", onAccounts);
  }, []);

  const value = useMemo(() => {
    const me = state.me;
    const roles = new Set(me?.roles || []);
    return {
      ...state,
      account,
      keyMismatch: !!(me && account && account !== me.signer),
      hasRole: (...rs) => rs.some((r) => roles.has(r)),
      refresh,
      setMe: (me) => setState({ status: "in", me, notice: null }),
      logout: async (notice = null) => {
        await apiLogout();
        setState({ status: "out", me: null, notice });
      },
      /// 이 사건·역할에 쓸 수 있는 자격 (로그인 때 제시했고 지금도 유효한 것)
      credentialFor: (caseId, role) => {
        if (!me) return null;
        const ok = me.credentials.find((c) => c.valid && c.caseId === caseId && c.role === role);
        if (!ok) return null;
        const vc = listVcs(me.did).find((v) => v.id === ok.id);
        if (!vc) return null;
        const { cred, signature } = fromVerifiableCredential(vc);
        return { vc, cred, signature, info: ok };
      },
    };
  }, [state, account, refresh]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export const useSession = () => useContext(SessionContext);
