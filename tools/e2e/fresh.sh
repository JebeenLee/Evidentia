#!/bin/bash
# 새 체인 → 배포 → (게이트웨이가 켜져 있으면) 시연 준비. 사용: tools/e2e/fresh.sh <프로젝트 경로> [nosetup]
# 배포하면 주소가 바뀔 수 있으므로 게이트웨이는 배포 뒤에 다시 켜야 한다.
cd "$1" || exit 1
npm run -s besu:reset 2>&1 | grep 준비 || exit 1
npm run -s deploy:besu 2>&1 | grep -E "Evidentia -" || exit 1
if [ "$2" != "nosetup" ]; then npm run -s demo:setup 2>&1 | grep -E "발급 기관|요청함|rror"; fi
