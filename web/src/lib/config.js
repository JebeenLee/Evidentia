import evidentiaArtifact from "../../../artifacts/contracts/Evidentia.sol/Evidentia.json";
import registryArtifact from "../../../artifacts/ethr-did-registry/contracts/EthereumDIDRegistry.sol/EthereumDIDRegistry.json";

export const GATEWAY = import.meta.env.VITE_GATEWAY_URL;
export const CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID);
export const EVIDENTIA_ADDRESS = import.meta.env.VITE_EVIDENTIA_ADDRESS;
export const REGISTRY_ADDRESS = import.meta.env.VITE_DID_REGISTRY_ADDRESS;
export const EVIDENTIA_ABI = evidentiaArtifact.abi;
export const REGISTRY_ABI = registryArtifact.abi;

// MetaMask에 추가할 네트워크. RPC는 게이트웨이의 RPC 방화벽이다.
export const CHAIN_PARAMS = {
  chainId: "0x" + CHAIN_ID.toString(16),
  chainName: "Evidentia (Besu)",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: [`${GATEWAY}/rpc`],
};
