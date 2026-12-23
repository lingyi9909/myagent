/**
 * ============================================================================
 * Demo 3 - 模块 4：解耦后的流式 Agent 引擎 + 双订阅者演示
 * 对应 OpenCode 源码：packages/opencode/src/session/processor.ts + tui/ + server/
 * ============================================================================
 *
 * 【本节最值得体会的架构变化（对比 Demo 2）】
 * 1. `StreamingAgent.run()` 内部 **一行 console.log 都没有**！
 *    它只做三件事：消费流 (`for await`) -> 更新 `Session/Message/Part` 状态 -> 往 `Bus` 发事件。
 * 2. 我们挂载了 2 个完全解耦的订阅者监听同一个 `Bus`：
 *    - 订阅者 A（终端渲染器）：模拟 OpenCode TUI，实时打字机输出 + 展示工具状态流转
 *    - 订阅者 B（SSE 审计器）：模拟 OpenCode Server，把事件统计并可随时转发给 Web/桌面端
 *
 * 运行方式：
 *   1. Mock 流式体验（强烈推荐先跑，肉眼看打字机 + 事件总线）：bun run demo3:mock
 *   2. 真实 LLM 流式模式：                                     bun run demo3
 *   3. 自定义提问：                                            bun run demo3 "请列出 demos 目录并简要介绍每个 demo"
 */

import { Tool } from "../02-zod-tools/tool";
import { ListFilesTool, ReadFileTool } from "../02-zod-tools/tools";
import { Bus, Events } from "./bus";
import {
  nextId,
  summarizePart,
  type Part,
  type ReasoningPart,
  type Session,
  type SessionMessage,
  type TextPart,
  type ToolPart,
} from "./part";
import { streamLLM, type WireMessage } from "./stream-llm";

// 本节只演示流式与事件总线，直接复用 Demo 2 写好的两个只读工具（体现 TS 模块复用）
const DEMO3_TOOLS: Tool.Info[] = [ListFilesTool, ReadFileTool];
const DEMO3_TOOL_MAP: Record<string, Tool.Info> = Object.fromEntries(
  DEMO3_TOOLS.map((t) => [t.id, t])
);

// ============================================================================
// 1. 核心流式 Agent 引擎（注意：纯逻辑，里面完全没有 console.log！）
// ============================================================================

export namespace StreamingAgent {
  const MAX_STEPS = 8;

  export async function run(userPrompt: string, useMock: boolean): Promise<Session> {
    const sessionID = nextId("ses");
    const session: Session = {
      id: sessionID,
      title: userPrompt.slice(0, 30),
      createdAt: Date.now(),
      messages: [],
    };

    // 记录用户消息（Session -> Message -> Part）
    const userMsgID = nextId("msg");
    session.messages.push({
      id: userMsgID,
      sessionID,
      role: "user",
      createdAt: Date.now(),
      parts: [{ id: nextId("prt"), sessionID, messageID: userMsgID, type: "text", text: userPrompt }],
    });

    // 供 OpenAI HTTP 协议使用的 wireMessages（真实 OpenCode 会在发请求前由 Session/Part 动态转换出来）
    const wireMessages: WireMessage[] = [
      {
        role: "system",
        content:
          "你是迷你编程助手（Mini-OpenCode Demo 3）。可以调用 list_files 和 read_file 查看项目，回答简洁清晰。",
      },
      { role: "user", content: userPrompt },
    ];

    const toolCtx: Tool.Context = {
      workspaceRoot: process.cwd(),
      readFiles: new Set<string>(),
    };

    let totalSteps = 0;

    for (let step = 1; step <= MAX_STEPS; step++) {
      totalSteps = step;
      // 发布“新一轮开始”事件（引擎不关心谁在听、怎么打印）
      Bus.publish(Events.StepStarted, {
        sessionID,
        step,
        messageCount: wireMessages.length,
      });

      const assistantMsgID = nextId("msg");
      const assistantMessage: SessionMessage = {
        id: assistantMsgID,
        sessionID,
        role: "assistant",
        createdAt: Date.now(),
        parts: [],
      };
      session.messages.push(assistantMessage);

      // 跟踪当前正在流式追加的 reasoning / text Part（按需懒创建）
      let reasoningPart: ReasoningPart | null = null;
      let textPart: TextPart | null = null;
      const requestedToolCalls: Array<{ id: string; name: string; arguments: string }> = [];

      // ★★★ 本节核心语法：`for await (const event of ...)` ★★★
      // 像消费 Java Reactor Flux 一样，每当上游 `yield` 一个新事件，循环体立刻醒来执行一次！
      for await (const event of streamLLM(wireMessages, DEMO3_TOOLS, useMock)) {
        switch (event.type) {
          case "reasoning-delta": {
            if (!reasoningPart) {
              reasoningPart = {
                id: nextId("prt"),
                sessionID,
                messageID: assistantMsgID,
                type: "reasoning",
                text: "",
              };
              assistantMessage.parts.push(reasoningPart);
            }
            reasoningPart.text += event.delta;
            Bus.publish(Events.PartDelta, {
              sessionID,
              messageID: assistantMsgID,
              partID: reasoningPart.id,
              partType: "reasoning",
              delta: event.delta,
            });
            break;
          }

          case "text-delta": {
            if (!textPart) {
              textPart = {
                id: nextId("prt"),
                sessionID,
                messageID: assistantMsgID,
                type: "text",
                text: "",
              };
              assistantMessage.parts.push(textPart);
            }
            textPart.text += event.delta;
            Bus.publish(Events.PartDelta, {
              sessionID,
              messageID: assistantMsgID,
              partID: textPart.id,
              partType: "text",
              delta: event.delta,
            });
            break;
          }

          case "tool-call": {
            requestedToolCalls.push({
              id: event.id,
              name: event.name,
              arguments: event.arguments,
            });
            break;
          }

          case "finish":
            break;
        }
      }

      // 把本轮 assistant 响应同步进 wireMessages
      wireMessages.push({
        role: "assistant",
        content: textPart?.text ?? null,
        ...(requestedToolCalls.length > 0
          ? {
              tool_calls: requestedToolCalls.map((tc) => ({
                id: tc.id,
                type: "function" as const,
                function: { name: tc.name, arguments: tc.arguments },
              })),
            }
          : {}),
      });

      // 终止条件：没有工具调用，结束整个 Agent Loop
      if (requestedToolCalls.length === 0) {
        break;
      }

      // 依次执行工具，并实时推动 ToolPart 状态机：pending -> running -> completed / error
      for (const tc of requestedToolCalls) {
        const toolPart: ToolPart = {
          id: nextId("prt"),
          sessionID,
          messageID: assistantMsgID,
          type: "tool",
          callID: tc.id,
          tool: tc.name,
          state: { status: "pending", input: tc.arguments },
        };
        assistantMessage.parts.push(toolPart);

        const startedAt = Date.now();
        toolPart.state = { status: "running", input: tc.arguments, startedAt };
        Bus.publish(Events.ToolUpdated, {
          sessionID,
          messageID: assistantMsgID,
          partID: toolPart.id,
          tool: tc.name,
          status: "running",
          input: tc.arguments,
        });

        const tool = DEMO3_TOOL_MAP[tc.name];
        const result: Tool.Result = tool
          ? await Tool.run(tool, tc.arguments, toolCtx)
          : { title: `未知工具 ${tc.name}`, output: `错误：找不到名为 "${tc.name}" 的工具` };

        const durationMs = Date.now() - startedAt;
        const isError = result.title.includes("失败") || result.title.includes("出错") || !tool;

        if (isError) {
          toolPart.state = { status: "error", input: tc.arguments, error: result.output, durationMs };
        } else {
          toolPart.state = {
            status: "completed",
            input: tc.arguments,
            title: result.title,
            output: result.output,
            durationMs,
          };
        }

        Bus.publish(Events.ToolUpdated, {
          sessionID,
          messageID: assistantMsgID,
          partID: toolPart.id,
          tool: tc.name,
          status: isError ? "error" : "completed",
          input: tc.arguments,
          title: result.title,
          outputPreview: result.output.slice(0, 120),
          durationMs,
        });

        wireMessages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: result.output,
        });
      }
    }

    const totalParts = session.messages.reduce((acc, m) => acc + m.parts.length, 0);
    Bus.publish(Events.SessionCompleted, {
      sessionID,
      totalSteps,
      totalParts,
    });

    return session;
  }
}

// ============================================================================
// 2. 订阅者 A：终端流式渲染器（模拟 OpenCode TUI）
//    展示如何监听 Bus 事件，把流式 delta 渲染成丝滑的“打字机效果”
// ============================================================================

function attachTerminalRenderer(): () => void {
  // 记录当前正在打印的 Part ID，切换新 Part 时自动打印标题前缀与换行
  let activePartID: string | null = null;

  const endLineIfNeeded = () => {
    if (activePartID !== null) {
      process.stdout.write("\n");
      activePartID = null;
    }
  };

  const unsubs = [
    Bus.subscribe(Events.StepStarted, (e) => {
      endLineIfNeeded();
      console.log(`\n━━━ [Step ${e.step}] 请求 LLM 流式响应 (上下文 ${e.messageCount} 条) ━━━`);
    }),

    Bus.subscribe(Events.PartDelta, (e) => {
      if (activePartID !== e.partID) {
        endLineIfNeeded();
        activePartID = e.partID;
        // ANSI 转义色：\x1b[90m 是浅灰色（适合展示思考过程），\x1b[0m 重置颜色
        const header = e.partType === "reasoning" ? "\x1b[90m💭 [思考] " : "\n🤖 [回复] ";
        process.stdout.write(header);
      }
      // `process.stdout.write` 不自动换行，类比 Java 的 `System.out.print(...)`，是打字机效果的关键！
      process.stdout.write(e.partType === "reasoning" ? `\x1b[90m${e.delta}\x1b[0m` : e.delta);
    }),

    Bus.subscribe(Events.ToolUpdated, (e) => {
      endLineIfNeeded();
      if (e.status === "running") {
        console.log(`🔧 [running]   ${e.tool}(${e.input})`);
      } else if (e.status === "completed") {
        console.log(`✅ [completed] ${e.title} (${e.durationMs}ms)`);
      } else if (e.status === "error") {
        console.log(`❌ [error]     ${e.title} (${e.durationMs}ms)`);
      }
    }),

    Bus.subscribe(Events.SessionCompleted, (e) => {
      endLineIfNeeded();
      console.log(`\n🏁 会话完成: session=${e.sessionID}, 共 ${e.totalSteps} 轮, 生成 ${e.totalParts} 个 Part`);
    }),
  ];

  // 返回一个聚合取消订阅函数：调一次就把上面 4 个监听器全部注销
  return () => {
    for (const unsub of unsubs) unsub();
  };
}

// ============================================================================
// 3. 订阅者 B：模拟 Server SSE 事件统计器（证明引擎与 UI 彻底解耦）
//    在真实 OpenCode 中，src/server/ 就是这样用 `Bus.subscribeAll` 把所有事件实时推给浏览器/桌面端！
// ============================================================================

function attachSseAuditCollector(): { getStats: () => Record<string, number>; dispose: () => void } {
  const counts: Record<string, number> = {};
  const dispose = Bus.subscribeAll((event) => {
    counts[event.type] = (counts[event.type] ?? 0) + 1;
  });
  return {
    getStats: () => ({ ...counts }),
    dispose,
  };
}

// ============================================================================
// 4. CLI 主入口：装配“订阅者 + 引擎”并打印最终持久化的 Session/Message/Part 树
// ============================================================================

const cliArgs = process.argv.slice(2);
const useMock = cliArgs.includes("--mock");
const promptArg = cliArgs
  .filter((a) => a !== "--mock")
  .join(" ")
  .trim();
const defaultPrompt = "请读取 package.json，简要介绍一下这个项目和它的依赖。";

console.log(`\n👤 User: ${promptArg || defaultPrompt}`);
console.log(
  `⚙️  Mode: ${useMock ? "Mock Streaming LLM" : `Real Streaming LLM (${process.env.LLM_MODEL ?? "gpt-4o-mini"})`}`
);

// 1) 挂载两个彼此完全独立的订阅者
const detachRenderer = attachTerminalRenderer();
const sseAuditor = attachSseAuditCollector();

try {
  // 2) 运行纯净的流式 Agent 引擎
  const session = await StreamingAgent.run(promptArg || defaultPrompt, useMock);

  // 3) 展示最终落盘（内存态）的 Session -> Message -> Part 分层数据树
  console.log("\n📊 [Session -> Message -> Part 数据树快照]");
  for (const msg of session.messages) {
    console.log(`  ├─ ${msg.id} (role=${msg.role})`);
    for (const part of msg.parts) {
      console.log(`  │   └─ ${part.id}: ${summarizePart(part)}`);
    }
  }

  // 4) 展示订阅者 B（模拟 SSE 推送层）捕获到的全量事件统计
  console.log("\n📡 [订阅者 B：模拟 Server SSE 捕获的事件统计]");
  for (const [eventType, count] of Object.entries(sseAuditor.getStats())) {
    console.log(`  • ${eventType}: ${count} 次`);
  }
  console.log();
} finally {
  // 良好的资源清理习惯：注销事件监听器，防止内存泄漏
  detachRenderer();
  sseAuditor.dispose();
}
