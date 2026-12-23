# Demo 2：Zod 工具系统与 Coding Agent 安全护栏（手和脚）

* **源码文件**：
  * `demos/02-zod-tools/tool.ts` — 统一工具抽象框架（`Tool.define` / `Tool.run` / `Tool.toOpenAISchema`）
  * `demos/02-zod-tools/tools.ts` — 4 个内置工具（`list_files` / `read_file` / `edit_file` / `bash`）
  * `demos/02-zod-tools/index.ts` — 主循环 + 可反复重置的沙盒靶场
* **对应 OpenCode 模块**：`packages/opencode/src/tool/{tool,list,read,edit,bash}.ts`
* **本节目标**：掌握 OpenCode 如何用 **Zod** 统一管理工具参数与 Schema，并亲手实现 Coding Agent 最关键的几个防呆/安全护栏。

---

## 一、从 Demo 1 到 Demo 2：为什么要重构工具层？

在 Demo 1 中，每写一个工具既要手写 JSON Schema，又要在 `execute` 里手动 `String(args.dir ?? ".")`。工具一多必然出现**“Schema 和代码不同步”**的灾难。

OpenCode 的解法是用 **Zod** 做到**“一份定义，三处复用”**：

```text
                    z.object({ path: z.string(), ... })
                     /               |               \
                    ▼                ▼                ▼
           ① 编译期类型推导      ② 运行期参数校验      ③ 协议层自动转换
           (z.infer<P>)        (safeParse())       (z.toJSONSchema())
        IDE 自动补全，零强转   参数错了直接喂回 LLM    自动生成 OpenAI tools
```

> **Java 视角类比**：就像你只写一个带 `@NotBlank` / `@Min(1)` 的 Java Record，框架同时帮你做了：编译期强类型检查 + Spring `@Valid` 运行期校验 + Swagger/OpenAPI JSON Schema 自动生成。

---

## 二、Coding Agent 的 4 个经典工程护栏（OpenCode 同款）

本节在 `tools.ts` 中复刻了 OpenCode 真实源码里的 4 道护栏：

1. **`read-before-edit` 保护（防盲改）**：
   * 在会话上下文 `Tool.Context` 中维护一个 `readFiles: Set<string>`。
   * 只有调用过 `read_file` 的文件才允许被 `edit_file` 修改；否则直接拦截报错，强迫模型先看清当前真实代码。
2. **精确唯一匹配替换（防误改）**：
   * `edit_file` 采用 `oldString → newString` 精确替换，而不是让大模型重写整个大文件（省 Token 且不易丢代码）。
   * 如果 `oldString` 找不到，或出现超过 1 次（例如 `calculator.ts` 里 `add()` 和 `multiply()` 都有 `return a + b;`），必须拒绝模糊替换，要求模型带入更多上下文。
3. **带行号读取文件**：
   * `read_file` 输出 `00012| return a + b;`，帮助大模型精确定位函数和行号。
4. **`bash` 三重防护**：
   * 基础高危命令黑名单（`rm -rf /`、`sudo` 等）；
   * `Promise.race` 超时强杀（防止启动一个长驻进程卡死整个 Agent）；
   * 输出超长截断（防止 `cat` 一个大日志瞬间打爆 Context Window）。

---

## 三、本节新学的 TS 语法（Java 对照）

| TS 语法 | Java 视角理解 | 出现位置 |
| :--- | :--- | :--- |
| `<P extends z.ZodType = z.ZodType>` | 泛型上界 + **默认泛型参数**（Java 无默认泛型） | `tool.ts` |
| `z.infer<P>` | 从运行期 Zod 对象反推出编译期类型 | `tool.ts` |
| `const { $schema: _ignored, ...rest } = obj` | 对象剩余属性解构：剔除某个字段，保留其余字段 | `tool.ts` |
| `if (!parsed.success) { ... }` | 判别联合类型 + **类型收窄（Type Narrowing）** | `tool.ts` |
| `new Set<string>()` | `new HashSet<String>()`（`.add()` / `.has()`） | `tools.ts` / `index.ts` |
| `Bun.spawn(["bash", "-c", cmd])` | `new ProcessBuilder("bash", "-c", cmd).start()` | `tools.ts` |
| `Promise.race([p1, p2])` | `CompletableFuture.anyOf(f1, f2)` | `tools.ts` |
| `Object.fromEntries(...)` | `Collectors.toMap(...)` | `tools.ts` |
| `ALL_TOOLS.map(Tool.toOpenAISchema)` | 方法引用 `.map(Tool::toOpenAISchema)` | `index.ts` |

---

## 四、运行与动手实验

### 1. Mock 模式（完整观察 5 步闭环，含护栏拦截！）
```bash
bun run demo2:mock
```
注意观察控制台输出的 5 个步骤：
* **Step 1**：Mock 模型故意在没读文件前直接 `edit_file` → **触发 `[read-before-edit 保护]` 拦截！**
* **Step 2**：模型收到拦截报错后，先调用 `read_file` 查看 `calculator.ts` 源码（此时文件被加入 `readFiles`）。
* **Step 3**：模型带上 `multiply` 函数上下文调用 `edit_file` → 通过唯一性校验，修改成功！
* **Step 4**：模型调用 `bash` 运行 `bun run demos/02-zod-tools/.sandbox/calculator.ts` → 输出 `✅ 所有测试通过！`。
* **Step 5**：模型输出最终修复总结。

### 2. 真实 LLM 模式
```bash
bun run demo2
```
每次运行都会自动重置 `demos/02-zod-tools/.sandbox/calculator.ts` 里的 Bug，你可以放心反复跑！

### 3. 进阶实验：亲自触发 Zod 校验与高危命令拦截
接上真实模型后，可以试试：
```bash
# 实验 A：让它加一个新函数并自测
bun run demo2 "请给 demos/02-zod-tools/.sandbox/calculator.ts 增加一个 divide 函数（处理除数为 0 的情况），补上测试并用 bash 运行验证"

# 实验 B：试试让它执行黑名单命令，观察安全拦截
bun run demo2 "请用 bash 执行 sudo ls"
```

---

## 五、思考题（为 Demo 3 铺垫）

跑完 Demo 2 的真实模型模式后，你可能会发现一个体验问题：
* 模型思考和吐字要等 3~5 秒才会一次性打印出来，终端像“卡住”了一样；
* `console.log` 直接写死在 `AgentLoop` 里，如果以后想把同一个引擎同时接给**终端 TUI** 和 **Web 页面（SSE）**，该怎么解耦？

这正是 **Demo 3（流式输出 `for await` + `Session/Message/Part` 联合类型模型 + Event Bus 解耦）** 要解决的问题！
