/*
 * Field dictionary and validation contract for knowledge-base entries.
 * Common metadata plus category-specific metadata for task / knowledge /
 * topic / project / doc / review. All user-facing messages are in Chinese.
 */

import type { EntryType, KbEntry } from "../types";

export const SCHEMA_VERSION = "1.0";

export const ENUMS = {
  type: ["task", "knowledge", "topic", "project", "doc", "review", "base"],
  status: [
    "todo",
    "doing",
    "blocked",
    "done",
    "inbox",
    "reading",
    "structured",
    "idea",
    "writing",
    "review",
    "published",
    "draft",
    "archived",
    "最新版",
    "可复用",
    "进行中",
    "待启动",
  ],
  priority: ["P0", "P1", "P2", "P3"],
  channel: ["公众号", "专著", "汇报"],
  domain: ["架构", "本体与AI", "工程实践", "工具", "方法论", "数据治理", "专著"],
  reading_state: ["unread", "reading", "finished"],
} as const;

export type EnumKey = keyof typeof ENUMS;
export type EnumValue = (typeof ENUMS)[EnumKey][number];

export const STATUS_BY_TYPE: Record<EntryType, readonly string[]> = {
  task: ["todo", "doing", "blocked", "done"],
  knowledge: ["inbox", "reading", "structured"],
  topic: ["idea", "writing", "review", "published"],
  project: ["待启动", "进行中", "blocked", "done"],
  doc: ["draft", "最新版", "可复用", "archived"],
  review: ["draft", "doing", "done"],
  base: ["active"],
};

export interface FieldSpec {
  key: string;
  label: string;
  kind: "string" | "enum" | "list" | "date" | "number" | "boolean";
  required: boolean;
  enumKey?: EnumKey;
  description: string;
}

export const COMMON_FIELDS: readonly FieldSpec[] = [
  { key: "id", label: "稳定主键", kind: "string", required: true, description: "类型前缀-YYYYMMDD-NNN，创建后不变" },
  { key: "type", label: "类型", kind: "enum", required: true, enumKey: "type", description: "记录卡或叙述文档类型" },
  { key: "title", label: "标题", kind: "string", required: true, description: "可读标题，与文件名解耦" },
  { key: "status", label: "状态", kind: "enum", required: true, enumKey: "status", description: "按类型取固定状态集合" },
  { key: "tags", label: "标签", kind: "list", required: false, description: "主题标签列表" },
  { key: "created", label: "创建时间", kind: "date", required: true, description: "ISO 8601 日期或日期时间，创建后不修改" },
  { key: "updated", label: "更新时间", kind: "date", required: true, description: "ISO 8601 日期或日期时间" },
  { key: "schema_version", label: "元信息版本", kind: "string", required: true, description: "元信息结构版本，支持后续演进" },
];

export const TYPE_FIELDS: Record<EntryType, readonly FieldSpec[]> = {
  task: [
    { key: "project", label: "所属项目", kind: "string", required: false, description: "任务单向指向项目" },
    { key: "milestone", label: "里程碑", kind: "string", required: false, description: "所属里程碑" },
    { key: "priority", label: "优先级", kind: "enum", required: false, enumKey: "priority", description: "P0 到 P3 封闭枚举" },
    { key: "due", label: "截止日期", kind: "date", required: false, description: "ISO 8601 日期" },
    { key: "blocked_by", label: "阻塞上游", kind: "string", required: false, description: "status=blocked 时必填，指向上游任务 id" },
    { key: "block_reason", label: "阻塞原因", kind: "string", required: false, description: "status=blocked 时必填" },
    { key: "dod", label: "完成定义", kind: "string", required: false, description: "验收标准" },
    { key: "completed", label: "完成时间", kind: "date", required: false, description: "完成日期或日期时间" },
  ],
  knowledge: [
    { key: "domain", label: "领域", kind: "enum", required: false, enumKey: "domain", description: "封闭领域枚举" },
    { key: "source", label: "来源", kind: "string", required: false, description: "资料出处" },
    { key: "reading_state", label: "研读状态", kind: "enum", required: false, enumKey: "reading_state", description: "unread / reading / finished" },
  ],
  topic: [
    { key: "channel", label: "发布渠道", kind: "enum", required: false, enumKey: "channel", description: "公众号 / 专著 / 汇报" },
    { key: "due", label: "截止日期", kind: "date", required: false, description: "ISO 8601 日期" },
    { key: "related_tasks", label: "关联任务", kind: "list", required: false, description: "关联任务 id 列表" },
  ],
  project: [
    { key: "milestones", label: "里程碑", kind: "list", required: false, description: "项目笔记内结构化列表" },
    { key: "risks", label: "风险", kind: "list", required: false, description: "项目笔记内结构化列表" },
    { key: "decisions", label: "决策", kind: "list", required: false, description: "项目笔记内结构化列表" },
  ],
  doc: [
    { key: "domain", label: "领域", kind: "enum", required: false, enumKey: "domain", description: "封闭领域枚举" },
    { key: "related", label: "关联记录", kind: "list", required: false, description: "关联记录卡 id 列表" },
  ],
  review: [
    { key: "period", label: "复盘周期", kind: "string", required: false, description: "例如 2026-W53" },
    { key: "related", label: "关联记录", kind: "list", required: false, description: "关联记录卡 id 列表" },
  ],
  base: [],
};

export type EntryCandidate = Partial<KbEntry> | Record<string, unknown>;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function getEntryField(entry: EntryCandidate, key: string): unknown {
  const record = asRecord(entry);
  const frontmatter = asRecord(record.frontmatter);
  if (Object.prototype.hasOwnProperty.call(frontmatter, key)) {
    return frontmatter[key];
  }
  const camel = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
  if (Object.prototype.hasOwnProperty.call(record, key)) {
    return record[key];
  }
  if (Object.prototype.hasOwnProperty.call(record, camel)) {
    return record[camel];
  }
  return undefined;
}

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) {
    return true;
  }
  if (typeof value === "string") {
    return value.trim() === "";
  }
  if (Array.isArray(value)) {
    return value.length === 0;
  }
  return false;
}

function enumValues(key: EnumKey): readonly string[] {
  return ENUMS[key];
}

function checkEnum(errors: string[], entry: EntryCandidate, key: EnumKey): void {
  const value = getEntryField(entry, key);
  if (isEmptyValue(value)) {
    return;
  }
  if (typeof value !== "string" || !enumValues(key).includes(value)) {
    errors.push(`字段 ${key} 的取值 "${String(value)}" 不在允许枚举内（${enumValues(key).join(", ")}）`);
  }
}

export function validateFieldConstraints(entry: EntryCandidate): string[] {
  const errors: string[] = [];
  checkEnum(errors, entry, "type");
  checkEnum(errors, entry, "status");
  checkEnum(errors, entry, "priority");
  checkEnum(errors, entry, "channel");
  checkEnum(errors, entry, "domain");
  checkEnum(errors, entry, "reading_state");

  const version = getEntryField(entry, "schema_version");
  if (!isEmptyValue(version) && String(version) !== SCHEMA_VERSION) {
    errors.push(`schema_version 取值 "${String(version)}" 与当前版本 ${SCHEMA_VERSION} 不一致`);
  }

  const status = getEntryField(entry, "status");
  if (status === "blocked") {
    if (isEmptyValue(getEntryField(entry, "blocked_by"))) {
      errors.push("status=blocked 时必须填写 blocked_by");
    }
    if (isEmptyValue(getEntryField(entry, "block_reason"))) {
      errors.push("status=blocked 时必须填写 block_reason");
    }
  }
  return errors;
}

export function validateEntry(entry: EntryCandidate): string[] {
  const errors: string[] = [];
  for (const field of COMMON_FIELDS) {
    if (field.required && isEmptyValue(getEntryField(entry, field.key))) {
      errors.push(`缺少必填字段 ${field.key}（${field.label}）`);
    }
  }
  for (const key of ["created", "updated"] as const) {
    const value = getEntryField(entry, key);
    if (isEmptyValue(value)) {
      continue;
    }
    const text = value instanceof Date ? value.toISOString() : value;
    if (typeof text !== "string" || !ISO_DATE_PATTERN.test(text)) {
      errors.push(`字段 ${key} 必须为 ISO 8601 日期或日期时间字符串`);
    }
  }
  errors.push(...validateFieldConstraints(entry));
  return errors;
}
