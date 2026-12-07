// 測試工具：記憶體版 KV（模擬 Workers KV 的 get／put／delete 與 expirationTtl）與 mock fetch（不發出真實請求）
export class MemoryKV {
  constructor(clock) {
    this.map = new Map();
    this.clock = clock;
    this.puts = [];
  }
  async get(key, type) {
    const e = this.map.get(key);
    if (!e) return null;
    if (e.exp && this.clock() >= e.exp) {
      this.map.delete(key);
      return null;
    }
    return type === "json" ? JSON.parse(e.v) : e.v;
  }
  async put(key, v, opts = {}) {
    if (opts.expirationTtl !== undefined && opts.expirationTtl < 60) throw new Error("expirationTtl 必須至少 60 秒");
    this.puts.push({ key, ttl: opts.expirationTtl });
    this.map.set(key, { v, exp: opts.expirationTtl ? this.clock() + opts.expirationTtl * 1000 : 0 });
  }
  async delete(key) {
    this.map.delete(key);
  }
}

// routes：[[判斷函式(url, init), 回應產生函式(url, init) → {status, body, headers}]]；記錄每次呼叫
export function mockFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    for (const [match, reply] of routes) {
      if (match(u, init)) {
        const { status = 200, body, headers = {} } = await reply(u, init);
        return new Response(status === 204 ? null : typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
      }
    }
    return new Response("not mocked", { status: 599 });
  };
  fn.calls = calls;
  return fn;
}

export function clock(start = Date.parse("2026-10-25T04:00:00Z")) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => (t += ms);
  return now;
}
