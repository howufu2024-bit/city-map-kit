// 依序載入各模組（註冊順序即掛鉤的執行順序），並指定 onReady 的派送順序：串門子小島先於旅遊包的登入與網址參數。
import { setReadyOrder } from "../engine/registry.js";
import "./real-terrain.js";
import "./travel.js";
import "./visit.js";

setReadyOrder(["visit", "travel"]);
