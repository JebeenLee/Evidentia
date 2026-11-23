// ERC-4361(Sign-In with Ethereum) 메시지. Resources에 로그인할 DID를 적을 수 있다 (gateway/lib/siwe.js와 같은 형식).
const HEADER = " wants you to sign in with your Ethereum account:";
const FIELDS = { URI: "uri", Version: "version", "Chain ID": "chainId", Nonce: "nonce", "Issued At": "issuedAt", "Expiration Time": "expirationTime" };

function formatMessage({ domain, address, statement, uri, chainId, nonce, issuedAt, expirationTime, resources = [] }) {
  const lines = [`${domain}${HEADER}`, address, "", statement, "", `URI: ${uri}`, "Version: 1", `Chain ID: ${chainId}`, `Nonce: ${nonce}`, `Issued At: ${issuedAt}`, `Expiration Time: ${expirationTime}`];
  if (resources.length) lines.push("Resources:", ...resources.map((r) => `- ${r}`));
  return lines.join("\n");
}

function parseMessage(message) {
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

module.exports = { formatMessage, parseMessage };
