# 专题 1：Agent 主循环的深度原理（ReAct 闭环、内部 6 阶段、4 大陷阱 + 核心代码）

> **本专题定位**：整个 AI Agent 系统的中枢脊柱。后面我们要深挖的 **上下文工程、工具设计、MCP、Skills、权限安全阀、规划记忆、子 Agent**，全部都是精准“挂载”在这根主循环轴线上的！
> **代码阅读说明**：文中的核心代码均采用极简 TypeScript 编写（不引入复杂框架），**每一处 TS 语法都附带了 Java 等价注释**，帮你一边吃透核心逻辑，一边轻松看懂 TS。

---

## 一、第一性原理：为什么加上主循环，大模型就从“聊天框”变成了“工程师”？

在传统的 ChatGPT 网页聊天里，交互是**开环（Open-loop）**的：

```text
用户提问 ──► 大模型凭训练记忆“盲猜”答案 ──► 结束
```
模型看不到你电脑上的真实代码、不知道改完能不能编译通过，所以全靠猜（极易产生幻觉）。

而 Agent 主循环（学术界经典范式叫 **ReAct = Reasoning + Acting**），本质上引入了控制论里的 **负反馈闭环（Closed-loop）**：

```text
                      ┌─────────────────────────────────────────┐
                      │         现实环境（你的项目代码/终端/DB）   │
                      └───────────────▲─────────────┬───────────┘
                                      │             │
                          行动 (Action)│             │ 客观观测 (Observation)
                        调工具读/改/测试│             │ 文件内容/编译报错/单测结果
                                      │             ▼
  用户目标 ──► [ 大模型大脑 (Thought) ] ◄── 把真实反馈追加进上下文，再次决策！
                      │
                      └──► 确认目标已达成（无工具调用）──► 输出最终结论 ✅
```

**深刻理解一句话**：
* **大模型**负责提供“概率性的通用推理能力”（大脑）；
* **主循环**负责把大脑接入现实世界，用**一轮轮客观环境反馈不断校准大模型的下一步决策**，直到逼近正确解。

---

## 二、把“while 循环”解剖开：内部真实的 6 个核心阶段

玩具 Demo 里的主循环只有 20 行；但工业级 Coding Agent（如 OpenCode `packages/core/src/session/`）的一轮循环内部，严谨地拆成了 **6 个阶段**：

```text
  Step N 开始
      │
      ▼
  [阶段 1：上下文投影与组装]  ← 挂载点：Context Engineering / AGENTS.md / Skills / Compaction
      │  把数据库里的 Session/Part 投影成模型协议消息，检查水位、必要时裁剪或压缩
      ▼
  [阶段 2：LLM 推理与流式输出] ← 挂载点：Provider 适配 / Prompt Caching / 重试退避
      │  产出 3 类内容：Reasoning(思考) + Text(正文) + ToolCalls(可能一次并发多个!)
      ▼
  [阶段 3：终止条件精细判定]  ← 不只是看有没有 tool_calls，还要看 finish_reason！
      │  ├── finish_reason = "stop"（无工具调用） ──────► 正常退出循环 ✅
      │  ├── finish_reason = "length"（输出撞上限截断）──► 不可当完成！引导拆分或续写
      │  └── finish_reason = "tool_calls" ──────────────► 继续进入阶段 4
      ▼
  [阶段 4：工具调度、安全审批与执行] ← 挂载点：Permission 权限阀 / MCP / Subagent / Plugin AOP
      │  参数校验 -> 权限检查(allow/ask/deny) -> 并发调度(只读并行, 写操作加锁) -> 执行
      ▼
  [阶段 5：观测结果清洗与回注] ← 挂载点：LSP 实时诊断 / 超长输出截断 / 报错转纠偏提示
      │  截断万行日志、附带 LSP 红线报错、包装成 role="tool"（绑定 tool_call_id）
      ▼
  [阶段 6：循环护栏检测]      ← 挂载点：Doom Loop 死循环检测 / 步数预算预警 / 中断信号检查
      │  没触碰熔断线 ──► 带着最新上下文回到 [阶段 1]，开启 Step N+1！
```

### 核心代码 1：工业级主循环骨架（`finish_reason` 判定 + 软硬步数上限）

```ts
// 【TS 语法】type 字面量联合类型，等价于 Java 的 enum FinishReason { STOP, TOOL_CALLS, LENGTH, ABORTED }
type FinishReason = "stop" | "tool_calls" | "length" | "aborted";

// 【TS 语法】interface 描述对象数据结构，等价于 Java 的 Record / DTO
interface LlmResponse {
  finishReason: FinishReason;
  content: string | null; // `| null` 表示允许为 null（TS 开启严格模式后默认不可为空）
  toolCalls: Array<{ id: string; name: string; arguments: string }>; // 等价于 Java List<ToolCall>
}

// 【TS 语法】async 函数等价于返回 CompletableFuture<String> 的异步方法
async function runAgentLoop(messages: any[], maxSteps = 20): Promise<string> {
  // 软上限：还剩最后 2 步时提前提醒模型体面收尾，而不是硬截断
  const softLimit = maxSteps - 2;

  for (let step = 1; step <= maxSteps; step++) {
    // ① 软步数预警：接近上限时，往上下文末尾悄悄塞一条系统提醒
    if (step === softLimit) {
      messages.push({
        role: "user",
        content: "[系统提醒] 你只剩最后 2 步预算，请停止继续探索，立刻整理当前已完成的工作并给出总结。",
      });
    }

    // ② 调大模型：await 会非阻塞等待响应（类比虚拟线程的阻塞调用）
    //    注意：到了最后一步，故意不传工具清单（tools = []），迫使模型只能输出最终总结！
    const allowTools = step < maxSteps;
    const res: LlmResponse = await callLLM(messages, allowTools);
    messages.push({ role: "assistant", content: res.content, tool_calls: res.toolCalls });

    // ③ 精细判定 finish_reason（不能只判 toolCalls.length === 0！）
    if (res.finishReason === "stop" && res.toolCalls.length === 0) {
      return res.content ?? ""; // `??` 空值合并：如果 content 为 null，返回空字符串
    }

    if (res.finishReason === "length") {
      // 输出撞到 max_output_tokens 被截断了！绝不能当成“已完成”直接返回！
      messages.push({
        role: "user",
        content: "[系统提醒] 你上一轮的输出因长度限制被截断，请把修改拆分成更小的步骤继续完成。",
      });
      continue; // 进入下一轮循环继续补全
    }

    if (res.finishReason === "aborted") {
      return "[任务已由用户中断]";
    }

    // ④ 进入工具调度、回注结果、护栏检测（见下方核心代码 2/3/4）
    const shouldStop = await dispatchAndRecordTools(messages, res.toolCalls);
    if (shouldStop) return "[循环触发安全熔断，已交由人类接管]";
  }

  return "[已达到最大步数上限]";
}
```

---

## 三、阶段 4 深挖：并行只读 + 串行写工具的并发调度

现代强模型一轮经常**同时吐出 3~5 个 `tool_calls`**（比如一口气读 4 个 Java 文件 + 改 1 个文件）：
* **只读类工具**（`read_file`、`grep`、`list_files`、`web_search`）：完全可以**并发执行**，4 次 I/O 压缩成 1 次耗时！
* **有副作用的写工具**（`edit_file`、`bash`）：必须**串行执行（或按文件路径加锁）**，防止两个并发 edit 互相覆盖写坏代码。

### 核心代码 2：只读并行 + 写操作串行调度器

```ts
// 【TS 语法】Set<string> 等价于 Java 的 HashSet<String>
const READ_ONLY_TOOLS = new Set<string>(["read_file", "list_files", "grep", "glob"]);

interface ToolCallItem {
  id: string;
  name: string;
  arguments: string;
}

async function scheduleTools(toolCalls: ToolCallItem[]): Promise<Map<string, string>> {
  // 【TS 语法】Map<string, string> 等价于 Java 的 HashMap<String, String>
  const results = new Map<string, string>();

  // 1) 用 `.filter(...)` 拆分成“只读组”和“写操作组”（类比 Java Stream.filter）
  const readCalls = toolCalls.filter((tc) => READ_ONLY_TOOLS.has(tc.name));
  const writeCalls = toolCalls.filter((tc) => !READ_ONLY_TOOLS.has(tc.name));

  // 2) 只读组：用 `Promise.all(...)` 并发执行！（类比 Java 的 CompletableFuture.allOf）
  await Promise.all(
    readCalls.map(async (tc) => {
      const output = await executeSingleToolSafely(tc);
      results.set(tc.id, output);
    })
  );

  // 3) 写操作组：老老实实 `for ... of` 逐个串行执行，避免并发写同一个文件导致竞态覆盖
  for (const tc of writeCalls) {
    const output = await executeSingleToolSafely(tc);
    results.set(tc.id, output);
  }

  return results;
}
```

---

## 四、真实生产环境的 4 大致命陷阱 & 核心实现

### 陷阱 1：死循环（Doom Loop）—— AI 钻牛角尖烧光余额
* **现象**：模型记错了代码缩进，用**完全一样的参数**连续调 8 次 `edit_file`，次次报错次次硬刚。
* **工业级解法**：记录最近几次调用的指纹 `(toolName + normalizedArgs)`，一旦连续 3 次一模一样，立刻熔断！

#### 核心代码 3：死循环指纹检测器（Doom Loop Detector）

```ts
class DoomLoopDetector {
  // 保存最近几次的工具调用指纹，等价于 Java 的 `private final List<String> recent = new ArrayList<>();`
  private readonly recent: string[] = [];
  private readonly threshold = 3; // 连续 3 次完全重复即判定为死循环

  /** 记录一次调用并判断是否陷入死循环 */
  recordAndCheck(toolName: string, rawArgs: string): boolean {
    // 拼出唯一指纹（类比 Java 的 `toolName + ":" + rawArgs.trim()`）
    const fingerprint = `${toolName}:${rawArgs.trim()}`;
    this.recent.push(fingerprint);

    // 只保留最近 threshold 条记录（滑动窗口，`.shift()` 类似队头出队 pollFirst）
    if (this.recent.length > this.threshold) {
      this.recent.shift();
    }

    // 如果攒够 3 条且每一条都等于当前指纹（`.every(...)` 等价于 Java Stream.allMatch）
    return (
      this.recent.length === this.threshold &&
      this.recent.every((item) => item === fingerprint)
    );
  }
}

// 【主循环里的用法】
// if (detector.recordAndCheck(tc.name, tc.arguments)) {
//   // 触发熔断：不盲目重跑，改为向模型注入强纠偏提示，或弹窗交由人类接管！
//   return "检测到连续 3 次重复调用相同参数，已触发 Doom Loop 熔断，请先 read_file 检查真实代码或换方案！";
// }
```

### 陷阱 2：孤立的 `tool_call`（Orphaned Tool Call）—— 一次 `Ctrl+C` 报废整个会话
* **现象**：大模型发出了 2 个 `tool_call`，执行第 1 个时用户按了停止按钮中断。历史里留着 `assistant(tool_calls=[c1, c2])` 却少了对应的 `role="tool"` 结果。
* **后果**：下次续聊时 OpenAI / Claude / Gemini API 校验配对失败，直接返回 **HTTP 400 Bad Request**，整个会话永久报废！
* **工业级解法**：在 `finally` 里像守数据库事务一样，把所有没跑完的工具补齐**合成结果（Synthetic Tool Result）**！

#### 核心代码 4：中断配对兜底（防 400 会话损坏）

```ts
async function executeWithPairingGuarantee(
  messages: any[],
  toolCalls: ToolCallItem[],
  abortSignal: AbortSignal // 中断信号，类比 Java 的 Thread.isInterrupted() / CancellationToken
): Promise<void> {
  // 记录已经成功写入结果的 toolCall.id（类比 Java HashSet<String>）
  const answeredIds = new Set<string>();

  try {
    for (const tc of toolCalls) {
      // 如果用户中途点了停止，立刻跳出循环（跳进下面的 finally 做兜底！）
      if (abortSignal.aborted) break;

      const output = await executeSingleToolSafely(tc);
      messages.push({ role: "tool", tool_call_id: tc.id, content: output });
      answeredIds.add(tc.id);
    }
  } finally {
    // ★★★ 事务一致性兜底：无论正常中断还是意外抛错，确保每个 tool_call 都有 1:1 的 tool_result！ ★★★
    for (const tc of toolCalls) {
      if (!answeredIds.has(tc.id)) {
        messages.push({
          role: "tool",
          tool_call_id: tc.id, // 严格绑定 ID，保住会话永不报 400！
          content: "[系统合成结果] 工具执行已被用户中止或意外中断，未实际执行。",
        });
      }
    }
  }
}
```

### 陷阱 3 & 4：步数硬截断 & 报错区分（已在核心代码 1 与精读 `permission.ts` 中覆盖）
* **软硬双上限**：提前 2 步注入收尾提醒 + 最后一步撤掉工具逼模型交出阶段性成果。
* **可恢复错 vs 致命中断**：文件找不到 / 单测失败 → 喂回模型自愈；用户点硬拒绝 / 进程关闭 → 立刻刹停循环。

---

## 五、全景拼图：MCP、Skills、权限、记忆，全都是“挂”在主循环上的插件！

```text
              [Skills 按需加载]  [AGENTS.md / Compaction 压缩]  [Todo 规划记忆]
                       │                     │                         │
                       └──────────► ┌────────▼────────┐ ◄──────────────┘
                                    │ 1. 上下文组装    │  ◄── 专题 2 (Context) & 专题 4 (Planning)
                                    └────────┬────────┘
                                             ▼
                                    ┌─────────────────┐
                                    │ 2. LLM 推理决策  │  ◄── Thinking / Prompt Caching / 重试
                                    └────────┬────────┘
                                             ▼
                                    ┌─────────────────┐
                                    │ 3. 终止判定      │  ◄── finish_reason (stop/tool_calls/length)
                                    └────────┬────────┘
                                             ▼
   [权限安全阀 allow/ask/deny] ───► ┌─────────────────┐ ◄─── [MCP 外部工具] & [Subagent 子任务]
        (专题 6)                    │ 4. 工具调度执行  │          (专题 3 工具学 & 专题 5 多 Agent)
                                    └────────┬────────┘
                                             ▼
     [LSP 编译器红线诊断] ────────► ┌─────────────────┐
     [单测自动验证闭环]              │ 5. 观测结果回注  │  ◄── 专题 6 (确定性验证闭环)
                                    └────────┬────────┘
                                             ▼
                                    ┌─────────────────┐
                                    │ 6. 护栏与熔断    │  ◄── Doom Loop / 步数预算 / 合成兜底
                                    └────────┬────────┘
                                             │
                                             └────────► 回到 [1. 上下文组装]，开始下一轮！
```

---

## 六、本专题核心沉淀（Java 后端带走的 4 条铁律）

1. **Agent 的本质是“负反馈闭环”**：把无状态大模型接入真实环境，用一轮轮客观观测校准决策。
2. **主循环必须盯紧 `finish_reason`**：严格区分 `stop` / `tool_calls` / `length` 截断，并设置软硬双层步数上限。
3. **像守数据库事务一样守住 `tool_call ↔ tool_result` 1:1 配对**：`finally` 里补齐 Synthetic Tool Result，杜绝中断后 400 报废会话。
4. **内置并发与熔断护栏**：只读并行（`Promise.all`）+ 写操作串行 + 滑动窗口指纹检测 Doom Loop。

---

> **下一专题**：[专题 2：Context Engineering（上下文工程）](./02-context-engineering.md)
