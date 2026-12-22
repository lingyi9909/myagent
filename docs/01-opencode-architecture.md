# OpenCode 源码架构与分阶段阅读路线

OpenCode（[`anomalyco/opencode`](https://github.com/anomalyco/opencode)）的核心代码位于 Monorepo 的 **`packages/opencode/src/`** 目录下。理解它最有效的方式是把它当成一个 **C/S 架构的本地 Agent 后端引擎**。

---

## 一、核心模块全景图

```text
  [ TUI / Desktop / Web / IDE ]   <── 客户端（先忽略）
          │  HTTP REST + SSE
          ▼
┌────────────────────────────────────────────────────────┐
│            packages/opencode/src/ (核心引擎)             │
│                                                        │
│  src/server/      Hono 路由与 SSE 推送（类似 Controller） │
│  src/bus/         事件总线（类似 Spring EventBus）        │
│  src/session/     ★ Agent 主循环、Prompt 组装、上下文压缩 │
│  src/tool/        ★ 内置工具（文件/Bash/LSP/MCP 接入）    │
│  src/permission/  ★ 权限拦截与 Human-in-the-loop 审批    │
│  src/agent/       ★ 多 Agent 角色（build/plan/subagent） │
│  src/provider/    多大模型厂商适配层（基于 AI SDK）        │
│  src/database/    SQLite + Drizzle ORM 状态持久化        │
└────────────────────────────────────────────────────────┘
```

---

## 二、按「一条消息的生命周期」分 5 阶段读源码

不要按文件名从上往下读，建议沿着「用户发消息 → 思考 → 调工具 → 回复」的调用链分阶段深入：

### 阶段 1：数据模型与通信骨架
* **目录**：`src/database/`、`src/bus/`、`src/server/`
* **重点问题**：
  * 对话为什么要拆成 `Session → Message → Part` 三层，而不是直接存字符串？
  * 引擎如何通过 Event Bus + SSE 把流式 Token 和工具状态实时推给客户端？

### 阶段 2：Agent 主循环（心脏）
* **目录**：`src/session/`（关注 `prompt.ts`、`llm.ts`、`system.ts` 及压缩相关模块）
* **重点问题**：
  * System Prompt 如何动态拼接工作区信息、`AGENTS.md` 和工具说明？
  * ReAct / Tool-Use 循环的终止条件、错误处理与中断取消（`AbortSignal`）如何实现？
  * 对话长度逼近 Context Window 时，如何触发 Compaction（上下文压缩）？

### 阶段 3：工具系统与权限护栏（手和脚）
* **目录**：`src/tool/`、`src/permission/`
* **重点问题**：
  * 如何用 Zod 定义工具入参并自动生成 JSON Schema 给大模型？
  * Coding Agent 特有的安全设计：`read-before-edit` 检查、精确 diff 替换、LSP 代码诊断与 MCP 扩展。
  * 高危操作如何挂起当前工具执行、等待用户授权后再恢复？

### 阶段 4：多 Agent 与 Subagent（大脑分工）
* **目录**：`src/agent/`
* **重点问题**：
  * `build` 与 `plan` 切换本质是什么？（不同的 System Prompt + Tool 权限白名单）
  * 子 Agent（如 `@general`）如何通过独立 Session 隔离探索上下文，避免撑爆主会话 Token？

### 阶段 5：模型适配层（最后拼图）
* **目录**：`src/provider/`
* **重点问题**：
  * 如何统一适配 Claude / OpenAI / Gemini / 本地模型，并兼容 Prompt Caching、Thinking Token 等差异？

---

## 三、高效读码建议

1. **用 IDE 顺藤摸瓜**：从 `src/server/` 接收消息的接口入口点进去，一路 `Go to Definition` 追到 `session` 和 `tool`。
2. **先做 Demo，再看真源码**：每完成本仓库 `demos/` 里的一节小 Demo，再打开 OpenCode 对应目录对比，你会清晰看出“极简原理”和“生产级工程化”之间的差异在哪。
