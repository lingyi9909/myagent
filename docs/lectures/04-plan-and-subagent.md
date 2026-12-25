# 第 4 讲：多角色与子 Agent 协作（Build / Plan / Subagent，图解 + Java 类比）

> **对应 OpenCode 源码**：`packages/opencode/src/agent/`、`src/tool/task.ts`
> **本讲目标**：用 3 分钟打破“多 Agent”的神秘感——你会发现切换 `Plan` 模式底层只改了一个配置对象，而派一个 **Subagent（子 Agent）** 本质上就是**把“递归调一次 Agent 循环”包装成一个普通工具**！

---

## 一、先打破神秘感：一个 “Agent 角色” 在代码里到底是什么？

听到“多 Agent（Multi-Agent）”，很多人会脑补成几个独立部署的 AI 微服务互相发 MQ 消息。

其实在 OpenCode 源码里，**每个 Agent 角色本质上就是一个普通的 Java 配置 `record`**，核心就 4 个字段：

```java
public record AgentProfile(
    String name,                       // 角色名，如 "build" / "plan" / "explore"
    String systemPrompt,               // 岗位说明书（告诉 AI 它的职责与行为准则）
    Map<String, Policy> permissions,   // 工具权限表（哪些工具 allow / ask / deny）
    String preferredModel              // 可选：简单搜索用便宜快模型，写核心代码用强模型
) {}
```

**不同的 Agent，跑的其实都是同一份 `while` 循环代码！** 只是传入的 `AgentProfile` 配置不同而已。

---

## 二、按 `Tab` 切 `Build` ↔ `Plan` 模式，底层只改了两样东西

OpenCode 里最受欢迎的功能之一是按 `Tab` 在 **`build`（开发模式）** 和 **`plan`（规划模式）** 之间一键切换：

| 维度 | `build` 模式（默认开发工程师） | `plan` 模式（只读架构师） |
| :--- | :--- | :--- |
| **System Prompt（软约束）** | 定位问题、动手改代码、跑测试验证 | 只调研代码库并输出清晰方案，**不要修改任何源码** |
| **工具权限表（硬拦截）** | `read/grep`=`allow`<br>`edit/bash`=`ask` 或 `allow` | `read/grep`=`allow`<br>**`edit/write`=`deny`（直接禁用！）** |

### Java 后端一眼秒懂的安全原则：**软约束 + 硬拦截**
* 如果只在 System Prompt 里跟 AI 说“请不要改文件”，模型聊嗨了偶尔还是会手滑调 `edit_file`。
* OpenCode 的做法和 Java 后端鉴权一模一样：**Prompt 只是前端提示，真正兜底的是后端权限表（`@PreAuthorize`）——在 `plan` 模式下把写工具直接设为 `deny` 或压根不传给模型**，从物理上保证 AI 绝不会误改你一行代码。

---

## 三、什么是 Subagent（子 Agent）？为什么要派“实习生”干脏活？

还记得第 3 讲的**“办公桌（Context Window）”**比喻吗？

设想一个真实场景：你正在主会话里修复一个复杂的订单并发 Bug，主会话的“办公桌”非常宝贵。现在你需要先去翻 25 个微服务文件，查清楚 `OrderStatus` 到底在全仓库哪 8 个地方被改过。

* ❌ **如果主 Agent 自己去翻**：25 次 `grep` + `read_file` 会瞬间把 **4 万 Token** 的无关源码堆满主办公桌，主 Agent 立刻被噪音淹没，忘了原本要改什么！
* ✅ **OpenCode 的解法：把 Subagent 包装成一个普通的 `task` 工具，派一个“实习生”开一张独立新桌子去翻！**

看下面这张“父子办公桌隔离图”，10 秒就能彻底明白：

```text
  [主 Agent（技术总监 · 主 Session）]
     │  想查代码，但不想弄脏自己的办公桌
     │  于是像调用 read_file 一样，调用了一个叫 `task` 的普通工具：
     │  task(agent="explore", prompt="查全仓库哪些地方修改了 OrderStatus，列出文件路径和行号")
     ▼
  ┌────────────────────────────────────────────────────────────┐
  │  [子 Agent（实习生 · 全新独立子 Session + 独立干净办公桌）]   │
  │                                                            │
  │   1. 自己独立跑一套完整的 while Agent Loop                  │
  │   2. 疯狂 grep / read_file 翻了 25 个文件（吃掉 4 万 Token） │
  │   3. 翻完之后，只提炼出一份 300 字的精准结论报告             │
  └─────────────────────────────┬──────────────────────────────┘
                                │  把这 300 字作为 `task` 工具的返回值交回去！
                                ▼
  [主 Agent 的办公桌]：只增加了 300 字精华结论 ✅
  （那 4 万 Token 的翻找垃圾全留在子 Session 里，完全不污染主上下文！）
```

### 子 Agent 的 3 大核心价值
1. **上下文隔离（最核心）**：把高噪音的“探索/查日志/读大文件”脏活关在子 Session 里，主会话只拿浓缩结论，极大延长主对话的清醒时间。
2. **省钱提速（大小模型混用）**：主架构决策用顶级旗舰模型；派出去做文件检索的 `explore` 子 Agent 可以配更便宜、更快的轻量模型。
3. **天然支持并发**：主 Agent 可以在同一轮里同时发出 3 个 `task` 工具调用（类似 Java `CompletableFuture.allOf`），分别并发去查前端、后端、数据库 Schema，耗时直接砍掉 2/3！

---

## 四、用 25 行 Java 伪代码看穿 `src/tool/task.ts`

你会惊讶地发现，Subagent 底层**没有任何黑魔法**，就是 **“把递归调用引擎本身包装成一个 Tool”**：

```java
@Component("task")
public class TaskTool implements AgentTool {
    @Autowired OpenCodeEngine engine;           // 复用同一个 Agent 主循环引擎！
    @Autowired AgentRegistry agentRegistry;     // 存放 build / plan / explore 等 AgentProfile

    @Override
    public String execute(TaskArgs args) {
        // 1. 取出指定子角色的配置（如 "explore" 只读探索角色，禁止改文件）
        AgentProfile subProfile = agentRegistry.get(args.agentName());

        // 2. ★ 核心：创建一个全新的子 Session（独立办公桌，与主会话上下文完全隔离！）
        String childSessionId = db.createChildSession(args.parentSessionId(), subProfile.name());

        // 3. 递归调用同一个引擎的 AgentLoop！
        //    （小技巧：禁止子 Agent 再无限套娃调 task，或者限制最大嵌套深度）
        String finalSummary = engine.runLoop(childSessionId, subProfile, args.prompt());

        // 4. 只把子 Agent 的最终总结返回给主 Agent，作为本次工具调用的 output
        return finalSummary;
    }
}
```

看到第 3 行 `engine.runLoop(childSessionId, subProfile, args.prompt())`，是不是瞬间恍然大悟？
**整个 Multi-Agent 委派机制，本质上就是“开一个新 Session + 换一套 `AgentProfile` + 递归跑一遍第 1 讲学过的那个 `for` 循环”！**

---

## 五、本讲 3 句话总结

1. **Agent 角色 ≈ 一份配置对象**：`build`、`plan`、`explore` 跑的都是同一套引擎循环，区别只在于 `System Prompt` + `工具权限表` + `模型选择`。
2. **安全模式必须“软约束 + 硬拦截”**：`plan` 模式不只是嘴上叮嘱 AI 别改代码，更在权限层直接把写工具设为 `deny`。
3. **Subagent 的核心价值是“上下文隔离”**：它就是包装成 `task` 工具的一次递归引擎调用，用一张独立新办公桌干完脏活，只把 300 字精华汇报给主会话。

---

> **下一讲（终章）预告**：[第 5 讲：插件生态——MCP、Skills 与 LSP](./05-mcp-skills-lsp.md) —— 揭秘 OpenCode 为什么能像 USB 接口一样外接任意工具（MCP）、像 IDEA 一样看懂代码定义与报错（LSP）、还能按需加载团队规范（`SKILL.md`）！
