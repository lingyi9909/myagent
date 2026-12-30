# 专题 3：面向 AI 的工具设计学（ACI）+ MCP + Skills 扩展架构（含核心代码）

> **挂载在主循环的位置**：**[阶段 4：工具调度执行]** + **[阶段 1：工具清单与 Skills 目录注入]**。
> **核心真相**：Anthropic 在总结顶级 Coding Agent 经验时提出了一个核心概念——**ACI（Agent-Computer Interface，面向大模型的接口设计）**。花在打磨工具描述和返回值格式上的精力，往往比反复调教 Prompt 回报高 5 倍！

---

## 一、深度原理 1：给 AI 设计工具，为什么和给人类写 REST API 完全相反？

Java 后端习惯写“大而全、多层嵌套、返回完整 JSON”的 REST API；但大模型是**按 Token 思考的概率预测器**，把 REST API 直接照搬成 Tool，AI 立刻开始疯狂出错：

| 维度 | 人类 REST API 习惯（❌ AI 踩坑） | 面向 AI 的 ACI 工具设计（✅ OpenCode 实战准则） |
| :--- | :--- | :--- |
| **入参结构** | 3 层嵌套 DTO、15 个可选字段 | **极简扁平**、尽量用枚举 `enum`、每个字段写清示例 |
| **文件读取** | 一次性返回整个 3000 行文件 | **带行号**（`00012\| ...`）+ `offset/limit` 分页 + 超长自动截断 |
| **代码修改** | 让模型把整个文件重新吐一遍 | **精确 Patch / `oldString -> newString` 唯一替换** + `read-before-edit` 防盲改 |
| **异常处理** | 抛 `500 Internal Server Error` 或 80 行 Java 堆栈 | **报错即提示词（Error-as-Prompt）**：直接告诉 AI “为什么错 + 下一步该怎么修”！ |

### 核心代码 1：工业级工具执行包装器（带输出截断 + “报错即提示词”引导）

```ts
// 【TS 语法】interface 描述工具执行返回体，等价于 Java Record
interface ToolOutput {
  ok: boolean;
  content: string; // 最终喂回给大模型的观测文本（Observation）
}

// 防止一条 `cat huge.log` 吐出 20 万字符直接打爆上下文窗口
const MAX_TOOL_OUTPUT_CHARS = 8_000;

/**
 * 1) 输出安全截断器：保留头部 + 尾部（报错信息往往在日志最末尾！），中间折叠
 */
function truncateForLLM(rawOutput: string): string {
  if (rawOutput.length <= MAX_TOOL_OUTPUT_CHARS) return rawOutput;

  const headSize = 4_000;
  const tailSize = 3_500;
  // `.slice(0, headSize)` 类比 Java `.substring(0, headSize)`
  // `.slice(-tailSize)` 负数索引表示“从末尾倒数截取”，非常实用！
  const omitted = rawOutput.length - headSize - tailSize;
  return [
    rawOutput.slice(0, headSize),
    `\n... [已折叠中间 ${omitted} 字符以保护上下文；如需查看请用 grep 或分页读取] ...\n`,
    rawOutput.slice(-tailSize),
  ].join("");
}

/**
 * 2) “报错即提示词”示范：把冷冰冰的底层异常，翻译成能立刻引导大模型自愈的指令！
 */
function formatActionableError(toolName: string, err: unknown): ToolOutput {
  const msg = err instanceof Error ? err.message : String(err);

  // 针对不同错误给出“下一步操作建议”，大幅降低 AI 陷入死循环的概率！
  let hint = "请检查参数是否符合工具 Schema 后重试。";
  if (msg.includes("ENOENT")) {
    hint = "文件不存在！请先调用 list_files 或 glob 确认真实文件路径，禁止凭记忆猜测。";
  } else if (msg.includes("not unique")) {
    hint = "oldString 在文件中匹配到多处！请在 oldString 中多带入前后 3~5 行上下文确保唯一。";
  } else if (msg.includes("read-before-edit")) {
    hint = "你尚未读取该文件的最新内容！请先调用 read_file 查看后再编辑。";
  }

  return {
    ok: false,
    content: `[工具 ${toolName} 执行失败]\n原因: ${msg}\n建议下一步: ${hint}`,
  };
}
```

---

## 二、深度原理 2：工具数量诅咒（Tool Overload）—— 为什么塞 50 个工具反而变傻？

很多人做企业 Agent 时，恨不得把公司 60 个微服务接口全注册成 Tool 塞给大模型，结果准确率暴跌：
1. **Token 税极高**：50 个工具的 JSON Schema 开机就吃掉 **15K~25K Token**，还没聊天钱包先瘪了。
2. **选择困难与参数串台**：同时存在 `search_file`、`find_code`、`grep_text`、`query_repo` 四个相似工具，模型经常选错工具或把 A 的参数填进 B。
3. **破坏前缀缓存**：如果每轮动态增删工具，Prompt Cache 反复失效。

**现代 Agent（含 OpenCode）的 3 大破局架构**：
* **角色白名单裁剪**：`plan` / `explore` 只给 4 个只读工具，绝不给写工具和无关插件。
* **MCP 标准化外接 + 命名空间隔离**：外部系统按需插拔。
* **Skills 两层懒加载**：把几十套复杂流程从“常驻工具/Prompt”剥离成“按需翻阅的手册”。

---

## 三、深度原理 3：MCP（Model Context Protocol）—— AI 世界的「JDBC 适配器」

### 1. 完整架构与通信流

```text
  Agent 主循环（MCP Client）                        外部 MCP Server（独立进程或远程服务）
          │                                                       │
          │  传输层：本地走 stdio 管道 / 远端走 Streamable HTTP     │
          │                                                       │
          │ ──[启动阶段：服务发现]──► JSON-RPC: `tools/list`       │
          │ ◄── 返回远程工具列表 (name + description + JSON Schema) │
          │     ★ 加上命名空间前缀: `github__create_pr` 防重名冲突  │
          │     ★ 用 Adapter 包装成普通 AgentTool 注册进工具池      │
          │                                                       │
          │ ──[运行阶段：工具调用]──► JSON-RPC: `tools/call`       │
          │ ◄── 返回结构化观测文本（经截断 + 权限管控后喂回 LLM）    │
```

### 2. MCP 的 3 大核心原语 + 3 个生产必踩坑
* **3 大原语**：
  1. **`Tools`**（最常用）：模型可主动调用的动作（查库、提 PR、发消息）。
  2. **`Resources`**：只读上下文数据源（如表结构 DDL、日志流 URI）。
  3. **`Prompts`**：MCP Server 预置的领域指令模板。
* **3 个生产级细节（Java 架构师必看）**：
  1. **命名空间隔离**：同时接入 `github` 和 `gitlab` 两个 MCP Server，它们都有 `list_issues` 工具！必须统一加前缀 `github__list_issues`、`gitlab__list_issues`。
  2. **权限隔离**：外部 MCP 工具不可盲目信任，OpenCode 默认允许对特定 MCP Server 统一配置 `ask`（每次调用前弹窗审批）或细粒度规则。
  3. **进程生命周期与超时熔断**：本地 `stdio` MCP 子进程挂了要能检测并自动重启；远程 HTTP MCP 必须设调用超时，绝不能让一个慢接口卡死整个 Agent Loop。

### 核心代码 2：MCP 客户端适配注册器（经典 Java Adapter 模式）

```ts
/** 模拟 MCP 协议客户端接口（类比 Java 的 JDBC Connection） */
interface McpClient {
  listTools(): Promise<Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>>;
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
}

/** Agent 内部统一工具接口（大模型眼里，本地工具和 MCP 工具长得 100% 一样！） */
interface UnifiedTool {
  id: string;
  description: string;
  schema: Record<string, unknown>;
  source: "builtin" | "mcp"; // 标记来源，方便权限系统给外部 MCP 工具加严管控
  execute: (args: Record<string, unknown>) => Promise<string>;
}

/**
 * 把任意外部 MCP Server 暴露的远程工具，通过适配器模式注册进 Agent 统一工具池
 */
async function registerMcpServerTools(
  serverName: string,                // 例如 "github" 或 "postgres"
  client: McpClient,
  registry: Map<string, UnifiedTool> // 类比 Java Map<String, AgentTool>
): Promise<void> {
  // 1) 服务发现：拉取该 MCP Server 提供的所有工具说明书
  const remoteTools = await client.listTools();

  for (const rt of remoteTools) {
    // ★ 关键：加命名空间前缀（如 "github__list_issues"），彻底杜绝多 Server 重名冲突！
    const namespacedId = `${serverName}__${rt.name}`;

    // 2) Adapter 适配器包装：统一接口，内部把执行透明转发为远程 JSON-RPC `tools/call`
    registry.set(namespacedId, {
      id: namespacedId,
      description: `[MCP:${serverName}] ${rt.description}`,
      schema: rt.inputSchema,
      source: "mcp",
      execute: async (args) => {
        // 生产环境这里还会包一层超时熔断 + truncateForLLM 输出截断
        const rawResult = await client.callTool(rt.name, args);
        return truncateForLLM(rawResult);
      },
    });
  }
}
```

---

## 四、深度原理 4：Skills（`SKILL.md`）—— 团队知识与 SOP 的「两层懒加载」

很多同学分不清 **`AGENTS.md`**、**`MCP`**、**`Skills`** 三者的边界，一张表彻底讲透：

| 机制 | Java 架构类比 | 加载时机 | 放什么最合适？ |
| :--- | :--- | :--- | :--- |
| **`AGENTS.md`** | Spring Eager 单例 | 开机**全量常驻** L3 | 全局通用铁律（构建命令、代码风格、目录说明，尽量短小！） |
| **`Skills (SKILL.md)`** | Spring **`@Lazy` 懒加载** | 开机只放**一句话目录**，命中后才读全文 | 几十套垂直场景 SOP（数据库迁移规范、发版流程、性能排查手册） |
| **`MCP`** | **JDBC / RPC 适配器** | 独立进程/远端服务 | 外部系统连接与执行能力（查 MySQL、操作 GitHub/Jira/飞书） |

### 核心代码 3：Skills 两层懒加载扫描器（开机只读 YAML 头部，命中再读全文）

```ts
interface SkillMeta {
  name: string;
  description: string; // 一句话触发说明（放进 System Prompt 目录）
  filePath: string;    // SKILL.md 真实路径（真正命中时再去读全文！）
}

/**
 * 极简解析 `SKILL.md` 顶部的 YAML Frontmatter（只提取 name 和 description，忽略几千字正文！）
 *
 * SKILL.md 文件格式示例：
 *   ---
 *   name: java-sql-migration
 *   description: 当需要修改 MySQL 表结构或编写 Flyway 迁移脚本时使用
 *   ---
 *   # 详细操作步骤（几千字正文，平时绝不加载进上下文！）
 */
function parseSkillHeaderOnly(filePath: string, rawMarkdown: string): SkillMeta | null {
  // 正则匹配文件开头 `--- ... ---` 之间的元信息块
  const match = rawMarkdown.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;

  const headerBlock = match[1];
  const name = headerBlock.match(/^name:\s*(.+)$/m)?.[1]?.trim();
  const description = headerBlock.match(/^description:\s*(.+)$/m)?.[1]?.trim();

  if (!name || !description) return null;
  return { name, description, filePath };
}

/**
 * 第 1 层（开机常驻）：把 30 个 Skill 压成极短的索引目录（仅消耗几百 Token）
 */
function buildSkillCatalogPrompt(skills: SkillMeta[]): string {
  const lines = skills.map((s) => `- ${s.name} (${s.filePath}): ${s.description}`);
  return [
    "## 可用技能库（按需加载）",
    "当用户任务匹配下方某个技能时，你必须先用 read_file 读取对应的 SKILL.md 全文，再严格按手册执行：",
    ...lines,
  ].join("\n");
}
```

---

## 五、本专题核心沉淀

1. **ACI 决定工具好不好用**：参数扁平、读带行号、改用唯一 Patch、超长保留头尾截断、**报错要写成下一步行动指引**。
2. **警惕工具数量诅咒**：工具不是越多越好，超过 20~30 个必须做角色白名单裁剪或按需路由。
3. **MCP 管“手和脚”（执行扩展）**：通过统一 Adapter + `server__tool` 命名空间 + 独立权限策略，把任意外部服务变成标准工具。
4. **Skills 管“专业手册”（知识懒加载）**：开机只加载头部元信息索引，命中场景再翻开 `SKILL.md` 全文，实现近乎无限的专业能力扩展且不撑爆上下文！

---

> **下一专题**：[专题 4：规划能力（Planning）与三层记忆架构](./04-planning-and-memory.md)
