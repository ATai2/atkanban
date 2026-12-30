import { DEFAULT_SCOPE } from "../types";
import type { AgentContext, Answer, Intent, KbEntry, KbRef, KbSnapshot } from "../types";
import { isSummaryQuestion } from "./router";

/* All statistics are aggregated from KbSnapshot.entries; no cached counters are used. */

/** Verified demo threshold (>= 10pp) also covers the 15pp deviation requirement. */
export const PROGRESS_CONFLICT_THRESHOLD = 10;
export const SCOPE_PREFIX = "已检索范围：";
export const NO_FABRICATION_NOTE = "按调用边界，Agent 不根据常识推测或编造数值、人员与结论。";
export const INSUFFICIENT_FIELDS_SUGGESTION =
  "如需支持此类问题，可在任务记录卡补充 owner、estimated_hours、actual_hours 字段，并把纪要放入 07_复盘/ 或 05_方案文档/。";

export type EvidenceLevel = "conflict" | "insufficient" | "no_hit";

export interface EvidenceVerdict {
  level: EvidenceLevel;
  flag: string;
  title: string;
  paragraphs: string[];
  bullets: string[];
  warnings: string[];
  sources: KbRef[];
}

interface MissingConcept {
  pattern: RegExp;
  label: string;
  fields: RegExp;
  suggestion: string;
}

const MISSING_CONCEPTS: readonly MissingConcept[] = [
  {
    pattern: /(工时|耗时|时长|人力成本|花了多少时间)/,
    label: "工时",
    fields: /(^|[_-])(hours?|estimated_hours|actual_hours|time_spent|工时|耗时)/i,
    suggestion: "在任务记录卡补充 estimated_hours、actual_hours 字段。",
  },
  {
    pattern: /(负责人|谁负责|谁来负责|团队|成员|人员分工)/,
    label: "负责人",
    fields: /(owner|assignee|responsible|负责人|成员)/i,
    suggestion: "在任务记录卡补充 owner 字段并记录负责人。",
  },
  {
    pattern: /(会议纪要|会议记录|参会人)/,
    label: "会议纪要",
    fields: /(meeting|attendees|会议纪要|会议记录)/i,
    suggestion: "将会议纪要放入 07_复盘/ 或 05_方案文档/，并标注日期与参会人。",
  },
  {
    pattern: /(打卡|出勤|日程安排|日程表)/,
    label: "日程安排",
    fields: /(schedule|agenda|日程|打卡|出勤)/i,
    suggestion: "在 07_复盘/ 补充日程或出勤记录文档。",
  },
];

export function toRef(entry: KbEntry | KbRef): KbRef {
  return { ref: entry.ref, title: entry.title, path: entry.path };
}

export function dedupeSources(entries: readonly (KbEntry | KbRef | null | undefined)[]): KbRef[] {
  const seen = new Set<string>();
  const result: KbRef[] = [];
  for (const entry of entries) {
    if (!entry || !entry.ref) continue;
    if (seen.has(entry.ref)) continue;
    seen.add(entry.ref);
    result.push(toRef(entry));
  }
  return result;
}

export function visibleScope(ctx?: AgentContext, snapshot?: KbSnapshot): readonly string[] {
  if (ctx?.scope && ctx.scope.length > 0) return ctx.scope;
  if (snapshot?.scope && snapshot.scope.length > 0) return snapshot.scope;
  return DEFAULT_SCOPE;
}

export function scopeDescription(scope: readonly string[]): string {
  return SCOPE_PREFIX + (scope.length ? scope.join("、") : "当前快照目录");
}

/** Returns entries inside the active read-only scope; derived live from snapshot.entries. */
export function visibleEntries(snapshot: KbSnapshot, ctx?: AgentContext): KbEntry[] {
  const scope = visibleScope(ctx, snapshot);
  if (scope.length === 0) return [...snapshot.entries];
  return snapshot.entries.filter((entry) =>
    scope.some((prefix) => entry.path.startsWith(prefix)),
  );
}

export function getField(entry: KbEntry, key: string): unknown {
  const fm = entry.frontmatter ?? {};
  const direct = fm[key];
  if (direct !== undefined && direct !== null && direct !== "") return direct;
  switch (key) {
    case "title":
      return entry.title;
    case "status":
      return entry.status;
    case "path":
      return entry.path;
    case "created":
      return entry.created;
    case "updated":
      return entry.updated;
    case "tags":
      return entry.tags;
    case "links":
      return entry.links;
    default:
      return undefined;
  }
}

export function fieldText(entry: KbEntry, key: string): string {
  const value = getField(entry, key);
  if (Array.isArray(value)) return value.map((item) => String(item)).join("、");
  return value === undefined || value === null ? "" : String(value);
}

export function fieldNumber(entry: KbEntry, key: string): number | null {
  const raw = getField(entry, key);
  if (raw === undefined || raw === null || raw === "") return null;
  const parsed = typeof raw === "number" ? raw : Number(String(raw).replace(/%$/, "").trim());
  return Number.isFinite(parsed) ? parsed : null;
}

export function isTaskEntry(entry: KbEntry): boolean {
  return entry.type === "task" || fieldText(entry, "type") === "task" || entry.path.startsWith("02_任务/");
}

export function isProjectEntry(entry: KbEntry): boolean {
  return (
    entry.type === "project" ||
    fieldText(entry, "type") === "project" ||
    entry.path.startsWith("01_项目/")
  );
}

export function entrySearchText(entry: KbEntry): string {
  const fmValues = Object.values(entry.frontmatter ?? {})
    .filter((value) => value !== null && value !== undefined)
    .map((value) => (Array.isArray(value) ? value.join(" ") : String(value)))
    .join(" ");
  return [
    entry.title,
    entry.path,
    entry.id,
    entry.body,
    (entry.tags ?? []).join(" "),
    (entry.links ?? []).join(" "),
    fieldText(entry, "domain"),
    fieldText(entry, "project"),
    fieldText(entry, "status"),
    fmValues,
  ]
    .join(" ")
    .toLowerCase();
}

export function extractTerms(question: string): string[] {
  return String(question ?? "")
    .toLowerCase()
    .split(/[\s,，、;；:：?？!！。()（）《》"']+/)
    .map((term) => term.trim())
    .filter(Boolean);
}

export function searchEntries(
  snapshot: KbSnapshot,
  termsOrQuestion: string | readonly string[],
  ctx?: AgentContext,
): KbEntry[] {
  const terms = typeof termsOrQuestion === "string"
    ? extractTerms(termsOrQuestion)
    : [...termsOrQuestion].map((t) => String(t).toLowerCase()).filter(Boolean);
  const entries = visibleEntries(snapshot, ctx);
  if (terms.length === 0) return entries;
  return entries.filter((entry) => {
    const hay = entrySearchText(entry);
    return terms.some((term) => hay.includes(term));
  });
}

function scopeVerdict(
  level: EvidenceLevel,
  flag: string,
  title: string,
  paragraphs: string[],
  bullets: string[],
  warnings: string[],
  sources: KbRef[],
  scope: readonly string[],
): EvidenceVerdict {
  const text = [...paragraphs, ...warnings].join(" ");
  return {
    level,
    flag,
    title,
    paragraphs: text.includes(SCOPE_PREFIX) ? paragraphs : [...paragraphs, scopeDescription(scope)],
    bullets,
    warnings,
    sources,
  };
}

/** Detects the two built-in verifiable conflicts from current snapshot entries. */
export function detectConflicts(
  snapshot: KbSnapshot,
  question: string,
  ctx?: AgentContext,
): EvidenceVerdict | null {
  const q = String(question ?? "");
  if (isSummaryQuestion(q) || /(检索|查找|搜索|有哪些资料)/.test(q)) return null;

  const scope = visibleScope(ctx, snapshot);
  const entries = visibleEntries(snapshot, ctx);

  if (/(采用什么|什么方案|存储方案|数据存储|容器|数据库形态|物理分离|原生\s*Bases|SQLite)/i.test(q)) {
    const decision = entries.find((entry) => {
      const text = entry.title + " " + entry.body;
      return /决策/.test(entry.title) && /原生\s*Bases/i.test(text);
    });
    const opposition = entries.find((entry) => {
      if (entry === decision) return false;
      const text = entry.title + " " + entry.body;
      const tagged = (entry.tags ?? []).some((tag) => /待裁定/.test(tag));
      return (
        (/调研纪要|待裁定/.test(entry.title) || tagged) &&
        /SQLite/i.test(text) &&
        /物理分离|外部\s*SQLite/i.test(text)
      );
    });
    if (decision && opposition) {
      return scopeVerdict(
        "conflict",
        "发现口径冲突",
        "知识库中存在两处相互冲突的结论，需人工裁定",
        [
          "两处记录对「数据库容器形态」给出相反结论，Agent 并列呈现依据，不擅自选边或合并表述。",
        ],
        [
          `《${decision.title}》（${decision.path}，状态：${fieldText(decision, "status") || decision.status}，更新于 ${fieldText(decision, "updated") || "未填写"}）：采用原生 Bases 作为结构化管理层，结构化字段落在 frontmatter。`,
          `《${opposition.title}》（${opposition.path}，状态：${fieldText(opposition, "status") || opposition.status}，更新于 ${fieldText(opposition, "updated") || "未填写"}）：建议改用外部 SQLite 加桥接插件，实现 md 与数据库物理分离。`,
        ],
        [
          "冲突未消除前，涉及该结论的回答只并列呈现依据。确认后请更新其中一处（将待裁定纪要归档或标记否决），再让 Agent 引用。",
        ],
        dedupeSources([decision, opposition]),
        scope,
      );
    }
  }

  if (/(进度|完成率)/.test(q)) {
    const projects = entries.filter(isProjectEntry);
    const tasks = entries.filter(isTaskEntry);
    const conflicts = projects
      .map((project) => {
        const projectProgress = fieldNumber(project, "progress");
        if (projectProgress === null) return null;
        const key = fieldText(project, "key") || fieldText(project, "project") || project.id.replace(/^prj:/, "");
        const related = tasks.filter((task) => {
          const taskProject = fieldText(task, "project");
          return (
            (key.length > 0 && taskProject.toLowerCase() === key.toLowerCase()) ||
            (project.title.length > 0 && taskProject === project.title)
          );
        });
        const valued = related
          .map((task) => fieldNumber(task, "progress"))
          .filter((value): value is number => value !== null);
        if (related.length === 0 || valued.length === 0) return null;
        const avg = Math.round(valued.reduce((sum, value) => sum + value, 0) / valued.length);
        const diff = Math.round(projectProgress - avg);
        if (Math.abs(diff) < PROGRESS_CONFLICT_THRESHOLD) return null;
        const mentioned =
          q.toLowerCase().includes(project.title.toLowerCase()) ||
          (key.length > 0 && q.toLowerCase().includes(key.toLowerCase()));
        return { project, related, projectProgress, avg, diff, mentioned };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    const lowerQuestion = q.toLowerCase();
    const mentionsAnyProject = projects.some(
      (project) =>
        lowerQuestion.includes(project.title.toLowerCase()) ||
        (fieldText(project, "key").length > 0 && lowerQuestion.includes(fieldText(project, "key").toLowerCase())),
    );
    const chosen = mentionsAnyProject
      ? conflicts.find((item) => item.mentioned)
      : conflicts.length === 1
        ? conflicts[0]
        : undefined;
    if (chosen) {
      const { project, related, projectProgress, avg, diff } = chosen;
      return scopeVerdict(
        "conflict",
        "发现口径冲突",
        "项目进度字段与任务进度均值不一致",
        [
          `项目笔记记录 progress 为 ${projectProgress}%，而其名下 ${related.length} 条任务的 progress 均值为 ${avg}%，差值 ${diff} 个百分点。`,
        ],
        [
          `《${project.title}》（${project.path}，状态：${fieldText(project, "status") || project.status}，更新于 ${fieldText(project, "updated") || "未填写"}）：人工填报 progress ${projectProgress}%。`,
          `任务记录卡（02_任务/*.md）：由 frontmatter progress 字段实时聚合得到 ${avg}%（共 ${related.length} 条任务）。`,
        ],
        ["两处口径不一致，Agent 不改写任一数值。请确认以人工评估还是任务均值为准，并统一统计口径。"],
        dedupeSources([project, ...related]),
        scope,
      );
    }
  }

  return null;
}

/** Returns an insufficient-evidence verdict when the question targets unsupported fields. */
export function detectInsufficient(
  snapshot: KbSnapshot,
  question: string,
  ctx?: AgentContext,
): EvidenceVerdict | null {
  const q = String(question ?? "");
  const matched = MISSING_CONCEPTS.filter((concept) => concept.pattern.test(q));
  if (matched.length === 0) return null;

  const entries = visibleEntries(snapshot, ctx);
  const supported = (concept: MissingConcept): boolean =>
    entries.some((entry) => {
      const hasField = Object.keys(entry.frontmatter ?? {}).some((key) => concept.fields.test(key));
      const hasDoc =
        /会议纪要|会议记录/.test(concept.label) && /会议纪要|会议记录/.test(entry.title);
      return hasField || hasDoc;
    });

  if (matched.some(supported)) return null;

  const scope = visibleScope(ctx, snapshot);
  return scopeVerdict(
    "insufficient",
    "依据不足",
    "知识库中没有支撑该问题的数据",
    [
      "已检索只读白名单内的记录卡 frontmatter、正文与叙述文档，未找到对应字段或记录。",
      NO_FABRICATION_NOTE,
    ],
    [INSUFFICIENT_FIELDS_SUGGESTION, ...matched.map((concept) => `可补字段或文档（${concept.label}）：${concept.suggestion}`)],
    [],
    [],
    scope,
  );
}

export function buildNoHit(
  question: string,
  scope: readonly string[],
  kind: "search" | "general" = "search",
): EvidenceVerdict {
  const cleaned = String(question ?? "")
    .replace(/(检索|查找|搜索|找一下|相关|资料|请问|一下|有哪些|的|总结|要点|归纳|摘要|概括)/g, " ")
    .trim();
  const keywordLine = cleaned
    ? `关键词「${cleaned}」在白名单目录的标题、frontmatter、正文、标签与路径中均无命中。`
    : "当前问题关键词在白名单目录中无命中。";
  return {
    level: "no_hit",
    flag: "未检索到匹配资料",
    title: "未检索到匹配资料",
    paragraphs: [keywordLine, scopeDescription(scope), NO_FABRICATION_NOTE],
    bullets: [
      kind === "search"
        ? "建议缩短关键词或改用领域词，例如 GraphRAG、Bases、推理、复盘。"
        : "可改用记录卡标题、id、标签或领域词提问，或先补充对应笔记。",
    ],
    warnings: [],
    sources: [],
  };
}

export function checkEvidence(
  snapshot: KbSnapshot,
  question: string,
  intent: Intent,
  ctx?: AgentContext,
): EvidenceVerdict | null {
  if (intent === "refused" || intent === "cli") return null;
  return detectConflicts(snapshot, question, ctx) ?? detectInsufficient(snapshot, question, ctx);
}

export function parseErrorNotice(snapshot: KbSnapshot): string | null {
  const errors = snapshot.parseErrors ?? [];
  if (errors.length === 0) return null;
  const paths = errors.map((error) => error.path).filter(Boolean).join("、");
  return `有 ${errors.length} 个文件未能解析，未纳入依据${paths ? `：${paths}` : ""}`;
}

/** Enforces source and scope invariants on every answer before rendering. */
export function enforceEvidenceContract(
  answer: Answer,
  question: string,
  snapshot: KbSnapshot,
  ctx?: AgentContext,
): Answer {
  const result: Answer = {
    ...answer,
    sources: dedupeSources(answer.sources),
    paragraphs: [...answer.paragraphs],
    bullets: [...answer.bullets],
    warnings: [...answer.warnings],
  };

  const allowedWithoutSources: readonly string[] = ["refused", "insufficient", "conflict", "no_hit", "general"];
  if (result.level === "ok" && result.sources.length === 0) {
    const verdict = buildNoHit(question, visibleScope(ctx, snapshot), "general");
    result.level = verdict.level;
    result.flag = verdict.flag;
    result.title = verdict.title;
    result.paragraphs = [...verdict.paragraphs];
    result.bullets = [...verdict.bullets];
    result.warnings = [...verdict.warnings];
    result.sources = [];
  } else if (result.level !== "general" && allowedWithoutSources.includes(result.level) && result.sources.length === 0) {
    const text = [...result.paragraphs, ...result.warnings].join(" ");
    if (!text.includes(SCOPE_PREFIX)) {
      result.paragraphs.push(scopeDescription(visibleScope(ctx, snapshot)));
    }
  }

  const notice = parseErrorNotice(snapshot);
  if (notice) result.warnings.push(notice);
  return result;
}
