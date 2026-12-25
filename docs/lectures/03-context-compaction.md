# 第 3 讲：记忆管理与上下文压缩（Context Engineering & Compaction，图解 + Java 类比）

> **对应 OpenCode 源码**：`packages/opencode/src/session/system.ts`、`compaction.ts`
> **本讲目标**：用 3 分钟搞懂为什么 AI 聊久了会“变傻”甚至报错，以及 OpenCode 如何像 **JVM GC（Minor GC + Full GC）** 一样动态管理记忆与上下文窗口。

---

## 一、先认清一个本质：大模型没有记忆，它只有一张“有限的办公桌”

回忆第 1 讲：大模型本质上是一个**无状态的 HTTP 接口**（类比无状态 REST 微服务）。
你以为它记得 20 分钟前说过的话，其实只是 **OpenCode 每次请求都把全部历史重新打包发给了它**。

这张能摆下所有信息的桌子，叫 **Context Window（上下文窗口）**（比如 128K / 200K Tokens）。

但在 Coding Agent 场景下，这张桌子非常容易被堆满：
* 读 8 个几百行的源码文件 → 吃掉 3 万 Token
* 跑 5 次 `mvn test` / `npm test` 报错栈 → 又吃掉 4 万 Token
* 聊上 20 轮，桌面堆满过期代码和旧报错日志，不仅会触发 `context_length_exceeded` 报错，更致命的是——**噪音太多会稀释大模型注意力，AI 会明显“变傻、忘掉最初的需求”**。

所以现代 Agent 开发有一句名言：**Agent 开发的 80% 功夫，都在做 Context Engineering（上下文工程）——决定把什么放上桌、什么时候把垃圾扫下桌。**

---

## 二、第一板斧：桌上摆什么？（System Prompt 组装 + 缓存秘籍）

每次发请求给大模型前，OpenCode（`src/session/system.ts`）会像拼装 HTTP 报文一样，把桌子从上到下整齐摆成 5 层：

```text
┌──────────────────────────────────────────────────────────┐
│ 1. 核心 System Prompt（你是谁、改文件前先读、工作规范）      │ ◄─ 静态不变
│ 2. 工具清单（Tools JSON Schema）                          │ ◄─ 静态不变  🔥 命中 Prompt Caching！
│ 3. 项目说明书（自动加载仓库里的 AGENTS.md / CLAUDE.md）     │ ◄─ 静态不变     省 70%~90% 费用
│ 4. 运行时环境（当前路径、OS、Git 分支、当前日期）            │
├──────────────────────────────────────────────────────────┤
│ 5. 历史消息列表（User / Assistant / Tool 结果）            │ ◄─ 不断增长的大头！
└──────────────────────────────────────────────────────────┘
```

### 两个 Java 开发者一眼秒懂的设计亮点
1. **为什么项目里要放 `AGENTS.md`？**
   就像 Java 团队仓库里放一份《新人开发规范》：每次开新会话，OpenCode 自动把它塞进第 3 层，不用你每次聊天都重复叮嘱“这个项目用 Java 21、用 Maven 构建、提交前跑单测”。
2. **为什么要把“静态不变的内容”全放最前面？**
   为了触发大模型的 **Prompt Caching（前缀缓存）**——类似 Redis 缓存热点前缀。只要请求开头这几千个 Token 一字不变，大模型服务端可以直接复用 KV Cache，**响应速度翻倍、Token 费用最高直降 70%~90%**！（千万别把“每秒都在变的精确时间戳”塞进第 1 层，否则每次都会让缓存全部失效！）

---

## 三、第二板斧：桌子快满了怎么办？（类比 JVM 的 Minor GC + Full GC）

当第 5 层历史消息越滚越大时，OpenCode（`src/session/compaction.ts`）采用了极其优雅的**两级瘦身机制**，完全可以类比成你最熟悉的 **JVM 垃圾回收**：

### 第一级：Tool Output Pruning（类似 Minor GC —— 零成本清理“旧工具大日志”）

仔细想想：历史里占 80% 空间的，其实不是你和大模型的几句聊天，而是**十几轮以前 `read_file` 读出来的 800 行旧源码**和**早就被修好的旧 `bash` 报错栈**！

* **做法**：保留最近几轮的新鲜内容不动；把**很久以前的历史工具返回内容**直接替换成一行轻量占位符：
  `[Old tool result content cleared]`
* **优点**：**不调大模型、零额外耗时、零 Token 成本**，一下子就能腾出大量空间！

### 第二级：Auto-Compaction（类似 Full GC —— 让大模型写一份“工作交接备忘录”）

当连第一级清理完之后，总 Token 数依然逼近模型上限（例如超过可用窗口的 80%）时，OpenCode 触发**自动压缩（Compaction）**：

```text
【压缩前】桌面堆满 40 条消息（110K Tokens，快爆了！）
  [User 1] -> [Tool 读文件] -> [Tool 跑报错] -> ... -> [Assistant 40]

        │  触发 Auto-Compaction：悄悄发一次“总结请求”给 LLM
        ▼  “请把上面所有进展浓缩成一份交接文档：
            1. 用户的原始目标  2. 已修改的文件  3. 踩过的坑  4. 下一步做什么”

【压缩后】生成 1 条 Summary Message（仅 2K Tokens，清爽如初！）
  [旧消息 1..40 仍留在 SQLite 供人翻看，但不再发给 LLM]
  ═══════════════════════ 压缩分界线 ═══════════════════════
  [Summary 交接备忘录] -> [后续新消息 41, 42, ...]
```

> **核心细节**：OpenCode **不会真的从数据库里 DELETE 你的历史消息**！用户在界面上依然可以往上滚看到完整的旧记录；只是在下次构造发给 LLM 的 `messages` 数组时，从最新的那条 `Summary` 分界线开始往后截取。

---

## 四、用 25 行 Java 伪代码一眼看穿 `compaction.ts`

```java
@Service
public class ContextManager {
    private static final int MAX_CONTEXT_TOKENS = 128_000;
    private static final int COMPACT_THRESHOLD = (int) (MAX_CONTEXT_TOKENS * 0.80);

    /** 每次请求 LLM 前，组装一份“干净、不超限”的消息列表 */
    public List<Message> buildPromptMessages(String sessionId) {
        // 1. 只加载“最后一次 Summary 压缩点”之后的消息（旧消息留在 DB 不删，但不上桌）
        List<Message> activeMessages = db.loadMessagesSinceLastSummary(sessionId);

        // 2. 第一级瘦身（Minor GC）：把倒数第 6 条之前的超大旧工具输出清空占位
        pruneOldToolOutputs(activeMessages, /* keepRecent = */ 6);

        // 3. 估算总 Token（经验值：英文约 4 字符/token，中文约 1.5 字符/token，或用 LLM 返回的 usage）
        int estimatedTokens = estimateTokens(activeMessages);

        // 4. 第二级瘦身（Full GC）：如果依然快超限，让 LLM 写一份“交接备忘录”
        if (estimatedTokens >= COMPACT_THRESHOLD) {
            String summaryPrompt = "请总结目前为止的任务目标、已修改文件、关键发现与下一步计划。";
            String summary = llmClient.chat(activeMessages, summaryPrompt);

            // 把摘要作为新起点存入 DB，下一轮就从这里轻装上阵！
            Message summaryMsg = db.saveSummaryMessage(sessionId, summary);
            return List.of(summaryMsg);
        }

        return activeMessages;
    }
}
```

看懂这 25 行 Java 代码，你再去看 OpenCode 的 `src/session/compaction.ts` 和 Claude Code 的 `/compact` 命令，原理 **100% 一模一样**！

---

## 五、本讲 3 句话总结

1. **桌面有限且越乱越傻**：大模型无状态，历史越长噪音越多，所以必须做 Context Engineering。
2. **静态前置蹭缓存**：把 System Prompt、工具定义、`AGENTS.md` 固定放在最前面，最大化命中 **Prompt Caching** 降本提速。
3. **两级瘦身 ≈ JVM GC**：先零成本清理旧工具大日志（Minor GC），逼近上限再让 AI 写“交接备忘录”作为新起点（Full GC），旧记录留在数据库里永不丢失。

---

> **下一讲预告**：[第 4 讲：多角色与子 Agent 协作（Build / Plan / Subagent）](./04-plan-and-subagent.md) —— 揭秘 OpenCode 按 `Tab` 切只读 `Plan` 模式底层到底改了哪两行配置，以及为什么派一个 **Subagent（子助手）** 去查代码能疯狂省主会话 Token！
