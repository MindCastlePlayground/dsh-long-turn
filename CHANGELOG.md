# Changelog

## [0.15.0-hub.3]

- Distinguish user input and Goal rounds from plugin context without requiring specific plugins.

## [0.15.0-hub.2]

- Share the active session signal with Stop That Shit. Keep scope reminders separate from human feedback and preserve the user's requested stopping point across recovery and review.
- Defer checks for actions that the user explicitly reserved for approval.

## [0.15.0-hub.1]

- Track user requirements and observed DSH tool results across compaction and restart. Invalidate stale command checks, retrieve prior evidence with `longturn_clock` and withdraw obsolete checks with `/longturn drop`.
- Accept verified plain answers, request bounded tool-free reviews for open-ended work, and cancel stale reviews on feedback. Show the check counts and review state in the model menu.
- Detect repeated calls and failures, suggest a different approach and pause unproductive loops. Preserve intentional monitoring across waits.
- Add opt-in text tool requests for models without native tool calling. Keep execution and approval in DSH.

## [0.14.0-hub.1]

- Rename the DSH package to `dsh-longturn` and the command to `/longturn`. Use `longturn` for configuration and `longturn_*` for tools. Keep the existing task directory for upgrades.
- Keep productive work in one turn. Reset the idle counter on tool use and user steering. Pause on three identical idle replies.
- Restore time, task and feedback after compaction. Add opt-in 24-hour windows that renew every 12 hours, including during waits. Keep explicit durations fixed.
- Show the last check, delivery status and stop condition. Preserve scheduled checks and file metadata across pause and restart. Resume monitoring before scheduling recovery work.

## [0.13.0-hub.1]

- Keep work and feedback in one DSH turn. Add `persistent_finish` and reserve Goal creation for recovery across turns.
- Retry transient provider failures at the failed step on DSH 0.3 and 0.4. Show backoff, respect cancellation and pause when retries are exhausted.

## [0.12.0-hub.1]

- Based on ZeldricXu/DSH_PersistentMode v0.11.3 (MIT). Keeps the selected model and effort, including models without effort settings.
- Pauses recovered work by default. The native Goal resume button now resumes the time budget.
- Shows the wait reason and countdown. Wake a pending wait in the panel or with /persistent wake.
- Pauses after three consecutive identical tool-free automatic replies. Requests verification before marking a goal complete.

## [0.11.3] - 2026-12-21

### Changed
- Standardized every budget label on compact `m` / `h` / `d` notation in all UI languages. Chinese and English both show ticks `30m` … `7d`, selected values such as `7d`, custom values such as `45m` or `1h30m`, and compact units in reminder copy and accessibility labels.
- Removed the language-specific budget-label distinction from the English and Chinese READMEs.

### Verification
- 330 automated tests pass locally and on Ubuntu with Node.js 22.

## [0.11.2] - 2026-12-21

### Fixed
- **Localized budget ticks**: Chinese UI now labels every slider tick in Chinese (`30分钟`, `1小时`, …, `3天`, `7天`) instead of showing raw command tokens such as `7d`. The selected budget value uses the same localized units (`7 天`), and English keeps compact `30m` … `7d` labels.
- Superseded by 0.11.3: budget values and ticks now use compact `m` / `h` / `d` notation in every language.
- Added regression coverage for all ten tick labels and the selected value in both Chinese and English.

### Documentation
- Rewrote the [English](README.md) and [简体中文](README.zh.md) READMEs as concise user documentation covering features, installation, usage, configuration, data, limits, and development.
- Removed internal review notes, spike notes, plans, verification logs, generated layout diagnostics, and historical preview assets from the published repository.

### Verification
- 330 automated tests pass locally and on Ubuntu with Node.js 22.

## [0.11.1] - 2026-12-21

### Fixed
- Opening the Persistent pane no longer fails with `cannot get property "fetch" without inject` on real Cordis contexts. The optional `ctx.fetch` test seam is now probed defensively before using browser `window.fetch` or the legacy command fallback.

### Verification
- Added a regression test with a throwing `ctx.fetch` getter.

## [0.11.0] - 2026-12-21

### Added
- Owner-only silent HTTP control route `/persistent-mode/control` for reading runtime status and executing `on`, `off`, `pause`, `resume`, and `budget` without writing command records to the session log.
- Client runtime-state cache with GET hydration and 1500 ms polling while active.
- Hover pause and click dismissal for reminders, a persistent visually hidden `aria-live` region, `forced-colors` styling, per-session reminder ownership, and neutral accents for custom-budget pause/resume reminders.
- Compact composer badge margins below 560 px.

### Changed
- Pane actions no longer call `remote.commands.execute()` or enter the transcript.
- Removed the `conversation.chat.commandview` override, restoring native DSH command-row feedback for manually typed `/persistent ...` commands.
- Moved reminders below the native toast lane (`top: 96px`, `z-index: 1090`).

## [0.10.1] - 2026-12-19

### Changed
- Moved the transparent stroked `∞` badge to the left of the model selector so toggling Persistent does not shift the model trigger or its anchored menu.
- Refined the ∞ stroke and composer border per tier.

## [0.10.0] - 2026-12-19

### Added
- Fading in-app reminders for pane actions, with tier-colored accents and localized copy.

### Changed
- Hid UI-origin `/persistent` command rows from Chat. This behavior was superseded in 0.11.0 by the silent control channel and restored native manual command feedback.

## [0.9.5] - 2026-12-18

### Added
- Minimal transparent stroked `∞` input badge and tier-matched animated composer border.

## [0.9.0] – [0.9.4] - 2026-12-18

### Added
- Nine per-tier palettes and animations for the composer badge and border.
- Custom-budget display, paused-state styling, and localized badge accessibility labels.

## [0.8.0] - 2026-12-18

### Added
- Animated budget slider with ten visual levels (`Off` plus nine budgets) and reduced-motion support.

## [0.7.0] – [0.7.2] - 2026-12-18

### Added
- Redesigned model-menu pane and live budget slider with continuous dragging, idle visual snapping after 180 ms, and commit on release, keyup, blur, or direct change.
- Pause/Resume controls and effort-baseline restoration fixes.

## [0.6.0] - 2026-12-18

### Added
- Automatic cold-resume of interrupted local continuable subagents before restoring the root goal.

## [0.5.0] - 2026-12-18

### Added
- Restart recovery with preserved checkpoint, budget, and goal, plus graceful wrap-up before the deadline.

## [0.4.0] - 2026-12-18

### Added
- Pause and resume with frozen remaining budget.
- Persistent system prompt, `persistent_clock`, and checkpoint precedence.
- Live budget updates (`/persistent budget`), rounds display, and restart recovery.

## [0.3.0] - 2026-12-18

### Added
- Timed `ask_user_question` integration, `persistent_wait` and `persistent_watch_file` Resting tools, and reload recovery.

## [0.2.0] - 2026-12-18

### Added
- `persistent_checkpoint`, `STATE.md` and `run.json` persistence, `persistent_wait`, evidence cleanup, and permission reporting.

## [0.1.0] - 2026-12-18

### Added
- Initial Persistent Mode plugin: model-menu panel, goal creation, automatic rounds, effort guard, persistent tools, pause/resume, and restart restoration.
