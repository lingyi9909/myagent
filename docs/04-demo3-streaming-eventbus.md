# Demo 3：流式输出 + Part 数据模型 + Event Bus 解耦（数据与通信）

* **源码文件**：
  * `demos/03-streaming-eventbus/part.ts` — `Session → Message → Part` 分层数据模型与 `never` 穷举检查
  * `demos/03-streaming-eventbus/bus.ts` — 类型安全的事件总线（`Bus.define / subscribe / subscribeAll / publish`）
  * `demos/03-streaming-eventbus/stream-llm.ts` — 原生 HTTP SSE 解析器 + `async function*` 异步生成器
  * `demos/03-streaming-eventbus/index.ts` — 零 UI 耦合的流式 Agent 引擎 + 双订阅者演示
* **对应 OpenCode 模块**：`packages/opencode/src/bus/`、`src/session/llm.ts`、`src/session/message-v2.ts`
* **本节目标**：搞懂 OpenCode 如何实现丝滑的打字机流式输出、为什么对话要拆成 `Part` 模型，以及如何用 Event Bus 让一套引擎同时支撑 TUI / Web / 桌面端。

---

## 一、核心架构图：彻底告别“引擎里写死 console.log”

```text
                streamLLM() (async function* / SSE 字节流)
                                  │
                     for await (const event of ...)
                                  ▼
                ┌───────────────────────────────────┐
                │   StreamingAgent (纯后端引擎)       │
                │   • 维护 Session -> Message -> Part │
                │   • 驱动 ToolPart 状态机            │
                │   • 只管 Bus.publish(...)          │
                └─────────────────┬─────────────────┘
                                  │
                      Bus（类似 Spring EventBus）
                       ┌──────────┴──────────┐
                       ▼                     ▼
          [订阅者 A：终端渲染器]    [订阅者 B：SSE 转发/审计器]
           process.stdout.write     Bus.subscribeAll("*")
             (模拟 OpenCode TUI)      (模拟 OpenCode Server)
```

---

## 二、本节要吃透的 3 个 OpenCode 关键设计

### 1. 为什么是 `Session → Message → Part` 三层结构？
一次助手回复并不只是一段纯文本，它可能先后包含：
* `ReasoningPart`（思考过程）
* `ToolPart`（工具调用：`pending → running → completed / error` 状态机）
* `TextPart`（给用户看的自然语言回复）

把它们拆成带判别字段 `type` 的 `Part` 数组后：
* 流式吐字时只需不断往对应 `TextPart.text += delta`；
* 工具执行中可以实时更新 `ToolPart.state`；
* 持久化进 SQLite（OpenCode 的 `PartTable`）后，客户端重连也能完整还原当时的卡片与折叠状态。

### 2. 流式模式下的隐藏大坑：`tool_calls` 也是被切碎发来的！
开启 OpenAI 协议 `stream: true` 后，不只是文本按字吐，连模型调用工具的 JSON 参数也会被切成碎片：
```text
帧 1: delta.tool_calls = [{ index: 0, id: "call_1", function: { name: "read_file", arguments: "{\"pa" } }]
帧 2: delta.tool_calls = [{ index: 0, function: { arguments: "th\":\"package.json\"}" } }]
```
看 `stream-llm.ts` 里的 `pendingTools = new Map<number, ...>()`：必须按 `index` 把碎片拼完整，等 SSE 流结束后再一次性产出一个完整的 `tool-call` 事件！

### 3. Event Bus + `subscribeAll("*")` = OpenCode C/S 架构的灵魂
引擎代码 `StreamingAgent.run()` 中**一行 `console.log` 都没有**。
* 终端 UI 通过 `Bus.subscribe(Events.PartDelta, ...)` 做打字机渲染；
* 服务端（OpenCode 的 `src/server/`）只需要写一个 `Bus.subscribeAll(...)` 就能把所有事件原封不动通过 HTTP SSE 推送给浏览器或手机 App。

---

## 三、本节新学的 TS 语法（Java 对照）

| TS 语法 | Java 视角理解 | 出现位置 |
| :--- | :--- | :--- |
| `type Part = TextPart \| ReasoningPart \| ToolPart` | Java 17+ `sealed interface` 判别联合类型 | `part.ts` |
| `const _exhaustive: never = part;` | 编译期 `switch` 穷举校验（漏写分支直接报红） | `part.ts` |
| `Map<string, Set<Handler>>` | `HashMap<String, HashSet<Consumer<?>>>` | `bus.ts` |
| `return () => { set?.delete(fn); }` | 闭包返回“取消订阅函数” | `bus.ts` |
| `async function*` + `yield` + `yield*` | 异步生成器（类比 Reactor `Flux`） | `stream-llm.ts` |
| `for await (const ev of stream)` | 逐块消费异步流（无回调地狱版 `Flux.subscribe`） | `index.ts` |
| `import type { Tool } from "..."` | 仅编译期导入类型，零运行时开销 | `stream-llm.ts` |
| `process.stdout.write(...)` | `System.out.print(...)`（不换行，打字机效果关键） | `index.ts` |

---

## 四、运行与动手实验

### 1. Mock 流式模式（强烈推荐先跑！直接看打字机 + 事件统计）
```bash
bun run demo3:mock
```
运行后会看到：
1. 浅灰色的 `💭 [思考]` 逐字打字机流式吐出；
2. `🔧 [running] read_file(...)` → `✅ [completed]` 状态切换；
3. `🤖 [回复]` 逐字流式打印；
4. 结尾打印完整的 **`Session → Message → Part` 数据树快照** 以及 **订阅者 B 捕获的各类事件次数**（比如 `message.part.delta` 触发几十上百次）。

### 2. 真实 LLM 流式模式
```bash
bun run demo3
# 或者指定问题（如果你接的是 DeepSeek-R1 等思考模型，还能同时看到灰色的实时思考流！）
bun run demo3 "请列出 demos 目录并简要介绍每个 demo 分别学什么"
```

---

## 五、思考题（为 Demo 4 铺垫）

现在我们的 Agent 已经能自主读文件、改文件、跑 `bash` 命令，还能流式推送事件了。
但如果它在自动循环中突然想执行一条 `git push --force` 或修改 `.env` / 删除关键文件，**怎么让 Agent 在执行工具前“先暂停挂起，弹窗/在终端问人类 `y/n`，人类点同意后再从刚才卡住的地方无缝继续”？**

这正是 **Demo 4（Human-in-the-loop 权限拦截系统，对应 OpenCode `src/permission/`）** 要揭秘的核心机制！
