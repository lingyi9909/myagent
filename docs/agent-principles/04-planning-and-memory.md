# 专题 4：规划能力（Planning）与三层记忆架构（含核心代码）

> **挂载在主循环的位置**：**[阶段 1：记忆注入]** + **[阶段 2：先规划再执行]** + **[阶段 4：`TodoWrite` 工具刷新工作记忆]**。
> **解决的核心痛点**：为什么给 AI 一个 3 步小任务（改个函数名）它百发百中，但给它一个 20 步复杂需求（重构整个订单支付模块），做到第 10 步它就开始**忘掉需求、改漏文件、偏离主线**？

---

## 一、深度原理 1：长任务翻车的根源 —— 注意力稀释与“短视执行”

结合专题 2 的 **U 型注意力曲线（Lost in the Middle）**，看清长任务为什么必然翻车：
1. **失忆效应**：用户在第 1 步提了 5 条要求；跑到第 15 步时，前面塞满了 12 次读文件和测试报错，最初的 5 条要求早就沉进“中间迷失区”，模型修完眼前一个编译错误就以为大功告成，把第 4、5 条要求忘得一干二净！
2. **沉没成本陷阱**：没先想清楚全局方案就直接开改，改完第 3 个文件才发现第 1 个文件的接口设计错了，越改越乱。

工业级 Coding Agent（OpenCode / Claude Code）用 **两把利器** 根治了长任务跑偏：**Plan-then-Act（先规划再动手）** + **`TodoWrite`（外部工作记忆强制刷新注意力）**！

---

## 二、深度原理 2：Plan-then-Act —— “软约束 + 硬隔离”的双阶段切换

```text
  复杂需求进来
      │
      ▼
  ┌──────────────────────────────────────────────────────────────┐
  │ Phase 1：Plan 模式（架构师模式 · 物理只读！）                   │
  │  • 工具权限硬锁死：edit_file / write / 写 bash = DENY          │
  │  • 充分探索代码库，产出一份清晰的【分步改造方案】                │
  └──────────────────────────────┬───────────────────────────────┘
                                 │  👤 人类 Review 方案、提出修改、点确认（成本极低！）
                                 ▼
  ┌──────────────────────────────────────────────────────────────┐
  │ Phase 2：Build 模式（工程师模式 · 精准施工！）                  │
  │  • 解锁 edit_file / bash 权限                                 │
  │  • 把确认后的【改造方案】作为锚点，逐步改代码 + 跑单测验证 ✅    │
  └──────────────────────────────────────────────────────────────┘
```

### 核心代码 1：Plan ↔ Build 双模式控制器（Prompt 软引导 + 工具权限硬拦截）

```ts
type AgentMode = "plan" | "build";

interface AgentModeConfig {
  mode: AgentMode;
  systemAddendum: string;           // 附加给 System Prompt 的角色约束（软约束）
  allowedTools: ReadonlySet<string>; // 允许下发给大模型的工具白名单（硬隔离！）
}

// 定义两种模式的精准边界（类比 Java 中的策略模式 Strategy）
const MODE_CONFIGS: Record<AgentMode, AgentModeConfig> = {
  plan: {
    mode: "plan",
    systemAddendum:
      "【当前处于 PLAN 只读规划模式】你只能调研代码并输出分步改造方案（含涉及文件、核心改动点、验证方式），严禁修改任何源码！",
    // ★ 硬隔离：在协议层压根不给 edit_file / write_file，从物理上杜绝幻觉误改！
    allowedTools: new Set(["list_files", "read_file", "grep", "glob", "todo_write"]),
  },
  build: {
    mode: "build",
    systemAddendum:
      "【当前处于 BUILD 施工模式】请严格按照已确认的方案逐步修改代码，每完成一步更新 Todo，并用测试验证。",
    allowedTools: new Set(["list_files", "read_file", "grep", "glob", "edit_file", "bash", "todo_write"]),
  },
};

/** 每一轮主循环发给 LLM 前，按当前模式过滤真正可见的工具列表 */
function filterToolsForMode<T extends { id: string }>(allTools: T[], mode: AgentMode): T[] {
  const whitelist = MODE_CONFIGS[mode].allowedTools;
  // `.filter(...)` 过滤工具（类比 Java Stream.filter(t -> whitelist.contains(t.getId()))）
  return allTools.filter((tool) => whitelist.has(tool.id));
}
```

---

## 三、深度原理 3：`TodoWrite` 工具的惊人秘密 —— 给 AI 做“注意力刷新”

很多开发者看 OpenCode / Claude Code 源码时最纳闷：
> 为什么专门给大模型做一个 `todo_write` 工具，让它自己写待办清单、自己勾选完成？这不就是个给前端 UI 看的进度条吗？

**完全不是！`TodoWrite` 是专门用来“操纵大模型注意力”的神级工程技巧：**

```text
上下文窗口从前到后：
[Step 1 原始需求] ... [Step 2~14 大量读文件与报错日志] ... [Step 15: todo_write 返回值 ★]
   (逐渐沉没)                (中间迷失区)                    (窗口最末尾 = 注意力最高区!)
                                                                ✅ 1. 分析 OrderService
                                                                ✅ 2. 修复并发锁 Bug
                                                                🔄 3. 补齐超时退款单测  <-- 聚焦当下!
                                                                ⏳ 4. 更新接口文档      <-- 绝不会忘!
```

每次 AI 调一次 `todo_write`，最新的全局清单就会作为最新一条 `role="tool"` 消息，**被重新推到上下文窗口的最末尾**！相当于每走两步，就帮大模型把“全局路线图 + 当前卡在哪一步”重新置顶提醒一次！

### 核心代码 2：工业级 `TodoWrite` 工具核心逻辑（含状态机约束 + 末尾注意力刷新）

```ts
type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled";

interface TodoItem {
  id: string;
  content: string;
  status: TodoStatus;
}

class TodoManager {
  private items: TodoItem[] = [];

  /**
   * 大模型调用 `todo_write` 时触发：全量替换并校验状态合法性
   */
  update(nextItems: TodoItem[]): string {
    // ★ 关键工程约束：同一时刻最多只允许 1 个任务处于 "in_progress"！
    // 强迫模型“一次专注做好一件事”，而不是同时开 5 个头然后全部烂尾！
    const inProgressCount = nextItems.filter((item) => item.status === "in_progress").length;
    if (inProgressCount > 1) {
      throw new Error(
        `同一时刻最多只能有 1 个 in_progress 任务（当前传了 ${inProgressCount} 个），请先收尾当前项再开启下一项。`
      );
    }

    // 保存最新状态（真实 OpenCode 会同步落库 SQLite 的 TodoTable 并通过 Bus 推给前端画进度条）
    this.items = nextItems;

    // ★ 返回高信噪比的清单文本：会被主循环写入上下文最末尾，强力刷新大模型注意力！
    return this.renderForLLM();
  }

  /** 渲染成极易阅读的清单文本（也用于 Compaction 压缩后重新注入！） */
  renderForLLM(): string {
    if (this.items.length === 0) return "(当前无待办清单)";

    // Record<TodoStatus, string> 等价于 Java Map<TodoStatus, String>
    const iconMap: Record<TodoStatus, string> = {
      completed: "✅",
      in_progress: "🔄",
      pending: "⏳",
      cancelled: "🚫",
    };

    const lines = this.items.map((item) => `${iconMap[item.status]} [${item.id}] ${item.content}`);
    return `【当前任务进度清单（请务必聚焦 🔄 项，完成后切到下一个 ⏳ 项）】\n${lines.join("\n")}`;
  }
}
```

---

## 四、深度原理 4：Agent 三层记忆架构（类比计算机的寄存器 / 内存 / 磁盘）

做复杂 Agent 系统时，切忌把所有东西混成一锅粥，必须像计算机存储体系一样分层治理：

```text
┌──────────────────────────────────────────────────────────────────────┐
│ L1 短期记忆（≈ CPU 寄存器）                                            │
│   载体：当前 Session 的上下文窗口（最近几轮对话 + 工具观测）              │
│   特点：读写最快、模型直接可见；但空间昂贵，随时可能被 Pruning/Compaction │
├──────────────────────────────────────────────────────────────────────┤
│ L2 工作记忆（≈ RAM 内存 / 外部草稿本）                                  │
│   载体：Todo 清单（TodoTable）、Plan 方案文档、当前会话 Scratchpad       │
│   特点：结构化存放在窗口之外！哪怕 L1 触发了 Full GC 压缩，L2 依然完好无损， │
│         压缩完立刻把 L2 重新挂回新上下文，保证长任务绝不失忆！            │
├──────────────────────────────────────────────────────────────────────┤
│ L3 长期记忆（≈ SSD 磁盘 / 跨会话知识库）                                │
│   ① 声明式项目记忆：AGENTS.md（项目规范、架构约定，开机加载）             │
│   ② 程序性经验记忆：SKILL.md（可复用的踩坑经验与 SOP，按需懒加载）        │
│   ③ 情景历史记忆：SQLite 历史 Session 检索 / 用户偏好库（按需查询）       │
└──────────────────────────────────────────────────────────────────────┘
```

### 核心代码 3：跨 Compaction 保护 —— 压缩清空 L1 后，自动从 L2/L3 重建清醒大脑！

```ts
interface MemorySnapshot {
  compactedSummary: string; // L1 压缩出的历史交接备忘录
  planMarkdown?: string;    // L2 已确认的架构改造方案（存在外部，不怕压缩！）
  todoManager: TodoManager; // L2 当前任务清单（存在外部，不怕压缩！）
  agentsMd: string;         // L3 长期项目规范
}

/**
 * 当 L1 上下文窗口触发 Auto-Compaction 清空旧历史后，
 * 自动把「L3 长期铁律 + L1 交接摘要 + L2 外部工作记忆」重新拼装成一个清爽且零遗忘的新上下文！
 */
function rebuildContextAfterCompaction(mem: MemorySnapshot) {
  // 1) L3 长期规则放最开头（高注意力 + 命中 Prompt Cache）
  const systemMsg = {
    role: "system" as const,
    content: `你是一个资深编程助手。\n\n## 项目长期规范 (L3)\n${mem.agentsMd}`,
  };

  // 2) L1 摘要 + L2 外部工作记忆（Plan + Todo）拼接到新起点末尾（最高注意力区！）
  const wakeupBlocks = [
    `## 历史对话压缩摘要 (L1)\n${mem.compactedSummary}`,
    mem.planMarkdown ? `## 已确认的改造方案 (L2 工作记忆)\n${mem.planMarkdown}` : "",
    `## 最新任务进度 (L2 工作记忆)\n${mem.todoManager.renderForLLM()}`,
  ]
    .filter(Boolean)
    .join("\n\n---\n\n");

  return [
    systemMsg,
    {
      role: "user" as const,
      content: `[上下文已瘦身，以下是你的外部工作记忆，请无缝接着推进 🔄 进行中的任务]\n\n${wakeupBlocks}`,
    },
  ];
}
```

---

## 五、本专题核心沉淀（Java 开发者直接带走的 4 条铁律）

1. **复杂任务严禁“一步开干”**：先用 `Plan` 模式（物理禁用写工具）对齐方案再切 `Build` 模式施工，把试错成本从“改坏 10 个文件”降到“改 3 行 Markdown”。
2. **`TodoWrite` 是“注意力刷新器”**：限制同时只有 1 个 `in_progress`，每次更新把全局进度刷到上下文末尾，强力对抗 `Lost in the Middle`。
3. **一定要把 L2 工作记忆（Plan / Todo）存到窗口外面**：这样即使 L1 触发 Compaction 大压缩，只要把 L2 重新挂回来，Agent 跑 100 轮也不会丢主线！
4. **L3 长期记忆切忌一股脑全塞**：通用红线放 `AGENTS.md`，垂直经验沉淀为 `SKILL.md` 懒加载，历史会话靠工具按需检索。

---

> **下一专题预告**：[专题 5：多 Agent 编排范式与协作边界](./05-multi-agent-orchestration.md) —— 何时坚持单 Agent、何时拆多 Agent？4 种工业级编排架构图 + 防止交接失真与防无限套娃的核心代码！
