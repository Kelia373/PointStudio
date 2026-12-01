# ADR 0008 · 接入 Agent CLI 作为并列的第二条执行引擎

- 状态：**待确认**
- 日期：2026-12-01
- 决策人：Alpha
- 关联：`ADR 0005`（模型接入为独立实现口）、`ADR 0006`（以 Agent 为中心的装配模型）、`ADR 0007`（统一注册表）

---

## 一、背景

`ADR 0005` 把模型接入收敛成一条 `ChatProvider` 接缝：上层只认 `streamChat()`，每个平台一个实现文件。目前这条引擎具备的是**一次问答**的能力——发消息、收流式文本，仅此而已。

但 `docs/04` 的功能地图里，M3 之后的产品形态是「Agent 工作台」：Agent 要能读写文件、跑命令、自我纠错、多轮推进。这些能力在 `ChatProvider` 这条线上**需要从零实现**（工具协议、执行循环、ACI 防错、权限拦截）。而本机已经装着的 Coding Agent CLI（Command Code / Claude Code / Codex / OpenCode…）**已经把这些做了几年**。

同时，实证研究发现（`_local/learning/03` 与 `_local/notes/2026-12-01-orca-module-map.md`，基于 Orca 1.4.x 源码）：**同类产品 Orca 完全不自研 L1/L3，全部工作量投在「让多个 CLI 在一个工作台里可观察、可介入、可编排」。**

因此本 ADR 要决策的是：**PointStudio 要不要、以及怎样接入 CLI 作为第二条执行引擎。**

---

## 二、决策

### 1. 引入 `node-pty` 作为唯一的运行时新增依赖

| 项 | 内容 |
|---|---|
| 依赖 | `node-pty@^1.1.0` |
| 构建依赖 | `@electron/rebuild@^4.2.1`（把原生模块编译到 Electron ABI） |
| 为什么**不可替代** | CLI 是 TUI 程序，需要真正的伪终端（`isatty` 为真、有窗口尺寸、能发控制序列）。`child_process` 只能给管道，TUI 会立刻降级成非交互模式或直接拒绝启动 |
| 为什么**这个版本** | 与本机 Electron 45.4.1 的 ABI 组合已被 Orca 在 45 个 CLI 上验证；两边 Electron 主版本一致（Orca 45.4.1 / 本项目 ^45.4.1），风险最低 |
| 许可与体积 | MIT；原生模块，按包管理器正常安装 |

### 2. CLI 引擎与 `ChatProvider` **并列**，不合并

```
                    ┌── ChatProvider（现有）── API 直连，一次问答
上层（services/ipc）─┤
                    └── CliRuntime（新增）── 拉起 CLI，多轮自治执行
```

**不合并的理由**：

| 维度 | `ChatProvider` | `CliRuntime` |
|---|---|---|
| 输入 | 消息数组 | 一段文本（送进终端） |
| 输出 | `AsyncIterable<string>` 文本增量 | 字节流 + hook 事件流 |
| 生命周期 | 一次请求 | 一个长驻进程 |
| 失败模式 | HTTP 错误码 | 进程崩溃 / 挂起 / 死不掉 |
| 取消 | `AbortSignal` | 要发信号 + 等进程树清干净 |

把两者塞进同一个接口，会让 `ChatProvider` 长出 `start() / kill() / onEvent()` 这些它不需要的方法，违反 `ADR 0005`「一个接缝只做一件事」的初衷。

**上层如何选择**：由装配层（`src/main/index.ts`）决定用哪条引擎，`services` 拿到的是已经装好的实现。**不在 `services` 里写 `if (isCli)`**——这是 `main-architecture.md` §2.3「禁止版本判断」的同款红线。

### 3. 代码落在 `src/main/ai/cli/`，**不新开顶层目录**

依据 `docs/references/architecture/main-architecture.md` §4「顶层集合是封闭的」：

> 与 AI 本质相关（模型、工具、智能体、领域模型）→ `ai`

CLI 托管属于「与 AI 本质相关」，因此归入 `ai/`。**预期结构**：

```
src/main/ai/cli/
  types.ts        ← 纯类型：启动配置、投递四态、事件 DTO
  catalog.ts      ← 每 CLI 的适配数据（对应 Orca 的 tui-agent-config）
  ptyHost.ts      ← 拉进程、转发输入输出、判生死
  hookServer.ts   ← 反向事件接收（本地 HTTP）
```

**依赖方向**：`ai/cli` 只能依赖 `utils`；不得 import `electron`（平台能力由外壳注入，对齐 `ai` 包 README 的硬约束）。

### 4. 投递结果用**四态**，不用布尔

```ts
export type PromptDisposal =
  | 'journaled'            // 我们自己的日志收到了（可确认）
  | 'handed-to-terminal'   // 写进 PTY 了（不可确认）
  | 'unconfirmed'          // 该送但没证据（崩溃时按此存，避免重复投递）
  | 'not-delivered'        // 明确没送
```

**理由**（来自 Orca `agent-launch-prompt-delivery.ts` 的实现注释）：

> PTY writes prove handoff, not consumption.

往终端写字节，只证明「交出去了」，不证明「被吃进去了」。如果只返回 `boolean`，调用方会拿 `true` 当「已送达」，产生一批「说了但没生效」的幽灵状态——而这正是最难排查的失败模式。

### 5. 首期只接一个 CLI，`Command Code`

| 项 | 内容 |
|---|---|
| 目标 CLI | `command-code`（本机已验证：v1.93.5、已登录、Node v26 满足 ≥22） |
| 注入方式 | `argv`（`command-code --trust "提示词"`），**成本最低的一档** |
| 必须带的参数 | `--trust`——官方文档明确：首次启动会弹「是否信任此目录」，不关掉它会吞掉注入的文本 |
| 平台注意 | 原生 Windows 上短别名是 `cmdc`（`cmd` 被系统命令壳占用）；代码一律用完整名 `command-code` |

**不一次接多个**：每接一个 CLI 要复制 4 类资产（启动配置 / 进程识别 / ACP dialect / 账号用量），Command Code 这一档约 390 行，而 Claude Code 是 2.9 万行。**必须先证明骨架能扛住一个，再谈第二个。**

---

## 三、要动的东西

### 新增

| 路径 | 内容 |
|---|---|
| `src/main/ai/cli/types.ts` | `AgentLaunchConfig` / `PromptDisposal` / `CliRuntimeEvent` |
| `src/main/ai/cli/catalog.ts` | Command Code 一条配置 |
| `src/main/ai/cli/ptyHost.ts` | PTY 生命周期 |
| `src/main/ai/cli/hookServer.ts` | 本地 hook 接收 |
| `src/main/ipc/cli.ts` | IPC 路由 |
| `src/main/services/cliRunService.ts` | 编排一次 CLI 运行（对齐 `services` 命名惯例） |
| `src/shared/types/ipc.ts` 新段落 | `CLI_CHANNELS` + DTO |

### 修改

| 路径 | 改动 |
|---|---|
| `src/main/index.ts` | 注册 `registerCliIpc`（只加装配，不改既有） |
| `src/preload/index.ts` | 暴露 `pointstudio.cli` 子 API |
| `package.json` | 新增两个依赖 |

### 不动（明确禁区）

- `src/main/ai/providers/` 及其测试——**一行不改**
- `src/main/ai/agent/`、`src/main/services/agentLoop.ts`
- `src/main/services/chatFlow.ts` / `chatEngine.ts`
- 所有既有 IPC 通道与 DTO
- `docs/` 里已编号的 00–04 文档

---

## 四、风险与回滚

| 风险 | 概率 | 处置 |
|---|---|---|
| `node-pty` 编译不过 Electron ABI | **低**（同版本组合已被 Orca 验证） | 独立第一步验证；不通就停下，本 ADR 作废，其余不动 |
| 工作区 ACL 导致进程静默失败 | 中 | 已知坑：`icacls <dir>` 查有没有 `S-1-4-`（记录在 `AGENTS.md`） |
| hook 需要用户手动配置 | 高 | 首次运行由主进程自动写 `.commandcode/settings.json`，并在界面提示 |
| CLI 更新后参数变化 | 低 | 适配数据集中在 `catalog.ts` 一处，改一行 |
| 界面复杂度失控 | 中 | 首期只做「能显示输出 + 能输入」的黑框，不做 Markdown / 气泡 / 样式 |

**整体回滚**：删除 `src/main/ai/cli/`、`src/main/ipc/cli.ts`、`src/main/services/cliRunService.ts`，从 `package.json` 移除两个依赖，撤销 `index.ts` / `preload` 各一处注册。**因为完全并列，现有功能零影响。**

---

## 五、验收判据

首期完成时必须同时成立：

| # | 判据 | 可观测 |
|---|---|---|
| 1 | 能启动 `command-code`，且能确认前台确实是它 | 进程名 + pid 可查 |
| 2 | 能送一段提示词，且返回四态之一 | 返回值 + 界面提示 |
| 3 | 能判断进程真的退出 | 退出码 + 进程树清理 |
| 4 | 能收到至少一条 hook 事件 | 事件流里出现 `tool_name` |
| 5 | 既有功能零回归 | `node tests/js/all.test.ts` 全绿、tsc 0、build 通过 |

---

## 六、不做什么（以及为什么）

| 不做 | 原因 |
|---|---|
| 自研工具集（glob/grep/patch/shell） | CLI 已内置且打磨多年；重写等于用一个人的时间和整个行业比 |
| 自研 ReAct 循环 | 循环在 CLI 里；我们要做的是状态、权限、编排，聚合在 `ai/cli` 与后续 `services` |
| 一次接 45 个 CLI | 每接一个都是独立工作量；先证明骨架 |
| ACP 协议支持（首期） | Command Code 用 `argv` + hook 已够用；ACP 留给需要结构化事件时再加 |
| 复用 `ChatProvider` 接口 | 两者的生命周期与失败模式本质不同，强行统一会让接口长出不需要的方法 |
| 在 `services` 里按引擎分支 | 违反 `main-architecture.md` §2.3；选择由装配层做 |

---

## 七、后续增量（不在本 ADR 范围，仅备案）

1. 真生死判定（pid 回收防护、子进程树清理）
2. 第二档注入方式（`stdin-after-start`）
3. 第二个 CLI（验证「配置驱动」是否真能复用）
4. 用 scripted 假 CLI 替代真 CLI 做测试
5. ACP 通道（需要结构化事件时）
6. 审批中继（hook 拦截 → 界面卡片 → 回写）
