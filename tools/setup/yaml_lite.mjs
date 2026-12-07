// 極簡 YAML 讀取（第 6 階段計畫 0.3 第 8 點、2.10 節）：只支援 GitHub Actions workflow 用到的子集，不引入任何套件。
// 支援：對映、序列（含 `- 鍵: 值` 的項目）、`|` 與 `|-` 區塊字串、雙引號與單引號字串、純量（布林、null、數字、字串）、整行與行尾註解、開頭的 `---`。
// 不支援（一律丟 YamlLiteError，CLI exit 2）：錨點 &、別名 *、標籤 !、流式集合 [..] 與 {..}、`>` 折疊字串、多行引號與多行純量、複雜鍵 `? `、tab 縮排、重複鍵、多文件。
// 解析結果與 js-yaml（YAML 1.2 預設綱要）對本專案的 workflow 檔逐值相同，由 test_check_workflow.mjs 交叉比對。
//
//   parseYaml(text) -> 物件
//   node tools/setup/yaml_lite.mjs <檔>   印出 JSON；不支援的語法 exit 2
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export class YamlLiteError extends Error {
  constructor(msg, line) {
    super(line ? `第 ${line} 行：${msg}` : msg);
    this.name = "YamlLiteError";
    this.exitCode = 2;
  }
}

const isBlank = (s) => s.trim() === "";
const isComment = (s) => s.trim().startsWith("#");

// 去除行尾註解（引號外、前面為空白的 #）。回傳去尾端空白後的字串
function stripComment(s) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (q === '"' && c === "\\") i++;
      else if (c === q) {
        if (q === "'" && s[i + 1] === "'") i++;
        else q = null;
      }
    } else if ((c === '"' || c === "'") && (i === 0 || /[\s:\-,\[{]/.test(s[i - 1]))) q = c;
    else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).replace(/\s+$/, "");
  }
  return s.replace(/\s+$/, "");
}

function parseDouble(s, line) {
  let out = "";
  let i = 1;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '"') break;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = s[++i];
    const map = { n: "\n", t: "\t", r: "\r", "0": "\0", '"': '"', "/": "/", "\\": "\\", " ": " ", a: "\x07", b: "\b", e: "\x1b", f: "\f", v: "\v" };
    if (n in map) out += map[n];
    else if (n === "x" || n === "u" || n === "U") {
      const len = n === "x" ? 2 : n === "u" ? 4 : 8;
      const hex = s.slice(i + 1, i + 1 + len);
      if (!new RegExp(`^[0-9a-fA-F]{${len}}$`).test(hex)) throw new YamlLiteError("不合法的跳脫序列", line);
      out += String.fromCodePoint(parseInt(hex, 16));
      i += len;
    } else throw new YamlLiteError(`不支援的跳脫序列 \\${n ?? ""}`, line);
  }
  if (i >= s.length) throw new YamlLiteError("雙引號字串沒有結尾（多行引號不支援）", line);
  if (s.slice(i + 1).trim() !== "") throw new YamlLiteError("引號字串後有多餘內容", line);
  return out;
}

function parseSingle(s, line) {
  let out = "";
  let i = 1;
  for (; i < s.length; i++) {
    if (s[i] === "'") {
      if (s[i + 1] === "'") {
        out += "'";
        i++;
      } else break;
    } else out += s[i];
  }
  if (i >= s.length) throw new YamlLiteError("單引號字串沒有結尾（多行引號不支援）", line);
  if (s.slice(i + 1).trim() !== "") throw new YamlLiteError("引號字串後有多餘內容", line);
  return out;
}

const INT = /^[-+]?(0|[1-9][0-9]*)$/;
const FLOAT = /^[-+]?(0|[1-9][0-9]*)\.[0-9]+([eE][-+]?[0-9]+)?$|^[-+]?(0|[1-9][0-9]*)([eE][-+]?[0-9]+)$/;

// 行內純量：已去註解、去前後空白、非空
function scalar(raw, line) {
  const s = raw;
  const c = s[0];
  if (c === '"') return parseDouble(s, line);
  if (c === "'") return parseSingle(s, line);
  if (c === "&") throw new YamlLiteError("不支援錨點（&）", line);
  if (c === "*") throw new YamlLiteError("不支援別名（*）", line);
  if (c === "!") throw new YamlLiteError("不支援標籤（!）", line);
  if (c === "[" || c === "{") throw new YamlLiteError("不支援流式集合（[ ] 與 { }）", line);
  if (c === ">") throw new YamlLiteError("不支援折疊字串（>）", line);
  if (c === "|") throw new YamlLiteError("區塊字串標記後只能接 -、+ 或換行", line);
  if (c === "%" || c === "@" || c === "`") throw new YamlLiteError(`保留字元開頭的純量不支援：${c}`, line);
  if (c === "?" && (s.length === 1 || s[1] === " ")) throw new YamlLiteError("不支援複雜鍵（?）", line);
  if (/: |:$/.test(s)) throw new YamlLiteError("純量內含「: 」（YAML 不允許，請加引號）", line);
  if (s === "~" || s === "null" || s === "Null" || s === "NULL") return null;
  if (s === "true" || s === "True" || s === "TRUE") return true;
  if (s === "false" || s === "False" || s === "FALSE") return false;
  if (INT.test(s)) return Number(s);
  if (FLOAT.test(s)) return Number(s);
  return s;
}

// 切出對映的鍵：回傳 { key, rest }，不是 `鍵: 值` 形式回傳 null
function splitKey(text, line) {
  let key;
  let i;
  if (text[0] === '"' || text[0] === "'") {
    const q = text[0];
    i = 1;
    for (; i < text.length; i++) {
      if (q === '"' && text[i] === "\\") i++;
      else if (text[i] === q) {
        if (q === "'" && text[i + 1] === "'") i++;
        else break;
      }
    }
    if (i >= text.length) return null;
    const after = text.slice(i + 1);
    if (!/^\s*:(\s|$)/.test(after)) return null;
    key = q === '"' ? parseDouble(text.slice(0, i + 1), line) : parseSingle(text.slice(0, i + 1), line);
    return { key, rest: after.replace(/^\s*:/, "").trim() };
  }
  const m = /^(.*?)(?::)(\s+|$)/.exec(text);
  if (!m) return null;
  key = m[1].trim();
  if (key === "") throw new YamlLiteError("空的鍵", line);
  if (/^[&*!\[{]/.test(key)) throw new YamlLiteError("不支援的鍵語法（錨點、別名、標籤或流式集合）", line);
  return { key, rest: text.slice(m[0].length).trim() };
}

export function parseYaml(text) {
  const src = String(text).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < src.length; i++) if (/^[ ]*\t/.test(src[i])) throw new YamlLiteError("縮排不得使用 tab", i + 1);
  let pos = 0;
  if (src.length && src[0].trim() === "---") pos = 1;
  const indentOf = (s) => s.length - s.trimStart().length;

  // 跳過空行與整行註解，回傳下一個有內容的行索引（或 -1）
  const skip = (p) => {
    while (p < src.length && (isBlank(src[p]) || isComment(src[p]))) p++;
    if (p < src.length && /^(---|\.\.\.)(\s|$)/.test(src[p])) throw new YamlLiteError("不支援多文件", p + 1);
    return p < src.length ? p : -1;
  };

  function blockScalar(header, parentIndent, line) {
    // header：`|`、`|-`、`|+`（其後只能有空白與註解）
    const chomp = header[1] === "-" ? "strip" : header[1] === "+" ? "keep" : "clip";
    const lines = [];
    let blockIndent = -1;
    while (pos < src.length) {
      const l = src[pos];
      if (isBlank(l)) {
        lines.push(null);
        pos++;
        continue;
      }
      const ind = indentOf(l);
      if (blockIndent < 0) {
        if (ind <= parentIndent) break;
        blockIndent = ind;
      }
      if (ind < blockIndent) break;
      lines.push(l.slice(blockIndent));
      pos++;
    }
    // 尾端空行不屬於內容（clip 與 strip 去掉；keep 保留換行）
    let trailing = 0;
    while (lines.length && lines[lines.length - 1] === null) {
      lines.pop();
      trailing++;
    }
    const body = lines.map((l) => (l === null ? "" : l)).join("\n");
    if (lines.length === 0) return chomp === "keep" ? "\n".repeat(trailing) : "";
    if (chomp === "strip") return body;
    if (chomp === "keep") return body + "\n" + "\n".repeat(trailing);
    return body + "\n";
  }

  function parseNode(minIndent) {
    const p = skip(pos);
    if (p < 0) return null;
    pos = p;
    const ind = indentOf(src[p]);
    if (ind < minIndent) return null;
    const t = src[p].trim();
    if (t === "-" || t.startsWith("- ")) return parseSeq(ind);
    return parseMap(ind);
  }

  // 解析一個「值」：rest 為鍵後或 `- ` 後的剩餘文字；parentIndent 為其所屬結構的縮排
  function parseValue(rest, parentIndent, line, allowSameIndentSeq) {
    const clean = stripComment(rest).trim();
    if (clean === "") {
      pos++;
      const p = skip(pos);
      if (p < 0) return null;
      const ind = indentOf(src[p]);
      const t = src[p].trim();
      if (ind > parentIndent) {
        pos = p;
        return parseNode(ind);
      }
      if (allowSameIndentSeq && ind === parentIndent && (t === "-" || t.startsWith("- "))) {
        pos = p;
        return parseSeq(ind);
      }
      return null;
    }
    if (clean[0] === "|") {
      if (!/^\|[-+]?$/.test(clean)) throw new YamlLiteError("區塊字串標記不支援縮排指示符", line);
      pos++;
      return blockScalar(clean, parentIndent, line);
    }
    const v = scalar(clean, line);
    pos++;
    return v;
  }

  function parseMap(indent) {
    const obj = {};
    for (;;) {
      const p = skip(pos);
      if (p < 0) break;
      const ind = indentOf(src[p]);
      if (ind < indent) break;
      if (ind > indent) throw new YamlLiteError("縮排不一致", p + 1);
      const t = src[p].trim();
      if (t === "-" || t.startsWith("- ")) break;
      pos = p;
      const kv = splitKey(stripComment(t), p + 1);
      if (!kv) throw new YamlLiteError("預期 `鍵: 值`", p + 1);
      if (Object.prototype.hasOwnProperty.call(obj, kv.key)) throw new YamlLiteError(`重複的鍵：${kv.key}`, p + 1);
      // 鍵行中的註解已被去除；區塊字串標記需要看原始行尾（`|` 後可接註解）
      obj[kv.key] = parseValue(kv.rest, indent, p + 1, true);
    }
    return obj;
  }

  function parseSeq(indent) {
    const arr = [];
    for (;;) {
      const p = skip(pos);
      if (p < 0) break;
      const ind = indentOf(src[p]);
      if (ind < indent) break;
      if (ind > indent) throw new YamlLiteError("縮排不一致", p + 1);
      const t = src[p].trim();
      if (!(t === "-" || t.startsWith("- "))) break;
      const rest = t === "-" ? "" : t.slice(2);
      const lead = t === "-" ? 1 : 2 + (rest.length - rest.trimStart().length);
      const restTrim = rest.trimStart();
      const line = p + 1;
      if (restTrim === "" || isComment(restTrim)) {
        pos = p + 1;
        const q = skip(pos);
        if (q >= 0 && indentOf(src[q]) > indent) {
          pos = q;
          arr.push(parseNode(indentOf(src[q])));
        } else arr.push(null);
        continue;
      }
      const noComment = stripComment(restTrim);
      const kv = noComment[0] === "-" && (noComment === "-" || noComment.startsWith("- ")) ? null : splitKey(noComment, line);
      if (kv) {
        // `- 鍵: 值`：把這一行改寫成以項目內容為起點的對映，縮排為 `- ` 之後的欄位
        const childIndent = indent + lead;
        src[p] = " ".repeat(childIndent) + restTrim;
        pos = p;
        arr.push(parseMap(childIndent));
      } else if (noComment[0] === "-" && (noComment === "-" || noComment.startsWith("- "))) {
        throw new YamlLiteError("不支援巢狀的同行序列（- - ）", line);
      } else {
        const clean = noComment.trim();
        if (clean[0] === "|") throw new YamlLiteError("序列項目的區塊字串不支援", line);
        arr.push(scalar(clean, line));
        pos = p + 1;
      }
    }
    return arr;
  }

  const first = skip(pos);
  if (first < 0) return null;
  const root = parseNode(0);
  const rest = skip(pos);
  if (rest >= 0) throw new YamlLiteError("無法解析的內容（縮排或結構錯誤）", rest + 1);
  return root;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const file = process.argv[2];
  if (!file) {
    process.stderr.write("用法：node tools/setup/yaml_lite.mjs <檔>\n");
    process.exit(2);
  }
  try {
    process.stdout.write(JSON.stringify(parseYaml(readFileSync(file, "utf8")), null, 2) + "\n");
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(e instanceof YamlLiteError ? 2 : 1);
  }
}
