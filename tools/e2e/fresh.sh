#!/bin/bash
# 체인 초기화 → 배포 → 시연 준비
cd "$1" || exit 1
npm run -s besu:reset 2>&1 | grep 준비 || exit 1
npm run -s deploy:besu 2>&1 | grep -E "Custody -" || exit 1
if [ "$2" != "nosetup" ]; then npm run -s demo:setup 2>&1 | grep -E "발급자 등록|reissued|rror"; fi
