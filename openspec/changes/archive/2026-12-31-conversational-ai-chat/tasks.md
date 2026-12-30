# Tasks

## 1. 模型调用策略与证据级别

- [x] 1.1 `answerWithModel` 放宽调用门槛：仅 `enabled === false`、越权请求、口径冲突不调用模型，其余问题（含空知识库与 no_hit）均调用真实模型并返回具体 `fallbackReason`（未启用 / 越权请求由规则引擎拒绝 / 口径冲突由规则引擎按证据并列呈现），验证：`tests/model.test.ts` 对应断言通过
- [x] 1.2 `AnswerLevel` 新增 `general`；`evidence.ts` 允许 `general` 无来源且不追加“已检索范围”，验证：类型检查通过且通用回答不出现范围段落
- [x] 1.3 重写 `parseModelAnswer`：忽略「来源：无」占位；无有效来源时标记 `level=general`、`flag=通用回答（未引用知识库）` 并附通用知识提醒；白名单外来源告警并忽略；清理 Markdown 标题/粗体/反引号，验证：`tests/model.test.ts` 用例通过

## 2. 提示词与多轮上下文

- [x] 2.1 更新 `MODEL_SYSTEM_PROMPT` 与提示组装：知识库资料优先引用、无相关资料允许通用回答并写明「来源：无」；空知识库仍生成通用问答提示，验证：提示包含「对话历史」/知识库块/用户问题且系统提示含通用知识说明
- [x] 2.2 `ChatTurn` 类型与历史格式化：最近 8 轮、单条 800 字符、空白压缩；`ChatPane.submit` 收集已完成对话历史并沿 `ChatPane` → `WorkbenchView` → `WorkbenchHost` → `main.ts` → `modelResponder` 透传，验证：`tests/model.test.ts` 历史注入用例与 `tests/ui.test.ts` 历史透传用例通过

## 3. UI 展示与回退可观测

- [x] 3.1 `ChatPane` 工具详情区分真实模型引用来源、真实模型通用回答与本地规则兜底原因；`styles.css` 增加 `.wb-flag.general` 样式，验证：`tests/ui.test.ts` 断言通用回答标记与渲染通过
- [x] 3.2 保留模型失败/关闭回退：`withFallback` 追加回退原因告警；关闭开关时 `fallbackReason=未启用`，验证：模型错误回退用例通过

## 4. 文档、测试与真机验证

- [x] 4.1 更新 `docs/design/系统设计文档.md` 5.4 模型替换点（通用对话、多轮历史、通用回答标记与来源边界），验证：文档描述与实现一致
- [x] 4.2 更新/新增自动化测试并运行 `bun run typecheck`、`bun run build`、`bun test`，验证：全部通过（93 项测试，0 失败）
- [x] 4.3 真实 Obsidian 最大化窗口 + demo 库（0 篇记录卡）实测：问「介绍一下墨脱」3.5s 返回通用回答，追问「那里有什么特产？」3.0s 结合上文回答；工具详情为「真实模型完成 · 通用回答（未引用知识库）」，截图存于 `docs/acceptance/assets/2026-12-31/ai-chat-general-chat-demo-1280.png` 与 `ai-chat-general-followup-demo-1280.png`，验证：截图与实测输出留档
