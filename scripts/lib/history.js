// 증거 id의 이력(이벤트)을 블록 순서대로 읽는다. 게이트웨이와 같은 방식.
const EVENTS = ["EvidenceRegistered", "TransferRequested", "TransferCancelled", "TransferCompleted", "ReportAttached"];

async function readHistory(ev, id) {
  const all = [];
  for (const name of EVENTS) {
    const logs = await ev.queryFilter(ev.filters[name](id), 0, "latest");
    for (const l of logs) all.push({ name, blockNumber: l.blockNumber, logIndex: l.index, txHash: l.transactionHash, args: l.args });
  }
  all.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  return all;
}

function describe(e) {
  const a = e.args;
  const key = (who) => (a.actor && a.actor !== who ? ` [키 ${a.actor}]` : "");
  switch (e.name) {
    case "EvidenceRegistered":
      return `등록     보관자 ${a.custodian}${key(a.custodian)} (자격 발급 ${a.issuer}${a.witness !== "0x0000000000000000000000000000000000000000" ? `, 참관 ${a.witness}` : ""})`;
    case "TransferRequested":
      return `인계요청 ${a.from} → ${a.to}${key(a.from)} (자격 발급 ${a.issuer})`;
    case "TransferCancelled":
      return `요청취소 ${a.from} → ${a.to}`;
    case "TransferCompleted":
      return `수신확인 ${a.from} → ${a.to}${key(a.to)}, 인계 ${a.seq}회 (자격 발급 ${a.issuer})`;
    case "ReportAttached":
      return `보고서   ${a.reportHash} by ${a.custodian}`;
  }
}

module.exports = { EVENTS, readHistory, describe };
