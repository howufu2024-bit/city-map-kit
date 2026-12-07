// 手機 bottom sheet（docs/STAGE3-SPEC.md 第七節）：寬 800 px 以下時，側欄與詳情卡改成可拖曳的底部面板，三段高度（SHEET.levels）。
// 拖曳把手或面板頂部可上下拉；放開時依位置與速度吸附到最近的一段。點把手在第一、二段之間切換。
import { SHEET, RENDER } from "./params.js";

const mq = matchMedia(RENDER.mobileQuery);
export const isMobile = () => mq.matches;

export function createSheet(el, { grab, start = 0, onChange }) {
  const app = document.getElementById("app");
  const levels = SHEET.levels;
  let level = start;
  let drag = null;
  const px = (l) => Math.round(app.clientHeight * levels[l]);

  function apply(h) {
    el.style.setProperty("--sh", `${h}px`);
  }
  function set(l, notify = true) {
    level = Math.max(0, Math.min(levels.length - 1, l));
    el.dataset.level = String(level);
    if (mq.matches) apply(px(level));
    if (notify && onChange) onChange(level, px(level));
  }

  const skip = (t) => t.closest("input, a, .no-drag, .panel-body button, .card-body button, .card-close");
  grab.addEventListener("pointerdown", (e) => {
    if (!mq.matches || e.button > 0) return;
    const onGrip = e.target.closest(".sheet-grip");
    if (!onGrip && skip(e.target)) return;
    drag = { y: e.clientY, h: el.getBoundingClientRect().height, t: performance.now(), moved: false, onGrip, samples: [[performance.now(), e.clientY]] };
    try {
      grab.setPointerCapture(e.pointerId);
    } catch {
      /* 合成事件或已結束的指標無法擷取，拖曳仍以 pointermove 處理 */
    }
  });
  grab.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dy) < 6) return;
    drag.moved = true;
    el.classList.add("dragging");
    const h = Math.max(px(0) * 0.7, Math.min(px(levels.length - 1), drag.h - dy));
    apply(h);
    drag.samples.push([performance.now(), e.clientY]);
    if (drag.samples.length > 5) drag.samples.shift();
  });
  const end = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    el.classList.remove("dragging");
    if (!d.moved) {
      if (d.onGrip) set(level === 0 ? 1 : 0);
      return;
    }
    const [t0, y0] = d.samples[0];
    const v = (e.clientY - y0) / Math.max(1, performance.now() - t0);
    const h = el.getBoundingClientRect().height;
    let best = 0;
    levels.forEach((_, i) => {
      if (Math.abs(px(i) - h) < Math.abs(px(best) - h)) best = i;
    });
    // 快速甩動：往上取比目前高度高的下一段，往下取比目前高度低的下一段
    if (Math.abs(v) > SHEET.flingSpeed) {
      const idx = levels.map((_, i) => i);
      best = v < 0 ? idx.find((i) => px(i) > h + 1) ?? levels.length - 1 : idx.reverse().find((i) => px(i) < h - 1) ?? 0;
    }
    set(best);
  };
  grab.addEventListener("pointerup", end);
  grab.addEventListener("pointercancel", end);
  mq.addEventListener("change", () => {
    if (!mq.matches) el.style.removeProperty("--sh");
    set(level);
  });
  window.addEventListener("resize", () => mq.matches && set(level, true));
  set(start, false);

  return {
    get level() {
      return level;
    },
    set,
    height: () => px(level),
  };
}
