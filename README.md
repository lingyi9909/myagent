# MyAgent — 从 0 手写 Mini-OpenCode（Java 开发者向）

这是一个面向 **Java 开发者（TypeScript 新手）** 的 AI Agent 学习仓库。
目标是通过 6 个渐进式、可运行的极简 TypeScript（Bun）Demo，从 0 复刻 [OpenCode (`anomalyco/opencode`)](https://github.com/anomalyco/opencode) 的核心机制，既掌握现代 Coding Agent 的开发范式，又无缝打通阅读 OpenCode 真实源码的能力。

---

## 学习方式：两条线自由切换

1. **轻量主线（推荐，零语言负担）**：`docs/lectures/` — 用**流程图 + Java (Spring) 类比**，5 讲吃透 OpenCode 的全部核心机制，每讲 5 分钟，需要验证时再跑极简小实验。
2. **代码实操线（按需查阅）**：`demos/` — 配套的可运行 Bun + TypeScript 小 Demo（已全部附带 Java 对照注释）。

---

## OpenCode 核心原理 5 讲（图解 + Java 类比）

| 讲次 | 状态 | 文档 | 对应 OpenCode 源码 | 一句话核心 |
| :--- | :---: | :--- | :--- | :--- |
| **第 1 讲** | ✅ 已完成 | [一条消息的完整旅程](./docs/lectures/01-message-lifecycle.md) | `server/` + `bus/` + `session/` | OpenCode 本质是 Spring Boot 后端 + `while` 循环 |
| **第 2 讲** | ✅ 已完成 | [权限安全阀（Human-in-the-loop）](./docs/lectures/02-permission-guard.md) | `src/permission/` | 如何用 `CompletableFuture` 思路挂起危险工具等人类审批 |
| **第 3 讲** | ✅ 已完成 | [记忆与上下文压缩（Compaction）](./docs/lectures/03-context-compaction.md) | `src/session/` | System Prompt 怎么拼、Token 快满怎么自动瘦身 |
| **第 4 讲** | ✅ 已完成 | [多角色与子 Agent（Build / Plan / Subagent）](./docs/lectures/04-plan-and-subagent.md) | `src/agent/` | 切 Plan 模式的本质 + 子 Agent 怎么隔离上下文省 Token |
| **第 5 讲** | ✅ 已完成 | [插件生态（MCP / Skills / LSP）](./docs/lectures/05-mcp-skills-lsp.md) | `src/mcp/` + `src/lsp/` | OpenCode 怎么外接工具、读懂代码类型、按需加载 SOP |

---

## OpenCode 真源码精读（Java / Spring 视角逐行拆解 `anomalyco/opencode`）

| 篇次 | 状态 | 精读笔记 | 对应真实源码文件 | 核心收获 |
| :--- | :---: | :--- | :--- | :--- |
| **精读 #1** | ✅ 已完成 | [透视 `permission.ts`](./docs/source-reading/01-permission-ts.md) | `packages/core/src/permission.ts` | Effect-TS→Spring 翻译密码 + `Deferred` 挂起唤醒 + 并发级联放行（配 `bun run syntax:permission` 语法实验） |
| **精读 #2** | ✅ 已完成 | [并发调度三驾马车：`doorbell` + `inbox` + `run-coordinator`](./docs/source-reading/02-session-concurrency-doorbell-inbox-coordinator.md) | `session/doorbell.ts` + `inbox.ts` + `run-coordinator.ts` | 2 字段持久化门铃 4 状态机、`steer` 插队 vs `queue` 排队、退出竞态 `recheck` 封死 |
| **精读 #3** | ✅ 已完成 | [OpenCode 完整全景架构图（Client / Server / 内核引擎）](./docs/source-reading/03-opencode-full-architecture-map.md) | `client` + `protocol` + `server` + `core` 全仓 | Client/Server/内核 7 大子系统职责全景图 + 10 步端到端时序图 + Java 类比 |

---

## AI Agent 核心原理深度图解专栏（100% 聚焦 Agent 核心，零 TS 语法负担）

> 砍掉普通 Web 网关/鉴权等常规后端基础设施，聚焦 **AI Agent 之所以聪明、可靠、不跑偏的 6 大核心原理**，全程架构图 + 场景拆解 + OpenCode 落地对照。
> 📋 完整学习计划：[00-study-plan.md](./docs/agent-principles/00-study-plan.md)

| 专题 | 状态 | 主题 | 一句话核心 |
| :---: | :---: | :--- | :--- |
| **专题 1** | ✅ 已完成 | [决策循环、推理范式与自我纠错](./docs/agent-principles/01-agent-main-loop.md) | ReAct 循环如何驱动大模型自主试错与防死循环（Doom Loop） |
| **专题 2** | ✅ 已完成 | [Context Engineering（上下文工程）](./docs/agent-principles/02-context-engineering.md) | 决定 Agent 智商上限的信息金字塔、检索取舍与压缩法则 |
| **专题 3** | ✅ 已完成 | [面向 AI 的工具设计学（ACI）+ MCP + Skills](./docs/agent-principles/03-tool-design-and-mcp.md) | 给大模型设计工具接口的 5 条铁律、MCP 适配与 Skills 懒加载 |
| **专题 4** | ✅ 已完成 | [规划能力（Planning）与三层记忆](./docs/agent-principles/04-planning-and-memory.md) | Plan-then-Act、Todo 注意力刷新与跨压缩三层记忆架构 |
| **专题 5** | ✅ 已完成 | [多 Agent 编排范式与协作边界](./docs/agent-principles/05-multi-agent-orchestration.md) | 单 Agent vs 多 Agent 取舍、4 种编排模式与交接防失真 |
| **专题 6** | ✅ 已完成 | [验证闭环、可控性与安全护栏](./docs/agent-principles/06-verification-and-guardrails.md) | 确定性反馈环（LSP/测试）+ 人类审批 + 快照试错 |

---

## 企业级实战：基于 OpenCode 开发公司内部 Agent（结合 Claude Code & Codex 经验）

> 面向计划以 **OpenCode 为执行引擎 + Java 后端** 搭建企业内部 Agent 平台的架构指南与业界横评。

| 篇次 | 状态 | 文档 | 核心内容 |
| :---: | :---: | :--- | :--- |
| **实战 #1** | ✅ 已完成 | [OpenCode Server 协议与 Java 后端集成架构](./docs/enterprise-opencode/01-opencode-server-integration.md) | 双层解耦架构、`EventFeed(4096)` 防慢消费断流、共享 SSE+快照双保险、三阶段重启对账 |
| **实战 #2** | ✅ 已完成 | [业界成熟架构横评：OpenCode vs Claude Code vs Codex](./docs/enterprise-opencode/02-industry-benchmark-opencode-claude-codex.md) | Codex 沙箱与审批解耦、Claude Code Hooks/路径规则/分级路由、企业落地抄作业清单 |

---

## 目录结构

```text
myagent/
├── docs/
│   ├── enterprise-opencode/             # ★ 企业落地：基于 OpenCode 二次开发 & 业界横评
│   │   ├── 01-opencode-server-integration.md           # OpenCode Server 协议与 Java 后端集成架构
│   │   └── 02-industry-benchmark-opencode-claude-codex.md # OpenCode vs Claude Code vs Codex 最佳实践
│   ├── agent-principles/                # ★ 主攻专栏：AI Agent 核心原理 6 大深度图解
│   │   ├── 00-study-plan.md             # 6 大核心原理学习计划
│   │   ├── 01-agent-main-loop.md        # 专题 1：Agent 主循环深度原理（6 阶段 + 4 大陷阱）
│   │   ├── 02-context-engineering.md    # 专题 2：上下文工程（U曲线 / 缓存 / 检索 / 两级瘦身）
│   │   ├── 03-tool-design-and-mcp.md    # 专题 3：ACI 工具设计学 + MCP 适配 + Skills 懒加载
│   │   ├── 04-planning-and-memory.md    # 专题 4：Plan 模式 + Todo 注意力刷新 + 三层记忆架构
│   │   ├── 05-multi-agent-orchestration.md # 专题 5：多 Agent 编排范式、上下文隔舱与防套娃
│   │   └── 06-verification-and-guardrails.md # 专题 6：确定性验证闭环、权限安全阀与快照回滚
│   ├── server-deep-dive/                # 补充参考：OpenCode Server 网关层架构计划
│   │   └── 00-study-plan.md             # Server 网关与基础设施模块清单
│   ├── lectures/                        # 入门总览：图解 + Java 类比 5 讲（已完结）
│   │   ├── 01-message-lifecycle.md      # 第 1 讲：一条消息的完整旅程
│   │   ├── 02-permission-guard.md       # 第 2 讲：权限安全阀（Human-in-the-loop）
│   │   ├── 03-context-compaction.md     # 第 3 讲：记忆与上下文压缩（Compaction）
│   │   ├── 04-plan-and-subagent.md      # 第 4 讲：多角色与子 Agent 协作
│   │   └── 05-mcp-skills-lsp.md         # 第 5 讲（终章）：MCP / Skills / LSP 与全景作战地图
│   ├── source-reading/                  # ★ OpenCode 2.0 真源码精读笔记
│   │   ├── 01-permission-ts.md          # 精读 #1：permission.ts（Effect-TS 翻译 + 3 大生产细节）
│   │   ├── 02-session-concurrency-doorbell-inbox-coordinator.md # 精读 #2：并发调度三驾马车
│   │   └── 03-opencode-full-architecture-map.md # 精读 #3：Client/Server/内核全景架构图
│   ├── 00-java-to-ts-opencode-map.md    # Java ↔ OpenCode (TS) 速查表
│   ├── 01-opencode-architecture.md      # OpenCode 源码架构全景
│   ├── 02-demo1-agent-loop.md           # Demo 1 实验说明
│   ├── 03-demo2-zod-tools.md            # Demo 2 实验说明
│   └── 04-demo3-streaming-eventbus.md   # Demo 3 实验说明（进阶参考）
└── demos/                               # 按需运行的代码小实验
    ├── 00-ts-for-java/                  # ★ 源码精读配套：15行极简 TS 语法拆解小实验
    │   └── permission-syntax.ts         # 拆解 permission.ts 里的 5 个 TS/Effect-TS 语法
    ├── 01-agent-loop/                   # Demo 1：最小 Agent Loop（推荐跑一遍）
    ├── 02-zod-tools/                    # Demo 2：Zod 工具 + edit_file / bash 护栏
    └── 03-streaming-eventbus/           # Demo 3：流式 SSE + Part + EventBus（进阶参考）
```

---

## 6 节渐进式 Demo 路线图

| 章节 | 状态 | Demo 目录 | 对应 OpenCode 源码 | 核心知识点 |
| :--- | :---: | :--- | :--- | :--- |
| **Demo 1** | ✅ 已完成 | `demos/01-agent-loop/` | `src/session/prompt.ts` | Agent `while` 主循环、Tool Calling 协议、错误自愈 |
| **Demo 2** | ✅ 已完成 | `demos/02-zod-tools/` | `src/tool/` | Zod 参数校验与 Schema 生成、`edit_file`/`bash`、`read-before-edit` 保护 |
| **Demo 3** | ✅ 已完成 | `demos/03-streaming-eventbus/` | `src/bus/` & `Session/Part` | `for await` 流式输出、联合类型 `Part` 模型、Event Bus 解耦 |
| **Demo 4** | 🔜 计划中 | `demos/04-permission-guard/` | `src/permission/` | Human-in-the-loop 权限拦截、用 `Promise` 挂起与恢复执行流 |
| **Demo 5** | 🔜 计划中 | `demos/05-context-compaction/` | `src/session/` 压缩机制 | Token 估算、超限自动摘要与历史上下文裁剪 |
| **Demo 6** | 🔜 计划中 | `demos/06-modes-subagent/` | `src/agent/` | `build` / `plan` 模式切换、上下文隔离的 Subagent 委派 |

---

## 快速开始

### 前置依赖
需要安装 [Bun](https://bun.sh/)（类似 JDK + Maven 合体，可直接执行 `.ts` 文件）：

```bash
bun --version
```

### 安装依赖与运行 Demo

```bash
# 安装依赖（Demo 2 起引入了 zod）
bun install

# Demo 1：最小 Agent Loop
bun run demo1:mock

# Demo 2：Zod 工具系统 + edit_file / bash + read-before-edit 保护
bun run demo2:mock

# Demo 3：流式吐字（打字机）+ Part 数据模型 + Event Bus 解耦
bun run demo3:mock

# 接入真实 LLM（兼容 OpenAI / DeepSeek / Claude 代理 / Gemini / Ollama）
cp .env.example .env
# 编辑 .env 填入你的 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
bun run demo1
bun run demo2
bun run demo3
```

---

## 推荐阅读顺序

1. 先花 10 分钟通读 [Java ↔ OpenCode (TS) 速查表](./docs/00-java-to-ts-opencode-map.md)
2. 浏览 [OpenCode 源码架构与阅读路线](./docs/01-opencode-architecture.md) 建立全局视野
3. 从 [Demo 1 原理拆解](./docs/02-demo1-agent-loop.md) 开始，边看代码边跑实验
4. 接着学习 [Demo 2：Zod 工具系统与安全护栏](./docs/03-demo2-zod-tools.md)
5. 再进阶到 [Demo 3：流式输出 + Part 模型 + Event Bus 解耦](./docs/04-demo3-streaming-eventbus.md)
