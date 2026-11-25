// 요청함(기관·사람 사이의 메시지), 신청 내역, 게이트웨이가 알게 된 사건 이름을 파일 하나에 둔다.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DATA_DIR } from "./config.js";

const FILE = path.join(DATA_DIR, "store.json");
fs.mkdirSync(DATA_DIR, { recursive: true });

// 예전 파일에 없는 키는 기본값으로 채운다
let data = { messages: [], caseNames: {}, applications: [] };
if (fs.existsSync(FILE)) data = { ...data, ...JSON.parse(fs.readFileSync(FILE, "utf8")) };

function save() {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

export function addMessage({ from, to, kind, payload, replyTo = null }) {
  const m = { id: crypto.randomUUID(), from, to, kind, payload, replyTo, createdAt: new Date().toISOString(), readAt: null };
  data.messages.push(m);
  save();
  return m;
}

export const inbox = (identity) => data.messages.filter((m) => m.to === identity);
export const outbox = (identity) => data.messages.filter((m) => m.from === identity);
export const getMessage = (id) => data.messages.find((m) => m.id === id);

export function markRead(id) {
  const m = getMessage(id);
  if (m && !m.readAt) {
    m.readAt = new Date().toISOString();
    save();
  }
  return m;
}

export function rememberCaseName(caseId, name) {
  if (name && !data.caseNames[caseId]) {
    data.caseNames[caseId] = name;
    save();
  }
}

export const caseName = (caseId) => data.caseNames[caseId] ?? null;

// ---------- 신청 (기관 등록 신청, 자격 신청) ----------

/// kind: "issuer"(→ 운영자) | "credential"(→ 발급 기관 reviewer)
export function addApplication({ kind, applicant, reviewer = null, payload }) {
  const a = { id: crypto.randomUUID(), kind, applicant, reviewer, payload, status: "pending", createdAt: new Date().toISOString(), decidedAt: null, decidedBy: null, reason: null, result: null };
  data.applications.push(a);
  save();
  return a;
}

export const getApplication = (id) => data.applications.find((a) => a.id === id);
export const listApplications = (pred) => data.applications.filter(pred);

export function decideApplication(id, { status, decidedBy, reason = null, result = null }) {
  const a = getApplication(id);
  Object.assign(a, { status, decidedBy, reason, result, decidedAt: new Date().toISOString() });
  save();
  return a;
}
