// sk-hub-mcp — ツール引数の検証（厳格なスキーマ。依存なしの小さな検証器）
//   * 未知のキーは拒否・型・長さ・列挙・日付の実在を確かめる
//   * 文字列は cleanText（改行の正規化・制御文字の除去・前後の空白落とし）を通す
//   * 失敗は ToolError("invalid_arguments")。ツール実行の失敗は HTTP 200 の isError で返す（worker.js）

import { cleanText, byteLength } from "./http.js";

export class ToolError extends Error {
  constructor(code, message = "") {
    super(message || code);
    this.name = "ToolError";
    this.code = code;
  }
}

export function fail(code, message = "") {
  throw new ToolError(code, message);
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
// 実在する日付（2026-02-30 などは駄目。年の範囲は 1970〜9999）
export function isValidYmd(value) {
  if (typeof value !== "string") return false;
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 1970 || y > 9999 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export function isValidTime(value) {
  return typeof value === "string" && TIME_RE.test(value);
}

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export function isValidColor(value) {
  return typeof value === "string" && COLOR_RE.test(value);
}

// フィールドの型（JSON Schema の inputSchema とは別に、サーバー側の検証用に持つ）
export const D = {
  string(opts = {}) { return { kind: "string", ...opts }; },
  date(opts = {}) { return { kind: "date", ...opts }; },
  time(opts = {}) { return { kind: "time", ...opts }; },
  color(opts = {}) { return { kind: "color", ...opts }; },
  int(opts = {}) { return { kind: "int", ...opts }; },
  bool(opts = {}) { return { kind: "bool", ...opts }; },
  enum(values, opts = {}) { return { kind: "enum", values, ...opts }; },
  object(fields, opts = {}) { return { kind: "object", fields, ...opts }; }
};

function bad(message) {
  throw new ToolError("invalid_arguments", message);
}

function checkField(name, value, spec) {
  if (value === null) {
    if (spec.nullable) return null;
    bad(`${name}: null is not allowed`);
  }
  switch (spec.kind) {
    case "string": {
      if (typeof value !== "string") bad(`${name}: must be a string`);
      const s = cleanText(value);
      if (s === null) bad(`${name}: must be a string`);
      const max = spec.max === undefined ? 1000 : spec.max;
      const min = spec.min === undefined ? 0 : spec.min;
      if (s.length > max) bad(`${name}: too long (max ${max})`);
      if (byteLength(s) > max * 4) bad(`${name}: too long`);
      if (s.length < min) bad(`${name}: too short (min ${min})`);
      if (spec.pattern && !spec.pattern.test(s)) bad(`${name}: invalid format`);
      return s;
    }
    case "date": {
      if (!isValidYmd(value)) bad(`${name}: must be a real date (YYYY-MM-DD)`);
      return value;
    }
    case "time": {
      if (!isValidTime(value)) bad(`${name}: must be HH:MM`);
      return value;
    }
    case "color": {
      if (!isValidColor(value)) bad(`${name}: must be #RRGGBB`);
      return value;
    }
    case "int": {
      if (typeof value !== "number" || !Number.isInteger(value)) bad(`${name}: must be an integer`);
      if (spec.min !== undefined && value < spec.min) bad(`${name}: too small (min ${spec.min})`);
      if (spec.max !== undefined && value > spec.max) bad(`${name}: too large (max ${spec.max})`);
      return value;
    }
    case "bool": {
      if (typeof value !== "boolean") bad(`${name}: must be a boolean`);
      return value;
    }
    case "enum": {
      if (!spec.values.includes(value)) bad(`${name}: must be one of ${spec.values.join(", ")}`);
      return value;
    }
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) bad(`${name}: must be an object`);
      const out = validateObject(value, spec.fields, `${name}.`);
      if (spec.minKeys !== undefined && Object.keys(out).length < spec.minKeys) bad(`${name}: at least ${spec.minKeys} field is required`);
      return out;
    }
    default:
      bad(`${name}: unsupported schema`);
  }
  return undefined;
}

function validateObject(input, fields, prefix = "") {
  if (!input || typeof input !== "object" || Array.isArray(input)) bad(`${prefix ? prefix.slice(0, -1) : "arguments"}: must be an object`);
  for (const key of Object.keys(input)) {
    if (!Object.prototype.hasOwnProperty.call(fields, key)) bad(`${prefix}${key}: unknown field`);
  }
  const out = {};
  for (const [key, spec] of Object.entries(fields)) {
    const value = input[key];
    if (value === undefined) {
      if (spec.default !== undefined) { out[key] = spec.default; continue; }
      if (spec.optional) continue;
      bad(`${prefix}${key}: required`);
    }
    out[key] = checkField(`${prefix}${key}`, value, spec);
  }
  return out;
}

// 厳格なオブジェクト検証。{ ok:true, value } ではなく、駄目なら ToolError を投げる
export function validateArgs(args, fields) {
  return validateObject(args === undefined ? {} : args, fields, "");
}
