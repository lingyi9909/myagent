# 专题 5：多 Agent 编排范式与协作边界（含核心代码）

> **挂载在主循环的位置**：**[阶段 4：把 `spawn_subagent` 当成一种特殊工具来调度]**。
> **代码说明**：文中代码为基于 OpenCode 架构提炼的**教学简化版 TypeScript**（非原版源码逐字拷贝），附带完整 Java 等价注释，重点帮你吃透核心编排逻辑。
> **解决的核心痛点**：什么时候应该老老实实用**单 Agent**，什么时候才该拆成**多 Agent（Subagent）**？拆完之后怎么避免“传话失真、无限套娃、并发写冲突”三大深坑？

---

## 一、先泼一盆冷水：为什么 80% 的场景其实不应该上多 Agent？

很多同学刚学 Agent 开发，总觉得“一个写代码、一个审代码、一个写测试、一个管部署”搞 5 个 Agent 聊来聊去特别酷。但在真实生产环境里，**盲目拆分多 Agent 往往效果更差、成本暴涨**：

| 维度 | 单 Agent（配好工具 + Plan/Todo） | 盲目拆分多 Agent |
| :--- | :--- | :--- |
| **上下文共享** | 天然共享全部历史与细节，不丢信息 | 每次交接都要重新总结，极易**传话失真** |
| **Token 成本** | 1 份 System Prompt + 线性增长（前缀缓存命中率高） | 每个子 Agent 都重发一遍系统提示词，成本 × N |
| **响应延迟** | 少中间调度开销 | 串行来回“开会沟通”，耗时翻倍 |
| **适用场景** | 强耦合任务（改一个接口要同时看 Controller/Service/DAO） | **脏活隔离**（查 30 个文件）或 **真正可并行的独立子任务** |

**工程铁律**：
> **单 Agent 能靠工具 + Plan + Skills 搞定的，绝不拆多 Agent！**
> 只有当你遇到 **“主上下文快被脏数据污染爆了”** 或 **“多个互不依赖的子任务需要并发提速”** 时，才是引入 Subagent 的最佳时机。

---

## 二、4 种主流编排范式全景对比（Anthropic 经典工程分类）

```text
  ① Prompt Chaining（固定流水线）       ② Parallelization（并行扇出聚合）
     [步骤1] ──► [步骤2] ──► [步骤3]            ┌──► [Worker A 查前端] ──┐
     适合：步骤完全确定的流程（如翻译→校对→排版）   主控 ──┼──► [Worker B 查后端] ──┼──► 汇总
                                               └──► [Worker C 查单测] ──┘

  ③ Orchestrator-Worker（主从委派 ★ OpenCode 主打）
     [主 Agent（大脑）] ── 下发清晰简报 ──► [子 Agent（干脏活，独立干净上下文）]
            ▲                                        │ 读 20 个文件 / 跑 5 次 grep
            └────────── 只回传 200 字精华结论 ──────────┘ （垃圾留在子会话，不污染主大脑！）

  ④ Evaluator-Optimizer（生成-评审反思循环）
     [Generator 写代码/写方案] ──► [Evaluator 按标准打分评审]
                ▲                             │
                └────── 不通过：带具体修改意见打回 ◄┘（通过则结束 ✅）
```

**Java 后端类比（瞬间看懂）**：
* **Prompt Chaining** ≈ 责任链 / Spring Batch 固定流水线；
* **Parallelization** ≈ `CompletableFuture.allOf(f1, f2, f3)` 并行扇出再聚合；
* **Orchestrator-Worker** ≈ 微服务里的 **BFF 编排层调用下游专用 RPC 服务**（主线程只关心下游返回的精简 DTO，绝不把下游查库产生的 10 万条临时数据塞进自己内存）；
* **Evaluator-Optimizer** ≈ 提 PR 后的 **CI + Code Review 打回重改闭环**。

---

## 三、深度原理：OpenCode 主从委派（Subagent）的 3 大生产级护栏

在 OpenCode 里，**派发子 Agent 本质上就是主 Agent 调用了一个名叫 `task`（或 `subagent`）的普通工具**！
但这背后藏着 3 个极其关键的工程设计，少一个就会在线上出事故：

### 护栏 1：上下文隔舱（Context Isolation）—— 专治“探索污染主窗口”
* **痛点**：主 Agent 想修一个支付 Bug，但要先在 500 个文件里翻找调用链。如果主 Agent 自己调 15 次 `grep` / `read_file`，主窗口瞬间塞满 6 万 Token 噪音，等找到文件时脑子已经晕了。
* **解法**：主 Agent 派生一个 **全新的子 Session**（只有干净的空历史 + 任务简报）。子 Agent 在独立房间里随便翻 30 个文件，最后只向主 Agent 返回 **一份 300 字结构化定位报告**。子房间销毁后，主窗口依然清爽如初！

### 护栏 2：防传话失真（Structured Brief）+ 防无限套娃（Depth Limit）
* **传话失真**：主 Agent 绝不能只给子 Agent 丢一句“去查一下登录问题”（子 Agent 看不到主会话历史，根本不知道查什么！）。必须在工具入参里**强制要求写明：目标背景 + 具体范围 + 期望输出格式**。
* **防无限套娃**：如果父 Agent 调 `subagent`，子 Agent 又调 `subagent`，孙 Agent 再调……3 分钟就能把 API 余额烧光！
  * **硬拦截**：给每个执行上下文挂上 `depth`（嵌套深度），当 `depth >= MAX_DEPTH`（OpenCode 常见设为 1 或 2）时，**直接从子 Agent 的工具清单里把 `subagent` 工具删掉**（物理禁掉套娃能力）！

### 护栏 3：只读可并行，写文件必须隔离
* **只读调研子 Agent**（只有 `read`/`grep`/`glob` 权限）：可以放心地用 `Promise.all` 同时跑 3~5 个，速度翻倍且零冲突。
* **修改代码的子 Agent**：两个子 Agent 同时改同一个文件必然互相覆盖！工业级解法只有两种：
  1. **串行或按目录/文件划分所有权**（子 A 只改 `frontend/`，子 B 只改 `backend/`）；
  2. **独立 Git Worktree 隔离子工作区**（每个写手有自己的目录副本，写完再统一合并审核）。

---

### 核心代码 1：主从委派（Subagent）执行器（隔舱 + 防套娃 + 只返回精华 DTO）

```ts
// 【TS 语法】interface 定义结构化任务简报，强迫父 Agent 把话说清楚（防传话失真）
interface SubagentTaskBrief {
  role: string;           // 子 Agent 角色，如 "Codebase Explorer"
  goal: string;           // 明确任务目标（包含必要背景，因为子 Agent 看不到父会话历史！）
  readOnly: boolean;      // 是否只读调研型（决定能否安全并发、是否剥离写工具）
  expectedOutput: string; // 期望返回的摘要格式，限制其只回传精华结论
}

interface ExecutionContext {
  depth: number;          // 当前嵌套深度：主 Agent 为 0，子 Agent 为 1
  maxDepth: number;       // 最大允许深度（通常为 1，禁止子 Agent 无限套娃）
}

// 【TS 语法】泛型工具过滤函数；ReadonlySet 等价于 Java Collections.unmodifiableSet
const READ_ONLY_TOOLS = new Set(["read_file", "grep", "glob", "list_files"]);

/**
 * 主 Agent 调用 `spawn_subagent` 工具时的真实执行逻辑
 * Java 类比：一个带隔舱隔离（Bulkhead）和递归深度保护的下游 RPC 调用
 */
async function executeSubagentTool(
  brief: SubagentTaskBrief,
  parentCtx: ExecutionContext,
  allTools: Array<{ id: string }>
): Promise<string> {
  // ★ 护栏 1：递归深度硬拦截，彻底杜绝无限套娃烧 Token
  if (parentCtx.depth >= parentCtx.maxDepth) {
    throw new Error(
      `已达最大子 Agent 嵌套深度 (${parentCtx.maxDepth})，禁止继续派生子 Agent，请直接用现有工具完成。`
    );
  }

  // ★ 护栏 2：按角色与深度裁剪子 Agent 工具清单（最小权限原则）
  const childDepth = parentCtx.depth + 1;
  const childTools = allTools.filter((tool) => {
    // 达到上限深度时，直接从协议层移除 spawn_subagent，模型想套娃都看不到这个工具
    if (childDepth >= parentCtx.maxDepth && tool.id === "spawn_subagent") return false;
    // 只读调研角色物理禁用写文件和执行命令工具
    if (brief.readOnly && !READ_ONLY_TOOLS.has(tool.id)) return false;
    return true;
  });

  // ★ 护栏 3：创建全新、完全隔离的子对话历史（不继承父 Agent 的海量上下文！）
  const childMessages = [
    {
      role: "system",
      content: `你是专用子 Agent（角色：${brief.role}）。你无法看到主会话历史，请独立完成任务，并在最后严格按要求返回精简结论，不要输出冗长过程日志。`,
    },
    {
      role: "user",
      content: `【任务目标】\n${brief.goal}\n\n【期望返回格式】\n${brief.expectedOutput}`,
    },
  ];

  // 复用了专题 1 的同一个主循环引擎！子 Agent 本质只是“换了配置和干净上下文的主循环”
  const finalSummary = await runChildLoop(childMessages, childTools, {
    depth: childDepth,
    maxDepth: parentCtx.maxDepth,
  });

  // ★ 关键收益：子 Agent 内部哪怕读了 20 个文件（消耗 4 万 Token），
  // 最终写回父 Agent 对话历史的，仅仅是这 1 段精华摘要！
  return `[Subagent:${brief.role} 执行结论]\n${finalSummary}`;
}
```

### 核心代码 2：并发扇出聚合（Parallelization —— 只读调研提速 + 写任务防冲突）

```ts
/**
 * 当主 Agent 一次下发多个子任务时，区分只读并发 vs 写入串行
 * Java 类比：Promise.all ≈ CompletableFuture.allOf(...).join()
 */
async function dispatchSubagents(
  briefs: SubagentTaskBrief[],
  ctx: ExecutionContext,
  allTools: Array<{ id: string }>
): Promise<string[]> {
  // `.every(...)` 等价于 Java Stream.allMatch(...)
  const allReadOnly = briefs.every((b) => b.readOnly);

  if (allReadOnly) {
    // ✅ 全部是只读调研任务：放心并发执行，总耗时 = 最慢的那个子任务（而非累加！）
    // `Promise.allSettled` 类似等待全部 CompletableFuture 结束，单个失败不拖垮其他路
    const settled = await Promise.allSettled(
      briefs.map((brief) => executeSubagentTool(brief, ctx, allTools))
    );

    return settled.map((res, idx) =>
      res.status === "fulfilled"
        ? res.value
        : `[Subagent:${briefs[idx].role} 执行失败] ${String(res.reason)}（请主 Agent 自行补查）`
    );
  }

  // ⚠️ 涉及文件修改且未启用独立 Worktree 隔离：降级为严格串行，防止并发覆写代码！
  const results: string[] = [];
  for (const brief of briefs) {
    results.push(await executeSubagentTool(brief, ctx, allTools));
  }
  return results;
}
```

---

## 四、给 Java 开发者的落地启发

如果你用 **Spring AI / LangChain4j** 在企业内部做复杂排查或研发 Agent：
1. **不要一上来就搞“群聊式多 Agent 框架”**：90% 的业务场景，用 **Orchestrator-Worker（主从委派）** + **Prompt Chaining（固定流水线）** 就足够稳定、好调试、好控成本。
2. **把 Subagent 当成“无状态微服务调用”设计**：
   * 入参必须是结构化简报 DTO（切忌偷懒把整个父会话历史直接透传，那样既费钱又破坏隔离）；
   * 出参必须是精简摘要 + 关键证据引用（文件路径、单号、错误码），绝不把原始万行日志返回给父 Agent；
   * 必须设置 **最大深度（`maxDepth`）**、**单子任务超时（`Timeout`）** 和 **Token 预算上限**，避免后台静默失控。
