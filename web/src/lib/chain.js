// 읽기는 항상 VITE_RPC_URL provider로 하고, 지갑은 쓰기(서명·트랜잭션)에만 쓴다.
import { ethers } from "ethers";
import { ABI, CHAIN_ID, CHAIN_PARAMS, CONTRACT_ADDRESS, RPC_URL } from "./config";

export const readProvider = new ethers.JsonRpcProvider(RPC_URL, CHAIN_ID, { staticNetwork: true, pollingInterval: 2000 });
export const readContract = new ethers.Contract(CONTRACT_ADDRESS, ABI, readProvider);
export const iface = readContract.interface;

export function hasWallet() {
  return typeof window !== "undefined" && !!window.ethereum;
}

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

export async function getSigner() {
  if (!hasWallet()) throw new Error("MetaMask가 없습니다.");
  await ensureChain();
  const provider = new ethers.BrowserProvider(window.ethereum);
  return provider.getSigner();
}

export async function writeContract() {
  const signer = await getSigner();
  return { contract: new ethers.Contract(CONTRACT_ADDRESS, ABI, signer), signer };
}

const blockCache = new Map();
export async function blockTime(blockNumber) {
  if (!blockCache.has(blockNumber)) blockCache.set(blockNumber, readProvider.getBlock(blockNumber).then((b) => b.timestamp));
  return blockCache.get(blockNumber);
}

const issuerCache = new Map();
export async function issuerInfo(address) {
  if (!address || address === ethers.ZeroAddress) return null;
  const [name, registeredAt, removedAt] = await readContract.getIssuer(address);
  const info = { address, name, registeredAt: Number(registeredAt), removedAt: Number(removedAt) };
  issuerCache.set(address, info);
  return info;
}
