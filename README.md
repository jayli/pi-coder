# @bachi/pi-coder

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/@bachi/pi-coder.svg)](https://www.npmjs.com/package/@bachi/pi-coder)

A complete [Pi](https://pi.dev) coding-agent environment packaged for npm: **47 extensions**, **5 themes**, a theme-authoring skill, and the global config files that make them work together.

This is a working setup, not a collection of demos. Every extension is used daily, and each one documents the pi internals it depends on in its own file header — including the failure that motivated it and the things that look like they could be simplified but cannot be.

**Specially adapted for [Rex](https://www.superlogical.com/rex): pi-coder is at its best in the Rex terminal.**

- Repository: <https://github.com/jayli/pi-coder>
- Issues: <https://github.com/jayli/pi-coder/issues>

## Optimized for Rex

**This package is specially adapted for [Rex](https://www.superlogical.com/rex)**, the libghostty-based terminal from the Ghostty team. Using pi-coder inside Rex gives you the best experience — several parts of it were built and measured against Rex's own behaviour, so it looks and feels best there. It still runs in any other terminal; Rex is simply where it was tuned.

![Three pi-coder sessions side by side in Rex](https://cdn.jsdelivr.net/gh/jayli/pi-coder@main/assets/rex-three-sessions.png)

**Three sessions side by side in Rex**.

## Sessions can talk to each other

**Subagents are gone, replaced by subsessions through [`connect/`](extensions/connect/).** A linked session is a full pi session with its own context, tools and transcript, so it is a peer rather than a child that has to be spawned and reaped — it has become the everyday, must-have replacement for subagents.

Two pi sessions on the same machine can be linked: `/link` lists the sessions in this directory that are actually reachable and pairs you with the one you pick, `/send <message>` hands a message to the peer, and its answer comes back into your session. Plain input always stays local, and the input box border takes a shared color while a pair is linked. Best used in [Rex](https://www.superlogical.com/rex), where the sessions sit side by side in their own windows.

## What it looks like

A startup header, a statusline (main row, status row, and a `   └ ` prompt/tip context row), a `›` prompt, and a diff renderer that paints whole lines.

The header's title line is `pi v0.99.2 (deepseek-flash-qd with max effort)` — the version followed by the **current model and thinking level**, read live so `/model` and `shift+tab` are reflected on the next frame. The startup list is pruned **entirely** — `[Context]`, `[Skills]`, `[Prompts]`, `[Extensions]` and `[Themes]` are all dropped, leaving nothing above the transcript.

The statusline's main row shows model/thinking level, context usage, and the git branch with its diff stat (`⌥ main (+12 -3)`); its second row carries extension statuses (`plan-mode` first, then `cwd-statusline` and `rewind`) and the background-task dock; its third row carries the turn reading + `✦ …` prompt summary while a turn runs and a rotated `Tip: …` when idle. Colors come from the active theme rather than from hardcoded values, so `/theme` repaints everything on the next frame.

## Install

```bash
pi install npm:@bachi/pi-coder
```

Extensions and themes are loaded straight from the package (see the `pi` manifest in `package.json`) — there is nothing to configure. Restart pi, then check `pi list` or run `pi config` to see every resource with its enable/disable toggle.

### Companion packages

This environment is built around two packages that are deliberately **not** bundled — they are heavy and they have their own release cycles:

```bash
pi install npm:pi-web-access                  # pi_web_search / fetch_content / source_check / get_search_content
pi install git:github.com/jayli/superpowers   # the skills the global AGENTS.md and plan mode refer to
```

Both are already listed in the shipped `config/settings.json`'s `packages` array, which is what pi reads to install them. `superpowers` is a pi package (not a skills directory): it carries the `using-superpowers` bootstrap extension and 15 skills, and pi pulls it to `~/.pi/agent/git/github.com/jayli/superpowers/` — there is nothing to copy by hand. Without `superpowers`, `plan-mode`'s brainstorming gate can never fire and `verify-loop` has no `verification-before-completion` skill; without `pi-web-access`, `web-search-tree` never sees those tools.

## What you get

### Extensions

47 extensions, grouped by role. Every row links to its source; the full reference — every command, switch, caveat and storage path — lives in [docs/extensions.md](docs/extensions.md).

#### Tool rendering and diffs

| Extension | What it does |
| --- | --- |
| [`bash-command-collapse.ts`](extensions/bash-command-collapse.ts) | Overrides `bash`: a two-line collapsed command tree with a status dot, path abbreviation, output preview, and the single-purpose lookup gate. |
| [`read-path-collapse.ts`](extensions/read-path-collapse.ts) | Overrides `read`: shared dot/tree title row and front-ellipsized long paths. |
| [`explored-group/`](extensions/explored-group/) | Folds consecutive read-only exploration into one `Explored` group with one-line member phrases. |
| [`bash-group/`](extensions/bash-group/) | Folds consecutive non-read-only `bash` calls into one `Bash` block with an offline summary. |
| [`tool-diff.ts`](extensions/tool-diff.ts) | Overrides `edit` / `write`: Claude Code–style full-line diff backgrounds, line-number gutter, inline highlighting, and a red/green ratio bar (`/diff-bar`). |
| [`thinking-collapse.ts`](extensions/thinking-collapse.ts) | Hides thinking blocks from the transcript; session storage and model context are untouched. |
| [`glob-tool/`](extensions/glob-tool/) | A `glob` tool backed by the repository index (with `rg` / `fd` fallback). |
| [`pi-tui-image-fix/`](extensions/pi-tui-image-fix/) | Fixes the screen/scrollback jump when inline images cross the viewport floor. |
| [`unknown-tool-tree/`](extensions/unknown-tool-tree/) | Renders tool blocks without a `ToolDefinition` in the shared tree shape. |
| [`fenceless-code-block/`](extensions/fenceless-code-block/) | Removes Markdown code fences (syntax colors kept). |
| [`codemode-tree/`](extensions/codemode-tree/) | Renders the built-in `codemode` tool block as a tree. |
| [`tool-search-tree/`](extensions/tool-search-tree/) | Renders the built-in `tool_search` block as a tree. |
| [`mcp-tree/`](extensions/mcp-tree/) | Renders any MCP tool block as the same tree. |
| [`compaction-summary/`](extensions/compaction-summary/) | Simplifies pi's `[compaction]` card (no background, compact ✔ line). |
| [`skill-invocation-reorder.ts`](extensions/skill-invocation-reorder.ts) | Draws a `/skill:name` prompt in the order you typed it. |

#### TUI chrome

| Extension | What it does |
| --- | --- |
| [`statusline/`](extensions/statusline/) | Replaces the footer: model/thinking, context usage, git branch + diff, extension statuses, background dock, and a third context line (turn reading / prompt summary or rotated tip). |
| [`cwd-statusline.ts`](extensions/cwd-statusline.ts) | Prints the working directory as a statusline line. |
| [`startup-logo/`](extensions/startup-logo/) | Startup header with live model/thinking, cwd, session id and a one-time wave animation; prunes the startup resource list. |
| [`prompt-editor.ts`](extensions/prompt-editor.ts) | `›` prompt gutter, placeholder, autocomplete styling and a next-step suggestion. |
| [`user-message-bar/`](extensions/user-message-bar/) | Draws a bold `›` at the head of a user message. |
| [`assistant-message-bar/`](extensions/assistant-message-bar/) | Draws a bold `•` at the head of an assistant message. |
| [`session-list-bg/`](extensions/session-list-bg/) | Restyles the `/resume` picker's selected row and search prompt. |
| [`working-indicator/`](extensions/working-indicator/) | Spinner with live thinking text, prompt summary in the terminal title bar, and a turn-end marker. |
| [`tui-window-redraw/`](extensions/tui-window-redraw/) | Patches pi's bundle so a change above the viewport redraws only the last W lines instead of clearing the screen and the scrollback. |

#### Workflow

| Extension | What it does |
| --- | --- |
| [`simple-task/`](extensions/simple-task/) | Task list (`task_set` / `task_update` / `task_get`, `/tasks`) stored in the session log, with an 8-row widget that scrolls with progress. |
| [`recap/`](extensions/recap/) | `/recap` plus an automatic conversation summary after 10s idle. |
| [`rewind/`](extensions/rewind/) | Shadow-git checkpoints; `/rewind` (or Esc Esc) restores code and/or conversation. |
| [`worktree/`](extensions/worktree/) | `/worktree` really switches the session into an isolated git worktree. |
| [`interrupt-marker/`](extensions/interrupt-marker/) | ESC writes the interruption into the model's context. |
| [`connect/`](extensions/connect/) | Pairs two pi sessions over Unix sockets: `/link`, `/send`, `/unlink`. |
| [`edit-guard/`](extensions/edit-guard/) | Blind-edit guard and nearest-match hint for `edit`. |
| [`resume-limit/`](extensions/resume-limit/) | Caps `/resume` at the newest 100 session files. |
| [`init-command.ts`](extensions/init-command.ts) | `/init`: update `CLAUDE.md`, else `AGENTS.md`, else create `AGENTS.md`. |
| [`theme-command.ts`](extensions/theme-command.ts) | `/theme` with live preview: arrows preview, Enter persists, Esc cancels. |
| [`folder-history.ts`](extensions/folder-history.ts) | Per-working-directory command history in the editor's ↑/↓. |
| [`clear-command.ts`](extensions/clear-command.ts) | `/clear` empties the context but keeps the session (same id, socket and link). |
| [`exit-command.ts`](extensions/exit-command.ts) | `exit` / `quit` / `bye` on an empty prompt quits pi; `/exit` too. |

#### Model and tooling

| Extension | What it does |
| --- | --- |
| [`plan-mode/`](extensions/plan-mode/) | Claude Code–style plan mode and a three-state permission mode (`dangerous` / `bypass` / `plan`) cycled with `shift+tab`. |
| [`sandbox-boundary/`](extensions/sandbox-boundary/) | Non-shell half of the delete boundary (`apply_patch` deletes), sharing its allowlist with the bash side. |
| [`core-rules/`](extensions/core-rules/) | Re-injects the distilled global rules (`AGENTS.core.md`) mid-session. |
| [`verify-loop/`](extensions/verify-loop/) | Verification gate after file changes, plus `/goal` completion conditions. |
| [`memory/`](extensions/memory/) | Claude Code–style auto-memory: `memory_write` / `memory_read` / `memory_forget` / `memory_search` and `/memory`. |
| [`background-tasks/`](extensions/background-tasks/) | `run_in_background` / `background_output` / `background_kill`, `/background`, and the statusline dock. |
| [`auto-default-model/`](extensions/auto-default-model/) | Persists model switches to `settings.json`. |
| [`ask-user-question/`](extensions/ask-user-question/) | An `ask_user_question` tool answered in the terminal. |
| [`web-search-tree/`](extensions/web-search-tree/) | Renders `pi-web-access`'s tool blocks as trees. |
| [`voice/`](extensions/voice/) | Speaks the final conclusion aloud on `turn_end` (`/voice`). |

### Themes

Five themes ship with this package — `pi-coder-1337` (the default), `pi-coder-nightfox`, `pi-coder-catppuccin`, `pi-coder-ayu` and `pi-coder-coffee`. Switch with `/theme`, or make your own from any palette you already like with the bundled [`pi-theme-from-palette`](skills/pi-theme-from-palette/) skill. Details in [docs/themes.md](docs/themes.md).

### Commands

`/ask` `/background` `/bash-preview` `/bash-timeout` `/clear` `/diff-bar` `/exit` `/goal` `/init` `/link` `/memory` `/plan` `/plan-status` `/recap` `/rewind` `/sandbox-boundary` `/send` `/tasks` `/theme` `/thinkflow` `/unlink` `/voice` `/worktree`

`/mcp` is **not** one of them: MCP is pi's own built-in extension (`builtin:mcp`) since pi 0.99.1, and this package no longer ships an MCP extension of its own — the retired implementation conflicted with the built-in over the `/mcp` registration. See [docs/extensions.md](docs/extensions.md#mcp-servers--pis-built-in-extension-not-this-packages).

Esc Esc opens `/rewind` (requires `doubleEscapeAction: "none"`, which the shipped config sets).

### Environment switches

Every switch is an environment variable, so it can be scoped per project or set in a shell alias. An unset variable means "on"; `off` always disables. A shortlist of the most-used switches:

| Variable | Default | Effect |
| --- | --- | --- |
| `PI_ASSISTANT_MESSAGE_BAR=off` | on | Do not draw the `•` marker into assistant message bodies; `PI_ASSISTANT_MESSAGE_BAR_COLOR` picks the theme slot (default `accent`). |
| `PI_AUTO_DEFAULT_MODEL=off` | on | Do not persist model switches to `settings.json`. |
| `PI_BACKGROUND_TASKS=off` | on | Disable the background-task tools and `/background`; `PI_BACKGROUND_TASKS_DOCK=off`, `PI_BACKGROUND_TASKS_WORKTREE=off`, `PI_BACKGROUND_PIPEFAIL=off` narrow it. |
| `PI_BASH_LOOKUP_GATE=off` | on | Stop refusing single-purpose lookups sent through `bash`. |
| `PI_CODEMODE_TREE=off` | on | Do not register `codemode`; the shipped `-builtin:codemode` then removes the tool entirely. |
| `PI_EDIT_GUARD=off` | on | Disable the blind-edit guard and nearest-match hint. |
| `PI_LOGO=off` | on | Do not install the startup header. |
| `PI_MEMORY=off` | on | Disable auto-memory entirely. |
| `PI_PLAN_MODE=off` | on | Disable plan mode entirely (`PI_PLAN_MODE_AUTO=off` / `PI_PLAN_MODE_CONSENT=off` narrow it). |
| `PI_SANDBOX=off` | on | Disable the delete boundary; `PI_SANDBOX_EXTRA_WRITE` adds delete roots and `PI_SANDBOX_ALLOWLIST` moves the persistent allowlist. |
| `PI_TURN_MARKER=off` | on | Do not leave the turn-end marker where the spinner was. |
| `PI_VERIFY_LOOP` | `block` | The verification gate's force: `off` disables it, `notify` reports without forcing a continuation. |
| `PI_VOICE=off` | on | Disable spoken conclusions. |
| `PI_WEB_SEARCH_TREE=off` | on | Do not take over `pi-web-access`'s three tool blocks. |

The complete table — every `PI_*` switch with its default and owning extension — is in [docs/extensions.md](docs/extensions.md#environment-switches).

## Global config files

The config files in [`config/`](config) are not package resources — pi reads them from `~/.pi/agent/`, so copy the ones you want by hand. pi installs the package under `~/.pi/agent/npm/node_modules/@bachi/pi-coder` (project installs go to `.pi/npm/node_modules/`):

```bash
PKG=~/.pi/agent/npm/node_modules/@bachi/pi-coder

cp "$PKG/config/AGENTS.md"          ~/.pi/agent/AGENTS.md          # global working rules
cp "$PKG/config/AGENTS.core.md"     ~/.pi/agent/AGENTS.core.md     # the distilled core `core-rules` re-injects; missing means it silently does nothing
cp "$PKG/config/settings.json"      ~/.pi/agent/settings.json      # read this first!
cp "$PKG/config/web-search.json"    ~/.pi/agent/web-search.json    # required by pi-web-access
cp "$PKG/config/voice.json"         ~/.pi/agent/voice.json         # optional: spoken conclusions (`voice/`)
mkdir -p ~/.pi/agent/themes
cp "$PKG/themes/"*.json             ~/.pi/agent/themes/            # optional: also shipped as a package theme
```

> **If you already copied these extensions into `~/.pi/agent/extensions/`, remove that copy first.** pi loads both sources, the second registration of `bash`, `read`, `edit`, `write` and the rest conflicts, and pi refuses to start with `Tool "bash" conflicts with ...`.

**Read [`config/settings.json`](config/settings.json) before copying it.** It overwrites your settings wholesale, and two of its entries are machine-specific:

- `npmCommand` pins `pnpm --config.node-linker=hoisted`. Remove it if you do not have pnpm, or `pi install` will fail.
- `doubleEscapeAction: "none"` hands Esc-Esc to the `rewind` extension instead of pi's built-in tree navigator.

`config/models.json` and `config/mcp.json` are **not** shipped: provider registrations point at a local gateway and the MCP file holds absolute paths of local server executables. MCP servers are configured in `~/.pi/agent/mcp.json` or a project `.pi/mcp.json`, which pi's built-in `builtin:mcp` reads. `config/pi-statusline.json` is legacy. See [docs/configuration.md](docs/configuration.md).

## Requirements

- pi **0.85.1** or newer (the extensions are written against this version's internals), Node **22.19+**. All 47 entries load with `errors: []` **and `warnings: []`** through pi's own loader against pi **1.11.0**. `codemode-tree/` needs pi **0.99.1** (`createCodemodeExtension()`), and MCP needs pi **0.99.1** for `builtin:mcp`.
- macOS or Linux. Nothing is Windows-specific, but it is untested there. The delete boundary (`sandbox-boundary/`, `bash-command-collapse/`) uses macOS's `sandbox-exec`; elsewhere it turns off and only the `AGENTS.md` discipline remains.
- `voice/` playback needs macOS — the local engine shells out to `say` and the Aliyun path plays through `afplay`. Without a player it reports the failure once and stays silent.
- Optional but assumed by a few extensions: `pi-web-access` (the web tools) and `superpowers` (the skills `plan-mode` and `verify-loop` refer to). Both are listed in the shipped `config/settings.json`'s `packages` array.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/installation.md](docs/installation.md) | Install, verify, upgrade, uninstall, and the local-checkout workflow. |
| [docs/configuration.md](docs/configuration.md) | Every shipped config file, what was removed from the snapshot, and why. |
| [docs/extensions.md](docs/extensions.md) | Reference for all 47 extensions: commands, switches, caveats, storage. |
| [docs/themes.md](docs/themes.md) | Theme files, the custom tokens, and the rules that make them load. |
| [Palette reference](https://raw.githack.com/jayli/pi-coder/main/assets/pi-coder-palettes.html) | **Chinese.** Every variable and slot assignment for the themes, with a terminal preview that switches between them. |
| [docs/development.md](docs/development.md) | Running the 3295 unit tests, verifying against a real pi, publishing. |
| [docs/handbook.zh.md](docs/handbook.zh.md) | **Chinese.** The original handbook this package was extracted from: the author's machine, gateway setup, and the full rationale behind every design decision. |
| [Architecture](https://jayli.github.io/1d/extensions-architecture.html) | **Chinese.** Interactive map of the extension layers and their dependencies (from an earlier snapshot). |

## Development

```bash
npm test        # node --test, 3295 tests
```

The pure-logic modules are deliberately free of `@earendil-works/pi-*` imports so they run under plain `node --test`; see [docs/development.md](docs/development.md) for the layout rules, the tmux verification procedure and the traps this codebase documents.

## License

[MITNC-1.0](https://github.com/the-shop/mitnc) — the MIT + NO CLAUDE License. See [LICENSE](LICENSE). It grants MIT-style permissions to use, modify and redistribute the work, with an explicit exclusion of Anthropic, PBC and its affiliates and pipelines.
