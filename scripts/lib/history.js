// 증거 id의 이력(이벤트)을 블록 순서대로 읽는다. 검증 화면과 같은 방식.
const EVENTS = ["EvidenceRegistered", "TransferRequested", "TransferCancelled", "TransferCompleted", "ReportAttached"];

async function readHistory(custody, id) {
  const all = [];
  for (const name of EVENTS) {
    const logs = await custody.queryFilter(custody.filters[name](id), 0, "latest");
    for (const l of logs) all.push({ name, blockNumber: l.blockNumber, logIndex: l.index, txHash: l.transactionHash, args: l.args });
  }
  all.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  return all;
}

function describe(e) {
  const a = e.args;
  switch (e.name) {
    case "EvidenceRegistered":
      return `등록     보관자 ${a.custodian} (자격 발급자 ${a.issuer})`;
    case "TransferRequested":
      return `인계요청 ${a.from} → ${a.to} (자격 발급자 ${a.issuer})`;
    case "TransferCancelled":
      return `요청취소 ${a.from} → ${a.to}`;
    case "TransferCompleted":
      return `수신확인 ${a.from} → ${a.to}, seq ${a.seq} (자격 발급자 ${a.issuer})`;
    case "ReportAttached":
      return `보고서   ${a.reportHash} by ${a.custodian}`;
  }
}

module.exports = { EVENTS, readHistory, describe };
