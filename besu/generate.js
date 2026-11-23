// Besu QBFT 네트워크의 노드 키, 제네시스, 시연용 계정을 만든다.
// 사용: node besu/generate.js [--force]
// 시연용 개인키는 루트 .env에만 쓰고 화면에 출력하지 않는다.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const BESU_DIR = __dirname;
const { BESU_IMAGE, NODES, CHAIN_ID } = require("./network");

const { ensureDemoKeys } = require("./demo-keys");

function main() {
  const force = process.argv.includes("--force");
  const nodesDir = path.join(BESU_DIR, "nodes");
  if (fs.existsSync(nodesDir) && !force) {
    console.error("besu/nodes가 이미 있다. 새로 만들려면 --force (기존 노드 키와 제네시스가 바뀐다).");
    process.exit(1);
  }

  const accounts = ensureDemoKeys();

  const config = {
    genesis: {
      config: {
        chainId: CHAIN_ID,
        berlinBlock: 0,
        londonBlock: 0,
        shanghaiTime: 0,
        cancunTime: 0,
        qbft: { blockperiodseconds: 2, epochlength: 30000, requesttimeoutseconds: 4 },
      },
      nonce: "0x0",
      timestamp: "0x0",
      gasLimit: "0x1c9c380",
      difficulty: "0x1",
      mixHash: "0x63746963616c2062797a616e74696e65206661756c7420746f6c6572616e6365",
      coinbase: "0x0000000000000000000000000000000000000000",
      alloc: Object.fromEntries(
        accounts.filter((a) => a.funded).map((a) => [a.address.slice(2).toLowerCase(), { comment: a.label, balance: "1000000000000000000000000" }]),
      ),
    },
    blockchain: { nodes: { generate: true, count: NODES.length } },
  };

  const work = fs.mkdtempSync(path.join(BESU_DIR, ".gen-"));
  try {
    fs.writeFileSync(path.join(work, "qbftConfigFile.json"), JSON.stringify(config, null, 2));
    execFileSync(
      "docker",
      [
        // 이미지 기본 entrypoint는 명령을 두 번 실행해 "Output directory already exists"로 실패한다
        "run", "--rm", "--entrypoint", "/opt/besu/bin/besu", "-v", `${work}:/work`, "-w", "/work", BESU_IMAGE,
        "operator", "generate-blockchain-config",
        "--config-file=qbftConfigFile.json", "--to=networkFiles", "--private-key-file-name=key",
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );

    const keysDir = path.join(work, "networkFiles", "keys");
    const nodeAddrs = fs.readdirSync(keysDir).sort();
    if (nodeAddrs.length !== NODES.length) throw new Error(`노드 키 개수 이상: ${nodeAddrs.length}`);

    fs.rmSync(nodesDir, { recursive: true, force: true });
    const summary = [];
    nodeAddrs.forEach((addr, i) => {
      const node = NODES[i];
      const dst = path.join(nodesDir, node.name);
      fs.mkdirSync(dst, { recursive: true });
      for (const f of ["key", "key.pub"]) fs.copyFileSync(path.join(keysDir, addr, f), path.join(dst, f));
      const pub = fs.readFileSync(path.join(dst, "key.pub"), "utf8").trim().replace(/^0x/, "");
      summary.push({ name: node.name, validator: addr, ip: node.ip, enode: `enode://${pub}@${node.ip}:30303` });
    });
    fs.copyFileSync(path.join(work, "networkFiles", "genesis.json"), path.join(BESU_DIR, "genesis.json"));
    fs.writeFileSync(path.join(BESU_DIR, "qbftConfigFile.json"), JSON.stringify(config, null, 2) + "\n");

    // docker compose가 읽는 변수 (공개키만 들어 있다)
    fs.writeFileSync(path.join(BESU_DIR, ".env"), `BOOTNODE=${summary[0].enode}\n`);
    fs.writeFileSync(path.join(BESU_DIR, "nodes.json"), JSON.stringify(summary, null, 2) + "\n");
    require("./allowlist").writeAllowlist();

    console.log("검증자 노드:");
    for (const s of summary) console.log(`  ${s.name.padEnd(13)} ${s.validator}  ${s.ip}`);
    console.log("시연용 계정 (잔액 있는 계정은 1,000,000 ETH):");
    for (const a of accounts) console.log(`  ${a.envKey.padEnd(19)} ${a.address}  ${a.label}${a.funded ? "" : " (잔액 없음)"}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main();
