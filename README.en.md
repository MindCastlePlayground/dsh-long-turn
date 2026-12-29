# LongTurn for DSH

[Download](https://github.com/MindCastlePlayground/dsh-long-turn/releases/latest) · [简体中文](README.md) · [Changelog](CHANGELOG.md) · [MIT](LICENSE)

Keep execution, steering and verification in one DSH turn. The plugin keeps your chosen model, reasoning setting and approval policy. A native DSH Goal is reserved for recovery across turns.

## Install and run

Install a local `dsh-longturn-*.tgz` archive or select the plugin directory in the DSH plugin manager. The Desktop or Web preset needs Goals, the Goal Round Driver, Goal tools and the model menu. Disable the former `dsh-persistent-mode` first. Both versions share task storage. Move custom configuration to the `longturn` entry and use `/longturn` for commands.

Open **LongTurn** in the model menu. Drag the slider from Off or select **Auto-renew**. Send a task with a clear stopping condition. **Wake now** interrupts a wait. **Pause** freezes the clock and **Resume** continues the task. Home on the slider turns the mode off.

LongTurn defaults to completing the requested outcome, including necessary
repairs and verification when authorized. A diagnosis or a proposal awaiting
approval can itself be the deliverable. Full Access does not expand the task.
LongTurn works and updates independently. Other plugins may query the
`longturn/active` signal. Plugin context does not count as user feedback.

| Command | Effect |
| --- | --- |
| `/longturn on 30m` | Arm the next request. The default is 24 hours and 64 automatic rounds. |
| `/longturn on auto` · `/longturn budget auto` | Enable renewal for the next or current task. Every 12 hours during a task, reset the time remaining to 24 hours. Set a duration to switch back to a fixed deadline. |
| `/longturn on 30m text` | Enable text tools for the next task. The duration is optional. |
| `/longturn status` | Show the budget, requirement IDs, tool evidence and review notes. |
| `/longturn drop 2` | Withdraw requirement #2 when plans change or a check was inferred incorrectly. |
| `/longturn budget 1h` | Set one hour of remaining time. Units are s, m, h or d. |
| `/longturn pause` · `/longturn resume` | Freeze or resume the run. |
| `/longturn wake` | End a timer or file wait early. |
| `/longturn off` | Stop automatic work. Existing changes remain. |
| `/longturn cleanup 30` | Delete terminal records older than 30 days across the local state directory. |

## Verification

List each requirement on a separate line. For example, use `Edit` followed by a filename in backticks, then `Check command: node --test test/parser.test.js` on its own line. Include any explanation or quality criteria in the request.

LongTurn observes DSH tool results. It checks file operations and exact foreground commands with exit code zero. A later write marks earlier command checks stale. It never runs instructions extracted from user text. A successful write confirms the operation. Review the artifact to verify its contents.

For tasks consisting solely of explicit file operations or exact commands, the host removes tools from the final request after verification to prevent repeat actions. Other tasks use a fresh, tool-free request to the selected model with the task, recent feedback, proposed answer, checkpoint and evidence summaries. Feedback cancels an outstanding review. The same model may miss the same mistake twice.

Two attempts without new evidence trigger a reminder. After three attempts, a strategy review can suggest another approach. Five pause the task. A scheduled wait allows another check of the same condition.

Strategy and delivery reviews share `reviewLimit` (default 3, range 0–8). Each uses model quota and waits up to 30 seconds within the task deadline. Manual resume after review exhaustion renews this allowance. At zero, tasks requiring judgment rely on `longturn_finish`.

For models without native tools, use `/longturn on text` or list `provider/model` entries in `textOnlyModels`. The model must produce one complete JSON action with the current step token. DSH validates the arguments, handles approvals and executes the action. Tool descriptions consume context.

## Behavior

- Automatic rounds use your provider quota. Limits on time and rounds do not cap cost or kill external processes.
- With the default DSH input settings, use Ctrl+Enter to steer the current turn. Plain Enter queues the message. The model may call `longturn_finish` with evidence or a blocker before delivering its final answer.
- Up to four in-turn reminders address premature stops. Tool activity or user feedback resets the counter. If work still remains at the turn boundary, Goal recovery can run for up to 64 rounds by default. Three identical replies after normalizing whitespace without intervening tool use or user input pause the run.
- After the host declines recovery, transient throttling, overload and transport errors get up to eight extra retries of the same model step. Backoff starts near two seconds and doubles with jitter up to 60 seconds. Longer provider retry hints are respected. Too little remaining time, a hint over 24 hours or exhausted retries pause the task. Pause or stop to cancel a pending retry. The plugin leaves authentication, quota and invalid request errors to the host.
- The host supplies UTC time, deadline, original request and recent feedback after context compaction. Steering keeps the deadline intact. Use `longturn_clock` with `query` to look up saved evidence by ID, keyword, filename or tool.
- The model can use `longturn_clock`, `longturn_checkpoint`, `longturn_wait` and `longturn_watch_file`. Waiting uses time but makes no model calls. The file watcher checks creation, size and modification time. A monitor records the last observation, stop condition and delivery status. Resuming a task restores the original check time or file baseline. Offline hosts cannot check or renew.
- Checkpoints and review notes may contain task data. The record keeps up to 48 requirements and the latest 48 tool summaries. The plugin writes `STATE.md` and `run.json` under `$DSH_HOME/persistent-mode/<sessionId>/`. Eligible interrupted runs return paused. Only opt into `autoResumeAfterRestart: true` if you intend to restart work automatically.
- DSH schedules work across requests. This bundle does not use OpenAI's native persistent reasoning API.

## Development

Run `npm test` with Node 22 or later. Run `npm pack` to create the installable archive. No build or third-party npm dependencies are required.

Derived from [ZeldricXu/DSH_PersistentMode v0.11.3](https://github.com/ZeldricXu/DSH_PersistentMode/tree/21fafb01b6fae10ee1f18d655f87499ca34b81f2) under the MIT license. See [changes](CHANGELOG.md).
