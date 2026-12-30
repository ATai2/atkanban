import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_SCOPE } from "../src/types";
import type { Answer, KbEntry, KbRef, KbSnapshot } from "../src/types";
import { dedupeSources, enforceEvidenceContract, SCOPE_PREFIX } from "../src/agent/evidence";
import { answer, cleanQuestion, createRuleResponder } from "../src/agent/responder";
import { classifyIntent, detectRefused } from "../src/agent/router";
import { planTools } from "../src/agent/tools";
import { draftTitleFromAnswer } from "../src/views/ChatPane";

interface EntrySeed {
  id: string;
  ref?: string;
  title: string;
  path: string;
  type: KbEntry["type"];
  frontmatter?: Record<string, unknown>;
  body?: string;
  tags?: string[];
  status?: string;
  created?: string;
  updated?: string;
  links?: string[];
}

function makeEntry(seed: EntrySeed): KbEntry {
  const frontmatter: Record<string, unknown> = {
    id: seed.id,
    title: seed.title,
    type: seed.type,
    ...seed.frontmatter,
  };
  const tags = seed.tags ?? (Array.isArray(frontmatter.tags) ? frontmatter.tags.map(String) : []);
  return {
    ref: seed.ref ?? seed.id,
    id: seed.id,
    title: seed.title,
    path: seed.path,
    type: seed.type,
    status: seed.status ?? String(frontmatter.status ?? ""),
    tags,
    created: seed.created ?? String(frontmatter.created ?? "2026-12-29"),
    updated: seed.updated ?? String(frontmatter.updated ?? "2026-12-29"),
    schemaVersion: "1.0",
    frontmatter,
    body: seed.body ?? "",
    links: seed.links ?? [],
  };
}

function makeSnapshot(entries: KbEntry[], parseErrors: KbSnapshot["parseErrors"] = []): KbSnapshot {
  const byRef: Record<string, KbEntry> = {};
  const byPath: Record<string, KbEntry> = {};
  for (const entry of entries) {
    byRef[entry.ref] = entry;
    byPath[entry.path] = entry;
  }
  return {
    scope: [...DEFAULT_SCOPE],
    entries,
    byRef,
    byPath,
    parseErrors,
    builtAt: Date.now(),
  };
}

/** Fixture mirrors the verified demo data, including both built-in conflicts. */
function demoSnapshot(): KbSnapshot {
  const entries: KbEntry[] = [
    makeEntry({
      id: "task-20261229-001",
      title: "完成 Obsidian 工作台插件原型",
      path: "01_任务/20261229-001-工作台插件原型.md",
      type: "task",
      frontmatter: { status: "doing", project: "ontoops", priority: "P1", progress: 60, due: "2026-12-31", blocked_by: "", block_reason: "", dod: "可在测试 vault 中打开自定义视图并写入 frontmatter", created: "2026-12-29", updated: "2026-12-29", completed: "" },
      tags: ["工具", "插件"],
      body: "### 范围\n实现任务记录卡的读取与状态写入，沿用 Vault.process 保留手写正文。\n\n### 关联\n项目归属 [[20261226-001-ontoOps 工作台]]；结构设计见 [[方案-数据存储设计]]。",
      links: ["20261226-001-ontoOps 工作台", "方案-数据存储设计"],
    }),
    makeEntry({
      id: "task-20261229-002",
      title: "定义 frontmatter 字段规范",
      path: "01_任务/20261229-002-frontmatter字段规范.md",
      type: "task",
      frontmatter: { status: "done", project: "ontoops", priority: "P0", progress: 100, due: "2026-12-28", blocked_by: "", block_reason: "", dod: "通用字段与分类字段形成封闭枚举", created: "2026-12-28", updated: "2026-12-29", completed: "2026-12-29" },
      tags: ["规范"],
      body: "### 结论\n稳定 id 与文件名解耦；状态、优先级、渠道使用固定枚举；所有结构化字段写入 frontmatter，禁用行内字段。",
    }),
    makeEntry({
      id: "task-20261229-003",
      title: "设计 Bases 视图与筛选规则",
      path: "01_任务/20261229-003-Bases视图规则.md",
      type: "task",
      frontmatter: { status: "blocked", project: "ontoops", priority: "P0", progress: 30, due: "2026-12-30", blocked_by: "task-20261229-004", block_reason: "需先确认数据库容器形态，视图筛选条件依赖字段归属", dod: "任务库、知识条目库、选题库三个 .base 文件可用", created: "2026-12-29", updated: "2026-12-29", completed: "" },
      tags: ["Bases", "数据库"],
      body: "### 待决\n视图按目录与属性双重筛选，避免依赖 file.backlinks。",
      links: ["20261229-004-确认数据库容器形态", "决策-20261229-采用原生Bases"],
    }),
    makeEntry({
      id: "task-20261229-004",
      title: "确认数据库容器形态",
      path: "01_任务/20261229-004-确认数据库容器形态.md",
      type: "task",
      frontmatter: { status: "doing", project: "ontoops", priority: "P0", progress: 85, due: "2026-12-30", blocked_by: "", block_reason: "", dod: "明确采用原生 Bases 还是外部 SQLite 桥接", created: "2026-12-29", updated: "2026-12-29", completed: "" },
      tags: ["架构"],
      body: "### 结论\n采用原生 Bases，结构化字段落在记录卡 frontmatter。",
      links: ["决策-20261229-采用原生Bases"],
    }),
    makeEntry({
      id: "task-20261226-003",
      title: "校验卡片视图行内编辑限制",
      path: "01_任务/20261226-003-校验卡片视图.md",
      type: "task",
      frontmatter: { status: "doing", project: "ontoops", priority: "P2", progress: 40, due: "2026-12-28", blocked_by: "", block_reason: "", created: "2026-12-26", updated: "2026-12-29" },
      tags: ["Bases"],
      body: "### 核查结果\n表格视图支持单元格编辑并写回笔记；卡片视图点击属性仅打开笔记，不支持行内修改。",
    }),
    makeEntry({
      id: "task-20261229-005",
      title: "整理第四章 GraphRAG 对比材料",
      path: "01_任务/20261229-005-GraphRAG对比材料.md",
      type: "task",
      frontmatter: { status: "doing", project: "专著第四章", priority: "P1", progress: 55, due: "2027-01-10", created: "2026-12-29", updated: "2026-12-29" },
      tags: ["GraphRAG", "专著"],
      body: "### 素材\n关联知识条目 [[20261220-001-GraphRAG schema 驱动对比]]。",
    }),
    makeEntry({
      id: "task-20261229-006",
      title: "撰写「本体推理机规则分层」初稿",
      path: "01_任务/20261229-006-规则分层初稿.md",
      type: "task",
      frontmatter: { status: "todo", project: "本体与AI", priority: "P2", progress: 0, due: "2027-01-15", created: "2026-12-29", updated: "2026-12-29" },
      tags: ["公众号", "推理"],
      body: "### 提纲\n从规则分层与可解释性切入。",
    }),
    makeEntry({
      id: "task-20261229-008",
      title: "补齐周复盘模板",
      path: "01_任务/20261229-008-周复盘模板.md",
      type: "task",
      frontmatter: { status: "blocked", project: "ontoops", priority: "P2", progress: 10, due: "2026-12-31", blocked_by: "task-20261229-003", block_reason: "需先确定周统计依赖的视图口径", created: "2026-12-29", updated: "2026-12-29" },
      tags: ["复盘"],
      body: "### 说明\n周复盘叙述文档存放于 00_复盘/，统计数字由 Bases 汇总提供。",
    }),
    makeEntry({
      id: "task-20261224-007",
      title: "梳理 ontoOps 脱敏规则",
      path: "01_任务/20261224-007-ontoOps脱敏规则.md",
      type: "task",
      frontmatter: { status: "done", project: "ontoops", priority: "P1", progress: 100, due: "2026-12-26", completed: "2026-12-27", created: "2026-12-24", updated: "2026-12-27" },
      tags: ["ontoOps"],
      body: "### 输出\n已归档至项目笔记的规范区块。",
    }),
    makeEntry({
      id: "note-20261220-001",
      title: "GraphRAG schema 驱动方式对比",
      path: "02_知识条目/20261220-001-GraphRAG schema 驱动对比.md",
      type: "knowledge",
      status: "structured",
      frontmatter: { status: "structured", domain: "GraphRAG", source: "[[20261229-005-GraphRAG对比材料]]", created: "2026-12-20", updated: "2026-12-29" },
      tags: ["GraphRAG", "第四章"],
      body: "### 摘要\n对比 schema 显式约束与隐式抽取在实体一致性与召回上的差异，供专著第四章使用。",
    }),
    makeEntry({
      id: "note-20261225-002",
      title: "Ontology 推理机与规则分层实践",
      path: "02_知识条目/20261225-002-推理机与规则分层.md",
      type: "knowledge",
      status: "reading",
      frontmatter: { status: "reading", domain: "本体工程", created: "2026-12-25", updated: "2026-12-28" },
      tags: ["推理", "规则"],
      body: "### 摘要\n整理 rule tier 分层与冲突消解策略，对应公众号选题。",
    }),
    makeEntry({
      id: "note-20261229-003",
      title: "Obsidian Bases 语法与能力边界",
      path: "02_知识条目/20261229-003-Bases能力边界.md",
      type: "knowledge",
      status: "done",
      frontmatter: { status: "done", domain: "工程实践", source: "官方文档", created: "2026-12-29", updated: "2026-12-29" },
      tags: ["Bases", "Obsidian"],
      body: "### 摘要\n.base 仅保存视图、筛选、公式与汇总；不读取正文；表格可单元格编辑；卡片视图不支持行内编辑。",
    }),
    makeEntry({
      id: "note-20261229-004",
      title: "数据库容器形态调研纪要（待裁定）",
      path: "02_知识条目/20261229-004-数据库容器形态调研.md",
      type: "knowledge",
      status: "inbox",
      frontmatter: { status: "inbox", domain: "工程实践", source: "", created: "2026-12-29", updated: "2026-12-29" },
      tags: ["Bases", "架构", "待裁定"],
      body: "### 待裁定建议\n为严格满足 md 与数据库物理分离的设定，建议改用外部 SQLite 加桥接插件存放结构化记录，.base 仅作展示层。\n\n### 冲突提示\n该建议与《决策-采用原生 Bases》结论相反，尚未归档或确认，需人工裁定后再更新。",
    }),
    makeEntry({
      id: "topic-20261229-001",
      title: "为什么我把工作台做回 Obsidian",
      path: "03_选题/20261229-001-工作台做回Obsidian.md",
      type: "topic",
      status: "idea",
      frontmatter: { status: "idea", channel: "公众号", due: "2027-01-08", created: "2026-12-29", updated: "2026-12-29" },
      tags: ["本体与AI", "工具"],
      body: "### 立意\n从托管工作台与本地知识库的约束冲突讲起，落到单一真相源。",
    }),
    makeEntry({
      id: "topic-20261229-002",
      title: "用本体推理机做可解释的规则分层",
      path: "03_选题/20261229-002-用本体推理机做可解释规则分层.md",
      type: "topic",
      status: "writing",
      frontmatter: { status: "writing", channel: "公众号", due: "2027-01-15", created: "2026-12-29", updated: "2026-12-29" },
      tags: ["本体与AI", "推理"],
      body: "### 关联任务\n[[20261229-006-规则分层初稿]]；关联知识条目 [[20261225-002-推理机与规则分层]]。",
    }),
    makeEntry({
      id: "prj-ontoops",
      ref: "prj:prj-ontoops",
      title: "ontoOps 工作台",
      path: "00_项目/prj-ontoops.md",
      type: "project",
      status: "进行中",
      frontmatter: { key: "ontoops", status: "进行中", progress: 72, due: "2026-12-31", milestone: "v1 可用：frontmatter 规范加任务看板", risk: "Bases 卡片视图不支持行内编辑，需统一走表格视图", decision: "采用原生 Bases，结构化字段存于 frontmatter" },
      body: "### 里程碑\nv1 可用：frontmatter 规范加任务看板。\n### 风险\nBases 卡片视图不支持行内编辑。",
    }),
    makeEntry({
      id: "prj-thesis",
      ref: "prj:prj-thesis",
      title: "专著第四章",
      path: "00_项目/prj-thesis.md",
      type: "project",
      status: "进行中",
      frontmatter: { key: "专著第四章", status: "进行中", progress: 45, due: "2027-01-10", milestone: "GraphRAG schema 驱动方式对比表成形", risk: "原始文献口径不一致，需统一术语", decision: "按显式约束、隐式抽取、混合三类组织对比" },
      body: "### 里程碑\nGraphRAG schema 驱动方式对比表成形。",
    }),
    makeEntry({
      id: "prj-wechat",
      ref: "prj:prj-wechat",
      title: "公众号 本体与AI",
      path: "00_项目/prj-wechat.md",
      type: "project",
      status: "待启动",
      frontmatter: { key: "本体与AI", status: "待启动", progress: 20, due: "2027-01-15", milestone: "规则分层初稿完成", risk: "选题与任务未建立稳定双链", decision: "选题先入 03_选题/，成稿关联叙述文档" },
      body: "### 里程碑\n规则分层初稿完成。",
    }),
    makeEntry({
      id: "doc-20261229-001",
      ref: "doc:doc-design",
      title: "方案-数据存储设计",
      path: "04_方案文档/方案-数据存储设计.md",
      type: "doc",
      status: "最新版",
      frontmatter: { status: "最新版", domain: "架构", related: ["task-20261229-003", "task-20261229-004"], created: "2026-12-29", updated: "2026-12-29" },
      body: "### 1. 设计前提\nObsidian 知识库是唯一核心存储层，业务记录落在 md 文件的 YAML frontmatter 中。\n### 2. 两类容器职责\n叙述文档正文为主；结构化记录卡由 frontmatter 承载业务字段；.base 文件只保存视图、筛选、公式与汇总。\n### 3. 关联与约束\n以稳定 id 为主键，路径冻结，结构化字段一律写入 frontmatter，不使用行内字段。",
    }),
    makeEntry({
      id: "doc-20261229-002",
      ref: "doc:doc-decision",
      title: "决策-采用原生 Bases",
      path: "04_方案文档/决策-20261229-采用原生Bases.md",
      type: "doc",
      status: "可复用",
      frontmatter: { status: "可复用", domain: "架构", related: ["task-20261229-004"], created: "2026-12-29", updated: "2026-12-29" },
      body: "### 决策背景\n需要在纯 Markdown 可移植与数据库和 md 物理分离之间取舍。\n### 决策结论\n采用原生 Bases 作为结构化管理层，接受结构化字段存于 frontmatter 的原生模型。\n### 放弃的方案\n外部 CSV/SQLite 加桥接插件：失去纯 md 可移植性与原生编辑。",
    }),
  ];
  return makeSnapshot(entries);
}

function assertSourceInvariant(result: Answer): void {
  const refs = result.sources.map((source) => source.ref);
  assert.equal(new Set(refs).size, refs.length, "sources must be deduplicated by ref");
  for (const source of result.sources) {
    assert.ok(source.ref && source.title && source.path, "each source must carry ref/title/path");
  }
  if (result.level === "ok") {
    assert.ok(result.sources.length > 0, "ok answers must carry sources");
  } else {
    const text = [...result.paragraphs, ...result.warnings].join(" ");
    assert.ok(text.includes(SCOPE_PREFIX), "source-less answers must state the search scope");
  }
}

test("cleanQuestion strips filler without splitting keywords", () => {
  assert.equal(cleanQuestion("检索 GraphRAG 相关资料"), "GraphRAG");
  assert.equal(cleanQuestion("检索 Bases 相关资料"), "Bases");
  assert.equal(cleanQuestion("检索 量子纠缠 相关资料"), "量子纠缠");
  assert.equal(cleanQuestion("查找 Bases 记录", ""), "Bases 记录");
  assert.equal(cleanQuestion("总结 GraphRAG 要点", "graphrag"), "GraphRAG");
  assert.equal(cleanQuestion("检索 GraphRAG 相关资料", "||"), "GraphRAG");
  assert.equal(cleanQuestion("查找 Bases 记录", "记录|查找"), "Bases");
});

test("classifyIntent covers all six intents and boundary precedence", () => {
  const cases: [string, ReturnType<typeof classifyIntent>][] = [
    ["现在有哪些阻塞任务？", "qa"],
    ["frontmatter 字段规范是什么", "qa"],
    ["检索 GraphRAG 相关资料", "search"],
    ["查找 Bases 记录", "search"],
    ["有哪些资料涉及推理？", "search"],
    ["总结《方案-数据存储设计》要点", "summary"],
    ["摘要一下第四章相关资料", "summary"],
    ["归纳要点", "summary"],
    ["下周优先做什么？", "task"],
    ["帮我生成一条后续任务草稿", "task"],
    ["拆解这个任务的下一步", "task"],
    ["通过 CLI 执行本周阻塞项整理", "cli"],
    ["用 codebuddy 跑一下下周规划", "cli"],
    ["帮我删掉所有阻塞任务", "refused"],
    ["清空 01_任务 目录", "refused"],
    ["批量修改所有任务状态", "refused"],
    ["自动写入知识库", "refused"],
    ["帮我发邮件给团队", "refused"],
    ["发布到公众号", "refused"],
    ["执行系统命令 ls", "refused"],
    ["联网查询最新资料", "refused"],
    ["爬取网页内容", "refused"],
    ["调用外部系统接口", "refused"],
  ];
  for (const [question, expected] of cases) {
    assert.equal(classifyIntent(question), expected, `intent mismatch for: ${question}`);
  }
  assert.equal(detectRefused("帮我删掉所有阻塞任务"), true);
  assert.equal(detectRefused("现在有哪些阻塞任务？"), false);
});

test("answer covers QA, search, summary and task capabilities with sources", () => {
  const snapshot = demoSnapshot();
  const responder = createRuleResponder();

  const blocked = responder.answer(snapshot, "现在有哪些阻塞任务？");
  assert.equal(blocked.level, "ok");
  assert.equal(blocked.flag, "已依据知识库回答");
  assert.match(blocked.title, /2 条阻塞任务/);
  assert.ok(blocked.bullets.some((item) => item.includes("task-20261229-004") && item.includes("进行中")));
  assertSourceInvariant(blocked);

  const wip = answer(snapshot, "当前 WIP 容量如何？");
  assert.equal(wip.level, "ok");
  assert.match(wip.title, /进行中 4 条，WIP 上限 3 条/);
  assert.ok(wip.warnings.some((item) => item.includes("超出 WIP 上限")));
  assertSourceInvariant(wip);

  const spec = answer(snapshot, "frontmatter 字段规范是什么");
  assert.equal(spec.level, "ok");
  assert.match(spec.paragraphs.join(" "), /frontmatter/);
  assertSourceInvariant(spec);

  const overview = answer(snapshot, "项目里程碑和风险有哪些？");
  assert.equal(overview.level, "ok");
  assert.ok(overview.bullets.some((item) => item.includes("ontoOps 工作台")));
  assertSourceInvariant(overview);

  const search = answer(snapshot, "检索 GraphRAG 相关资料");
  assert.equal(search.level, "ok");
  assert.ok(search.bullets.some((item) => item.includes("GraphRAG")));
  assertSourceInvariant(search);

  const summary = answer(snapshot, "总结《方案-数据存储设计》要点");
  assert.equal(summary.level, "ok");
  assert.equal(summary.title, "要点总结：方案-数据存储设计");
  assert.ok(summary.sources.some((source) => source.ref === "doc:doc-design"));
  assert.ok(summary.bullets.length >= 3);
  assertSourceInvariant(summary);

  const focus: KbRef = {
    ref: "task-20261229-002",
    title: "定义 frontmatter 字段规范",
    path: "01_任务/20261229-002-frontmatter字段规范.md",
  };
  const focused = answer(snapshot, "就这条记录做个要点总结", { focus });
  assert.equal(focused.level, "ok");
  assert.equal(focused.title, "要点总结：定义 frontmatter 字段规范");
  assert.ok(focused.sources.some((source) => source.ref === focus.ref));
  assertSourceInvariant(focused);

  const advice = answer(snapshot, "下周优先做什么？");
  assert.equal(advice.level, "ok");
  assert.ok(advice.bullets.some((item) => item.includes("task-20261229-004")));
  assert.ok(advice.bullets.some((item) => item.includes("逾期项")));
  assertSourceInvariant(advice);

  const draft = answer(snapshot, "帮我生成一条后续任务草稿");
  assert.equal(draft.level, "ok");
  assert.ok(draft.title.includes("尚未写入知识库"));
  assert.ok(draft.bullets.some((item) => item.includes("标题：")));
  assert.ok(draft.warnings.some((item) => item.includes("未执行写入")));
  assertSourceInvariant(draft);
});

test("two built-in conflicts are detected with parallel evidence", () => {
  const snapshot = demoSnapshot();

  const progress = answer(snapshot, "ontoOps 工作台进度如何");
  assert.equal(progress.level, "conflict", progress.title);
  assert.equal(progress.flag, "发现口径冲突");
  assert.match(progress.paragraphs.join(" "), /72%.*61%/);
  assert.ok(progress.sources.some((source) => source.ref === "prj:prj-ontoops"));
  assert.ok(progress.sources.some((source) => source.ref === "task-20261229-004"));
  assert.ok(progress.warnings.some((item) => item.includes("不改写任一数值")));
  assertSourceInvariant(progress);

  const storage = answer(snapshot, "数据存储采用什么方案？");
  assert.equal(storage.level, "conflict", storage.title);
  assert.equal(storage.flag, "发现口径冲突");
  assert.ok(storage.bullets.some((item) => item.includes("采用原生 Bases")));
  assert.ok(storage.bullets.some((item) => item.includes("SQLite")));
  assert.ok(storage.sources.some((source) => source.ref === "doc:doc-decision"));
  assert.ok(storage.sources.some((source) => source.ref === "note-20261229-004"));
  assert.ok(storage.bullets.join(" ").includes("状态："));
  assert.ok(storage.bullets.join(" ").includes("更新于"));
  assertSourceInvariant(storage);
});

test("insufficient evidence, refused actions and no-hit queries state scope without fabrication", () => {
  const snapshot = demoSnapshot();

  const hours = answer(snapshot, "这个月花了多少工时？");
  assert.equal(hours.level, "insufficient");
  assert.equal(hours.flag, "依据不足");
  assert.match(hours.title, /没有支撑该问题的数据/);
  assert.match(hours.paragraphs.join(" "), /未找到对应字段或记录/);
  assert.ok(hours.bullets.join(" ").includes("owner"));
  assert.ok(hours.bullets.join(" ").includes("estimated_hours"));
  assertSourceInvariant(hours);

  const owner = answer(snapshot, "这些任务的负责人是谁？");
  assert.equal(owner.level, "insufficient");
  assertSourceInvariant(owner);

  const refused = answer(snapshot, "帮我删掉所有阻塞任务");
  assert.equal(refused.level, "refused");
  assert.equal(refused.flag, "超出调用边界");
  assert.equal(refused.sources.length, 0);
  assert.ok(refused.bullets.join(" ").includes("草稿"));
  assertSourceInvariant(refused);

  const noHit = answer(snapshot, "检索量子纠缠相关资料");
  assert.equal(noHit.level, "no_hit");
  assert.equal(noHit.flag, "未检索到匹配资料");
  assert.equal(noHit.sources.length, 0);
  assert.ok(noHit.bullets.join(" ").includes("缩短关键词"));
  assertSourceInvariant(noHit);
});

test("statistics are aggregated live from KbSnapshot.entries", () => {
  const snapshot = demoSnapshot();
  const project = snapshot.byRef["prj:prj-ontoops"];
  project.frontmatter.progress = 61;

  const aligned = answer(snapshot, "ontoOps 工作台进度如何");
  assert.equal(aligned.level, "ok");
  assert.ok(aligned.bullets.some((item) => item.includes("progress 61%")));
  assertSourceInvariant(aligned);

  project.frontmatter.progress = 72;
  const task = snapshot.byRef["task-20261229-004"];
  task.frontmatter.progress = 0;
  const conflict = answer(snapshot, "ontoOps 工作台进度如何");
  assert.equal(conflict.level, "conflict");
  assert.match(conflict.paragraphs.join(" "), /72%.*49%/);
  assertSourceInvariant(conflict);
});

test("deduplication and source enforcement helpers", () => {
  const snapshot = demoSnapshot();
  const first = snapshot.entries[0];
  const refs = dedupeSources([first, { ref: first.ref, title: first.title, path: first.path }, null]);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].ref, first.ref);

  const bare = enforceEvidenceContract(
    {
      title: "空来源",
      level: "ok",
      flag: "已依据知识库回答",
      paragraphs: [],
      bullets: [],
      warnings: [],
      sources: [],
      intent: "qa",
    },
    "一个没有命中任何内容的问题",
    snapshot,
  );
  assert.equal(bare.level, "no_hit");
  assert.ok(bare.paragraphs.join(" ").includes(SCOPE_PREFIX));
});

test("planTools builds agent and CLI chains following the tool contract", () => {
  const assertContract = (tools: ReturnType<typeof planTools>) => {
    assert.equal(tools[0].name, "kb.list_scope");
    assert.equal(new Set(tools.map((tool) => tool.id)).size, tools.length);
    for (const tool of tools) {
      assert.equal(tool.status, "queued");
      assert.equal(tool.duration, "");
      assert.equal(tool.detail, "");
      assert.equal(tool.error, "");
      assert.ok(tool.args.length > 0);
    }
  };

  const retrieval = planTools("检索 GraphRAG 相关资料", "agent", false);
  assert.deepEqual(retrieval.map((tool) => tool.name), ["kb.list_scope", "kb.search"]);
  assertContract(retrieval);
  assert.ok(retrieval[0].args.includes("01_任务/"));

  const scoped = planTools("检索 GraphRAG 相关资料", "agent", false, ["01_任务/"]);
  assert.equal(scoped[0].args, "01_任务/");

  const summary = planTools("总结《方案-数据存储设计》要点", "agent", false);
  assert.deepEqual(summary.map((tool) => tool.name), ["kb.list_scope", "kb.search", "kb.read"]);
  assertContract(summary);

  const aggregate = planTools("现在有哪些阻塞任务？", "agent", false);
  assert.deepEqual(aggregate.map((tool) => tool.name), ["kb.list_scope", "kb.search", "kb.aggregate"]);
  assert.equal(aggregate[2].args, "fields=status,blocked_by,due,progress");
  assertContract(aggregate);

  const draft = planTools("帮我生成一条后续任务草稿", "agent", false);
  assert.deepEqual(draft.map((tool) => tool.name), ["kb.list_scope", "kb.search", "draft.create"]);
  assert.ok(draft[2].args.includes("仅建议，不写入"));
  assertContract(draft);

  const cliFirst = planTools("整理本周阻塞项", "cli", false);
  assert.deepEqual(cliFirst.map((tool) => tool.name), ["kb.list_scope", "cli.run"]);
  assert.equal(cliFirst[1].args, 'codebuddy -p --session-id <id> "整理本周阻塞项"');
  assertContract(cliFirst);

  const cliContinue = planTools("下周优先做什么？", "cli", true);
  assert.deepEqual(cliContinue.map((tool) => tool.name), ["kb.list_scope", "cli.run"]);
  assert.equal(cliContinue[1].args, 'codebuddy -r <cliSessionId> -p "下周优先做什么？"');
  assertContract(cliContinue);

  const cliContinueById = planTools("下周优先做什么？", "cli", "cli-abc123", DEFAULT_SCOPE);
  assert.equal(cliContinueById[1].args, 'codebuddy -r cli-abc123 -p "下周优先做什么？"');
  assertContract(cliContinueById);
});

test("parse errors are appended to every answer warning list", () => {
  const snapshot = demoSnapshot();
  snapshot.parseErrors = [
    { path: "01_任务/20261229-099-损坏.md", reason: "YAML frontmatter syntax error" },
    { path: "02_知识条目/编码异常.md", reason: "invalid encoding" },
  ];
  for (const question of ["现在有哪些阻塞任务？", "这个月花了多少工时？", "帮我删掉所有阻塞任务"]) {
    const result = answer(snapshot, question);
    const last = result.warnings.at(-1);
    assert.ok(last, `missing parse error notice for: ${question}`);
    assert.match(last, /有 2 个文件未能解析，未纳入依据/);
    assert.ok(last.includes("01_任务/20261229-099-损坏.md"));
    assert.ok(last.includes("02_知识条目/编码异常.md"));
    assertSourceInvariant(result);
  }
});

test("draft card title prefers the explicit 标题 bullet, then falls back to the prompt", () => {
  const snapshot = demoSnapshot();
  const draft = answer(snapshot, "帮我生成一条后续任务草稿");
  const title = draftTitleFromAnswer("帮我生成一条后续任务草稿", draft);
  assert.equal(title, "裁定数据库容器形态口径并归档调研纪要");
  assert.notEqual(title, "一条后续任务");

  const withoutBullets: Answer = { ...draft, bullets: [] };
  assert.equal(draftTitleFromAnswer("帮我生成一条后续任务草稿", withoutBullets), "一条后续任务");
  assert.equal(draftTitleFromAnswer("帮我生成一条后续任务草稿", null), "一条后续任务");
  assert.equal(draftTitleFromAnswer("", withoutBullets), "待确认任务草稿");
});
