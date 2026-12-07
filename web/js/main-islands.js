// 第二型（抽象群島）站台進入點。引擎在 engine/boot.js，站台內容在 modules/*（依站台設定 site.js 的 modules 啟用，資料路徑取 SITE.data）。
import { boot } from "./engine/boot.js";
import { activeModules } from "./engine/registry.js";
import "./modules/islands-index.js";
import { SITE } from "./site.js";
import { TIME_PRESETS } from "./config.js";
import { tr } from "./engine/lang.js";
import { setLoading, hideLoading, showError } from "./engine/shell.js";

boot({ site: SITE, modules: activeModules(SITE.modules), dataFiles: SITE.data, presets: TIME_PRESETS, shell: { setLoading, hideLoading } })
  .catch((err) => showError(err, tr(SITE.name.zh, SITE.name.en)));
