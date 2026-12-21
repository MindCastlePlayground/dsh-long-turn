# DSH Persistent 模式（∞）

[English](README.md) | **简体中文**

[![Test](https://github.com/ZeldricXu/DSH_PersistentMode/actions/workflows/test.yml/badge.svg)](https://github.com/ZeldricXu/DSH_PersistentMode/actions/workflows/test.yml)

DSH Persistent 模式是 DSH Desktop 的可选插件。它把任务转为一个目标，在预算耗尽或目标完成之前自动进行多轮持续工作，同时保持当前模型的最高可用推理档。

## 功能

- **自动多轮推进**：首条真实用户消息会被转换为目标，由 DSH 的 goal round driver 自动续跑。纯附件消息也能启动，只需补充任务的附件会使用默认目标描述。
- **实时面板**：模型菜单中的 **Persistent 模式** 行显示 `Off`、`On` 或 `Paused`。面板展示当前预算、运行中的剩余时间、目标轮次，以及暂停/继续按钮。
- **九档预算滑块**：支持 `30 分钟`、`1 小时`、`2 小时`、`4 小时`、`8 小时`、`12 小时`、`24 小时`、`3 天`、`7 天` 九个预算档位。中文界面显示本地化时长与刻度（如 `7 天`、`7天`），英文界面使用 `30m` … `7d`。每个档位有独立的配色与纯 CSS 动效。
- **连续拖动与实时调档**：拖动时只更新本地草稿，停稳 180ms 后进行纯视觉吸附，松开时才提交。运行中或暂停时可以调整预算，已有的目标、轮次与检查点会保留。
- **输入框 ∞ 徽标与描边**：激活时，模型选择器左侧显示与预算档位同色的透明描线 `∞`，并显示同档位配色的输入框描边；关闭时不显示徽标或描边。
- **简洁的操作反馈**：开启、调档、暂停、继续与关闭以顶部小提醒反馈。提醒支持悬停暂停、点击关闭和读屏播报，并按会话隔离，不会与原生 Toast 重叠。
- **完整命令日志**：面板操作通过内部静默控制通道执行，不产生对话命令记录；手动输入的 `/persistent ...` 命令则保留 DSH 原生命令行的完整成功/错误反馈。
- **Effort guard**：开启时记录原推理档并切换到当前模型最高可用档位。激活期间（包括暂停时）手动降档会被自动纠正；关闭或目标完成后恢复原来的推理档。
- **优雅收尾**：到达 `deadlineAt - wrapUpBefore` 时进入 wrap-up 阶段，提示模型停止开启新任务、完成当前验证并总结已完成与未完成的事项。截止时间到达后强制停止。
- **检查点与持久化**：`persistent_checkpoint` 将进度写入 `STATE.md` 与 `run.json`，检查点会进入后续轮次的系统提示词。
- **等待与文件监视**：模型可以在不消耗模型调用的 Resting 状态中等待一段时间或监视文件变化，并在用户发来新消息、暂停或停止时被唤醒。
- **重启恢复**：插件重载或 DSH Host 重启后，会自动恢复被中断的运行、检查点与剩余预算；被中断的本地 continuable 子代理也会自动 cold-resume。
- **权限不变**：开启 Persistent 模式不会改变会话的权限 preset 或审批设置。

## 安装

要求：

- DSH Desktop。
- 启用内置的 goal 服务：`@deepseek-ai/dsh-goal`、`@deepseek-ai/dsh-tool-goal`、`@deepseek-ai/dsh-goal-round-driver`。
- 若要使用带倒计时的 `ask_user_question` 卡片，请在当前 preset 中将 `tool-ask-user` 配置为 `mode: timed`。
- 本地开发与测试需要 Node.js `>=22`。

在 DSH Desktop 中打开 **Plugins → Add plugin**，选择本插件目录。安装或更新插件后，请刷新页面或重开 Desktop，以确保 Host 命令与新代码已加载。

也可以使用 [GitHub Releases](https://github.com/ZeldricXu/DSH_PersistentMode/releases) 中的 npm 包 `dsh-persistent-mode-0.11.2.tgz`。

## 使用

1. 新建或打开一个会话。
2. 打开**模型菜单**，点击 **Persistent 模式**，把预算滑块从 `Off` 拖到所需档位。
3. 输入任务并发送。插件会记录 effort baseline、切换到最高可用推理档，并在首条真实用户消息后创建目标。
4. 运行过程中可在面板中查看剩余时间与轮次，并随时暂停、继续或调整预算。
5. 将滑块拨回 `Off`，或在输入框中执行 `/persistent off`，即可停止并恢复原来的推理档。

### 斜杠命令

| 命令 | 说明 |
| --- | --- |
| `/persistent on [duration]` | 开启模式。省略时长时使用 `defaultBudget`；不会抢占已有的未完成目标。 |
| `/persistent off` | 停止运行并暂停或解除由本插件管理的目标；不会自动恢复。 |
| `/persistent pause` | 冻结剩余预算并暂停当前目标；保留运行状态与检查点。 |
| `/persistent resume` | 以冻结的剩余预算继续运行。 |
| `/persistent budget <duration>` | 调整预算并重新安排收尾与截止时间；运行中、暂停时均可使用。 |
| `/persistent status` | 查看阶段、剩余预算、截止时间、目标 ID 与轮次。 |
| `/persistent cleanup [days]` | 清理超过指定天数（默认 30 天）的终态运行证据，返回 `Removed` 与 `Kept` 数量。 |

## 配置

可在插件配置中调整以下选项；默认值通常已经适用。

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `defaultBudget` | `24h` | `/persistent on` 未指定时长时使用的预算。 |
| `defaultMaxGoalRounds` | `64` | 目标的最大自动轮次。 |
| `wrapUpBefore` | `5m` | 在截止前多久进入收尾阶段；设为 `0s` 可关闭。 |
| `watchIntervalMs` | `1000` | `persistent_watch_file` 的轮询间隔（毫秒）。 |
| `autoReconstructSubagents` | `true` | 是否在恢复运行前自动 cold-resume 被中断的本地 continuable 子代理。 |
| `subagentRecoveryMessage` | 内置提示 | 发送给被中断子代理的恢复消息。 |
| `stateRoot` | `$DSH_HOME/persistent-mode` | 运行快照与 `STATE.md` 的存储根目录。 |

## 模型可用工具

- `persistent_clock`：查看阶段、剩余时间、截止时间、轮次、暂停状态、收尾状态与恢复状态。
- `persistent_checkpoint({ summary })`：保存当前进度。`summary` 必须非空且不超过 16000 字符。
- `persistent_wait({ seconds, reason })`：等待 1–86400 秒；有新用户消息时立即结束等待。
- `persistent_watch_file({ path, timeoutSeconds, reason })`：监视一个绝对文件路径的出现或变化，超时或文件变化时返回。

## 数据与恢复

运行状态保存在 `$DSH_HOME/persistent-mode/<sessionId>/`；未设置 `DSH_HOME` 时使用 `~/.dsh/persistent-mode/<sessionId>/`。

- `STATE.md`：人类可读的运行状态与最新进度检查点。
- `run.json`：用于插件重载或 Host 重启后恢复的快照，包括预算、截止时间、目标、轮次、暂停状态与检查点。

关闭模式后，终态证据仍保存在磁盘上，可通过 `/persistent cleanup` 清理。

## 行为与限制

- 本插件在 DSH 侧编排持续工作，推理使用当前模型可用的最高档位（通常是 `max`）。它不依赖、也不声称使用 OpenAI 原生的 Persistent reasoning；在没有原生传输的 DSH 版本中，`persistent_clock` 的能力信息会如实标记为 `emulated`。
- 预算到期是硬停止，可能中断正在执行的 turn；`persistent_wait` 或 `persistent_watch_file` 可能以取消或 `AbortError` 结束。Wrap-up 只提前提示模型收尾，不会延长截止时间。
- Effort baseline 保存在当前页面内存中，刷新页面后不会跨刷新恢复开启前的推理档。
- 自动子代理恢复适用于由 DSH 管理且可继续的本地子代理。外部子代理、one-shot、已完成的子代理以及恢复失败的子代理不会被重建。
- 恢复消息在每个进程中每个子代理至多成功发送一次，不是跨崩溃的 exactly-once 投递。

## 开发与测试

```bash
node --test
node --check index.js
node --check client.js
```

测试覆盖 Host 运行时、投影、控制路由、持久化与恢复、工具校验、客户端交互与提醒层，以及多运行并发压力场景。CI 在 Ubuntu + Node.js 22 上运行。

版本历史见 [CHANGELOG.md](CHANGELOG.md)。许可：[MIT](LICENSE)。
