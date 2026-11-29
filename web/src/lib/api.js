// 게이트웨이 API. 토큰은 탭을 닫으면 사라지도록 sessionStorage에 둔다.
// 서명 키(MetaMask 계정)마다 세션 토큰을 따로 기억해서, MetaMask에서 계정을 바꾸면 그 계정의 세션으로 바로 넘어간다.
import { GATEWAY } from "./config";

const TOKEN_KEY = "evidentia.token";
const TOKENS_KEY = "evidentia.tokens"; // { 서명 키(소문자): 토큰 }
const readTokens = () => {
  try {
    return JSON.parse(sessionStorage.getItem(TOKENS_KEY) || "{}");
  } catch {
    return {};
  }
};
const writeTokens = (m) => sessionStorage.setItem(TOKENS_KEY, JSON.stringify(m));

export const getToken = () => sessionStorage.getItem(TOKEN_KEY);
export function setToken(t, signer = null) {
  if (t) sessionStorage.setItem(TOKEN_KEY, t);
  else sessionStorage.removeItem(TOKEN_KEY);
  if (t && signer) writeTokens({ ...readTokens(), [signer.toLowerCase()]: t });
}

/// 이 서명 키로 로그인해 둔 세션이 있으면 그 세션으로 바꾼다. 없으면 false (로그아웃 상태가 된다)
export function switchToAccount(signer) {
  const t = readTokens()[signer.toLowerCase()];
  setToken(t || null);
  return Boolean(t);
}

/// 지금 세션을 이 탭의 기억에서 지운다 (끝났거나 로그아웃한 세션)
export function forgetToken(t = getToken()) {
  if (!t) return;
  writeTokens(Object.fromEntries(Object.entries(readTokens()).filter(([, v]) => v !== t)));
  if (getToken() === t) setToken(null);
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(`${GATEWAY}${path}`, {
      method,
      // ngrok 무료 터널이 브라우저 GET에 띄우는 안내 페이지를 건너뛴다 (로컬에서는 의미 없음)
      headers: { "ngrok-skip-browser-warning": "1", ...(getToken() ? { authorization: `Bearer ${getToken()}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, `게이트웨이(${GATEWAY})에 연결할 수 없습니다. npm run gateway 로 켜져 있는지 확인하세요.`);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path.startsWith("/api")) window.dispatchEvent(new Event("evidentia:unauthorized"));
    throw new ApiError(res.status, json.error || `요청 실패 (${res.status})`);
  }
  return json;
}

// ERC-4361 메시지 (gateway/lib/siwe.js와 같은 형식)
const HEADER = " wants you to sign in with your Ethereum account:";
export function formatMessage({ domain, address, statement, uri, chainId, nonce, issuedAt, expirationTime, resources = [] }) {
  const lines = [`${domain}${HEADER}`, address, "", statement, "", `URI: ${uri}`, "Version: 1", `Chain ID: ${chainId}`, `Nonce: ${nonce}`, `Issued At: ${issuedAt}`, `Expiration Time: ${expirationTime}`];
  if (resources.length) lines.push("Resources:", ...resources.map((r) => `- ${r}`));
  return lines.join("\n");
}

/// DID 로그인: 로그인할 DID와 제시할 자격 id를 메시지에 적고 한 번 서명한다 (VP의 소유자 서명)
export async function loginWithDid(signer, did, vcs) {
  const ch = await api("/auth/challenge");
  const message = formatMessage({ ...ch, address: await signer.getAddress(), resources: [did, ...vcs.map((v) => v.id)] });
  const signature = await signer.signMessage(message);
  const res = await api("/auth/login", { method: "POST", body: { message, signature, credentials: vcs } });
  setToken(res.token, res.me.signer);
  return res;
}

export async function logout() {
  const t = getToken();
  try {
    await api("/auth/logout", { method: "POST" });
  } catch {}
  forgetToken(t);
}
