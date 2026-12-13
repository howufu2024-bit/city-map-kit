// 名牌排版的無瀏覽器測試台：以 DOM 與 three 替身載入指定的 labels.js，依 JSON 場景逐幀排版後輸出每個名牌的顯示狀態與位置。
// 用法（子行程）：node tools/platform/labels_harness.mjs <labels.js 路徑> <場景 JSON 檔>
//   場景：{ width, height, opts, items:[{kind,text,x,y,priority?,bonus?,area?,always?,alt?}], frames:[{dx,dy,dist}] }；x、y 為名牌點的螢幕座標（px）
import { register } from "node:module";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

register("./fixtures/labels-stub/hooks.mjs", import.meta.url);

const W = 60;
const H = 20;
class ClassList {
  constructor() { this.s = new Set(); }
  add(...a) { for (const c of a) this.s.add(c); }
  remove(...a) { for (const c of a) this.s.delete(c); }
  toggle(c, on) { const want = on === undefined ? !this.s.has(c) : !!on; if (want) this.s.add(c); else this.s.delete(c); return want; }
  contains(c) { return this.s.has(c); }
}
class El {
  constructor() {
    this.classList = new ClassList();
    this.style = { marginLeft: "", marginTop: "", setProperty() {}, removeProperty() {} };
    this.children = [];
    this.offsetWidth = W;
    this.offsetHeight = H;
    this.textContent = "";
  }
  appendChild(c) { this.children.push(c); }
  querySelector() { return null; }
  setAttribute() {}
  set className(v) { for (const c of v.split(/\s+/).filter(Boolean)) this.classList.add(c); }
}
globalThis.location = { search: "" };
globalThis.document = {
  createElement: () => new El(),
  getElementById: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 700 }) }),
  querySelectorAll: () => [],
};
globalThis.window = { addEventListener() {} };
globalThis.matchMedia = () => ({ matches: false });
globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });

const [labelsPath, scenePath] = process.argv.slice(2);
const sc = JSON.parse(readFileSync(scenePath, "utf8"));
const { Vector3, Group } = await import("three");
const { createLabels } = await import(pathToFileURL(labelsPath).href);

const scene = new Group();
scene.add = () => {};
const labels = createLabels(scene, { priority: { poi: 250, landmark: 370 }, ...sc.opts });
// 名牌點放在世界座標 (x, y, 0)；投影只是把 (x - 鏡頭 dx, y - 鏡頭 dy) 對應到 NDC
const mk = (it) => labels.add({ kind: it.kind, text: it.text, always: !!it.always, area: it.area, color: 0, pos: new Vector3(it.x, it.y, 0), bonus: it.bonus, minDist: 0, maxDist: 1e9, alt: it.alt });
const added = sc.items.map(mk);
const out = [];
for (const f of sc.frames) {
  const camera = {
    position: new Vector3(f.dx, f.dy, 100),
    updateMatrixWorld() {},
    proj(v) { v.x = ((v.x - f.dx) / sc.width) * 2 - 1; v.y = -(((v.y - f.dy) / sc.height) * 2 - 1); v.z = 0; },
  };
  labels.layout(camera, f.dist ?? 100, sc.width, sc.height, f.lod ?? "mid", -1);
  out.push(added.map((it) => ({ t: it.text, on: !it.el.classList.contains("off"), mx: it.el.style.marginLeft, my: it.el.style.marginTop, dy: it.dy ?? null })));
}
process.stdout.write(JSON.stringify(out));
