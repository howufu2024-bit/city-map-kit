// 測試入口：node --test worker/ 會依 package.json 的 main 載入本檔，再由本檔載入全部測試
import "./worker.test.mjs";
import "./position.test.mjs";
import "./budget.test.mjs";
import "./weather-station.test.mjs";
import "./auth.test.mjs";
import "./api.test.mjs";
import "./security.test.mjs";
import "./publish.test.mjs";
import "./visit.test.mjs";
import "./directory.test.mjs";
import "./migration-0006.test.mjs";
import "./password-hash.test.mjs";
import "./password.test.mjs";
