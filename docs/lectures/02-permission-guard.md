# 第 2 讲：权限安全阀（Human-in-the-loop，图解 + Java 类比）

> **对应 OpenCode 源码**：`packages/opencode/src/permission/`
> **本讲目标**：用 3 分钟搞懂 AI Coding Agent 最关键的安全机制——**如何在工具执行到一半时“暂停挂起”，等人类点同意/拒绝后再无缝恢复执行**。

---

## 一、为什么不能只靠“黑名单”？

在 Demo 2 里我们写过一个简单的黑名单正则（拦截 `rm -rf /`、`sudo`）。但在真实开发场景中，黑白两分根本不够用：
* **一刀切放行**：AI 执行 `git push --force`、删数据库表、改 `.env` 密钥怎么办？
* **一刀切禁止**：AI 连跑个 `mvn test`、改个业务代码都不让，那它就废了。

所以 OpenCode 设计了**三级权限策略 + 规则匹配（类似 Spring Security 的细粒度鉴权）**：

| 策略 | 含义 | OpenCode 常见默认场景 |
| :--- | :--- | :--- |
| **`allow`** | 自动放行，不打扰用户 | `read_file` 读普通源码、`list_files`、`grep` 搜索 |
| **`ask`** | **暂停挂起，弹窗问人类** | `edit_file` 改文件、执行写/网络类 `bash`（如 `git push`、`rm`） |
| **`deny`** | 直接拒绝，不给弹窗机会 | 读取敏感文件（如 `.env`）、Plan 只读模式下的一切写操作 |

---

## 二、最精妙的问题：执行到一半，怎么“挂起等人类点按钮”？

这是很多后端同学第一次看 Agent 源码最疑惑的地方：
> Agent 正在一个 `for` 循环里跑着，怎么能突然停在第 15 行，等人类 10 秒甚至 5 分钟后在前端点一下“同意”，然后神奇地从第 15 行继续往下跑？

**答案在 Java 里极其简单：就是一个 `Map<requestId, CompletableFuture<Decision>>`！**
（在 TypeScript 里完全等价，只是把 `CompletableFuture` 换了个名字叫 `Promise`。）

看下面这张完整时序图，一眼就能打通任督二脉：

```text
  Agent 主循环 (正在执行 bash 工具)         PermissionService              前端界面 / 人类
             │                                     │                             │
             │ 1. 调用 ask("bash", "rm test.txt")  │                             │
             ├────────────────────────────────────►│                             │
             │                                     │ 2. new CompletableFuture()  │
             │                                     │    存入 pendingMap[reqId]   │
             │                                     │                             │
             │                                     │ 3. 通过 EventBus 推送弹窗    │
             │                                     ├────────────────────────────►│
             │  ⏸️ 挂起等待 future.get()           │                     [弹窗：允许执行 rm test.txt 吗？]
             │  (在 TS 里就是 await promise，       │                     [1. 允许一次] [2. 总是允许] [3. 拒绝]
             │   不占 CPU，安静等回调)              │                             │
             │                                     │     (10 秒后，人类点击“同意”)  │
             │                                     │ 4. POST /permission/reply   │
             │                                     │◄────────────────────────────┤
             │                                     │                             │
             │                                     │ 5. pendingMap.remove(reqId) │
             │                                     │    future.complete(ALLOW)   │
             │  ▶️ 瞬间苏醒！拿到 ALLOW             │                             │
             │◄────────────────────────────────────┤                             │
             │                                     │                             │
             │ 6. 继续执行真正的 bash 命令 ✅       │                             │
```

---

## 三、用 30 行 Java 伪代码直接看穿 `src/permission/`

把 OpenCode 的 `PermissionNext` / `src/permission/` 翻译成你最熟悉的 Spring Boot 代码，本质就下面这个 Service：

```java
@Service
public class PermissionService {
    // 核心数据结构：存放所有“正在等人类拍板”的挂起请求
    private final ConcurrentHashMap<String, CompletableFuture<Decision>> pending = new ConcurrentHashMap<>();

    // 记录用户点过“本会话总是允许”的规则（如 "bash:mvn test"）
    private final Set<String> alwaysAllowedRules = ConcurrentHashMap.newKeySet();

    @Autowired ApplicationEventPublisher eventBus;

    /** 1. 工具执行前调用：命中规则直接放行，否则挂起等待人类审批 */
    public Decision ask(String sessionId, String toolName, String pattern) {
        String ruleKey = toolName + ":" + pattern;

        // 命中“总是允许”白名单 -> 直接放行，不再烦用户
        if (alwaysAllowedRules.contains(ruleKey)) {
            return Decision.ALLOW_ONCE;
        }

        // 创建一张“未兑现的支票”（TS 中对应 new Promise((resolve) => ...)）
        String requestId = UUID.randomUUID().toString();
        CompletableFuture<Decision> future = new CompletableFuture<>();
        pending.put(requestId, future);

        // 通知前端弹窗（TUI / Web / Desktop 都能收到）
        eventBus.publishEvent(new PermissionAskEvent(sessionId, requestId, toolName, pattern));

        // 挂起等待人类审批（TS 里是 `await promise`，非阻塞挂起）
        return future.join();
    }

    /** 2. 前端用户点击按钮后，Controller 调用这个方法唤醒挂起的 Agent */
    public void reply(String requestId, Decision decision, String ruleKey) {
        if (decision == Decision.ALLOW_ALWAYS) {
            alwaysAllowedRules.add(ruleKey); // 记住规则，本会话后续免弹窗
        }
        CompletableFuture<Decision> future = pending.remove(requestId);
        if (future != null) {
            future.complete(decision); // ★ 唤醒上面卡在 future.join() 的 Agent！
        }
    }
}
```

**对照 OpenCode TS 源码时的翻译口诀**：
* `new CompletableFuture<>()` ↔ `new Promise((resolve, reject) => { ... })`
* `future.complete(decision)` ↔ `resolve(decision)`
* `future.join()` ↔ `await promise`

只要记住这 3 行映射，你打开 OpenCode 的 `src/permission/` 源码 1 分钟就能看懂！

---

## 四、OpenCode 权限系统的 3 个实战亮点（为什么它体验好？）

1. **按“规则模式（Pattern）”授权，而不是粗暴按工具名授权**
   * 如果只按工具名放行 `bash`，点一次“总是允许”就等于把整个电脑交出去了。
   * OpenCode 会把具体操作抽象成模式，例如 `bash("git status*")`、`bash("bun test*")`、`edit("src/**")`——你可以放心对“跑单测”点 **Always**，同时依然守住 `git push` 和 `rm`。
2. **三个选项解决“弹窗疲劳”**
   * `Once`（仅本次允许）：适合偶发敏感操作。
   * `Always`（记住该规则）：写入当前会话/项目的 `PermissionTable`，后面同类操作全自动放行。
   * `Reject`（拒绝，并可附带一句纠偏指令）：**最关键的是，拒绝后不会让整个程序崩掉！**
3. **拒绝 = 给模型一次“人类纠偏反馈”**
   * 当你点 `Reject` 并留言 *“别直接改生产配置，先改测试环境配置”* 时，OpenCode 会把这句话作为 **Tool 执行结果** 喂回给大模型。
   * 下一轮 Agent Loop 里，大模型看到人类反馈，立刻调整方案重新执行——这就是 **Human-in-the-loop（人在回路中）** 的真正威力！

---

## 五、本讲 3 句话总结

1. **权限拦截的核心不是拦截本身，而是“异步挂起 + 外部唤醒”**：在 Java 里是 `Map<id, CompletableFuture>`，在 TS 里是 `Map<id, resolve>`。
2. **授权粒度决定了安全与体验的平衡**：按 `allow / ask / deny` + 细粒度模式匹配，配合 `Once / Always / Reject`，既安全又不烦人。
3. **人类点击 `Reject` 不是异常崩溃，而是把拒绝原因当成工具返回值喂回给 LLM**，让 Agent 在人类监督下自我修正。

---

> **下一讲预告**：[第 3 讲：记忆管理与上下文压缩（Context Engineering & Compaction）](./03-context-compaction.md) —— 揭秘大模型为什么“聊久了会变傻/超限”，以及 OpenCode 怎么组装 System Prompt、并在 Token 快爆时自动“做笔记瘦身”。
