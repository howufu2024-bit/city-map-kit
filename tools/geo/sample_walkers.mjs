// 用前端同一套步行模擬（web/js/walk-core.js、config.js 的 ANIMALS 參數與種子）跑旅客，抽樣位置給 check_walkers.py 檢查。
// 輸出 JSON：{samples: [[x, z, isl, bridge, t, heading, moving], ...], crossings, walkers, simulated}（heading：面向 (sin, cos)）
// 用法：node tools/geo/sample_walkers.mjs <輸出檔> [樣本數，預設 2000]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ANIMALS, SEED } from "../../web/js/config.js";
import { createNet, createTravelers, stepTravelers, walkerPose, islandTravelers } from "../../web/js/walk-core.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const walknet = JSON.parse(fs.readFileSync(path.join(root, "data/geo/walknet.json"), "utf8"));
const poi = JSON.parse(fs.readFileSync(path.join(root, "data/poi/poi-scene.json"), "utf8"));
const out = process.argv[2];
const want = Number(process.argv[3]) || 2000;
if (!out) {
  console.error("用法：node tools/geo/sample_walkers.mjs <輸出檔> [樣本數]");
  process.exit(2);
}

const A = ANIMALS;
const net = createNet(walknet);
const pois = poi.pois.map((p) => ({ id: p.id, isl: p.isl, node: walknet.stops[p.id], x: p.wx, z: p.wz, cat: p.category }));
const travel = createTravelers(net, pois, islandTravelers(poi.districts, A.perIsland), { cap: A.cap, speed: A.speed, stay: A.stay, away: A.away, maxPath: A.maxPath, seed: SEED + 401 });

// 以 30 fps 模擬，每隔 every 秒輪流抽一位旅客的位置，直到樣本數足夠
const dt = 1 / 30;
const every = Math.max(dt, 600 / want);
const samples = [];
let t = 0;
let next = 0;
let k = 0;
let bridgeSamples = 0;
const pose = {};
while (samples.length < want) {
  stepTravelers(travel, dt);
  t += dt;
  if (t >= next) {
    next += every;
    const w = travel.walkers[k++ % travel.walkers.length];
    walkerPose(travel, w, pose);
    samples.push([+pose.x.toFixed(4), +pose.z.toFixed(4), pose.isl, pose.bridge, +pose.t.toFixed(4), +pose.heading.toFixed(4), pose.moving ? 1 : 0]);
    if (pose.bridge >= 0) bridgeSamples++;
  }
}
fs.writeFileSync(out, JSON.stringify({ samples, crossings: travel.crossings, walkers: travel.walkers.length, simulated: +t.toFixed(1), bridgeSamples }));
console.log(`旅客 ${travel.walkers.length} 位，模擬 ${t.toFixed(0)} 秒，抽樣 ${samples.length} 個位置（橋上 ${bridgeSamples} 個），跨島過橋 ${travel.crossings} 次`);
