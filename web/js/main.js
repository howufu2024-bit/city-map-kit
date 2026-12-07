// 站台進入點（站名等身分見 site.config.json）。引擎在 engine/boot.js，站台內容在 modules/*（依 site.config.json 的 modules 啟用）。
import { boot } from "./engine/boot.js";
import { activeModules } from "./engine/registry.js";
import "./modules/index.js";
import { SITE } from "./site.js";
import { DATA_FILES, TIME_PRESETS } from "./config.js";
import { setLoading, showError, hideLoading } from "./ui.js";
import { isLocalHost } from "./transit-live-core.js";

// 只有本機頁面接受 ?modules=（逗號分隔的模組 id，空字串為不啟用任何模組）覆寫啟用清單，供引擎單獨啟動的煙霧測試；正式網域一律忽略
const override = new URLSearchParams(location.search).get("modules");
const enabled = override !== null && isLocalHost(location.hostname) ? override.split(",").filter(Boolean) : SITE.modules;

boot({
  site: SITE,
  modules: activeModules(enabled),
  dataFiles: DATA_FILES,
  presets: TIME_PRESETS,
  shell: { setLoading, hideLoading },
}).catch((err) => showError(err));
