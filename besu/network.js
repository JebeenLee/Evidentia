// 노드 구성. docker-compose.yml의 서비스 이름, IP, 호스트 RPC 포트와 맞춰야 한다.
module.exports = {
  BESU_IMAGE: "hyperledger/besu:26.11.1",
  CHAIN_ID: 20261,
  NODES: [
    { name: "police", ip: "172.28.0.11", rpcPort: 8545 },
    { name: "prosecution", ip: "172.28.0.12", rpcPort: 8546 },
    { name: "court", ip: "172.28.0.13", rpcPort: 8547 },
    { name: "forensic-lab", ip: "172.28.0.14", rpcPort: 8548 },
  ],
};
