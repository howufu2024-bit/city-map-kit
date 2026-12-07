// 登入狀態與後端 API（N1，後端見 worker/src）：載入頁面後在背景呼叫 GET /api/me，不阻塞地圖。
//   503（後端沒有啟用登入，正式環境目前就是這樣）或網路錯誤 → 狀態 off，所有登入介面完全不顯示；
//   401 → out（顯示「登入」）；200 → in（顯示帳號）。
// 登入後把本機集章與收藏同步到雲端：集章走 POST /api/stamps/merge（同區取較早的章），收藏本機與雲端取聯集；之後新蓋的章即時同步。
// 所有請求帶 credentials: "include"，改變狀態的請求帶 Content-Type: application/json（POST、PUT 沒有本文也送 "{}"）。
// 純函式（網址解析、集章過濾與合併）在 auth-core.js；畫面在 auth-ui.js。
import { AUTH } from "./config.js";
import { tr, EN } from "./i18n.js";
import { toast } from "./store.js";
import { resolveApi, parseLoginHash, returnTo, stampsPayload, mergeBooks, sameBook } from "./auth-core.js";
import { isLocalHost } from "./transit-live-core.js";
import { visitsPayload, mergeVisits, parseVisits, visitCount } from "./visits-core.js";

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// 錯誤訊息：中文版直接用後端的中文訊息（含每日上限等細節），英文版依狀態碼給固定文字
export function errorText(e) {
  if (!(e instanceof ApiError)) return tr("發生未知錯誤，請稍後再試。", "Something went wrong. Please try again later.");
  if (e.status === 0) return tr("無法連線到伺服器，請稍後再試。", "Could not reach the server. Please try again later.");
  if (!EN && e.message) return e.message;
  const m = {
    400: "Please check the fields and try again.",
    401: "Please sign in first.",
    403: "This action is not allowed.",
    404: "Not found.",
    409: "This conflicts with the current state or a limit was reached.",
    413: "The request is too large.",
    415: "Unsupported request.",
    429: "Too many requests or the daily limit was reached. Please try again later.",
    503: "This feature is not available right now.",
  };
  return m[e.status] || "Something went wrong. Please try again later.";
}

const LOGIN_FAIL = {
  denied: ["你取消了登入，或登入服務拒絕了授權。", "Sign-in was cancelled or the provider refused access."],
  state: ["登入逾時或驗證失敗，請重新登入。", "Sign-in expired or could not be verified. Please try again."],
  provider: ["登入服務暫時無法使用，請稍後再試。", "The sign-in service is unavailable. Please try again later."],
};

export function createAuth({ stamps, favs, valid, visits = null }) {
  const base = resolveApi(location.search, location.hostname, AUTH.api);
  // SITE.api 為空字串（沒有後端的城市）：不發任何 /auth/*、/api/* 請求，狀態固定 off，登入介面不顯示
  const noApi = !base;
  const local = isLocalHost(location.hostname);
  let status = "unknown"; // unknown、off（登入功能未啟用或連不上）、out、in
  let me = null;
  let favCount = null;
  let hinted = false;
  // GET /auth/methods 的結果（第 3 階段）：{ methods, registration, turnstile_site_key, setup_needed }；舊後端沒有這個端點時為 null，視為只有 LINE、Google
  let methodsInfo = null;
  const listeners = new Set();
  const setStatus = (s, m = null) => {
    const changed = s !== status;
    status = s;
    me = m;
    if (changed) listeners.forEach((f) => f(s));
  };

  // anon：不帶 cookie（分享行程不需登入）
  async function request(method, path, body, { anon = false } = {}) {
    if (noApi) throw new ApiError(0, "");
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), AUTH.timeoutMs);
    const init = { method, credentials: anon ? "omit" : "include", signal: ctl.signal };
    if (method !== "GET") {
      init.headers = { "Content-Type": "application/json" };
      if (method !== "DELETE") init.body = JSON.stringify(body ?? {});
    }
    let res;
    try {
      res = await fetch(base + path, init);
    } catch {
      throw new ApiError(0, "");
    } finally {
      clearTimeout(timer);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const err = new ApiError(res.status, typeof data?.error === "string" ? data.error : "");
      // 已登入時收到 401：工作階段過期或在別處登出
      if (res.status === 401 && status === "in" && !anon) {
        setStatus("out");
        toast(tr("登入已過期，請重新登入", "Your session expired. Please sign in again."));
      }
      throw err;
    }
    return data;
  }

  // ── 集章同步 ──
  async function syncStamps() {
    try {
      const book = stamps.getBook();
      const cloud = await request("POST", "/api/stamps/merge", stampsPayload(book, Date.now(), valid));
      const merged = mergeBooks(book, cloud, valid);
      if (!sameBook(book, merged)) {
        stamps.setBook(merged);
        toast(tr(`已同步集章：共 ${Object.keys(merged.stamps).length} 枚`, `Stamps synced: ${Object.keys(merged.stamps).length} in total`));
      }
    } catch (e) {
      if (status === "in") toast(tr("集章同步失敗：", "Stamp sync failed: ") + errorText(e));
    }
  }
  // 新蓋的章即時同步（只送這一區）
  stamps.setOnAward(async (name, entry) => {
    if (status !== "in") return;
    const payload = stampsPayload({ stamps: { [name]: entry } }, Date.now(), valid);
    if (!Object.keys(payload.stamps).length) return;
    try {
      await request("POST", "/api/stamps/merge", payload);
    } catch {
      toast(tr("集章尚未同步到雲端，下次登入會再同步", "This stamp is not synced yet. It will sync next time you sign in."));
    }
  });

  // ── 到場集章同步：本機紀錄送 POST /api/visits/merge（t 取最早、時段補上、路線完成取最早），回傳的雲端整份與本機再合併後寫回 ──
  async function syncVisits() {
    if (!visits) return;
    try {
      const local = visits.data;
      const cloud = await request("POST", "/api/visits/merge", visitsPayload(local, Date.now(), visits.ids()));
      // 雲端回傳經 parseVisits 清理（壞項目丟棄）後再合併
      const cleaned = parseVisits(JSON.stringify(cloud), null, Date.now()).data;
      const merged = mergeVisits(local, cleaned);
      if (visits.setData(merged)) toast(tr(`已同步到場紀錄：共 ${visitCount(merged)} 處`, `Check-ins synced: ${visitCount(merged)} in total`));
    } catch (e) {
      if (status === "in") toast(tr("到場紀錄同步失敗：", "Check-in sync failed: ") + errorText(e));
    }
  }
  // 新蓋的到場章即時同步（只送這次變動的部分）
  visits?.setOnChange(async (delta) => {
    if (status !== "in") return;
    try {
      await request("POST", "/api/visits/merge", visitsPayload(delta, Date.now(), visits.ids()));
    } catch {
      toast(tr("到場紀錄尚未同步到雲端，下次登入會再同步", "This check-in is not synced yet. It will sync next time you sign in."));
    }
  });

  // ── 收藏同步：雲端併進本機，本機獨有的補傳到雲端（每次最多 40 個，後端每分鐘限 60 次寫入） ──
  async function syncFavs() {
    try {
      const { favorites } = await request("GET", "/api/favorites");
      const cloud = new Set(favorites.map((f) => f.poi));
      favs.addMany(cloud);
      const missing = [...favs.set].filter((id) => !cloud.has(id)).slice(0, 40);
      for (const id of missing) {
        try {
          await request("PUT", `/api/favorites/${encodeURIComponent(id)}`, {});
          cloud.add(id);
        } catch (e) {
          if (e.status === 429 || e.status === 401 || e.status === 0) break;
        }
      }
      favCount = cloud.size;
    } catch {
      // 收藏同步失敗不打擾使用者：下次登入或切換收藏時再試
    }
  }

  async function afterLogin() {
    await Promise.all([syncStamps(), syncVisits()]);
    await syncFavs();
  }

  // 帳密登入、註冊、重設成功後：後端已設好 cookie，重新讀 /api/me 並做登入後同步
  async function finishLogin() {
    const m = await request("GET", "/api/me");
    setStatus("in", m);
    afterLogin();
    return m;
  }

  async function init() {
    if (noApi) {
      setStatus("off");
      return;
    }
    const hash = parseLoginHash(location.hash);
    if (hash) history.replaceState(null, "", location.pathname + location.search);
    // /auth/methods 與 /api/me 並行；失敗（舊後端沒有此端點）不影響登入
    const methodsReq = request("GET", "/auth/methods").then((r) => (Array.isArray(r?.methods) ? r : null), () => null);
    try {
      const m = await request("GET", "/api/me");
      setStatus("in", m);
    } catch (e) {
      setStatus(e.status === 401 ? "out" : "off");
    }
    methodsInfo = await methodsReq;
    if (hash && status !== "off") {
      if (!hash.ok) toast(LOGIN_FAIL[hash.reason][EN ? 1 : 0]);
      else if (status === "in") toast(tr(`登入成功，${me.display_name}。點右上角你的名字，可以投稿新景點、看收藏與行程`, `Signed in as ${me.display_name}. Tap your name at the top right to submit a place or see your saved places and trips.`), 6000);
      else toast(tr("登入流程已完成，但瀏覽器沒有保存登入狀態（可能封鎖了 Cookie）。", "Sign-in finished, but the browser did not keep the session (cookies may be blocked)."));
    }
    if (status === "in") afterLogin();
  }

  return {
    init,
    request,
    get status() {
      return status;
    },
    get me() {
      return me;
    },
    get base() {
      return base;
    },
    // 本機頁面才有「模擬登入」
    mockEnabled: local,
    // 生效的登入方式（帳號密碼、line、google）；舊後端或讀取失敗時為 line、google
    get methods() {
      return methodsInfo ? methodsInfo.methods : ["line", "google"];
    },
    get registration() {
      return methodsInfo ? methodsInfo.registration : "closed";
    },
    get turnstileSiteKey() {
      return methodsInfo?.turnstile_site_key || "";
    },
    get setupNeeded() {
      return !!methodsInfo?.setup_needed;
    },
    // 帳密登入、註冊、重設密碼、首次設定：成功後重新讀 /api/me 並進入已登入狀態。錯誤擲 ApiError（訊息為後端中文訊息）
    async passwordLogin(username, password) {
      await request("POST", "/auth/password/login", { username, password });
      return finishLogin();
    },
    async register(fields) {
      await request("POST", "/auth/password/register", fields);
      return finishLogin();
    },
    async resetPassword(fields) {
      await request("POST", "/auth/password/reset", fields);
      return finishLogin();
    },
    async changePassword(current_password, new_password) {
      await request("POST", "/api/me/password", { current_password, new_password });
      return finishLogin();
    },
    get favCount() {
      return favCount;
    },
    on: (f) => listeners.add(f),
    loginUrl: (provider) => `${base}/auth/${provider}/start?return_to=${encodeURIComponent(returnTo(location.origin, location.pathname, location.search))}`,
    mockUrl: (name, sub) => `${base}/auth/mock/login?name=${encodeURIComponent(name)}&sub=${encodeURIComponent(sub)}&return_to=${encodeURIComponent(returnTo(location.origin, location.pathname, location.search))}`,
    async logout() {
      try {
        await request("POST", "/auth/logout", {});
      } catch (e) {
        if (e.status !== 401) throw e;
      }
      favCount = null;
      setStatus("out");
    },
    async deleteAccount() {
      await request("DELETE", "/api/me");
      favCount = null;
      setStatus("out");
    },
    sharedTrip: (token) => request("GET", `/api/trips/shared/${encodeURIComponent(token)}`, undefined, { anon: true }),
    // 景點卡的收藏鈕：已登入同步到雲端，未登入提示（每次載入頁面只提示一次）
    async onFavToggle(id, on) {
      if (status === "in") {
        try {
          if (on) await request("PUT", `/api/favorites/${encodeURIComponent(id)}`, {});
          else await request("DELETE", `/api/favorites/${encodeURIComponent(id)}`);
          if (favCount !== null) favCount = Math.max(0, favCount + (on ? 1 : -1));
        } catch {
          toast(tr("收藏尚未同步到雲端，下次登入會再同步", "Not synced yet. It will sync next time you sign in."));
        }
      } else if (status === "out" && on && !hinted) {
        hinted = true;
        toast(tr("登入後，收藏可以跨裝置同步", "Sign in to sync saved places across devices"));
      }
    },
  };
}
