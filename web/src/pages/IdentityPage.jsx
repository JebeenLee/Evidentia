import { useState } from "react";
import { useNavigate } from "react-router";
import { ethers } from "ethers";
import { useSession } from "../session";
import { addVc, downloadJson, listVcs, readJsonFile, removeVc } from "../lib/vcstore";
import { DELEGATE, fromVerifiableCredential } from "../lib/evidentia";
import { evidentiaWith, registryWith } from "../lib/wallet";
import { ActionStatus, Alert, Badge, Card, Did, Empty, Field, PageHeader, sendTx, useAction } from "../components/ui";
import { VcDetail, VcSummary } from "../components/vc";

export default function IdentityPage() {
  const s = useSession();
  const me = s.me;
  const navigate = useNavigate();
  const [vcs, setVcs] = useState(() => listVcs(me.did));
  const [open, setOpen] = useState(null);
  const action = useAction();
  const statusOf = (id) => me.credentials.find((c) => c.id === id);
  const notPresented = vcs.filter((v) => !statusOf(v.id));

  async function onImport(e) {
    for (const file of e.target.files || []) {
      const json = await readJsonFile(file).catch(() => null);
      for (const vc of [].concat(json || [])) if (vc?.credentialSubject?.id?.toLowerCase() === me.did.toLowerCase()) addVc(me.did, vc);
    }
    setVcs(listVcs(me.did));
    e.target.value = "";
  }

  const vm = me.didDocument?.verificationMethod || [];
  const auth = new Set(me.didDocument?.authentication || []);

  return (
    <>
      <PageHeader
        title="내 DID와 자격"
        description="DID 문서는 DID 레지스트리(ERC-1056)에서 읽은 것이고, 자격은 이 브라우저 지갑에 보관됩니다."
      />

      <Card title="DID 문서" subtitle="did:ethr 해석 결과 (ethr-did-resolver)">
        <dl className="kv">
          <dt>DID</dt>
          <dd>
            <Did value={me.did} full />
          </dd>
          <dt>로그인한 키</dt>
          <dd className="mono small">{me.signer}</dd>
        </dl>
        <table>
          <thead>
            <tr>
              <th>검증 방법</th>
              <th>키(계정)</th>
              <th>용도</th>
            </tr>
          </thead>
          <tbody>
            {vm.map((m) => (
              <tr key={m.id}>
                <td className="mono small">{m.id.split("#")[1]}</td>
                <td className="mono small">{m.blockchainAccountId?.split(":").pop()}</td>
                <td>
                  <Badge tone="brand">서명 확인</Badge>
                  {auth.has(m.id) && <Badge tone="ok">인증(트랜잭션·로그인)</Badge>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card
        title="내 자격 (VC)"
        subtitle="로그인 때 제시한 자격만 쓸 수 있습니다. 새로 담은 자격은 다시 로그인해야 쓸 수 있습니다."
        actions={
          <>
            <label className="file-button small">
              VC JSON 불러오기
              <input type="file" accept=".json,application/json" multiple onChange={onImport} />
            </label>
            {notPresented.length > 0 && (
              <button className="small" onClick={() => s.logout("새 자격을 제시하려면 다시 로그인하세요.").then(() => navigate("/login"))}>
                다시 로그인해서 제시
              </button>
            )}
          </>
        }
      >
        {vcs.length === 0 ? (
          <Empty>지갑에 자격이 없습니다. 요청함으로 받은 자격을 담거나 VC JSON을 불러오세요.</Empty>
        ) : (
          <ul className="vc-list">
            {vcs.map((vc) => {
              const st = statusOf(vc.id);
              return (
                <li key={vc.id}>
                  <div className="row-between">
                    <VcSummary vc={vc} status={st?.status} />
                    <span className="row-gap">
                      {!st && <Badge tone="warn">이번 로그인에 제시 안 함</Badge>}
                      <button className="link" onClick={() => setOpen(open === vc.id ? null : vc.id)}>
                        {open === vc.id ? "접기" : "자세히"}
                      </button>
                      <button className="link" onClick={() => downloadJson(`credential-${vc.credentialSubject.role}-${vc.id.slice(-8)}.json`, vc)}>
                        내보내기
                      </button>
                      <button
                        className="link danger"
                        disabled={action.busy}
                        onClick={() =>
                          window.confirm("이 자격을 본인 폐기합니다. 되돌릴 수 없습니다. 계속할까요?") &&
                          action.run("본인 폐기", async (report) => {
                            const { cred } = fromVerifiableCredential(vc);
                            const ev = await evidentiaWith(me.signer);
                            const msg = await sendTx(ev.revokeOwnCredential(cred), report);
                            await s.refresh();
                            return msg;
                          })
                        }
                      >
                        본인 폐기
                      </button>
                      <button className="link danger" onClick={() => setVcs(removeVc(me.did, vc.id))}>
                        지갑에서 빼기
                      </button>
                    </span>
                  </div>
                  {open === vc.id && <VcDetail vc={vc} />}
                </li>
              );
            })}
          </ul>
        )}
        <ActionStatus status={action.status} />
      </Card>

      <KeyManagement />
    </>
  );
}

function KeyManagement() {
  const s = useSession();
  const me = s.me;
  const navigate = useNavigate();
  const action = useAction();
  const [newOwner, setNewOwner] = useState("");
  const [delegate, setDelegate] = useState("");
  const [kind, setKind] = useState("sigAuth");
  const [days, setDays] = useState(30);
  const isAddr = (a) => ethers.isAddress(a);

  return (
    <Card title="키 관리 (DID 레지스트리)" subtitle="키를 잃어버리거나 바꿔도 DID와 그동안의 기록, 받은 자격은 그대로 유지됩니다.">
      <div className="grid two">
        <div>
          <h4>키 교체</h4>
          <p className="muted small">DID를 움직이는 키를 새 키로 바꿉니다. 바꾸는 즉시 지금 키로는 아무것도 할 수 없고 이 세션도 끝납니다.</p>
          <Field label="새 키(계정 주소)" error={newOwner && !isAddr(newOwner) ? "주소 형식이 아닙니다" : null}>
            <input value={newOwner} onChange={(e) => setNewOwner(e.target.value.trim())} placeholder="0x…" />
          </Field>
          <button
            className="danger"
            disabled={!isAddr(newOwner) || action.busy}
            onClick={() =>
              window.confirm(`DID ${me.did}의 키를 ${newOwner}(으)로 바꿉니다. 새 키를 MetaMask에 갖고 있는지 확인하세요. 계속할까요?`) &&
              action.run("키 교체", async (report) => {
                const reg = await registryWith(me.signer);
                const msg = await sendTx(reg.changeOwner(me.identity, newOwner), report);
                await s.logout("DID 키를 바꿨습니다. 새 키로 연결하고, '다른 DID로 로그인'에 이 DID를 넣어 로그인하세요.");
                navigate("/login");
                return msg;
              })
            }
          >
            키 교체
          </button>
        </div>
        <div>
          <h4>위임 키</h4>
          <p className="muted small">
            <strong>트랜잭션용(sigAuth)</strong>은 기간 동안 이 DID 대신 기록·로그인할 수 있고, <strong>서명용(veriKey)</strong>은 자격·참관 서명만 할 수 있습니다.
          </p>
          <Field label="위임할 키(계정 주소)" error={delegate && !isAddr(delegate) ? "주소 형식이 아닙니다" : null}>
            <input value={delegate} onChange={(e) => setDelegate(e.target.value.trim())} placeholder="0x…" />
          </Field>
          <div className="row-gap">
            <Field label="종류">
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="sigAuth">트랜잭션용 (sigAuth)</option>
                <option value="veriKey">서명용 (veriKey)</option>
              </select>
            </Field>
            <Field label="기간(일)">
              <input type="number" min={1} max={3650} value={days} onChange={(e) => setDays(Number(e.target.value))} />
            </Field>
          </div>
          <div className="row-gap">
            <button
              disabled={!isAddr(delegate) || !(days > 0) || action.busy}
              onClick={() =>
                action.run("위임 추가", async (report) => {
                  const reg = await registryWith(me.signer);
                  const type = kind === "sigAuth" ? DELEGATE.SIG_AUTH : DELEGATE.VERI_KEY;
                  const msg = await sendTx(reg.addDelegate(me.identity, type, delegate, BigInt(days) * 86400n), report);
                  await s.refresh();
                  return msg;
                })
              }
            >
              위임 추가
            </button>
            <button
              className="ghost danger"
              disabled={!isAddr(delegate) || action.busy}
              onClick={() =>
                action.run("위임 해제", async (report) => {
                  const reg = await registryWith(me.signer);
                  const type = kind === "sigAuth" ? DELEGATE.SIG_AUTH : DELEGATE.VERI_KEY;
                  const msg = await sendTx(reg.revokeDelegate(me.identity, type, delegate), report);
                  await s.refresh();
                  return msg;
                })
              }
            >
              위임 해제
            </button>
          </div>
        </div>
      </div>
      {me.signer !== me.identity && (
        <Alert tone="info">
          지금은 DID 주소와 다른 키(<code>{me.signer}</code>)로 로그인했습니다. 키 교체는 DID의 현재 소유 키만 할 수 있습니다.
        </Alert>
      )}
      <ActionStatus status={action.status} />
    </Card>
  );
}
