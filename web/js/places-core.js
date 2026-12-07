// 導覽清單（純函式）：把場景的島與區整理成導覽用的清單，排序由呼叫端注入。
// order 為 null：島依 scene0.islands 再接 satellites 的出現順序，島內區依 scene0.districts 的出現順序，不檢查區數。
// order 為 { districts, islands }：島與區依該兩份清單排序，區數必須等於 districts 的長度，否則丟出例外。

function withBox(d) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const r of d.rings) for (const [x, z] of r) {
    x0 = Math.min(x0, x);
    z0 = Math.min(z0, z);
    x1 = Math.max(x1, x);
    z1 = Math.max(z1, z);
  }
  d.bbox = [x0, z0, x1, z1];
  return d;
}

// 導覽清單：islands（區域島依 scene0.islands，獨立小島 satellites 視為單區島）與 districts（全部區，依島序與島內序展平）。
// 島的外框取島形外環（區域島含陸橋）；區的外框取岩塊外框（含島面河道，河上也算在某一區內）。獨立小島就是一個區（single）
export function placeList(scene0, order = null) {
  const rank = order ? new Map(order.districts.map((n, i) => [n, i])) : null;
  const byRank = (a, b) => (rank.get(a.name) ?? 99) - (rank.get(b.name) ?? 99);
  const islands = [];
  const districts = [];
  for (const g of scene0.islands) {
    const isl = withBox({ kind: "island", name: g.name, en: g.en, isl: g.isl, color: g.color, rings: g.polys.map((r) => r[0]), label: g.label, districts: [], single: false });
    for (const d of scene0.districts.filter((x) => x.isl === g.isl)) {
      isl.districts.push(withBox({ kind: "district", name: d.name, isl: d.isl, color: d.color, rings: d.rock, label: d.label, island: isl }));
    }
    if (rank) isl.districts.sort(byRank);
    islands.push(isl);
  }
  for (const s of scene0.satellites ?? []) {
    const isl = withBox({ kind: "island", name: s.name, isl: s.isl, color: s.color, rings: [s.rings[0]], label: s.label, districts: [], single: true });
    isl.districts.push(withBox({ kind: "district", name: s.name, isl: s.isl, color: s.color, rings: [s.rings[0]], label: s.label, island: isl }));
    islands.push(isl);
  }
  if (order) {
    // 島的順序：依 order.islands（核心島與區域島）；不在清單內的獨立小島接在後面（依 order.districts 的名次）
    const islRank = (isl) => (order.islands.includes(isl.name) ? order.islands.indexOf(isl.name) : order.islands.length + rank.get(isl.districts[0].name));
    islands.sort((a, b) => islRank(a) - islRank(b));
  }
  islands.forEach((isl, i) => {
    isl.order = i;
    isl.districts.forEach((d, k) => {
      d.sub = k;
      districts.push(d);
    });
  });
  if (order && districts.length !== order.districts.length) throw new Error(`DISTRICT_ORDER 有 ${order.districts.length} 區，場景有 ${districts.length} 區`);
  const byName = new Map([...islands, ...districts].map((d) => [d.name, d]));
  return { islands, districts, byName };
}
