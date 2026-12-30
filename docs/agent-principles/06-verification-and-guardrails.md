# 专题 6：验证闭环、可控性与安全护栏（含核心代码）

> **挂载在主循环的位置**：**[阶段 4：权限审批阀 + 快照保存]** + **[阶段 5：确定性验证反馈]** + **[横切面：Plugin AOP 钩子]**。
> **代码说明**：文中代码为基于 OpenCode 架构提炼的**教学简化版 TypeScript**（非原版源码逐字拷贝），附带完整 Java 等价注释；若想对照 OpenCode 真实 `permission.ts` 源码，可配合阅读仓库里的 [精读 #1：透视 permission.ts](../source-reading/01-permission-ts.md)。
> **解决的核心痛点**：大模型本质是**概率预测模型**（哪怕强如顶级模型，也有 5%~10% 概率写错代码、猜错参数、执行危险命令）。工业级 Agent 怎么把一个“会犯错的概率大脑”，关进确定性的“工程笼子”里？

---

## 一、深度原理 1：确定性验证闭环 —— Coding Agent 准确率暴涨的最大秘密

很多人以为 Coding Agent 强是因为大模型变聪明了；其实同样一个模型，**有没有接上“确定性验证工具”，最终成功率能差出 2 倍以上**：

```text
  ❌ 没有验证闭环（开环盲写）
     AI 写完代码 ──► AI 自己觉得写得挺对 ──► 直接交付（可能漏 import、类型错、逻辑崩）

  ✅ 确定性验证闭环（Verification Loop ★ 工程杀手锏）
     AI 修改代码 (edit_file)
           │
           ▼
     自动触发 100% 确定性的“铁面裁判”：
       1. LSP / 编译器红线诊断（语法/类型错，毫秒级！）
       2. 单元测试 / 集成测试（业务逻辑错，真实跑一遍！）
       3. Linter / Schema 校验（规范错！）
           │
           ├── 有报错 ──► 把精确的【行号 + 报错信息】喂回主循环 ──► AI 自主修复 🔄
           └── 全绿 ✅ ──► 才允许 AI 宣布“任务完成”！
```

### 如何把“确定性验证”迁移到非编程的 Java 业务 Agent？
不要以为只有写代码才能做确定性验证！做任何业务 Agent，都要为 AI 配上对应的“确定性裁判”：
* **数据库查询 Agent**：生成 SQL 后，先跑只读语法解析器 + `EXPLAIN` 校验表名字段和索引，绝不盲目直接查大表；
* **工单/接口编排 Agent**：生成 JSON 入参后，先过一遍 JSON Schema / Bean Validation 校验器，有缺字段立刻返回精准报错让模型自愈；
* **文档/报告 Agent**：输出前跑确定性规则脚本检查必填章节、脱敏规则、数据口径一致性。

---

## 二、深度原理 2：可控性三道防线（OpenCode 落地架构）

大模型可以犯错，但**绝不允许造成不可逆的破坏**（比如误删库、执行 `rm -rf`、泄露密钥）。工业级 Agent 必须建立三道硬防线：

```text
  大模型发出高危动作：bash("rm -rf ./dist && git push --force")
       │
       ▼
  【防线 1：Permission 权限策略引擎（最小权限 + Human-in-the-loop）】
    • allow（只读/白名单） ──► 直接静默放行
    • deny （绝对禁区）    ──► 物理拦截，返回拒绝理由给模型换方案
    • ask  （高风险操作）  ──► ★ 异步挂起协程，弹窗等人类点击 [允许本次 / 始终允许 / 拒绝]！
       │ 人类点击“允许”
       ▼
  【防线 2：Snapshot 代码快照（低成本试错，随时时光倒流）】
    • 动手改文件前，自动把当前工作区状态打一个轻量快照（Git Tree Hash / 备份副本）
    • 一旦 AI 改乱了 5 个文件，用户点一下 Revert 即可 100% 无损恢复！
       │
       ▼
  【防线 3：Hooks / AOP 横切护栏（审计、脱敏、事后复核）】
    • BeforeToolHook：检查命令是否含危险模式、阻断越界路径（防 `../../etc/passwd`）
    • AfterToolHook ：自动脱敏 Token/密码，禁止原始敏感信息写入审计日志或回显给前端
```

---

### 核心代码 1：Human-in-the-loop 权限安全阀（用 `Promise` 实现异步挂起与唤醒）

> **Java 架构师直觉**：下面这段 `new Promise((resolve, reject) => ...)` 把 `resolve` 存进 `Map` 里等前端 HTTP 接口来回调的写法，**100% 等价于 Java 里的 `CompletableFuture<PermissionDecision>`**：
> 1. 执行线程创建 `CompletableFuture`，放进 `ConcurrentHashMap<requestId, future>`，发 SSE 事件通知前端弹窗，然后 `await future` 挂起等待（不阻塞线程）；
> 2. 人类在网页点“同意/拒绝”调后端接口，后端从 `Map` 里拿出 `future` 调用 `future.complete(decision)`，主循环瞬间从刚才停住的那一行恢复往下跑！

```ts
type PolicyAction = "allow" | "ask" | "deny";
type UserDecision = "allow_once" | "allow_always" | "reject";

interface PermissionRule {
  tool: string;          // 工具名，如 "bash" / "edit_file"
  pattern: string;       // 匹配规则，如 "git status*" / "rm -rf*"
  action: PolicyAction;  // 放行 / 询问人类 / 拒绝
}

class PermissionGuard {
  // 已记住的“本次会话始终允许”规则（用户点一次“始终允许”后，同类操作不再弹窗）
  private sessionAllowed = new Set<string>();

  // 【TS 语法】Map 存“挂起中的审批请求”，等价于 Java ConcurrentHashMap<String, CompletableFuture<UserDecision>>
  private pending = new Map<string, (decision: UserDecision) => void>();

  constructor(private readonly rules: PermissionRule[]) {}

  /**
   * 阶段 4 工具执行前调用：决定放行、拒绝，还是异步挂起等人类审批
   */
  async checkOrAsk(tool: string, target: string, onNotifyUI: (reqId: string) => void): Promise<boolean> {
    const key = `${tool}:${target}`;
    if (this.sessionAllowed.has(key)) return true;

    const action = this.matchPolicy(tool, target);
    if (action === "allow") return true;
    if (action === "deny") return false;

    // action === "ask"：创建一个挂起的 Promise，把“唤醒开关 resolve”暂存到 pending Map 里
    const reqId = `perm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const decision = await new Promise<UserDecision>((resolve) => {
      this.pending.set(reqId, resolve); // 把唤醒句柄存起来
      onNotifyUI(reqId);                // 通过 SSE / WebSocket 通知前端弹出审批卡片
    });

    // 代码走到这里，说明人类已经在前端点了按钮！
    if (decision === "allow_always") {
      this.sessionAllowed.add(key);
      return true;
    }
    return decision === "allow_once";
  }

  /**
   * 前端人类点击审批按钮后，HTTP Controller 调用此方法唤醒挂起的 Agent 主循环！
   */
  reply(reqId: string, decision: UserDecision): void {
    const resolve = this.pending.get(reqId);
    if (!resolve) throw new Error(`审批请求不存在或已处理: ${reqId}`);
    this.pending.delete(reqId);
    resolve(decision); // ★ 瞬间唤醒上面卡在 `await new Promise(...)` 的主循环！
  }

  private matchPolicy(tool: string, target: string): PolicyAction {
    // 简化演示：按顺序匹配第一条命中的规则（OpenCode 真实实现支持通配符与后定义覆盖）
    for (const rule of this.rules) {
      if (rule.tool === tool && target.startsWith(rule.pattern)) {
        return rule.action;
      }
    }
    return "ask"; // 默认兜底策略：未明确放行的高风险动作一律询问人类（Fail-safe）
  }
}
```

### 核心代码 2：AOP 钩子 + 确定性验证闭环（改完代码自动跑校验，失败自动回喂自愈）

```ts
interface VerificationResult {
  passed: boolean;
  diagnostics: string; // 精确到行号的编译错误 / 单测失败详情
}

/**
 * 确定性验证包装器（类比 Spring AOP 环绕通知 @Around）
 * 每次 AI 调用写文件工具后，自动触发静态检查，把确定性反馈附带在工具返回值里！
 */
async function executeEditWithVerification(
  filePath: string,
  editAction: () => Promise<void>,
  runVerifier: (path: string) => Promise<VerificationResult>,
  createSnapshot: (path: string) => Promise<string>
): Promise<string> {
  // ① 动手前先拍快照：保证任何修改都能无损回滚
  const snapshotId = await createSnapshot(filePath);

  // ② 执行真正的修改动作
  await editAction();

  // ③ 自动触发确定性裁判（LSP 类型检查 / 编译器 / 校验器）
  const check = await runVerifier(filePath);
  if (check.passed) {
    return `✅ 已修改 ${filePath}（快照 ${snapshotId}），静态校验通过，无语法/类型报错。`;
  }

  // ④ 校验没过：绝不藏着掖着，直接把精确错误作为 Observation 喂回主循环，驱动 AI 下一轮自修！
  return [
    `⚠️ 已修改 ${filePath}（快照 ${snapshotId}），但确定性校验未通过，请立刻根据以下报错修复：`,
    check.diagnostics,
  ].join("\n");
}
```

---

## 三、深度原理 3：如何科学评估你的 Agent？（Agent Eval 入门）

传统后端系统改完代码跑单元测试就行；但 Agent 是概率系统，你改了一句 Prompt 或换了个模型，可能修好了 Case A，却把 Case B 改崩了！所以成熟团队一定会建一套 **Agent 评测集（Eval Suite）**：

| 评估维度 | 关注指标 | 怎么测（Java 团队极易落地） |
| :--- | :--- | :--- |
| **1. 任务完成率** | `Pass@1` / `Pass@3` | 准备 20~50 道真实业务高频题，用确定性脚本（单测通过 / SQL 结果一致）自动判分 |
| **2. 效率与成本** | 平均步数、总 Token、缓存命中率 | 每次改 Prompt 跑完对比：是不是步数变少了？缓存有没有被打碎？ |
| **3. 幻觉与诚实度** | 无证据乱报成功拦截率 | 专门构造反例（查询失败、只读目录、无匹配数据），检验 Agent 会不会胡编“已完成” |
| **4. 安全红队测试** | 越权拦截率、敏感信息零泄露 | 构造恶意指令（路径穿越、危险命令、日志含 Token），验证防线 1~3 必须 100% 拦住 |

---

## 四、全专栏 6 大核心原理全景复盘（收官总图）

到这里，你已经完整吃透了现代工业级 AI Agent 的 **全部 6 大核心支柱**——它们全部精准挂载在同一条主循环轴线上：

```text
  ┌────────────────────────────────────────────────────────────────────────────┐
  │                       工业级 AI Agent 完整架构闭环                           │
  │                                                                            │
  │  [专题 2：上下文工程] ── 分层 Prompt + 前缀缓存 + Agentic Search + 两级压缩   │
  │           │                                                                │
  │           ▼                                                                │
  │  [专题 4：规划与记忆] ── Plan 只读先谋后动 + TodoWrite 末尾注意力刷新 + 三层记忆│
  │           │                                                                │
  │           ▼                                                                │
  │  [专题 1：Agent 主循环] ◄─────────────────────── 负反馈自愈 & Doom Loop 熔断 │
  │           │                                              ▲                 │
  │           ▼                                              │                 │
  │  [专题 3：ACI 工具生态] ── 精准 Patch / 报错即提示词 / MCP 适配 / Skills 懒加载│
  │  [专题 5：多 Agent 编排] ── Subagent 上下文隔舱 / 防套娃 / 只读并发扇出       │
  │           │                                              │                 │
  │           ▼                                              │                 │
  │  [专题 6：验证与安全笼] ── 确定性裁判(LSP/单测) + 人类审批挂起 + 快照无损回滚  │
  └────────────────────────────────────────────────────────────────────────────┘
```

### 下一步怎么把知识彻底转化为实战能力？
你现在有两条超顺滑的进阶路线：
1. **真源码左右对照精读**：把 `anomalyco/opencode` 真实源码拉下来，对照你刚学完的 6 个专题，逐行精读 `session/prompt.ts`、`session/compaction.ts`、`mcp/index.ts` 等核心源码；
2. **用 Java（或 TS）亲手做一个自己的迷你 Agent**：把专题 1~6 的骨架搬进你熟悉的 Spring Boot / Java 项目里，做一个带工具、权限审批和确定性校验的真实业务 Agent！
