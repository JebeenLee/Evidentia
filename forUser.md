# 사용 도구 정리

DID 기반 디지털 증거 보관 및 인계 이력 검증 서비스에서 쓰는 도구, 버전, 상태를 한곳에 모은 문서다.
도구는 모두 `SPEC.md` 5번에 정해진 것이고, 다른 것으로 바꾼 것은 없다.

- 마지막 갱신: 2026-11-21
- 진행 상황: 1~7단계 모두 구현 (6, 7단계는 선택 기능). 실제 MetaMask로 하는 확인만 남음

## 1. 한눈에 보기

| 영역 | 도구 | 버전 | 상태 |
|---|---|---|---|
| 실행 환경 | Node.js (Homebrew `node@24`) | 24.22.3 | 사용 중 |
| | npm | 11.19.1 | 사용 중 |
| 컨트랙트 | Solidity | 0.8.28 | 사용 중 |
| | OpenZeppelin Contracts | 5.6.1 | 사용 중 |
| 개발·테스트·배포 | Hardhat | 2.29.2 | 사용 중 |
| | @nomicfoundation/hardhat-toolbox | 6.1.2 | 사용 중 |
| | Hardhat Ignition | 0.15.16 | 사용 중 |
| | ethers | 6.17.0 | 사용 중 |
| | chai / hardhat-chai-matchers | 4.5.0 / 2.1.2 | 사용 중 |
| | dotenv | 18.0.10 | 사용 중 |
| 시연 체인 | Docker / Docker Compose | 28.0.1 / v2.33.1 | 사용 중 |
| | Besu (Docker 이미지 `hyperledger/besu:26.11.1`) | 26.11.1 | 사용 중 (노드 4개) |
| 웹 | Vite | 8.3.8 | 사용 중 (`create-vite` 9.3.4의 react 템플릿) |
| | React / React DOM | 19.3.1 | 사용 중 |
| | @vitejs/plugin-react | 6.3.0 | 사용 중 |
| | ethers (웹) | 6.17.0 | 사용 중 |
| | MetaMask (브라우저 확장) | - | 화면 연결 코드는 있음, 실제 MetaMask로는 아직 확인 안 함 |
| 예비 체인 | Sepolia | - | 설정만 있음, 요청할 때만 배포 |
| 선택 | Express (기관별 저장소 서버, `storage/`) | 5.3.0 | 사용 중 (6단계) |
| | Besu 계정 허용 목록 (로컬 권한 설정) | 26.11.1 내장 | 사용 가능, 기본은 꺼짐 (7단계) |

버전은 `node_modules/<패키지>/package.json`과 각 명령의 `--version` 출력으로 확인한 실제 값이다.

## 2. 영역별 설명

### 실행 환경: Node.js 24

- 23.11.0에서 24.22.3으로 올렸다(2026-11-21). 다운그레이드는 하지 않는다.
- Hardhat 2.29.2가 지원하는 Node 버전은 `^20`, `^22`, `^24`뿐이다(`node_modules/hardhat/internal/cli/constants.js`). 23은 지원 대상이 아니라 경고가 나왔다.
- 23에서 다운그레이드 없이 갈 수 있는 지원 버전은 24뿐이다.
- 바꾼 방법: `brew upgrade node@24` → `brew unlink node` → `brew link --overwrite --force node@24`.
- 주의: Homebrew의 `node` 공식은 26으로 올라가는데, 26은 Hardhat 2가 지원하지 않는다. `brew upgrade node`를 실행해도 `node@24`가 연결돼 있으면 영향이 없지만, `brew link node`는 하지 않는다.
- 바꾼 뒤 `npx hardhat test` → 27 passing, Node 버전 경고 없음.

### 컨트랙트: Solidity 0.8.28 + OpenZeppelin 5.6.1

- 쓰는 모듈은 `EIP712`, `ECDSA`(서명 검증), `Ownable`(운영자 권한)이다.
- 컴파일 설정:
  - `evmVersion: "cancun"`: OpenZeppelin 5.x가 `mcopy`를 쓰기 때문이다.
  - `viaIR: true`: 이벤트 인자가 많아 생기는 "Stack too deep" 오류를 피하려고 켰다.
  - 최적화: `optimizer`, `runs: 200`.

### 개발·테스트·배포: Hardhat 2.x 묶음

- 설정 파일 `hardhat.config.js`는 수업 자료와 같은 CommonJS 형식이다.
- 로컬 네트워크는 `hardfork: "cancun"`이다.
- `hardhat-toolbox`에 ethers, chai-matchers, network-helpers, Ignition, verify가 들어 있다.
- 배포는 Ignition 모듈 `ignition/modules/Custody.js`로 한다.

### 시연 체인: Besu QBFT (2단계 완료)

- 이미지 `hyperledger/besu:26.11.1`을 고정했다. `latest`를 받아 `--version`으로 확인한 값이다.
- 노드와 RPC 포트:

  | 노드 | RPC 포트 | 비고 |
  |---|---|---|
  | `police` | 8545 | 부트노드 |
  | `prosecution` | 8546 | |
  | `court` | 8547 | |
  | `forensic-lab` | 8548 | |

- 체인 ID는 `20261`, 블록 주기는 2초다.
- 제네시스에서 London, Shanghai, Cancun을 0부터 켰다. Besu에서 `mcopy`가 동작하는 것을 확인해서 `evmVersion: "cancun"`을 그대로 쓴다.
- 수수료: `--profile=ENTERPRISE`가 `min-gas-price`를 0으로 둔다. 기본 수수료는 있지만 계정 잔액으로 충분해서 free gas 설정은 넣지 않았다.
- `--rpc-max-logs-range=0`으로 바꿨다. 기본값 5000블록이면 약 3시간 뒤 블록 0부터의 이력 조회가 막힌다.
- 알아 둘 점: 이미지의 기본 entrypoint가 하위 명령을 두 번 실행해서 `besu operator generate-blockchain-config`가 "Output directory already exists"로 실패한다. 생성 스크립트는 `--entrypoint /opt/besu/bin/besu`로 우회한다.

### 웹 (3~5단계 완료)

- Vite + React(JavaScript) + ethers v6로 만들었고, 탭은 운영자, 발급자, 취급자, 검증 네 개다.
- 지갑 연결은 `new ethers.BrowserProvider(window.ethereum)`이다. 네트워크가 다르면 `wallet_switchEthereumChain`을 요청하고, 그 네트워크가 없으면 `wallet_addEthereumChain`을 요청한다.
- 읽기는 모두 `web/.env`의 `VITE_RPC_URL` provider로 한다. 지갑은 서명과 트랜잭션에만 쓴다. 검증 탭은 지갑을 전혀 쓰지 않는다.
- ABI는 `../artifacts`의 Hardhat 산출물을 직접 import한다(`vite.config.js`의 `server.fs.allow`).
- 실행: `cd web && npm run dev` → http://localhost:5173
- 실패 표시(4단계): 컨트랙트 커스텀 에러를 "자격 없음 / 파일 변경 / 처리 불가 / 참관 서명 거부"로 나누고 이유별 한국어 문구를 보여준다(`web/src/lib/errors.js`).
- 검증 탭의 각 이력 줄에 "기록 당시 유효 / 현재 유효·폐기(시각)·발급자 해제(시각)"를 표시한다. 요청만 한 상태에서는 "수신 미확인"을 표시한다.
- 참관 서명과 보고서 연결(5단계): 취급자 탭에 있다. 검증 탭의 등록 줄에 "참관 서명 없음 / 같은 기관 / 다른 기관"을 표시한다.

### 기관별 저장소 서버 (6단계, 선택)

- `storage/`의 Express 5.3.0 서버다. 업체 A는 `npm run storage:a`(4001), 수사기관 B는 `npm run storage:b`(4002)로 띄운다.
- 로그인은 ERC-4361 형식의 메시지와 일회용 nonce를 쓰는 지갑 서명 방식이다.
- 다운로드는 체인을 읽어, 현재 보관자이거나 진행 중인 인계의 받는 사람일 때만 허용한다. 업로드는 현재 보관자만, 등록된 해시와 같은 파일만 받는다.
- 서버는 개인키를 두지 않고 `.env`도 읽지 않는다. 확인 명령: `npm run storage:check`

### Besu 계정 허용 목록 (7단계, 선택)

- `npm run besu:allowlist:on`으로 켜고, `besu:allowlist:off`로 끈다. 확인 명령은 `besu:allowlist:check`다.
- 켜면 목록에 없는 계정의 트랜잭션이 "Sender account not authorized to send transactions"로 거부된다.
- Besu는 허용 목록 파일에 쓰기 권한을 요구한다(`ERROR_ALLOWLIST_PERSIST_FAIL`). 그래서 읽기 전용으로 마운트하지 않는다.

## 3. 1단계에서 명세와 다르게 한 부분

| 항목 | 내용 | 이유 |
|---|---|---|
| 에러 선언 위치 | 커스텀 에러를 `CustodyErrors` 라이브러리에 모았다 | 에러 `CredentialRevoked`와 이벤트 `CredentialRevoked`의 이름이 겹쳐 한 컨트랙트에서 컴파일되지 않는다. 두 이름 모두 ABI에 그대로 남는다 |
| `viaIR: true` | 컴파일러 설정 추가 | "Stack too deep" 회피. 로직은 바뀌지 않는다 |
| 본인 폐기 저장 | 다이제스트 기준의 별도 칸에 저장한다 | `revokeOwnCredential`에는 발급자 서명이 없어 발급자를 알 수 없다. 조회 함수는 두 폐기 중 이른 시각을 돌려준다 |
| 남의 자격 폐기 (테스트 10) | 에러 없이 호출자 자신의 칸에만 기록된다 | 서명 없이는 발급자를 알 수 없다. B의 자격은 그대로 유효함을 테스트로 확인했다 |
| `TransferCancelled` 이벤트 | 자격 다이제스트가 없다 | `cancelTransfer(id)` 인자에 자격이 없다 |
| 추가한 에러 | `IssuerAlreadyRegistered`, `AlreadyRevoked`, `InvalidRecipient`, `InvalidWitnessSignature`, `WitnessIsCollector` | 중복 등록, 폐기 시각 덮어쓰기, 0 주소나 자기 자신에게 인계, 잘못된 참관 서명, 참관인이 등록자 본인인 경우를 막는다 |
| `Ownable` 사용 | owner 관리를 OpenZeppelin `Ownable`로 했다 | 명세의 "컨트랙트 owner"를 표준 모듈로 구현 |

## 4. 자주 쓰는 명령

```
npm install                 # 의존성 설치
npx hardhat compile         # 컴파일
npm test                    # 테스트 (현재 27개 통과)
npx hardhat ignition deploy ignition/modules/Custody.js --network <네트워크>
npm run besu:generate       # 최초 1회: 노드 키, 제네시스, 시연용 키 생성
npm run besu:up             # Besu 노드 4개 시작
npm run besu:down           # 중지 (데이터 유지)
npm run besu:reset          # 체인 초기화 (배포 기록도 삭제)
npm run deploy:besu         # 배포 + web/.env 반영
npm run demo:setup          # 발급자 등록, 자격 JSON, 가상 증거 파일
npm run demo:transfer       # 시나리오 1(정상 인계) 스크립트 실행
npm run demo:check          # 노드 4개의 이력 비교
npm run storage:a / storage:b   # (선택) 저장소 서버, 확인은 storage:check
npm run besu:allowlist:on / off # (선택) 계정 허용 목록
```

리허설 순서: `besu:reset` → `deploy:besu` → `demo:setup` → (`demo:transfer` 또는 웹 시연).
웹: `cd web && npm install && npm run dev`
