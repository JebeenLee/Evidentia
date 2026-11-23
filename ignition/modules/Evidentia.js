const { buildModule } = require("@nomicfoundation/hardhat-ignition/modules");

// DID 레지스트리(ERC-1056)를 먼저 배포하고, 배포 계정(운영자 키)의 신원을 운영자로 Evidentia를 배포한다.
module.exports = buildModule("EvidentiaModule", (m) => {
  const operator = m.getParameter("operator", m.getAccount(0));
  const registry = m.contract("EthereumDIDRegistry");
  const evidentia = m.contract("Evidentia", [registry, operator]);
  return { registry, evidentia };
});
