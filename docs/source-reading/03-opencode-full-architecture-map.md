# 真源码精读 #3：OpenCode 完整全景架构图（Client / Server / 内核引擎职责全拆解）

> **测绘依据**：直接基于 GitHub 实时仓库 `anomalyco/opencode` 的真实目录结构（`packages/client`、`packages/protocol`、`packages/server`、`packages/core`）。
> **阅读目标**：用 **2 张超详细全景图（分层架构图 + 端到端时序图）+ 3 层职责全清单**，一次性搞清楚 OpenCode 里 **Client、Server、内核引擎** 各自到底干了哪些事、边界划在哪里。

---

## 一、OpenCode 完整全景分层架构图（真实源码模块映射）

```mermaid
flowchart TB
  subgraph UI["表现层 UI（只管展示与用户输入，不含任何 Agent 业务逻辑）"]
    direction LR
    TUI["TUI 终端<br/>packages/tui"]
    WEB["Web 工作台<br/>packages/ui"]
    DESK["Desktop 桌面壳<br/>packages/desktop"]
    CLI["CLI / Headless<br/>packages/cli"]
  end

  subgraph CLIENT["Layer 1：OpenCode Client（packages/client + packages/protocol + packages/sdk）"]
    direction LR
    C_PROBE["进程探测与竞争拉起<br/>service.ts / service-probe.ts<br/>service-contender.ts / service-version.ts"]
    C_PROTO["单一事实契约 Protocol<br/>protocol/src/api.ts<br/>groups/ · errors.ts"]
    C_SSE["共享 SSE 多路复用 & PTY 交接<br/>shared-events.ts<br/>pty-handoff.ts"]
    C_SDK["多范式调用适配<br/>effect/ · promise/ · solid/<br/>rpc-runtime.ts"]
  end

  subgraph SERVER["Layer 2：OpenCode Server（packages/server/src/ —— 薄网关、鉴权与背压扇出）"]
    direction LR
    S_MW["鉴权 / 配对 / 脱敏追踪中间件<br/>auth.ts · pairing.ts · remote-access.ts<br/>request-tracing.ts · middleware/"]
    S_HAND["45 个领域 HTTP Handlers<br/>handlers/session · message · permission<br/>form · mcp · skill · worktree · pty"]
    S_FEED["EventFeed SSE 扇出与背压<br/>event-feed.ts (有界队列 4096)<br/>按类型过滤 + 慢消费踢断防 OOM"]
    S_BOOT["依赖装配 & 多目录路由<br/>routes.ts (applicationServiceNodes)<br/>location.ts · space-store.ts"]
  end

  subgraph CORE["Layer 3：OpenCode 内核引擎（packages/core/src/ —— 7 大核心子系统）"]
    direction TB
    subgraph CORE_TOP["调度控制与执行大脑"]
      direction LR
      K_SCHED["① 并发调度控制室<br/>session/inbox.ts (steer/queue)<br/>session/doorbell.ts (2字段4状态机)<br/>session/run-coordinator.ts · stop-tree.ts"]
      K_RUN["② Agent 主循环 Runner<br/>runner/index · step · llm · retry<br/>projector.ts · synthetic.ts<br/>thinking-signature.ts"]
      K_CTX["③ 上下文与后台压缩<br/>system-prompt.ts · cwd-instructions.ts<br/>context-usage.ts · compaction*.ts<br/>tool-output.ts · blob-store.ts"]
    end
    subgraph CORE_MID["模型、工具与生态扩展"]
      direction LR
      K_LLM["④ 多模型适配与自愈<br/>aisdk.ts · model-resolver.ts<br/>model-retry.ts · tool/model-policy.ts<br/>plugin/tool-input-repair.ts"]
      K_TOOL["⑤ 工具 / 文件护栏 / PTY / 快照<br/>tool/runtime.ts · patch-grammar.txt<br/>file-mutation.ts · persistent-pty.ts<br/>snapshot.ts · revert.ts · worktree.ts"]
      K_EXT["⑥ MCP 池 / Skills / Plugin / 子Agent<br/>mcp/pool+resilience+oauth+stdio<br/>skill/discovery.ts · plugin/hooks.ts<br/>agent.ts · session/subagent*.ts"]
    end
    subgraph CORE_BOT["⑦ 安全治理、事件总线与持久化底座"]
      direction LR
      K_SEC["安全审批与托管策略<br/>permission.ts · policy.ts · saved.ts<br/>form.ts · managed-policy.ts"]
      K_BUS["内部事件总线 & 多目录容器<br/>bus.ts · location-service-map.ts<br/>location-lifecycle.ts"]
      K_DB["持久化事务存储<br/>database/ (SQLite + Drizzle)<br/>kv.ts · session/store.ts"]
    end
  end

  subgraph EXT["外部世界"]
    direction LR
    E_LLM["大模型 API<br/>Anthropic / OpenAI / DeepSeek / Qwen"]
    E_MCP["外部 MCP Server<br/>DB / 日志 / GitHub / 工单"]
    E_OS["本地文件系统 / Git / Shell / LSP"]
  end

  UI --> CLIENT
  CLIENT -- "HTTP REST + SSE /event + WS(PTY)" --> SERVER
  SERVER -- "进程内 Effect Service 零序列化调用" --> CORE
  K_BUS -- "Bus.listen 推送事件" --> S_FEED
  S_FEED -- "SSE data 帧" --> C_SSE
  K_LLM --> E_LLM
  K_EXT --> E_MCP
  K_TOOL --> E_OS
```

---

## 二、三层到底分别干了什么？（逐层深度拆解 + Java 对照）

### 1. OpenCode Client 层（`packages/client` + `packages/protocol` + `packages/sdk`）
很多初学者以为 Client 就是发个 `fetch()`，其实 OpenCode 的 Client 干了 **4 件很重要的事**：
1. **统一强类型协议契约（`packages/protocol`）**：集中定义所有 HTTP 路由、入参/出参 Schema、SSE 事件联合类型和业务错误码，Server 和 Client 共同引用（类似 Java 多模块里的 `api-contract` Jar）。
2. **后台 Server 进程探测、版本校验与竞争拉起（`service.ts` / `service-probe.ts` / `service-contender.ts` / `service-version.ts`）**：
   * 你同时开 5 个终端窗口跑 `opencode`，Client 会先探测本地是否已有活着的 Server，校验版本是否匹配；如果没有，多个客户端通过 `contender` 机制安全竞争，**保证只拉起 1 个共享守护进程**。
3. **共享单条 SSE 事件流多路复用（`shared-events.ts`）**：整个客户端只和 Server 维持 1 条 SSE 长连接，在本地内存把事件扇出给所有页面组件，并负责断线重连。
4. **多范式 SDK 封装 + PTY 交接（`effect/`、`promise/`、`solid/`、`pty-handoff.ts`）**：内部用 Effect 版、外部脚本用普通 Promise 版、UI 用 Solid 响应式绑定，并在 Server 重启时交接持久终端句柄。

---

### 2. OpenCode Server 层（`packages/server/src/`）
Server 层严格遵守 **“薄网关、零业务循环、零 SQL”** 原则（类似 Spring Boot Web 层），只干 **4 件事**：
1. **依赖拓扑装配与优雅停机（`routes.ts` 的 `applicationServiceNodes`）**：
   * 按精确顺序组装 30+ 个内核 Service（例如 `PersistentPty` 与 `Shell.daemonNode` 排在 `Session` 之前启动、之后关闭，保证停机时先优雅中止所有会话，再去杀后台终端命令！）。
2. **安全中间件管线（`auth.ts`、`pairing.ts`、`remote-access.ts`、`cors.ts`、`request-tracing.ts`、`middleware/`）**：
   * 本机配对码、远程访问鉴权、URL 敏感参数脱敏追踪（`REDACTED_URL_PARAMS`）、按请求路径解析目录上下文（`session-location` / `form-location`）、统一异常响应映射。
3. **45 个薄 HTTP Handlers（`handlers/*.ts`）**：
   * 覆盖 `session`、`message`、`permission`、`form`、`mcp`、`skill`、`agent`、`plugin`、`worktree`、`pty`、`blob`、`usage` 等全部能力；每个 Handler 只做反序列化 → 调 `packages/core` 服务 → 返回响应。
4. **SSE 事件扇出与背压保护（`event-feed.ts`）**：
   * 监听内核 `Bus`，按订阅者关心的事件类型过滤、懒编码（同一条事件只 `JSON.stringify` 一次复用给所有连接），并给每个订阅者分配 **`SubscriberCapacity = 4096` 有界队列**——慢消费者打满直接触发 `SubscriberOverflowError` 踢断，绝不拖垮 Server 内存！

---

### 3. OpenCode 内核引擎（`packages/core/src/`）—— 真正的 Agent 操作系统
内核完全不关心 HTTP/Cookie/UI，内部拆成 **7 大协同子系统**：

| 子系统 | 核心源码路径 | 核心职责（干了什么） | Java/Spring 架构类比 |
| :--- | :--- | :--- | :--- |
| **① 并发调度控制室** | `session/inbox.ts`<br/>`session/doorbell.ts`<br/>`session/run-coordinator.ts`<br/>`session/stop-tree.ts` | 持久化收件箱（`steer` 步间插队 / `queue` 空闲排队）+ 2 字段持久化门铃 4 状态机 + 单 Session 严格串行协调器（`recheck` 封死退出竞态）+ 父子会话树级联停止 | Outbox 表 + 数据库 CAS 乐观锁 + 单 Key 串行 Worker 引擎 |
| **② Agent 主循环 Runner** | `session/runner/index.ts`<br/>`step.ts` · `llm.ts`<br/>`projector.ts` · `synthetic.ts` | 把 DB 里的 `Message/Part` 投影成模型消息、驱动多轮 ReAct 循环、实时流式吐字与工具调度、中断时补齐合成 `ToolResult`（防 400）、保留 Thinking 签名 | 核心状态机服务 `AgentExecutionEngine` |
| **③ 上下文与后台压缩** | `system-prompt.ts`<br/>`cwd-instructions.ts`<br/>`context-usage.ts`<br/>`compaction*.ts` · `tool-output.ts` | 拼装稳定缓存前缀、随访问路径动态发现子目录规范、分类统计 Token、触发**后台异步压缩**与子 Agent 独立压缩、超大工具输出截断卸载到 `BlobStore` | `ContextAssembler` + Token 预算监控 + 异步摘要 Job + 对象存储 |
| **④ 多模型适配与自愈** | `aisdk.ts` · `model-resolver.ts`<br/>`model-retry.ts`<br/>`tool/model-policy.ts`<br/>`plugin/tool-input-repair.ts` | 抹平多模型 Provider 协议差异、429/网络异常退避重试、按模型能力切换工具策略、**自动修复模型吐出的畸形 JSON 工具参数** | Spring AI `ChatModel` + Resilience4j 重试 + JSON 容错修复器 |
| **⑤ 工具、文件、PTY 与快照** | `tool/runtime.ts`<br/>`file-mutation.ts` · `persistent-pty.ts`<br/>`snapshot.ts` · `revert.ts` · `worktree.ts` | 精准 Patch 代码编辑、文件访问越界与并发写保护、脱离 Session 生命周期的持久 PTY 守护进程、改前轻量快照一键无损回滚、Git Worktree 并发写隔离 | `ToolExecutor` + 独立容器/沙箱执行器 + 文件快照服务 |
| **⑥ 生态扩展与子 Agent** | `mcp/pool.ts` · `resilience.ts` · `oauth.ts`<br/>`skill/discovery.ts`<br/>`plugin/hooks.ts` · `supervisor.ts`<br/>`agent.ts` · `subagent*.ts` | MCP 连接池/断线重连/OAuth、Skill 多目录扫描与懒加载、Plugin 生命周期监督与钩子（Plan/Memory 均作为插件实现）、子 Agent 深度熔断与后台异步作业 | MCP Client Pool + SPI 插件框架 + Spring AOP + 隔舱异步子任务 |
| **⑦ 安全治理与持久化底座** | `permission.ts` · `policy.ts` · `saved.ts`<br/>`form.ts` · `managed-policy.ts`<br/>`bus.ts` · `database/` · `location-service-map.ts` | `allow/ask/deny` 策略引擎 + `Deferred` 挂起唤醒人工审批 + 结构化表单 + 组织级托管策略 + 内部 `Bus` 事件总线 + SQLite/Drizzle 事务仓储 + 多目录隔离容器 | `PermissionGuard(CompletableFuture)` + EventBus + MySQL/PG 事务层 |

---

## 三、端到端完整时序图（发一条消息 + 触发审批 + 流式回推）

```mermaid
sequenceDiagram
  autonumber
  participant UI as TUI / Web UI
  participant Cli as OpenCode Client<br/>(protocol + shared-events)
  participant Srv as OpenCode Server<br/>(auth + handlers + event-feed)
  participant Sched as Core 调度室<br/>(inbox + doorbell + coordinator)
  participant Run as Core 主循环<br/>(runner/step + projector)
  participant Sec as Core 安全阀<br/>(permission + form)
  participant Tool as Core 工具/MCP/PTY<br/>(+ snapshot)
  participant LLM as 大模型 API

  UI->>Cli: 用户发送 Prompt
  Cli->>Srv: POST /session/:id/prompt (附带 directory)
  Srv->>Srv: 鉴权 / 脱敏追踪 / 定位 Location 目录实例
  Srv->>Sched: SessionInbox.admit() + SessionDoorbell.ring() (同事务!)
  Srv-->>Cli: 202 Accepted (请求立即返回，不阻塞 HTTP)
  Sched->>Sched: RunCoordinator.poke() → CAS 抢占门铃启动单协程
  Sched->>Run: drain(): 提升 inbox 消息，投影历史 Part + SystemPrompt
  Run->>LLM: 流式请求 (aisdk + model-retry)
  LLM-->>Run: 流式 Chunk (Reasoning / Text / ToolCall)
  Run-->>Srv: 发布 Bus 增量事件 → EventFeed(4096 队列)
  Srv-->>Cli: SSE data 帧推送
  Cli-->>UI: 实时打字机渲染 + 展示工具卡片

  Note over Run,Sec: 模型请求执行高危 bash / 改文件
  Run->>Sec: Permission.ask() 命中 "ask" 策略
  Sec-->>Srv: Bus 发布 permission.asked → SSE 推给前端
  Srv-->>UI: 弹出审批卡片（Core 协程在 Deferred.await 原地挂起！）
  UI->>Srv: 用户点击“允许” → POST /permission/:reqId/reply
  Srv->>Sec: Deferred.succeed("allow_once") 瞬间唤醒主循环！

  Run->>Tool: 打 Snapshot 快照 → 执行工具/MCP/PTY → 截断超大输出
  Tool-->>Run: 返回 Observation（或报错自愈提示）
  Run->>LLM: 带着工具结果进入下一轮 Step，直到 finish_reason="stop"
  Run->>Sched: 本轮结束 → settle() 临界区复核 recheck/门铃
  Sched-->>Srv: Bus 发布 session.execution.succeeded → SSE 通知 UI 完成
```
