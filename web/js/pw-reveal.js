// 密碼欄位的「顯示／隱藏」按鈕（後台登入、首次設定、建立帳號共用）。
// 用法：label 內原本放 input 的位置改放 revealable(input)。按鈕為 type="button"，不會送出表單；
// aria-pressed 與 aria-label 隨狀態切換，鍵盤可操作。只切換 input.type，不讀取、不傳送密碼內容。
const SVG_NS = "http://www.w3.org/2000/svg";

function eyeIcon(open) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const shapes = [
    ["path", { d: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" }],
    ["circle", { cx: "12", cy: "12", r: "3" }],
  ];
  if (!open) shapes.push(["line", { x1: "3", y1: "3", x2: "21", y2: "21" }]);
  for (const [tag, attrs] of shapes) {
    const s = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
    svg.append(s);
  }
  return svg;
}

export function revealable(input) {
  const wrap = document.createElement("span");
  wrap.className = "pw-wrap";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "pw-toggle";
  const render = () => {
    const shown = input.type === "text";
    btn.setAttribute("aria-pressed", shown ? "true" : "false");
    btn.setAttribute("aria-label", shown ? "隱藏內容" : "顯示內容");
    btn.title = shown ? "隱藏內容" : "顯示內容";
    // 圖示表示按下去的動作：隱藏中畫睜眼（按了會顯示）、顯示中畫加斜線的眼睛（按了會隱藏）
    btn.replaceChildren(eyeIcon(!shown));
  };
  btn.addEventListener("click", (ev) => {
    ev.preventDefault();
    input.type = input.type === "password" ? "text" : "password";
    render();
    input.focus();
  });
  render();
  wrap.append(input, btn);
  return wrap;
}
