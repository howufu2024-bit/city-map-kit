// three 的最小替身：只有 labels.js 用到的 Vector3 與 Group。project(camera) 呼叫 camera.proj(v)，由測試提供投影
export class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  copy(o) { this.x = o.x; this.y = o.y; this.z = o.z; return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  project(camera) { camera.proj(this); return this; }
  distanceToSquared(o) { return (this.x - o.x) ** 2 + (this.y - o.y) ** 2 + (this.z - o.z) ** 2; }
}
export class Group {
  constructor() { this.children = []; this.name = ""; }
  add(o) { this.children.push(o); }
}
