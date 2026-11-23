// ERC-4361(Sign-In with Ethereum) 형식의 메시지를 만들고 읽는다. 필요한 필드만 다룬다.
const HEADER = " wants you to sign in with your Ethereum account:";

function formatMessage({ domain, address, statement, uri, chainId, nonce, issuedAt, expirationTime }) {
  return [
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
  ].join("\n");
}

function parseMessage(message) {
  const lines = String(message).split("\n");
  if (!lines[0]?.endsWith(HEADER)) throw new Error("ERC-4361 메시지가 아닙니다");
  const out = { domain: lines[0].slice(0, -HEADER.length), address: lines[1] };
  for (const line of lines.slice(2)) {
    const m = line.match(/^(URI|Version|Chain ID|Nonce|Issued At|Expiration Time): (.+)$/);
    if (m) out[{ URI: "uri", Version: "version", "Chain ID": "chainId", Nonce: "nonce", "Issued At": "issuedAt", "Expiration Time": "expirationTime" }[m[1]]] = m[2];
  }
  out.statement = lines[3];
  return out;
}

module.exports = { formatMessage, parseMessage };
