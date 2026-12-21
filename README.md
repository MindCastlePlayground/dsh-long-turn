# DSH Persistent Mode (∞)

**English** | [简体中文](README.zh.md)

[![Test](https://github.com/ZeldricXu/DSH_PersistentMode/actions/workflows/test.yml/badge.svg)](https://github.com/ZeldricXu/DSH_PersistentMode/actions/workflows/test.yml)

DSH Persistent Mode is an optional plugin for DSH Desktop. It turns a task into a goal and keeps working toward it across automatic rounds until the goal is complete or the budget runs out, while holding the current model at its highest available reasoning effort.

## Features

- **Automatic multi-round execution**: the first real user message becomes the goal, and DSH's goal round driver continues it automatically. Attachment-only first messages are supported with a default objective.
- **Live panel**: the **Persistent mode** row in the model menu shows `Off`, `On`, or `Paused`. Its panel shows the active budget, remaining time, goal rounds, and Pause/Resume controls.
- **Nine-tier budget slider**: choose `30m`, `1h`, `2h`, `4h`, `8h`, `12h`, `24h`, `3d`, or `7d` above `Off`. Each active tier has its own color palette and pure-CSS motion. English labels use `30m` … `7d`; Chinese uses localized durations and ticks such as `7 天` … `7天`.
- **Continuous drag with deliberate commit**: dragging only updates a local draft. Holding still for 180 ms snaps the thumb visually to the nearest tier; releasing commits once. Budget changes while active or paused preserve the goal, rounds, and checkpoint.
- **Composer ∞ badge and border**: while active, a transparent stroked `∞` appears to the left of the model selector, colored for the current tier, together with a matching animated composer border. Both disappear when Off.
- **Quiet acknowledgements**: enable, budget change, pause, resume, and Off show a small top-center reminder. Reminders support hover-to-pause, click-to-dismiss, screen-reader announcements, and are isolated per session without covering native toasts.
- **Full slash-command feedback**: pane actions use an internal silent control channel and leave no command rows in Chat. Manually typed `/persistent ...` commands keep the native DSH command row with complete success/error output.
- **Effort guard**: enabling records the previous reasoning effort as a baseline and switches to the model's highest available effort. Manual downshifts are corrected while active, including while paused. Turning the mode off or completing the goal restores the baseline.
- **Graceful wrap-up**: at `deadlineAt - wrapUpBefore`, the prompt asks the model to stop opening new work, finish current verification, and summarize completed and remaining work. The deadline remains a hard stop.
- **Checkpoints and persistence**: `persistent_checkpoint` writes progress to `STATE.md` and `run.json`; the latest checkpoint is included in later rounds' system prompt.
- **Waiting and file watching**: the model can enter a Resting state without model calls to wait for a duration or watch a file, waking on a change, a new user message, pause, or stop.
- **Restart recovery**: after a plugin reload or a full DSH Host restart, interrupted runs recover with their checkpoint and remaining budget. Interrupted local continuable subagents are automatically cold-resumed.
- **Permissions unchanged**: Persistent Mode never changes the session permission preset or approval settings.

## Installation

Requirements:

- DSH Desktop.
- The built-in goal services: `@deepseek-ai/dsh-goal`, `@deepseek-ai/dsh-tool-goal`, and `@deepseek-ai/dsh-goal-round-driver`.
- For timed `ask_user_question` countdown cards, configure `tool-ask-user` in the active preset with `mode: timed`.
- Node.js `>=22` for local development and tests.

In DSH Desktop, open **Plugins → Add plugin** and select this plugin directory. After installing or updating, refresh the page or reopen Desktop so Host commands and updated code are loaded.

A packaged npm tarball, `dsh-persistent-mode-0.11.2.tgz`, is available under [GitHub Releases](https://github.com/ZeldricXu/DSH_PersistentMode/releases).

## Usage

1. Start or open a session.
2. Open the **model menu**, select **Persistent mode**, and drag the budget slider from `Off` to the desired budget.
3. Send the task. The plugin records the effort baseline, switches to the highest available effort, and creates the goal from the first real user message.
4. Watch the remaining time and rounds in the panel; pause, resume, or adjust the budget at any time.
5. Return the slider to `Off`, or run `/persistent off`, to stop and restore the previous effort.

### Slash commands

| Command | Description |
| --- | --- |
| `/persistent on [duration]` | Enable the mode. Uses `defaultBudget` when duration is omitted. Refuses to take over an existing incomplete goal. |
| `/persistent off` | Stop the run and pause or disarm the goal managed by this plugin. Does not auto-resume. |
| `/persistent pause` | Freeze remaining budget and pause the goal while preserving run state and checkpoint. |
| `/persistent resume` | Resume the goal using the frozen remaining budget. |
| `/persistent budget <duration>` | Update the budget and reschedule wrap-up and deadline; works while running or paused. |
| `/persistent status` | Show phase, remaining budget, deadline, goal ID, and rounds. |
| `/persistent cleanup [days]` | Remove terminal run evidence older than the given age (default 30 days); reports `Removed` and `Kept`. |

## Configuration

The defaults are suitable for most users. The plugin accepts these options:

| Option | Default | Description |
| --- | --- | --- |
| `defaultBudget` | `24h` | Budget used by `/persistent on` when no duration is supplied. |
| `defaultMaxGoalRounds` | `64` | Maximum automatic rounds for the goal. |
| `wrapUpBefore` | `5m` | How long before the deadline to enter wrap-up; `0s` disables it. |
| `watchIntervalMs` | `1000` | Poll interval in milliseconds for `persistent_watch_file`. |
| `autoReconstructSubagents` | `true` | Automatically cold-resume interrupted local continuable subagents before restoring the run. |
| `subagentRecoveryMessage` | built-in prompt | Message sent to interrupted subagents when resuming them. |
| `stateRoot` | `$DSH_HOME/persistent-mode` | Root directory for run snapshots and `STATE.md`. |

## Model tools

- `persistent_clock`: read phase, remaining time, deadline, rounds, pause state, wrap-up state, and recovery state.
- `persistent_checkpoint({ summary })`: save progress. `summary` must be non-empty and at most 16000 characters.
- `persistent_wait({ seconds, reason })`: rest for 1–86400 seconds; ends immediately on a new user message, pause, stop, or expiry.
- `persistent_watch_file({ path, timeoutSeconds, reason })`: watch an absolute file path for appearance or change and return when changed or timed out.

## Data and recovery

Run state lives under `$DSH_HOME/persistent-mode/<sessionId>/`, or `~/.dsh/persistent-mode/<sessionId>/` when `DSH_HOME` is unset.

- `STATE.md`: human-readable run status and latest progress checkpoint.
- `run.json`: snapshot used to recover after a plugin reload or Host restart, including budget, deadline, goal, rounds, pause state, and checkpoint.

Terminal evidence remains on disk after Off and can be removed with `/persistent cleanup`.

## Behavior and limits

- Persistent Mode orchestrates long-running work on the DSH side using the model's highest available reasoning effort (typically `max`). It does not depend on or claim OpenAI-native persistent reasoning; on DSH versions without a native transport, capability info reports `emulated`.
- The budget deadline is a hard stop and may interrupt an in-flight turn; `persistent_wait` or `persistent_watch_file` may end with cancellation or `AbortError`. Wrap-up only guides the model earlier and never extends the deadline.
- The effort baseline is kept in page memory and is not restored across a page refresh.
- Automatic subagent recovery applies to DSH-managed local continuable subagents. External, one-shot, already completed, and failed subagents are not rebuilt.
- Recovery delivery guarantees at most one successful resume per subagent per process; it is not cross-crash exactly-once delivery.

## Development and tests

```bash
node --test
node --check index.js
node --check client.js
```

The suite covers Host runtime, projection, control route, persistence and recovery, tool validation, client interaction and reminder layers, plus concurrent multi-run stress scenarios. CI runs on Ubuntu with Node.js 22.

See [CHANGELOG.md](CHANGELOG.md) for version history. License: [MIT](LICENSE).
