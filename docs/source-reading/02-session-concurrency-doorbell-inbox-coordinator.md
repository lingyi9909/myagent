# 真源码精读 #2：OpenCode 并发调度三驾马车（`doorbell.ts` + `inbox.ts` + `run-coordinator.ts`）

> **对应真实源码**（`anomalyco/opencode`）：
> - `packages/core/src/session/doorbell.ts`（持久化门铃 —— 118 行，极其精炼！）
> - `packages/core/src/session/inbox.ts`（持久化收件箱 —— `steer` 插队 vs `queue` 排队）
> - `packages/core/src/session/run-coordinator.ts`（单 Session 串行 / 多 Session 并发协调器）
>
> **阅读方式**：严格采用 **「机制图 → 20 行原版真源码逐行翻译 → Java 等价代码对照 → 架构铁律」**，零 TS 语法门槛，把后端高并发精髓直接吸收！

---

## 一、先看懂真实机制（0 语法负担）

想象一个生产里天天发生的场景：
> 用户在会话 A 里发了一句“帮我重构订单模块”，Agent 正在埋头读文件、改代码（还没跑完）；
> 1. 过了 5 秒，用户突然想起什么，又补发了一句“**对了，别动老的退款接口！**”（插队纠偏）；
> 2. 又过了 3 秒，用户又发了一条“**改完顺便补一下单测**”（排队等下轮）；
> 3. 就在 Agent 刚跑完第一轮、准备收尾退出的那 1 毫秒，新消息刚好进来，或者服务器突然断电重启了！

普通 Demo 的 `while` 循环遇到这种并发直接炸锅（两路并发改同一份对话历史、或者消息丢在内存里永远没人消费）。
OpenCode 用 **三驾马车** 把这个问题解决得滴水不漏：

```text
  用户/系统发来新指令（支持 queue 排队 / steer 中途插队）
          │
          ▼  [同一个 SQLite 事务内原子提交！]
  ┌─────────────────────────┐       ┌──────────────────────────────────┐
  │ 1. SessionInbox (收件箱) │ ────► │ 2. SessionDoorbell (持久化门铃)   │
  │   落表 session_inbox     │ 顺手   │   UPDATE session SET doorbell=1  │
  │   • delivery="steer"    │ 按门铃 │   全在数据库里，断电重启绝不丢！    │
  │   • delivery="queue"    │       └────────────────┬─────────────────┘
  └─────────────────────────┘                        │
                                                     ▼ poke() 戳一下协调器
  ┌────────────────────────────────────────────────────────────────────┐
  │ 3. SessionRunCoordinator (单会话串行 / 多会话并发协调器)               │
  │  • 同一个 sessionID 绝对只跑 1 个执行协程（Fiber），绝不并发打架        │
  │  • 每跑完一轮 drain，检查门铃：响着就接着再跑一轮；没响才优雅退回 idle  │
  │  • 专门用 recheck + interruptEpoch 封死“退出收尾那一毫秒来新消息”竞态！ │
  └────────────────────────────────────────────────────────────────────┘
```

### 精髓 1：持久化门铃的 4 状态机（只用数据库 2 个字段！）

看 `doorbell.ts` 原版注释画出来的状态表——**所有状态全在数据库，内存零依赖**：

| `time_suspended`（占用标记） | `doorbell`（门铃标记） | 真实业务含义 | 进程崩溃重启后怎么处理？ |
| :---: | :---: | :--- | :--- |
| `NULL` | `false` (0) | **idle（空闲）** | 没事干，不动 |
| `NULL` | `true` (1) | **ringing（门铃响了，没人领）** | 启动扫描 `listRinging()`，立刻拉起执行！ |
| `有时间戳` | `false` (0) | **draining（正在执行中）** | 说明上次干一半崩了，进入断点恢复！ |
| `有时间戳` | `true` (1) | **draining + 合并唤醒** | 干活中途又来了新消息，当前轮干完必须再扫一遍！ |

> **为什么叫“合并唤醒（Coalesced Wake）”？**
> 正在干活期间，不管用户连发 5 条消息还是触发了 3 次事件，门铃只需要置为 `doorbell = 1`（布尔值合并），等这一轮干完再统一去 `session_inbox` 把待处理消息捞出来——极其省资源！

### 精髓 2：收件箱的 `steer`（插队纠偏）vs `queue`（排队等待）
* **`delivery = "steer"`（方向盘纠偏）**：Agent 正在跑主循环的 Step 3，进入 Step 4 之前（Step 边界）就会提前把 `steer` 消息提升（`promote`）进对话历史，让大模型**立刻拐弯**，不用等整轮做错再返工！
* **`delivery = "queue"`（老实排队）**：只有等当前整轮完全干完、到达空闲边界（`idle`）时，才按入队顺序一条一条取出开新轮。

---

## 二、20 行原版真源码逐行拆解（附 TS 语法翻译）

### 真源码片段 A：`doorbell.ts` —— 原子抢占门铃（原版逐字摘录）

```ts
// 真实路径：packages/core/src/session/doorbell.ts (L30-L89 节选)

// 【TS 语法 1】对象字面量 + 模板字符串 sql`...`
// 把 time_updated 钉死成它原来的值，避免按门铃这种后台操作把用户的“最近会话列表”顺序打乱！
const pinned = { time_updated: sql`${SessionTable.time_updated}` }

// 【TS 语法 2】箭头函数：(参数) => 返回值，等价于 Java Predicate / 构造 SQL WHERE 条件
// 只有当 doorbell=1 且没有处于回滚态(revert IS NULL)时，门铃才算有效响起（回滚中静音！）
const ringing = (sessionID: SessionSchema.ID) =>
  and(eq(SessionTable.id, sessionID), sql`${SessionTable.doorbell} = 1`, isNull(SessionTable.revert))

// 【TS/Effect 语法 3】Effect.fnUntraced(function* (...) { yield* ... })
// 别被 function* 和 yield* 吓到！你直接把它当成 Java 普通同步方法：
// 每次看到 `yield* xxx`，就翻译成“执行并等待 xxx 返回结果”（类似 await）！
export const claimAndTake = Effect.fnUntraced(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  time: number,
) {
  // ★ 核心并发技巧：一条 SQL 的乐观锁 CAS（Compare-And-Set）！
  // 在同一个原子 UPDATE 里：如果当前确实在响铃(WHERE ringing)，就顺手把 time_suspended 填上、把 doorbell 清零，
  // 并用 .returning() 返回改到的行——如果两个协程同时来抢，数据库保证只有 1 个能拿到行（taken !== undefined）！
  const taken = yield* db
    .update(SessionTable)
    .set({
      time_suspended: sql`coalesce(${SessionTable.time_suspended}, ${time})`,
      doorbell: false,
      ...pinned, // 【TS 语法 4】`...pinned` 对象展开符：把 pinned 里的键值对合并进当前对象
    })
    .where(ringing(sessionID))
    .returning({ id: SessionTable.id })
    .get()
    .pipe(Effect.orDie) // 【Effect 语法 5】.pipe(Effect.orDie)：数据库底层异常直接视作不可恢复致命错误抛出

  return taken !== undefined // 返回 true 代表“我抢到了执行权”，false 代表“被别人抢走了或门铃已被静音”
})
```

### 真源码片段 B：`run-coordinator.ts` —— 封死“退出竞态窗口”的核心循环（原版节选）

```ts
// 真实路径：packages/core/src/session/run-coordinator.ts (L128-L270 核心主干)

// 1. 每个活跃会话在内存里对应一个 Execution 控制块（放在 Map<Key, Execution> 里）
type Execution<E, Reason> = {
  readonly done: Deferred.Deferred<void, E> // 等价 Java CompletableFuture<Void>，供其他等待者 join
  owner?: Fiber.Fiber<void>                 // `?` 表示可选字段（可能为 undefined），代表当前正在跑的协程
  stopping: boolean                         // 是否已被人工 interrupt 中断
  recheck: boolean                          // ★ 防漏唤醒：收尾检查门铃期间，如果又有新 poke 进来，立刻置 true 逼它再查一遍！
  interruptEpoch: number                    // ★ 防误唤醒：每次 interrupt 版本号 +1，防止旧检查把被中断前的响铃当成新活！
}

// 2. 忙碌期循环：干完一轮 drain，立刻再去拿一次门铃；如果中途门铃又响了，继续干下一轮！
const loop = (key: Key, execution: Execution<E, Reason>, force: boolean, continued: boolean) =>
  Effect.suspend(() => options.drain(key, force, continued)).pipe(
    // Effect.andThen ≈ Java CompletableFuture.thenCompose（上一步完事后接下一步）
    Effect.andThen(
      Effect.suspend(() => {
        if (execution.stopping) return Effect.void // 正在停止，不再消费新门铃
        return doorbell
          .take(key, () => !execution.stopping)    // 尝试原子清零门铃
          .pipe(
            Effect.flatMap((next) => {
              if (execution.stopping || !next) return Effect.void // 门铃没响，退出循环准备收尾
              // yieldNow 让出一次事件循环调度（防同步递归爆栈），然后接着 loop 下一轮！
              return Effect.yieldNow.pipe(Effect.andThen(loop(key, execution, false, false)))
            }),
          )
      }),
    ),
  )

// 3. 收尾结算（settle）最精妙的一段：同步临界区决定“退回空闲”还是“无缝拉起继任者”
Effect.sync(() => {
  if (closed) return "closed" as const
  // ★ 如果刚刚异步查 DB 门铃的那几毫秒里，又有人调了 poke() 把 recheck 置成了 true：
  // 绝不能删掉 executions Map！立刻返回 "retry" 再查一次，100% 封死丢唤醒漏洞！
  if (!teardown && execution.recheck) return "retry" as const
  if (next) start(key, false)          // 门铃还响着 -> 原地启动继任协程继续干活
  else executions.delete(key)          // 确定没活了 -> 从 Map 删除，正式回到 idle
  Deferred.doneUnsafe(execution.done, exit) // 唤醒所有正在 awaitIdle / join 的调用方
  return "done" as const
})
```

### 真源码片段 C：`inbox.ts` —— 幂等入队 + 原子按门铃（原版节选）

```ts
// 真实路径：packages/core/src/session/inbox.ts (L164-L185 节选)

const admit = Effect.fn("SessionInbox.admit")(function* <Type extends Item["type"]>(request: {
  readonly id: SessionMessage.ID
  readonly sessionID: SessionSchema.ID
  readonly item: Item & { readonly type: Type }
  readonly wake?: boolean
}) {
  // ★ 幂等校验：如果这条消息 ID 已经在 inbox 里，或者已经被消费成正式 message 了，直接返回旧记录！
  // 关键细节：重复请求绝不再次触发 doorBell.ring()，防止客户端重试把一个已停止的会话意外复活！
  const existing = yield* reconcile({ ...request, type: request.item.type, delivery: request.item.delivery })
  if (existing !== undefined) return existing

  // 把“写入收件箱”和“按响门铃”绑在同一个事务 commit 回调里原子完成！
  const admitted = yield* bus.publish(
    SessionEvent.InboxEnqueued,
    { inboxID: request.id, sessionID: request.sessionID, item: request.item },
    request.wake ? { commit: () => SessionDoorbell.ring(db, request.sessionID) } : undefined,
  )
  return admitted
})
```

---

## 三、Java 等价代码左右对照（一眼反推看透 TS 原版！）

如果你把上面 `doorbell.ts` + `run-coordinator.ts` 的核心骨架用 **Java 21（虚拟线程 + `CompletableFuture` + SQL CAS）** 写出来，就是下面这 35 行——**跟 OpenCode 源码一模一样**：

```java
// 1. 对应 doorbell.ts：数据库 CAS 原子抢占门铃（MyBatis / JDBC 一条 SQL 搞定）
// UPDATE agent_session
// SET time_suspended = COALESCE(time_suspended, :now),
//     doorbell = 0,
//     time_updated = time_updated   -- ★ 钉死排序时间，后台状态不打乱列表！
// WHERE id = :sessionId AND doorbell = 1 AND revert_state IS NULL;
boolean claimAndTake(String sessionId, long now) {
    return jdbcTemplate.update(SQL_CLAIM_AND_TAKE, now, sessionId) == 1;
}

// 2. 对应 run-coordinator.ts：单会话串行 + 合并唤醒 + 退出防丢消息
class SessionRunCoordinator {
    static class Execution {
        final CompletableFuture<Void> done = new CompletableFuture<>();
        volatile boolean stopping = false;
        volatile boolean recheck = false; // 收尾期被 poke 戳过，必须重查门铃
    }

    private final ConcurrentHashMap<String, Execution> executions = new ConcurrentHashMap<>();

    // 用户发消息入库并按响门铃后调用 poke()
    public void poke(String sessionId) {
        Execution cur = executions.get(sessionId);
        if (cur != null) {
            cur.recheck = true; // 正在跑或正在收尾，打个标记让它收尾前再看一眼门铃
            return;
        }
        if (doorbell.peek(sessionId)) {
            startIfAbsent(sessionId);
        }
    }

    private void runWorkerLoop(String sessionId, Execution exec) {
        try {
            do {
                drainOneRound(sessionId); // 捞取 inbox 消息，跑 Agent 主循环
            } while (!exec.stopping && doorbell.take(sessionId)); // 门铃又响了就接着干！
        } finally {
            // ★ 对应 settle()：在锁/原子区里检查 recheck，封死“刚准备退出刚好来消息”竞态
            synchronized (exec) {
                if (exec.recheck || doorbell.peek(sessionId)) {
                    executions.remove(sessionId, exec);
                    startIfAbsent(sessionId); // 还有活，立刻无缝拉起继任 Worker！
                } else {
                    executions.remove(sessionId, exec); // 真没活了，退回 idle
                }
                exec.done.complete(null); // 唤醒所有等待者
            }
        }
    }
}
```

---

## 四、给你们自研 Agent Server 的 4 条架构铁律

读完这一组真源码，以后你们自己写 Agent Server，这 4 个细节直接抄走就能避开 90% 的并发线上 Bug：

1. **绝不用纯内存队列管会话待办**：把待处理消息落 `inbox` 表 + `doorbell` 标记放进同一个事务，服务重启扫一眼 `doorbell = 1` 就知道哪些会话还没干完，**天然防丢消息**。
2. **区分 `steer`（中途纠偏）和 `queue`（排队）**：用户看 Agent 跑偏时打字干预，体验和傻等 5 分钟再重来完全是两个产品！
3. **重放请求绝不能再按门铃**：接口幂等拦截到重复 `messageId` 时直接返回原结果，绝不能触发唤醒，防止把已手动停止的任务又“诈尸”拉起来。
4. **退出收尾必须做二次复核（`recheck`）**：任何“单 Key 串行 Worker”在从活跃 Map 移除自己的前夕，必须再核一次门铃/队列，封死最后一毫秒丢唤醒的经典并发漏洞！
