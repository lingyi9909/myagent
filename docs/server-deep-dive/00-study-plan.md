# OpenCode Server 端深度原理学习计划（全图解 + Java 架构映射版）

> **核心原则**：**不啃晦涩 TS 语法，先用架构图、时序图、状态机 + Java / Spring 后端思维把 OpenCode Server 端彻底吃透！**
> 对应真实仓库：`anomalyco/opencode` 的 **`packages/server/`（网关与通信层）** + **`packages/core/`（核心引擎与持久化层）**。

---

## 一、怎么学才不吃力？（本次学习方法约定）

每进入一个模块，我们严格按 **「4 步全图解」** 节奏走，每模块 5~8 分钟就能彻底掌握，**0% TS 语法焦虑**：

1. **先画架构图 / 时序图 / 状态机**：用图把数据怎么流、模块怎么协作、边界怎么兜底画到一眼看穿。
2. **一对一翻译成 Java / Spring 架构**：把每个概念映射成你烂熟于心的 `Filter`、`TenantContext`、`SseEmitter`、`CompletableFuture`、`AOP`、`RetryTemplate`。
3. **直击生产级痛点与设计取舍**：重点讲“为什么不能写成简单 demo，真实生产环境会踩哪些并发/断线/死锁坑，OpenCode 怎么优雅解决的”。
4. **按需对照极少量核心伪代码**：只有你特别好奇某个实现细节时，再抽最关键的 5~10 行逻辑翻译成白话，绝不堆大段 TS 源码。

---

## 二、OpenCode Server 端全景分层（一句话看清全貌）

```text
  [ 客户端：TUI 终端 / Desktop 桌面端 / Web / 手机配对端 ]
          │  REST 指令下行          ▲  SSE 状态上行 + WebSocket 交互终端
          ▼                         │
┌──────────────────────────────────────────────────────────────────────┐
│  Web 网关层：packages/server/（类比 Spring WebFlux + Gateway）         │
│  • 模块 1：路由、鉴权、全局异常中间件、多工作区隔离 (Location)          │
│  • 模块 2：实时事件流 (event-feed / SSE) + 交互式终端 (PTY WebSocket)  │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │ 调用内部服务
                                   ▼
┌──────────────────────────────────────────────────────────────────────┐
│  核心引擎层：packages/core/（类比 Spring Service + Domain + DAO）      │
│  • 模块 3：Session 执行引擎（主循环、并发排队、级联停止、模型重试）      │
│  • 模块 4：持久化与上下文（SQLite ER、代码快照回滚、后台 Compaction）   │
│  • 模块 5：工具管道与安全（6 道执行关卡、权限策略叠加、远程机器代理）    │
│  • 模块 6：多 Agent 与扩展（Subagent 树、后台 Job、MCP、Plugin AOP）   │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 三、6 大核心功能模块深度清单

### 模块 1｜Server 网关、鉴权与多工作区隔离（Location）
* **对应真实目录**：`packages/server/src/{api,routes,auth,location,pairing,remote-access}.ts`、`middleware/*`
* **Java 架构类比**：Spring MVC `@RestController` + `HandlerInterceptor` + 多租户 `TenantContext` + `@ControllerAdvice`
* **深入搞懂哪些功能**：
  1. 一个 OpenCode Server 进程如何同时服务 **多个项目目录 / 多个 Git Worktree** 且彼此状态、数据库、配置完全隔离？（`Location` / `Space` 抽象）
  2. 中间件链怎么设计：身份认证、CORS、ETag 缓存、请求追踪（`request-tracing`）、把内部异常统一映射成标准 HTTP 错误（`defect-response` / `schema-error`）。
  3. 远程访问与设备配对（`pairing.ts` / `remote-access.ts`）：手机或网页端怎么安全连上你本机跑着的 Server？

### 模块 2｜实时通信管道：EventBus + SSE + WebSocket PTY
* **对应真实目录**：`packages/server/src/{event-feed,handlers/event,handlers/pty-socket}.ts`、`packages/core/src/bus.ts`
* **Java 架构类比**：CQRS 读写分离 + Spring `ApplicationEvent` + `SseEmitter` + WebSocket
* **深入搞懂哪些功能**：
  1. 为什么发消息的 `POST` 接口不直接等模型跑完再返回，而是采用 **“REST 发指令 + SSE 长连接推增量事件”** 的异步解耦模型？
  2. 多客户端（TUI + Web 同时打开同一个会话）如何同步看到完全一致的打字机流和审批弹窗？
  3. 网络抖动 / 刷新页面重连时，怎么恢复当前运行态而不丢进度？
  4. 为什么普通的 `bash` 工具和交互式终端（`pty-socket.ts` / `persistent-pty.ts`）要拆开？WebSocket 终端接管与断线续连是怎么做的？

### 模块 3｜Session 核心引擎与并发调度编排（Server 端心脏）
* **对应真实目录**：`packages/core/src/session/{run-coordinator,inbox,prompt,runner/*,model-request,stop-tree}.ts`、`model-retry.ts`
* **Java 架构类比**：状态机工作流引擎 + 队列调度器 + 优雅停机树 + Spring `RetryTemplate`
* **深入搞懂哪些功能**：
  1. 一次会话执行的**完整生命周期状态机**（Idle → Running → WaitingPermission → Streaming → ToolExecuting → Compacting → Done/Aborted）。
  2. **并发与插队（`run-coordinator` + `inbox`）**：AI 正在跑第 3 轮工具时，用户突然又发了一条补充消息，Server 怎么排队、合并或唤醒（`doorbell.ts`）？
  3. **级联中断（`stop-tree.ts`）**：用户按下 `Ctrl+C` / 点停止按钮，Server 如何精准取消正在请求的 LLM HTTP 流、杀掉正在跑的子进程、并递归停止所有派生出的 Subagent？
  4. **高可用容错（`model-retry.ts`）**：遇到大模型 429 限流、503 抖动、流中断时，怎么自动指数退避重试与状态恢复？

### 模块 4｜状态持久化、代码快照回滚与后台上下文压缩
* **对应真实目录**：`packages/core/src/{database/*,snapshot.ts,blob-store.ts}`、`session/{store,revert,compaction,compaction-background,context-usage}.ts`
* **Java 架构类比**：MyBatis / SQLite 表设计 + Git 增量快照 + 后台定时/异步 GC
* **深入搞懂哪些功能**：
  1. 核心表结构设计：`Session` / `Message` / `Part` / `Permission` / `Todo` / `Blob`（为什么大图片、大文件输出要拆成 `blob-store` 而不是塞进消息表？）。
  2. **`/undo` 和 `/redo` 时光倒流原理（`snapshot.ts` + `revert.ts`）**：AI 改乱了 5 个文件，OpenCode 怎么做到一键把**代码文件 + 对话历史**同时无损回滚到 2 轮之前？（背后借助 Git Tree 轻量快照，还不污染你自己的 Git 提交记录！）
  3. **Token 计量与后台压缩（`context-usage.ts` + `compaction-background.ts`）**：怎么统计缓存命中率与上下文水位？怎么做到压缩时不卡死用户交互？

### 模块 5｜工具执行管道、权限策略树与安全沙箱
* **对应真实目录**：`packages/core/src/{tool/runtime.ts,permission.ts,permission/policy.ts,file-access.ts,file-mutation.ts,worktree.ts}`
* **Java 架构类比**：Interceptor 责任链 + Spring Security 规则树 + 并发锁 + 远程 Worker 代理
* **深入搞懂哪些功能**：
  1. 一次工具调用从进门到出门经过的 **6 道标准关卡**：参数校验 → 权限策略计算 → 人类挂起审批 → Plugin 前置 Hook → 沙箱执行与输出截断 → 后置 Hook & 结果落库。
  2. **权限策略的复合叠加算法（`policy.ts`）**：默认规则、Agent 规则、项目保存的 `Always` 规则、Session 临时规则、无人值守（`Unattended`）规则冲突时，谁覆盖谁（`override` vs `fallback`）？
  3. **文件修改并发安全（`file-access.ts` / `file-mutation.ts`）**：防止跨目录逃逸、大小写敏感陷阱（macOS/Windows vs Linux）、read-before-edit 与多工具并发改同一文件。
  4. **远程机器与 Worktree 沙箱（`machine/` + `worktree.ts`）**：Server 怎么把文件读写和命令执行透明路由到远程开发机或隔离 Git Worktree 中？

### 模块 6｜多 Agent 编排、后台异步任务与插件体系
* **对应真实目录**：`packages/core/src/{agent.ts,job.ts,mcp/*,skill.ts,plugin/*}`、`session/{subagent-job,subagent-depth,background,subagent-completion}.ts`
* **Java 架构类比**：`ExecutorService` 异步任务 + 递归深度熔断 + JDBC 适配器 + Spring AOP 拦截器
* **深入搞懂哪些功能**：
  1. **Subagent 父子协作全链路**：父会话如何拉起子会话、如何用 `subagent-depth.ts` 防止 AI 无限递归套娃、子任务跑在后台（`background.ts` / `job.ts`）完成后如何自动把结果投递回父会话的收件箱？
  2. **MCP 生命周期管理（`mcp/`）**：Server 启动、健康检查、OAuth 鉴权、工具动态刷新、进程崩溃自动重启。
  3. **Plugin Hook 切面机制（`plugin/`）**：OpenCode 暴露了哪些生命周期 Hook（类似 Spring AOP 的 `@Before` / `@After`），允许外部插件无缝篡改 Prompt、拦截工具参数、自定义事件响应？

---

## 四、推荐学习推进顺序

按「从外到内、由浅入深」推进，每学完 1 个模块就打勾沉淀一份全图解笔记到 `docs/server-deep-dive/`：

1. **模块 1（网关 & Location 隔离）** → 搞懂请求怎么进门、多项目怎么隔离
2. **模块 2（EventBus + SSE + PTY）** → 搞懂实时推送与双通道通信
3. **模块 3（Session 调度引擎）** → **最核心！** 搞懂主循环、排队、停止树、重试
4. **模块 4（存储、快照回滚 & 压缩）** → 搞懂数据落盘与时光倒流 `/undo`
5. **模块 5（工具管道 & 权限策略树）** → 搞懂安全边界与规则叠加
6. **模块 6（多 Agent、后台 Job & Plugin AOP）** → 搞懂编排与无限扩展能力
