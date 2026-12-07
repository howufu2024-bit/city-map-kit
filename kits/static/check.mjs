// 串門子靜態站自查工具（只讀不寫，不呼叫名冊登記端點）。
// 用法：
//   node kits/static/check.mjs https://你的站網址
//   node kits/static/check.mjs --local <資料夾>     不連網，驗證本機範本資料夾（需有 .well-known/khmap-card.json 與 api/visit/status）
// 檢查邏輯直接 import worker/src/visit-shared.js（名冊同一份程式），不複製規則。全部通過結束碼 0，否則 1。
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CARD_PATH, PROTOCOL, fetchJson, parseCard, parseOrigin, verifySite } from "../../worker/src/visit-shared.js";

const STATUS_PATH = "/api/visit/status";
const KINDS = ["travel-map", "policy", "community", "portfolio", "other"];
const NO_BODY = new Set([101, 204, 205, 304]);

// 把每個網址的回應記起來重播，讓逐項檢查與 verifySite 不重複連線；也用來回報位元組數
function memoFetch(real) {
  const memo = new Map();
  const impl = async (url, init) => {
    if (!memo.has(url)) {
      const res = await real(url, init);
      const buf = new Uint8Array(await res.arrayBuffer());
      memo.set(url, { status: res.status, type: res.headers.get("content-type") || "", buf });
    }
    const m = memo.get(url);
    return new Response(NO_BODY.has(m.status) ? null : m.buf, { status: m.status, headers: { "content-type": m.type } });
  };
  impl.memo = memo;
  return impl;
}

function localFetch(dir) {
  const real = async (url) => {
    const rel = url.endsWith(CARD_PATH) ? CARD_PATH : url.endsWith(STATUS_PATH) ? STATUS_PATH : null;
    if (!rel) return new Response("not found", { status: 404 });
    try {
      return new Response(await readFile(join(dir, rel)), { status: 200 });
    } catch {
      return new Response("not found", { status: 404 });
    }
  };
  return memoFetch(real);
}

const msg = (e) => (e && e.message) || String(e);

// 回傳 [{ name, ok, detail, info? }]。site 必須已通過 parseOrigin。
export async function runChecks(site, fetchImpl) {
  const items = [];
  const add = (name, ok, detail = "", info = false) => items.push({ name, ok, detail, info });
  const d = { fetchImpl, now: () => Date.now() };
  const size = (u) => {
    const m = fetchImpl.memo?.get(u);
    return m ? `${m.buf.length} 位元組` : "";
  };

  let rawCard = null;
  const cardUrl = site + CARD_PATH;
  try {
    rawCard = await fetchJson(d, cardUrl, { what: "名片" });
    add("名片可讀取", true, `${cardUrl}（${size(cardUrl)}，上限 16384）`);
  } catch (e) {
    add("名片可讀取", false, msg(e));
    return items;
  }

  let card = null;
  try {
    card = parseCard(rawCard);
    add("名片欄位格式", true, `name.zh = ${card.name.zh}`);
  } catch (e) {
    add("名片欄位格式", false, msg(e));
    return items;
  }

  // 選填新欄位 kind、item_count、item_label：名冊對不合格的值是「靜默忽略」，所以這裡另外檢查並判失敗，避免你以為有填、名冊其實沒收
  const extra = ["kind", "item_count", "item_label"].filter((k) => rawCard[k] !== undefined && rawCard[k] !== null);
  if (extra.length) {
    const problems = [];
    if (extra.includes("kind") && !KINDS.includes(rawCard.kind)) problems.push(`kind 必須是 ${KINDS.join("、")} 之一`);
    if (extra.includes("item_count") && !(Number.isInteger(rawCard.item_count) && rawCard.item_count >= 0 && rawCard.item_count <= 1e6)) problems.push("item_count 必須是 0 至 1000000 的整數");
    if (extra.includes("item_label")) {
      const l = rawCard.item_label;
      if (!l || typeof l !== "object" || typeof l.zh !== "string" || !l.zh.trim() || l.zh.length > 40 || (l.en !== undefined && (typeof l.en !== "string" || l.en.length > 40))) problems.push("item_label 必須是 { zh（1 至 40 字）, en（選填） } 物件");
    }
    const kept = extra.filter((k) => card[k] !== undefined).length === extra.length;
    add("選填欄位 kind、item_count、item_label", problems.length === 0, problems.length ? problems.join("；") : kept ? `名冊已接受：${extra.join("、")}` : `格式正確，但名冊目前版本尚未讀取（${extra.join("、")}），不影響通過`);
  }

  const sameHost = new URL(card.site_url).hostname === new URL(site).hostname;
  add("名片 site_url 與檢查網址同網域", sameHost, sameHost ? card.site_url : `名片寫 ${card.site_url}，檢查的是 ${site}`);
  if (!sameHost) return items;

  const stUrl = card.api_url + STATUS_PATH;
  let st = null;
  try {
    st = await fetchJson(d, stUrl, { what: "狀態" });
    add("status 可讀取", true, `${stUrl}（${size(stUrl)}，上限 16384）`);
  } catch (e) {
    add("status 可讀取", false, msg(e));
    return items;
  }

  const protoOk = !!st && typeof st === "object" && st.protocol === PROTOCOL;
  add("status.protocol", protoOk, protoOk ? PROTOCOL : `必須是 ${PROTOCOL}`);
  const enabledOk = !!st && typeof st.enabled === "boolean";
  add("status.enabled 是布林值", enabledOk, enabledOk ? String(st.enabled) : "必須是 true 或 false");
  let owner = null;
  try {
    owner = parseOrigin(st?.site_url, "status.site_url", 422);
  } catch {}
  const ownerOk = owner === card.site_url;
  add("status.site_url 與名片 site_url 相同（所有權）", ownerOk, ownerOk ? owner : `status 寫 ${JSON.stringify(st?.site_url)}，名片寫 ${card.site_url}`);
  add("串門子開關已打開（enabled 為 true）", enabledOk && st.enabled === true, st?.enabled === true ? "名冊才會接受登記" : "開關未開：名冊登記會回 409，請把 status 的 enabled 改成 true");

  // 額外檢查（名冊不檢查，但 visit-widget 與其他站讀 joined 時會用到）
  if (st && st.joined !== undefined) {
    let ok = Array.isArray(st.joined);
    let detail = ok ? `${st.joined.length} 個已加入的站` : "joined 必須是陣列";
    if (ok) {
      for (const [i, j] of st.joined.entries()) {
        try {
          parseCard(j);
          if (!Number.isFinite(j.joined_at)) throw new Error("joined_at 必須是毫秒時間戳數字");
        } catch (e) {
          ok = false;
          detail = `joined[${i}]：${msg(e)}`;
          break;
        }
      }
    }
    add("joined 格式（額外檢查，名冊不讀）", ok, detail);
  }

  // 最終判定：直接呼叫名冊用的 verifySite（同一份驗證）
  try {
    const r = await verifySite({}, d, site, null, null);
    add("名冊判定（verifySite）", r.enabled, r.enabled ? "名冊會接受這個站" : "名冊會回 409：對方的串門子開關沒有打開");
  } catch (e) {
    add("名冊判定（verifySite）", false, msg(e));
  }
  return items;
}

export function render(items) {
  return items.map((i) => `${i.ok ? "通過" : "不通過"}  ${i.name}${i.detail ? "：" + i.detail : ""}`).join("\n");
}

async function main(argv) {
  let items;
  if (argv[0] === "--local") {
    if (!argv[1]) return usage();
    const dir = argv[1];
    let site;
    try {
      const card = JSON.parse(await readFile(join(dir, CARD_PATH), "utf8"));
      site = parseOrigin(card.site_url, "site_url", 422);
    } catch (e) {
      items = [{ name: "本機名片可讀取且 site_url 合格", ok: false, detail: msg(e) }];
    }
    if (!items) items = await runChecks(site, localFetch(dir));
  } else if (argv[0] && !argv[0].startsWith("-")) {
    let site;
    try {
      site = parseOrigin(argv[0], "網址", 422);
    } catch (e) {
      items = [{ name: "網址格式", ok: false, detail: msg(e) }];
    }
    if (!items) items = await runChecks(site, memoFetch((u, i) => fetch(u, i)));
  } else return usage();
  console.log(render(items));
  const failed = items.filter((i) => !i.ok).length;
  console.log(failed ? `\n結果：${failed} 項不通過` : "\n結果：全部通過");
  return failed ? 1 : 0;
}

function usage() {
  console.error("用法：node kits/static/check.mjs https://站網址\n      node kits/static/check.mjs --local <資料夾>");
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(msg(e)); process.exit(1); });
}
