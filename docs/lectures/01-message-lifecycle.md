# 第 1 讲：一条消息的完整旅程（图解 + Java 类比）

> **本讲目标**：用 3 分钟、零 TS 语法负担，把 OpenCode 的整体架构彻底看透（顺便给 Demo 3 祛魅——你会发现它本质上就是你天天写的 Spring Boot 后端！）。

---

## 一、先给 OpenCode 祛魅：它本质上是个 Spring Boot 后端

很多人第一次打开 OpenCode（`anomalyco/opencode`）仓库会被吓到，觉得里面有终端界面、桌面端、流式传输、事件总线、数据库，太复杂了。

**其实把它翻译成 Java 架构，就 4 个你闭着眼睛都写过的组件：**

```text
  终端界面 (TUI) / 桌面端 / 网页
               │  1. POST /session/{id}/message  (发一条消息)
               │  2. GET  /event                 (建立 SSE 长连接收实时更新)
               ▼
┌────────────────────────────────────────────────────────────────┐
│                  OpenCode 核心引擎（≈ Spring Boot 后端）         │
│                                                                │
│  ① Controller 层 (src/server/)                                 │
│     类比：@RestController + SseEmitter                         │
│                                                                │
│  ② Agent 主循环 (src/session/)  ◄─── 真正的 AI 核心（就一个 while）│
│     1. 拼装历史消息发给大模型                                     │
│     2. 大模型流式吐字 / 请求调用工具                              │
│     3. 执行工具，把结果塞回历史，继续下一轮                        │
│                                                                │
│  ③ 事件总线 (src/bus/)                                         │
│     类比：Spring ApplicationEventPublisher                     │
│     作用：每当吐出一个字、工具状态变化，就发个事件给 SSE 推给前端   │
│                                                                │
│  ④ 持久化层 (src/database/)                                    │
│     类比：MyBatis + SQLite（存 Session / Message / Part 三张表） │
└────────────────────────────────────────────────────────────────┘
```

你看，刚才 Demo 3 之所以看着复杂，**并不是 Agent 本身复杂**，而是把 ①③④ 这堆“前后端通信基础设施”用 TS 手搓了一遍。
**在真实开发 Agent 时，你完全不需要手搓这些底层代码**（OpenCode 用现成的 Hono + Vercel AI SDK，Java 里直接用 Spring AI + `SseEmitter`）。

---

## 二、一张图看懂：一条消息在 OpenCode 里的 5 步生命周期

当你在 OpenCode 里输入 **“帮我修复 calculator.ts 的 Bug”** 并按下回车后，内部真实发生的流程只有这 5 步：

```text
[第 1 步] 落库建档
  把你的提问存进 SQLite：Session(会话) -> Message(用户消息) -> Part(文本片段)

[第 2 步] 组装上下文（Context）
  把 System Prompt + 项目信息(AGENTS.md) + 历史消息 + 可用工具清单，打包发给大模型

[第 3 步] 大模型流式思考与决策（Streaming）
  大模型像水龙头一样一点点吐字：
    • 吐出思考/文本片段 ──► 通过 EventBus 实时推送给前端打字机显示
    • 如果模型决定调用工具（如 read_file / edit_file）──► 进入第 4 步
    • 如果模型没有调用工具 ──► 结束循环，本轮回答完毕 ✅

[第 4 步] 执行工具（含安全护栏与人类审批）
  校验参数 -> 检查权限（危险操作先挂起问人类 y/n）-> 执行本地代码 -> 拿到输出（或报错）

[第 5 步] 结果回填，回到第 2 步继续循环！
  把工具执行结果存成新的 Part，连同历史一起再次发给大模型，直到任务彻底完成。
```

---

## 三、用 25 行 Java 伪代码一眼看穿 OpenCode 核心

把 OpenCode 最核心的 `src/session/prompt.ts` 翻译成你最熟悉的 Java 伪代码，核心骨架就这么点东西：

```java
@Service
public class OpenCodeEngine {
    @Autowired LlmClient llmClient;                  // 调大模型（对应 src/provider/）
    @Autowired Map<String, AgentTool> tools;         // 工具集合（对应 src/tool/）
    @Autowired ApplicationEventPublisher eventBus;   // 事件总线（对应 src/bus/）
    @Autowired SessionRepository db;                 // SQLite  （对应 src/database/）

    public void handleUserMessage(String sessionId, String userPrompt) {
        // 1. 用户消息落库
        db.saveUserMessage(sessionId, userPrompt);

        // 2. Agent 核心 while 循环（Demo 1 你已经彻底掌握！）
        for (int step = 1; step <= MAX_STEPS; step++) {
            List<Message> history = db.loadHistory(sessionId);

            // 3. 调大模型（流式回调每吐一个字，就通过 eventBus 推给界面）
            LlmResult result = llmClient.streamChat(history, tools, delta -> {
                eventBus.publishEvent(new TextDeltaEvent(sessionId, delta));
            });
            db.saveAssistantMessage(sessionId, result);

            // 4. 终止条件：大模型不再要求调用工具 -> 结束！
            if (result.getToolCalls().isEmpty()) {
                return;
            }

            // 5. 逐个执行工具，结果落库后自动进入下一轮循环
            for (ToolCall call : result.getToolCalls()) {
                eventBus.publishEvent(new ToolStatusEvent(call.name(), "RUNNING"));
                String output = executeToolSafely(call); // 报错也转成字符串喂回模型
                db.saveToolResult(sessionId, call.id(), output);
                eventBus.publishEvent(new ToolStatusEvent(call.name(), "COMPLETED"));
            }
        }
    }
}
```

看到这 25 行 Java 伪代码，是不是瞬间有种 **“啊？原来 OpenCode 的骨架就这？！”** 的感觉？

---

## 四、顺手解答一个关键问题：数据库为什么要拆成 3 张表？

在 Java 业务开发里，你做订单系统不会把所有商品塞进一个 `String` 字段，而是拆成 **`订单表 → 订单项表`**。
OpenCode 的三张表是一模一样的数据库范式设计：

| 表名 | 类比 Java 业务模型 | 存什么 |
| :--- | :--- | :--- |
| **`Session`** | 一次工单 / 聊天窗口 | `id`, `title`, `createdAt` |
| **`Message`** | 一条聊天记录（谁说的） | `id`, `sessionId`, `role (user/assistant)` |
| **`Part`** | 这条消息里的具体“积木块” | `id`, `messageId`, `type (thinking / text / tool)`, `content / status` |

为什么不把一轮回复存成一个字符串？因为一轮回复里可能先有 **1 块思考过程**、再有 **2 个工具调用卡片（每个有自己的耗时和成功/失败状态）**、最后有 **1 段总结文本**。拆成 `Part` 表后，前端渲染折叠卡片、刷新页面恢复现场、统计工具成功率，全都变得极其简单。

---

## 五、本讲 3 句话总结

1. **剥掉 TS 外壳，OpenCode 就是一个标准的 Spring Boot 风格后端**：HTTP/SSE 负责通信，SQLite 存状态，EventBus 负责把实时进展推给界面。
2. **真正让它“智能”的核心代码非常少**：就是那个不断「问大模型 → 调工具 → 塞回结果 → 再问大模型」的 `for` 循环。
3. **Demo 3 的难点全是“通信管道细节”**，不需要死磕，知道“流式 + EventBus = Spring `SseEmitter` + `ApplicationEventPublisher`”就完全够用了！

---

> **下一讲预告**：[第 2 讲：工具系统与“人类审批”机制（Human-in-the-loop）](./02-permission-guard.md) —— 揭秘 AI 执行危险操作前如何暂停挂起、等人类点同意后再无缝继续（Java 里其实就是 `CompletableFuture`！）。
