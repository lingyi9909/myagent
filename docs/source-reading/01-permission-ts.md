# OpenCode 真源码精读 #1：`packages/core/src/permission.ts`（权限安全阀）

> **目标真实源码**：[`anomalyco/opencode` → `packages/core/src/permission.ts`](https://github.com/anomalyco/opencode/blob/main/packages/core/src/permission.ts)
> **对应原理讲次**：[第 2 讲：权限安全阀（Human-in-the-loop）](../lectures/02-permission-guard.md)
> **配套可运行语法小实验（强烈推荐先跑一遍！）**：`demos/00-ts-for-java/permission-syntax.ts`（运行 `bun run syntax:permission`，5 个 15 行小实验把本文所有陌生 TS / Effect-TS 语法一次讲透！）
> **阅读方式**：不需要啃完 597 行，我们直接抓出最核心的 **3 段真源码**，用 Java / Spring 思维逐行透视，并挖掘出 3 个教科书级的生产工程细节！

---

## 一、看 OpenCode 最新源码前，先掌握 5 行「Effect-TS → Spring Boot」翻译密码

打开最新 `anomalyco/opencode` 的 `packages/core/src/`，你会发现满屏都是 `Effect.gen`、`yield*`、`Layer.effect`、`Deferred`。
很多 TS 新手看到这里直接劝退，但对 Java / Spring 开发者来说，**Effect-TS 就是 TypeScript 版的「Spring IoC 容器 + 受检异常」**！

只要记住下面 5 行翻译密码，全仓库 100+ 个文件瞬间畅通无阻：

| OpenCode 真源码 (Effect-TS) | Java / Spring 等价物 | 一句话作用 |
| :--- | :--- | :--- |
| `class Service extends Context.Service<...>("@opencode/Permission")` | `@Service interface PermissionService` | 定义一个 Spring Bean 接口与全局唯一标识 |
| `Layer.effect(Service, Effect.gen(function* () { ... }))` | `@Bean` 工厂方法 | 创建 Service 实例并装配依赖 |
| `const bus = yield* Bus.Service` | `@Autowired BusService bus;` | 从容器里按类型注入一个依赖 Bean |
| `yield* someEffect(...)` | `await` / 普通阻塞调用 | 执行一步异步操作并拿结果 |
| `Deferred.make()` / `Deferred.await(d)` / `Deferred.succeed(d)` / `Deferred.fail(d, err)` | `new CompletableFuture<>()` / `.join()` / `.complete()` / `.completeExceptionally(err)` | 异步挂起与外部唤醒的“支票” |

---

## 二、真源码片段 1：依赖注入 + 挂起池（原文件 L211–L233）

```ts
interface Pending {
  readonly request: Request
  readonly agent?: Agent.ID
  readonly save?: readonly string[]
  readonly aliases?: PermissionPolicy.EvaluateOptions["aliases"]
  // ★ 核心：这就是我们在第 2 讲画的 CompletableFuture！
  readonly deferred: Deferred.Deferred<void, DeclinedError | CancelledError | CorrectedError>
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    // 下面这一排全等价于 Spring 的 @Autowired 注入！
    const bus = yield* Bus.Service
    const config = yield* Config.Service
    const agents = yield* Agent.Service
    const sessions = yield* SessionStore.Service
    const saved = yield* PermissionSaved.Service
    // ...
    // ★ 核心挂起池：等价于 ConcurrentHashMap<RequestId, Pending>
    const pending = new Map<ID, Pending>()
```

**对照第 2 讲**：
是不是几乎一字不差？`pending = new Map<ID, Pending>()` + 每个 `Pending` 里放一张 `deferred`（`CompletableFuture`），这就是整套 Human-in-the-loop 的数据底座！

---

## 三、真源码片段 2：拦截与挂起 `create()` & `assert()`（原文件 L382–L429）

当任何工具（如 `bash` / `edit`）准备真正执行前，都会先调 `permission.assert(input)`：

```ts
// 1. 创建挂起任务并通知前端弹窗
const create = (request: Request, ...) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      // 创建一个未完成的 Future（支票）
      const deferred = yield* Deferred.make<void, DeclinedError | CancelledError | CorrectedError>()
      const item = { request, agent, save, aliases, deferred }
      // 放进挂起池
      pending.set(request.id, item)
      // 通过 EventBus 广播出去，TUI / Web / Desktop 收到后立刻弹窗！
      yield* bus.publish(Permission.Event.Asked, request)
      return item
    }),
  )

// 2. 工具执行前的鉴权入口
const assert = Effect.fn("Permission.assert")((input: AssertInput, assertOptions?: AssertOptions) =>
  Effect.gen(function* () {
    // 先跑规则引擎算策略：allow / ask / deny
    const result = yield* evaluateInput(input, assertOptions)
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (result.effect === "deny") return yield* blocked(input, result) // 直接拒绝
        if (result.effect === "allow") return                              // 直接放行！

        // 策略为 "ask"：入池 + 发弹窗事件
        const item = yield* create(request(input, result), ...)

        // ★ 挂起等待人类拍板（等价于 future.join()）
        return yield* restore(Deferred.await(item.deferred)).pipe(
          // 🔥 生产级细节 1（见下文解析）：区分“纯拒绝”和“带纠偏留言的拒绝”！
          Effect.catchTag(["Permission.DeclinedError", "Permission.CancelledError"], Effect.die),
          // 类似 Java 的 finally 块：无论成功失败，一定清理 pending 防止内存泄漏
          Effect.ensuring(Effect.sync(() => { pending.delete(item.request.id) })),
        )
      }),
    )
  }),
)
```

### 🔥 生产级工程细节 1：Java 的 `Error` vs `Checked Exception` 教科书级用法！
注意看 `assert()` 里那句极妙的注释与代码：
> `// Raise defects so tool mapError handlers can't turn a stop into a regular tool result.`
> `// Corrections stay typed so the model gets the feedback.`

OpenCode 把用户的“拒绝”精细地拆成了 **两种截然不同的异常类型**：
1. **用户直接点拒绝（没写留言）→ `DeclinedError` → `Effect.die`（类比 Java `Error`）**：
   * 故意升级成不可被普通工具 `catch` 吞掉的致命中断，**直接刹停当前执行步骤**（防止工具把拒绝包装成普通报错后，AI 又死皮赖脸重试！）。
2. **用户点拒绝 + 附带一句纠偏指令（`input.message`）→ `CorrectedError({ feedback })`（类比 Java 受检异常）**：
   * 保留为可捕获的业务异常，工具捕获后把你的 `feedback` 原样喂回给大模型，让大模型按你的指示调整方案继续干活！

---

## 四、真源码片段 3：人类点击按钮后唤醒 `reply()`（原文件 L448–L505）

前端用户在弹窗点了 `Once` / `Always` / `Reject` 后，HTTP Controller 会调 `permission.reply(input)`：

```ts
const reply = Effect.fn("Permission.reply")((input: ReplyInput) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const existing = pending.get(input.requestID)
      if (!existing) return yield* new NotFoundError({ requestID: input.requestID })

      yield* bus.publish(Permission.Event.Replied, { ... })

      // 【分支 A：用户点了拒绝】
      if (input.reply === "reject") {
        // 唤醒挂起中的 Deferred，让它以失败结束（带留言用 CorrectedError，不带用 DeclinedError）
        yield* Deferred.fail(
          existing.deferred,
          input.message ? new CorrectedError({ feedback: input.message }) : new DeclinedError(),
        )
        pending.delete(input.requestID)

        // 🔥 生产级细节 2：同一次消息里并行的其他待审批请求，一并连带拒绝！
        for (const [id, item] of pending) {
          if (item.request.sessionID !== existing.request.sessionID) continue
          if (item.request.source?.messageID !== existing.request.source?.messageID) continue
          yield* Deferred.fail(item.deferred, ...)
          pending.delete(id)
        }
        return
      }

      // 【分支 B：用户点了 Always（总是允许）-> 持久化规则到数据库】
      if (input.reply === "always" && existing.request.save?.length) {
        yield* saved.add({
          projectID: location.project.id,
          action: existing.request.action,
          resources: existing.request.save,
        })
      }

      // ★ 唤醒当前等待的 Agent（等价于 future.complete(null)）！
      yield* Deferred.succeed(existing.deferred, undefined)
      pending.delete(input.requestID)

      // 🔥 生产级细节 3：点了 Always 后，顺手重新扫描 pending 队列，
      // 如果队列里还有其他待审批请求已经符合刚保存的 Always 规则，直接一并全部自动放行！
      if (input.reply !== "always" || !existing.request.save?.length) return
      for (const [id, item] of pending) {
        const result = yield* evaluateInput({ ...item.request, ... })
        if (result?.effect !== "allow") continue
        yield* Deferred.succeed(item.deferred, undefined)
        pending.delete(id)
      }
    }),
  ),
)
```

### 🔥 生产级工程细节 2 & 3：真实并发场景下的神级处理！
大模型在一轮里经常**同时并行发出 3 个 `edit_file` 或 `bash` 工具调用**，它们会同时卡在 `pending` 池里等弹窗：
* **细节 2（同批次联动拒绝）**：你拒绝了第 1 个并留言“先别改这个模块”，`reply()` 顺手把同一条 `messageID` 下的第 2、3 个也一并拒绝，避免剩下的请求傻等死锁！
* **细节 3（`Always` 级联自动唤醒）**：3 个请求都要改 `src/` 下的文件，你对第 1 个点了 **Always**，`reply()` 存完规则后立刻重扫 `pending` 队列，发现第 2、3 个现在也满足 `allow` 了，直接顺手一并 `Deferred.succeed` 全部放行，不用你连点 3 次弹窗！

---

## 五、本篇源码精读复盘

你刚刚已经真刀真枪地读懂了 **OpenCode 2.0 生产级核心模块 `permission.ts`**！回头看：
1. **骨架和第 2 讲的 30 行 Java 伪代码 100% 一致**：`Map<ID, Deferred>` + `EventBus` + `await/succeed/fail`。
2. **多出来的代码全是“生产环境并发 & 边界处理”**：
   * `DeclinedError`（硬刹停）vs `CorrectedError`（带反馈纠偏）
   * 进程关闭 / 会话删除时的 `close` / `SessionEvent.Deleted` 自动清理（防悬空死锁）
   * 并行工具调用时的联动拒绝与 `Always` 级联放行
3. **顺便拿下了 Effect-TS 的 Spring Boot 心智模型**：接下来读 `session/`、`agent.ts`、`compaction.ts` 全都是这套写法，越读越快！
