// RPC 방화벽 (MetaMask용, 인증 없음)과 상태 확인
//   POST /rpc     허용한 메서드만 노드로 넘긴다
//   GET  /health
import express from "express";
import * as C from "../lib/config.js";
import { handleRpc, stats as rpcStats, ALLOWED_METHODS } from "../lib/rpc-firewall.js";
import { log, rateLimit } from "../lib/http.js";

const router = express.Router();

router.options("/rpc", (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.sendStatus(204);
});

router.post("/rpc", rateLimit(1200), express.json({ limit: "512kb" }), async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  const out = await handleRpc(req.body);
  const denied = [].concat(out).filter((r) => r.error?.code === -32601 || r.error?.code === -32602);
  if (denied.length) log("RPC 거부", denied.map((d) => d.error.message.split(": ")[1]).join(", "), req.ip);
  res.json(out);
});

router.get("/health", (req, res) =>
  res.json({ ok: true, chainId: C.CHAIN_ID, evidentia: C.EVIDENTIA_ADDRESS, didRegistry: C.REGISTRY_ADDRESS, rpc: { allowed: ALLOWED_METHODS, ...rpcStats } }),
);

export default router;
