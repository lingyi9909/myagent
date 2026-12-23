# MyAgent — 从 0 手写 Mini-OpenCode（Java 开发者向）

这是一个面向 **Java 开发者（TypeScript 新手）** 的 AI Agent 学习仓库。
目标是通过 6 个渐进式、可运行的极简 TypeScript（Bun）Demo，从 0 复刻 [OpenCode (`anomalyco/opencode`)](https://github.com/anomalyco/opencode) 的核心机制，既掌握现代 Coding Agent 的开发范式，又无缝打通阅读 OpenCode 真实源码的能力。

---

## 目录结构

```text
myagent/
├── docs/                                # 学习文档与源码导读
│   ├── 00-java-to-ts-opencode-map.md    # Java ↔ OpenCode (TS) 技术栈与高频语法速查表
│   ├── 01-opencode-architecture.md      # OpenCode 源码架构与分阶段阅读路线
│   ├── 02-demo1-agent-loop.md           # Demo 1 原理拆解与实验指南
│   ├── 03-demo2-zod-tools.md            # Demo 2 原理拆解与安全护栏指南
│   └── 04-demo3-streaming-eventbus.md   # Demo 3 原理拆解（流式 + Part + Event Bus）
└── demos/                               # 渐进式可运行 Demo
    ├── 01-agent-loop/                   # Demo 1：最小 Agent Loop（零依赖原生 fetch）
    │   └── index.ts
    ├── 02-zod-tools/                    # Demo 2：Zod 工具系统 + edit_file / bash
    │   ├── tool.ts                      # 统一 Tool 抽象（Zod 校验 + Schema 生成）
    │   ├── tools.ts                     # 4 个内置工具与安全护栏
    │   └── index.ts                     # 主入口与沙盒靶场
    └── 03-streaming-eventbus/           # Demo 3：流式输出 + Part 模型 + Event Bus
        ├── part.ts                      # Session -> Message -> Part 判别联合类型
        ├── bus.ts                       # 类型安全的事件总线（类似 Spring EventBus）
        ├── stream-llm.ts                # SSE 流式解析 + async function* 异步生成器
        └── index.ts                     # 零 UI 耦合的流式引擎 + 双订阅者演示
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
