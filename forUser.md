# 사용 도구 정리

Evidentia(DID 기반 디지털 증거 보관 및 인계 이력 검증 서비스)에서 쓰는 도구, 버전, 상태를 한곳에 모은 문서다.

- 마지막 갱신: 2026-11-25
- 진행 상황: 1~7단계에 이어 개정 1(Evidentia) A~E단계까지 구현 (E: 신청·승인). 실제 MetaMask로 하는 확인만 남음

## 1. 한눈에 보기

| 영역 | 도구 | 버전 | 쓰는 곳 |
|---|---|---|---|
| 실행 환경 | Node.js (Homebrew `node@24`) | 24.22.3 | 전체 |
| 컨트랙트 | Solidity | 0.8.28 | `contracts/` |
| | OpenZeppelin Contracts (`EIP712`, `ECDSA`) | 5.6.1 | 자격·참관 서명 검증 |
| | ethr-did-registry (ERC-1056) | 2.0.0 | did:ethr 레지스트리, 소스를 그대로 컴파일 |
| 개발·테스트·배포 | Hardhat / hardhat-toolbox / Ignition | 2.29.2 / 6.1.2 / 0.15.16 | 컴파일, 테스트, 배포 |
| | ethers | 6.17.0 | 스크립트, 게이트웨이, 저장소, 웹 |
| 시연 체인 | Docker / Docker Compose | 28.0.1 / v2.33.1 | Besu 노드 4개 |
| | Hyperledger Besu (`hyperledger/besu:26.11.1`) | 26.11.1 | QBFT 합의, 체인 ID 20261 |
| 게이트웨이 | Express | 5.3.0 | `gateway/` |
| | ethr-did-resolver / did-resolver | 14.1.4 / 6.0.0 | DID 문서 해석 |
| 웹 | Vite / React / react-router | 8.3.8 / 19.3.1 / 8.5.2 | `web/` |
| | MetaMask (브라우저 확장) | - | 서명·트랜잭션. 실제 MetaMask로는 아직 확인 안 함 |
| 선택 | Express (기관별 저장소) | 5.3.0 | `storage/` |
| | Besu 계정 허용 목록 | Besu 내장 | 기본 꺼짐 |
| 테스트 도구 | Playwright (헤드리스 Chromium) | 1.65.1 | `tools/e2e/` 화면 자동 테스트 |
| 예비 체인 | Sepolia | - | 설정만 있음 |

버전은 `node_modules/<패키지>/package.json`과 `--version` 출력으로 확인한 값이다.

## 2. 영역별 설명

### 실행 환경: Node.js 24

- Hardhat 2.29.2가 지원하는 Node는 `^20`, `^22`, `^24`뿐이다. 그래서 24를 쓴다.
- Homebrew의 `node`는 26으로 올라가므로 `brew link node`는 하지 않는다. 다운그레이드도 하지 않는다.

### 컨트랙트: `Evidentia.sol` + DID 레지스트리

- **신원:** did:ethr이다. 신원(주소)과 그 신원을 움직이는 키를 DID 레지스트리(ERC-1056)가 따로 관리한다. 그래서 키를 교체하거나 위임할 수 있다.
- **자격:** 발급 기관이 EIP-712로 서명한 `Credential(id, issuer, subject, role, caseId, validFrom, validUntil)`이다. 컨트랙트가 직접 검증한다.
- **역할 강제:** 취급자만 등록·인계·수신·보고서 연결을 할 수 있다. 참관 서명은 참관인만 할 수 있다. 조회자는 체인에 쓰지 않는다.
- **컴파일 설정:** `evmVersion: "cancun"`(OpenZeppelin 5.x의 `mcopy`), `viaIR: true`(이벤트 인자가 많아서), optimizer 200.
- **에러 위치:** 에러는 `EvidentiaErrors` 라이브러리에 모았다. 이벤트 `CredentialRevoked`와 이름이 겹치기 때문이다.

### 시연 체인: Besu QBFT

- 노드는 `police`(8545, 부트노드), `prosecution`(8546), `court`(8547), `forensic-lab`(8548)다. RPC는 `127.0.0.1`에만 연다.
- 블록 주기는 2초이고, 4개 중 3개가 동의해야 블록이 만들어진다.
- 제네시스에서 Cancun까지 0으로 켰고, `mcopy` 동작을 확인했다.
- `--rpc-max-logs-range=0`(이력 조회 제한 없음), `--profile=ENTERPRISE`(min-gas-price 0).
- 이미지의 기본 entrypoint가 `operator` 명령을 두 번 실행하는 문제가 있어, 생성 스크립트는 `--entrypoint /opt/besu/bin/besu`로 우회한다.

### 게이트웨이 (`gateway/`)

- **DID 로그인:** ERC-4361 메시지에 DID와 제시할 VC id를 적어 서명한다. 서명 키가 DID의 인증 키인지 레지스트리로 확인한다.
- **조회 API:** 자격이 있는 사건만 보여준다. 운영자는 전체를 본다. 요청마다 체인을 다시 확인한다.
- **RPC 방화벽 `/rpc`:** MetaMask가 쓴다. 트랜잭션에 필요한 17개 메서드만 넘기고, 기록을 읽는 메서드는 막는다.
- **요청함:** 자격 전달, 참관 서명 요청·응답을 주고받는다.
- **신청·승인:** 자격 신청(사람 → 발급 기관)과 기관 등록 신청(기관 → 운영자)을 받고, 검토자가 수락·거절한다. 신청 내역은 게이트웨이에만 둔다.
- 개인키가 없고, 체인에 쓰지 않으며, 루트 `.env`를 읽지 않는다.

### 웹 (`web/`)

- **로그인:** MetaMask 연결 → DID 선택 → 자격 제시 → 서명. 역할에 맞는 메뉴만 열린다.
- **자격 지갑:** VC를 브라우저 `localStorage`에 DID별로 보관한다.
- **조회 경로:** 조회는 모두 게이트웨이 API로 한다. MetaMask는 서명과 트랜잭션에만 쓴다.
- **실패 표시:** 컨트랙트 에러를 "자격 없음 / 파일 변경 / 처리 불가 / 참관 서명 거부 / 권한 없음 / 네트워크 거부"로 나누고, 이유별 한국어 문구와 원인 코드를 보여준다.

### 기관별 저장소 서버 (`storage/`, 선택)

- DID로 로그인하고, 체인을 읽어 권한을 정한다. 다운로드는 현재 보관자나 인계 요청을 받은 사람 신원만 할 수 있다.
- DID 키가 바뀌면 옛 키의 세션은 바로 끝난다.

### Besu 계정 허용 목록 (선택)

- 켜면 목록 밖 계정의 트랜잭션을 노드가 거부한다.
- Besu가 목록 파일에 쓰기 권한을 요구해서(`ERROR_ALLOWLIST_PERSIST_FAIL`) 읽기 전용으로 마운트하지 않는다.

## 3. 원래 명세와 다르게 한 부분

| 항목 | 내용 | 이유 |
|---|---|---|
| 개정 1 전체 | 이름 Evidentia, did:ethr 레지스트리, W3C VC, 역할 강제, 게이트웨이, 역할별 화면 | 사용자 요청. `SPEC.md` 15번에 기록 |
| 검증자 조회 | 지갑 없는 공개 조회 → DID 로그인 + 게이트웨이를 통한 사건별 조회 | 체인을 직접 읽을 수 있으면 화면만 막는 것은 의미가 없다 |
| 노드 RPC | `0.0.0.0` → `127.0.0.1` 바인딩 | 같은 네트워크의 다른 컴퓨터가 노드에 바로 붙을 수 있었다 |
| 에러 선언 위치 | `EvidentiaErrors` 라이브러리 | 이벤트와 에러의 이름 충돌 |
| `viaIR: true` | 컴파일 설정 | "Stack too deep" 회피 |
| 요청 취소 | 자격을 요구하지 않는다 | 자격이 폐기된 보관자도 걸어 둔 요청을 거둘 수 있어야 한다 |

## 4. 확인 결과 (2026-11-25)

| 명령 | 결과 |
|---|---|
| `npm test` | 40 passing |
| `npm run gateway:check` | 76개 통과 |
| `npm run storage:check` | 18개 통과 (두 번 연속 실행도 통과) |
| `node tools/e2e/evidentia.mjs .` | 화면 16단계 통과 (신청·승인·철회·거절 포함) |
| `npm run demo:transfer` → `demo:check` | 시나리오 1 완료, 노드 4개 이력 같음 |
| `besu:allowlist:check` | 켜짐·꺼짐 모두 기대대로 |
| `scripts/probe-mcopy.js` (Besu) | MCOPY 동작, Evidentia 배포·호출 성공 |

## 5. 자주 쓰는 명령

```
npm install && npm run gateway:install && npm --prefix web install
npm test
npm run besu:reset && npm run deploy:besu     # 새 체인 + 배포
npm run gateway                               # 배포 뒤에 켠다
npm run demo:setup                            # 게이트웨이가 켜진 뒤
cd web && npm run dev                         # http://localhost:5173
```
