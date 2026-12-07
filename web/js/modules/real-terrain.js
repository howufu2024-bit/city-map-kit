// 真實地形選配層：道路（含拱橋、人行小橋）與道路名牌。
import { buildRoads } from "../roads.js";
import { widthScale, numWidthScale } from "../engine/geo.js";
import { registerModule } from "../engine/registry.js";
import { EN } from "../i18n.js";
import { ROAD_EN_FILE, ENV, WIDTH_SCALE } from "../config.js";

let roadEnP = null;
let roads = null;

registerModule({
  id: "real-terrain",
  preload() {
    // 道路名牌英文對照：只在 ?lang=en 載入；失敗時名牌退回中文
  roadEnP = EN
    ? fetch(ROAD_EN_FILE)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    : Promise.resolve(null);
  },
  async onWorld(ctx) {
    const { scene, data } = ctx;
    const scene0 = data.scene;
  // 道路拱橋、河上道路小橋加上河上人行小橋（decor.json 走廊的 foot，兩端都在同一座島）
  const footBridges = data.decor.corridors.flatMap((c) => (c.foot ?? []).map(([ax, az, bx, bz]) => ({ kind: "road", a: [ax, az], b: [bx, bz], ia: c.isl, ib: c.isl, num: false, foot: true })));
  roads = buildRoads(scene, data.roads, [...scene0.bridges, ...footBridges], (r) => ctx.districtColor(r.district), (await roadEnP)?.names ?? null);
    ctx.addRuntime({
      onTime: (min, k) => roads.setNight(k.night, ENV.glow),
      onBeforeRender: (dist) => {
        widthScale.value = Math.min(WIDTH_SCALE.max, Math.max(1, dist / WIDTH_SCALE.refDist));
        numWidthScale.value = Math.min(WIDTH_SCALE.numMax, Math.max(1, dist / WIDTH_SCALE.numRefDist));
        roads.setDistance(dist);
      },
    });
    return { labels: roads.labels };
  },
});
