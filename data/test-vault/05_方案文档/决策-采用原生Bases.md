---
id: doc-20261229-002
type: doc
title: 决策-采用原生Bases
status: 最新版
domain: 工程实践
related: [doc-20261229-001]
tags: [决策, Bases]
doc_key: doc-decision
aliases: [doc-decision]
created: 2026-12-29
updated: 2026-12-29
schema_version: "1.0"
---

## 决策

数据库容器形态确定为 Obsidian 原生 Bases，不引入外部 SQLite。结构化字段存于 md frontmatter，.base 仅保存视图规则。

## 理由

零额外依赖、纯文本可移植、与双链原生融合，符合个人知识库的长期维护成本要求。
