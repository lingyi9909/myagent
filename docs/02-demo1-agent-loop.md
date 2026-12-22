# Demo 1：最小 Agent Loop（心脏）

* **源码文件**：`demos/01-agent-loop/index.ts`
* **对应 OpenCode 模块**：`packages/opencode/src/session/prompt.ts` + `llm.ts`
* **本节目标**：不引入任何第三方框架，仅用原生 `fetch` 跑通一个能自主查目录、读文件的 Coding Agent 主循环。

---

## 一、核心原理：Agent 到底怎么“动起来”的？

很多初学者以为大模型能直接操作电脑，其实**大模型只是一个无状态的纯文本/JSON 预测函数**。让它变成 Agent 的核心，是我们在本地写的那个 **`for / while` 循环**：

```text
用户输入 prompt
      │
      ▼
┌──► 1. 把完整 messages + 工具说明书 (tools) 发给 LLM
│         │
│         ▼
│    2. LLM 返回 assistant 消息
│         │
│         ├── 没有 tool_calls ──► 输出最终回答，结束循环 ✅
│         │
│         └── 包含 tool_calls（例如 read_file("package.json")）
│                 │
│                 ▼
│    3. 本地代码执行对应工具，拿到结果（或错误信息）
│                 │
│                 ▼
└─── 4. 把结果包装成 role="tool" 追加进 messages，进入下一轮循环
```

### 本节 3 个关键工程细节

1. **短期记忆就是 `messages: Message[]`**：
   每次调用 LLM 都要把历史消息完整发过去（大模型本身不记状态）。你可以从日志里观察到消息数如何从 `2 → 4 → 6` 逐步增长。
2. **`tool_call_id` 强绑定**：
   当模型请求调用工具时，会附带一个 `id`；本地执行完之后，回传 `role: "tool"` 消息时**必须带上相同的 `tool_call_id`**，模型才能把“调用”和“结果”一一对应起来。
3. **异常喂回给模型自愈（而不是直接崩溃）**：
   看代码中的 `try / catch`：如果模型传了一个不存在的文件路径，`read_file` 抛错后我们把报错文本作为 `toolResult` 还给模型，下一轮模型就能自己调用 `list_files` 修正路径。

---

## 二、本节涉及的 TS 语法（Java 对照）

| 代码片段 | Java 视角理解 |
| :--- | :--- |
| `type Role = "system" \| "user" \| ...` | 字符串枚举 `enum Role` |
| `tool_calls?: ToolCall[]` | `@Nullable List<ToolCall>` |
| `Record<string, ToolDefinition>` | `Map<String, ToolDefinition>` |
| `export namespace AgentLoop { ... }` | OpenCode 常用的模块封装，类比静态 Service 类 |
| `const { name, arguments: rawArgs } = ...` | 对象解构并给 `arguments` 起别名 `rawArgs` |
| `args.dir ?? "."` | `Optional.ofNullable(args.get("dir")).orElse(".")` |

---

## 三、运行与动手实验

### 1. Mock 模式（无需 API Key，先看循环怎么转）
```bash
bun run demo1:mock
```
你会看到清晰的 3 轮循环：
* `Step 1`（2 条消息）→ 模型调用 `list_files({"dir":"."})`
* `Step 2`（4 条消息）→ 模型调用 `read_file({"path":"package.json"})`
* `Step 3`（6 条消息）→ 模型不再调工具，输出最终总结

### 2. 接入真实大模型
```bash
cp .env.example .env
# 编辑 .env 填入你的 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
bun run demo1
```

### 3. 推荐小实验（亲眼看 Agent 如何自愈）
接上真实模型后运行：
```bash
bun run demo1 "请帮我读取不存在的 foo.json，如果找不到就告诉我项目里真正有哪些文件"
```
观察控制台日志：
1. 第一轮模型尝试 `read_file({"path":"foo.json"})` 并收到 `ENOENT` 错误；
2. 第二轮模型看到错误信息后，自主调用 `list_files({"dir":"."})`；
3. 第三轮结合真实目录列表给出准确回答。

---

## 四、思考题（为 Demo 2 铺垫）

观察 `demos/01-agent-loop/index.ts` 里手写 `parameters` JSON Schema 和 `String(args.dir ?? ".")` 的代码：
* 如果以后有 20 个工具，每个工具都要手写一遍 JSON Schema + 手动校验参数类型，会出现什么问题？
* 如果模型不仅能“读文件”，还能“改文件”和“执行 Bash”，可能会发生哪些危险？

这正是 **Demo 2（用 Zod 统一定义工具 + `edit_file` / `bash` + `read-before-edit` 保护）** 要解决的问题！
