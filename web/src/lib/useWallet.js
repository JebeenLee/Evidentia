import { useCallback, useEffect, useState } from "react";
import { ethers } from "ethers";
import { CHAIN_ID } from "./config";
import { ensureChain, hasWallet } from "./chain";

export function useWallet() {
  const [account, setAccount] = useState(null);
  const [chainId, setChainId] = useState(null);
  const [error, setError] = useState(null);

  const refresh = useCallback(async () => {
    if (!hasWallet()) return;
    const accounts = await window.ethereum.request({ method: "eth_accounts" });
    setAccount(accounts[0] ? ethers.getAddress(accounts[0]) : null);
    setChainId(parseInt(await window.ethereum.request({ method: "eth_chainId" }), 16));
  }, []);

  useEffect(() => {
    if (!hasWallet()) return;
    refresh();
    const onAccounts = (a) => setAccount(a[0] ? ethers.getAddress(a[0]) : null);
    const onChain = (c) => setChainId(parseInt(c, 16));
    window.ethereum.on?.("accountsChanged", onAccounts);
    window.ethereum.on?.("chainChanged", onChain);
    return () => {
      window.ethereum.removeListener?.("accountsChanged", onAccounts);
      window.ethereum.removeListener?.("chainChanged", onChain);
    };
  }, [refresh]);

  const connect = useCallback(async () => {
    setError(null);
    try {
      await window.ethereum.request({ method: "eth_requestAccounts" });
      await ensureChain();
      await refresh();
    } catch (e) {
      setError(e?.message || String(e));
    }
  }, [refresh]);

  return { available: hasWallet(), account, chainId, wrongChain: chainId !== null && chainId !== CHAIN_ID, connect, error };
}
