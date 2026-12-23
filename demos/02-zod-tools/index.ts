/**
 * ============================================================================
 * Demo 2 - 模块 3：主程序入口（组装 Zod 工具系统 + 沙盒靶场 + Agent Loop）
 * ============================================================================
 *
 * 运行方式：
 *   1. Mock 模式（无需 API Key，亲自观察 read-before-edit 拦截 -> 读文件 -> 改代码 -> bash 验证全过程）：
 *        bun run demo2:mock
 *   2. 真实 LLM 模式（配置好 .env 后）：
 *        bun run demo2
 *   3. 自定义任务：
 *        bun run demo2 "请给 demos/02-zod-tools/.sandbox/calculator.ts 增加一个 subtract 函数并验证"
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Tool } from "./tool";
import { ALL_TOOLS, TOOL_MAP } from "./tools";

// ============================================================================
// 1. 初始化一个可反复重置的“沙盒靶场文件”
//    每次启动 Demo 2 都会重新生成一份带 Bug 的 calculator.ts，
//    这样你可以放心让 Agent 改文件、跑测试 100 遍，且不会弄脏 git 仓库（.sandbox 已加入 .gitignore）。
// ============================================================================

const SANDBOX_FILE_REL = "demos/02-zod-tools/.sandbox/calculator.ts";

function resetSandboxPlayground(workspaceRoot: string): void {
  const fullPath = resolve(workspaceRoot, SANDBOX_FILE_REL);
  // `{ recursive: true }` 类比 Java 的 `Files.createDirectories(path.getParent())`
  mkdirSync(dirname(fullPath), { recursive: true });

  // 故意埋了一个 Bug：multiply 把乘法 `*` 写成了加法 `+`！
  const buggyCode = `/**
 * 迷你计算器（Demo 2 沙盒靶场文件）
 * 任务：修复下面的 Bug，并运行 \`bun run ${SANDBOX_FILE_REL}\` 让断言全部通过。
 */

export function add(a: number, b: number): number {
  return a + b;
}

export function multiply(a: number, b: number): number {
  // BUG: 这里误写成了加法，导致 6 * 7 返回了 13 而不是 42！
  return a + b;
}

// 简单自测脚本
const sum = add(2, 3);
const product = multiply(6, 7);

if (sum !== 5) {
  console.error(\`❌ add(2, 3) 期望 5，实际得到 \${sum}\`);
  process.exit(1);
}

if (product !== 42) {
  console.error(\`❌ multiply(6, 7) 期望 42，实际得到 \${product}\`);
  process.exit(1);
}

console.log("✅ 所有测试通过！add(2, 3) = 5, multiply(6, 7) = 42");
`;

  writeFileSync(fullPath, buggyCode, "utf-8");
}

// ============================================================================
// 2. OpenAI 协议消息结构（与 Demo 1 一致）
// ============================================================================

type Role = "system" | "user" | "assistant" | "tool";

interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

interface Message {
  role: Role;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

// ============================================================================
// 3. LLM 调用层（这次工具 Schema 全部由 Zod 自动生成，告别手写！）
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
      "未配置 LLM_API_KEY！请复制 .env.example 为 .env 并填入 Key，或先运行 bun run demo2:mock 体验。"
    );
  }

  // ★ 对比 Demo 1：这里直接用 `ALL_TOOLS.map(Tool.toOpenAISchema)` 从 Zod 自动生成所有工具说明书！
  // 【TS 语法：方法引用简写】`ALL_TOOLS.map(Tool.toOpenAISchema)` 等价于 `ALL_TOOLS.map((t) => Tool.toOpenAISchema(t))`
  // 类比 Java 的方法引用 `.map(Tool::toOpenAISchema)`！
  const toolSchemas = ALL_TOOLS.map(Tool.toOpenAISchema);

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

/**
 * 仅用于 --mock 模式：完整演示 5 步真实 Coding Agent 闭环！
 *   Step 1: 故意在没读文件前直接调 edit_file -> 触发 read-before-edit 保护拦截！
 *   Step 2: 模型看到拦截报错后，老老实实调用 read_file 查看真实代码
 *   Step 3: 再次调用 edit_file，把 `return a + b;` 精确改成 `return a * b;`
 *   Step 4: 调用 bash 运行 `bun run ...calculator.ts` 验证测试通过
 *   Step 5: 输出最终修复报告
 */
function mockLLMResponse(messages: Message[]): Message {
  const toolCount = messages.filter((m) => m.role === "tool").length;

  if (toolCount === 0) {
    return {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_mock_1",
          type: "function",
          function: {
            name: "edit_file",
            arguments: JSON.stringify({
              path: SANDBOX_FILE_REL,
              oldString: "return a + b;",
              newString: "return a * b;",
            }),
          },
        },
      ],
    };
  }

  if (toolCount === 1) {
    return {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_mock_2",
          type: "function",
          function: {
            name: "read_file",
            arguments: JSON.stringify({ path: SANDBOX_FILE_REL }),
          },
        },
      ],
    };
  }

  if (toolCount === 2) {
    return {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_mock_3",
          type: "function",
          function: {
            name: "edit_file",
            arguments: JSON.stringify({
              path: SANDBOX_FILE_REL,
              // 注意：因为文件里 add() 和 multiply() 都有 `return a + b;`，
              // 这里必须带上函数定义上下文才能通过“唯一匹配护栏”！
              oldString:
                "export function multiply(a: number, b: number): number {\n  // BUG: 这里误写成了加法，导致 6 * 7 返回了 13 而不是 42！\n  return a + b;\n}",
              newString:
                "export function multiply(a: number, b: number): number {\n  return a * b;\n}",
            }),
          },
        },
      ],
    };
  }

  if (toolCount === 3) {
    return {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_mock_4",
          type: "function",
          function: {
            name: "bash",
            arguments: JSON.stringify({
              command: `bun run ${SANDBOX_FILE_REL}`,
            }),
          },
        },
      ],
    };
  }

  const lastToolOutput = messages[messages.length - 1]?.content ?? "";
  return {
    role: "assistant",
    content: `[Mock 总结] 已完成修复与验证：\n1. 初次盲改被 read-before-edit 拦截后，先读取了源码；\n2. 定位到 multiply() 误写成加法，用带上下文的精确替换修复为 a * b；\n3. 通过 bash 执行验证：\n${lastToolOutput}`,
  };
}

// ============================================================================
// 4. Agent 主循环（注入 Tool.Context 会话状态）
// ============================================================================

export namespace AgentLoop {
  const MAX_STEPS = 12;

  export async function run(userPrompt: string, useMock: boolean): Promise<void> {
    const workspaceRoot = process.cwd();

    // 初始化靶场文件，确保每次运行都从一个带 Bug 的干净状态开始
    resetSandboxPlayground(workspaceRoot);

    // ★ 对比 Demo 1：创建工具执行上下文（贯穿整轮会话，保存 readFiles 等状态）
    const toolCtx: Tool.Context = {
      workspaceRoot,
      readFiles: new Set<string>(), // 类比 Java: `new HashSet<String>()`
    };

    const messages: Message[] = [
      {
        role: "system",
        content: [
          "你是一个迷你编程助手（Mini-OpenCode Demo 2）。",
          "你拥有 list_files、read_file、edit_file、bash 四个工具。",
          "工作规范：修改文件前务必先 read_file，修改后务必用 bash 运行验证结果。",
        ].join("\n"),
      },
      {
        role: "user",
        content: userPrompt,
      },
    ];

    console.log(`\n🧪 沙盒靶场已重置: ${SANDBOX_FILE_REL}`);
    console.log(`👤 User: ${userPrompt}`);
    console.log(
      `⚙️  Mode: ${useMock ? "Mock LLM" : `Real LLM (${process.env.LLM_MODEL ?? "gpt-4o-mini"})`}\n`
    );

    for (let step = 1; step <= MAX_STEPS; step++) {
      console.log(`--- [Step ${step}] 请求 LLM (上下文共 ${messages.length} 条消息) ---`);

      const assistantMsg = await callLLM(messages, useMock);
      messages.push(assistantMsg);

      if (!assistantMsg.tool_calls || assistantMsg.tool_calls.length === 0) {
        console.log(`\n🤖 Assistant:\n${assistantMsg.content ?? "(空回复)"}\n`);
        return;
      }

      for (const toolCall of assistantMsg.tool_calls) {
        const { name, arguments: rawArgs } = toolCall.function;
        console.log(`🔧 LLM 请求调用工具: ${name}(${rawArgs})`);

        const tool = TOOL_MAP[name];
        // ★ 对比 Demo 1：不再在主循环里手写 JSON.parse 和 try/catch，
        // 统一交给 `Tool.run(...)` 完成「解析 -> Zod 校验 -> 执行 -> 错误兜底」！
        const result: Tool.Result = tool
          ? await Tool.run(tool, rawArgs, toolCtx)
          : { title: `未知工具 ${name}`, output: `错误：找不到名为 "${name}" 的工具` };

        const preview =
          result.output.length > 220 ? `${result.output.slice(0, 220)}...` : result.output;
        console.log(`📦 [${result.title}]\n${preview}\n`);

        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: result.output,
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
const promptArg = cliArgs
  .filter((a) => a !== "--mock")
  .join(" ")
  .trim();

const defaultPrompt = `请检查 ${SANDBOX_FILE_REL} 中的 Bug，用 edit_file 修复它，然后用 bash 运行 "bun run ${SANDBOX_FILE_REL}" 验证所有测试通过。`;

await AgentLoop.run(promptArg || defaultPrompt, useMock);
