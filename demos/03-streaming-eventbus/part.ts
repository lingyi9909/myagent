/**
 * ============================================================================
 * Demo 3 - 模块 1：Session -> Message -> Part 分层数据模型
 * 对应 OpenCode 源码：packages/opencode/src/session/message-v2.ts & database/
 * ============================================================================
 *
 * 【为什么 OpenCode 不直接把一条消息存成一个 String？】
 * 在 Demo 1 / Demo 2 里，一条 assistant 回复只有一个 `content: string`。
 * 但真实 Coding Agent 的一轮回复里，往往同时包含多种不同性质的内容片段：
 *   1. ReasoningPart：模型的内心思考过程（如 DeepSeek-R1 / Claude Thinking）
 *   2. TextPart：给用户看的流式自然语言文本
 *   3. ToolPart：工具调用的完整生命周期（pending -> running -> completed / error）
 *
 * 所以 OpenCode 设计了三层模型：
 *   Session（一次会话） -> 多个 Message（用户/助手消息） -> 多个 Part（结构化内容片段）
 * 这样无论是存进 SQLite、做断点恢复、还是给前端 TUI/Web 渲染折叠卡片，都非常干净！
 */

// ============================================================================
// 1. 定义 3 种 Part（判别联合类型 Discriminated Union）
// ============================================================================

/** 所有 Part 共享的公共字段（类比 Java 的抽象基类 BasePart） */
interface PartBase {
  id: string;
  sessionID: string;
  messageID: string;
}

/**
 * 文本片段：流式输出时，每收到一个新 token 就不断往 `text` 后面拼接
 *
 * 【TS 语法：`interface A extends B`】
 * 和 Java 接口继承完全一样！TextPart 自动拥有 id / sessionID / messageID。
 */
export interface TextPart extends PartBase {
  type: "text"; // 判别标签（Discriminator）：用来在 switch 中区分具体是哪种 Part
  text: string;
}

/** 思考过程片段（如 DeepSeek-R1 的 reasoning_content） */
export interface ReasoningPart extends PartBase {
  type: "reasoning";
  text: string;
}

/**
 * 工具调用片段的 4 种生命周期状态（嵌套的判别联合类型！）
 *
 * 【Java 视角类比】
 * 类似 Java 17+ 的 `sealed interface ToolState permits Pending, Running, Completed, Failed`：
 * 每种状态下携带的字段完全精确——比如只有 `completed` 才有 `output`，只有 `error` 才有 `error` 信息，
 * 编译期就杜绝了“状态是 pending 却误读 output 导致空指针”的问题！
 */
export type ToolState =
  | { status: "pending"; input: string }
  | { status: "running"; input: string; startedAt: number }
  | { status: "completed"; input: string; title: string; output: string; durationMs: number }
  | { status: "error"; input: string; error: string; durationMs: number };

/** 工具调用片段 */
export interface ToolPart extends PartBase {
  type: "tool";
  callID: string;
  tool: string;
  state: ToolState;
}

/**
 * 【TS 语法：判别联合类型（Discriminated Union）】
 * 把 3 个拥有共同判别字段 `type` 的接口用 `|` 联合起来。
 * 类比 Java 17+ 的 `sealed interface Part permits TextPart, ReasoningPart, ToolPart`。
 */
export type Part = TextPart | ReasoningPart | ToolPart;

// ============================================================================
// 2. Message 与 Session 结构
// ============================================================================

export interface SessionMessage {
  id: string;
  sessionID: string;
  role: "user" | "assistant";
  createdAt: number;
  parts: Part[];
}

export interface Session {
  id: string;
  title: string;
  createdAt: number;
  messages: SessionMessage[];
}

// ============================================================================
// 3. 演示 TS 的「详尽性检查（Exhaustiveness Check）」
// ============================================================================

/**
 * 把任意一个 Part 格式化为简短的调试摘要字符串
 *
 * 【TS 语法：`never` 类型 + 编译期穷举检查】
 * 在 `switch (part.type)` 中处理完 "text" / "reasoning" / "tool" 后，
 * `default` 分支里 `part` 的类型会被 TS 自动收窄为 `never`（表示“理论上永远不可能走到这里”）。
 *
 * 妙处在于：如果以后有人新增了第 4 种 `ImagePart` 却忘了在这里补 `case "image":`，
 * `const _exhaustive: never = part;` 会**立刻在编译期报红**！
 * 这比 Java 运行时才抛 `IllegalStateException` 安全得多。
 */
export function summarizePart(part: Part): string {
  switch (part.type) {
    case "reasoning":
      return `[Reasoning] (${part.text.length} 字符)`;
    case "text":
      return `[Text] "${part.text.replace(/\s+/g, " ").slice(0, 60)}${part.text.length > 60 ? "..." : ""}"`;
    case "tool":
      return `[Tool:${part.tool}] status=${part.state.status}`;
    default: {
      const _exhaustive: never = part;
      return String(_exhaustive);
    }
  }
}

/** 生成简短递增 ID 的工具函数（真实 OpenCode 使用 ULID 按时间有序排序） */
let idSeq = 0;
export function nextId(prefix: string): string {
  idSeq += 1;
  // `.padStart(4, "0")` 把 "1" 补零成 "0001"，类比 Java 的 `String.format("%s_%04d", prefix, idSeq)`
  return `${prefix}_${String(idSeq).padStart(4, "0")}`;
}
