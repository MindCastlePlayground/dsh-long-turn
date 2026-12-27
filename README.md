# 持续模式 · Persistent

[下载安装包](https://github.com/MindCastlePlayground/dsh-persistent-mode/releases) · [English](README.en.md) · [MIT](LICENSE)

在 DSH 的模型菜单里给当前会话设一个时限。下一条消息会成为持续目标。DSH 在当前轮次结束后检查目标，未完成时自动发起下一轮。可以中途补充要求、暂停计时、唤醒等待或关闭模式。

## 开始使用

1. 从 [GitHub Releases](https://github.com/MindCastlePlayground/dsh-persistent-mode/releases) 下载附件里的 `dsh-persistent-mode-*.tgz`，在 DSH 插件管理器中安装。也可以选择本地插件目录。多个社区版本使用同一包名，请只启用一份。直接按名称从 npm 安装可能会得到其他作者的版本。
2. 打开会话底部的模型菜单，选择 **Persistent 模式**。把预算滑块从「关」移到所需时长。滑块支持方向键，Home 键关闭。开启后，输入框旁会出现 ∞。
3. 发送具体任务，写明完成条件。例如「修复 CSV 导出时引号转义错误。补一个含引号的样例，运行导出测试，通过后总结改动。」
4. 等待外部任务时，打开面板查看原因和倒计时。点击「立即唤醒」或发送新消息可提前结束等待，模型会重新检查当前结果。

适用于支持原生 Goal、Goal Round Driver、Goal 工具和模型菜单的 DSH Desktop 与 Web。使用现有模型、推理档和审批策略。无须单独提供密钥。自动续跑会增加模型用量，时限与轮次不能限定费用。

## 会话命令

| 命令 | 用途 |
| --- | --- |
| `/persistent on 30m` | 从现在开始计时，使用下一条消息作为目标。省略时长默认为 24 小时。 |
| `/persistent status` | 查看剩余时间、轮次和等待状态。单独输入 `/persistent` 也可以查看。 |
| `/persistent budget 2h` | 把剩余时间设为两小时。暂停时也可以调整。 |
| `/persistent pause` | 暂停续跑，冻结剩余时间。 |
| `/persistent resume` | 恢复当前目标并继续计时。 |
| `/persistent wake` | 提前结束本会话的计时等待或文件等待，保留目标。 |
| `/persistent off` | 关闭模式，停止插件续跑。已执行的操作仍然保留。 |
| `/persistent cleanup 30` | 删除超过 30 天的已结束任务记录，作用于本地状态目录中的所有会话。 |

时长用正整数加一个单位，例如 `45s`、`30m`、`2h` 或 `1d`。已有未完成的普通 Goal 时，请先处理原目标。插件不会接管它。

## 续跑与停止

- 默认最多 64 个自动轮次。用户消息不消耗这个轮数。时间足够时，截止前 5 分钟提示模型收尾。完成、阻塞、关闭、超时或耗尽轮次会停止自动续跑。在途的外部进程可能继续运行。
- 同一目标版本连续三个自动轮次给出相同短回复，且期间没有工具调用或用户介入，插件会暂停并保留进度。仅比较去掉首尾空白后不超过 4000 个字符的完整回复。
- 模型可通过 `persistent_clock` 查询时间，使用 `persistent_checkpoint` 保存进度，使用 `persistent_wait` 或 `persistent_watch_file` 等待。等待本身不请求模型，等待用时计入预算。文件等待检查路径是否出现，以及大小、修改时间有无变化。
- 插件将最近的目标、轮次恢复信息与进度保存在 `$DSH_HOME/persistent-mode/<会话 ID>/` 下的 `STATE.md` 与 `run.json`，默认根目录为 `~/.dsh`。检查点可能含任务内容。重启后，尚未过期且目标仍匹配的任务默认暂停，需主动恢复。离线期间不会继续监控。
- 这是基于 DSH 原生 Goal 的跨轮实现。插件没有接入 OpenAI 原生 Persistent 推理协议。模型负责判断目标是否完成，重要结果请查看实际工具输出。

## 配置

在 DSH 的插件配置层覆盖 `persistent-mode` 条目。默认值见 `cordis.patch.yml`。可设置 `defaultBudget`、`defaultMaxGoalRounds`、`wrapUpBefore` 和 `watchIntervalMs`。只有明确设置 `autoResumeAfterRestart: true` 才在重启后自动恢复未暂停的任务。恢复时如需禁止重建中断的本地子代理，可设置 `autoReconstructSubagents: false`。

## 来源

基于 [ZeldricXu/DSH_PersistentMode v0.11.3](https://github.com/ZeldricXu/DSH_PersistentMode/tree/21fafb01b6fae10ee1f18d655f87499ca34b81f2) 修改，沿用原作者的 MIT 许可。主要差异见 [CHANGELOG](CHANGELOG.md)。
