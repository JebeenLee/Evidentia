// 파일 해시는 브라우저 안에서만 계산한다 (파일은 어디로도 보내지 않는다).
import { ethers } from "ethers";

export async function readFileBytes(file) {
  return new Uint8Array(await file.arrayBuffer());
}

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return ethers.hexlify(new Uint8Array(digest));
}
