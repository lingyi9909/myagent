# 真源码精读 #3：OpenCode 完整全景架构图（大白话详细版 · Java 开发者向）

> **测绘依据**：直接基于 GitHub 实时仓库 `anomalyco/opencode` 的真实目录结构（`packages/client`、`packages/protocol`、`packages/server`、`packages/core`）。
> **阅读承诺**：**绝不堆砌听不懂的黑话！** 每个模块都配 **「一句人话 + 真实场景例子（没有它会出什么事）+ Java/Spring 老熟人」**，文末还附带 **16 个高频术语大白话词典**。

---

## 一、先用“开餐厅”10 秒看懂 4 层分工

把 OpenCode 想象成一家生意火爆的餐厅，你一眼就能分清 **UI / Client / Server / 内核引擎** 各自干什么：

| 层级 | 餐厅类比 | 一句话人话职责 | Java / Spring 里的老熟人 |
| :--- | :--- | :--- | :--- |
| **表现层 UI**<br/>(`tui`/`ui`/`desktop`) | **点菜屏幕** | 你打字提问、看打字机回复、点“同意/拒绝”的窗口。**它自己不炒菜，一行调大模型的代码都没有。** | React / Vue 前端页面 |
| **OpenCode Client**<br/>(`client` + `protocol`) | **服务员 + 对讲机** | 负责看看餐厅开门没（防重复开 5 家分店）、按标准菜单下单、用 1 部对讲机把出菜进度播报给所有屏幕。 | Feign 客户端 + 服务探测 + 前端 SSE 管理器 |
| **OpenCode Server**<br/>(`packages/server`) | **前台接待 + 传菜口** | 核对门禁密码、收下订单立刻回“已受理”、把后厨的实时进展推给屏幕。**它也不亲自炒菜、不写 SQL。** | Spring Boot Web + Security 过滤器 + `@RestController` |
| **OpenCode 内核引擎**<br/>(`packages/core`) | **整个后厨系统** | 真正的干活主力：排单防丢单、动脑想方案、调大模型、改文件、跑命令、高危动作喊老板审批、存本地数据库。 | 核心 Domain Service + 调度引擎 + 事务仓储 |

---

## 二、全景分层架构图（大白话版）

```mermaid
flowchart TB
  subgraph UI["第 0 层：界面外壳 UI（只管画页面和收用户输入，绝不调大模型）"]
    direction LR
    U1["命令行黑框 (TUI)<br/>网页工作台 (Web)<br/>桌面版 (Desktop)"]
  end

  subgraph CLIENT["第 1 层：OpenCode Client（帮界面找后台、讲规矩、收实时推送）"]
    direction LR
    C1["1. 自动找后台 & 防重复启动<br/>多开 5 个窗口共用 1 个后台服务<br/>(service-probe / contender)"]
    C2["2. 统一接口说明书<br/>前后端共用同一套入参/出参定义<br/>(packages/protocol)"]
    C3["3. 一条推送线全家共用<br/>1 条长连接分发给所有组件 + 断网重连<br/>(shared-events / pty-handoff)"]
  end

  subgraph SERVER["第 2 层：OpenCode Server（前台网关：只管安检、转发、推流、启停）"]
    direction LR
    S1["1. 门禁安检 + 日志打码<br/>校验配对码/权限，URL 密码自动脱敏<br/>(auth / pairing / request-tracing)"]
    S2["2. 45 个薄 HTTP 接口<br/>收请求立刻转给内核，绝不卡死 HTTP<br/>(handlers/session · permission...)"]
    S3["3. 实时推送广播站<br/>每个网页限 4096 条缓存防撑爆内存<br/>(event-feed.ts)"]
    S4["4. 启停大总管 + 项目分诊<br/>按顺序开关机，按项目文件夹路由<br/>(routes.ts / location.ts)"]
  end

  subgraph CORE["第 3 层：OpenCode 内核引擎（真正的 AI 大脑与手脚 · 7 大模块）"]
    direction TB
    subgraph CORE1["调度与大脑"]
      direction LR
      K1["① 排单与防丢消息<br/>收件箱(支持中途插话) + 数据库门铃<br/>断电重启零丢消息，同会话不打架<br/>(inbox / doorbell / run-coordinator)"]
      K2["② 思考-动手-看结果主循环<br/>翻译对话 → 调模型 → 调工具 → 看结果<br/>中断时自动打补丁防接口报 400<br/>(runner/step · projector · synthetic)"]
      K3["③ 记忆管理与自动瘦身<br/>前缀缓存省钱 + 后台自动写总结<br/>万行日志自动截断存成文件<br/>(system-prompt · compaction · blob)"]
    end
    subgraph CORE2["模型、双手与外挂"]
      direction LR
      K4["④ 多模型适配 + 自动修错字<br/>统一各家模型接口 + 限流自动重试<br/>模型把 JSON 写歪了自动帮它修好<br/>(aisdk · model-retry · input-repair)"]
      K5["⑤ 改文件、跑命令、后悔药<br/>精准改几行 + 改前自动拍备份快照<br/>断网不死的持久终端 + 独立副本目录<br/>(tool/runtime · snapshot · pty · worktree)"]
      K6["⑥ 外接工具 / 经验手册 / 派小弟<br/>MCP 连接池 + Skills 按需翻手册<br/>脏活派小弟干且禁止无限套娃<br/>(mcp/pool · skill · plugin · subagent)"]
    end
    subgraph CORE3["⑦ 安全审批阀、内部广播与数据库底座"]
      direction LR
      K7["危险操作定格暂停等人类点同意 (permission / form)<br/>内部事件广播站 (bus.ts) · 本地 SQLite 数据库 (database/) · 按项目目录隔离 (location)"]
    end
  end

  subgraph EXT["外部世界"]
    direction LR
    E1["大模型 API<br/>Claude / OpenAI / DeepSeek / Qwen"]
    E2["公司外部系统 (MCP)<br/>数据库 / 日志 / 工单 / GitLab"]
    E3["本机代码文件 / Git / 命令行"]
  end

  UI --> CLIENT
  CLIENT -- "HTTP 发指令 + SSE 长连接收打字机推送" --> SERVER
  SERVER -- "同进程内存直接调用（不走网络）" --> CORE
  K7 -- "内核发广播 → Server 转成 SSE 推送" --> S3
  S3 -- "实时推送" --> C3
  K4 --> E1
  K6 --> E2
  K5 --> E3
```

---

## 三、每一层到底干了什么？（配“没有它会出什么事”真实案例）

### 第 1 层：OpenCode Client（客户端通信层）

1. **自动找后台 & 防止重复启动**（`service-probe.ts` / `service-contender.ts`）
   * **干什么**：启动时先敲门问本机有没有已经跑着的 OpenCode Server，顺便核对版本号；如果多窗口同时打开，排队只拉起 1 个后台守护进程。
   * **没有它会出什么事**：你开 3 个终端，电脑里起 3 个 Server 互相抢同一个 SQLite 数据库文件，直接锁死报错。
2. **统一接口说明书**（`packages/protocol/`）
   * **干什么**：把所有接口 URL、入参、返回值、错误码、SSE 事件格式写在一份公共代码里，服务端和客户端共用。
   * **Java 类比**：微服务里的 `xxx-api` 公共 Jar（Feign 接口 + DTO）。
3. **一条推送线全家共用（共享 SSE）**（`shared-events.ts`）
   * **干什么**：不管页面上有多少个组件要实时刷新，Client 只跟后台保持 **1 条**长连接管道，收到推送后在前端内存分发，断网自动重连。
   * **没有它会出什么事**：浏览器对同域名最多只开 6 条长连接，每个组件各自建连接瞬间就会把浏览器卡死。

---

### 第 2 层：OpenCode Server（前台网关层）

Server 层坚守 **“绝不在 HTTP 接口里跑 AI 循环、绝不在 Handler 里写 SQL”** 的铁律：

1. **门禁安检 + 日志自动打码**（`auth.ts` / `pairing.ts` / `request-tracing.ts`）
   * **干什么**：校验本机配对码和远程访问权限；记录请求日志时，自动把 URL 里的密码、Token 脱敏打码。
2. **45 个薄 HTTP 接口（Controller）**（`packages/server/src/handlers/`）
   * **干什么**：发消息、查历史、点审批、查技能、管 MCP、操作文件等全部拆成清晰的薄入口。发消息后只把消息丢进内核收件箱就立刻返回 `202 已受理`（几毫秒结束），**绝不卡死 HTTP 等大模型跑 5 分钟**！
3. **实时推送广播站（带 4096 队列防撑爆）**（`event-feed.ts`）
   * **干什么**：把内核内部广播（`Bus`）转成网页能读的 SSE 数据流推给客户端。
   * **没有它会出什么事**：如果某个卡死的浏览器一直不收消息，服务端内存里会无限堆积待发事件直到崩溃（OOM）。OpenCode 给每个连接设了 **4096 条缓存上限**，堆满直接踢断慢客户端保护全局！
4. **启停大总管 + 项目分诊**（`routes.ts` / `location.ts`）
   * **干什么**：开机按顺序拉起 30+ 内核组件；关机时严格按逆序先停所有 AI 会话，再关后台命令行和数据库；收到请求按项目文件夹路径分诊，确保项目 A 和项目 B 彻底隔离不串台。

---

### 第 3 层：OpenCode 内核引擎（真正的 7 大干活模块）

#### ① 排单与防丢消息（`session/inbox.ts` · `doorbell.ts` · `run-coordinator.ts` · `stop-tree.ts`）
* **人话解释**：解决“AI 还没干完你又发消息”和“突然断电重启不能丢消息”。
* **怎么干的**：
  * 新消息落 `session_inbox` 待办表，支持两种模式：**`steer`（中途插话纠偏，做完眼前一小步立刻拐弯）** 和 **`queue`（等这轮彻底结束再做）**；
  * 同一个数据库事务里把 `session` 表的 **`doorbell`（门铃）置为 1**，断电重启扫表就能把没干完的活捡起来；
  * `run-coordinator` 保证同一个会话绝对只有 1 个协程在跑，退出前再复查一次门铃（`recheck`），防止“刚准备下班刚好来新消息”擦肩而过丢唤醒；
  * 点停止时，`stop-tree` 顺着父子会话树把派出去的小弟（子 Agent）一起全停掉。

#### ② 思考-动手-看结果的主循环（`session/runner/` · `projector.ts` · `synthetic.ts`）
* **人话解释**：Agent 最核心的循环：翻译历史消息 → 问大模型 → 调工具拿到真实结果 → 塞回记录再问大模型，直到不需要调工具为止。
* **关键防坑**：
  * `projector.ts`：数据库存一套统一的结构化“零件（文字/思考/工具）”，发给不同大模型前再现翻译成各家要求的格式；
  * `synthetic.ts`：**如果工具跑到一半你点了停止**，大模型接口规定“有工具调用就必须有对应结果，否则下次聊天直接报 400 废掉整个会话”——它会自动伪造一条“用户已中断”的补丁结果救活会话！

#### ③ 记忆管理与自动瘦身（`system-prompt.ts` · `cwd-instructions.ts` · `compaction*.ts` · `tool-output.ts`）
* **人话解释**：大模型的记忆窗口有限，管好“先放什么、满屏垃圾怎么处理、快爆了怎么瘦身”。
* **怎么干的**：
  * 固定不变的规范放最前面，吃满大模型的 **前缀缓存（省 50%+ 费用）**；
  * AI 读到哪个子目录，才把那个目录里的规范文件动态加载进来（`cwd-instructions`）；
  * 工具吐出 5 万行测试日志时，立刻截断只留关键摘要，把完整日志卸载存到 `BlobStore` 文件里，绝不撑爆记忆；
  * 聊到第 30 轮快超上限时，在后台悄悄把旧对话总结成几百字摘要（`compaction-background`），腾出空间继续聊。

#### ④ 多模型适配 + 自动修错字（`aisdk.ts` · `model-retry.ts` · `tool/model-policy.ts` · `plugin/tool-input-repair.ts`）
* **人话解释**：抹平 Claude / OpenAI / DeepSeek / Qwen 的接口差异；遇限流/网络闪断自动等待重试；**模型偶尔把调工具的 JSON 写漏个括号，`tool-input-repair` 自动帮它修好直接执行**（对中小模型极其管用！）。

#### ⑤ 改文件、跑命令、后悔药快照（`tool/runtime.ts` · `file-mutation.ts` · `persistent-pty.ts` · `snapshot.ts` · `worktree.ts`）
* **人话解释**：AI 的手和脚，加上“防破坏护栏”和“后悔药”。
* **怎么干的**：
  * 改代码用局部 `Patch` 只改几行，绝不整文件重写；
  * 改文件前自动用 `snapshot.ts` 拍个轻量快照备份，改乱了点“撤回（Revert）”一键无损恢复（不污染你的 `git commit`）；
  * 跑命令行托管在独立守护进程 `persistent-pty` 里，网页刷新不会误杀你跑了一半的服务；
  * 多任务同时改代码时用 `Git Worktree` 开出独立文件夹副本，物理隔离防互相覆写。

#### ⑥ 外接工具（MCP）/ 经验手册（Skills）/ 插件 / 派小弟（`mcp/` · `skill/` · `plugin/` · `subagent*.ts`）
* **人话解释**：让 OpenCode 无限扩展能力的四大外挂：
  * **MCP 连接池**：像 Java 数据库连接池一样管外部工具（断线重连、超时熔断、OAuth 认证）；
  * **Skills 懒加载**：开机只读手册标题和简介，遇到对应任务才按需翻全文，省 Token；
  * **Plugin Hooks**：类似 Spring AOP，在工具前后插自定义校验/脱敏/审计代码；
  * **Subagent（派小弟）**：查 50 个日志这种脏活派小弟在独立房间干完，只回传 200 字结论不污染主大脑，并限制最大嵌套深度防无限套娃烧钱。

#### ⑦ 安全审批暂停阀 + 内部广播 + 本地数据库（`permission.ts` · `form.ts` · `bus.ts` · `database/`）
* **人话解释**：高危操作（如删文件、跑危险命令）绝不擅自执行，用 `Deferred`（等价 Java `CompletableFuture`）把当前任务**原地定格暂停**（不阻塞其他任务！），发广播通知前端弹窗等你点“允许/拒绝”，点完瞬间唤醒继续跑；所有聊天和状态全存本地 SQLite 数据库。

---

## 四、实例演练：一条真实请求怎么走完 10 步？

假设你在网页里输入：**“帮我把 `OrderService.java` 超时改成 5 秒，然后跑一下单测”**

```mermaid
sequenceDiagram
  autonumber
  participant U as 你（网页界面）
  participant C as OpenCode Client<br/>(服务员/对讲机)
  participant S as OpenCode Server<br/>(前台接待/推流站)
  participant Q as 内核·排单室<br/>(收件箱+门铃)
  participant R as 内核·主循环<br/>(大脑+记忆)
  participant P as 内核·安全审批阀<br/>(暂停/唤醒)
  participant T as 内核·双手<br/>(改文件/快照/终端)
  participant M as 大模型 API

  U->>C: 发消息：“改超时为5秒并跑单测”
  C->>S: 确认后台活着 → 发 POST 请求(带上项目目录)
  S->>S: 查门禁密码、日志打码、路由到订单项目环境
  S->>Q: 同一事务：写入待办表 + 按响门铃(doorbell=1)
  S-->>C: 立刻返回“202 已收到”（几毫秒，不卡死 HTTP）
  Q->>Q: 协调器抢占执行权，启动单协程干活
  Q->>R: 拼好固定规范+历史记录，检查字数没爆
  R->>M: 发流式请求问大模型怎么改
  M-->>R: 边吐字边要求先读 OrderService.java
  R-->>S: 内核发广播 → Server 转 SSE 推送(4096 队列)
  S-->>U: 网页实时出现打字机文字和“正在读文件”卡片

  R->>T: 读完文件 → 先拍快照后悔药 → 精准改第 42 行为 5 秒
  R->>M: 告诉大模型改完了，下一步干啥？
  M-->>R: 大模型要求跑 bash 命令：mvn test

  Note over R,P: 命中“跑命令需要人类确认”规则！
  R->>P: 任务在原地定格暂停（不卡其他会话）
  P-->>U: 经过广播+SSE，网页弹出【允许 / 拒绝】按钮
  U->>S: 你点击【允许本次】→ 发审批回复请求
  S->>P: 唤醒刚才定格的任务！

  R->>T: 在持久终端里跑 mvn test → 截断万行日志只留结果
  T-->>R: 返回“BUILD SUCCESS（12 个测试全通过）”
  R->>M: 喂回测试通过结果，大模型输出最终总结
  R->>Q: 收尾前复查门铃确认没新消息 → 优雅回到空闲
  Q-->>U: 推“任务已完成”，网页展示最终结论 ✅
```

---

## 五、16 个高频专业术语大白话速查表

| 专业术语 | 一句人话翻译 | 生活中的例子 | Java 里的老熟人 |
| :--- | :--- | :--- | :--- |
| **Client / Server / Core** | 通信客户端 / HTTP 网关壳 / 真正干活的内核 | 服务员对讲机 / 前台传菜口 / 整个后厨 | Feign / Controller / Domain Service |
| **SSE / EventFeed（背压 4096）** | 服务端主动往网页持续推字的单向管道；满 4096 条踢掉慢网页 | 网页卡死不收消息时自动关水阀，防把后台内存撑爆（OOM） | `SseEmitter` + `ArrayBlockingQueue(4096)` |
| **Inbox（`steer` vs `queue`）** | 待办收件箱：支持“中途插话纠偏”和“等这轮完再做” | AI 改歪了你喊一嗓子立刻拐弯（steer）vs 改完再补单测（queue） | 带优先级的数据库待办队列 |
| **Doorbell（持久化门铃）** | 存在数据库里的“有活要干”标记，断电重启绝不丢 | 入待办和按门铃在同一个事务提交，重启扫表就知道谁没干完 | 事务型 Outbox + SQL 乐观锁 CAS |
| **退出竞态 & `recheck`** | 防止“工人刚准备下班退出，恰巧这一毫秒来新活没人管” | 新活给准备出门的工人贴个纸条，出门前必看一眼，看到就回去接着干 | 高并发退出二次复核（Double-Check） |
| **Message / Part & Projector** | 数据库按零件（文字/思考/工具）存，发给模型前现翻译 | 同一套数据，发 Claude 翻译成 Claude 格式，发 DeepSeek 翻成 OpenAI 格式 | PO 实体转第三方 DTO 的 Assembler |
| **Synthetic ToolResult** | 中途点停止时，系统自动伪造一条“已取消”结果补齐配对 | 防止大模型接口因为“有调用没结果”直接报 400 废掉整个会话 | 异常补偿占位记录 |
| **Thinking Signature** | 深度思考块带的加密防篡改戳，下一轮必须原样传回 | 接口凭这个戳验证思考过程没被篡改 | 透传校验 Token / 签名 |
| **Prompt Cache（前缀缓存）** | 固定内容放最开头让大模型记住，不用每轮重算，省一半钱 | 10 页背景材料只要一字不改直接读缓存，速度翻倍费用打折 | 前缀缓存命中（不变放前、常变放后） |
| **Compaction & BlobStore** | 聊太长后台自动写摘要瘦身；万行日志截断存文件 | 桌子堆满了把旧笔记缩成 1 页纸，大档案放进柜子只留索引卡 | 冷数据摘要归档 + 大文件转存 OSS |
| **Deferred 挂起唤醒** | 高危操作原地定格等人类点确认，不阻塞操作系统线程 | 发审批单挂起等回调，人一点同意瞬间恢复往下跑 | `CompletableFuture.get()` / `.complete()` |
| **Persistent PTY / handoff** | 独立托管的“断网不死”命令行 + 重启平滑交接 | 网页刷新也不会误杀正在跑的本地开发服务器 | Linux `tmux` / `screen` |
| **Snapshot & Revert** | 改代码前自动拍轻量备份，改乱了一键无损时光倒流 | 不污染你的 `git commit`，放心让 AI 大胆试错 | 数据库 Savepoint / 自动备份回滚 |
| **Git Worktree** | 同一仓库开出多个独立文件夹副本，多任务同时改代码不打架 | 小弟 A 在副本 1 改前端，小弟 B 在副本 2 改后端，改完再合并 | 独立开发目录副本 + PR 合并 |
| **Location / ServiceMap** | 按项目文件夹路径隔开的独立运行环境 | 同时开项目 A 和项目 B，配置、技能、文件监控彻底隔离 | 多租户上下文 `Map<ProjectDir, Context>` |
| **tool-input-repair** | 大模型把工具 JSON 写歪了（漏括号等），自动帮它修好再跑 | 省得直接报错浪费一轮对话，用开源/国产小模型特别管用 | 宽松容错 JSON 修复拦截器 |
