# Evidentia: DID 기반 디지털 증거 보관 및 인계 이력 검증 서비스

민간 포렌식 업체 등이 디지털 증거를 확보하고 넘기는 과정을 블록체인에 기록한다. 넘겨받는 쪽은 세 가지를 검증할 수 있다.

- 파일 해시
- 인계 이력
- 각 기록 당시 다룬 사람의 자격(DID와 기관이 발급한 VC)

이 서비스는 기존 증거 관리 절차를 **보완하는 검증 수단**이다. 법적 증거능력을 주장하지 않는다. 보여주는 것은 두 가지다.

- 등록한 뒤에 파일이 바뀌지 않았다.
- 누가 언제 증거를 다뤘다.

블록체인 수업 학기 프로젝트다. 동작 순서는 [`flow.md`](flow.md)에 정리했다.

> **진행 상황:** 신청·승인, 기관 재등록까지 구현했다.
> - 웹 화면은 MetaMask 대신 테스트용 지갑을 넣은 브라우저 자동화(`tools/e2e/evidentia.mjs`)로 확인했다.
> - **실제 MetaMask로는 아직 확인하지 않았다.**

## 구성

```
contracts/Evidentia.sol      컨트랙트: 발급 기관, 자격(VC) 검증, 역할 강제, 등록, 인계(보유 증명), 폐기, 보고서 연결
contracts/did/               did:ethr 레지스트리(ERC-1056, npm ethr-did-registry 2.0.0 소스)
contracts/probe/             Besu의 MCOPY(Cancun) 지원 확인용
test/Evidentia.test.js       Hardhat 테스트
ignition/modules/Evidentia.js  배포 모듈 (DID 레지스트리 → Evidentia)
scripts/                     시연 준비·실행·확인 스크립트, 공통 도우미(lib/evidentia.js)
besu/                        Besu QBFT 네트워크 (docker-compose, 제네시스, 생성 스크립트, 허용 목록)
gateway/                     게이트웨이: DID 로그인, 사건별 조회 API, RPC 방화벽, 요청함, 신청·승인
web/                         웹 화면 (Vite + React + react-router + ethers v6)
storage/                     (선택) 기관별 파일 저장소 서버
tools/e2e/                   웹 화면 자동 테스트 (Playwright)
```

## 구조 한눈에

```
브라우저(웹 화면, MetaMask) ──조회 API──▶ 게이트웨이 :4000 ──▶ Besu 노드 (기관 내부망, 127.0.0.1:8545~8548)
             └──트랜잭션(MetaMask)──▶ 게이트웨이 /rpc (RPC 방화벽) ─┘        노드 4개 QBFT, 체인 ID 20261
기관 저장소 :4001/:4002 ──권한 확인용 조회──▶ Besu 노드
```

- **신원:** 신원은 `did:ethr:0x4f25:<주소>`이고, 신원을 움직이는 키는 DID 레지스트리가 정한다. 그래서 키를 바꿔도 신원과 기록은 유지된다.
- **자격:** 발급 기관이 EIP-712로 서명한 W3C VC다. 체인에 올리지 않고, 기록할 때마다 함께 제출한다. 컨트랙트가 기관, 서명 키, 소유자, 사건, 역할, 기간, 폐기를 확인한다.
- **조회:** 게이트웨이만 할 수 있다. 자격이 있는 사건만 보인다.

## 실행 순서

필요한 것: Node.js 24, Docker Desktop(Compose v2 포함). 브라우저 시연에는 MetaMask가 필요하다.

**빠른 시작** (저장소를 새로 받은 컴퓨터에서 아래 순서대로 끝까지 실행되는 것을 확인했다)

```
git clone https://github.com/JebeenLee/Evidentia.git && cd Evidentia
npm install && npm run gateway:install && npm --prefix web install
npm test                     # 42 passing (Docker 없이 됨)
npm run besu:generate        # 처음 한 번: 노드 키·제네시스·시연 계정(.env)
npm run besu:up              # Besu 노드 4개 (약 80초)
npm run deploy:besu          # 컨트랙트 배포 + web/.env
npm run gateway              # 터미널 1 (계속 켜 둔다)
npm run demo:setup           # 터미널 2: 발급 기관 등록, 시연 자격·증거 파일
cd web && npm run dev        # 터미널 2: http://localhost:5173
```

그다음 MetaMask 설정은 아래 8번을 따른다. 각 단계의 설명은 1~8번에 있다.

### 1. 설치

```
npm install                  # 컨트랙트, 테스트, 스크립트
npm run gateway:install      # 게이트웨이
npm --prefix web install     # 웹
npm run storage:install      # (선택) 저장소 서버
```

- `npm warn install-scripts ... keccak, secp256k1` 경고가 나와도 된다. 네이티브 빌드를 건너뛰어도 JavaScript 구현으로 동작한다(테스트로 확인).
- **(선택) 화면 자동 테스트**(`tools/e2e/evidentia.mjs`)를 돌릴 때만 아래를 설치한다. 테스트용 Chromium(수백 MB)을 받는다. 서비스와 시연에는 필요 없다(시연은 평소 쓰는 Chrome + MetaMask).
  ```
  npm --prefix tools/e2e install
  npx --prefix tools/e2e playwright install chromium
  ```

### 2. 테스트

```
npm test        # 42 passing
```

### 3. Besu 띄우기

처음 한 번만 노드 키, 제네시스, 시연용 계정을 만든다.

```
npm run besu:generate
```

- 루트 `.env`에 시연용 개인키(`DEMO_*_KEY`, 7개)가 없으면 새로 만들어 넣는다. 키는 화면에 출력하지 않는다.
  - 조회자(`DEMO_VIEWER_KEY`)는 트랜잭션을 보내지 않으므로 제네시스 잔액을 받지 않는다.
- `besu/nodes/<노드>/key`(검증자 키), `besu/genesis.json`, `besu/.env`(부트노드 주소)가 생긴다.
- 이미 만든 상태에서 다시 실행하면 거부한다.
  - `node besu/generate.js --force`로 덮어쓸 수 있다.
  - 그러면 노드 키와 제네시스가 바뀌므로 `npm run besu:reset`도 함께 해야 한다.

```
npm run besu:up      # 노드 4개 시작, 서로 연결되고 블록이 올라갈 때까지 기다림(약 80초)
npm run besu:down    # 중지 (체인 데이터는 유지)
npm run besu:reset   # 체인 데이터, 배포 기록, 게이트웨이 요청함을 지우고 다시 시작
```

### 4. 배포

```
npm run deploy:besu
```

- Ignition으로 DID 레지스트리와 `Evidentia`를 배포한다. 배포 계정은 운영자 키(`DEMO_OPERATOR_KEY`)이고, 운영자 신원도 이 키의 DID가 된다.
- 주소를 `web/.env`에 반영한다: `VITE_GATEWAY_URL`, `VITE_CHAIN_ID`, `VITE_EVIDENTIA_ADDRESS`, `VITE_DID_REGISTRY_ADDRESS`.
  - 반영하는 스크립트는 `scripts/sync-web-env.js`다.
  - 주소 기록은 `ignition/deployments/chain-20261/deployed_addresses.json`에 있다.
- `besu:reset` 뒤에는 반드시 다시 배포한다. **게이트웨이는 시작할 때 주소를 읽으므로, 배포한 뒤에 (다시) 켠다.**

### 5. 게이트웨이 실행

```
npm run gateway      # http://localhost:4000  (MetaMask RPC: http://localhost:4000/rpc)
```

- 서버에는 개인키가 없고 루트 `.env`도 읽지 않는다. 노드 RPC(`NODE_RPC_URL`, 기본 `http://127.0.0.1:8545`)에 읽기로만 붙는다.
- 요청함 데이터는 `gateway/data/store.json`에 저장된다. 커밋하지 않는다.

### 6. 시연 준비

게이트웨이가 켜진 뒤에 실행한다. 여러 번 실행해도 된다.

```
npm run demo:setup
```

- **발급 기관 두 곳을 등록한다.**
  - 포렌식 업체 A: 취급자·참관인 자격 발급 가능
  - 수사기관 B: 취급자·참관인·조회자 자격 발급 가능
- **W3C VC를 `demo/credentials/`에 만들고, 게이트웨이가 켜져 있으면 각 소유자의 요청함으로도 보낸다.** 분석가 자격은 요청함으로 보내지 않는다. 시연에서 분석가가 화면으로 신청하고 기관 A가 수락해 받는다.

  | 파일 | 소유자 | 역할 | 발급 기관 |
  |---|---|---|---|
  | `handler-a.json` | 업체 A의 분석가 (스크립트 시연·비상용, 요청함으로는 보내지 않음) | 취급자 | 업체 A |
  | `handler-a-reissued.json` | 업체 A의 분석가 (폐기 뒤 재발급용, 요청함으로는 보내지 않음) | 취급자 | 업체 A |
  | `handler-b.json` | 수사기관 B의 담당자 | 취급자 | 수사기관 B |
  | `witness.json` | 피해 기업 담당자 | 참관인 | 수사기관 B |
  | `viewer.json` | 검찰 담당 검사 | 조회자 | 수사기관 B |

- **가상 증거 파일을 만든다:** `demo/evidence/disk-image.img`, 한 바이트를 바꾼 `disk-image-tampered.img`, 보고서 `analysis-report.txt`.
- 사건 이름은 기본 `사건-2026-001`이고, `DEMO_CASE=다른이름 npm run demo:setup`으로 바꿀 수 있다.
- 마지막에 시연 계정마다 DID를 출력한다.

### 7. 웹 실행

```
cd web && npm run dev        # http://localhost:5173
```

- 웹은 게이트웨이만 부른다. 노드 RPC를 직접 부르지 않는다.
- ABI는 Hardhat 산출물(`artifacts/`)에서 가져온다. 컨트랙트를 바꿨다면 루트에서 `npx hardhat compile`을 먼저 한다.
- 증거 파일은 브라우저 안에서만 SHA-256을 계산하고 어디로도 보내지 않는다.

### 8. MetaMask 설정

**네트워크** (네트워크 추가 → 직접 추가. 로그인할 때 화면이 추가를 요청하기도 한다)

| 항목 | 값 |
|---|---|
| 네트워크 이름 | Evidentia (Besu) |
| RPC URL | `http://localhost:4000/rpc` (게이트웨이의 RPC 방화벽) |
| 체인 ID | `20261` |
| 통화 기호 | `ETH` |

- 공개 체인 목록에서 체인 ID 20261을 다른 체인("MACos Chain")이 쓰고 있어서, MetaMask가 이름·기호 경고를 띄운다. RPC가 로컬이므로 그대로 저장하면 된다.
- 예전에 `http://127.0.0.1:8545`로 추가해 두었다면 RPC URL을 위 값으로 바꾼다. 노드를 직접 부르면 방화벽을 거치지 않는다.

**계정 가져오기** (계정 추가 → 개인 키 가져오기): 루트 `.env`의 `DEMO_*_KEY`를 붙여 넣는다.

| 키 | 역할 |
|---|---|
| `DEMO_OPERATOR_KEY` | 운영자 (수사기관) |
| `DEMO_ISSUER_A_KEY` | 발급 기관: 포렌식 업체 A |
| `DEMO_ISSUER_B_KEY` | 발급 기관: 수사기관 B |
| `DEMO_HANDLER_A_KEY` | 취급자: 업체 A의 분석가 |
| `DEMO_HANDLER_B_KEY` | 취급자: 수사기관 B의 담당자 |
| `DEMO_WITNESS_KEY` | 참관인: 피해 기업 담당자 |
| `DEMO_VIEWER_KEY` | 조회자: 검찰 담당 검사 (잔액 없음, 로그인·조회만) |

- `besu:reset`을 하면 체인이 처음부터 다시 시작한다. 각 계정에서 "설정 → 고급 → 활동 탭 데이터 지우기"를 해야 nonce가 맞는다.
- 시연용 키는 따로 만든 MetaMask 프로필에 넣는 것을 권한다.
- **계정 바꾸기:** MetaMask에서 계정만 바꾸면 된다. 그 계정으로 이 탭에서 로그인한 적이 있으면 서명 없이 바로 넘어가고, 처음이면 로그인 화면에서 서명 한 번만 하면 된다. 처음 "MetaMask 연결" 때 시연 계정을 모두 이 사이트에 연결해 두거나, 로그인 화면의 "이 사이트에 연결할 계정 고르기"로 더한다.

> ⚠️ **시연용 키 경고.** `.env`의 `DEMO_*_KEY`와 `besu/nodes/*/key`는 이 시연 네트워크 전용이다.
> - 로컬 파일에 평문으로 있으므로 **공개 네트워크(메인넷, Sepolia 등)에서 절대 쓰지 말고**, 이 주소로 실제 자산을 받지 마라.
> - `.env`와 `besu/nodes/`는 `.gitignore`로 커밋에서 빠져 있다.

## 역할과 화면

로그인 순서:
1. MetaMask로 키를 연결한다.
2. DID를 고른다.
3. 지갑에서 제시할 자격(VC)을 고르고 한 번 서명한다.

게이트웨이가 체인에서 확인한 역할로만 메뉴가 열린다.

| 역할 | 정하는 방법 | 화면 |
|---|---|---|
| 운영자 | 컨트랙트의 운영자 신원 | 발급 기관 관리(기관 등록 신청 검토·거절, 등록, 기관별 허용 역할, 해제, 해제된 기관 재등록), 모든 사건 조회 |
| 발급 기관 | 운영자가 등록한 활성 기관 | 자격 신청 검토·거절, 자격 발급(받을 사람 DID 확인 → EIP-712 서명 → 요청함으로 전달), 발급 내역과 폐기 |
| 취급자 | 유효한 취급자 VC | 증거 등록(참관 요청 포함), 보관·인계, 인계 요청·취소·수신 확인·보고서 연결 |
| 참관인 | 유효한 참관인 VC | 참관 요청 확인 → 서명 또는 거절 |
| 조회자 | 유효한 조회자 VC | 사건·증거 조회, 파일 대조, 이력 |
| 모두 | | 대시보드, 내 DID와 자격(DID 문서, 자격 지갑, 본인 폐기, 키 교체, 위임 키), 요청함, 자격·기관 신청 |

- 화면이 메뉴를 숨기는 것은 편의 기능이다. 실제 제한은 두 곳에서 한다.
  - **쓰기:** 컨트랙트가 역할과 자격을 강제한다.
  - **조회:** 게이트웨이가 사건별로 제한한다.
- 자격이 폐기되거나 만료되면, 같은 세션에서도 다음 요청부터 역할이 빠진다. DID 키가 바뀌어도 바로 반영된다.
- 화면은 로그인 정보를 10초마다, 신청 목록을 5초마다 다시 불러온다. 기관 등록·해제, 신청의 승인·거절이 새로 고침 없이 보인다.

## 신청과 승인

처음 들어오는 사람과 기관은 역할 없이 DID로 로그인해 "자격·기관 신청" 화면에서 신청한다.

| 신청 | 누가 → 누구에게 | 수락하면 |
|---|---|---|
| 자격 신청 | 사람 → 발급 기관 (기관에 허용된 역할만) | 발급 기관의 "자격 발급" 화면에 신청 내용(신청자 DID, 역할, 사건)이 채워진다. 서명해 보내면 게이트웨이가 VC가 신청과 같은지 확인하고, 요청함으로 전달한 뒤 신청을 승인으로 닫는다 |
| 기관 등록 신청 | 기관 → 운영자 | 운영자의 "발급 기관 관리" 화면에 신청 내용이 채워진다. 역할을 조정해 `registerIssuer`를 실행한다. 체인에 등록되면 승인이 되고, 그 기관의 세션에 바로 발급 기관 메뉴가 열린다 |

- 거절할 때는 사유를 적고, 신청자가 사유를 본다. 신청자는 대기 중인 신청을 철회할 수 있다.
- **해제된 기관의 재등록:** 해제된 기관도 다시 기관 등록 신청을 낼 수 있고, 운영자는 "다시 등록"으로 `registerIssuer`를 다시 실행한다. 이때 재등록 시각이 체인에 남고, **효력 시작이 재등록 시각보다 앞선 자격은 무효**다(`CredentialBeforeReinstatement`). 해제 전에 발급한 자격이 재등록으로 되살아나지 않게 하려는 것이라, 소속원은 자격을 새로 받아야 한다.
- 같은 내용으로 대기 중인 신청은 다시 낼 수 없다. DID 하나당 대기 신청은 5개까지다.
- 신청 내역(사유, 연락처)은 게이트웨이에만 두고 체인에 올리지 않는다. 체인에는 결과(기관 등록, VC 사용 기록)만 남는다.
- **현실 신원 확인은 시스템 밖에서 한다.** 신청한 DID가 실제로 그 사람이나 기관인지는 운영자와 발급 기관이 서류나 연락으로 확인해야 한다. 시스템은 신청한 DID만 확인한다.

## DID와 자격

- **DID:** `did:ethr:0x4f25:<주소>`. 해석은 `ethr-did-resolver`가 한다. 화면의 "내 DID와 자격"에 DID 문서가 나온다.
- **키 교체:** "내 DID와 자격 → 키 관리"에서 한다(레지스트리 `changeOwner`).
  - 바꾸는 즉시 옛 키로는 아무것도 할 수 없다.
  - 새 키로 "다른 DID로 로그인"에 같은 DID를 넣으면, 같은 자격과 보관 중인 증거를 그대로 쓴다.
- **위임 키:** 기간을 정해 추가한다.
  - `sigAuth`: 트랜잭션과 로그인을 할 수 있다.
  - `veriKey`: 자격·참관 서명만 할 수 있다.
- **발급 기관이 키를 바꾸면** 옛 키로 서명한 자격은 무효가 된다. 옛 키를 `veriKey`로 위임해 두면 유지된다. 이력 화면에는 그 자격으로 남긴 기록마다 "지금: 서명 무효 (발급 기관 키 교체·위임 만료)"로 나온다.
- **VC 형식:** W3C VC 데이터 모델 2.0 모양이다.
  - `proof.type`은 `EvidentiaEip712Signature`다. 서명 대상은 컨트랙트가 직접 검증하는 `Credential(id, issuer, subject, role, caseId, validFrom, validUntil)`이다.
  - 기관 이름과 사건 이름은 서명 대상이 아니다. 기관 이름은 체인에서 다시 확인하고, 사건 이름은 해시해서 `caseId`와 비교한다.
- **자격 고유 번호:** 자격마다 고유 번호가 있어서, 폐기한 뒤 같은 내용으로 재발급하면 별개의 자격이 된다.

## 게이트웨이

| 기능 | 내용 |
|---|---|
| DID 로그인 | ERC-4361 메시지의 `Resources`에 DID와 제시하는 자격 id를 적고 서명한다(VP의 소유자 서명). 서명 키가 그 DID의 인증 키(소유 키 또는 `sigAuth`)인지 레지스트리로 확인한다. nonce는 한 번만 쓴다 |
| 조회 API | `/api/cases`, `/api/cases/:caseId/evidence`, `/api/evidence/:id`, `/api/my-evidence`, `/api/issuers`, `/api/resolve/:did`. 자격이 있는 사건만 보인다(운영자는 전체). 권한이 없으면 증거가 있는지도 알려주지 않는다(404) |
| RPC 방화벽 | `/rpc`. 트랜잭션 전송에 필요한 17개 메서드만 노드로 넘긴다. `eth_getLogs`, `eth_call`, `eth_getStorageAt`, 디버그·필터 메서드 등은 거부한다. 블록 조회 결과에서는 트랜잭션 목록을 지운다. 가스 추정과 트랜잭션 전송은 받는 주소가 Evidentia나 DID 레지스트리일 때만 넘기고, 계약 생성은 거부한다(생성 코드로 상태를 읽어 내는 우회를 막기 위해) |
| 요청함 | 기관이 보낸 자격 전달, 참관 서명 요청·응답·거절. 보낸 사람과 받는 사람만 본다. 자격은 체인에서 유효해야 보낼 수 있고, 참관 응답은 서명 키가 참관인 DID의 키여야 한다 |
| 신청 | `/api/applications`. 자격 신청(→ 발급 기관), 기관 등록 신청(→ 운영자, 해제된 기관의 재신청 포함), 거절·철회. 신청자와 검토자만 본다. 기관 신청의 승인 여부는 체인에서 확인한다(신청한 뒤에 등록·재등록되어 지금 활성이면 승인) |
| 블록체인 기록 확인 | `/api/evidence/:id/verify`. 증거 화면 맨 아래와 왼쪽 메뉴 "블록체인 기록 확인" 화면(증거 ID·거래 해시·사건 ID·사건 이름, 또는 파일 + 사건 이름으로 찾기. 사건으로 찾으면 그 사건의 증거마다 비교). 거래 해시는 `/api/tx/:hash`로 증거 ID를 찾는다. 게이트웨이가 기관 노드 4개(`NODE_RPCS`)에 각각 그 증거의 기록(이벤트·블록 번호·거래 해시·블록 해시)과 현재 보관자를 묻고 비교한다. 다르거나 응답 없는 노드를 표시한다. 권한은 증거 조회와 같다 |
| 이력의 지금 상태 | 이벤트에는 자격 다이제스트만 있으므로, 기록을 남긴 트랜잭션의 입력에서 자격과 서명을 꺼내 `checkCredential`로 다시 확인한다. 폐기, 기관 해제, 만료, 역할 변경, 재등록 전 자격, 발급 기관의 키 교체가 모두 반영된다 |
| 기타 | `/api`는 웹 출처(`WEB_ORIGINS`, 기본 `localhost:5173`)에서만 부를 수 있다. 요청 횟수 제한이 있다 |

확인: `npm run gateway:check` (게이트웨이와 Besu가 떠 있어야 함). 새 지갑을 만들어 확인하므로 여러 번 돌려도 된다. 98개 항목이다.

## Besu 네트워크

| 항목 | 값 |
|---|---|
| 클라이언트 | Hyperledger Besu `26.11.1` (Docker 이미지 `hyperledger/besu:26.11.1`) |
| 합의 | QBFT, 검증자 4개, 블록 주기 2초. 4개 중 3개가 동의해야 블록이 만들어진다 |
| 체인 ID | `20261` |
| 노드 | `police`(부트노드), `prosecution`, `court`, `forensic-lab`. 고정 IP 172.28.0.11~14 |
| 노드 RPC | `127.0.0.1`의 8545~8548에만 연다(기관 내부망 전용이라는 가정). 외부는 게이트웨이를 쓴다 |
| EVM | 제네시스에서 London, Shanghai, Cancun을 0부터 켠다. `mcopy` 동작 확인: `npx hardhat run scripts/probe-mcopy.js --network besu` |
| 수수료 | 계정에 잔액을 주는 방식. `--profile=ENTERPRISE`가 `min-gas-price`를 0으로 둔다 |
| 로그 조회 범위 | `--rpc-max-logs-range=0`(제한 없음) |

**확인 방법**

```
npm run demo:check                                       # 노드 4개의 이력이 같은지 비교
docker compose -f besu/docker-compose.yml stop police    # 노드 하나 중지
node scripts/check-history.js 8546 8547 8548
docker compose -f besu/docker-compose.yml start police
```

Besu의 프라이버시 기능(Tessera)과 온체인 권한 관리는 쓰지 않는다.

## 시연 시나리오

준비:

```
npm run besu:reset && npm run deploy:besu
npm run gateway            # 다른 터미널
npm run demo:setup
cd web && npm run dev      # 다른 터미널
```

**한 번에 이어서 하는 순서.** 이 순서는 `tools/e2e/evidentia.mjs`가 그대로 수행하고 통과했다.

1. **운영자:** 발급 기관 관리에서 두 기관을 확인한다.
2. **분석가 → 발급 기관 A: 자격 신청**
   - 분석가가 자격 없이 로그인하면 "역할 없음"이고 증거 등록 화면이 막힌다.
   - "자격·기관 신청"에서 포렌식 업체 A, 취급자, 사건 이름, 이름·소속, 사유를 적어 신청한다. 내 신청 내역에 "대기"가 보인다.
   - 발급 기관 A로 로그인하면 대시보드에 "검토할 신청 1건"이 보인다. 자격 발급 화면에서 "검토 및 발급"을 누르면 신청 내용이 채워지고, 서명해 보내면 신청이 "승인"이 된다.
3. **분석가:** 요청함에서 자격을 "내 지갑에 담기"하고 로그아웃 → 다시 로그인하면 취급자 메뉴가 열린다.
4. **분석가 → 참관인:**
   - 분석가가 증거 등록에서 `disk-image.img`, 수집 도구·대상을 넣고 참관인 DID로 참관 서명을 요청한다.
   - 참관인은 요청함의 자격을 담고 다시 로그인한 뒤, "참관 서명"에서 서명한다.
5. **분석가:** "서명 도착"을 확인하고 등록한다. 증거 화면에서 받을 사람에 담당자 B의 DID를 넣고 원본을 다시 골라 인계를 요청한다.
6. **[시나리오 2] 수신 미확인 (조회자):**
   - 조회자(검사)가 자격을 담고 로그인해 사건 → 증거를 연다.
   - 현재 보관자는 분석가 그대로이고 "수신 미확인"이 나온다.
7. **[시나리오 4] 파일 변경:**
   - 조회자 화면에서 `disk-image-tampered.img`를 대조하면 "해시 불일치"가 나온다.
   - 담당자 B가 그 파일로 수신 확인하면 "파일 변경 · 보유 증명 불일치 (PossessionProofMismatch)"로 거부된다.
8. **[시나리오 1] 정상 인계:**
   - 담당자 B가 원본으로 수신 확인하면 "수신 확인 완료"가 나오고 보관자가 된다.
   - 이어서 `analysis-report.txt`로 보고서를 연결한다.
9. **[시나리오 3] 자격 폐기:**
   - 발급 기관 A가 발급 내역에서 분석가의 자격을 폐기한다.
   - 이력의 등록·인계 요청 줄이 "기록 당시 유효 · 지금 폐기(시각)"로 바뀐다.
   - 분석가의 세션에서 취급자 역할이 빠져, 인계 같은 작업 버튼이 막힌다.
   - 재발급 자격(`handler-a-reissued.json`)을 지갑에 불러와 다시 로그인하면 다시 쓸 수 있다.
10. **외부인:** 아무 자격 없는 DID로 증거 주소에 직접 들어가면 "증거가 없거나 볼 권한이 없습니다"가 나온다.
11. **신규 기관 (선택):** 새 계정으로 로그인해 "기관 등록 신청"을 보낸다. 운영자가 발급 기관 관리에서 사유를 적어 거절하거나, "검토 및 등록"으로 역할을 조정해 등록한다. 등록되면 그 기관 화면을 새로 고치기만 해도 "자격 발급" 메뉴가 열린다.

**스크립트로 할 때:** `npm run demo:transfer` → `npm run demo:check`. 새 체인에서 `demo:setup` 뒤에 한 번 실행한다. 같은 증거를 쓰므로 화면 시연과 같은 체인에서 섞지 않는다.

### 실패 표시

| 분류 | 원인 코드 예 | 언제 |
|---|---|---|
| 자격 없음 | `NotRegisteredIssuer`, `InvalidCredentialSignature`, `RoleNotPermittedForIssuer`, `CredentialNotYetValid`, `CredentialExpired`, `CredentialRevoked`, `NotCredentialHolder`, `WrongCase`, `WrongRole` | 기관이 해제됨, 위조 서명, 기관이 발급할 수 없는 역할, 기간 밖, 폐기, 남의 자격, 다른 사건, 다른 역할 |
| 파일 변경 | `PossessionProofMismatch` | 받은 파일이 등록된 파일과 다름 |
| 처리 불가 | `NotCustodian`, `TransferPending`, `NotRecipient`, `AlreadyRegistered`, `AcquiredInFuture` 등 | 보관자가 아님, 이미 요청 중, 받을 사람이 아님, 이미 등록됨, 미래의 수집 일시 |
| 참관 서명 거부 | `InvalidWitnessSignature`, `WitnessIsCollector` | 참관인 DID의 서명이 아님, 등록자 본인 또는 등록자의 키 |
| 권한 없음 | `NotOperator`, `NotIssuerController`, `bad_actor` | 운영자·발급 기관·DID의 키가 아님 |
| 네트워크 거부 | (노드·게이트웨이 메시지) | 허용 목록 밖 계정, RPC 방화벽이 막은 요청 |

화면은 자격이 없는 작업의 버튼을 미리 막는다. 그래서 화면에서는 주로 "유효한 자격이 없습니다" 안내가 나온다. 위 원인 코드는 체인이 거부했을 때 함께 표시된다.

## (선택) 기관별 저장소 서버

원본 파일은 각 기관이 자기 저장소에 둔다는 가정이다. 한 컴퓨터에서 포트만 달리한 두 인스턴스가 두 기관을 맡는다.

```
npm run storage:a            # 포렌식 업체 A 저장소 http://localhost:4001
npm run storage:b            # 수사기관 B 저장소   http://localhost:4002
npm run storage:check        # 접근 제어 확인 (새 지갑·새 파일로 하므로 여러 번 돌려도 된다)
```

- **로그인:** DID 로그인(ERC-4361, 일회용 nonce)이다. `Resources`에 DID를 적으면 그 DID로, 없으면 서명 키의 DID로 로그인한다. 키가 그 DID의 인증 키인지 체인에서 확인한다.
- **업로드:** 현재 보관자 신원만 할 수 있고, 등록된 해시와 같은 파일만 받는다.
- **다운로드:** 현재 보관자이거나 진행 중인 인계 요청의 받는 사람인 신원만 할 수 있다. 요청이 없는 다운로드는 403이다.
- **키 교체:** DID 키가 바뀌면 옛 키의 세션은 바로 끝난다.
- **키:** 서버는 체인을 읽기만 하고 개인키가 없다.
- **CLI 사용 예:** `node storage/client.js http://localhost:4002 DEMO_HANDLER_B_KEY download <증거 id> 받은파일.img`. 다른 DID로 로그인하려면 `DID_FOR=did:ethr:…`를 붙인다.

## (선택) Besu 계정 허용 목록

```
npm run besu:allowlist:on     # .env의 잔액 있는 시연 계정 6개로 목록을 만들고 켠다
npm run besu:allowlist:check  # 목록 밖 계정(잔액 있음)의 송금·컨트랙트 트랜잭션이 거부되는지
npm run besu:allowlist:off
```

- 켜면 목록 밖 계정의 트랜잭션은 "Sender account not authorized to send transactions"로 거부된다. 게이트웨이를 거쳐도 노드가 거부한다.
- `besu:up`, `besu:reset`은 꺼진 상태로 띄운다.

## 확인 명령 모음

| 명령 | 확인하는 것 | 결과 |
|---|---|---|
| `npm test` | 컨트랙트 (명세 1~17번, 역할 강제, DID 키 교체·위임, VC 변환, 기관 재등록) | 42 passing |
| `npm run gateway:check` | 게이트웨이 (RPC 방화벽과 우회 시도, DID 로그인, 사건별 조회, 요청함, 신청·승인, 키 교체, 기관 재등록, 이력의 지금 상태, 노드 간 기록 확인, 거래 해시로 찾기) | 98개 통과 |
| `npm run storage:check` | 저장소 접근 제어, DID 로그인, 키 교체 | 18개 통과 |
| `node tools/e2e/evidentia.mjs .` | 웹 화면 전체 (새 체인 → `demo:setup` 뒤, 웹 5173·게이트웨이 실행 중) | 18단계 통과 (신청·승인·철회·거절, 자동 갱신, 기관 재등록, 발급 기관 키 교체 표시 포함) |
| `npm run demo:transfer` / `demo:check` | 스크립트 시나리오 1, 노드 4개 이력 비교 | 통과 |
| `npm run besu:allowlist:check` | 허용 목록 | 켜짐·꺼짐 모두 통과 |

## CI (GitHub Actions)

`.github/workflows/ci.yml`이 푸시와 풀 리퀘스트마다 돌린다.

| 작업 | 내용 |
|---|---|
| 컨트랙트 테스트 | `npm ci` → `npx hardhat test` |
| 웹 린트·빌드 | 컨트랙트 컴파일(웹이 ABI를 가져옴) → `web`에서 `npm run lint`, `npm run build` |
| 서버 문법 검사 | 게이트웨이·저장소 서버 `npm ci` → `node --check` |

Besu가 필요한 확인(`gateway:check`, `storage:check`, 화면 테스트)은 CI에서 돌리지 않는다. 로컬에서 새 체인을 띄워 확인한다.

## 공개 시연 (Vercel + ngrok)

웹은 Vercel에, 노드 4개와 게이트웨이는 이 컴퓨터에 두고 게이트웨이만 ngrok 고정 주소로 연다. 노드 RPC는 그대로 `127.0.0.1`에만 열려 있다. **공개 주소는 이 컴퓨터에서 `npm run public`이 켜져 있을 때만 동작한다.**

```
브라우저 → 웹 (Vercel, 정적 파일)
        → /api, /auth, MetaMask RPC → https://<ngrok 고정 주소> → 게이트웨이(4000) → Besu 노드 4개 (127.0.0.1)
```

**Vercel (처음 1번):** GitHub 저장소를 가져온 뒤 아래처럼 설정한다. 이후에는 푸시할 때마다 다시 배포된다.

| 항목 | 값 |
|---|---|
| Framework Preset | Other |
| Root Directory | `./` (웹이 `../artifacts`의 ABI를 가져오므로 루트에서 빌드) |
| Install Command | `npm ci && npm ci --prefix web` |
| Build Command | `npx hardhat compile && npm --prefix web run build` |
| Output Directory | `web/dist` |
| 환경 변수 | `VITE_GATEWAY_URL`(ngrok 고정 주소), `VITE_CHAIN_ID=20261`, `VITE_EVIDENTIA_ADDRESS`, `VITE_DID_REGISTRY_ADDRESS` (`web/.env`의 값) |

컨트랙트 주소는 같은 배포 계정으로 새 체인에 배포하면 매번 같게 나온다. 그래서 `besu:reset` 뒤에도 Vercel을 다시 배포할 필요가 없다.

**ngrok (처음 1번):** `brew install ngrok` → `ngrok config add-authtoken <토큰>`. 무료 계정의 고정 도메인은 dashboard.ngrok.com/domains 에 있다. 루트 `.env`에 적는다.

```
PUBLIC_GATEWAY_URL=https://<ngrok 고정 주소>
PUBLIC_WEB_URL=https://<vercel 주소>
```

**켜기:**

```
npm run besu:up
npm run public      # 게이트웨이(공개 주소·허용 출처 설정) + ngrok 터널. Ctrl+C로 둘 다 끈다
```

- 사용자는 MetaMask 네트워크 RPC를 `https://<ngrok 고정 주소>/rpc`, 체인 ID `20261`로 둔다.
- ngrok 무료 터널은 브라우저 GET 요청에 경고 페이지를 끼운다. 웹은 요청마다 `ngrok-skip-browser-warning` 헤더를 보내 건너뛰고, 게이트웨이 CORS가 이 헤더를 허용한다.
- MetaMask가 새 `vercel.app` 주소를 피싱 의심으로 경고할 수 있다. 새로 생긴 무료 호스팅 주소라서 뜨는 경고다. 거래는 게이트웨이 방화벽이 Evidentia와 DID 레지스트리로만 보낸다.
- 배포 주소로 화면 테스트: `WEB_URL=https://<vercel 주소>/ GATEWAY_URL=https://<ngrok 고정 주소> node tools/e2e/evidentia.mjs .` (`npm run public`이 켜진 상태, 새 체인 + `demo:setup` 뒤)

## 주장의 범위와 한계

이 서비스가 보여주는 것은 "등록한 뒤에 파일이 바뀌지 않았다"와 "누가 언제 다뤘는가"뿐이다. 기존 절차를 대신하지 않고 보완한다.

- **등록하기 전에 조작된 증거는 걸러내지 못한다.** 대신 아래를 제공한다.
  - 등록 시각은 블록 시각이라 꾸며 낼 수 없다. 신고된 수집 일시와의 차이를 화면에 보여준다.
  - 등록한 사람(DID)과 소속 기관(자격 발급 기관)이 서명으로 남는다. 조작이 드러나면 누가 책임지는지가 분명하다.
  - 참관 서명이 있으면 서로 다른 두 주체가 같은 해시에 서명한 것이다. 같은 키로 두 신원을 흉내 내는 것도 막는다.
- **보낸 사람과 받는 사람이 짜면 보유 증명도 막지 못한다.**
- **자격이 폐기된 보관자의 증거를 다른 사람에게 재지정하는 기능은 없다.** 폐기된 보관자도 걸린 인계 요청을 취소할 수는 있다.
- **"지금 자격 상태"는 트랜잭션 입력에 기대어 있다:** 이력의 지금 상태는 기록을 남긴 트랜잭션 입력의 자격을 다시 검사해 정한다. 노드가 트랜잭션 원문을 지우는(가지치기) 설정이면 폐기와 기관 해제만 표시된다.
- 원본 파일과 내용은 체인에 올리지 않는다. 해시만 올린다.
- **신청자의 현실 신원은 확인하지 않는다.** 신청·승인 기능은 신청한 DID만 확인한다. 그 DID가 실제로 누구인지는 운영자와 발급 기관이 시스템 밖에서 확인한다.

## 실제 서비스와 이 구현의 차이

- **노드:** 여러 기관이 노드를 나눠 갖는다는 가정을, 한 컴퓨터의 Docker 컨테이너 4개로 흉내 낸다. 공개 시연도 웹만 Vercel에 있고 노드와 게이트웨이는 이 컴퓨터에 있어서, 컴퓨터가 꺼지면 공개 주소도 멈춘다. 실제라면 기관마다 자기 서버에서 노드를 돌리고 게이트웨이만 공개한다.
- **키:** 시연용 키가 로컬 파일에 평문으로 있다. 하드웨어 지갑, 기관별 키 보관, 키 백업 절차는 다루지 않는다.
- **게이트웨이:**
  - 1대이고, 세션은 메모리에, 요청함과 신청 내역은 파일 하나에 둔다.
  - 실제라면 여러 대, 데이터베이스, TLS(HTTPS), 감사 로그가 필요하다.
  - 노드 RPC를 내부망에만 두는 것도 여기서는 `127.0.0.1` 바인딩으로 흉내 낸다.
- **화면의 자격 지갑:** 브라우저 `localStorage`에 VC를 둔다. 실제라면 별도의 지갑 앱이나 보안 저장소를 쓴다.
- **보안 감사:** 컨트랙트와 서버는 외부 보안 감사를 받지 않았다.
