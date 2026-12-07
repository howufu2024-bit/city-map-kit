// 第二型站台模組的註冊入口：依序載入各模組（註冊順序即掛鉤的執行順序），並指定 onReady 的派送順序。
import { setReadyOrder } from "../engine/registry.js";
import "./abstract-islands.js";
import "./content-card.js";
import "./policy-links.js";
import "./islands-ui.js";

setReadyOrder([]);
