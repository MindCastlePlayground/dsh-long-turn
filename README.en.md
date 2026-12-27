# Persistent mode for DSH

[Download](https://github.com/MindCastlePlayground/dsh-persistent-mode/releases) · [简体中文](README.md) · [MIT](LICENSE)

Set a time limit in the model menu and send your goal. DSH can keep working in the same session across native Goal rounds. Steer the task by sending another message. The plugin keeps your chosen model, reasoning setting and approval policy.

## Install and run

Download the `dsh-persistent-mode-*.tgz` asset from [GitHub Releases](https://github.com/MindCastlePlayground/dsh-persistent-mode/releases). Install it in the DSH plugin manager or select the local plugin directory. Several projects use the same package name. Enable only one version. The standard Desktop or Web preset needs Goals, the Goal Round Driver, Goal tools and the model menu.

Open **Persistent mode** in the model menu. Drag the slider from Off or use the arrow keys. The next request becomes the goal. The panel shows the remaining time, rounds and any pending wait. **Wake now** interrupts a wait. **Pause** freezes the clock. **Resume** continues the same goal. Home on the slider turns the mode off.

| Command | Effect |
| --- | --- |
| `/persistent on 30m` | Arm the next request. The default is 24 hours and 64 automatic rounds. |
| `/persistent status` | Show the remaining time and rounds. |
| `/persistent budget 1h` | Set one hour of remaining time. Units are s, m, h or d. |
| `/persistent pause` · `/persistent resume` | Freeze or resume the run. |
| `/persistent wake` | End a timer or file wait early. |
| `/persistent off` | Stop automatic work. Existing changes remain. |
| `/persistent cleanup 30` | Delete terminal records older than 30 days across the local state directory. |

## Behavior

- Automatic rounds use your provider quota. Limits on time and rounds do not cap cost or kill external processes. The model decides when the goal is complete.
- Three consecutive automatic rounds with the same reply of up to 4,000 characters and no tool use or user input pause the run. Add guidance before resuming.
- The model can use `persistent_clock`, `persistent_checkpoint`, `persistent_wait` and `persistent_watch_file`. Waiting uses time but makes no model calls. The file watcher checks creation, size and modification time.
- Checkpoints may contain task data. The plugin writes `STATE.md` and `run.json` under `$DSH_HOME/persistent-mode/<sessionId>/`. Eligible interrupted runs return paused. Only opt into `autoResumeAfterRestart: true` if you intend to restart work automatically.
- DSH schedules work across requests. This bundle does not use OpenAI's native persistent reasoning API.

## Development

Run `npm test` with Node 22 or later. Run `npm pack` to create the installable archive. No build or third-party npm dependencies are required.

Derived from [ZeldricXu/DSH_PersistentMode v0.11.3](https://github.com/ZeldricXu/DSH_PersistentMode/tree/21fafb01b6fae10ee1f18d655f87499ca34b81f2) under the MIT license. See [changes](CHANGELOG.md).
