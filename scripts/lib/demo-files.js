// 시연용 자격 JSON과 증거 파일을 읽는다.
const fs = require("fs");
const path = require("path");
const { ROOT } = require("./deployment");

function loadCredential(name) {
  const json = JSON.parse(fs.readFileSync(path.join(ROOT, "demo", "credentials", `${name}.json`), "utf8"));
  const c = json.credential;
  return { json, cred: { holder: c.holder, caseId: c.caseId, role: c.role, validUntil: BigInt(c.validUntil) }, sig: json.signature };
}

function loadEvidence(name = "disk-image.img") {
  return new Uint8Array(fs.readFileSync(path.join(ROOT, "demo", "evidence", name)));
}

module.exports = { loadCredential, loadEvidence };
