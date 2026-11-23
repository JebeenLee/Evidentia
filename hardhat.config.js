require("@nomicfoundation/hardhat-toolbox");
require("dotenv").config({ quiet: true });

const { BESU_RPC_URL, SEPOLIA_RPC_URL, ETHERSCAN_API_KEY, DEPLOYER_PRIVATE_KEY } = process.env;

// Besu 시연용 계정. 순서: 운영자(배포자), 발급자 A, 발급자 B, 취급자 A, 취급자 B, 참관인
const DEMO_KEY_NAMES = [
  "DEMO_OPERATOR_KEY",
  "DEMO_ISSUER_A_KEY",
  "DEMO_ISSUER_B_KEY",
  "DEMO_HANDLER_A_KEY",
  "DEMO_HANDLER_B_KEY",
  "DEMO_WITNESS_KEY",
];
const demoAccounts = DEMO_KEY_NAMES.map((k) => process.env[k]).filter(Boolean);

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.28",
    settings: {
      evmVersion: "cancun",
      viaIR: true,
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    hardhat: {
      hardfork: "cancun",
    },
    besu: {
      url: BESU_RPC_URL || "http://127.0.0.1:8545",
      chainId: 20261,
      accounts: demoAccounts,
    },
    sepolia: {
      url: SEPOLIA_RPC_URL || "",
      chainId: 11155111,
      accounts: DEPLOYER_PRIVATE_KEY ? [DEPLOYER_PRIVATE_KEY] : [],
    },
  },
  etherscan: {
    apiKey: ETHERSCAN_API_KEY || "",
  },
};
