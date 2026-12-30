# 基于 OpenCode 开发公司内部 Agent（一）：OpenCode Server 协议与 Java 后端集成架构

> **目标读者**：打算以 **OpenCode 作为底层 Agent 执行引擎（Runtime）**，用 **Java（Spring Boot）+ Web 工作台** 搭建公司内部 Agent 平台的架构师/研发工程师。
> **源码依据**：本篇核心模块与机制均对照真实 GitHub 仓库 `anomalyco/opencode` 的 `packages/server/src/`（`routes.ts`、`event-feed.ts`、`location.ts`）与 `packages/core/src/`（`session.ts`、`permission.ts`、`form.ts`、`mcp/`、`skill.ts`）。

---

## 一、先定架构边界：Java 后端和 OpenCode 各自管什么？

基于 OpenCode 做公司内部 Agent，**最忌讳魔改 OpenCode 内核塞业务代码**（一旦官方升级，合并冲突直接爆炸）。
成熟的企业级落地架构一定是 **双层解耦架构**：

```text
  ┌───────────────────────────────────────────────────────────────────────────┐
  │                       公司内部前端（Web 工作台 / IM 机器人 / 业务页嵌入）      │
  └─────────────────────────────────────┬─────────────────────────────────────┘
                                        │ HTTP / SSE（走公司统一 SSO / 鉴权）
                                        ▼
  ┌───────────────────────────────────────────────────────────────────────────┐
  │            你的 Java（Spring Boot）业务网关与任务编排层（Control Plane）       │
  │  • 公司身份认证 / RBAC 权限 / 多租户归属校验                                  │
  │  • 业务场景管理（绑定目录、Skill、模型、最大并发池、任务幂等与 SQLite/MySQL 落库）│
  │  • 统一共享 SSE 事件消费 + 快照兜底 + 重启后只读对账（绝不盲目重放 Prompt）     │
  │  • 脱敏审计日志、结果确定性校验、异常分类诊断                                  │
  └─────────────────────────────────────┬─────────────────────────────────────┘
                                        │ 内网 HTTP API + SSE（Headless 模式）
                                        ▼
  ┌───────────────────────────────────────────────────────────────────────────┐
  │               OpenCode Server（Agent Execution Runtime / Data Plane）      │
  │  • Session & Message/Part 管理 · Agent 主循环 · 上下文压缩 · Subagent 调度    │
  │  • Skill 发现与懒加载 · MCP 客户端 · Permission / Form 挂起审批 · Snapshot   │
  │  • PersistentPty / Shell / 文件读写 / Worktree 隔离                         │
  └─────────────────────────────────────┬─────────────────────────────────────┘
                                        │ MCP / 本地脚本 / LSP
                                        ▼
  ┌───────────────────────────────────────────────────────────────────────────┐
  │            公司内部业务系统（数据库 / 日志中心 / 监控 / 工单 / GitLab / API）  │
  └───────────────────────────────────────────────────────────────────────────┘
```

**一句话记住分工**：
* **OpenCode** 负责 **“AI 怎么思考、怎么调工具、怎么压缩记忆、怎么挂起等审批”**；
* **Java 后端** 负责 **“谁能用、能访问哪个目录、并发开多大、重启怎么对账、日志怎么脱敏、结果算不算真正成功”**。

---

## 二、透视 OpenCode Server 真实核心模块（对照 `anomalyco/opencode`）

在真实 OpenCode 源码 `packages/server/src/routes.ts` 与 `packages/core/src/` 中，做二次开发最需要关注以下 **6 个核心模块**：

| OpenCode 真实模块 | 职责说明 | Java 后端对接时必知要点 |
| :--- | :--- | :--- |
| **`LocationServiceMap` / `location.ts`** | 按项目/场景目录隔离实例上下文（Skill、Config、Watcher 均按目录生效） | 创建 Session 时**必须显式传 `location.directory`** 并回验返回值，严禁让不同业务共享默认根目录！ |
| **`Session` (`session.ts`)** | 管理会话生命周期、Message 与 Part 存储、Prompt 投递、中止 (`interrupt`) | 1 个业务任务 = 1 个独立 Session；支持异步投递（`prompt` 入队 / `prompt_async`），不阻塞 HTTP 线程 |
| **`EventFeed` (`event-feed.ts`)** | 把内部 `Bus` 事件编码成 SSE (`data: {...}\n\n`) 推送给订阅方 | **真实源码关键细节**：每个订阅者队列上限 **`SubscriberCapacity = 4096`**，消费太慢会触发 `SubscriberOverflowError` 被强制踢断！ |
| **`Permission` & `Form` (`permission.ts`, `form.ts`)** | 危险操作权限审批 & 需要人类补填信息的结构化表单 | 两者都会**挂起 Agent 执行流**！前端交互场景要弹窗回复；无人值守后台 API 必须立刻检测并中断！ |
| **`Mcp` & `Skill` (`mcp/`, `skill.ts`)** | 发现并连接外部 MCP Server、按目录扫描 `SKILL.md` 元数据 | 投递前先查 `skill.list` 确认 Skill 已就绪且归属目录一致，避免“盲发 Prompt 结果模型根本没加载 Skill” |
| **`Worktree` & `Snapshot` (`worktree.ts`, `snapshot.ts`)** | Git Worktree 并发写隔离 & 文件修改快照回滚 | 研发类 Agent 多人/多子 Agent 并发改代码时，靠 Worktree 物理隔离目录，防互相覆写 |

---

## 三、Java 后端集成 OpenCode 必须打通的 4 条“生产生命线”

### 生命线 1：单条共享 SSE + 快照轮询双保险（千万别 1 任务开 1 条 SSE！）

对照 OpenCode `packages/server/src/event-feed.ts` 的真实机制：
* OpenCode 的 `EventFeed` 用的是 **有界队列（容量 4096）**；如果高并发下你的后端给每个任务单独开一条 SSE，或者在 SSE 回调里做慢 DB 写入，队列一旦打满就会被 OpenCode 抛出 `SubscriberOverflowError` 直接断流！
* **工业级最佳实践**：
  1. **共享单连接 + 内存路由**：整个 Java 服务只维护 **1 条** 后台长连接订阅 OpenCode `/event`（按事件类型过滤，只订关心的 `session.*` / `permission.*` / `form.*`），收到事件后按 `sessionID` 在内存中快速分发（O(1) `ConcurrentHashMap` 路由），绝不阻塞读取线程！
  2. **事件流 + 快照轮询双保险**：
     * **SSE 在线时**：事件到达立刻唤醒对应任务的快照核验（秒级响应），同时配合 5~6 秒一次的低频兜底轮询；
     * **SSE 断线重连中**：自动降级为 1~2 秒一次的只读快照轮询（`session.messages` + `session.active` + `permission.list`），确保**断网重连绝不丢终态、绝不挂死任务**！

```java
// 【Java 架构伪代码】展示企业后端集成 OpenCode 的核心调度骨架
public class OpenCodeEventDispatcher {
    // 整个服务共享一条 SSE 连接，通过 sessionID 路由到对应任务的状态机（防连接爆炸 & 慢消费）
    private final ConcurrentHashMap<String, TaskStateMachine> activeSessions = new ConcurrentHashMap<>();

    public void onSseEvent(OpenCodeEvent event) {
        // 1. 绝不在 SSE IO 线程做耗时 DB 操作！先交给轻量内存状态机，再异步唤醒核验
        TaskStateMachine machine = activeSessions.get(event.sessionId());
        if (machine == null) return; // 非本服务任务或已结束，直接忽略

        // 2. 按 event.id 去重 + 按投递时间戳过滤旧事件（防乱序/重复回放）
        machine.observeNativeEvent(event);

        // 3. 收到终态/阻断事件（execution.succeeded / failed / permission.asked）立刻唤醒等待线程
        if (event.isTerminalOrBlocking()) {
            machine.wakeUpSnapshotCheck();
        }
    }
}
```

### 生命线 2：多用户 & 多场景硬隔离（防止“越权”和“串台”）

在公司内部，同一个 OpenCode 实例往往要服务多个部门或多种业务场景（如“代码评审”、“日志排查”、“SQL 查询”）：
1. **目录级隔离**：每个业务场景分配独立的 `workspace/scene-dir`，创建 Session 时显式传入 `location.directory`；如果启用了子 Agent，读取子会话数据时也必须复核子会话的 `parentID` 归属链和 `directory` 边界！
2. **权限最小化下发**：创建 Session 时显式绑定该场景的最小权限集（例如排查场景禁写代码、限制高危 Shell），**并在创建返回后校验 OpenCode 实际生效的目录和权限未被放宽**。
3. **业务用户隔离**：对外查询任务接口，SQL 条件必须强制带上 `(client_id, user_hash, task_id)`，杜绝横向越权偷看别人的排查结论。

### 生命线 3：三阶段投递与重启恢复（绝不能盲目重放 Prompt！）

如果 Java 后端在任务跑了一半时发版重启或宕机，怎么恢复？
**黄金铁律：凡是“可能已经向 OpenCode 投递过 Prompt”的任务，重启后绝不能重发 Prompt（否则可能重复执行写库、发告警、扣费等副作用动作）！**

```text
  数据库记录任务投递阶段（delivery_stage）：
  ┌──────────┐   领取并核对指纹   ┌──────────────┐   创建 Session 并落盘 session_id   ┌──────────────┐
  │ CLAIMED  │ ────────────────► │  DISPATCHED  │ ──────────────────────────────────► │  FINALIZED   │
  │(确定未投) │                   │ (可能已投递!) │                                     │ (终态落库)    │
  └────┬─────┘                   └──────┬───────┘                                     └──────────────┘
       │ 重启发现仍处于 CLAIMED          │ 重启发现处于 DISPATCHED
       ▼                                ▼
  校验配置指纹(Skill/模型/目录)未漂移     【绝不调用 session.prompt()！】
  ──► 安全放回队列重新排队执行 ✅         按原 session_id 调用只读接口对账：
                                        • 已跑完且结果可验证 ──► 补落 SUCCEEDED ✅
                                        • 明确失败/被权限阻断 ──► 补落 FAILED
                                        • 404/超时/无法核实   ──► 落 UNKNOWN 交人工核验
```

### 生命线 4：交互式审批 vs 无人值守 API 的双轨治理

| 运行形态 | 触发 `permission.asked` / `form.created` 时怎么处理 |
| :--- | :--- |
| **交互式 Web 工作台**（员工在页面盯着） | SSE 推送待审批事件到前端弹窗 → 员工点“允许一次 / 始终允许 / 拒绝” → Java 后端校验用户归属 + CSRF 后转发给 OpenCode 审批接口唤醒主循环 |
| **无人值守后台 / B2B 集成 API**（系统间自动调用） | 没有任何人能点弹窗！检测到待审批权限或必填表单 → **立刻调用 `session.interrupt` 并确认原生会话已停止** → 明确返回 `FAILED (PERMISSION_REQUIRED / FORM_REQUIRED)`，防止白白挂满 10 分钟超时！ |

---

## 四、给公司内部立项的 4 条核心落地建议

1. **先做“单服务 + 场景配置化”，别一上来搞复杂分布式 Agent 网格**：把每个业务场景抽象成一份声明式配置（绑定目录 + 专属 `SKILL.md` + 专属 MCP 工具 + 权限策略 + 模型），新业务接入只配文件不改代码。
2. **输出格式绝不强绑定**：OpenCode 调公司现有 Python/Shell 脚本或 MCP 工具时，输出千奇百怪（自定义 JSON、纯中文、多行日志），后端判定任务成功时应**以“真实业务工具执行成功 + OpenCode 正常结束 + 完整最终结论 + 无未恢复异常”为核心**，把查询证据识别作为可观测诊断，不要写死业务字段白名单！
3. **诊断与安全同等重要**：给管理员做一套清晰的任务诊断面板（展示：实际调了哪些工具、每次是否成功、是显式配置还是默认识别、是否采纳、最终状态判定原因、服务版本 Commit），且**落库前统一脱敏，绝不持久化 Token、密码、完整命令行参数和原始业务报文**。
4. **先把 OpenCode 跑稳，再谈模型微调**：80% 的效果问题来自 `SKILL.md` 写得太啰嗦、MCP 工具入参设计反人类、或者上下文被垃圾日志撑爆——用好 OpenCode 现有的 Skills / MCP / Subagent 机制，往往比折腾模型本身提效 10 倍。
