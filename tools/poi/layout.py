# -*- coding: utf-8 -*-
"""一般店家（非地標）的放置核心：街廓內約束最小位移 + 沿路排序 + 縮小模型 + 群組。

規格見 docs/PLACEMENT-SPEC.md。每家店有一個「可放置區」：
  A 類（地址路名有畫在同一座島上、座標離該路 A_REACH 以內）：只能在該路折線的「原本那一側」、離路中心線
      路寬一半 + 模型半徑 + OFF_GAP 的偏移曲線上滑動（參數 t），且偏移曲線必須落在真實座標所屬的街廓內、最近的畫出道路必須是自己的地址路名
      （路口 JUNCTION_R 以內除外）。同一條路鏈、同一側的店家依真實 t 排序，顯示 t 不可反序。
  B 類（其他）：只能在真實座標所屬的街廓內（blocks.py）二維移動；同一條小街（同路名）依真實座標主方向的順序排列，不可反序。
模型分四級：完整、0.7、0.5（小模型）、圖釘。放不下（互相重疊、與鄰居方向翻轉、順序反了）時，由較大的那一家降一級；
已經是圖釘仍然放不下的，合成群組（同一點）。每一輪都從真實座標重新開始鬆弛，決定性（依 id 排序，不使用亂數）。
"""
import math

import numpy as np
import shapely
from shapely.geometry import Point
from shapely.ops import nearest_points, unary_union

import blocks as BL

MODEL_SIZE = 1.3
MODEL_SIZE_BY = {'tower': 1.4, 'park': 1.45, 'market': 1.45, 'mountain': 1.6, 'beach': 1.45, 'oldstreet': 1.4, 'tunnel': 1.6, 'fort': 1.3, 'village': 1.4, 'monument': 1.45, 'lighthouse': 1.4, 'pier': 1.45, 'airport': 1.3}  # 與 corridors.py、build_decor.py 一致
TIERS = [1.0, 0.7, 0.5]       # 模型縮放級距（完整、小、更小），之後是圖釘
PIN_TIER = len(TIERS)
PIN_SCALE = 0.2               # 圖釘寫進 poi-scene.json 的 scale（下游以 scale 估佔地半徑）
PIN_SIZE = 0.3                # 圖釘佔地直徑
PAD = 0.1                     # 兩家佔地之間的間距
OFF_EXTRA = (0.0, 0.06, 0.12, 0.18, 0.24)   # A 類偏移的額外量（OFF_GAP 加最大額外量仍小於 C1 的 0.3 餘裕）
OFF_GAP = 0.05                # A 類：模型邊緣離道路邊緣的間距
EDGE_BASE = 0.2               # 離島頂面邊緣：max(0, 直徑 / 2 - EDGE_BASE)
RAIL_POI_CLEAR = 0.45         # 非圖釘的模型佔地圓離高架軌道曲線至少這麼遠
SAFE = 0.002                  # 邊界餘裕（寫檔取整到 0.001 後仍在區內）
C1_SLACK = 0.3                # C1：離道路中心線 <= 路寬一半 + 模型半徑 + 0.3
NEAR_REAL = 4.0               # C4：真實距離這麼近的配對（世界單位，400 公尺）
FOREIGN_COS = 0.05            # C4x：跨區配對的方向餘弦下限（檢查門檻是 > 0，留一點餘裕避免寫檔取整後踩線）
FOREIGN_RADIUS = 1.0          # C4x：群組在沿路取樣點中找不到方向合格位置時，在最佳位置周圍這個半徑（100 公尺）內的方格點找
FOREIGN_STEP = 0.05
TIE = 0.05                    # C2、C5：真實沿路位置相差這麼近（5 公尺）視為同序
ON_ROAD_SLACK = 0.05          # D3：真實座標離道路中心線不超過「路寬一半 + 此值」就是落在路面上（含雙向分隔道路的中央帶），沒有真實側別，兩側都合格
FAR_GAP = 2.0                 # D3：A 類沿路離原位超過這麼遠（200 公尺）時，改試較小的模型級別
SIDE_PREFER = 1.0             # D3：路面上的店家，另一側的可行區間要比原側別近這麼多才換邊
A_REACH = 6.0               # A 類：座標離地址路名道路的最遠距離（600 公尺），超過視為路名相同但不是這一條
RUN_RANGE = 10.0              # A 類沿路最多離開原投影位置這麼遠
STEP = 0.05
ITERS = 80
MAX_ROUNDS = 60
GOLD = 2.399963
# 指定保持完整模型的店（2026-11-01，docs/PLACEMENT-SPEC.md 第 8e 條）：與別家佔地衝突時先降別家，不降自己。維護者指定苓雅市場（自強夜市）恢復完整模型
PROTECT = {'kh-0055'}
# 級別下限（2026-11-01）：id -> 最多降到第幾級（0 完整、1 為 0.7、2 為 0.5）。與別家衝突時，已在下限的不降，改降另一家。
# 移除 kh-0500 後苓雅一帶衝突順序改變，下列幾家曾被降級；鎖在移除前的級別，維持「沒有任何一家變小」（維護者規則：擁擠先拉長路，不縮店）
FLOOR = {'kh-0493': 1, 'kh-0497': 1, 'kh-0503': 1, 'kh-0070': 1, 'kh-0333': 1}
FLOOR.update({i: 0 for i in PROTECT})


def size_of(model, tier):
    return PIN_SIZE if tier >= PIN_TIER else MODEL_SIZE_BY.get(model, MODEL_SIZE) * TIERS[tier]


def scale_of(tier):
    return PIN_SCALE if tier >= PIN_TIER else TIERS[tier]


def poi_size(p):
    """poi-scene.json 一筆一般店家的佔地直徑（檢查用）"""
    return PIN_SIZE if p.get('pin') else MODEL_SIZE_BY.get(p['model'], MODEL_SIZE) * p.get('scale', 1)


def need(sa, sb):
    return (sa + sb) / 2 + PAD


def street_axis(pts):
    """同一條小街：以真實座標的主方向（共變異數最大特徵向量，x 分量為正）排序。回傳 (原點, 單位向量)"""
    a = np.array(pts, dtype=float)
    c = a.mean(axis=0)
    cov = np.cov((a - c).T) if len(a) > 1 else np.eye(2)
    w, v = np.linalg.eigh(cov)
    ax = v[:, int(np.argmax(w))]
    if ax[0] < -1e-9 or (abs(ax[0]) <= 1e-9 and ax[1] < 0):
        ax = -ax
    return c, ax


class It:
    def __init__(self, rec, address, district):
        self.rec = rec
        self.address = address
        self.district = district
        self.id = rec['id']
        self.raw = rec['raw']
        self.model = rec.get('model')
        self.names = BL.parse_road(address, district)
        self.key = self.names[0] if self.names else None
        self.blk = None
        self.cls = 'B'
        self.chain = None
        self.side = 1
        self.side0 = 1            # 真實座標的側別（沿路順序以此分組）；side 為顯示側別，只有真實側完全放不下時才翻到另一側（flip）
        self.flip = False
        self.onroad = False       # D3：真實座標落在路面上，沒有真實側別（side0 取放置時可放的那一側）
        self.t0 = 0.0
        self.tier = 0
        self.lead = None          # 群組成員指向群組領頭
        self.members = []         # 群組領頭的成員（含自己）
        self.x, self.z = self.raw
        self.sx, self.sz = self.raw
        self.demoted = False
        self.fixed = False
        self.pinned = None
        self.rl = 0               # 可放置區放寬等級（0 沒放寬）
        self.okn = set()          # A 類：顯示位置最近的畫出道路可以是這些路名（含路口格式的另一條路）
        self.alt = False          # A 類：放不進原街廓，改放在同路同側相鄰的街廓
        self.ok_blks = None
        self.lmk = False          # 地標（固定，只參與沿路順序與間距）
        self.fp = 0.0

    @property
    def S(self):
        if self.lmk:
            return self.fp
        return PIN_SIZE if self.lead is not None or len(self.members) > 1 else size_of(self.model, self.tier)

    @property
    def pin(self):
        return self.lead is not None or len(self.members) > 1 or self.tier >= PIN_TIER

    def pos(self):
        return (self.x, self.z) if self.lead is None else (self.lead.x, self.lead.z)


class Layout:
    def __init__(self, ctx, lms, items, fixed=(), foreign=()):
        """ctx：blocks.Island；lms：地標 [{'wx','wz','footprint'}]；items：[It]（已設定 blk）；
        fixed：沿路有地址的地標（It，lmk=True，位置固定），一般店家與它們共同遵守沿路順序；
        foreign：同一座實體浮島上、先前已放好的其他區的點（記錄 dict，需有 raw、wx、wz），位置固定；群組選位時要通過跨區方向檢查（C4x）"""
        self.foreign = list(foreign)
        self.ctx = ctx
        self.lms = lms
        self.items = sorted(items, key=lambda i: i.id)
        self.fixed_items = sorted(fixed, key=lambda i: i.id)
        self._reg = {}
        self._face = {}
        self._rail = {}
        self._circ = {}
        self.unresolved = []
        self.failed = []

    # ── 可放置區 ──
    def face_inset(self, e):
        k = round(e, 3)
        if k not in self._face:
            self._face[k] = self.ctx.face.buffer(-k) if k > 0 else self.ctx.face
        return self._face[k]

    def rail_ban(self, S):
        k = round(S, 3)
        if k not in self._rail:
            r = self.ctx.rail
            self._rail[k] = r.buffer(S / 2 + RAIL_POI_CLEAR + SAFE) if r is not None and not r.is_empty else None
        return self._rail[k]

    def lm_ban(self, S):
        k = round(S, 3)
        if k not in self._circ:
            cs = [Point(l['wx'], l['wz']).buffer(l['footprint'] / 2 + S / 2 + PAD + SAFE, quad_segs=24) for l in self.lms]
            self._circ[k] = unary_union(cs) if cs else None
        return self._circ[k]

    def region(self, blk, S, pin, relax=0):
        """區塊內部 ∩ 離島緣餘裕 − 軌道淨空（非圖釘）− 地標佔地。relax：1 不扣軌道、2 再不扣地標、3 再不扣島緣"""
        key = (blk, round(S, 3), pin, relax)
        if key in self._reg:
            return self._reg[key]
        g = self.ctx.inner[blk]
        e = max(0.0, S / 2 - EDGE_BASE)
        if e > 0 and relax < 3:
            g = g.intersection(self.face_inset(e))
        if not pin and relax < 1:
            rb = self.rail_ban(S)
            if rb is not None:
                g = g.difference(rb)
        if relax < 2:
            lb = self.lm_ban(S)
            if lb is not None:
                g = g.difference(lb)
        if g.is_empty or g.area < 1e-5:
            g = None
        else:
            shapely.prepare(g)
        self._reg[key] = g
        return g

    # ── 準備：依目前級別算可放置區與沿路可行區間 ──
    def prepare(self, it):
        """回傳 True 表示這一級放得進去；False 表示要降級"""
        S, pin = it.S, it.pin
        if it.cls == 'A':
            return self.prepare_a(it, S, pin, 0)
        reg = self.region(it.blk, S, pin)
        if reg is None:
            return False
        it.reg = reg
        self._start_b(it)
        return True

    def prepare_a(self, it, S, pin, relax):
        """A 類：先在真實座標所屬的街廓內找沿路可行區間；沒有就換到同一條路、同一側相鄰的街廓（取沿路離原位最近者，alt）"""
        best = None
        adj = [b for b in self.ctx.adjacent_blocks(it.chain, it.side, *it.raw) if b != it.blk]
        it.alt = False
        for stage, blks in enumerate(([it.blk], adj)):
            for b in blks:
                reg = self.region(b, S, pin, relax)
                if reg is None:
                    continue
                c = self._run_cand(it, reg, S)
                if c and (best is None or c[0] < best[0]):
                    best = c
            if best:
                it.alt = stage == 1
                break
        if best is None:
            return False
        it.gap, _, ts, xs, zs = best
        it.rts, it.rxs, it.rzs = ts, xs, zs
        it.lo, it.hi = float(ts[0]), float(ts[-1])
        it.t = min(max(it.t0, it.lo), it.hi)
        self._apply_t(it)
        it.sx, it.sz = it.x, it.z
        it.st = it.t
        it.ok_blks = ({it.blk} | set(adj)) if it.alt else {it.blk}
        return True

    def _start_b(self, it):
        x, z = it.raw
        if shapely.contains_xy(it.reg, x, z):
            it.sx, it.sz = x, z
        else:
            q = nearest_points(it.reg, Point(x, z))[0]
            it.sx, it.sz = q.x, q.y
        it.x, it.z = it.sx, it.sz

    def _run_cand(self, it, reg, S):
        """reg 內、離原投影位置最近的一段連續可行偏移曲線：(沿路離原位距離, 偏移額外量, ts, xs, zs)，沒有回傳 None。
        可行 = 在 reg 內、最近的畫出道路是地址路名之一（或離該路路口 0.5 內）、與真實座標同一側。
        偏移從最小（路寬一半 + 半徑 + OFF_GAP）起，道路旁被軌道帶或街廓邊界擋住時逐步加大（C1 上限為最小偏移加 0.25）"""
        ch = it.chain
        ts = np.arange(max(0.0, it.t0 - RUN_RANGE), min(ch.length, it.t0 + RUN_RANGE) + 1e-9, STEP)
        if len(ts) == 0:
            return None
        best = None
        for extra in OFF_EXTRA:
            off = ch.hw + S / 2 + OFF_GAP + extra
            xs, zs = ch.points(ts, off, it.side)
            ok = shapely.contains_xy(reg, xs, zs)
            if not ok.any():
                continue
            idx = np.nonzero(ok)[0]
            names = self.ctx.nearest_roads(xs[idx], zs[idx])
            junc = self.ctx.near_junction_any(it.okn, xs[idx], zs[idx])
            sd = ch.sides(xs[idx], zs[idx])
            good = np.zeros(len(ts), dtype=bool)
            for k, nm, j, sg in zip(idx, names, junc, sd):
                good[k] = (nm in it.okn or bool(j)) and sg == it.side
            if not good.any():
                continue
            runs = []
            i = 0
            n = len(ts)
            while i < n:
                if good[i]:
                    j = i
                    while j + 1 < n and good[j + 1]:
                        j += 1
                    runs.append((i, j))
                    i = j + 1
                else:
                    i += 1

            def gap(r):
                a, b = ts[r[0]], ts[r[1]]
                return 0.0 if a <= it.t0 <= b else min(abs(a - it.t0), abs(b - it.t0))
            r = min(runs, key=lambda q: (gap(q), q[0]))
            c = (gap(r), extra, ts[r[0]:r[1] + 1], xs[r[0]:r[1] + 1], zs[r[0]:r[1] + 1])
            if best is None or c[:2] < best[:2]:
                best = c
        return best

    def _apply_t(self, it):
        it.x = float(np.interp(it.t, it.rts, it.rxs))
        it.z = float(np.interp(it.t, it.rts, it.rzs))

    def _dp(self, it):
        """偏移曲線在 t 處的 dp/dt"""
        if len(it.rts) < 2:
            return 1.0, 0.0
        k = int(np.searchsorted(it.rts, it.t))
        k = min(max(k, 1), len(it.rts) - 1)
        dt = it.rts[k] - it.rts[k - 1] or 1.0
        return (it.rxs[k] - it.rxs[k - 1]) / dt, (it.rzs[k] - it.rzs[k - 1]) / dt

    # ── 鬆弛 ──
    def _leaders(self):
        return [i for i in self.items + self.fixed_items if i.lead is None]

    def _reset(self, it):
        if it.fixed:
            it.x, it.z = it.pinned
            if it.cls == 'A':
                it.t = it.chain.line.project(Point(it.x, it.z))
                it.lo = it.hi = it.t
                it.rts, it.rxs, it.rzs = np.array([it.t]), np.array([it.x]), np.array([it.z])
            return
        it.x, it.z = it.sx, it.sz
        if it.cls == 'A':
            it.t = it.st

    def _project_b(self, it):
        if not shapely.contains_xy(it.reg, it.x, it.z):
            q = nearest_points(it.reg, Point(it.x, it.z))[0]
            it.x, it.z = q.x, q.y

    def _orders(self, leaders):
        """沿路排序清單：A 類 (鏈, 側) 依真實 t；B 類同路名依主方向。回傳 ([A 清單], [B 清單])，B 清單元素為 (it, 主方向座標, 軸)"""
        a_lists, b_lists = {}, {}
        for it in leaders:
            if it.cls == 'A':
                a_lists.setdefault((it.chain.id, it.chain.name, it.side0), []).append(it)
            elif it.key:
                b_lists.setdefault(it.key, []).append(it)
        A = [sorted(v, key=lambda i: (i.t0, i.id)) for k, v in sorted(a_lists.items()) if len(v) > 1]
        B = []
        for k, v in sorted(b_lists.items()):
            if len(v) < 2:
                continue
            c, ax = street_axis([i.raw for i in v])
            tr = [(i.raw[0] - c[0]) * ax[0] + (i.raw[1] - c[1]) * ax[1] for i in v]
            order = sorted(range(len(v)), key=lambda q: (tr[q], v[q].id))
            B.append(([v[q] for q in order], [tr[q] for q in order], c, ax))
        return A, B

    def relax(self):
        leaders = self._leaders()
        for it in leaders:
            self._reset(it)
            it.siz = it.S
        A_lists, B_lists = self._orders(leaders)
        # 候選鄰居：真實座標相距 10 以內
        nb = []
        for a in range(len(leaders)):
            for b in range(a + 1, len(leaders)):
                p, q = leaders[a], leaders[b]
                if math.hypot(p.raw[0] - q.raw[0], p.raw[1] - q.raw[1]) < 10.0:
                    nb.append((p, q, b * 31 + a))
        for _it in range(ITERS):
            moved = 0.0
            for p, q, seed in nb:
                dx, dz = q.x - p.x, q.z - p.z
                d = math.hypot(dx, dz)
                nd = (p.siz + q.siz) / 2 + PAD
                if d >= nd - 1e-4:
                    continue
                if d < 1e-6:
                    ang = (seed * GOLD) % (2 * math.pi)
                    dx, dz, d = math.cos(ang), math.sin(ang), 1.0
                ov = nd - math.hypot(q.x - p.x, q.z - p.z)
                ux, uz = dx / d, dz / d
                share = 1.0 if (p.fixed or q.fixed) else 0.5
                for it, sg in ((p, -1.0), (q, 1.0)):
                    if it.fixed:
                        continue
                    mx, mz = sg * ux * (ov * share + 1e-4), sg * uz * (ov * share + 1e-4)
                    if it.cls == 'A':
                        tx, tz = self._dp(it)
                        dt = (mx * tx + mz * tz) / ((tx * tx + tz * tz) or 1.0)
                        if abs(dt) < 1e-6 and abs(mx) + abs(mz) > 1e-6:
                            dt = (1e-3 if it.id < (q if it is p else p).id else -1e-3)
                        old = it.t
                        it.t = min(max(it.t + dt, it.lo), it.hi)
                        self._apply_t(it)
                        moved += abs(it.t - old)
                    else:
                        ox, oz = it.x, it.z
                        it.x += mx
                        it.z += mz
                        self._project_b(it)
                        moved += math.hypot(it.x - ox, it.z - oz)
            # 沿路順序：A 類（含間距）
            for L in A_lists:
                for k in range(1, len(L)):
                    a, b = L[k - 1], L[k]
                    g = (a.siz + b.siz) / 2 + PAD
                    if b.t < a.t + g:
                        ov = a.t + g - b.t
                        old_b = b.t
                        b.t = min(b.hi, max(b.lo, b.t + ov))
                        self._apply_t(b)
                        moved += abs(b.t - old_b)
                for k in range(len(L) - 2, -1, -1):
                    a, b = L[k], L[k + 1]
                    g = (a.siz + b.siz) / 2 + PAD
                    if a.t > b.t - g:
                        old_a = a.t
                        a.t = max(a.lo, min(a.hi, b.t - g))
                        self._apply_t(a)
                        moved += abs(a.t - old_a)
            # 沿路順序：B 類小街（只防反序）
            for L, tr, c, ax in B_lists:
                for _k in range(2):
                    for k in range(len(L) - 1):
                        a, b = L[k], L[k + 1]
                        if tr[k + 1] - tr[k] <= TIE:
                            continue
                        pa = (a.x - c[0]) * ax[0] + (a.z - c[1]) * ax[1]
                        pb = (b.x - c[0]) * ax[0] + (b.z - c[1]) * ax[1]
                        if pa > pb:
                            m = (pa + pb) / 2
                            if a.fixed:
                                m = pa
                            elif b.fixed:
                                m = pb
                            for it, pp in ((a, pa), (b, pb)):
                                if it.fixed:
                                    continue
                                ox, oz = it.x, it.z
                                it.x += (m - pp) * ax[0]
                                it.z += (m - pp) * ax[1]
                                self._project_b(it)
                                moved += math.hypot(it.x - ox, it.z - oz)
            # 方向保持（C4）：真實距離 NEAR_REAL 以內的配對，顯示向量與真實向量夾角不可到 90 度；
            # 翻轉時把 B 類那一家移到另一家的「真實方向」上（優先移動 B 類，兩家都是 A 類或固定則不處理）
            for p, q, seed in nb:
                rx, rz = q.raw[0] - p.raw[0], q.raw[1] - p.raw[1]
                rd = math.hypot(rx, rz)
                if not (TIE < rd <= NEAR_REAL):
                    continue
                vx, vz = q.x - p.x, q.z - p.z
                vd = math.hypot(vx, vz)
                if vd > 1e-9 and (rx * vx + rz * vz) > 0.1 * rd * vd:
                    continue
                tgt = max(vd, (p.siz + q.siz) / 2 + PAD)
                if q.cls == 'B' and not q.fixed:
                    mover, nx, nz = q, p.x + rx / rd * tgt, p.z + rz / rd * tgt
                elif p.cls == 'B' and not p.fixed:
                    mover, nx, nz = p, q.x - rx / rd * tgt, q.z - rz / rd * tgt
                elif q.cls == 'A' and not q.fixed:
                    moved += self._dir_fix_a(q, p, rx, rz, rd)
                    continue
                elif p.cls == 'A' and not p.fixed:
                    moved += self._dir_fix_a(p, q, -rx, -rz, rd)
                    continue
                else:
                    continue
                ox, oz = mover.x, mover.z
                mover.x, mover.z = nx, nz
                self._project_b(mover)
                moved += math.hypot(mover.x - ox, mover.z - oz)
            if moved < 1e-4:
                break
        self.last_iters = _it + 1

    def _dir_fix_a(self, mv, other, dx, dz, rd):
        """A 類沿路滑動到讓顯示向量（other 到 mv）與真實向量 (dx, dz) 夾角小於 90 度的最近位置；回傳 t 的移動量"""
        px, pz = other.x, other.z
        vx, vz = mv.rxs - px, mv.rzs - pz
        n = np.hypot(vx, vz)
        ok = (vx * dx + vz * dz) > 0.1 * rd * n
        if not ok.any():
            return 0.0
        k = np.nonzero(ok)[0]
        j = k[int(np.argmin(np.abs(mv.rts[k] - mv.t)))]
        old = mv.t
        mv.t = float(mv.rts[j])
        self._apply_t(mv)
        return abs(mv.t - old)

    # ── 違規 ──
    def violations(self):
        """回傳 [(類別, a, b)]：gap 兩家佔地重疊、c4 方向翻轉、order 沿路順序反了（b 為 None 的不存在）"""
        v = []
        its = self.items + self.fixed_items
        pos = {i.id: i.pos() for i in its}
        n = len(its)
        for a in range(n):
            pa = its[a]
            xa, za = pos[pa.id]
            for b in range(a + 1, n):
                pb = its[b]
                if (pa.lead or pa) is (pb.lead or pb) or (pa.lmk and pb.lmk):
                    continue
                xb, zb = pos[pb.id]
                d = math.hypot(xb - xa, zb - za)
                if d < need(pa.S, pb.S) - 1e-3:
                    v.append(('gap', pa, pb))
                rd = math.hypot(pb.raw[0] - pa.raw[0], pb.raw[1] - pa.raw[1])
                if TIE < rd <= NEAR_REAL and not (pa.lmk or pb.lmk):
                    dot = (pb.raw[0] - pa.raw[0]) * (xb - xa) + (pb.raw[1] - pa.raw[1]) * (zb - za)
                    if dot <= 1e-6 * rd:
                        v.append(('c4', pa, pb))
        # 沿路順序（含群組成員，以顯示位置）
        al, bl = self._orders(its)
        for L in al:
            ts = [self._disp_t(i, pos) for i in L]
            for a in range(len(L)):
                for b in range(a + 1, len(L)):
                    if L[b].t0 - L[a].t0 > TIE and ts[a] > ts[b] + 1e-6:
                        v.append(('order', L[a], L[b]))
        for L, tr, c, ax in bl:
            pp = [(pos[i.id][0] - c[0]) * ax[0] + (pos[i.id][1] - c[1]) * ax[1] for i in L]
            for a in range(len(L)):
                for b in range(a + 1, len(L)):
                    if tr[b] - tr[a] > TIE and pp[a] > pp[b] + 1e-6:
                        v.append(('order', L[a], L[b]))
        return v

    def _disp_t(self, it, pos):
        x, z = pos[it.id]
        return it.chain.line.project(Point(x, z))

    # ── 解決 ──
    def _bump(self, it):
        """降一級；已是圖釘回傳 False"""
        if it.tier >= PIN_TIER:
            return False
        it.tier += 1
        return True

    def feasible_at(self, it, x, z, side_free=False):
        """群組位置是否符合成員的約束（C3 同街廓、A 類 C1 與 C1b、地標淨空）"""
        if not any(shapely.contains_xy(self.ctx.blocks[b], x, z) for b in (it.ok_blks or {it.blk})):
            return False
        lb = self.lm_ban(PIN_SIZE) if it.rl < 2 else None
        if lb is not None and shapely.contains_xy(lb, x, z):
            return False
        if it.cls == 'A':
            ch = it.chain
            if ch.line.distance(Point(x, z)) > ch.hw + PIN_SIZE / 2 + C1_SLACK - 0.02:
                return False
            nm = self.ctx.nearest_road_name(x, z)
            if nm not in it.okn and not self.ctx.near_junction_any(it.okn, [x], [z])[0]:
                return False
            if not side_free and ch.sides([x], [z])[0] != it.side:
                return False
        return True

    @staticmethod
    def lead_of(it):
        return it.lead or it

    @staticmethod
    def members_of(it):
        return it.lead.members if it.lead else (it.members or [it])

    def merge(self, a, b):
        """把 a、b 合成群組：A 類沿路的店家，夾在中間的也併入（順序不可被外人插入）；
        成立條件是找得到一個位置讓所有成員都可用（feasible_at），找不到回傳 False"""
        la, lb = self.lead_of(a), self.lead_of(b)
        if la is lb:
            return False
        mem = set(self.members_of(la)) | set(self.members_of(lb))
        changed = True
        while changed:
            changed = False
            for it in list(mem):
                if it.cls != 'A':
                    continue
                same = [m for m in mem if m.cls == 'A' and m.chain is it.chain and m.side0 == it.side0]
                lo, hi = min(m.t0 for m in same), max(m.t0 for m in same)
                for o in self.items + self.fixed_items:
                    if o.cls == 'A' and o.chain is it.chain and o.side0 == it.side0 and lo <= o.t0 <= hi and o not in mem:
                        mem |= set(self.members_of(o))
                        changed = True
        if any(m.lmk for m in mem):
            return False
        # D3（2026-10-27）：群組收合成一點，只能在一側，所以 A 類成員必須同一條路鏈、同一真實側，不可跨側合併
        if len({(m.chain.id, m.chain.name, m.side0) for m in mem if m.cls == 'A'}) > 1:
            return False
        mem = sorted(mem, key=lambda m: m.id)
        cands = [m.pos() for m in mem]
        cands.append((sum(m.pos()[0] for m in mem) / len(mem), sum(m.pos()[1] for m in mem) / len(mem)))
        cands.append((sum(m.raw[0] for m in mem) / len(mem), sum(m.raw[1] for m in mem) / len(mem)))
        for m in mem:
            if m.cls == 'A' and getattr(m, 'rts', None) is not None and len(m.rts) > 1:
                k = int(np.argmin((m.rxs - m.raw[0]) ** 2 + (m.rzs - m.raw[1]) ** 2))
                cands.append((float(m.rxs[k]), float(m.rzs[k])))
                for kk in range(0, len(m.rts), 4):
                    cands.append((float(m.rxs[kk]), float(m.rzs[kk])))
        others = [o for o in self.items + self.fixed_items if o not in mem and o.lead is None]
        best = self._best_group_pos(mem, cands, others, False)
        side_free = False
        if best is None or best[0][0] > 0:
            alt = self._best_group_pos(mem, cands, others, True)
            if alt is not None and (best is None or alt[0][0] < best[0][0]):
                best, side_free = alt, True
        if best is None:
            return False
        if self.foreign and self._foreign_pen(mem, best[1], best[2]) > 0:
            # C4x：沿路取樣點中沒有方向合格的位置時，在最佳位置周圍的方格點（仍須通過同一套 feasible_at、島頂面、間距與方向檢查）找最近的合格位置
            g = np.arange(-FOREIGN_RADIUS, FOREIGN_RADIUS + FOREIGN_STEP / 2, FOREIGN_STEP)
            gx, gz = np.meshgrid(best[1] + g, best[2] + g)
            gx, gz = gx.ravel(), gz.ravel()
            keep = shapely.contains_xy(self.ctx.face.buffer(-5 * SAFE), gx, gz) & ((gx - best[1]) ** 2 + (gz - best[2]) ** 2 <= FOREIGN_RADIUS ** 2)
            ext = self._best_group_pos(mem, list(zip(gx[keep].tolist(), gz[keep].tolist())), others, side_free)
            if ext is not None and ext[0] < best[0]:
                best = ext
        if side_free:
            for m in mem:
                if m.cls == 'A' and m.chain.sides([best[1]], [best[2]])[0] != m.side0:
                    m.flip = True
        lead = mem[0]
        for m in mem:
            m.lead = None if m is lead else lead
            m.members = []
            m.fixed = False
            m.tier = PIN_TIER
        lead.members = mem
        lead.fixed = True
        lead.pinned = (best[1], best[2])
        lead.x, lead.z = lead.pinned
        return True

    def _foreign_pen(self, mem, x, z):
        """C4x：群組放在 (x, z) 時，與同浮島其他區已定位的點（self.foreign，地標以佔地圓心為參考點）方向不合格的（成員, 點）配對數"""
        n = 0
        for o in self.foreign:
            for m in mem:
                rx, rz = o['raw'][0] - m.raw[0], o['raw'][1] - m.raw[1]
                rd = math.hypot(rx, rz)
                if TIE < rd <= NEAR_REAL and rx * (o['wx'] - x) + rz * (o['wz'] - z) <= FOREIGN_COS * rd * math.hypot(o['wx'] - x, o['wz'] - z):
                    n += 1
        return n

    def _best_group_pos(self, mem, cands, others, side_free):
        best = None
        for (x, z) in cands:
            if all(self.feasible_at(m, x, z, side_free) for m in mem):
                pen = 0
                for o in others:
                    ox, oz = o.pos()
                    if math.hypot(ox - x, oz - z) < need(PIN_SIZE, o.S) - 1e-3:
                        pen += 1
                    if o.lmk:
                        continue
                    for m in mem:
                        rx, rz = o.raw[0] - m.raw[0], o.raw[1] - m.raw[1]
                        rd = math.hypot(rx, rz)
                        if TIE < rd <= NEAR_REAL and rx * (ox - x) + rz * (oz - z) <= 0:
                            pen += 1
                pen += self._foreign_pen(mem, x, z)
                cost = sum(math.hypot(x - m.raw[0], z - m.raw[1]) for m in mem)
                if best is None or (pen, cost) < best[0]:
                    best = ((pen, cost), x, z)
        return best

    def pick_sides(self):
        """D3：真實座標落在路面上的 A 類店家沒有真實側別。以圖釘大小檢查兩側，取離真實沿路位置較近的可行區間所在的那一側
        （原側別的間距不比另一側大 SIDE_PREFER 以上就維持原側別），並把 side、side0 都設成選定的那一側（沿路順序依此分組）"""
        for it in self.items:
            if it.cls != 'A' or not it.onroad:
                continue
            nat = it.side
            res = {}
            for sd in (nat, -nat):
                it.side = sd
                adj = [b for b in self.ctx.adjacent_blocks(it.chain, sd, *it.raw) if b != it.blk]
                best = None
                for rl in range(4):
                    for b in [it.blk] + adj:
                        reg = self.region(b, PIN_SIZE, True, rl)
                        c = self._run_cand(it, reg, PIN_SIZE) if reg is not None else None
                        if c and (best is None or c[0] < best[0]):
                            best = (c[0], rl)
                    if best:
                        break
                res[sd] = best
            pick = nat
            if res[-nat] is not None and (res[nat] is None or res[nat][0] - res[-nat][0] > SIDE_PREFER):
                pick = -nat
            it.side = it.side0 = pick

    def solve(self):
        self.pick_sides()
        for it in self.items:
            self.prepare_item(it)
        v = []
        for rnd in range(MAX_ROUNDS):
            self.relax()
            v = self.violations()
            if not v:
                return []
            bumps, merges = {}, {}
            held = False
            for kind, a, b in v:
                la, lb = self.lead_of(a), self.lead_of(b)
                big = max((la, lb), key=lambda i: (i.S, i.id))
                # 指定保持完整模型的店（PROTECT）：兩家衝突時改降另一家（另一家已是圖釘才降自己）
                if (la.id in PROTECT) != (lb.id in PROTECT):
                    other = lb if la.id in PROTECT else la
                    if other.S > PIN_SIZE + 1e-9 and not other.lmk:
                        big = other
                # 級別下限（FLOOR）：要降的那家已在下限、另一家還沒到下限，改降另一家
                if big.id in FLOOR and big.tier >= FLOOR[big.id] and not (la.lmk or lb.lmk):
                    other = lb if big is la else la
                    if other.S > PIN_SIZE + 1e-9 and other.tier < FLOOR.get(other.id, PIN_TIER):
                        big = other
                    elif other.id in FLOOR and other.tier >= FLOOR[other.id] and rnd < MAX_ROUNDS - 1:
                        held = True  # 兩家都在下限：這輪都不降，留給下一輪 relax 拉開；最後一輪仍衝突才照原規則降
                        continue
                if la.lmk or lb.lmk:
                    big = lb if la.lmk else la
                if big.S > PIN_SIZE + 1e-9:
                    bumps[big.id] = big
                else:
                    merges[(min(la.id, lb.id), max(la.id, lb.id))] = (la, lb)
            changed = held
            for _, it in sorted(bumps.items()):
                if self._bump(it):
                    self.prepare_item(it)
                    changed = True
            for _, (la, lb) in sorted(merges.items()):
                if self.lead_of(la) is not self.lead_of(lb) and self.merge(la, lb):
                    changed = True
            if not changed:
                break
        self.unresolved = sorted({(a.id, b.id) for _, a, b in v})
        return v

    def shrink_for_near(self, it):
        """D3：A 類目前級別的最近可行區間離真實沿路位置超過 FAR_GAP 時，試較小的級別（模型較小才放得進原位附近，例如大模型旁有別條路搶走「最近道路」），
        取沿路離原位最近者（同樣近取較大的模型）。這樣不會為了保留大模型把店推到幾百公尺外"""
        cur = it.tier
        best = (it.gap, cur)
        for tr in range(cur + 1, PIN_TIER + 1):
            it.tier = tr
            if self.prepare(it) and it.gap < best[0] - 1e-9:
                best = (it.gap, tr)
                if it.gap <= FAR_GAP:
                    break
        it.tier = best[1]
        self.prepare(it)

    def prepare_item(self, it):
        """依目前級別準備；放不下就降級。A 類到圖釘仍放不下時逐步放寬可放置區（不扣軌道、不扣地標、不扣島緣），
        仍不行記入 failed（降為 B 類，呼叫端 exit 1，不可默默留下）。B 類到圖釘仍無可放置區時同樣逐步放寬"""
        while True:
            if self.prepare(it):
                if it.cls == 'A' and it.onroad and it.gap > FAR_GAP and it.tier < PIN_TIER:
                    self.shrink_for_near(it)
                return
            if it.tier < PIN_TIER:
                it.tier += 1
                continue
            for rl in (1, 2, 3):
                if it.cls == 'A':
                    if self.prepare_a(it, it.S, True, rl):
                        it.rl = rl
                        return
                    continue
                reg = self.region(it.blk, it.S, True, rl)
                if reg is not None:
                    it.reg, it.rl = reg, rl
                    self._start_b(it)
                    return
            if it.cls == 'A' and not it.flip:
                # 真實側完全放不下（例如整段道路旁都是軌道帶）：翻到道路另一側再試一次，記 flip
                it.flip, it.side, it.tier, it.rl = True, -it.side, 0, 0
                continue
            if it.cls == 'A':
                self.failed.append(it.id)
                it.cls, it.demoted, it.tier = 'B', True, 0
                continue
            it.reg, it.rl = self.ctx.inner[it.blk], 3
            self._start_b(it)
            return


def classify(items, ctx):
    """A 類：地址路名（含「A 路與 B 路口」的另一條路）在同一座島有畫出，且真實座標離該路 A_REACH 以內 → A，
    取最近的路段鏈與真實座標原本的側別；顯示位置最近的畫出道路必須是 okn 之一"""
    ctx.chains_ready()
    for it in items:
        it.blk = ctx.block_of(*it.raw)
        r = ctx.address_road(it.address, it.district, it.raw[0], it.raw[1], A_REACH)
        if r:
            ch, okn, _ = r
            t, d, side = ch.project(*it.raw)
            it.cls, it.chain, it.side, it.side0, it.t0, it.okn = 'A', ch, side, side, t, okn
            it.onroad = d <= ch.hw + ON_ROAD_SLACK


def landmark_item(rec, ch, okn, side, t0, blk):
    """沿路有地址的地標：位置已定的固定項目（lmk），一般店家與它共同遵守沿路順序與間距"""
    it = It(rec, rec['address'], rec['district'])
    it.lmk, it.cls, it.chain, it.okn, it.side, it.side0, it.t0, it.blk = True, 'A', ch, okn, side, side, t0, blk
    it.fp = rec['footprint']
    it.fixed = True
    it.pinned = (rec['wx'], rec['wz'])
    it.x, it.z = it.pinned
    return it
