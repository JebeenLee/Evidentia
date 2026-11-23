import { useEffect, useState } from "react";
import { ethers } from "ethers";
import { CHAIN_ID, CONTRACT_ADDRESS } from "../lib/config";
import { getSigner, issuerInfo, readContract, writeContract } from "../lib/chain";
import { CREDENTIAL_TYPES, ROLE_LABEL, buildCredentialJson, caseIdOf, domain, downloadJson, inspectCredential, parseCredentialJson } from "../lib/custody";
import { Addr, Hash, JsonPicker, TxStatus, fmtTime, useTx } from "../components/common";

export default function IssuerTab({ wallet }) {
  const [me, setMe] = useState(null);
  const [holder, setHolder] = useState("");
  const [caseName, setCaseName] = useState("사건-2026-001");
  const [role, setRole] = useState(1);
  const [days, setDays] = useState(30);
  const [issued, setIssued] = useState(null);
  const [issueErr, setIssueErr] = useState(null);
  const [toRevoke, setToRevoke] = useState(null);
  const [tx, runTx] = useTx();

  useEffect(() => {
    if (wallet.account) issuerInfo(wallet.account).then(setMe);
    else setMe(null);
  }, [wallet.account]);

  const active = me && me.registeredAt > 0 && me.removedAt === 0;

  async function issue() {
    setIssueErr(null);
    setIssued(null);
    try {
      const signer = await getSigner();
      const issuer = await signer.getAddress();
      const info = await issuerInfo(issuer);
      const dom = domain(CHAIN_ID, CONTRACT_ADDRESS);
      const validUntil = BigInt(Math.floor(Date.now() / 1000) + Number(days) * 86400);
      const cred = { holder: ethers.getAddress(holder), caseId: caseIdOf(caseName), role: Number(role), validUntil };
      const signature = await signer.signTypedData(dom, CREDENTIAL_TYPES, cred);
      const json = buildCredentialJson({ cred, signature, caseName, issuer, issuerName: info?.name || "", dom });
      setIssued(json);
      downloadJson(`credential-${caseName}-${cred.holder.slice(2, 8)}.json`, json);
    } catch (e) {
      setIssueErr(e?.code === "ACTION_REJECTED" ? "서명을 거부했습니다." : e?.shortMessage || e?.message);
    }
  }

  async function loadForRevoke(text) {
    try {
      const p = parseCredentialJson(text);
      const { issuer, digest } = inspectCredential(domain(CHAIN_ID, CONTRACT_ADDRESS), p);
      const info = await issuerInfo(issuer);
      const revokedAt = await readContract.revokedAt(issuer, digest);
      setToRevoke({ ...p, issuer, issuerName: info?.name, digest, revokedAt: Number(revokedAt) });
    } catch (e) {
      setToRevoke({ error: e.message });
    }
  }

  async function revoke() {
    const r = await runTx("자격 폐기", async () => (await writeContract()).contract.revokeCredential(toRevoke.cred));
    if (r) setToRevoke({ ...toRevoke, revokedAt: Number(await readContract.revokedAt(toRevoke.issuer, toRevoke.digest)) });
  }

  return (
    <section>
      <h2>발급자</h2>
      <p className="muted">
        연결된 계정: <Addr value={wallet.account} name={me?.name} />{" "}
        {wallet.account && !active && <span className="warn">· 등록된 발급자가 아닙니다 (발급한 자격은 거부됩니다)</span>}
      </p>

      <div className="card">
        <h3>자격 발급</h3>
        <div className="row">
          <div className="field">
            <label>취급자 주소</label>
            <input value={holder} onChange={(e) => setHolder(e.target.value.trim())} placeholder="0x…" />
          </div>
          <div className="field">
            <label>사건 이름</label>
            <input value={caseName} onChange={(e) => setCaseName(e.target.value)} />
          </div>
          <div className="field">
            <label>역할</label>
            <select value={role} onChange={(e) => setRole(Number(e.target.value))}>
              <option value={1}>1 취급자</option>
              <option value={2}>2 참관인</option>
            </select>
          </div>
          <div className="field">
            <label>유효기간 (일)</label>
            <input type="number" min={1} value={days} onChange={(e) => setDays(e.target.value)} />
          </div>
        </div>
        <button onClick={issue} disabled={!ethers.isAddress(holder) || !caseName.trim() || !(Number(days) > 0)}>
          서명하고 자격 JSON 내려받기
        </button>
        {issueErr && <p className="status err">❌ {issueErr}</p>}
        {issued && (
          <p className="status ok">
            ✅ 자격을 발급했습니다: {issued.caseName}, {ROLE_LABEL[issued.credential.role]}, {fmtTime(issued.credential.validUntil)}까지 · 다이제스트{" "}
            <Hash value={issued.digest} />
          </p>
        )}
      </div>

      <div className="card">
        <h3>자격 폐기</h3>
        <JsonPicker label="폐기할 자격 JSON" onLoaded={loadForRevoke} />
        {toRevoke?.error && <p className="status err">❌ {toRevoke.error}</p>}
        {toRevoke?.cred && (
          <>
            <table>
              <tbody>
                <tr>
                  <th>소유자</th>
                  <td>
                    <Addr value={toRevoke.cred.holder} />
                  </td>
                </tr>
                <tr>
                  <th>사건</th>
                  <td>{toRevoke.json.caseName}</td>
                </tr>
                <tr>
                  <th>발급자</th>
                  <td>
                    <Addr value={toRevoke.issuer} name={toRevoke.issuerName || "등록되지 않은 발급자"} />
                  </td>
                </tr>
                <tr>
                  <th>폐기 상태</th>
                  <td>{toRevoke.revokedAt ? <span className="bad">폐기됨 ({fmtTime(toRevoke.revokedAt)})</span> : "폐기되지 않음"}</td>
                </tr>
              </tbody>
            </table>
            {wallet.account && wallet.account !== toRevoke.issuer && (
              <p className="warn">이 자격의 발급자가 아닌 계정으로 폐기하면 이 자격에는 영향이 없습니다.</p>
            )}
            <button className="danger" onClick={revoke} disabled={!!toRevoke.revokedAt}>
              폐기
            </button>
          </>
        )}
        <TxStatus state={tx} />
      </div>
    </section>
  );
}
