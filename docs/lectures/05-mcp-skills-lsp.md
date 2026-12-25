# 第 5 讲（终章）：插件生态——MCP、Skills 与 LSP（图解 + Java 类比）

> **对应 OpenCode 源码**：`packages/opencode/src/mcp/`、`src/lsp/`、`src/skill/`
> **本讲目标**：用 3 分钟搞懂现代 Agent 最火的三个扩展名词——**MCP、LSP、Skills**，并在最后把全 5 讲串成一张完整的 **Java 开发者 Agent 作战地图**。

---

## 一、为什么光有 `read_file / edit_file / bash` 还不够？

前 4 讲学完，我们的 Agent 已经是个“能干活、懂规矩、会清桌面、能派实习生”的合格助手了。但要变成真正强大的生产力工具，还差 3 块拼图：

1. **如何低成本连接成百上千的外部系统**（GitHub、Jira、MySQL、飞书、Notion）？ → **MCP**
2. **如何像 IntelliJ IDEA 一样真正“看懂”代码类型与报错红线**，而不是靠 `grep` 瞎猜？ → **LSP**
3. **如何塞进几十套团队复杂 SOP（发布流程、SQL 规范）而不撑爆办公桌**？ → **Skills**

这三个技术听着高大上，翻译成 Java 架构师的语言，其实就是三个最经典的设计模式：**JDBC 适配器、编译器静态分析、懒加载！**

---

## 二、MCP（Model Context Protocol）= AI 世界的「JDBC / USB-C 接口」

### 1. 痛点与类比
* 在 Java 里，如果没有 **JDBC 规范**，你的代码连 MySQL 要写一套 API、连 Oracle 要重写一套、连 PostgreSQL 又要重写一套。
* 在 Agent 里也是一样：以前给 OpenCode 接 GitHub 要手写工具，给 Claude Code 接又要重写一遍。
* **MCP 就是统一的工具插槽规范（基于 JSON-RPC 2.0）**：任何外部服务只要封装成一个 **MCP Server**，所有支持 MCP 的 Agent（OpenCode、Claude Code、Cursor、你用 Spring AI 写的 Java Agent）插上就能直接用！

### 2. 底层原理就 2 步（适配器模式）

```text
  OpenCode (MCP Client)                          外部 MCP Server（如 GitHub / Postgres）
         │                                                        │
         │ 1. 启动阶段：发送 JSON-RPC `tools/list`                  │
         ├───────────────────────────────────────────────────────►│
         │ ◄── 返回外部工具清单（名字 + 描述 + JSON Schema）        │
         │     OpenCode 把它们直接合并进自己的工具列表！              │
         │     （在大模型眼里，MCP 工具和本地 read_file 毫无区别！）  │
         │                                                        │
         │ 2. 运行阶段：模型决定调用 `query_mysql(sql="...")`       │
         │    OpenCode 发送 JSON-RPC `tools/call`                  │
         ├───────────────────────────────────────────────────────►│
         │ ◄── MCP Server 查完数据库，返回 JSON 结果                │
         │     OpenCode 把结果喂回给大模型继续循环 ✅               │
```

### 3. Java 伪代码（经典 Adapter 适配器模式）
```java
// 启动时把远程 MCP 工具“伪装”成本地普通的 AgentTool，放进同一个 Map<String, AgentTool>！
for (McpToolSchema remoteTool : mcpClient.listTools()) {
    toolRegistry.register(new AgentTool() {
        @Override public String name() { return remoteTool.name(); }
        @Override public JsonSchema schema() { return remoteTool.inputSchema(); }
        @Override public String execute(Map<String, Object> args) {
            return mcpClient.callTool(remoteTool.name(), args); // 远程 RPC 转发
        }
    });
}
```
> **通信方式只有两种**：本地工具走子进程标准输入输出（**stdio**），云端服务走 **HTTP / Streamable HTTP (SSE)**。

---

## 三、LSP（Language Server Protocol）= 给 Agent 装上「IDEA 编译器大脑」

这是 OpenCode 比普通“调 LLM + grep”脚本强一大截的杀手锏（`src/lsp/`）：

* **没有 LSP 的痛点**：
  1. 想找 `OrderService.save()` 被谁调用，用 `grep "save("` 搜出 300 条无关结果；
  2. `edit_file` 改完一个字段类型，根本不知道别的文件已经编译红了，只能每次慢吞吞跑一遍全量 `mvn compile`。
* **OpenCode 接入 LSP 后的神操作**：
  它直接在后台拉起现成的语言服务器（TS 用 `tsserver`、Java 用 `jdtls`、Go 用 `gopls`）：
  1. **改完文件自动反馈红线报错（Auto Diagnostics）**：每次 `edit_file` 写盘后，OpenCode 自动问一下 LSP Server：“这文件有语法/类型红线吗？” 如果有，**直接把报错行号和原因附在 `edit_file` 的返回值里**！模型当场就顺手修掉了，甚至不用等跑单测。
  2. **精准语义跳转**：支持 `goToDefinition`（跳定义）、`findReferences`（查真实引用），像资深程序员在 IDEA 里按 `Cmd + 左键` 一样精准。

---

## 四、Skills（`SKILL.md`）= 团队规范的「懒加载（Lazy Loading）」

还记得第 3 讲说可以把项目规范写进 `AGENTS.md` 吗？
**问题来了**：如果公司有 30 套 SOP（数据库变更规范、Docker 打包规范、接口压测规范、代码审查规范……），全塞进 `AGENTS.md` 会把办公桌直接塞爆，每次提问还没干活先烧掉 5 万 Token！

**Skills 用“两层渐进式加载（懒加载）”完美解决了这个问题：**

```text
【第 1 层：开机只加载“书名目录”（极省 Token，30 个 Skill 总共才几百 Token）】
  System Prompt 里只放清单：
    • db-migration: 当需要修改数据库表结构或写 Flyway SQL 时使用
    • perf-review : 当需要排查 Java 内存泄漏或慢 SQL 时使用
    • release-flow: 当需要打 Tag、写 Changelog 并走发布流程时使用

          │  用户提问：“帮我给订单表加一个 refund_status 字段”
          ▼
【第 2 层：命中后再“按需翻开具体那一页”（Lazy Loading）】
  大模型一看目录：“命中 db-migration！”
  于是主动读取 `skills/db-migration/SKILL.md` 的完整操作手册到办公桌上，
  严格按公司 Flyway 命名规范、回滚脚本要求一步步执行！ ✅
```

> **Java 类比**：`AGENTS.md` 像是 Spring 启动时的 **Eager 单例**（一上来全加载，只放全局通用规范）；`SKILL.md` 像是 **`@Lazy` 懒加载 Bean**（平时只挂个名字，真正用到才加载全文）。

---

## 五、全 5 讲大汇总：Java 开发者通吃 OpenCode / 自研 Agent 作战地图

恭喜你！到这里，现代 Coding Agent（OpenCode / Claude Code / Cursor）**95% 的核心原理你已经全部打通了**。把 5 讲压缩成一张终极速查表，以后随时翻看：

| 讲次 | Agent 核心机制 | OpenCode 源码目录 | Java 后端等价思维 | 解决什么核心问题 |
| :---: | :--- | :--- | :--- | :--- |
| **第 1 讲** | 主循环 + 流式 + 总线 | `session/` `bus/` `server/` `database/` | Spring Boot + `SseEmitter` + `EventBus` + `while` 循环 | 让无状态 LLM 持续调工具干活，并实时把进展推给多端界面 |
| **第 2 讲** | 权限安全阀 | `src/permission/` | `Map<id, CompletableFuture>` + Spring Security 规则 | 高危操作前挂起等人类 `Once/Always/Reject`，拒绝时给 AI 纠偏 |
| **第 3 讲** | 上下文与自动压缩 | `src/session/system.ts` & `compaction.ts` | 静态前缀蹭缓存 + JVM `Minor GC`（清旧日志）& `Full GC`（写摘要） | 控制有限 Token 桌面，省钱防变傻、防超限崩溃 |
| **第 4 讲** | 多模式与子 Agent | `src/agent/` & `src/tool/task.ts` | `AgentProfile` 配置对象 + 开新 Session 递归调引擎 | `Plan` 模式硬拦截防误改；子 Agent 隔离探索噪音、可并发 |
| **第 5 讲** | 插件与扩展生态 | `src/mcp/` `src/lsp/` `src/skill/` | JDBC 适配器（MCP）+ IDEA 编译器（LSP）+ `@Lazy` 懒加载（Skills） | 无限外接外部系统、精准理解代码语义、按需加载团队 SOP |

---

## 六、接下来你可以立刻做的 2 件事

1. **带着这张作战地图，直接去翻 OpenCode 真源码**：
   现在你去 GitHub 打开 [`anomalyco/opencode`](https://github.com/anomalyco/opencode) 的 `packages/opencode/src/`，顺着上面表格里的目录点进去，即使不熟 TS 语法，你也能一眼看出每个文件在演哪一出戏——遇到看不懂的 TS 片段，直接丢给 AI 说“用 Java 思维帮我翻译一下这 20 行”就行。
2. **用你最熟的 Java 把这套架构落地到真实业务里**：
   Java 生态里已经有 **Spring AI** 和 **LangChain4j**，它们把第 1 讲的流式调用、Tool Calling 和第 5 讲的 MCP Client 都封装好了。你可以直接用这套 5 讲架构，在公司里搭一个属于自己的业务 Agent（比如：**线上报错日志自动排查助手 / SQL 诊断助手 / 研发文档问答助手**）！
