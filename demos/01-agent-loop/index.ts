/**
 * Demo 1: 最小 Agent Loop（对应 OpenCode 的 src/session/prompt.ts 核心循环）
 *
 * 运行方式：
 *   1. Mock 模式（无需 API Key，先看循环怎么转）：bun run demo1:mock
 *   2. 真实 LLM 模式（配置好 .env 后）：        bun run demo1
 *   3. 自定义提问：                            bun run demo1 "帮我读一下 tsconfig.json 解释每个配置"
 */

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// ============================================================================
// 1. 数据结构定义（类比 Java 的 DTO / Record / Enum）
// ============================================================================

/** 字面量联合类型：类比 Java enum Role { SYSTEM, USER, ASSISTANT, TOOL } */
type Role = "system" | "user" | "assistant" | "tool";

/** 模型请求调用某个工具的指令 */
interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string; // 注意：LLM 返回的参数是 JSON 字符串，需要 JSON.parse
  };
}

/** 对话历史中的单条消息（OpenAI 兼容协议标准格式） */
interface Message {
  role: Role;
  content: string | null;
  tool_calls?: ToolCall[]; // ? 表示可选字段，类比 Java @Nullable
  tool_call_id?: string; // 当 role === "tool" 时，用于指明这是对哪个 tool_call 的回复
}

/** 工具定义：包含“给 LLM 看的说明书（schema）”和“本地执行的逻辑（execute）” */
interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema，类比 Map<String, Object>
  execute: (args: Record<string, unknown>) => Promise<string>;
}

// ============================================================================
// 2. 定义 2 个最小工具（对应 OpenCode 的 src/tool/）
//    Record<string, ToolDefinition> 等价于 Java 的 Map<String, ToolDefinition>
// ============================================================================

const WORKSPACE_ROOT = process.cwd();

/** 简单路径安全校验：防止模型越权读取项目目录外的文件 */
function safePath(targetPath: string): string {
  const fullPath = resolve(WORKSPACE_ROOT, targetPath);
  if (!fullPath.startsWith(WORKSPACE_ROOT)) {
    throw new Error(`拒绝访问工作区外的路径: ${targetPath}`);
  }
  return fullPath;
}

const tools: Record<string, ToolDefinition> = {
  list_files: {
    name: "list_files",
    description: "列出指定目录下的所有文件和子目录",
    parameters: {
      type: "object",
      properties: {
        dir: { type: "string", description: "相对路径，例如 '.' 或 'demos'" },
      },
      required: ["dir"],
    },
    execute: async (args) => {
      const dir = String(args.dir ?? ".");
      const entries = readdirSync(safePath(dir), { withFileTypes: true });
      return entries
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
        .join("\n");
    },
  },

  read_file: {
    name: "read_file",
    description: "读取指定文本文件的完整内容",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "文件相对路径，例如 'package.json'" },
      },
      required: ["path"],
    },
    execute: async (args) => {
      const filePath = String(args.path ?? "");
      return readFileSync(safePath(filePath), "utf-8");
    },
  },
};

// ============================================================================
// 3. LLM 调用层（对应 OpenCode 的 src/session/llm.ts + src/provider/）
//    Demo 1 故意用原生 fetch，不引入任何黑盒 SDK，让你直接看清底层 HTTP 协议
// ============================================================================

async function callLLM(messages: Message[], useMock: boolean): Promise<Message> {
  if (useMock) {
    return mockLLMResponse(messages);
  }

  const baseUrl = (process.env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
  const apiKey = process.env.LLM_API_KEY;
  const model = process.env.LLM_MODEL ?? "gpt-4o-mini";

  if (!apiKey || apiKey === "your-api-key-here") {
    throw new Error(
      "未配置 LLM_API_KEY！请复制 .env.example 为 .env 并填入 Key，或先运行 bun run demo1:mock 体验。"
    );
  }

  // 把本地 tools 转成 OpenAI 协议要求的 tools 数组
  const toolSchemas = Object.values(tools).map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      tools: toolSchemas,
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`LLM 请求失败 (${response.status}): ${errText}`);
  }

  const data = (await response.json()) as {
    choices: Array<{ message: Message }>;
  };
  return data.choices[0].message;
}

/** 仅用于 --mock 模式：模拟真实大模型“先列目录 -> 再读文件 -> 最后总结”的三轮决策 */
function mockLLMResponse(messages: Message[]): Message {
  const toolMessageCount = messages.filter((m) => m.role === "tool").length;

  if (toolMessageCount === 0) {
    return {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_mock_1",
          type: "function",
          function: { name: "list_files", arguments: JSON.stringify({ dir: "." }) },
        },
      ],
    };
  }

  if (toolMessageCount === 1) {
    return {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_mock_2",
          type: "function",
          function: { name: "read_file", arguments: JSON.stringify({ path: "package.json" }) },
        },
      ],
    };
  }

  const lastToolOutput = messages[messages.length - 1]?.content ?? "";
  return {
    role: "assistant",
    content: `[Mock 总结] 我已通过两轮工具调用检查了项目。\n读到的 package.json 内容如下：\n${lastToolOutput}`,
  };
}

// ============================================================================
// 4. Agent 核心循环（OpenCode 风格的 namespace，类比 Java 静态服务类）
// ============================================================================

export namespace AgentLoop {
  const MAX_STEPS = 10; // 防止模型陷入死循环的安全上限

  export async function run(userPrompt: string, useMock: boolean): Promise<void> {
    // 整个 Agent 的“短期记忆”就是一个不断追加的 Message 数组
    const messages: Message[] = [
      {
        role: "system",
        content:
          "你是一个迷你编程助手（Mini-OpenCode）。你可以调用工具查看本地文件，基于真实读取到的内容简洁回答用户问题。",
      },
      {
        role: "user",
        content: userPrompt,
      },
    ];

    console.log(`\n👤 User: ${userPrompt}`);
    console.log(`⚙️  Mode: ${useMock ? "Mock LLM" : `Real LLM (${process.env.LLM_MODEL ?? "gpt-4o-mini"})`}\n`);

    // ★★★ 这就是几乎所有 Coding Agent 的心脏：一个 while / for 循环 ★★★
    for (let step = 1; step <= MAX_STEPS; step++) {
      console.log(`--- [Step ${step}] 请求 LLM (当前上下文共 ${messages.length} 条消息) ---`);

      const assistantMsg = await callLLM(messages, useMock);
      // 1) 把模型这一轮的回复（可能是文本，也可能包含 tool_calls）追加进历史
      messages.push(assistantMsg);

      // 2) 判断终止条件：如果模型没有要求调用任何工具，说明任务完成，退出循环！
      if (!assistantMsg.tool_calls || assistantMsg.tool_calls.length === 0) {
        console.log(`\n🤖 Assistant:\n${assistantMsg.content ?? "(空回复)"}\n`);
        return;
      }

      // 3) 否则，依次执行模型要求的工具，并把结果作为 role="tool" 喂回上下文
      for (const toolCall of assistantMsg.tool_calls) {
        const { name, arguments: rawArgs } = toolCall.function;
        console.log(`🔧 LLM 请求调用工具: ${name}(${rawArgs})`);

        let toolResult: string;
        try {
          const tool = tools[name];
          if (!tool) {
            throw new Error(`未知工具: ${name}`);
          }
          const parsedArgs = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
          toolResult = await tool.execute(parsedArgs);
        } catch (err) {
          // 关键技巧：工具报错不要直接让整个程序崩溃，而是把错误信息喂回给 LLM，让它自己纠正！
          toolResult = `工具执行出错: ${err instanceof Error ? err.message : String(err)}`;
        }

        const preview = toolResult.length > 120 ? `${toolResult.slice(0, 120)}...` : toolResult;
        console.log(`📦 工具返回结果:\n${preview}\n`);

        // 4) 把工具执行结果追加进 messages，下一轮 for 循环会连同它一起发给 LLM
        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: toolResult,
        });
      }
    }

    console.log(`⚠️ 达到最大步数限制 (${MAX_STEPS})，强制终止循环。`);
  }
}

// ============================================================================
// 5. CLI 入口
// ============================================================================

const cliArgs = process.argv.slice(2);
const useMock = cliArgs.includes("--mock");
const promptArg = cliArgs.filter((a) => a !== "--mock").join(" ").trim();
const defaultPrompt = "请帮我看看当前目录有哪些文件，读取 package.json，告诉我这个项目叫什么名字、有哪些启动命令。";

await AgentLoop.run(promptArg || defaultPrompt, useMock);
