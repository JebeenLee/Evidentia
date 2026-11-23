// 요청함(기관·사람 사이의 메시지)과 게이트웨이가 알게 된 사건 이름을 파일 하나에 둔다.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DATA_DIR } from "./config.js";

const FILE = path.join(DATA_DIR, "store.json");
fs.mkdirSync(DATA_DIR, { recursive: true });

let data = { messages: [], caseNames: {} };
if (fs.existsSync(FILE)) data = JSON.parse(fs.readFileSync(FILE, "utf8"));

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
