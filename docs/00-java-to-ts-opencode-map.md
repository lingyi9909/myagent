# Java ↔ OpenCode (TypeScript) 技术栈与语法速查表

作为 Java 开发者，读 OpenCode 源码不需要从头啃完一整本 TypeScript 教材。OpenCode 本质上是一个**典型的后端架构**，先把下面两张映射表装进脑子，就能直接看懂 80%+ 的核心代码。

---

## 一、技术栈与架构概念对照

| OpenCode (TS 生态) | Java 生态等价物 | 在 OpenCode 中的职责 |
| :--- | :--- | :--- |
| **Bun** | JDK + Maven / Gradle | 运行时 + 包管理器，直接运行 `.ts`，自动加载 `.env` |
| **Monorepo (`packages/*`)** | Maven 多模块聚合工程 | `packages/opencode` 是核心引擎，其他多为客户端 / SDK |
| **Hono** | Spring Web / WebFlux | 提供本地 HTTP REST API 与 SSE 流式推送 |
| **Zod (`z.object(...)`)** | Record + Bean Validation + JSON Schema | 一次定义：既做运行时参数校验，又推导出 TS 类型，还生成给 LLM 的 Tool Schema |
| **Vercel AI SDK** | Spring AI / LangChain4j | 统一封装各家 LLM 的流式对话和 Tool Calling 协议 |
| **Drizzle ORM + SQLite** | MyBatis-Plus / JPA + H2 | 持久化 `Session`、`Message`、`Part`、`Todo`、`Permission` |
| **`src/bus/` (Event Bus)** | Spring `ApplicationEventPublisher` | 内部发布/订阅总线，解耦 Agent 引擎与前端/TUI 展示 |
| **`export namespace Foo`** | 静态工具类 / 单例 Service | OpenCode 很少写 `class` 继承，习惯用 `namespace` 按领域组织函数 |
| **联合类型 `A \| B`** | Java 17+ `sealed interface` + `record` | 表示消息片段 `Part`（文本 / 思考过程 / 工具调用）等变体结构 |
| **`async / await`** | `CompletableFuture`（无回调地狱版） | 异步非阻塞 I/O（HTTP 请求、文件、子进程、等待用户审批） |
| **`for await (const x of stream)`** | Reactor `Flux` / 异步迭代器 | 逐块消费大模型流式输出的 Token |

---

## 二、看懂源码只需掌握的 5 个 TS 高频语法

### 1. 类型别名、接口与联合类型
```ts
// 字面量联合类型 ≈ Java enum
type Role = "system" | "user" | "assistant" | "tool";

// interface ≈ Java DTO / Record（? 表示可空，等价于 @Nullable）
interface Message {
  role: Role;
  content: string | null;
  tool_call_id?: string;
}

// 判别联合类型 ≈ Java sealed interface + switch 模式匹配
type Part =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; output: string };
```

### 2. `Record<K, V>` 与集合操作
```ts
// Record<string, Tool> ≈ Map<String, Tool>
const tools: Record<string, Tool> = {};

// 数组高阶方法 ≈ Java Stream API（但不需要 .stream().collect(...)）
const names = Object.values(tools)
  .filter((t) => t.enabled)
  .map((t) => t.name);
```

### 3. 解构赋值与对象展开
```ts
// 解构：从对象中直接拆字段，免去写多次 getter
const { name, arguments: rawArgs } = toolCall.function;

// 展开：浅拷贝并覆盖部分属性（常用于不可变状态更新）
const nextConfig = { ...defaultConfig, model: "deepseek-chat" };
```

### 4. 空值合并 `??` 与可选链 `?.`
```ts
// ?. 等价于 Java Optional.map(...)，避免 NullPointerException
const text = response?.choices?.[0]?.message?.content;

// ?? 仅在左侧为 null 或 undefined 时取右侧默认值（等价于 Optional.orElse）
const model = process.env.LLM_MODEL ?? "gpt-4o-mini";
```

### 5. `async / await` 与 `Promise`
```ts
// async 函数返回值一定是 Promise<T>（类比 CompletableFuture<T>）
async function callLLM(messages: Message[]): Promise<Message> {
  const res = await fetch(url, { method: "POST", body: JSON.stringify({ messages }) });
  return (await res.json()) as Message;
}
```

---

## 三、现阶段可以直接跳过的部分

在以「学习 Agent 原理」为目标的阶段，遇到以下内容直接跳过，不要消耗精力：
* `tui/` 目录下的终端界面布局、SolidJS / OpenTUI 响应式渲染代码
* `packages/desktop/` 桌面端外壳与主题样式
* TS 复杂泛型体操（如多层条件类型 `T extends U ? X : Y`），鼠标悬停在 IDE 上看推导出的最终类型即可
