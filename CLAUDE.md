# CLAUDE.md

DID 기반 디지털 증거 보관 및 인계 이력 검증 서비스 (블록체인 수업 학기 프로젝트). 전체 명세는 `SPEC.md`이고, 이 파일은 요약이다. 충돌하면 `SPEC.md`가 우선한다.

## 프로젝트 구조

```
contracts/Custody.sol      # 컨트랙트 하나. EIP712("CustodyChain", "1")
test/                      # Hardhat 테스트 (SPEC 10번)
ignition/modules/          # Ignition 배포 모듈
scripts/                   # 시연 준비 스크립트 (발급자 등록, 시연용 자격 JSON)
besu/                      # Besu QBFT 네트워크 (docker-compose, 제네시스)
web/                       # Vite + React(JS) + ethers v6 + MetaMask
storage/                   # (선택) 기관별 저장소 서버
reference/                 # (있으면) 이전 스케치. 명세가 우선
hardhat.config.js          # CommonJS (require / module.exports)
```

## 기술 스택 (바꾸지 않는다)

- Node.js 24 LTS (Homebrew `node@24`). Hardhat 2는 ^20/^22/^24만 지원. 다운그레이드 금지, 26으로 올리지 않는다
- Solidity 0.8.28, OpenZeppelin Contracts 5.x (`EIP712`, `ECDSA`)
- Hardhat 2.x + `@nomicfoundation/hardhat-toolbox` + Ignition, `evmVersion: 'cancun'`, `hardfork: 'cancun'`
- 웹: Vite 8 + React 19(JavaScript) + ethers 6.17 + MetaMask (`new ethers.BrowserProvider(window.ethereum)`). 읽기는 VITE_RPC_URL provider, 지갑은 쓰기에만
- 체인: 개발 Hardhat 로컬, 시연 Besu QBFT(체인 ID 20261), 예비 Sepolia

## 자주 쓰는 명령

```
npm install
npm test                                     # npx hardhat test
npm run besu:generate                        # 최초 1회: 노드 키·제네시스·시연용 키(.env) 생성
npm run besu:up | besu:down | besu:reset     # reset은 체인 데이터와 chain-20261 배포 기록 삭제
npm run deploy:besu                          # Ignition 배포 + web/.env 반영
npm run demo:setup                           # 발급자 등록, demo/credentials/*.json, demo/evidence/*
npm run demo:transfer                        # 시나리오 1을 스크립트로 실행
npm run demo:check                           # 노드 4개의 이력 비교
cd web && npm run dev                        # http://localhost:5173 (ABI는 ../artifacts에서 import)
npm run storage:a | storage:b | storage:check   # (선택) 기관별 저장소 서버 4001/4002
npm run besu:allowlist:on | off | check      # (선택) Besu 계정 허용 목록 (기본 꺼짐)
```

## Besu 메모

- 이미지 `hyperledger/besu:26.11.1` 고정. 기본 entrypoint는 하위 명령을 두 번 실행하므로 `operator` 명령은 `--entrypoint /opt/besu/bin/besu`로 돌린다.
- 노드 `police`(8545, 부트노드), `prosecution`(8546), `court`(8547), `forensic-lab`(8548). 고정 IP 172.28.0.11~14.
- `--rpc-max-logs-range=0`(기본 5000이면 이력 조회가 막힘). Ignition 비대화 배포는 `HARDHAT_IGNITION_CONFIRM_DEPLOYMENT=false`.

## 작업 규칙 (SPEC 1번)

- SPEC 12번의 단계 순서대로 진행하고, 한 단계가 끝나면 멈추고 보고한다. 보고: 만든 것, 실행해서 확인한 것(명령과 결과), 확인하지 못한 것.
- 실행해 보지 않은 것을 "된다"고 쓰지 않는다. 테스트는 실제로 돌리고 결과를 붙인다.
- 명세와 다르게 해야 할 이유가 생기면 구현 전에 먼저 묻는다. 명세에 없는 기능은 넣지 않는다.
- 도구의 버전, 설정 키, 명령 옵션은 공식 문서(Besu, Hardhat, OpenZeppelin)나 설치된 패키지에서 확인한다.
- 대화와 화면 문구는 한국어. 코드 식별자는 영어, 주석은 꼭 필요한 곳에만 한국어.
- 개인키와 RPC 주소는 `.env`에 두고 커밋하지 않는다. `.env.example`을 둔다.

## 주장의 범위 (SPEC 3번, 화면 문구와 README에 적용)

- 법적 증거능력을 주장하지 않는다("법적으로 인정", "증거능력 보장" 금지). 기존 절차를 보완하는 검증 수단이다.
- 보여주는 것은 "등록한 뒤에 파일이 바뀌지 않았다"와 "누가 언제 다뤘는가"뿐이다.
- 한계(README에 명시): 등록 전에 조작된 증거는 걸러내지 못한다. 보낸 사람과 받는 사람이 짜면 보유 증명도 막지 못한다. 폐기된 보관자의 증거 재지정 기능은 없다(6.8).
- 대신 제공하는 것: 등록 시각은 블록 시각(신고 수집 일시와의 차이 표시), 등록자와 소속 기관의 서명으로 책임 소재 명확, 참관 서명이 있으면 서로 다른 두 주체가 같은 해시에 서명.
