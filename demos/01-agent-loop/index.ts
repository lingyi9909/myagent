/**
 * ============================================================================
 * Demo 1: 最小 Agent Loop（对应 OpenCode 的 src/session/prompt.ts 核心循环）
 * ============================================================================
 *
 * 【写给 Java 开发者的阅读说明】
 * 本文件对每一处 TypeScript (TS) 特有语法都附带了 Java 等价类比注释。
 * TS 运行前会被 Bun 直接解析执行（不需要像 Java 那样先 javac 编译成 .class）。
 *
 * 运行方式：
 *   1. Mock 模式（无需 API Key，先看循环怎么转）：bun run demo1:mock
 *   2. 真实 LLM 模式（配置好 .env 后）：        bun run demo1
 *   3. 自定义提问：                            bun run demo1 "帮我读一下 tsconfig.json 解释每个配置"
 */

// ----------------------------------------------------------------------------
// 【TS 语法：模块导入 import】
// 类似 Java 的 `import static java.nio.file.Files.readString;`
// TS 中从文件或内置模块按名字导入函数/类型，用花括号 `{ ... }` 包裹。
// "node:fs" 和 "node:path" 是 Node.js 标准库（Bun 原生兼容），分别负责文件读写和路径拼接。
// ----------------------------------------------------------------------------
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// ============================================================================
// 1. 数据结构定义（类比 Java 的 Enum / Record / DTO）
// ============================================================================

/**
 * 【TS 语法：type 类型别名 + 字符串字面量联合类型】
 * `|` 表示“或者”。Role 的值只能是这 4 个字符串之一，编译器会在写错拼写时直接报错。
 * 类比 Java：enum Role { SYSTEM, USER, ASSISTANT, TOOL }
 */
type Role = "system" | "user" | "assistant" | "tool";

/**
 * 【TS 语法：interface 接口（用于描述 JSON 数据结构）】
 * 注意！和 Java 不同，TS 的 interface 最常用来当 DTO / Record，描述“一个 JSON 对象长什么样”，
 * 并且允许直接嵌套匿名对象类型（下面的 `function: { ... }`），不用像 Java 那样单独建内部类。
 */
interface ToolCall {
  id: string;
  type: "function"; // 字面量类型：规定这个字段的值必须是固定的字符串 "function"
  function: {
    name: string;
    arguments: string; // 注意：大模型返回的 arguments 是 JSON 字符串，执行前需要 JSON.parse 反序列化
  };
}

/**
 * 对话历史中的单条消息（OpenAI 兼容协议标准格式）
 *
 * 【TS 语法：严格空值 `| null` 与可选字段 `?`】
 * 1. TS 开启 strict 模式后，`string` 默认不能为 null；允许为 null 必须显式写 `string | null`。
 * 2. 字段名后面的 `?` 表示该字段可以不传（值为 undefined），类比 Java 的 `@Nullable`。
 * 3. `ToolCall[]` 表示数组，等价于 `Array<ToolCall>`，类比 Java 的 `List<ToolCall>`。
 */
interface Message {
  role: Role;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string; // 当 role === "tool" 时必填，用来指明这是对哪一个 tool_call.id 的回复
}

/**
 * 工具定义：包含“给 LLM 看的说明书（JSON Schema）”和“本地真正执行的逻辑（execute）”
 *
 * 【TS 语法：Record<K, V> 与函数类型】
 * 1. `Record<string, unknown>` 表示键为 string、值为任意类型的键值对对象，类比 Java `Map<String, Object>`。
 *    （`unknown` 是安全版的顶级类型，类似 Java 的 `Object`，使用前需要做类型转换或校验）
 * 2. `(args: ...) => Promise<string>` 是函数类型签名：输入 args，返回一个异步字符串结果。
 *    类比 Java 的 `Function<Map<String, Object>, CompletableFuture<String>>`。
 */
interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<string>;
}

// ============================================================================
// 2. 定义 2 个最小工具（对应 OpenCode 的 src/tool/）
// ============================================================================

/**
 * 【TS 语法：const vs let】
 * - `const` 类似 Java 的 `final`：变量引用不能被重新赋值（但对象/数组内部的元素仍可修改）。
 * - `let` 类似 Java 普通局部变量：允许重新赋值。
 * `process.cwd()` 获取当前进程工作目录，类比 Java 的 `System.getProperty("user.dir")`。
 */
const WORKSPACE_ROOT = process.cwd();

/**
 * 简单路径安全校验：防止模型通过 `../../etc/passwd` 越权读取项目目录外的文件
 *
 * 【TS 语法：普通函数声明 & 模板字符串】
 * - 参数与返回值类型写在冒号 `:` 后面：`function safePath(targetPath: string): string`
 * - 反引号 `` `...${变量}...` `` 是模板字符串，类比 Java 的 `String.format("...%s...", targetPath)`。
 */
function safePath(targetPath: string): string {
  const fullPath = resolve(WORKSPACE_ROOT, targetPath);
  if (!fullPath.startsWith(WORKSPACE_ROOT)) {
    throw new Error(`拒绝访问工作区外的路径: ${targetPath}`);
  }
  return fullPath;
}

/**
 * 工具注册表：用对象字面量直接初始化一个 Map（不需要像 Java 那样 `new HashMap<>()` 再逐个 `.put()`）
 */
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
    /**
     * 【TS 语法：async 箭头函数 `async (args) => { ... }`】
     * - `(args) => { ... }` 就是 Lambda 表达式，类比 Java 的 `args -> { ... }`。
     * - 加上 `async` 关键字后，函数返回值会自动包装成 `Promise<string>`（类比 `CompletableFuture<String>`）。
     */
    execute: async (args) => {
      // 【TS 语法：`??` 空值合并运算符】
      // 当左侧 `args.dir` 为 null 或 undefined 时，才使用右侧默认值 "."
      // 类比 Java：`Optional.ofNullable(args.get("dir")).orElse(".")`
      const dir = String(args.dir ?? ".");

      // 同步读取目录内容；`{ withFileTypes: true }` 让每个条目携带“是否是文件夹”的元信息
      const entries = readdirSync(safePath(dir), { withFileTypes: true });

      // 【TS 语法：数组链式操作 `.map(...).join(...)`】
      // 类比 Java：`entries.stream().map(e -> e.isDirectory() ? e.name + "/" : e.name).collect(Collectors.joining("\n"))`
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
      // 同步按 UTF-8 读取文件全部文本，类比 Java 的 `Files.readString(Path.of(...))`
      return readFileSync(safePath(filePath), "utf-8");
    },
  },
};

// ============================================================================
// 3. LLM 调用层（对应 OpenCode 的 src/session/llm.ts + src/provider/）
//    Demo 1 故意用原生 fetch，不引入任何黑盒 SDK，让你直接看清底层 HTTP JSON 协议
// ============================================================================

/**
 * 调用大模型接口（或 Mock 模拟器）
 *
 * 【TS 语法：async 函数 + await】
 * 标了 `async` 的函数体内可以使用 `await` 等待一个 Promise 完成：
 * 写法像同步代码一样直观，但底层是非阻塞事件循环（类似 Java 虚拟线程 / Kotlin 协程）。
 */
async function callLLM(messages: Message[], useMock: boolean): Promise<Message> {
  if (useMock) {
    return mockLLMResponse(messages);
  }

  // `process.env.XXX` 读取环境变量（Bun 会自动加载项目根目录的 `.env` 文件），类比 Java `System.getenv(...)`
  // `.replace(/\/$/, "")` 是正则替换：去掉 URL 末尾可能多余的斜杠 `/`
  const baseUrl = (process.env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
  const apiKey = process.env.LLM_API_KEY;
  const model = process.env.LLM_MODEL ?? "gpt-4o-mini";

  // 【TS 语法：真值判断 `!apiKey`】
  // 在 JS/TS 里，空字符串 ""、null、undefined 在 if 中都会被当成 false，所以 `!apiKey` 相当于 Java 的 StringUtils.isEmpty(apiKey)
  if (!apiKey || apiKey === "your-api-key-here") {
    throw new Error(
      "未配置 LLM_API_KEY！请复制 .env.example 为 .env 并填入 Key，或先运行 bun run demo1:mock 体验。"
    );
  }

  // 【TS 语法：`Object.values(...)` 与箭头函数直接返回对象 `=> ({ ... })`】
  // 1. `Object.values(tools)` 取出对象里所有的 value 组成数组，类比 Java 的 `tools.values()`。
  // 2. 注意 `=> ({ ... })` 外层的小括号！如果不加小括号，TS 会把 `{` 当成函数体的代码块，而不是“返回一个对象字面量”。
  const toolSchemas = Object.values(tools).map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  // `fetch` 是 Bun/现代 JS 内置的 HTTP 客户端，类比 Java 11+ 的 `HttpClient`
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    // 【TS 语法：对象属性简写】
    // `{ model, messages }` 等价于 `{ model: model, messages: messages }`（变量名和 key 同名时可简写）
    // `JSON.stringify(...)` 等价于 Java Jackson 的 `objectMapper.writeValueAsString(...)`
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

  // 【TS 语法：类型断言 `as ...`】
  // `response.json()` 返回的是未知类型，用 `as { ... }` 告诉编译器“我确定返回的 JSON 长这样”。
  // 类比 Java 的强转 `(ChatResponse) obj`（但注意：TS 的 `as` 只在编译期生效，运行时不会自动校验）。
  const data = (await response.json()) as {
    choices: Array<{ message: Message }>;
  };
  return data.choices[0].message;
}

/**
 * 仅用于 --mock 模式：模拟真实大模型“先列目录 -> 再读文件 -> 最后总结”的三轮决策
 */
function mockLLMResponse(messages: Message[]): Message {
  // `.filter(...)` 筛选出所有工具返回消息，类比 Java Stream 的 `.filter(m -> "tool".equals(m.role)).count()`
  // 注意：TS 比较相等永远推荐用严格相等 `===`（比较值且比较类型），不要用 `==`
  const toolMessageCount = messages.filter((m) => m.role === "tool").length;

  // 第 1 轮：还没有调用过工具 -> 模拟模型决定先调用 list_files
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

  // 第 2 轮：已经拿到目录列表 -> 模拟模型决定接着调用 read_file 读取 package.json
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

  // 第 3 轮：信息已齐备 -> 不再返回 tool_calls，直接返回最终自然语言回答
  // 【TS 语法：可选链 `?.`】
  // `messages[messages.length - 1]?.content`：如果数组最后一项不存在（undefined），直接返回 undefined 而不会报空指针异常！
  const lastToolOutput = messages[messages.length - 1]?.content ?? "";
  return {
    role: "assistant",
    content: `[Mock 总结] 我已通过两轮工具调用检查了项目。\n读到的 package.json 内容如下：\n${lastToolOutput}`,
  };
}

// ============================================================================
// 4. Agent 核心循环（OpenCode 标志性的 namespace 风格）
// ============================================================================

/**
 * 【TS 语法：`export namespace AgentLoop`】
 * - `export` 类似 Java 的 `public`，表示外部文件可以 import 它。
 * - `namespace` 是 OpenCode 源码最爱用的组织代码方式：把一组相关的常量和函数打包在一起，
 *   类比 Java 里全都是 `public static` 方法的工具类 / 单例 Service（无需 `new AgentLoop()`）。
 */
export namespace AgentLoop {
  // namespace 内部不加 export 的变量相当于 Java 的 `private static final`
  const MAX_STEPS = 10; // 防止大模型陷入死循环的安全步数上限

  // 加上 export 相当于 Java 的 `public static` 方法，`Promise<void>` 类比 `CompletableFuture<Void>`
  export async function run(userPrompt: string, useMock: boolean): Promise<void> {
    // 整个 Agent 的“短期记忆”就是一个不断追加的 Message 数组（类比 `final List<Message> messages = new ArrayList<>()`）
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

    // `console.log` 等价于 Java 的 `System.out.println`
    console.log(`\n👤 User: ${userPrompt}`);
    console.log(
      `⚙️  Mode: ${useMock ? "Mock LLM" : `Real LLM (${process.env.LLM_MODEL ?? "gpt-4o-mini"})`}\n`
    );

    // ★★★ 这就是几乎所有 Coding Agent 的心脏：一个 while / for 循环 ★★★
    for (let step = 1; step <= MAX_STEPS; step++) {
      console.log(`--- [Step ${step}] 请求 LLM (当前上下文共 ${messages.length} 条消息) ---`);

      // 1) 把完整对话历史发给 LLM，等待它返回下一步决策
      const assistantMsg = await callLLM(messages, useMock);
      // `.push(...)` 往数组末尾追加元素，类比 Java 的 `messages.add(assistantMsg)`
      messages.push(assistantMsg);

      // 2) 判断终止条件：如果模型没有要求调用任何工具，说明任务完成，输出答案并退出循环！
      if (!assistantMsg.tool_calls || assistantMsg.tool_calls.length === 0) {
        console.log(`\n🤖 Assistant:\n${assistantMsg.content ?? "(空回复)"}\n`);
        return;
      }

      // 3) 否则，遍历执行模型要求的每一个工具
      // 【TS 语法：`for (const item of array)`】类比 Java 的增强 for 循环 `for (ToolCall item : list)`
      for (const toolCall of assistantMsg.tool_calls) {
        // 【TS 语法：对象解构赋值 + 重命名】
        // 等价于：
        //   const name = toolCall.function.name;
        //   const rawArgs = toolCall.function.arguments;
        // 这里给 arguments 起别名 rawArgs，是因为 `arguments` 在 JS 里是特殊关键字，避免冲突。
        const { name, arguments: rawArgs } = toolCall.function;
        console.log(`🔧 LLM 请求调用工具: ${name}(${rawArgs})`);

        let toolResult: string;
        try {
          // 从工具 Map 中按名称查找对应工具，类比 `ToolDefinition tool = tools.get(name)`
          const tool = tools[name];
          if (!tool) {
            throw new Error(`未知工具: ${name}`);
          }
          // `JSON.parse` 把 JSON 字符串反序列化为对象，类比 Jackson 的 `objectMapper.readValue(...)`
          const parsedArgs = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
          // 执行工具并等待异步结果
          toolResult = await tool.execute(parsedArgs);
        } catch (err) {
          // 【TS 语法：`catch (err)` 没有声明异常类型】
          // 因为 JS/TS 允许 `throw` 任何东西（甚至 throw "字符串"），所以 `err` 默认类型是 `unknown`，
          // 需要先用 `err instanceof Error` 判断（和 Java 的 instanceof 一样）才能安全读取 `.message`。
          //
          // 【Agent 核心工程技巧】
          // 工具报错不要直接让整个程序崩溃，而是把错误信息当成结果喂回给 LLM，让它下一轮自己纠正！
          toolResult = `工具执行出错: ${err instanceof Error ? err.message : String(err)}`;
        }

        // 打印工具结果预览（过长时截断前 120 个字符，`.slice(0, 120)` 类比 Java 的 `.substring(0, 120)`）
        const preview = toolResult.length > 120 ? `${toolResult.slice(0, 120)}...` : toolResult;
        console.log(`📦 工具返回结果:\n${preview}\n`);

        // 4) 把工具执行结果包装成 role="tool" 追加进 messages，下一轮循环会连同它一起发给 LLM
        messages.push({
          role: "tool",
          tool_call_id: toolCall.id, // 必须与模型刚才发来的 toolCall.id 一一对应
          content: toolResult,
        });
      }
    }

    console.log(`⚠️ 达到最大步数限制 (${MAX_STEPS})，强制终止循环。`);
  }
}

// ============================================================================
// 5. CLI 入口
//    【TS 语法：无需 `public static void main(String[] args)`！】
//    在现代 TS / Bun（ES Module）中，文件顶层的代码会直接从上到下执行，
//    并且允许直接使用顶层 `await`。
// ============================================================================

// `process.argv` 是完整命令行参数数组：[bun路径, 脚本路径, 参数1, 参数2, ...]
// `.slice(2)` 跳过前两项，拿到的就等价于 Java `main(String[] args)` 里的 `args`！
const cliArgs = process.argv.slice(2);

// `.includes("--mock")` 判断数组是否包含某元素，类比 Java 的 `list.contains("--mock")`
const useMock = cliArgs.includes("--mock");

// 把除 "--mock" 以外的参数拼成用户的提问字符串
const promptArg = cliArgs
  .filter((a) => a !== "--mock")
  .join(" ")
  .trim();

const defaultPrompt =
  "请帮我看看当前目录有哪些文件，读取 package.json，告诉我这个项目叫什么名字、有哪些启动命令。";

// `||` 在左侧是空字符串 "" 时会取右侧默认值
await AgentLoop.run(promptArg || defaultPrompt, useMock);
