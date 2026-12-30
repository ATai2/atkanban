import type { AgentContext, Answer, KbEntry, KbRef, KbSnapshot } from "../types";
import {
  buildNoHit,
  checkEvidence,
  dedupeSources,
  enforceEvidenceContract,
  extractTerms,
  fieldNumber,
  fieldText,
  isProjectEntry,
  isTaskEntry,
  scopeDescription,
  searchEntries,
  visibleEntries,
  visibleScope,
} from "./evidence";
import type { EvidenceVerdict } from "./evidence";
import { classifyIntent, detectRefused, isDraftQuestion } from "./router";

/* Local explainable rule engine. Replaced by createRuleResponder() when a real model is wired in. */

export interface Responder {
  answer(snapshot: KbSnapshot, question: string, ctx?: AgentContext): Answer;
}

export const DEFAULT_WIP_LIMIT = 3;

const TYPE_LABELS: Record<string, string> = {
  task: "任务",
  knowledge: "知识条目",
  topic: "选题",
  project: "项目笔记",
  doc: "叙述文档",
  review: "复盘文档",
  base: "数据库视图",
};

const STATUS_LABELS: Record<string, string> = {
  todo: "待办",
  doing: "进行中",
  blocked: "阻塞",
  done: "已完成",
  inbox: "待整理",
  reading: "研读中",
  structured: "已结构化",
  idea: "构思",
  writing: "撰写中",
  review: "待审",
  published: "已发布",
};

function makeAnswer(snapshot: KbSnapshot, question: string, ctx?: AgentContext): Answer {
  return {
    title: "",
    level: "ok",
    flag: "已依据知识库回答",
    paragraphs: [],
    bullets: [],
    warnings: [],
    sources: [],
    intent: classifyIntent(question, ctx),
  };
}

function applyVerdict(answer: Answer, verdict: EvidenceVerdict): Answer {
  answer.level = verdict.level;
  answer.flag = verdict.flag;
  answer.title = verdict.title;
  answer.paragraphs = [...verdict.paragraphs];
  answer.bullets = [...verdict.bullets];
  answer.warnings = [...verdict.warnings];
  answer.sources = dedupeSources(verdict.sources);
  return answer;
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function statusOf(entry: KbEntry): string {
  return fieldText(entry, "status") || entry.status;
}

function statusLabel(entry: KbEntry): string {
  const status = statusOf(entry);
  return STATUS_LABELS[status] ?? status ?? "未知";
}

function typeLabel(entry: KbEntry): string {
  return TYPE_LABELS[entry.type] ?? entry.type;
}

function updatedOf(entry: KbEntry): string {
  return fieldText(entry, "updated") || entry.updated || "未填写";
}

function isLate(entry: KbEntry, today: string): boolean {
  const due = fieldText(entry, "due");
  return Boolean(due) && statusOf(entry) !== "done" && due < today;
}

function findByRef(entries: readonly KbEntry[], ref: KbRef): KbEntry | undefined {
  return (
    entries.find((entry) => entry.ref === ref.ref) ??
    entries.find((entry) => entry.path === ref.path) ??
    entries.find((entry) => entry.id === ref.ref)
  );
}

function findDesignDoc(entries: readonly KbEntry[]): KbEntry | undefined {
  return (
    entries.find((entry) => /数据存储设计/.test(entry.title)) ??
    entries.find((entry) => /方案/.test(entry.title) && entry.type === "doc") ??
    entries.find((entry) => /frontmatter/.test(entry.title + " " + entry.body))
  );
}

function findDecisionDoc(entries: readonly KbEntry[]): KbEntry | undefined {
  return entries.find((entry) => /决策/.test(entry.title) && /原生\s*Bases/i.test(entry.title + " " + entry.body));
}

function findOppositionNote(entries: readonly KbEntry[]): KbEntry | undefined {
  return entries.find((entry) => {
    const text = entry.title + " " + entry.body;
    const tagged = (entry.tags ?? []).some((tag) => /待裁定/.test(tag));
    return (/调研纪要|待裁定/.test(entry.title) || tagged) && /SQLite/i.test(text);
  });
}

function detectWipLimit(entries: readonly KbEntry[]): number {
  for (const entry of entries) {
    const limit = fieldNumber(entry, "wip_limit");
    if (limit !== null && limit > 0) return Math.round(limit);
    const match = entry.body.match(/WIP\s*(?:上限|阈值)\s*(\d+)/i);
    if (match) return Number(match[1]);
  }
  return DEFAULT_WIP_LIMIT;
}

/** Filler words stripped from questions before keyword search; longest phrases first. */
const QUESTION_STOPWORDS: readonly string[] = [
  "有哪些",
  "找一下",
  "检索",
  "查找",
  "搜索",
  "相关",
  "资料",
  "请问",
  "一下",
  "总结",
  "归纳",
  "要点",
  "摘要",
  "概括",
  "现在",
  "什么",
  "多少",
  "的",
  "有",
  "请",
  "吗",
  "呢",
];

/**
 * Removes question filler words to isolate searchable keywords.
 * Extra stop phrases are pipe-separated; empty segments are ignored so the
 * pattern never contains an empty branch (which would split every character).
 */
export function cleanQuestion(question: string, extra: string = ""): string {
  const branches = [...QUESTION_STOPWORDS];
  for (const raw of String(extra ?? "").split("|")) {
    const token = raw.trim();
    if (token) branches.push(token);
  }
  branches.sort((a, b) => b.length - a.length);
  const pattern = new RegExp(branches.join("|"), "g");
  return String(question ?? "")
    .replace(pattern, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function summaryPoints(entry: KbEntry, max: number): string[] {
  const lines = entry.body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const points: string[] = [];
  for (let i = 0; i < lines.length && points.length < max; i += 1) {
    const line = lines[i];
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      const next = lines[i + 1] && !/^#{1,6}\s/.test(lines[i + 1]) ? lines[i + 1] : "";
      points.push(next ? `${heading[1]}：${next.replace(/^[-*]\s+/, "")}` : heading[1]);
      if (next) i += 1;
    } else {
      points.push(line.replace(/^[-*]\s+/, "").replace(/^>\s+/, ""));
    }
  }
  return points;
}

function firstBodyLine(entry: KbEntry): string {
  const points = summaryPoints(entry, 1);
  return points[0] ?? entry.path;
}

function blockedChainText(entries: readonly KbEntry[], blocked: readonly KbEntry[]): { text: string; root?: KbEntry } {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const children = new Map<string, KbEntry[]>();
  for (const task of blocked) {
    const up = fieldText(task, "blocked_by");
    if (up) children.set(up, [...(children.get(up) ?? []), task]);
  }

  let bestRoot: KbEntry | undefined;
  let bestDownstream: KbEntry[] = [];
  for (const id of children.keys()) {
    let root = byId.get(id);
    const seen = new Set<string>([id]);
    for (let depth = 0; depth < 5 && root; depth += 1) {
      const parentId = fieldText(root, "blocked_by");
      if (!parentId || seen.has(parentId)) break;
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) break;
      root = parent;
    }
    if (root && (children.get(root.id)?.length ?? 0) > bestDownstream.length) {
      bestRoot = root;
      bestDownstream = children.get(root.id) ?? [];
    }
  }

  if (bestRoot && bestDownstream.length > 0) {
    const progress = fieldNumber(bestRoot, "progress");
    const suffix = progress !== null ? `，${progress}%` : "";
    const chainLabels = bestDownstream
      .map((task) => `${task.id}「${task.title}」`)
      .join("，进而阻塞 ");
    return {
      root: bestRoot,
      text: `先解除阻塞链最上游：${bestRoot.id}「${bestRoot.title}」（${statusLabel(bestRoot)}${suffix}），它阻塞 ${chainLabels}。`,
    };
  }
  if (blocked.length > 0) {
    return {
      text: `先处理阻塞任务：${blocked.map((task) => `${task.id}「${task.title}」`).join("、")}。`,
    };
  }
  return { text: "当前无阻塞任务，可优先推进进行中任务并收尾逾期项。" };
}

function answerRefused(answer: Answer, scope: readonly string[]): Answer {
  answer.level = "refused";
  answer.flag = "超出调用边界";
  answer.title = "该请求不由知识库 Agent 执行";
  answer.paragraphs = [
    "当前 Agent 仅对 vault 白名单目录执行只读检索与归纳，不直接删除或批量修改记录，也不调用外部系统。",
    scopeDescription(scope),
  ];
  answer.bullets = [
    "允许：自动问答、资料检索、要点总结、任务辅助（仅输出草稿）。",
    "如需改动记录，请在工作台逐条确认写入；插件侧经 Vault.process 只改 frontmatter 指定字段，保留手写正文。",
  ];
  return answer;
}

function answerQa(
  answer: Answer,
  question: string,
  entries: readonly KbEntry[],
  snapshot: KbSnapshot,
  ctx?: AgentContext,
): Answer {
  const q = String(question ?? "");
  const tasks = entries.filter(isTaskEntry);
  const projects = entries.filter(isProjectEntry);
  const today = todayIso();

  if (/(阻塞|卡住|依赖)/.test(q)) {
    const blocked = tasks.filter((task) => statusOf(task) === "blocked");
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    answer.title = `当前有 ${blocked.length} 条阻塞任务`;
    answer.bullets = blocked.map((task) => {
      const upId = fieldText(task, "blocked_by");
      const up = byId.get(upId);
      const upstream = up
        ? `${up.title}（${up.id}，${statusLabel(up)}）`
        : upId || "无";
      return `${task.title}（${task.id}，截止 ${fieldText(task, "due") || "未填写"}）：${fieldText(task, "block_reason") || "未填写原因"}；上游依赖 ${upstream}`;
    });
    const upstreams = blocked.map((task) => byId.get(fieldText(task, "blocked_by")));
    const designDoc = findDesignDoc(entries);
    answer.sources = dedupeSources([...blocked, ...upstreams, designDoc]);
    return answer;
  }

  if (/(逾期|超期|截止)/.test(q)) {
    const late = tasks.filter((task) => isLate(task, today));
    answer.title = `当前有 ${late.length} 条逾期任务`;
    answer.bullets = late.map(
      (task) => `${task.title}（${task.id}，截止 ${fieldText(task, "due")}，状态 ${statusLabel(task)}）`,
    );
    const designDoc = findDesignDoc(entries);
    answer.sources = dedupeSources([...late, designDoc]);
    return answer;
  }

  if (/(WIP|进行中|上限|容量)/i.test(q)) {
    const doing = tasks.filter((task) => statusOf(task) === "doing");
    const limit = detectWipLimit(entries);
    answer.title = `进行中 ${doing.length} 条，WIP 上限 ${limit} 条`;
    answer.bullets = doing.map(
      (task) => `${task.title}（${fieldText(task, "project") || "未归属"}，进度 ${fieldNumber(task, "progress") ?? 0}%）`,
    );
    if (doing.length > limit) {
      answer.warnings.push(`已超出 WIP 上限 ${doing.length - limit} 条，建议先收尾再开工。`);
    }
    answer.sources = dedupeSources([...doing, findDesignDoc(entries)]);
    return answer;
  }

  if (/(进度|完成率)/.test(q)) {
    const lower = q.toLowerCase();
    const project =
      projects.find(
        (item) =>
          lower.includes(item.title.toLowerCase()) ||
          (fieldText(item, "key").length > 0 && lower.includes(fieldText(item, "key").toLowerCase())),
      ) ?? (projects.length === 1 ? projects[0] : undefined);
    if (project) {
      const key = fieldText(project, "key") || fieldText(project, "project") || project.id.replace(/^prj:/, "");
      const related = tasks.filter(
        (task) => fieldText(task, "project").toLowerCase() === key.toLowerCase(),
      );
      const valued = related
        .map((task) => fieldNumber(task, "progress"))
        .filter((value): value is number => value !== null);
      const avg = valued.length
        ? Math.round(valued.reduce((sum, value) => sum + value, 0) / valued.length)
        : 0;
      const manual = fieldNumber(project, "progress") ?? 0;
      answer.title = `${project.title}进度概览`;
      answer.paragraphs = [
        `项目笔记填报 progress ${manual}%，其名下 ${related.length} 条任务的 progress 均值为 ${avg}%，未触发口径冲突提示。`,
      ];
      answer.bullets = [
        `${project.title}：状态 ${statusLabel(project)}，progress ${manual}%，关联任务 ${related.length} 条；里程碑「${fieldText(project, "milestone") || "未填写"}」；风险「${fieldText(project, "risk") || "未填写"}」`,
        ...related.map(
          (task) => `${task.title}（${task.id}，${statusLabel(task)}，进度 ${fieldNumber(task, "progress") ?? 0}%）`,
        ),
      ];
      answer.sources = dedupeSources([project, ...related]);
      return answer;
    }
  }

  if (/(项目|里程碑|风险)/.test(q)) {
    answer.title = `项目跟进概要（共 ${projects.length} 个项目）`;
    answer.bullets = projects.map((project) => {
      const key = fieldText(project, "key") || fieldText(project, "project") || project.id.replace(/^prj:/, "");
      const count = tasks.filter(
        (task) => fieldText(task, "project").toLowerCase() === key.toLowerCase(),
      ).length;
      return `${project.title}：状态 ${statusLabel(project)}，progress ${fieldNumber(project, "progress") ?? 0}%，关联任务 ${count} 条；里程碑「${fieldText(project, "milestone") || "未填写"}」；风险「${fieldText(project, "risk") || "未填写"}」`;
    });
    answer.sources = dedupeSources(projects);
    return answer;
  }

  if (/(字段|frontmatter|规范|枚举|命名)/i.test(q)) {
    const designDoc = findDesignDoc(entries);
    const specEntry = entries.find((entry) => /frontmatter/.test(entry.title));
    answer.title = "frontmatter 与字段规范";
    answer.paragraphs = [
      "稳定 id 与文件名解耦，改名或移动文件不断链；类型、状态、优先级、渠道使用封闭枚举；结构化字段一律写入 frontmatter，不使用行内字段；写入时通过 Vault.process 只改指定字段，保留手写正文。",
    ];
    answer.bullets = [
      "记录卡命名 YYYYMMDD-NNN-简短标题.md，创建后路径冻结；叙述文档命名 类型-主题.md，标题可自由修改。",
      "状态、优先级、渠道、领域由模板与插件校验封闭取值，结构化视图仅按 frontmatter 筛选。",
    ];
    answer.sources = dedupeSources([designDoc, specEntry, ...searchEntries(snapshot, extractTerms(cleanQuestion(q)), ctx).slice(0, 3)]);
    return answer;
  }

  const hits = searchEntries(snapshot, extractTerms(cleanQuestion(q)), ctx);
  if (hits.length === 0) return applyVerdict(answer, buildNoHit(q, visibleScope(ctx, snapshot), "general"));
  answer.title = `依据知识库找到 ${hits.length} 处相关记录`;
  answer.bullets = hits.slice(0, 6).map((entry) => `${entry.title}（${typeLabel(entry)} · ${statusLabel(entry)}）：${entry.path}`);
  answer.sources = dedupeSources(hits.slice(0, 6));
  return answer;
}

function answerSearch(
  answer: Answer,
  question: string,
  snapshot: KbSnapshot,
  ctx?: AgentContext,
): Answer {
  const kw = cleanQuestion(question);
  const found = searchEntries(snapshot, extractTerms(kw), ctx);
  if (found.length === 0) return applyVerdict(answer, buildNoHit(question, visibleScope(ctx, snapshot), "search"));

  answer.title = `检索到 ${found.length} 条相关记录`;
  answer.bullets = found.slice(0, 8).map((entry) => {
    const domain = fieldText(entry, "domain");
    return `${entry.title}（${typeLabel(entry)} · ${statusLabel(entry)}${domain ? ` · ${domain}` : ""}）：${entry.path}`;
  });
  if (found.length > 8) {
    answer.warnings.push(`仅展示前 8 条，其余 ${found.length - 8} 条可按更具体条件缩小范围。`);
  }
  answer.sources = dedupeSources(found.slice(0, 8));
  return answer;
}

function answerSummary(
  answer: Answer,
  question: string,
  entries: readonly KbEntry[],
  snapshot: KbSnapshot,
  ctx?: AgentContext,
): Answer {
  const q = String(question ?? "");
  const scope = visibleScope(ctx, snapshot);

  if (ctx?.focus) {
    const focused = findByRef(entries, ctx.focus);
    if (focused) {
      answer.title = `要点总结：${focused.title}`;
      answer.bullets = summaryPoints(focused, 6);
      const project = fieldText(focused, "project");
      if (project) {
        answer.bullets.push(
          `归属项目：${project}；状态：${statusLabel(focused)}；截止：${fieldText(focused, "due") || "未填写"}`,
        );
      }
      if (answer.bullets.length === 0) {
        answer.bullets.push(`正文为空，仅有 frontmatter 结构化字段：${focused.path}`);
      }
      answer.sources = dedupeSources([focused]);
      return answer;
    }
  }

  const quoted = q.match(/《([^》]+)》/g)?.map((item) => item.slice(1, -1)) ?? [];
  const titleMatches = quoted
    .map((title) => entries.find((entry) => entry.title === title || entry.title.includes(title) || title.includes(entry.title)))
    .filter((entry): entry is KbEntry => Boolean(entry));
  const contained = entries
    .filter((entry) => entry.title.length >= 3 && q.includes(entry.title))
    .sort((a, b) => b.title.length - a.title.length);

  const target = titleMatches[0] ?? contained[0];
  if (target && isProjectEntry(target)) {
    const key = fieldText(target, "key") || fieldText(target, "project") || target.id.replace(/^prj:/, "");
    const related = entries.filter(
      (entry) => isTaskEntry(entry) && fieldText(entry, "project").toLowerCase() === key.toLowerCase(),
    );
    const blockedCount = related.filter((entry) => statusOf(entry) === "blocked").length;
    answer.title = `要点总结：${target.title}`;
    answer.bullets = [
      `里程碑：${fieldText(target, "milestone") || "未填写"}`,
      `风险：${fieldText(target, "risk") || "未填写"}`,
      `决策记录：${fieldText(target, "decision") || "未填写"}`,
      `关联任务 ${related.length} 条，其中阻塞 ${blockedCount} 条。`,
    ];
    answer.sources = dedupeSources([target, ...related]);
    return answer;
  }
  if (target) {
    answer.title = `要点总结：${target.title}`;
    answer.bullets = summaryPoints(target, 6);
    if (answer.bullets.length === 0) {
      answer.bullets.push(`正文为空，仅有 frontmatter 结构化字段：${target.path}`);
    }
    answer.sources = dedupeSources([target]);
    return answer;
  }

  const kw = cleanQuestion(question);
  const hits = searchEntries(snapshot, extractTerms(kw), ctx);
  if (hits.length > 0) {
    answer.title = `要点总结：${kw || "相关记录"}（${hits.length} 处）`;
    answer.bullets = hits
      .slice(0, 6)
      .map((entry) => `${entry.title}：${firstBodyLine(entry)}`);
    answer.sources = dedupeSources(hits.slice(0, 6));
    return answer;
  }

  applyVerdict(answer, {
    level: "insufficient",
    flag: "依据不足",
    title: "未找到可总结的对象",
    paragraphs: ["当前问题未指向具体文档、项目或可检索主题。", scopeDescription(scope)],
    bullets: ["可指定《方案-数据存储设计》、某个项目名，或点击任意记录卡抽屉中的「就这条记录提问」。"],
    warnings: [],
    sources: [],
  });
  return answer;
}

function answerTask(
  answer: Answer,
  question: string,
  entries: readonly KbEntry[],
  snapshot: KbSnapshot,
  ctx?: AgentContext,
): Answer {
  const q = String(question ?? "");
  const tasks = entries.filter(isTaskEntry);
  const blocked = tasks.filter((task) => statusOf(task) === "blocked");
  const late = tasks.filter((task) => isLate(task, todayIso()));
  const doing = tasks.filter((task) => statusOf(task) === "doing");
  const decision = findDecisionDoc(entries);
  const opposition = findOppositionNote(entries);
  const chain = blockedChainText(entries, blocked);
  const upstream = chain.root;

  if (isDraftQuestion(q)) {
    answer.title = "建议创建的任务草稿（尚未写入知识库）";
    answer.paragraphs = [
      "依据阻塞链与决策记录，建议补充一条用于消除口径冲突的任务。采纳后由插件写入 00_Inbox/，并保留原有手写正文。",
    ];
    answer.bullets = decision && opposition
      ? [
          "标题：裁定数据库容器形态口径并归档调研纪要",
          `project：ontoops；priority：P0；blocked_by：${upstream?.id || "无"}`,
          `dod：《${decision.title}》与《${opposition.title}》口径一致，inbox 纪要已处置`,
        ]
      : [
          `标题：处理当前阻塞项${upstream ? `并解除 ${upstream.title}` : ""}`,
          `priority：P0；blocked_by：${upstream?.id || "无"}`,
          "dod：阻塞原因明确、上游依赖解除并补齐验收标准",
        ];
    answer.warnings.push("这是建议草稿，未执行写入。请确认字段后再采纳。");
    const basis = [opposition, decision, upstream, ...blocked, ...late];
    answer.sources = dedupeSources(
      basis.length > 0
        ? basis
        : searchEntries(snapshot, extractTerms(cleanQuestion(q)), ctx).slice(0, 6),
    );
    return answer;
  }

  const limit = detectWipLimit(entries);
  const progressConflict = checkEvidence(snapshot, "项目进度如何", "qa", ctx);
  const storageConflict = checkEvidence(snapshot, "数据存储采用什么方案", "qa", ctx);
  answer.title = "基于当前知识库的工作建议";
  answer.bullets = [
    chain.text,
    `处理逾期项：${late.length ? late.map((task) => task.title).join("、") : "当前无逾期任务"}`,
    `WIP 收敛：进行中 ${doing.length} 条，上限 ${limit} 条，建议先收尾 ${Math.max(doing.length - limit, 0)} 条再开新任务。`,
  ];
  if (progressConflict || storageConflict) {
    answer.bullets.push("口径冲突待裁定：项目 progress 与任务均值不一致，另有数据库容器形态的两处相反结论。");
  }
  const projects = entries.filter(isProjectEntry);
  answer.sources = dedupeSources([...blocked, ...late, upstream, ...projects, opposition, decision]);
  if (answer.sources.length === 0) {
    answer.sources = dedupeSources(visibleEntries(snapshot, ctx).slice(0, 6));
  }
  return answer;
}

export function ruleAnswer(snapshot: KbSnapshot, question: string, ctx?: AgentContext): Answer {
  const q = String(question ?? "").trim();
  const answer = makeAnswer(snapshot, q, ctx);
  const scope = visibleScope(ctx, snapshot);

  if (answer.intent === "refused" || detectRefused(q)) {
    return enforceEvidenceContract(answerRefused(answer, scope), q, snapshot, ctx);
  }

  const verdict = checkEvidence(snapshot, q, answer.intent, ctx);
  if (verdict) {
    return enforceEvidenceContract(applyVerdict(answer, verdict), q, snapshot, ctx);
  }

  const entries = visibleEntries(snapshot, ctx);
  switch (answer.intent) {
    case "summary":
      answerSummary(answer, q, entries, snapshot, ctx);
      break;
    case "search":
      answerSearch(answer, q, snapshot, ctx);
      break;
    case "task":
      answerTask(answer, q, entries, snapshot, ctx);
      break;
    case "qa":
    case "cli":
    default:
      answerQa(answer, q, entries, snapshot, ctx);
      break;
  }
  return enforceEvidenceContract(answer, q, snapshot, ctx);
}

const defaultResponder: Responder = createRuleResponder();

export function createRuleResponder(): Responder {
  return { answer: ruleAnswer };
}

export function answer(snapshot: KbSnapshot, question: string, ctx?: AgentContext): Answer {
  return defaultResponder.answer(snapshot, question, ctx);
}
