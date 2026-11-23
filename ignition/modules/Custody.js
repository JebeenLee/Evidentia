const { buildModule } = require("@nomicfoundation/hardhat-ignition/modules");

module.exports = buildModule("CustodyModule", (m) => {
  const custody = m.contract("Custody");
  return { custody };
});
