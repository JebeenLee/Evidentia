import { useCallback, useEffect, useState } from "react";
import { ethers } from "ethers";
import { readContract, writeContract } from "../lib/chain";
import { Addr, TxStatus, fmtTime, useTx } from "../components/common";

export default function OperatorTab({ wallet }) {
  const [owner, setOwner] = useState(null);
  const [issuers, setIssuers] = useState([]);
  const [addr, setAddr] = useState("");
  const [name, setName] = useState("");
  const [tx, runTx] = useTx();

  const load = useCallback(async () => {
    setOwner(await readContract.owner());
    const logs = await readContract.queryFilter(readContract.filters.IssuerRegistered(), 0, "latest");
    const list = [];
    for (const l of logs) {
      const [n, registeredAt, removedAt] = await readContract.getIssuer(l.args.issuer);
      list.push({ address: l.args.issuer, name: n, registeredAt: Number(registeredAt), removedAt: Number(removedAt) });
    }
    setIssuers(list);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function register() {
    if (!ethers.isAddress(addr) || !name.trim()) return;
    const r = await runTx("발급자 등록", async () => (await writeContract()).contract.registerIssuer(ethers.getAddress(addr), name.trim()));
    if (r) {
      setAddr("");
      setName("");
      load();
    }
  }

  async function remove(address) {
    const r = await runTx("발급자 해제", async () => (await writeContract()).contract.removeIssuer(address));
    if (r) load();
  }

  const isOwner = wallet.account && owner && wallet.account === owner;

  return (
    <section>
      <h2>운영자</h2>
      <p className="muted">
        컨트랙트 운영자(owner): <Addr value={owner} /> {wallet.account && !isOwner && <span className="warn">· 연결된 계정은 운영자가 아닙니다</span>}
      </p>

      <div className="card">
        <h3>발급자 등록</h3>
        <div className="row">
          <div className="field">
            <label>발급자 주소</label>
            <input value={addr} onChange={(e) => setAddr(e.target.value.trim())} placeholder="0x…" />
          </div>
          <div className="field">
            <label>기관 이름</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 포렌식 업체 A" />
          </div>
        </div>
        <button onClick={register} disabled={!ethers.isAddress(addr) || !name.trim()}>
          등록
        </button>
        <TxStatus state={tx} />
      </div>

      <div className="card">
        <h3>발급자 목록</h3>
        <button className="secondary" onClick={load}>
          새로고침
        </button>
        <table>
          <thead>
            <tr>
              <th>기관</th>
              <th>주소</th>
              <th>등록 시각</th>
              <th>상태</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {issuers.map((i) => (
              <tr key={i.address}>
                <td>{i.name}</td>
                <td>
                  <Addr value={i.address} />
                </td>
                <td>{fmtTime(i.registeredAt)}</td>
                <td>{i.removedAt ? <span className="bad">해제됨 ({fmtTime(i.removedAt)})</span> : <span className="good">등록됨</span>}</td>
                <td>
                  {!i.removedAt && (
                    <button className="danger" onClick={() => remove(i.address)}>
                      해제
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {issuers.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  등록된 발급자가 없습니다.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
