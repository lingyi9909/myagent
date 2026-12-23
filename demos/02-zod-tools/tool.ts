/**
 * ============================================================================
 * Demo 2 - 模块 1：OpenCode 风格的统一 Tool 抽象框架
 * 对应 OpenCode 源码：packages/opencode/src/tool/tool.ts
 * ============================================================================
 *
 * 【为什么需要这个文件？（回想 Demo 1 的痛点）】
 * 在 Demo 1 里，每写一个工具都要做两件重复且容易出错的事：
 *   1. 手写一大段 JSON Schema（告诉大模型参数名、类型、是否必填）
 *   2. 在 execute 里手写 `String(args.dir ?? ".")` 做参数提取与校验
 *
 * OpenCode 的解法是引入 **Zod**：只写一份 `z.object({ ... })`，自动做到“一鱼三吃”：
 *   ① 编译期：通过 `z.infer<P>` 自动推导出强类型参数（IDE 自动补全，彻底告别 `args.xxx as string`）
 *   ② 运行期：通过 `safeParse()` 校验大模型传来的 JSON，格式不对直接生成清晰错误喂回模型
 *   ③ 协议层：通过 `z.toJSONSchema()` 自动生成符合 OpenAI 协议的 JSON Schema
 */

import { z } from "zod";

/**
 * 【TS 语法：`export namespace Tool`】
 * OpenCode 源码中最经典的组织方式：把一个领域相关的“类型定义 + 工厂函数 + 执行器”全部收拢在
 * 同一个 namespace 里。外面调用时写成 `Tool.define(...)`、`Tool.execute(...)`，语义极其清晰。
 */
export namespace Tool {
  /**
   * 工具执行上下文（在单次会话的所有工具调用之间共享状态）
   *
   * 【Java 对照】
   * - `Set<string>` 完全等价于 Java 的 `Set<String>`（`HashSet`），常用方法 `.add(x)` / `.has(x)`。
   * - 这里用 `readFiles` 记录“本轮会话已经读过哪些文件”，用于实现 OpenCode 经典的
   *   `read-before-edit` 保护（没读过的文件不允许直接修改）。
   */
  export interface Context {
    workspaceRoot: string;
    readFiles: Set<string>;
  }

  /**
   * 工具执行的标准化返回结构
   * 相比 Demo 1 只返回一个 string，OpenCode 把返回值拆成 title / output / metadata，
   * 方便后续（Demo 3）给终端 UI 展示精简标题、给大模型喂详细 output。
   */
  export interface Result {
    title: string;
    output: string;
    metadata?: Record<string, unknown>;
  }

  /**
   * 单个工具的完整定义接口
   *
   * 【TS 语法：泛型约束 `<P extends z.ZodType = z.ZodType>`】
   * - `extends z.ZodType` 类比 Java 泛型上界 `<P extends ZodType>`。
   * - `= z.ZodType` 是**默认泛型参数**（Java 没有这个特性！当别人只写 `Tool.Info` 不传泛型时，
   *   默认就是 `Tool.Info<z.ZodType>`，非常方便放到数组 `Tool.Info[]` 里统一管理）。
   * - `z.infer<P>` 是 Zod 的核心魔法：从 Zod Schema 对象自动反推出 TS 类型！
   *   例如 `P` 是 `z.object({ path: z.string() })`，那 `args` 的类型就会自动变成 `{ path: string }`。
   */
  export interface Info<P extends z.ZodType = z.ZodType> {
    id: string;
    description: string;
    parameters: P;
    execute: (args: z.infer<P>, ctx: Context) => Promise<Result>;
  }

  /**
   * 工厂函数：定义一个强类型工具（对应 OpenCode 的 `Tool.define(...)`）
   *
   * 【为什么要套一层看似啥也没干的 `define` 函数？】
   * 这在 TS 里叫“类型推导辅助函数”！
   * 当你调用 `Tool.define({ parameters: z.object({ dir: z.string() }), execute: async (args) => ... })` 时，
   * TS 编译器会根据你传入的 `parameters` 自动推导出泛型 `P`，于是下面 `execute(args)` 里的 `args`
   * 瞬间就有了精确类型提示（`args.dir` 自动识别为 `string`），你不需要手动写任何类型标注！
   */
  export function define<P extends z.ZodType>(info: Info<P>): Info<P> {
    return info;
  }

  /**
   * 把一个工具转换成 OpenAI `/chat/completions` 协议要求的 JSON Schema 格式
   *
   * 【TS 语法：对象剩余属性解构 `const { $schema: _ignored, ...rest } = obj`】
   * 这是一种非常高频的 TS 惯用法，用来“剔除对象里的某个属性，保留其余所有属性”：
   * Zod v4 的 `z.toJSONSchema()` 会自带一个 `"$schema": "https://json-schema.org/..."` 字段，
   * 某些 OpenAI 兼容中转/模型不需要该字段，用这行解构就能优雅地把它剥离掉。
   * （变量名以 `_` 开头是 TS 社区约定，表示“我故意不用这个变量，编译器别报 unused 警告”）
   */
  export function toOpenAISchema(tool: Info) {
    const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(tool.parameters) as Record<
      string,
      unknown
    >;
    return {
      type: "function" as const, // `as const` 把类型收窄为字面量 "function"，而不是宽泛的 string
      function: {
        name: tool.id,
        description: tool.description,
        parameters: jsonSchema,
      },
    };
  }

  /**
   * 统一工具执行入口：负责「JSON 解析 → Zod 参数校验 → 执行工具 → 异常兜底」
   *
   * 【Java 对照】
   * 就像 Spring MVC 的参数绑定 + `@Valid` 校验切面：
   * 业务工具代码（`execute`）里拿到的永远是已经校验通过的合法强类型参数，无需重复写 if 判空！
   */
  export async function run(
    tool: Info,
    rawArgsJson: string,
    ctx: Context
  ): Promise<Result> {
    // 第 1 步：把大模型发来的 JSON 字符串解析成 JS 对象
    let rawObj: unknown;
    try {
      rawObj = JSON.parse(rawArgsJson || "{}");
    } catch (err) {
      return {
        title: `${tool.id} 参数 JSON 解析失败`,
        output: `参数不是合法的 JSON 字符串: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    // 第 2 步：用 Zod 做运行时参数校验（类比 Hibernate Validator）
    // 【TS 语法：判别联合类型 + 类型收窄（Type Narrowing）】
    // `safeParse` 不会抛异常，而是返回 `{ success: true, data }` 或 `{ success: false, error }`。
    // 当我们写 `if (!parsed.success)` 时，TS 编译器非常聪明：
    //   - if 分支里它自动知道 `parsed.error` 一定存在；
    //   - 过了 if 之后，它自动知道 `parsed.data` 一定存在且类型合法！
    const parsed = tool.parameters.safeParse(rawObj);
    if (!parsed.success) {
      // `z.prettifyError` 是 Zod v4 提供的工具，能把校验错误格式化成人和 LLM 都极易读懂的提示
      const detail = z.prettifyError(parsed.error);
      return {
        title: `${tool.id} 参数校验失败`,
        output: `工具参数校验失败，请修正参数后重试：\n${detail}`,
      };
    }

    // 第 3 步：真正执行工具逻辑，并兜底捕获所有运行时错误（喂回给 LLM 自愈）
    try {
      return await tool.execute(parsed.data, ctx);
    } catch (err) {
      return {
        title: `${tool.id} 执行出错`,
        output: `工具执行失败: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
