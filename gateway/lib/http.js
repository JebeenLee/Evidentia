// 공통 HTTP 도우미: 로그, 오류 응답, 형식 검사, 요청 수 제한, CORS, 보안 헤더
import * as C from "./config.js";

export const log = (...a) => console.log(new Date().toISOString(), "[gateway]", ...a);
export const fail = (res, status, message, extra = {}) => res.status(status).json({ error: message, ...extra });
export const isBytes32 = (s) => /^0x[0-9a-fA-F]{64}$/.test(String(s));

export function rateLimit(limitPerMin) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip;
    const now = Date.now();
    const h = hits.get(key)?.filter((t) => now - t < 60_000) ?? [];
    h.push(now);
    hits.set(key, h);
    if (h.length > limitPerMin) return fail(res, 429, "요청이 너무 많습니다. 잠시 뒤 다시 시도하세요");
    next();
  };
}

/// 웹 화면 출처만 허용한다 (/auth, /api)
export function webCors(req, res, next) {
  const origin = req.headers.origin;
  if (origin && C.WEB_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, ngrok-skip-browser-warning");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  } else if (origin) {
    return fail(res, 403, "허용되지 않은 출처입니다");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
}

export function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  next();
}
