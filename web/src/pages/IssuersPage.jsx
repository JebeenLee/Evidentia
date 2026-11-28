import { useState } from "react";
import { ethers } from "ethers";
import { useSession } from "../session";
import { api } from "../lib/api";
import { CHAIN_ID } from "../lib/config";
import { parseDid, roleMask, ROLE } from "../lib/evidentia";
import { evidentiaWith } from "../lib/wallet";
import { ActionStatus, Alert, Badge, Card, Did, Empty, Field, Loadable, PageHeader, fmtTime, sendTx, useAction, useLoad, usePoll } from "../components/ui";
import { ReviewItem } from "../components/applications";

const ROLES = [
  ["handler", ROLE.HANDLER, "취급자"],
  ["witness", ROLE.WITNESS, "참관인"],
  ["viewer", ROLE.VIEWER, "조회자"],
];

function toAddress(text) {
  const t = text.trim();
  if (ethers.isAddress(t)) return ethers.getAddress(t);
  const p = parseDid(t);
  if (p.chainId !== BigInt(CHAIN_ID)) throw new Error("다른 체인의 DID입니다");
  return p.address;
}

function RoleChecks({ value, onChange }) {
  return (
    <div className="row-gap">
      {ROLES.map(([key, , label]) => (
        <label key={key} className="check">
          <input type="checkbox" checked={value.includes(key)} onChange={(e) => onChange(e.target.checked ? [...value, key] : value.filter((r) => r !== key))} />
          {label}
        </label>
      ))}
    </div>
  );
}

const maskOf = (roles) => roleMask(...ROLES.filter(([k]) => roles.includes(k)).map(([, r]) => r));

export default function IssuersPage() {
  const s = useSession();
  const action = useAction();
  const issuers = useLoad(() => api("/api/issuers"), []);
  const [target, setTarget] = useState("");
  const [name, setName] = useState("");
  const [roles, setRoles] = useState(["handler"]);
  const [editing, setEditing] = useState(null);
  const apps = useLoad(() => api("/api/applications"), []);
  usePoll(apps.reload);
  const [fromApp, setFromApp] = useState(null);

  let addr = null;
  let addrError = null;
  try {
    addr = target ? toAddress(target) : null;
  } catch (e) {
    addrError = e.message;
  }

  const run = (label, fn) =>
    action.run(label, async (report) => {
      const ev = await evidentiaWith(s.me.signer);
      const msg = await sendTx(fn(ev), report);
      await issuers.reload(true);
      await apps.reload(true);
      return msg;
    });

  function acceptApplication(a) {
    setTarget(a.applicantDid);
    setName(a.payload.name);
    setRoles(a.payload.roles);
    setFromApp(a);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function reinstate(i) {
    setTarget(i.did);
    setName(i.name);
    setRoles(i.roles);
    setFromApp(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  const removedTarget = addr && issuers.data?.find((i) => i.address === addr && !i.active);

  const register = () =>
    run("발급 기관 등록", (ev) => ev.registerIssuer(addr, name.trim(), maskOf(roles))).then((r) => {
      if (!r) return;
      setFromApp(null);
      setTarget("");
      setName("");
    });

  return (
    <>
      <PageHeader title="발급 기관 관리" description="자격을 발급할 수 있는 기관(DID)과, 기관마다 발급할 수 있는 역할을 정합니다. 운영자 DID의 키만 할 수 있습니다." />
      <Card title="발급 기관 등록" subtitle="신청을 수락하면 신청 내용이 채워집니다. 체인에 등록되면 신청이 승인으로 바뀝니다">
        {fromApp && (
          <Alert tone="info" title={`${fromApp.payload.name}의 신청 내용으로 채웠습니다`}>
            연락처 {fromApp.payload.contact} · 서류 확인이 끝났으면 역할을 조정한 뒤 등록하세요.{" "}
            <button className="link" onClick={() => setFromApp(null)}>
              취소
            </button>
          </Alert>
        )}
        {removedTarget && (
          <Alert tone="warn" title={`해제된 기관입니다: ${removedTarget.name}`}>
            다시 등록하면 해제 전에 발급한 자격은 무효로 남습니다. 재등록 뒤에 효력이 시작되는 자격만 쓸 수 있으니, 소속원은 자격을 새로 받아야 합니다.
          </Alert>
        )}
        <div className="grid two">
          <Field label="기관 DID 또는 주소" error={addrError}>
            <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder={`did:ethr:0x${CHAIN_ID.toString(16)}:0x…`} />
          </Field>
          <Field label="기관 이름">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 포렌식 업체 A" />
          </Field>
        </div>
        <Field label="발급할 수 있는 역할" hint="예: 포렌식 업체는 취급자·참관인, 검찰·법원은 조회자까지">
          <RoleChecks value={roles} onChange={setRoles} />
        </Field>
        <button
          className="primary"
          disabled={!addr || !name.trim() || !roles.length || action.busy}
          onClick={register}
        >
          {removedTarget ? "다시 등록" : "등록"}
        </button>
        <ActionStatus status={action.status} />
      </Card>

      <Card title="기관 등록 신청" subtitle="기관이 화면에서 보낸 신청입니다. 실제 기관인지는 서류로 따로 확인하세요">
        <Loadable state={apps}>
          {({ toReview }) => {
            const pending = toReview.filter((a) => a.status === "pending");
            const done = toReview.filter((a) => a.status !== "pending").slice(0, 5);
            return (
              <>
                {pending.length === 0 ? <Empty>대기 중인 신청이 없습니다.</Empty> : pending.map((a) => <ReviewItem key={a.id} a={a} acceptLabel="검토 및 등록" onAccept={acceptApplication} onChanged={() => apps.reload(true)} busy={action.busy} />)}
                {done.length > 0 && (
                  <details>
                    <summary className="muted small">최근 처리한 신청 {done.length}건</summary>
                    {done.map((a) => <ReviewItem key={a.id} a={a} onChanged={() => apps.reload(true)} />)}
                  </details>
                )}
              </>
            );
          }}
        </Loadable>
      </Card>

      <Card title="등록된 발급 기관">
        <Loadable state={issuers}>
          {(list) =>
            list.length === 0 ? (
              <Empty>등록된 기관이 없습니다.</Empty>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>기관</th>
                    <th>발급 가능 역할</th>
                    <th>등록</th>
                    <th>상태</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((i) => (
                    <tr key={i.address}>
                      <td>
                        <Did value={i.address} name={i.name} />
                      </td>
                      <td>
                        {editing?.address === i.address ? (
                          <>
                            <RoleChecks value={editing.roles} onChange={(r) => setEditing({ ...editing, roles: r })} />
                            <button
                              className="small"
                              disabled={!editing.roles.length || action.busy}
                              onClick={() => run("역할 변경", (ev) => ev.setIssuerRoles(i.address, maskOf(editing.roles))).then(() => setEditing(null))}
                            >
                              저장
                            </button>
                          </>
                        ) : (
                          i.roles?.map((r) => (
                            <Badge key={r} tone="brand">
                              {ROLES.find(([k]) => k === r)?.[2]}
                            </Badge>
                          ))
                        )}
                      </td>
                      <td className="small">
                        {fmtTime(i.registeredAt)}
                        {i.reinstatedAt > 0 && <> (재등록)</>}
                      </td>
                      <td>{i.active ? <Badge tone="ok">활성</Badge> : <Badge tone="danger">해제 {fmtTime(i.removedAt)}</Badge>}</td>
                      <td className="row-gap">
                        {i.active && (
                          <>
                            <button className="link" onClick={() => setEditing({ address: i.address, roles: i.roles })}>
                              역할 변경
                            </button>
                            <button
                              className="link danger"
                              disabled={action.busy}
                              onClick={() =>
                                window.confirm(`${i.name}을(를) 해제하면 이 기관이 발급한 모든 자격이 즉시 무효가 됩니다. 나중에 다시 등록해도 해제 전 자격은 되살아나지 않습니다. 계속할까요?`) &&
                                run("기관 해제", (ev) => ev.removeIssuer(i.address))
                              }
                            >
                              해제
                            </button>
                          </>
                        )}
                        {!i.active && (
                          <button className="link" disabled={action.busy} onClick={() => reinstate(i)}>
                            다시 등록
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          }
        </Loadable>
      </Card>
    </>
  );
}
