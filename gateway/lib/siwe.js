// ERC-4361(Sign-In with Ethereum) 메시지. Resources에 로그인할 DID와 제시하는 자격(VC)의 id를 적어,
// 서명 한 번으로 "이 신원으로, 이 자격들을 제시한다"는 것을 묶는다 (VP의 소유자 서명 역할).
const HEADER = " wants you to sign in with your Ethereum account:";
const FIELDS = { URI: "uri", Version: "version", "Chain ID": "chainId", Nonce: "nonce", "Issued At": "issuedAt", "Expiration Time": "expirationTime" };

export function formatMessage({ domain, address, statement, uri, chainId, nonce, issuedAt, expirationTime, resources = [] }) {
  const lines = [
    `${domain}${HEADER}`,
    address,
    "",
    statement,
    "",
    `URI: ${uri}`,
    "Version: 1",
    `Chain ID: ${chainId}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
    `Expiration Time: ${expirationTime}`,
  ];
  if (resources.length) lines.push("Resources:", ...resources.map((r) => `- ${r}`));
  return lines.join("\n");
}

export function parseMessage(message) {
  const lines = String(message).split("\n");
  if (!lines[0]?.endsWith(HEADER)) throw new Error("ERC-4361 메시지가 아닙니다");
  const out = { domain: lines[0].slice(0, -HEADER.length), address: lines[1], statement: lines[3], resources: [] };
  let inResources = false;
  for (const line of lines.slice(5)) {
    if (line === "Resources:") {
      inResources = true;
      continue;
    }
    if (inResources) {
      const r = /^- (.+)$/.exec(line);
      if (!r) throw new Error("Resources 형식 오류");
      out.resources.push(r[1]);
      continue;
    }
    const m = /^(URI|Version|Chain ID|Nonce|Issued At|Expiration Time): (.+)$/.exec(line);
    if (m) out[FIELDS[m[1]]] = m[2];
  }
  return out;
}
