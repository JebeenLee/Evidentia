import { useState } from "react";
import { CHAIN_ID, CONTRACT_ADDRESS, RPC_URL } from "./lib/config";
import { useWallet } from "./lib/useWallet";
import { Addr } from "./components/common";
import OperatorTab from "./tabs/OperatorTab";
import IssuerTab from "./tabs/IssuerTab";
import HandlerTab from "./tabs/HandlerTab";
import VerifyTab from "./tabs/VerifyTab";

const TABS = [
  ["operator", "운영자"],
  ["issuer", "발급자"],
  ["handler", "취급자"],
  ["verify", "검증"],
];

function WalletBar({ wallet }) {
  if (!wallet.available) return <span className="muted">MetaMask가 없습니다 (검증 탭은 지갑 없이 쓸 수 있습니다)</span>;
  if (!wallet.account)
    return (
      <>
        <button onClick={wallet.connect}>MetaMask 연결</button>
        {wallet.error && <span className="bad"> {wallet.error}</span>}
      </>
    );
  return (
    <>
      <span>
        연결된 계정 <Addr value={wallet.account} />
      </span>
      {wallet.wrongChain && (
        <>
          <span className="warn"> · 다른 네트워크(체인 {wallet.chainId})에 연결돼 있습니다 </span>
          <button className="small" onClick={wallet.connect}>
            체인 {CHAIN_ID}로 전환
          </button>
        </>
      )}
    </>
  );
}

export default function App() {
  const [tab, setTab] = useState("verify");
  const wallet = useWallet();
  const needsWallet = tab !== "verify";

  if (!CONTRACT_ADDRESS) return <main><p className="status err">web/.env의 VITE_CONTRACT_ADDRESS가 비어 있습니다. 먼저 npm run deploy:besu를 실행하세요.</p></main>;

  return (
    <main>
      <header>
        <h1>디지털 증거 보관·인계 이력 검증</h1>
        <p className="muted">
          등록한 뒤에 파일이 바뀌지 않았는지와 누가 언제 다뤘는지를 확인하는 보조 검증 도구입니다. · 체인 {CHAIN_ID} · 컨트랙트 <code>{CONTRACT_ADDRESS}</code> · RPC <code>{RPC_URL}</code>
        </p>
        <div className="wallet">{needsWallet ? <WalletBar wallet={wallet} /> : <span className="muted">검증 탭은 지갑을 쓰지 않습니다.</span>}</div>
        <nav>
          {TABS.map(([key, label]) => (
            <button key={key} className={tab === key ? "tab active" : "tab"} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </nav>
      </header>
      {tab === "operator" && <OperatorTab wallet={wallet} />}
      {tab === "issuer" && <IssuerTab wallet={wallet} />}
      {tab === "handler" && <HandlerTab wallet={wallet} />}
      {tab === "verify" && <VerifyTab />}
    </main>
  );
}
