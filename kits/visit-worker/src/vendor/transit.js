// 自動產生，請勿手改：由 kits/visit-worker/build.mjs 從 worker/src/transit.js 擷取 HttpError 類別（util.js 只用到它；transit.js 其餘內容是高雄站專用）。
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
