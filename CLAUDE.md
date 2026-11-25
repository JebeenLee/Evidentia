# CLAUDE.md

Evidentia: DID 기반 디지털 증거 보관 및 인계 이력 검증 서비스 (블록체인 수업 학기 프로젝트). 전체 명세는 `SPEC.md`이고(15번 "개정 1"이 최신), 이 파일은 요약이다. 충돌하면 `SPEC.md`가 우선한다.

## 프로젝트 구조

```
contracts/Evidentia.sol    # 컨트랙트. EIP712("Evidentia", "1"). 신원은 did:ethr(ERC-1056 레지스트리)
contracts/did/             # ethr-did-registry 2.0.0 소스를 그대로 컴파일
test/Evidentia.test.js     # Hardhat 테스트 (SPEC 10번 + 개정 1)
ignition/modules/Evidentia.js  # DID 레지스트리 → Evidentia 배포
scripts/                   # 시연 준비·실행·확인. 공통 규칙은 scripts/lib/evidentia.js (web/src/lib/evidentia.js와 같이 고친다)
besu/                      # Besu QBFT 네트워크 (docker-compose, 제네시스, 시연 키, 허용 목록)
gateway/                   # 게이트웨이(ESM): DID 로그인·VP, 사건별 조회 API, RPC 방화벽 /rpc, 요청함
  routes/                  #   엔드포인트별 라우터: rpc, auth, identity, cases, messages, applications(신청·승인) (server.js는 조립만)
  lib/                     #   config, chain, session(세션·역할 확인), http(공통 미들웨어), siwe, rpc-firewall, store
web/                       # Vite + React(JS) + react-router + ethers v6 + MetaMask. 게이트웨이만 부른다
storage/                   # (선택) 기관별 저장소 서버 (DID 로그인)
tools/e2e/                 # Playwright 화면 테스트 (evidentia.mjs)
hardhat.config.js          # CommonJS (require / module.exports)
```

## 기술 스택 (바꾸지 않는다)

- Node.js 24 LTS (Homebrew `node@24`). Hardhat 2는 ^20/^22/^24만 지원. 다운그레이드 금지, 26으로 올리지 않는다
- Solidity 0.8.28, OpenZeppelin Contracts 5.x (`EIP712`, `ECDSA`), `ethr-did-registry` 2.0.0
- Hardhat 2.x + `@nomicfoundation/hardhat-toolbox` + Ignition, `evmVersion: 'cancun'`, `hardfork: 'cancun'`
- 게이트웨이·저장소: Express 5, ethers 6.17, `ethr-did-resolver` 14 + `did-resolver` 6 (게이트웨이)
- 웹: Vite 8 + React 19(JavaScript) + react-router 8 + ethers 6.17 + MetaMask. 조회는 게이트웨이 API, 지갑은 서명·트랜잭션에만. MetaMask RPC는 게이트웨이 `/rpc`
- 체인: 개발 Hardhat 로컬, 시연 Besu QBFT(체인 ID 20261), 예비 Sepolia

## 자주 쓰는 명령

```
npm install && npm run gateway:install && npm --prefix web install
npm test                                     # npx hardhat test
npm run besu:generate                        # 최초 1회: 노드 키·제네시스·시연용 키(.env) 생성
npm run besu:up | besu:down | besu:reset     # reset은 체인 데이터, chain-20261 배포 기록, gateway/data 삭제
npm run deploy:besu                          # Ignition 배포 + web/.env 반영 (그 뒤 게이트웨이를 다시 켠다)
npm run gateway                              # http://localhost:4000 (/rpc는 MetaMask용)
npm run demo:setup                           # 발급 기관 등록, demo/credentials/*.json(VC), demo/evidence/*, 요청함 전달
npm run demo:transfer | demo:check           # 시나리오 1 스크립트 / 노드 4개 이력 비교
npm run gateway:check | storage:check        # 확인 스크립트 (새 지갑으로 하므로 반복 가능)
cd web && npm run dev                        # http://localhost:5173 (ABI는 ../artifacts에서 import)
node tools/e2e/evidentia.mjs .               # 화면 전체 테스트 (새 체인 + demo:setup 뒤)
npm run storage:a | storage:b                # (선택) 기관별 저장소 서버 4001/4002
npm run besu:allowlist:on | off | check      # (선택) Besu 계정 허용 목록 (기본 꺼짐)
```

## Besu 메모

- 이미지 `hyperledger/besu:26.11.1` 고정. 기본 entrypoint는 하위 명령을 두 번 실행하므로 `operator` 명령은 `--entrypoint /opt/besu/bin/besu`로 돌린다.
- 노드 `police`(8545, 부트노드), `prosecution`(8546), `court`(8547), `forensic-lab`(8548). 고정 IP 172.28.0.11~14. RPC 포트는 127.0.0.1에만 연다.
- compose 프로젝트 이름은 `custody-besu`로 둔다 (바꾸면 기존 컨테이너·볼륨과 따로 떠서 포트가 겹친다).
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
- 한계(README에 명시): 등록 전에 조작된 증거는 걸러내지 못한다. 보낸 사람과 받는 사람이 짜면 보유 증명도 막지 못한다. 폐기된 보관자의 증거 재지정 기능은 없다(6.8). 신청·승인(15.3)은 신청한 DID만 확인하고, 현실 신원 확인은 시스템 밖에서 한다.
- 대신 제공하는 것: 등록 시각은 블록 시각(신고 수집 일시와의 차이 표시), 등록자와 소속 기관의 서명으로 책임 소재 명확, 참관 서명이 있으면 서로 다른 두 주체가 같은 해시에 서명.
