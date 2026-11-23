import artifact from "../../../artifacts/contracts/Custody.sol/Custody.json";

export const RPC_URL = import.meta.env.VITE_RPC_URL;
export const CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID);
export const CONTRACT_ADDRESS = import.meta.env.VITE_CONTRACT_ADDRESS;
export const ABI = artifact.abi;

export const CHAIN_PARAMS = {
  chainId: "0x" + CHAIN_ID.toString(16),
  chainName: "Custody Besu (시연)",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: [RPC_URL],
};
