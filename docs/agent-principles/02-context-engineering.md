# 专题 2：Context Engineering（上下文工程 —— 决定 Agent 智商的上限 + 核心代码）

> **挂载在主循环的位置**：**[阶段 1：上下文投影与组装]**（每一轮请求 LLM 之前的核心大脑供血环节）。
> **核心真相**：为什么同一个大模型（比如 Claude / DeepSeek / Gemini），在网页里聊写不好工程代码，套上 OpenCode 就像换了个资深架构师？**90% 的差距不在模型权重，而在 Context Engineering！**
> **代码阅读说明**：本文每个核心机制都附带 25~35 行极简核心代码，**逐行标注 TS 语法与 Java 等价概念**，既看懂原理，也看清真实算法怎么写。

---

## 一、从 Prompt Engineering 到 Context Engineering 的进化

* **Prompt Engineering（提示词工程）**：研究“怎么把一句话写得更清楚”，适合单轮问答。
* **Context Engineering（上下文工程）**：研究在长达 20~50 轮的 Agent 循环中，**每一轮到底该把什么放进有限的上下文窗口、按什么顺序放、什么时候丢掉什么，才能让信噪比（Signal-to-Noise Ratio）最大化！**

记住一条铁律：
> **对大模型而言，信息不是越多越好。`Noise In, Stupid Out`——塞满过期代码和垃圾日志的 100K 上下文，智商远不如干干净净的 15K 上下文！**

---

## 二、深度原理 1：注意力衰减真相 —— Lost in the Middle（中间迷失效应）

即使大模型标称支持 200K 甚至 1M Token，Transformer 自注意力机制在长文本下存在著名的 **U 型注意力分布**：

```text
注意力权重
  高 │  █                                            █
     │  ██                                          ██
     │  ███                                        ███
     │  ████            中间迷失区                 ████
  低 │  █████  ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░  █████
     └────────────────────────────────────────────────► 上下文从前到后
        开头区间            中间堆满旧日志             末尾区间
     (System Prompt)      (最容易被模型忽略!)      (最新需求 / Todo)
```

### 这条 U 型曲线直接推导出 3 条 Agent 黄金架构法则
1. **全局铁律放最开头**：人设、安全红线、项目核心规范（`AGENTS.md`）放最前面，稳坐左侧高关注区。
2. **当前目标与纠偏提醒放最末尾**：千万别指望模型一直记得 25 轮前用户提的细节！OpenCode / Claude Code 会在末尾通过 **Todo 清单更新**、**系统注入提醒**把关键约束刷新到右侧最高关注区（专题 4 会深挖）。
3. **疯狂给中间区降噪**：严禁把一整份 5000 行大文件或未经截断的 `mvn test` 全量日志直接砸进中间区！

---

## 三、深度原理 2：5 层金字塔 & Prompt Caching（省 80% 成本的排兵布阵）

OpenCode 每轮发给 LLM 的上下文严格按 **“静态在前、动态在后”** 排成 5 层：

```text
┌────────────────────────────────────────────────────────────────┐
│ L1. 核心 System Prompt（角色定位、工作流规范、防幻觉约束）       │ ◄─ 完全静态
│ L2. 工具说明书（Tools JSON Schema，顺序必须固定！）             │ ◄─ 完全静态  🔥 KV Cache 前缀命中区
│ L3. 项目长期规范（AGENTS.md）+ Skills 懒加载目录（仅名字+简介）  │ ◄─ 完全静态     延迟直降，成本省 70%~90%
├────────────────────────────────────────────────────────────────┤
│ L4. 会话级环境信息（工作区路径、OS、Git 分支、日期——不放秒！）   │ ◄─ 会话内不变
├────────────────────────────────────────────────────────────────┤
│ L5. 动态对话历史（User / Assistant / Tool 结果，逐轮追加）      │ ◄─ 每轮只计算新增尾部
└────────────────────────────────────────────────────────────────┘
```

### Java 后端必须懂的底层优化：Prompt Caching（KV Cache 前缀复用）
* 厂商的 Prompt Caching 类似 **严格前缀匹配的 Redis 缓存**：只要本次请求的 `[Token 1 ... Token K]` 与上一轮 **一字不差**，直接复用算好的 KV Cache，**只算新增的尾巴！**
* **经典自杀式踩坑**：在 L1 放秒级时间戳（每秒变一次 → 缓存 100% 穿透），或每轮随机打乱 L2 工具顺序（前缀错位 → 整段缓存作废）。

### 核心代码 1：缓存友好的 5 层上下文组装器

```ts
interface SkillSummary {
  name: string;
  description: string; // 只放 1 句话简介，不放几千字正文（懒加载！）
}

interface BuildContextInput {
  agentsMd: string;           // 项目根目录 AGENTS.md 内容
  skills: SkillSummary[];     // Skills 目录清单
  workspaceDir: string;       // 当前项目目录
  gitBranch: string;          // 当前 Git 分支
  tools: Array<{ name: string; schema: unknown }>;
  history: any[];             // L5 动态历史消息
}

/** 组装高缓存命中率的 LLM 请求体 */
function buildCacheFriendlyPayload(input: BuildContextInput) {
  // ★ 关键 1：工具列表按名字稳定排序！
  // `[...input.tools]` 先浅拷贝一份新数组再 `.sort()`，避免改动原数组（类比 Java 新建 ArrayList 再排序）
  const sortedTools = [...input.tools].sort((a, b) => a.name.localeCompare(b.name));

  // ★ 关键 2：把 Skills 压缩成极短目录索引（30 个 Skill 只占几百 Token）
  // `.map(...).join("\n")` 类比 Java Stream 的 `.map(...).collect(Collectors.joining("\n"))`
  const skillIndex = input.skills
    .map((s) => `- ${s.name}: ${s.description}`)
    .join("\n");

  // ★ 关键 3：只取日期 "2026-12-29"，绝对不放 "11:40:25" 秒级时间，否则每轮都会击穿 Prompt Cache！
  const todayDate = new Date().toISOString().slice(0, 10);

  // 严格按 L1 -> L3 -> L4 顺序拼接静态 System Prompt
  const systemPrompt = [
    // L1: 核心工作流铁律
    "你是一个严谨的编程 Agent。修改代码前必须先 read_file，修改后必须运行测试验证。",
    // L3: 项目规范 + Skills 懒加载目录
    input.agentsMd ? `## 项目规范 (AGENTS.md)\n${input.agentsMd}` : "",
    skillIndex ? `## 可用技能目录（按需读取对应 SKILL.md）\n${skillIndex}` : "",
    // L4: 会话级环境快照
    `## 运行环境\n目录: ${input.workspaceDir}\n分支: ${input.gitBranch}\n日期: ${todayDate}`,
  ]
    .filter(Boolean) // 过滤掉空字符串 ""（比如项目没有 AGENTS.md 时自动跳过）
    .join("\n\n");

  // 返回给大模型 API 的完整结构：静态系统前缀在前，动态历史在最后！
  return {
    tools: sortedTools, // L2：固定顺序工具定义
    messages: [
      { role: "system", content: systemPrompt },
      ...input.history, // `...` 数组展开，等价于 Java 的 `list.addAll(history)`
    ],
  };
}
```

---

## 四、深度原理 3：为什么 Coding Agent 普遍放弃传统向量 RAG，转向 Agentic Search？

| 维度 | 传统向量 RAG（切片 + 相似度召回） | Agentic Search（主动工具检索，OpenCode 方案） |
| :--- | :--- | :--- |
| **工作原理** | 提前把代码切块向量化，提问时算余弦相似度一次性塞进 Top-K | 零预构建索引！把 `glob`、`ripgrep`、`read_file`、`LSP` 交给 Agent 自己多轮精准查 |
| **代码完整性** | ❌ 固定字数切块经常把一个类/方法拦腰斩断，丢失上下调用链 | ✅ 精准定位后按行号读取完整方法/类定义，甚至顺着 LSP 查真实调用方 |
| **实时一致性** | ❌ AI 刚改完一行代码，向量索引就过期了，重建成本高 | ✅ 直接读磁盘最新真实文件，100% 零延迟一致 |
| **查询精度** | ❌ 搜“订单超时取消”可能召回一堆注释相似的废弃代码 | ✅ 精准正则搜类名/注解/枚举，不会漏、不张冠李戴 |
| **最适合场景** | 海量非结构化知识库（产品手册、客服 FAQ、制度 Wiki） | 强结构化、重精确依赖的场景（**代码库、日志排查、数据库 Schema**） |

> **一句话选型建议**：做企业文档客服问答，用 **RAG / 混合检索（BM25 + 向量）**；做研发、运维、数据分析类 Agent，首选 **Agentic Search（让 Agent 自己用精准工具查）**！

---

## 五、深度原理 4：上下文水位治理（两级瘦身 + 结构化 5 锚点摘要）

长任务跑到第 25 轮时，窗口必然逼近上限。工业级 Agent 按水位采用 **两级治理（类比 JVM Minor GC + Full GC）**：

### 第一级：Tool Output Pruning（类似 Minor GC —— 零成本清掉过时工具大日志）
* **思路**：保留最近 N 条新鲜消息原样不动；把**很久以前的大块旧工具输出**原地替换成一行占位符，**不调大模型、零费用**，瞬间腾出一半空间！

#### 核心代码 2：一级瘦身 —— 零成本清理旧工具大输出

```ts
interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
}

/**
 * 类似 JVM Minor GC：不修改数据库原记录，只在“发给 LLM 前的投影视图”里清理过时的超大工具输出
 *
 * @param messages   当前活跃历史消息
 * @param keepRecent 保护末尾多少条新鲜消息绝对不动（默认保护最近 6 条）
 * @param maxOldLen  超过多少字符的旧工具输出才值得清理（默认 400 字符）
 */
function pruneOldToolOutputs(
  messages: ChatMessage[],
  keepRecent = 6,
  maxOldLen = 400
): ChatMessage[] {
  // 计算保护区起点索引：索引 >= protectedFrom 的消息属于“最近刚发生的”，原样保留！
  const protectedFrom = Math.max(0, messages.length - keepRecent);

  // `.map((msg, index) => ...)` 遍历每条消息并生成新数组（不污染原数组）
  return messages.map((msg, index) => {
    const isOldToolResult = index < protectedFrom && msg.role === "tool";
    const isLarge = (msg.content?.length ?? 0) > maxOldLen;

    if (isOldToolResult && isLarge) {
      // 【TS 语法】`{ ...msg, content: "..." }` 浅拷贝 msg，只替换 content 字段
      // 注意：必须保留原来的 `role: "tool"` 和 `tool_call_id`，维持 1:1 协议配对！
      return {
        ...msg,
        content: `[已清理过时工具大输出，原长 ${msg.content!.length} 字符；如需查看请重新调用工具]`,
      };
    }

    return msg; // 其他消息原封不动保留
  });
}
```

### 第二级：Auto-Compaction（类似 Full GC —— 结构化 5 锚点交接备忘录）
* **触发时机**：做完一级 Pruning 后，估算总 Token 仍超过模型窗口的 **80%**。
* **核心深水区**：千万不能只让模型“随便总结一下”——必须用**强制 5 锚点模板**锁住关键信息，并且**旧消息留在数据库不删除，只把下次读取的游标移到 `Summary` 这条消息**！

#### 核心代码 3：二级瘦身 —— 80% 水位触发 5 锚点结构化压缩

```ts
/** 粗略估算消息列表 Token 数（工程常用快算：中文/英文混合约按 3 字符 ≈ 1 Token） */
function estimateTokens(messages: ChatMessage[]): number {
  // `.reduce(...)` 累加器，类比 Java Stream 的 `.mapToInt(...).sum()`
  const totalChars = messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
  return Math.ceil(totalChars / 3);
}

/** 工业级 5 锚点压缩提示词：防止摘要把关键路径和排雷教训搞丢！ */
const COMPACTION_PROMPT = `
请将以上对话历史浓缩为一份【结构化工作交接备忘录】，严格包含以下 5 节：
1. 【原始目标与禁令】用户最终要完成什么？明确禁止做什么？
2. 【已修改与关键文件】列出精准文件路径与核心改动点
3. 【排雷与失败教训】已经验证行不通的方案/报错原因（防止后续重复踩坑！）
4. 【当前未完成项】还剩哪些步骤没做完
5. 【明确的下一步】下一轮应该立刻执行什么操作
`.trim();

/**
 * 类似 JVM Full GC：先做一级 Pruning，若仍超 80% 水位，触发大模型生成交接备忘录
 */
async function prepareContextWithCompaction(
  activeMessages: ChatMessage[],
  contextLimit = 128_000,
  summarizeByLLM: (msgs: ChatMessage[]) => Promise<string>, // 回调函数，类比 Java Function<List, String>
  saveSummaryBoundary: (summaryText: string) => Promise<void> // 把摘要作为新分界线落库（不删旧记录！）
): Promise<ChatMessage[]> {
  // 第 1 步：先跑零成本的一级 Pruning（Minor GC）
  const pruned = pruneOldToolOutputs(activeMessages);

  // 第 2 步：检查水位是否超过 80% 警戒线
  const threshold = Math.floor(contextLimit * 0.8);
  if (estimateTokens(pruned) < threshold) {
    return pruned; // 水位安全，直接轻装发给大模型 ✅
  }

  // 第 3 步：水位告急！触发二级 Auto-Compaction（Full GC）
  const summaryText = await summarizeByLLM([
    ...pruned,
    { role: "user", content: COMPACTION_PROMPT },
  ]);

  // 第 4 步：把摘要存入数据库并打上“压缩分界线”标记（旧聊天记录留在 DB 供人翻看，永不 DELETE！）
  await saveSummaryBoundary(summaryText);

  // 第 5 步：下次发给 LLM 时，就以这份 2K Token 的清醒备忘录作为全新起点！
  return [
    {
      role: "user",
      content: `[上下文已自动压缩 · 历史交接备忘录]\n${summaryText}`,
    },
  ];
}
```

---

## 六、本专题核心沉淀（Java 开发者直接带走的 4 条设计准则）

1. **先控信噪比，再谈大窗口**：时刻警惕 `Lost in the Middle`，用代码把旧日志清理掉，不要往中间硬塞垃圾。
2. **静态前置守住 Prompt Caching**：工具排序稳定 + 日期只到天（不放秒）+ Skills 只放目录索引，直接省下 70%~90% Token 账单。
3. **代码和结构化排查别迷信向量 RAG**：把精准检索工具（`grep` / SQL / LSP）交给 Agent 主动查，准确率远高于语义切片。
4. **两级瘦身 + 5 锚点摘要**：先零成本 `pruneOldToolOutputs`（保持 `tool_call_id` 配对不断裂），超 80% 水位再生成 5 锚点结构化交接文档并移动读取游标。

---

> **下一专题预告**：[专题 3：面向 AI 的工具设计学（ACI）与 MCP / Skills 扩展原理](./03-tool-design-and-mcp.md) —— 沿着主循环的 **[阶段 4：工具调度执行]** 深挖：为什么给 AI 设计工具接口和给人写 REST API 完全相反？工具超过 30 个为什么智商暴跌？MCP 和 Skills 怎么从架构上破局（同样配完整带注释核心代码）！
