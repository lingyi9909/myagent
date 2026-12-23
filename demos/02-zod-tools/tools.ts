/**
 * ============================================================================
 * Demo 2 - 模块 2：4 个内置 Coding 工具实现
 * 对应 OpenCode 源码：packages/opencode/src/tool/{list,read,edit,bash}.ts
 * ============================================================================
 *
 * 本文件重点展示 Coding Agent 的 4 个核心工程护栏：
 *   1. 路径逃逸防护（safePath）：禁止访问工作区外的文件
 *   2. read-before-edit 保护：禁止大模型在没读过文件的情况下盲目修改代码
 *   3. 唯一匹配替换（edit_file）：如果 oldString 不存在或出现多次，拒绝模糊替换，逼模型提供更精确上下文
 *   4. bash 安全护栏：高危命令初步拦截 + 超时强杀 + 超长输出截断（防撑爆 Token）
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { z } from "zod";
// 从同目录的 tool.ts 导入我们刚写的 Tool 命名空间（注意相对路径必须以 `./` 开头）
import { Tool } from "./tool";

// ============================================================================
// 公共安全辅助函数
// ============================================================================

/**
 * 校验并解析绝对路径，确保目标路径一定在 workspaceRoot 目录内部
 */
function safeResolve(workspaceRoot: string, targetPath: string): string {
  const fullPath = resolve(workspaceRoot, targetPath);
  const rel = relative(workspaceRoot, fullPath);
  // 如果相对路径以 ".." 开头（或跨盘符），说明企图逃逸出工作区
  if (rel.startsWith("..") || rel.includes("../")) {
    throw new Error(`安全拦截：拒绝访问工作区之外的路径 "${targetPath}"`);
  }
  return fullPath;
}

// ============================================================================
// 工具 1：list_files（列出目录内容）
// ============================================================================

export const ListFilesTool = Tool.define({
  id: "list_files",
  description: "列出工作区内指定目录下的文件和子目录",
  // 用 Zod 声明入参：`.default(".")` 表示如果大模型不传 dir，自动填充默认值 "."
  parameters: z.object({
    dir: z.string().default(".").describe("相对目录路径，例如 '.' 或 'demos/02-zod-tools'"),
  }),
  execute: async (args, ctx) => {
    // 鼠标悬停在 args.dir 上可以看到：TS 已经自动推导出 args.dir 是 string 类型！
    const targetDir = safeResolve(ctx.workspaceRoot, args.dir);
    const entries = readdirSync(targetDir, { withFileTypes: true });
    const listing = entries
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort()
      .join("\n");

    return {
      title: `列出目录 ${args.dir}`,
      output: listing || "(空目录)",
    };
  },
});

// ============================================================================
// 工具 2：read_file（带行号读取文件 + 记录“已读”状态）
// ============================================================================

export const ReadFileTool = Tool.define({
  id: "read_file",
  description: "读取工作区内指定文本文件的内容（带行号）。编辑任何文件前必须先调用此工具读取该文件。",
  parameters: z.object({
    path: z.string().min(1).describe("文件相对路径，例如 'package.json'"),
    // `.optional()` 表示可选字段；`.int().positive()` 类似 Java Bean Validation 的 `@Min(1)`
    offset: z.number().int().positive().optional().describe("起始行号（从 1 开始，可选）"),
    limit: z.number().int().positive().optional().describe("最多读取多少行（可选，默认全部）"),
  }),
  execute: async (args, ctx) => {
    const fullPath = safeResolve(ctx.workspaceRoot, args.path);
    const content = readFileSync(fullPath, "utf-8");

    // ★ 关键一步：把该文件的绝对路径登记进 ctx.readFiles 集合！
    // 这样后面调用 edit_file 时就知道“模型确实已经读过最新代码了”。
    ctx.readFiles.add(fullPath);

    const lines = content.split("\n");
    const startLine = args.offset ?? 1;
    const endLine = args.limit ? Math.min(lines.length, startLine + args.limit - 1) : lines.length;

    // 像 OpenCode 一样给每行加上行号前缀（如 `00012| const x = 1;`），大幅提升模型定位代码的准确率
    const numbered = lines
      .slice(startLine - 1, endLine)
      .map((line, index) => {
        const lineNo = String(startLine + index).padStart(5, "0");
        return `${lineNo}| ${line}`;
      })
      .join("\n");

    return {
      title: `读取 ${args.path} (${startLine}-${endLine}/${lines.length}行)`,
      output: numbered,
    };
  },
});

// ============================================================================
// 工具 3：edit_file（精确字符串替换 + read-before-edit + 唯一匹配护栏）
// 对应 OpenCode 的 src/tool/edit.ts 核心思路
// ============================================================================

export const EditFileTool = Tool.define({
  id: "edit_file",
  description:
    "通过精确匹配替换来修改文件内容。注意：修改前必须先用 read_file 读取过该文件，且 oldString 在文件中必须唯一存在。",
  parameters: z.object({
    path: z.string().min(1).describe("要修改的文件相对路径"),
    oldString: z.string().min(1).describe("文件中原本存在的精确代码片段（需包含足够上下文以保证唯一）"),
    newString: z.string().describe("替换后的新代码片段"),
  }),
  execute: async (args, ctx) => {
    const fullPath = safeResolve(ctx.workspaceRoot, args.path);

    // ★★★ 护栏 1：read-before-edit 检查（OpenCode 非常核心的防盲改机制） ★★★
    // 如果模型还没调用过 read_file 就直接想改文件，直接拦下来并告诉它先去读！
    if (!ctx.readFiles.has(fullPath)) {
      throw new Error(
        `[read-before-edit 保护] 拒绝编辑 "${args.path}"：你在本次会话中尚未读取该文件，请先调用 read_file 查看当前真实内容！`
      );
    }

    if (args.oldString === args.newString) {
      throw new Error("oldString 与 newString 完全相同，无需修改。");
    }

    const original = readFileSync(fullPath, "utf-8");

    // ★★★ 护栏 2：精确匹配 + 唯一性校验 ★★★
    // 用 `original.split(args.oldString).length - 1` 快速统计 oldString 出现了几次
    const matchCount = original.split(args.oldString).length - 1;

    if (matchCount === 0) {
      throw new Error(
        `在 "${args.path}" 中找不到指定的 oldString。请核对缩进/空格是否完全一致，或重新 read_file 确认最新内容。`
      );
    }

    if (matchCount > 1) {
      throw new Error(
        `oldString 在 "${args.path}" 中出现了 ${matchCount} 次（不唯一），拒绝模糊替换！请在 oldString 中多包含前后几行上下文代码。`
      );
    }

    // 执行精确替换并写回磁盘（类比 Java 的 `Files.writeString`）
    const updated = original.replace(args.oldString, () => args.newString);
    writeFileSync(fullPath, updated, "utf-8");

    return {
      title: `已修改 ${args.path}`,
      output: `成功修改 "${args.path}"（精确替换 1 处）。`,
    };
  },
});

// ============================================================================
// 工具 4：bash（执行终端命令 + 黑名单拦截 + 超时控制 + 输出截断）
// 对应 OpenCode 的 src/tool/bash.ts 核心思路
// ============================================================================

/** 极简高危命令黑名单正则（Demo 4 会用更完善的 Human-in-the-loop 权限审批体系替代简单黑名单） */
const DANGEROUS_PATTERNS: RegExp[] = [
  /\brm\s+-rf\s+\//, // rm -rf /
  /\bsudo\b/, // 提权命令
  /\bmkfs\b/, // 格式化磁盘
  /\bdd\s+if=/, // 底层写盘
  /:\(\)\s*\{/, // Fork 炸弹
];

const MAX_OUTPUT_CHARS = 4000; // 防止一条 `cat huge.log` 输出几十万字直接撑爆上下文窗口

export const BashTool = Tool.define({
  id: "bash",
  description: "在工作区目录下执行一条 shell 命令（如运行测试、查看 git 状态、执行 bun 脚本）。",
  parameters: z.object({
    command: z.string().min(1).describe("要执行的 bash 命令，例如 'bun run ...'"),
    timeoutMs: z
      .number()
      .int()
      .min(1000)
      .max(60000)
      .default(15000)
      .describe("超时时间（毫秒），默认 15000ms"),
  }),
  execute: async (args, ctx) => {
    // 护栏 1：基础危险命令拦截
    // `.some(...)` 类比 Java Stream 的 `.anyMatch(...)`
    if (DANGEROUS_PATTERNS.some((pattern) => pattern.test(args.command))) {
      throw new Error(`安全拦截：检测到高危命令，拒绝执行 -> ${args.command}`);
    }

    // 【Bun 特有 API：`Bun.spawn`】
    // 类比 Java 的 `new ProcessBuilder("bash", "-c", args.command).directory(workspaceRoot).start()`
    const proc = Bun.spawn(["bash", "-c", args.command], {
      cwd: ctx.workspaceRoot,
      stdout: "pipe",
      stderr: "pipe",
    });

    // 护栏 2：超时控制（防止模型执行一个永远不退出的 dev server 卡死整个 Agent）
    // 【TS 语法：`Promise.race([...])`】
    // 类比 Java 的 `CompletableFuture.anyOf(...)`：谁先完成就返回谁！
    // 我们让“子进程结束”和“定时器到期”赛跑，如果定时器先赢，就 `proc.kill()` 强杀子进程。
    let timedOut = false;
    // 保存定时器句柄：子进程提前结束后必须 clearTimeout 清理它，
    // 否则事件循环会一直等满 15 秒才退出（类比 Java 里没 shutdown 的非守护 ScheduledExecutorService！）
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<"timeout">((resolveTimeout) => {
      timer = setTimeout(() => {
        timedOut = true;
        proc.kill();
        resolveTimeout("timeout");
      }, args.timeoutMs);
    });

    let raceResult: number | "timeout";
    try {
      raceResult = await Promise.race([proc.exited, timeoutPromise]);
    } finally {
      clearTimeout(timer);
    }

    // `new Response(stream).text()` 是 Bun/Web 标准中把字节流一次性读成 UTF-8 字符串的便捷写法
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);

    let combined = [
      stdout ? `[stdout]\n${stdout.trimEnd()}` : "",
      stderr ? `[stderr]\n${stderr.trimEnd()}` : "",
    ]
      .filter(Boolean) // `.filter(Boolean)` 是 TS 惯用法：过滤掉所有空字符串 ""
      .join("\n\n");

    // 护栏 3：截断超长输出，保护 LLM 上下文窗口
    if (combined.length > MAX_OUTPUT_CHARS) {
      combined = `${combined.slice(0, MAX_OUTPUT_CHARS)}\n\n... (输出过长，已截断至前 ${MAX_OUTPUT_CHARS} 字符)`;
    }

    if (timedOut) {
      return {
        title: `命令超时 (${args.timeoutMs}ms): ${args.command}`,
        output: `命令执行超时并已被终止。\n${combined}`,
      };
    }

    const exitCode = typeof raceResult === "number" ? raceResult : proc.exitCode ?? -1;
    return {
      title: `bash (exit=${exitCode}): ${args.command}`,
      output: `exitCode: ${exitCode}\n${combined || "(无输出)"}`,
    };
  },
});

// ============================================================================
// 汇总导出所有内置工具（数组形式，方便后续 Demo 6 按角色动态过滤白名单）
// ============================================================================

export const ALL_TOOLS: Tool.Info[] = [ListFilesTool, ReadFileTool, EditFileTool, BashTool];

/**
 * 把工具数组转成按 id 索引的 Map，方便 O(1) 查找
 *
 * 【TS 语法：`Object.fromEntries(...)`】
 * 把 `[[key1, val1], [key2, val2]]` 二维数组转成 `{ key1: val1, key2: val2 }` 对象。
 * 类比 Java Stream 的 `Collectors.toMap(Tool::getId, Function.identity())`。
 */
export const TOOL_MAP: Record<string, Tool.Info> = Object.fromEntries(
  ALL_TOOLS.map((tool) => [tool.id, tool])
);
