/**
 * ============================================================================
 * 配套语法小实验 #1：专为 Java 开发者拆解 OpenCode `permission.ts` 里的 5 个怪语法
 * ============================================================================
 *
 * 怎么用？直接运行：
 *   bun run syntax:permission
 *
 * 本文件包含 5 个相互独立、每个只有 15~25 行的微型实验，零第三方依赖！
 * 跑完看一遍控制台输出，再回头看 docs/source-reading/01-permission-ts.md，
 * 每一行 TS / Effect-TS 语法都会瞬间变得像 Java 一样好懂。
 */

// ============================================================================
// 实验 1：`readonly`、`?`、联合类型 `|`、对象展开 `{ ...obj }`
// 对应 permission.ts：
//   interface Pending { readonly request: Request; readonly agent?: string; ... }
//   { ...item.request, save: item.save }
// ============================================================================

function demo1_typesAndSpread() {
  console.log("\n=== 实验 1：readonly / 可选属性 ? / 联合类型 | / 对象展开拷贝 ===");

  // 1) 联合类型 `|`：等价于 Java enum，只能取这 3 个字符串之一
  type Reply = "once" | "always" | "reject";

  // 2) interface 里的 `readonly` 等价于 Java 的 `final` 字段（编译期禁止修改）
  //    `?` 等价于 Java 的 `@Nullable`（这个字段可以不传）
  interface PermissionRequest {
    readonly id: string;
    readonly action: string;
    readonly message?: string; // 可选字段
  }

  const req: PermissionRequest = { id: "req_1", action: "bash" };
  // req.id = "req_2"; // ❌ 取消注释会编译报错：因为 id 是 readonly（final）

  // 3) `{ ...req, message: "允许运行测试" }` 是对象展开语法：
  //    浅拷贝 req 的所有字段，并新增/覆盖 message 字段（不会改动原 req 对象！）
  //    类比 Java Record 的 `new PermissionRequest(req.id(), req.action(), "允许运行测试")`
  const reqWithMsg: PermissionRequest = { ...req, message: "允许运行测试" };

  const reply: Reply = "once";
  console.log("原对象 req       =", req);
  console.log("拷贝并覆盖后     =", reqWithMsg);
  console.log("合法联合类型值   =", reply);
}

// ============================================================================
// 实验 2：Map 的解构遍历 `for (const [id, item] of pending)`
// 对应 permission.ts 的 reply()：
//   for (const [id, item] of pending) { ... }
// ============================================================================

function demo2_mapDestructuring() {
  console.log("\n=== 实验 2：Map 遍历与 [id, item] 数组解构 ===");

  // JS/TS 的 Map 等价于 Java 的 HashMap<String, String>
  const pending = new Map<string, { action: string; cmd: string }>();
  pending.set("req_1", { action: "bash", cmd: "git status" });
  pending.set("req_2", { action: "bash", cmd: "rm -rf build" });

  // 在 Java 里遍历 Map 要写：for (Map.Entry<String, Item> entry : pending.entrySet())
  // 在 TS 里遍历 Map，每一项是一个二元组 `[key, value]`，可以直接用 `[id, item]` 一步拆开！
  for (const [id, item] of pending) {
    console.log(`  遍历到 key=${id}, action=${item.action}, cmd=${item.cmd}`);
  }
}

// ============================================================================
// 实验 3：`.pipe(f1, f2)` 到底是个啥？
// 对应 permission.ts 的 assert()：
//   Deferred.await(item.deferred).pipe(
//     Effect.catchTag(...),
//     Effect.ensuring(...)
//   )
// ============================================================================

function demo3_pipeOperator() {
  console.log("\n=== 实验 3：10 行看懂 `.pipe(步骤1, 步骤2)` 管道写法 ===");

  // 为什么 Effect-TS 喜欢写 `a.pipe(f, g)` 而不是 `g(f(a))`？
  // 很简单：嵌套函数 `addSuffix(toUpper(trim("  hello  ")))` 要从里往外倒着读，反人类！
  // `pipe` 只是把嵌套调用变成“从上往下流式顺序读”，类比 Java Stream 的 `.map().filter()`！

  // 手写一个 3 行极简 pipe：把初始值依次传给后面的函数
  function pipe<T>(value: T, ...fns: Array<(x: T) => T>): T {
    return fns.reduce((acc, fn) => fn(acc), value);
  }

  const trim = (s: string) => s.trim();
  const toUpper = (s: string) => s.toUpperCase();
  const addTag = (s: string) => `[OPEN_CODE] ${s}`;

  // 对比两种写法（结果完全一样，但 pipe 读起来从上到下极其顺眼）：
  const nested = addTag(toUpper(trim("  permission allowed  ")));
  const piped = pipe("  permission allowed  ", trim, toUpper, addTag);

  console.log("嵌套写法结果:", nested);
  console.log("pipe写法结果:", piped);
  // 回到 permission.ts：
  //   Deferred.await(d).pipe(
  //     Effect.catchTag(...),  // 相当于给它包一层 catch
  //     Effect.ensuring(...)   // 相当于再给它包一层 finally
  //   )
}

// ============================================================================
// 实验 4：为什么 OpenCode 里到处都是 `Effect.gen(function* () { const x = yield* ... })`？
// 对应 permission.ts 的：
//   const bus = yield* Bus.Service
//   const result = yield* evaluateInput(...)
// ============================================================================

function demo4_generatorDI() {
  console.log("\n=== 实验 4：15 行手写迷你 Effect，彻底看懂 `function*` 和 `yield*` ===");

  // 【核心秘密】
  // TS 普通 `async/await` 只能等 Promise，没法自动做“依赖注入（@Autowired）”和“强类型受检异常”。
  // 所以 Effect-TS 借用了 JS 的生成器语法 `function*` + `yield` 来自己造一个“超级版 async/await”！
  //
  // 下面我们用 15 行代码模拟 Effect 引擎怎么执行你的 `function*`：

  // 模拟一个“Spring 容器”（按名字存着各种 Service Bean）
  const springContainer: Record<string, unknown> = {
    BusService: { publish: (msg: string) => console.log(`  [Bus 广播] ${msg}`) },
    ConfigService: { defaultPolicy: "ask" },
  };

  // 模拟 Effect.run：一步步驱动生成器，每遇到 `yield "某个Bean名"`，就从容器里拿出来塞回去！
  function runWithDI(genFn: () => Generator<string, string, any>): string {
    const iterator = genFn();
    let step = iterator.next(); // 启动生成器，跑到第一个 yield 处暂停
    while (!step.done) {
      const requestedBeanName = step.value; // 拿到 yield 抛出来的依赖名
      const bean = springContainer[requestedBeanName]; // 从“Spring 容器”取出 Bean
      step = iterator.next(bean); // 把 Bean 注入回 `const xxx = yield ...` 的左侧，继续往下跑！
    }
    return step.value;
  }

  // 👇 看！这就跟 OpenCode 源码里的 `Effect.gen(function* () { ... })` 长得一模一样！
  const finalResult = runWithDI(function* () {
    // 你可以把 `yield "BusService"` 直接脑内翻译成 Java 的 `@Autowired BusService bus;`
    const bus = (yield "BusService") as { publish: (m: string) => void };
    const config = (yield "ConfigService") as { defaultPolicy: string };

    bus.publish(`当前默认权限策略是: ${config.defaultPolicy}`);
    return "依赖注入 + 业务执行完成！";
  });

  console.log("  生成器返回值:", finalResult);
}

// ============================================================================
// 实验 5：零黑盒跑一遍 `Deferred`（CompletableFuture）的“挂起 -> 1秒后唤醒”
// 对应 permission.ts 的：
//   Deferred.make() / Deferred.await() / Deferred.succeed() / Deferred.fail()
// ============================================================================

/**
 * 用原生 Promise 手写一个 10 行版 Deferred —— 让你亲眼看到它跟 Java CompletableFuture 完全等价！
 */
class MiniDeferred<T> {
  // 保存“兑现支票”和“作废支票”的遥控器函数
  // `!`（非空断言）告诉 TS：这两个字段我会在 constructor 里立刻赋值，别报未初始化错误
  private resolveFn!: (value: T) => void;
  private rejectFn!: (reason: Error) => void;
  public readonly promise: Promise<T>;

  constructor() {
    // 创建一张“未完成的支票”，把遥控器 resolve / reject 提取出来存好
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolveFn = resolve;
      this.rejectFn = reject;
    });
  }

  /** 等价于 Java 的 future.complete(value) / Effect 的 Deferred.succeed */
  succeed(value: T): void {
    this.resolveFn(value);
  }

  /** 等价于 Java 的 future.completeExceptionally(err) / Effect 的 Deferred.fail */
  fail(err: Error): void {
    this.rejectFn(err);
  }
}

async function demo5_deferredSuspendAndResume() {
  console.log("\n=== 实验 5：亲眼看 Deferred (CompletableFuture) 挂起 -> 外部唤醒 ===");

  // 模拟 permission.ts 的 pending 池：Map<requestId, MiniDeferred>
  const pending = new Map<string, MiniDeferred<string>>();

  // 场景 A：人类 600ms 后点击“允许”
  const reqId1 = "req_allow_1";
  const deferred1 = new MiniDeferred<string>();
  pending.set(reqId1, deferred1);

  console.log("  [场景 A - Agent] 准备执行 rm test.log，先挂起等人类审批...");
  // 模拟 600ms 后，前端 Controller 收到人类点击“同意”的 HTTP 请求，调用 reply()
  setTimeout(() => {
    console.log("  [场景 A - 人类 ] 600ms 后点击了 [✅ 允许一次]，调用 deferred.succeed()！");
    pending.get(reqId1)?.succeed("ALLOW_ONCE");
    pending.delete(reqId1);
  }, 600);

  // ★ Agent 线程就安静挂起在这里（对应 permission.ts 的 `yield* Deferred.await(item.deferred)`）
  const decision = await deferred1.promise;
  console.log(`  [场景 A - Agent] 瞬间苏醒！收到审批结果: ${decision} -> 继续执行命令 ✅\n`);

  // 场景 B：人类 400ms 后点击“拒绝 + 留言纠偏”（对应 permission.ts 的 CorrectedError）
  const reqId2 = "req_reject_2";
  const deferred2 = new MiniDeferred<string>();
  pending.set(reqId2, deferred2);

  console.log("  [场景 B - Agent] 准备执行 git push --force，先挂起等人类审批...");
  setTimeout(() => {
    console.log("  [场景 B - 人类 ] 400ms 后点击了 [❌ 拒绝]，附言: '禁止强推，请改用普通 push'！");
    pending.get(reqId2)?.fail(new Error("CorrectedError: 禁止强推，请改用普通 push"));
    pending.delete(reqId2);
  }, 400);

  try {
    await deferred2.promise;
  } catch (err) {
    console.log(
      `  [场景 B - Agent] 捕获到人类纠偏反馈 -> "${err instanceof Error ? err.message : err}"，喂回给大模型改方案！`
    );
  }
}

// ============================================================================
// 依次运行 5 个小实验
// ============================================================================

demo1_typesAndSpread();
demo2_mapDestructuring();
demo3_pipeOperator();
demo4_generatorDI();
await demo5_deferredSuspendAndResume();
console.log("\n🎉 5 个语法小实验全部跑完！现在再回头看 docs/source-reading/01-permission-ts.md 试试吧！\n");
