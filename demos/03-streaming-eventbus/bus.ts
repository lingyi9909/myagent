/**
 * ============================================================================
 * Demo 3 - 模块 2：类型安全的事件总线（Event Bus）
 * 对应 OpenCode 源码：packages/opencode/src/bus/index.ts & bus-event.ts
 * ============================================================================
 *
 * 【为什么要引入 Event Bus？】
 * 在 Demo 1 / Demo 2 中，AgentLoop 里直接写满了 `console.log(...)`。
 * 但 OpenCode 是一个 C/S 架构引擎：它要同时服务 终端 TUI、Web 页面、桌面端、IDE 插件！
 *
 * 解决方案和 Java Spring 的 `ApplicationEventPublisher` + `@EventListener` 如出一辙：
 *   - Agent 引擎只负责“干活 + 往 Bus 发布强类型事件（publish）”
 *   - 终端渲染器、SSE 服务端、日志审计模块各自订阅事件（subscribe）
 *   - 引擎代码里从此 **零 UI 耦合、零 console.log**！
 */

import { z } from "zod";

export namespace Bus {
  /**
   * 单个事件类型的定义（包含事件名 + 用 Zod 描述的事件载荷结构）
   *
   * 【TS 语法：泛型事件定义】
   * 类比 Java 中定义一个事件类 `class PartDeltaEvent extends ApplicationEvent`。
   * OpenCode 用 Zod 定义事件载荷，既能在编译期自动推导 handler 的入参类型，也能生成 OpenAPI 文档！
   */
  export interface EventDef<T extends string = string, P extends z.ZodType = z.ZodType> {
    type: T;
    properties: P;
  }

  /** 事件监听回调函数类型，类比 Java 的 `Consumer<T>` */
  type Handler<Payload = unknown> = (payload: Payload) => void;

  /**
   * 内部订阅表：key 是事件名（如 "message.part.delta"），value 是该事件的所有监听器集合
   *
   * 【TS 语法：`Map<K, V>` vs `Record<K, V>`】
   * - `Map` 是 JS/TS 内置的哈希表类，方法和 Java `HashMap` 几乎一模一样：`.get()` / `.set()` / `.has()`。
   * - 当 key 会动态频繁增删时，推荐用 `Map`；表示静态固定 JSON 对象时，常用 `Record` 或 `interface`。
   */
  const subscribers = new Map<string, Set<Handler>>();

  /**
   * 定义一个强类型事件（对应 OpenCode 的 `BusEvent.define(type, schema)`）
   *
   * 【TS 语法：泛型 `<const T extends string, ...>`】
   * `T extends string` 捕获具体的字符串字面量（如 `"session.completed"`），而不是宽泛的 `string`。
   */
  export function define<T extends string, P extends z.ZodType>(
    type: T,
    properties: P
  ): EventDef<T, P> {
    return { type, properties };
  }

  /**
   * 订阅某个事件
   *
   * 【TS 语法：返回值 `() => void`（闭包取消订阅函数）】
   * 在 Java 里取消订阅通常要再调一次 `bus.unsubscribe(listener)`；
   * 在 TS 里非常流行直接返回一个“无参的取消订阅函数”：调用方拿到 `const unsub = Bus.subscribe(...)`，
   * 不用的时候直接调 `unsub()` 即可（函数通过“闭包”记住了对应的 `set` 和 `handler`）。
   */
  export function subscribe<T extends string, P extends z.ZodType>(
    def: EventDef<T, P>,
    handler: (payload: z.infer<P>) => void
  ): () => void {
    let set = subscribers.get(def.type);
    if (!set) {
      set = new Set<Handler>();
      subscribers.set(def.type, set);
    }
    const wrapped = handler as Handler;
    set.add(wrapped);

    // 返回取消订阅的清理函数
    return () => {
      set?.delete(wrapped);
    };
  }

  /**
   * 订阅所有事件（通配符 `*`），类似 OpenCode 的 `Bus.subscribeAll(...)`
   * 非常适合用来做“把所有事件转发给 Web/SSE 客户端”或“全局日志审计”。
   */
  export function subscribeAll(handler: (event: { type: string; properties: unknown }) => void): () => void {
    let set = subscribers.get("*");
    if (!set) {
      set = new Set<Handler>();
      subscribers.set("*", set);
    }
    const wrapped = handler as Handler;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  /**
   * 发布一个事件（对应 OpenCode 的 `Bus.publish(Event, payload)`）
   * 所有订阅了该事件（或通配符 `*`）的监听器都会立刻收到通知。
   */
  export function publish<T extends string, P extends z.ZodType>(
    def: EventDef<T, P>,
    payload: z.infer<P>
  ): void {
    // 1) 通知精确订阅该事件的监听器
    const exactListeners = subscribers.get(def.type);
    if (exactListeners) {
      for (const listener of exactListeners) {
        listener(payload);
      }
    }

    // 2) 通知通配符 `*` 监听器（比如 SSE 转发器）
    const wildcardListeners = subscribers.get("*");
    if (wildcardListeners) {
      for (const listener of wildcardListeners) {
        listener({ type: def.type, properties: payload });
      }
    }
  }
}

// ============================================================================
// 定义本 Demo 使用的 4 个核心领域事件（类似 OpenCode 的 Session / MessageV2 事件）
// ============================================================================

export const Events = {
  /** 新一轮 Agent Loop Step 开始 */
  StepStarted: Bus.define(
    "session.step.started",
    z.object({
      sessionID: z.string(),
      step: z.number(),
      messageCount: z.number(),
    })
  ),

  /** 流式增量事件：每吐出一个新字符片段（delta）触发一次 */
  PartDelta: Bus.define(
    "message.part.delta",
    z.object({
      sessionID: z.string(),
      messageID: z.string(),
      partID: z.string(),
      partType: z.enum(["text", "reasoning"]),
      delta: z.string(),
    })
  ),

  /** 工具状态变更事件（pending -> running -> completed / error） */
  ToolUpdated: Bus.define(
    "message.tool.updated",
    z.object({
      sessionID: z.string(),
      messageID: z.string(),
      partID: z.string(),
      tool: z.string(),
      status: z.enum(["pending", "running", "completed", "error"]),
      input: z.string(),
      title: z.string().optional(),
      outputPreview: z.string().optional(),
      durationMs: z.number().optional(),
    })
  ),

  /** 整轮会话结束 */
  SessionCompleted: Bus.define(
    "session.completed",
    z.object({
      sessionID: z.string(),
      totalSteps: z.number(),
      totalParts: z.number(),
    })
  ),
};
