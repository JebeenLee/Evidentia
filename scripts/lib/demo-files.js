// demo:setup이 만든 시연용 자격(VC)과 증거 파일을 읽는다.
const fs = require("fs");
const path = require("path");
const { ROOT } = require("./deployment");
const E = require("./evidentia");

function loadCredential(name) {
  const vc = JSON.parse(fs.readFileSync(path.join(ROOT, "demo", "credentials", `${name}.json`), "utf8"));
  const { cred, signature } = E.fromVerifiableCredential(vc);
  return { vc, cred, sig: signature };
}

function loadEvidence(name = "disk-image.img") {
  return new Uint8Array(fs.readFileSync(path.join(ROOT, "demo", "evidence", name)));
}

module.exports = { loadCredential, loadEvidence };
