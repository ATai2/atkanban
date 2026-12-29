/*
 * Lightweight YAML frontmatter and wikilink parser.
 * No external YAML dependency: implements a closed, well-defined YAML subset.
 */

export interface ParsedDocument {
  frontmatter: Record<string, unknown>;
  body: string;
  links: string[];
}

export class FrontmatterParseError extends Error {
  readonly line: number;

  constructor(message: string, line = 0) {
    super(line > 0 ? `第 ${line} 行：${message}` : message);
    this.name = "FrontmatterParseError";
    this.line = line;
  }
}

interface SourceLine {
  indent: number;
  text: string;
  lineNo: number;
}

const NUMBER_PATTERN = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const NULL_PATTERN = /^(?:null|Null|NULL|~)$/;
const BOOL_PATTERN = /^(?:true|True|TRUE|false|False|FALSE)$/;
const PLAIN_KEY_PATTERN = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:(?:\s+(.*)|\s*)$/;
const QUOTED_KEY_PATTERN = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*:(?:\s+(.*)|\s*)$/;
const NEEDS_QUOTE_PATTERN = /[:#\[\]{},&*!|>'"%@`\\\n\r\t]|(?:^[\s-])|(?:\s$)/;

function stripComment(text: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === '"') {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") {
        i += 1;
      } else if (ch === "'") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text.trimEnd();
}

function parseDoubleQuoted(text: string, lineNo: number): string {
  let out = "";
  for (let i = 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      const tail = stripComment(text.slice(i + 1));
      if (tail !== "") {
        throw new FrontmatterParseError("双引号字符串后存在非法内容", lineNo);
      }
      return out;
    }
    if (ch === "\\") {
      const next = text[i + 1];
      if (next === undefined) {
        throw new FrontmatterParseError("双引号字符串转义不完整", lineNo);
      }
      switch (next) {
        case '"':
          out += '"';
          break;
        case "\\":
          out += "\\";
          break;
        case "n":
          out += "\n";
          break;
        case "r":
          out += "\r";
          break;
        case "t":
          out += "\t";
          break;
        case "0":
          out += "\0";
          break;
        case "u": {
          const hex = text.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            throw new FrontmatterParseError("无效的 Unicode 转义序列", lineNo);
          }
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
          break;
        }
        default:
          throw new FrontmatterParseError(`不支持的转义字符 \\${next}`, lineNo);
      }
      i += 1;
      continue;
    }
    out += ch;
  }
  throw new FrontmatterParseError("双引号字符串未闭合", lineNo);
}

function parseSingleQuoted(text: string, lineNo: number): string {
  let out = "";
  for (let i = 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "'") {
      if (text[i + 1] === "'") {
        out += "'";
        i += 1;
        continue;
      }
      const tail = stripComment(text.slice(i + 1));
      if (tail !== "") {
        throw new FrontmatterParseError("单引号字符串后存在非法内容", lineNo);
      }
      return out;
    }
    out += ch;
  }
  throw new FrontmatterParseError("单引号字符串未闭合", lineNo);
}

function splitTopLevel(text: string, delimiter: string, lineNo: number): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === '"') {
      current += ch;
      if (ch === "\\" && i + 1 < text.length) {
        i += 1;
        current += text[i];
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      current += ch;
      if (ch === "'" && text[i + 1] === "'") {
        i += 1;
        current += "'";
      } else if (ch === "'") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "[" || ch === "{") {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === "]" || ch === "}") {
      depth -= 1;
      if (depth < 0) {
        throw new FrontmatterParseError("集合括号不匹配", lineNo);
      }
      current += ch;
      continue;
    }
    if (ch === delimiter && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (quote !== null) {
    throw new FrontmatterParseError("集合中的引号未闭合", lineNo);
  }
  if (depth !== 0) {
    throw new FrontmatterParseError("集合括号未闭合", lineNo);
  }
  parts.push(current.trim());
  return parts;
}

function parseFlowSequence(text: string, lineNo: number): unknown[] {
  if (!text.startsWith("[") || !text.endsWith("]")) {
    throw new FrontmatterParseError("行内数组缺少方括号或括号未闭合", lineNo);
  }
  const inner = text.slice(1, -1).trim();
  if (inner === "") {
    return [];
  }
  const parts = splitTopLevel(inner, ",", lineNo);
  return parts
    .filter((part) => part !== "")
    .map((part) => parseScalar(part, lineNo));
}

function parseFlowMapping(text: string, lineNo: number): Record<string, unknown> {
  if (!text.startsWith("{") || !text.endsWith("}")) {
    throw new FrontmatterParseError("行内映射缺少花括号或括号未闭合", lineNo);
  }
  const inner = text.slice(1, -1).trim();
  const result: Record<string, unknown> = {};
  if (inner === "") {
    return result;
  }
  for (const part of splitTopLevel(inner, ",", lineNo)) {
    if (part === "") {
      continue;
    }
    const kv = splitTopLevel(part, ":", lineNo);
    if (kv.length !== 2) {
      throw new FrontmatterParseError("行内映射项必须为 key: value 形式", lineNo);
    }
    const key = parseKey(kv[0], lineNo);
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      throw new FrontmatterParseError(`重复的键 ${key}`, lineNo);
    }
    result[key] = parseScalar(kv[1], lineNo);
  }
  return result;
}

function parseKey(raw: string, lineNo: number): string {
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new FrontmatterParseError("缺少键名", lineNo);
  }
  if (trimmed.startsWith('"')) {
    return parseDoubleQuoted(trimmed, lineNo);
  }
  if (trimmed.startsWith("'")) {
    return parseSingleQuoted(trimmed, lineNo);
  }
  if (/[\s\[\]{}:#]/.test(trimmed)) {
    throw new FrontmatterParseError(`非法键名 ${trimmed}`, lineNo);
  }
  return trimmed;
}

function parseScalar(raw: string, lineNo: number): unknown {
  const text = stripComment(raw).trim();
  if (text === "") {
    return null;
  }
  if (text.startsWith('"')) {
    return parseDoubleQuoted(text, lineNo);
  }
  if (text.startsWith("'")) {
    return parseSingleQuoted(text, lineNo);
  }
  if (text.startsWith("[")) {
    return parseFlowSequence(text, lineNo);
  }
  if (text.startsWith("{")) {
    return parseFlowMapping(text, lineNo);
  }
  if (NULL_PATTERN.test(text)) {
    return null;
  }
  if (BOOL_PATTERN.test(text)) {
    return text.toLowerCase() === "true";
  }
  if (NUMBER_PATTERN.test(text)) {
    return Number(text);
  }
  if (/:\s|\s#/.test(text)) {
    throw new FrontmatterParseError("未加引号的标量中包含冒号或注释", lineNo);
  }
  return text;
}

function parseKeyValue(text: string, lineNo: number): { key: string; valueRaw: string } {
  const quotedMatch = QUOTED_KEY_PATTERN.exec(text);
  if (quotedMatch) {
    return { key: parseKey(quotedMatch[1], lineNo), valueRaw: (quotedMatch[2] ?? "").trim() };
  }
  const plainMatch = PLAIN_KEY_PATTERN.exec(text);
  if (plainMatch) {
    return { key: parseKey(plainMatch[1], lineNo), valueRaw: (plainMatch[2] ?? "").trim() };
  }
  throw new FrontmatterParseError("无法识别的键值行，应为 key: value 或 - item 形式", lineNo);
}

function isSequenceLine(line: SourceLine): boolean {
  return line.text === "-" || line.text.startsWith("- ");
}

function parseBlock(
  lines: readonly SourceLine[],
  start: number,
  indent: number,
): { value: unknown; next: number } {
  if (start >= lines.length || lines[start].indent !== indent) {
    throw new FrontmatterParseError("YAML 缩进不一致", start < lines.length ? lines[start].lineNo : 0);
  }

  if (isSequenceLine(lines[start])) {
    const items: unknown[] = [];
    let i = start;
    while (i < lines.length && lines[i].indent === indent && isSequenceLine(lines[i])) {
      const line = lines[i];
      const itemText = line.text.slice(1).trim();
      i += 1;
      if (itemText === "") {
        if (i < lines.length && lines[i].indent > indent) {
          const nested = parseBlock(lines, i, lines[i].indent);
          items.push(nested.value);
          i = nested.next;
        } else {
          items.push(null);
        }
        continue;
      }
      if (itemText.startsWith("- ")) {
        throw new FrontmatterParseError("嵌套列表缩进错误", line.lineNo);
      }
      if (QUOTED_KEY_PATTERN.test(itemText) || PLAIN_KEY_PATTERN.test(itemText)) {
        const inline = parseKeyValue(itemText, line.lineNo);
        const obj: Record<string, unknown> = {};
        if (inline.valueRaw === "") {
          if (i < lines.length && lines[i].indent > indent + 2) {
            const nested = parseBlock(lines, i, lines[i].indent);
            obj[inline.key] = nested.value;
            i = nested.next;
          } else {
            obj[inline.key] = null;
          }
        } else {
          obj[inline.key] = parseScalar(inline.valueRaw, line.lineNo);
        }
        items.push(obj);
      } else {
        items.push(parseScalar(itemText, line.lineNo));
      }
    }
    return { value: items, next: i };
  }

  const mapping: Record<string, unknown> = {};
  let i = start;
  while (i < lines.length && lines[i].indent === indent) {
    const line = lines[i];
    if (isSequenceLine(line)) {
      break;
    }
    const { key, valueRaw } = parseKeyValue(line.text, line.lineNo);
    if (Object.prototype.hasOwnProperty.call(mapping, key)) {
      throw new FrontmatterParseError(`重复的键 ${key}`, line.lineNo);
    }
    i += 1;
    const cleanRaw = stripComment(valueRaw).trim();
    if (cleanRaw === "") {
      if (i < lines.length && lines[i].indent > indent) {
        const nested = parseBlock(lines, i, lines[i].indent);
        mapping[key] = nested.value;
        i = nested.next;
      } else if (i < lines.length && lines[i].indent === indent && isSequenceLine(lines[i])) {
        const nested = parseBlock(lines, i, indent);
        mapping[key] = nested.value;
        i = nested.next;
      } else {
        mapping[key] = null;
      }
    } else {
      const parsed = parseScalar(cleanRaw, line.lineNo);
      // schema_version is a string version identifier; keep e.g. 1.0 verbatim.
      if (key === "schema_version" && typeof parsed === "number" && !cleanRaw.startsWith('"') && !cleanRaw.startsWith("'")) {
        mapping[key] = cleanRaw;
      } else {
        mapping[key] = parsed;
      }
    }
  }
  return { value: mapping, next: i };
}

function parseYamlMapping(yamlText: string): Record<string, unknown> {
  const rawLines = yamlText.split("\n");
  const lines: SourceLine[] = [];
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const raw = rawLines[idx];
    const match = /^([ \t]*)(.*)$/.exec(raw);
    const indentPart = match ? match[1] : "";
    if (indentPart.includes("\t")) {
      throw new FrontmatterParseError("YAML 缩进不允许使用制表符", idx + 1);
    }
    const content = stripComment(match ? match[2] : raw).trimEnd();
    if (content.trim() === "") {
      continue;
    }
    lines.push({ indent: indentPart.length, text: content.trimEnd(), lineNo: idx + 1 });
  }
  if (lines.length === 0) {
    return {};
  }
  if (lines[0].indent !== 0) {
    throw new FrontmatterParseError("顶层字段不允许缩进", lines[0].lineNo);
  }
  const result = parseBlock(lines, 0, 0);
  if (result.next < lines.length) {
    throw new FrontmatterParseError("YAML 缩进或列表结构错误", lines[result.next].lineNo);
  }
  if (typeof result.value !== "object" || result.value === null || Array.isArray(result.value)) {
    throw new FrontmatterParseError("frontmatter 顶层必须是键值映射");
  }
  return result.value as Record<string, unknown>;
}

export function parseDocument(content: string): ParsedDocument {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let start = 0;
  while (start < lines.length && lines[start].trim() === "") {
    start += 1;
  }
  if (start >= lines.length || lines[start].trim() !== "---") {
    throw new FrontmatterParseError("文件缺少 YAML frontmatter 起始分隔符 ---", start + 1);
  }
  let end = -1;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^(?:---|\.\.\.)\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  if (end === -1) {
    throw new FrontmatterParseError("YAML frontmatter 未闭合，缺少结束分隔符 ---", start + 1);
  }
  const yamlText = lines.slice(start + 1, end).join("\n");
  const body = lines.slice(end + 1).join("\n");
  const frontmatter = parseYamlMapping(yamlText);
  return { frontmatter, body, links: extractLinks(body) };
}

export function parseFrontmatter(content: string): Record<string, unknown> {
  return parseDocument(content).frontmatter;
}

export function extractLinks(body: string): string[] {
  const lines = body.split("\n");
  let inFence = false;
  const cleaned: string[] = [];
  for (const line of lines) {
    if (/^[ \t]*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      cleaned.push("");
      continue;
    }
    cleaned.push(inFence ? "" : line);
  }
  const withoutInlineCode = cleaned.join("\n").replace(/`[^`\n]*`/g, "");
  const links = new Set<string>();
  const pattern = /(?<!\\)\[\[([^\[\]\n]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(withoutInlineCode)) !== null) {
    const raw = match[1];
    const target = raw.split("|")[0].split("#")[0].trim();
    if (target !== "") {
      links.add(target);
    }
  }
  return [...links];
}

export function serializeScalar(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("无法序列化非有限数字");
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializeScalar(item)).join(", ")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    return `{${entries.map(([k, v]) => `${serializeScalar(k)}: ${serializeScalar(v)}`).join(", ")}}`;
  }
  const str = String(value);
  if (
    str === "" ||
    NEEDS_QUOTE_PATTERN.test(str) ||
    NULL_PATTERN.test(str) ||
    BOOL_PATTERN.test(str) ||
    NUMBER_PATTERN.test(str) ||
    str.startsWith("-")
  ) {
    return `"${str
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replace(/\t/g, "\\t")}"`;
  }
  return str;
}
