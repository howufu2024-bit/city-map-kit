// 極簡 TOML 讀取（第 6 階段計畫 2.6 節）：只解析 雲端設定檔（Worker 的 toml）用得到的子集，不引入任何套件。
// 支援：註解（# 開頭或行尾，引號內的 # 不算）、[區段]、[[陣列表]]、`鍵 = 值`（基本字串、單引號字串、數字、布林）、
// 單行與多行的行內陣列／行內表（值以原文字串保留，不展開）。不支援：多行字串、點號鍵、日期。
// 解析不了的行記入 errors，不拋錯；呼叫端自行決定要不要當成設定檔不合格。
//
// parseToml(text) → { root: {鍵: 值}, sections: { 區段名: {鍵: 值} }, arrays: { 陣列表名: [ {鍵: 值} ] }, errors: [字串] }
// 值：字串回字串、數字回 number、布林回 boolean，行內陣列或行內表回 { raw: "原文" }。

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
}

// 行內括號深度變化（略過引號內的括號）
function depthDelta(s) {
  let quote = null;
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") d++;
    else if (c === "]" || c === "}") d--;
  }
  return d;
}

function parseValue(raw) {
  const v = raw.trim();
  if (v.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"$/.exec(v);
    if (!m) throw new Error("字串未正確結束");
    return m[1].replace(/\\(["\\nrt])/g, (_, ch) => ({ n: "\n", r: "\r", t: "\t" })[ch] ?? ch);
  }
  if (v.startsWith("'")) {
    const m = /^'([^']*)'$/.exec(v);
    if (!m) throw new Error("字串未正確結束");
    return m[1];
  }
  if (v === "true") return true;
  if (v === "false") return false;
  if (v.startsWith("[") || v.startsWith("{")) return { raw: v };
  if (/^[+-]?\d[\d_]*(\.\d+)?$/.test(v)) return Number(v.replace(/_/g, ""));
  throw new Error("無法辨識的值");
}

export function parseToml(text) {
  const out = { root: {}, sections: {}, arrays: {}, errors: [] };
  let cur = out.root;
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]).trim();
    if (!line) continue;
    let m = /^\[\[\s*([A-Za-z0-9_.-]+)\s*\]\]$/.exec(line);
    if (m) {
      const item = {};
      (out.arrays[m[1]] ??= []).push(item);
      cur = item;
      continue;
    }
    m = /^\[\s*([A-Za-z0-9_.-]+)\s*\]$/.exec(line);
    if (m) {
      cur = out.sections[m[1]] ??= {};
      continue;
    }
    m = /^([A-Za-z0-9_-]+|"[^"]+")\s*=\s*(.*)$/.exec(line);
    if (!m) {
      out.errors.push(`第 ${i + 1} 行無法解析`);
      continue;
    }
    let rest = m[2];
    let depth = depthDelta(rest);
    const startLine = i + 1;
    while (depth > 0 && i + 1 < lines.length) {
      i++;
      const more = stripComment(lines[i]).trim();
      rest += " " + more;
      depth += depthDelta(more);
    }
    try {
      cur[m[1].replace(/^"|"$/g, "")] = parseValue(rest);
    } catch (e) {
      out.errors.push(`第 ${startLine} 行：${e.message}`);
    }
  }
  return out;
}
