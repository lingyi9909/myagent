# 基于 OpenCode 开发公司内部 Agent（二）：业界成熟架构横评与最佳实践（OpenCode vs Claude Code vs OpenAI Codex）

> **调研来源**：结合 GitHub 真实仓库 `anomalyco/opencode`、`openai/codex`（`codex-rs/`）、Claude Code / Anthropic Agent SDK 官方工程实践，以及 Anthropic 经典指南 *Building Effective Agents* 提炼而成。
> **核心目的**：让你在基于 OpenCode 设计公司内部 Agent 时，站在 OpenCode、Claude Code、Codex 三大顶尖系统的肩膀上，**精准吸收各自最成熟的生产经验，避开前人踩过的坑**。

---

## 一、三大顶级 Agent 架构全景横评（企业二次开发视角）

| 核心维度 | **OpenCode** (`anomalyco/opencode`) | **Claude Code / Agent SDK** (Anthropic) | **OpenAI Codex** (`openai/codex`, Rust) |
| :--- | :--- | :--- | :--- |
| **进程与通信架构** | **Client / Server 分离**（内置 HTTP API + SSE `EventFeed`，天然支持 Web/Desktop/TUI/后端集成） | CLI + **Claude Agent SDK**（支持程序化嵌入与异步回调钩子） | **Rust `app-server` 守护进程**（统一类型化协议服务 TUI / Desktop / IDE / SDK） |
| **安全隔离设计** | **策略权限模型**（`permission.ts` 的 `allow/ask/deny` + `form.ts` + 目录绑定 `Location`） | **Permission Modes + Sandboxed Bash + 确定性 Hooks 拦截** | **OS 级物理沙箱与审批彻底解耦**（`sandbox_mode`: `read-only` / `workspace-write` + Linux `bwrap`/Windows Sandbox + `network-proxy` + 独立 `approval_policy` + `execpolicy` 规则引擎） |
| **项目规范与知识注入** | `AGENTS.md` + `SKILL.md`（按目录发现 + 懒加载） | **`CLAUDE.md` (<200 行) + 路径作用域 `.claude/rules/`（`paths` 匹配按需加载）** + Skills | `AGENTS.md` + `skills` + `memories`（跨会话长期记忆模块） |
| **确定性扩展钩子** | **Plugin / SDK Plugins**（`packages/plugin`） | **生命周期 Hooks**（`PreToolUse` / `PostToolUse` / `Stop` / `Compaction`，代码级 100% 确定性触发） | `hooks` + `execpolicy-rules` + `guardian-context`（安全守护复核） |
| **多 Agent 与并发写隔离** | `agent.ts`（Build/Plan/Subagent）+ `worktree.ts` | `.claude/agents/`（按角色限制工具 + **分级模型路由** + Git Worktree + **Second-Opinion 评审子 Agent**） | `agent-roles` + `worktree` + `agent-message-board-host`（多 Agent 共享协作面板） |
| **外部工具生态** | 标准 **MCP Client** + 内置代码/Shell/LSP 工具 | 标准 **MCP** + 精简内置工具（强调少而精） | `codex-mcp` / `rmcp-client`（明确区分沙箱内 Shell 与沙箱外 MCP 能力边界） |
| **可观测性与追踪** | `EventLogger` + `request-tracing` + SQLite 持久化 | 钩子埋点导出审计与合规轨迹 | 原生内置 **`otel`（OpenTelemetry）+ `rollout-trace`** 全链路追踪 |
| **企业内部二开优势** | **最适合私有化自建平台**：开源、多模型自由切换（DeepSeek/Qwen/Kimi/Claude）、自带 Server API 方便 Java 对接 | 工程理念最前沿：**Hooks + 路径规则 + 分级子 Agent + Harness 极简哲学**极具参考价值 | **安全与企业级治理标杆**：OS 沙箱与审批解耦、`execpolicy`、OpenTelemetry 追踪最值得抄 |

---

## 二、OpenAI Codex（`openai/codex`）最值得企业抄的 3 个硬核设计

看 `openai/codex` 的 `codex-rs/` 源码结构，你会发现它在**企业级安全与工程稳定性**上做得非常极致：

### 1. 「物理沙箱」与「人工审批」彻底解耦（正交设计）
很多团队把“权限”混成一锅粥；Codex 把它严格拆成两个独立维度：
* **`sandbox_mode`（物理围墙：技术上能碰什么）**：
  * `read-only`：只读文件系统，禁止改文件、禁止外网；
  * `workspace-write`：只允许写当前工作区，默认断网（配合 `network-proxy` 控制出站域名白名单）；
  * `danger-full-access`：完全放开。
* **`approval_policy`（交互策略：什么时候停下来问人）**：
  * 哪怕在 `workspace-write` 沙箱内，也可以配置安全命令自动跑、高危命令才问人；而需要越过沙箱的动作才触发人工提权确认。
* **给你的启发**：做公司内部 Agent 时，**不要只靠 Prompt 告诉 AI“别删库、别访问外网”**！先在容器/OS/账号层把数据库账号设为只读、把目录权限锁死（物理沙箱），再在 OpenCode 层配 `allow/ask/deny`（业务审批）。

### 2. 声明式命令策略（`execpolicy`）而非硬编码正则堆砌
* Codex 专门拆出了 `execpolicy` / `execpolicy-rules` 模块，用结构化前缀规则判定哪些命令行可以直接放行、哪些必须拦截或询问，而不是靠一堆脆弱的正则猜测命令含义。
* **给你的启发**：公司内部如果允许 Agent 跑 Shell/运维脚本，维护清晰、可读的**命令前缀白名单与高危黑名单**，比试图写万能正则去“猜语义”可靠得多。

### 3. 原生 OpenTelemetry（`otel`）与执行回放（`rollout-trace`）
* Codex 把每次 Agent 执行的每一步 Turn、工具耗时、模型 Token、失败原因按标准 Trace 导出，方便事后复盘与性能分析。
* **给你的启发**：Java 团队天然熟悉 SkyWalking / OpenTelemetry！在你的 Java 网关层给每次 OpenCode 任务打上 `traceId`，把“提交 → Skill 发现 → 每次工具调用 → 审批等待 → 终态判定”全串进公司现有的链路追踪系统！

---

## 三、Claude Code & Anthropic 官方最值得抄的 4 条黄金法则

Anthropic 的 *Building Effective Agents* 与 Claude Code 工程实践，几乎定义了当下 Agent Harness（执行底座）设计的行业共识：

### 1. Workflows 优先于 Agents，极简 Harness 优先于过度封装
* **核心思想**：如果一个流程步骤完全确定（如“提取单号 → 调 3 个固定接口 → 填模板”），直接用确定性 Java 代码编排（Workflow），**不要让大模型瞎逛**；只有在路径不固定、需要动态试错调研的场景，才交给 Agent 自主循环！
* **不要过度发明复杂协议**：大模型天生最擅长调用简单、通用、语义清晰的工具（读文件、查日志、执行受控命令、调扁平 MCP 接口）；过度发明奇葩的自定义输出格式契约，反而会降低模型智商和兼容性。

### 2. 严控常驻上下文：`CLAUDE.md < 200 行` + 按路径/按需渐进加载
* **反面教材**：把公司 30 页 Confluence 规范全塞进 `AGENTS.md` / System Prompt——结果每次对话白烧 15K Token，模型还因为“中间迷失”根本不遵守。
* **成熟做法**：
  1. 根目录 `AGENTS.md` 控制在 **200 行以内**（只写目录地图、必跑命令、绝对红线）；
  2. 细粒度规范放进**路径级规则**（只当 AI 碰到 `src/payment/**` 时才注入支付规范）或 **Skills（`SKILL.md`）**，做到 **Just-in-Time（用到时再加载）**！

### 3. 确定性 Hooks（把“软提示词”变成“硬代码门禁”）
* Claude Code 的 `PreToolUse` / `PostToolUse` / `Stop` Hooks 是行业公认的神级实践：
  * 靠 Prompt 说“请不要修改 `.env`，改完代码请跑单测”，模型总有 5% 概率忘掉；
  * 用 **`PreToolUse` Hook** 拦截对敏感文件/敏感命令的调用，用 **`Stop` Hook** 在模型宣布完成前自动跑确定性校验（不通过就打回继续修），直接做到 **100% 确定性兜底**！
* **对应到 OpenCode**：用 OpenCode 的 **Plugin 钩子** + **Java 网关层后置校验**，实现完全等价的确定性门禁！

### 4. Subagent 成本与质量双优化：分级模型路由 + 独立复核（Second-Opinion）
* **分级模型路由**：探索代码库、扫日志、做信息汇总的只读子 Agent，路由到**便宜且极快的轻量模型**；真正做根因推理、写核心代码的 глав/主 Agent，才用**最强推理模型**——整体成本可直降 40%~60%！
* **Second-Opinion 评审模式**：高风险变更（如生成 SQL 变更脚本、改核心金融代码）完成后，派生一个**全新干净上下文的评审子 Agent**（看不到主 Agent 刚才怎么“说服自己”的，避免确认偏误），专门挑刺审查！

---

## 四、基于 OpenCode 开发公司内部 Agent：终极“抄作业”落地清单

准备在公司做技术方案设计时，直接对照下面这张清单逐项勾选：

| 层次 | ✅ 直接抄作业（强烈推荐落地） | ⚠️ 千万别踩的坑（反模式） |
| :--- | :--- | :--- |
| **1. 系统架构** | **Java 控面 + OpenCode 引擎分离**：OpenCode 当无状态/可重建执行引擎，业务状态、权限、审计放 Java + DB | 直接 Fork 魔改 OpenCode 核心源码写死公司业务逻辑，导致无法升级 |
| **2. 知识与工具** | `AGENTS.md`（<200 行）+ `SKILL.md`（按业务场景懒加载）+ 扁平化 MCP Server（报错即提示词） | 把 50 个内部复杂微服务接口直接转成 50 个 MCP 工具全量塞给模型 |
| **3. 通信与并发** | **共享单条 SSE + 快照轮询双保险** + 有界并发池 + `CLAIMED → DISPATCHED → FINALIZED` 三阶段重启对账 | 每个请求开一条阻塞 HTTP 干等 10 分钟，或重启后直接重发 Prompt |
| **4. 安全沙箱** | **借鉴 Codex 双层解耦**：底层用只读账号/容器/目录锁做物理围墙，上层用 OpenCode 权限阀 + 脱敏日志 | 只靠 System Prompt 叮嘱 AI “千万不要删库、不要泄露密码” |
| **5. 确定性门禁** | **借鉴 Claude Code Hooks**：关键步骤前后加确定性校验（Schema / `EXPLAIN` / 单测 / 脱敏过滤），区分“目标业务异常”与“Agent 执行失败” | 写死脚本 JSON 字段白名单，或只凭模型嘴上说“排查失败”就误判任务异常 |
| **6. 成本与质量** | 保持 System Prompt 前缀稳定（吃满 Prompt Caching）+ 只读探索丢给轻模型 Subagent + 建 20~50 题业务 Eval 回归集 | 每次改完 Skill 靠人工随手聊两句就上线，没有回归评测基准 |
