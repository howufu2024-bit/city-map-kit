// 讓 Node 能載入 web/js/engine/labels.js 的載入掛鉤：把 three 與 CSS2DRenderer 換成最小替身（只供 test_labels_poi_offsets.mjs 用）
const here = new URL("./", import.meta.url);
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "three") return { url: new URL("three.mjs", here).href, shortCircuit: true };
  if (specifier === "three/addons/renderers/CSS2DRenderer.js") return { url: new URL("css2d.mjs", here).href, shortCircuit: true };
  return nextResolve(specifier, context);
}
