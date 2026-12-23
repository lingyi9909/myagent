/**
 * ============================================================================
 * Demo 3 - 模块 3：流式 LLM 协议解析器（SSE + 异步生成器 async function*）
 * 对应 OpenCode 源码：packages/opencode/src/session/llm.ts
 * ============================================================================
 *
 * 【本文件重点学习 2 个 TS 核心流式概念】
 * 1. `async function*`（异步生成器）与 `yield`：
 *    普通 async 函数只能 `return` 一次；
 *    而带星号 `*` 的 `async function*` 可以像水龙头一样，通过 `yield` 源源不断地“吐出”一个个事件块！
 *    调用方用 `for await (const event of streamLLM(...))` 逐块消费。
 *    （类比 Java Project Reactor 的 `Flux<StreamEvent>`，但原生语法极其简洁！）
 *
 * 2. OpenAI SSE (`stream: true`) 底层协议长什么样？
 *    服务器响应头是 `Content-Type: text/event-stream`，每条数据长这样：
 *      data: {"choices":[{"delta":{"content":"你"}}]}
 *      data: {"choices":[{"delta":{"content":"好"}}]}
 *      data: [DONE]
 *    注意！在流式模式下，连 `tool_calls` 也是**被切碎成一小段一小段 JSON 字符串**发过来的，
 *    我们必须在本地按 `index` 把碎片拼接完整，最后在流结束时统一产出完整的 `tool-call` 事件！
 */

// 【TS 语法：`import type`】
// 告诉编译器：我只需要 `Tool` 的类型定义（编译期检查用），运行时不需要加载任何 JS 代码。
import type { Tool } from "../02-zod-tools/tool";
import { Tool as ToolHelper } from "../02-zod-tools/tool";

// ============================================================================
// 1. 定义统一的流式事件协议（抹平真实 SSE 与 Mock 的差异）
// ============================================================================

export type StreamEvent =
  | { type: "reasoning-delta"; delta: string }
  | { type: "text-delta"; delta: string }
  | { type: "tool-call"; id: string; name: string; arguments: string }
  | { type: "finish" };

/** 发给 OpenAI 协议的消息结构 */
export interface WireMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

// ============================================================================
// 2. 真实 SSE 流式调用（支持增量文本、思考过程、碎片化 tool_calls 拼接）
// ============================================================================

/**
 * 流式请求 LLM，返回一个异步生成器 `AsyncGenerator<StreamEvent>`
 * 调用方只需要：`for await (const ev of streamLLM(messages, tools, useMock)) { ... }`
 */
export async function* streamLLM(
  messages: WireMessage[],
  tools: Tool.Info[],
  useMock: boolean
): AsyncGenerator<StreamEvent> {
  if (useMock) {
    // 【TS 语法：`yield*`】
    // 把另一个异步生成器吐出的所有事件“原封不动地透传”出去，类比 Reactor 的 `Flux.concatWith`
    yield* mockStreamLLM(messages);
    return;
  }

  const baseUrl = (process.env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
  const apiKey = process.env.LLM_API_KEY;
  const model = process.env.LLM_MODEL ?? "gpt-4o-mini";

  if (!apiKey || apiKey === "your-api-key-here") {
    throw new Error(
      "未配置 LLM_API_KEY！请复制 .env.example 为 .env 并填入 Key，或先运行 bun run demo3:mock 体验。"
    );
  }

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      tools: tools.map(ToolHelper.toOpenAISchema),
      stream: true, // ★ 关键参数：开启 SSE 流式吐字模式！
    }),
  });

  if (!response.ok || !response.body) {
    const errText = await response.text();
    throw new Error(`LLM 流式请求失败 (${response.status}): ${errText}`);
  }

  // 读取底层 HTTP 字节流（类比 Java 的 `InputStream` + `BufferedReader`）
  const reader = response.body.getReader();
  // `TextDecoder` 负责把二进制 Uint8Array 字节流按 UTF-8 解码成字符串（注意 `{ stream: true }` 防止多字节汉字被截断乱码！）
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  // 用于拼接被切碎的流式 tool_calls：key 是 OpenAI 返回的 chunk index（0, 1, 2...）
  const pendingTools = new Map<number, { id: string; name: string; arguments: string }>();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    // SSE 协议按换行符 `\n` 分隔每一行，但一次网络包可能包含半行或多行，所以保留最后一段不完整内容在 buffer 里
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith("data:")) continue;

      const payload = line.slice("data:".length).trim();
      if (payload === "[DONE]") {
        break;
      }

      // 解析这一帧 SSE JSON
      let chunk: {
        choices?: Array<{
          delta?: {
            content?: string | null;
            reasoning_content?: string | null; // DeepSeek / 兼容思考模型字段
            reasoning?: string | null; // 部分网关使用的思考字段名
            tool_calls?: Array<{
              index: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };

      try {
        chunk = JSON.parse(payload);
      } catch {
        continue; // 忽略非 JSON 心跳帧
      }

      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;

      // 1) 思考过程增量（如 DeepSeek-R1）
      const reasoningDelta = delta.reasoning_content ?? delta.reasoning;
      if (reasoningDelta) {
        yield { type: "reasoning-delta", delta: reasoningDelta };
      }

      // 2) 普通回复文本增量
      if (delta.content) {
        yield { type: "text-delta", delta: delta.content };
      }

      // 3) 工具调用增量：先按 index 拼接碎片，等整个流收完后再一次性 emit
      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          const existing = pendingTools.get(tc.index) ?? { id: "", name: "", arguments: "" };
          if (tc.id) existing.id += tc.id;
          if (tc.function?.name) existing.name += tc.function.name;
          if (tc.function?.arguments) existing.arguments += tc.function.arguments;
          pendingTools.set(tc.index, existing);
        }
      }
    }
  }

  // 流结束后，把拼接完整的工具调用逐个 yield 出去
  for (const [, tc] of pendingTools) {
    yield {
      type: "tool-call",
      id: tc.id || `call_${Date.now()}`,
      name: tc.name,
      arguments: tc.arguments || "{}",
    };
  }

  yield { type: "finish" };
}

// ============================================================================
// 3. Mock 异步流生成器（让你无需 API Key 也能肉眼看到打字机流式吐字效果！）
// ============================================================================

/** 辅助休眠函数，类比 Java 的 `Thread.sleep(ms)`，但不阻塞线程 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function* mockStreamLLM(messages: WireMessage[]): AsyncGenerator<StreamEvent> {
  const toolCount = messages.filter((m) => m.role === "tool").length;

  // Step 1：先流式输出一段思考过程，再发起 read_file 工具调用
  if (toolCount === 0) {
    const thought = "用户想了解这个仓库的基本信息和依赖，我先调用 read_file 查看 package.json...";
    for (const ch of thought) {
      yield { type: "reasoning-delta", delta: ch };
      await sleep(18);
    }
    yield {
      type: "tool-call",
      id: "call_stream_1",
      name: "read_file",
      arguments: JSON.stringify({ path: "package.json" }),
    };
    yield { type: "finish" };
    return;
  }

  // Step 2：拿到文件内容后，先短暂思考，再像打字机一样逐字流式输出最终回复
  const thought2 = "已经拿到 package.json 的完整内容，整理一下项目名称、脚本命令和依赖后回答用户。";
  for (const ch of thought2) {
    yield { type: "reasoning-delta", delta: ch };
    await sleep(15);
  }

  const answer =
    "根据读取到的 package.json，这个项目名为 **myagent**（v0.1.0），是一个用 Bun + TypeScript 编写的 Mini-OpenCode 学习仓库。\n" +
    "- 已引入的核心依赖：zod (^4.6.7)\n" +
    "- 支持的启动命令：demo1 / demo2 / demo3（均提供对应的 :mock 离线体验模式）";

  // 每次吐 2~3 个字符，模拟真实大模型的 Token 流式吐字节奏
  for (let i = 0; i < answer.length; i += 2) {
    yield { type: "text-delta", delta: answer.slice(i, i + 2) };
    await sleep(22);
  }

  yield { type: "finish" };
}
