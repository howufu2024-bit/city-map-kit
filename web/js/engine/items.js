// 內容項目的通用讀取：items.json 的區域計數與 id 查找。
export function createItems(raw) {
  const regions = raw?.regions ?? [];
  const list = raw?.items ?? [];
  const index = new Map(list.map((it) => [it.id, it]));
  return {
    raw,
    regions,
    items: list,
    byId: (id) => index.get(id),
    regionCount: (name) => regions.find((r) => r.name === name)?.count ?? 0,
  };
}
