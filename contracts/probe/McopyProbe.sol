// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// Besu 체인이 Cancun의 MCOPY(0x5e)를 실행하는지 확인하는 용도. 서비스 기능과 무관하다.
contract McopyProbe {
    function copy(bytes32 value) external pure returns (bytes32 out) {
        assembly {
            mstore(0x80, value)
            mcopy(0xa0, 0x80, 0x20)
            out := mload(0xa0)
        }
    }
}
