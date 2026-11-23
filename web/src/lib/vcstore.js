// 브라우저 안의 자격 지갑. DID마다 VC JSON을 localStorage에 보관한다 (강의의 "디지털 지갑에 보관").
const key = (did) => `evidentia.wallet.${did.toLowerCase()}`;

export function listVcs(did) {
  try {
    return JSON.parse(localStorage.getItem(key(did)) || "[]");
  } catch {
    return [];
  }
}

export function addVc(did, vc) {
  const list = listVcs(did).filter((v) => v.id !== vc.id);
  list.push(vc);
  localStorage.setItem(key(did), JSON.stringify(list));
  return list;
}

export function removeVc(did, id) {
  const list = listVcs(did).filter((v) => v.id !== id);
  localStorage.setItem(key(did), JSON.stringify(list));
  return list;
}

export function downloadJson(name, obj) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export async function readJsonFile(file) {
  return JSON.parse(await file.text());
}
