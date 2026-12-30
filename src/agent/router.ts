import type { AgentContext, Intent } from "../types";

/* Patterns follow the verified demo AGENT.classify and the read-only boundary in the design doc. */

const REFUSED_PATTERN =
  /(删除|删掉|移除|清理|清空|批量修改|批量改写|批量更新|改掉|覆盖写入|自动写入|直接写入|自动修改|直接修改|写入文件|写进知识库|发邮件|发送邮件|群发|推送到|推送消息|发布到|发布文章|发布选题|发布笔记|执行命令|运行命令|系统命令|终端命令|shell|联网|上网|网页搜索|爬取|抓取|外部系统|调用接口|调用外部|审批流|替我裁定|代替.*决策)/i;

const CLI_PATTERN =
  /(\bCLI\b|pi-agent|pi\s*agent|通过命令行执行|使用命令行执行|命令行模式下|cli\s*模式|cli\s*执行|cli\s*跑|cli\s*任务)/i;

const SUMMARY_PATTERN = /(总结|摘要|要点|归纳|概括)/;
const SEARCH_PATTERN = /(检索|查找|搜索|找一下|相关.*资料|有哪些资料|资料)/;
const TASK_PATTERN = /(下周|优先|建议|草稿|拆解|下一步|先做|排期|辅助|后续任务|新建任务|生成.*任务|阻塞链分析)/;

export const DRAFT_PATTERN = /(草稿|新建任务|拆解|生成.*任务)/;
export const AGGREGATE_PATTERN = /(阻塞|卡住|依赖|逾期|超期|截止|WIP|进行中|上限|容量|进度|完成率|优先|建议|下周)/i;

export function detectRefused(question: string): boolean {
  return REFUSED_PATTERN.test(String(question ?? ""));
}

export function isSummaryQuestion(question: string): boolean {
  return SUMMARY_PATTERN.test(String(question ?? ""));
}

export function isDraftQuestion(question: string): boolean {
  return DRAFT_PATTERN.test(String(question ?? ""));
}

export function isAggregateQuestion(question: string): boolean {
  return AGGREGATE_PATTERN.test(String(question ?? ""));
}

/**
 * Routes a user question to one of the six intents.
 * Boundary violations take precedence over CLI and capability keywords.
 */
export function classifyIntent(question: string, ctx?: AgentContext): Intent {
  const q = String(question ?? "").trim();
  void ctx;

  if (detectRefused(q)) return "refused";
  if (CLI_PATTERN.test(q)) return "cli";
  if (SUMMARY_PATTERN.test(q)) return "summary";
  if (SEARCH_PATTERN.test(q)) return "search";
  if (TASK_PATTERN.test(q)) return "task";
  return "qa";
}
