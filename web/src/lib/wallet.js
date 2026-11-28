// MetaMask: 서명과 트랜잭션에만 쓴다. 조회는 게이트웨이 API로 한다.
import { ethers } from "ethers";
import { CHAIN_ID, CHAIN_PARAMS, EVIDENTIA_ABI, EVIDENTIA_ADDRESS, REGISTRY_ABI, REGISTRY_ADDRESS } from "./config";

export const hasWallet = () => typeof window !== "undefined" && !!window.ethereum;

export async function ensureChain() {
  const current = await window.ethereum.request({ method: "eth_chainId" });
  if (parseInt(current, 16) === CHAIN_ID) return;
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_PARAMS.chainId }] });
  } catch (e) {
    if (e?.code === 4902 || e?.data?.originalError?.code === 4902) {
      await window.ethereum.request({ method: "wallet_addEthereumChain", params: [CHAIN_PARAMS] });
    } else {
      throw e;
    }
  }
}

export async function connect() {
  if (!hasWallet()) throw new Error("MetaMask가 설치되어 있지 않습니다.");
  const [account] = await window.ethereum.request({ method: "eth_requestAccounts" });
  await ensureChain();
  return ethers.getAddress(account);
}

/// MetaMask의 계정 선택 창을 다시 띄운다 (이 사이트에 연결할 계정을 고르거나 더한다)
export async function chooseAccounts() {
  if (!hasWallet()) throw new Error("MetaMask가 설치되어 있지 않습니다.");
  await window.ethereum.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
  return connect();
}

export async function currentAccount() {
  if (!hasWallet()) return null;
  const [account] = await window.ethereum.request({ method: "eth_accounts" });
  return account ? ethers.getAddress(account) : null;
}

export async function getSigner(expected) {
  if (!hasWallet()) throw new Error("MetaMask가 설치되어 있지 않습니다.");
  await ensureChain();
  const signer = await new ethers.BrowserProvider(window.ethereum).getSigner();
  if (expected && ethers.getAddress(await signer.getAddress()) !== ethers.getAddress(expected)) {
    throw new Error(`MetaMask에서 로그인한 키(${expected.slice(0, 8)}…)를 선택하세요. 지금 선택된 계정이 다릅니다.`);
  }
  return signer;
}

export async function evidentiaWith(expected) {
  return new ethers.Contract(EVIDENTIA_ADDRESS, EVIDENTIA_ABI, await getSigner(expected));
}

export async function registryWith(expected) {
  return new ethers.Contract(REGISTRY_ADDRESS, REGISTRY_ABI, await getSigner(expected));
}

export const evidentiaInterface = new ethers.Interface(EVIDENTIA_ABI);
