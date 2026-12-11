# Development

## Layout rules pi enforces

These come from pi's extension discovery and they decide where a file may live:

| Path | Loaded as an extension? |
| --- | --- |
| `extensions/*.ts`, `extensions/*.js` | **Yes** — top-level files only. |
| `extensions/<dir>/index.ts` or `index.js` | **Yes**. |
| `extensions/<dir>/*.ts` without an `index` | No. Helper modules, imported by other extensions. |
| `extensions/<dir>/<subdir>/*` | No — nested directories are never scanned. |
| `extensions/<dir>/*.test.ts` | No — only the directory's `index.ts` is loaded. |
| `extensions/*.test.ts` (top level) | **Yes** — pi would try to load it. Never put tests at the top level. |

`thinking-collapse/`, `tool-diff/`, `prompt-editor/`, `read-path-collapse/`, `theme-extra/` and `skill-invocation-reorder/` are the helper-only directories here: the extensions import their pure-logic modules or their tests cover them, and pi never loads them directly. `bash-command-collapse/` is the seventh, but it is not helper-only in the same sense: `sandbox.ts`, `allowlist.ts`, `sandbox-mode.ts` and — since 2.5.7 — `git-meta.ts` are **live code** (`sandbox.ts`, `allowlist.ts` and `sandbox-mode.ts` imported by `sandbox-boundary/index.ts`, `sandbox-mode.ts` also by `plan-mode/index.ts`, `git-meta.ts` by `bash-command-collapse.ts` itself), so the directory carries the delete boundary's pure logic as well as the bash block's render tests.

Two consequences worth remembering:

- `recap/index.ts` imports `../simple-task/gap.ts` across directories. Both must ship together.
- `statusline/line.ts` imports `../background-tasks/status.ts` for the dock's reserved `STATUS_KEY`. Both must ship together, or the dock line silently falls back into the concatenated second row.
- `verify-loop/index.ts` imports `../recap/subagents.ts` across directories (the "is a subagent running" probe that defers `/goal` evaluation). Both must ship together.
- `sandbox-boundary/index.ts` imports `../bash-command-collapse/sandbox.ts`, `../bash-command-collapse/allowlist.ts` and `../bash-command-collapse/sandbox-mode.ts`; `plan-mode/index.ts` imports `../bash-command-collapse/sandbox-mode.ts` (the runtime switch its three-state cycle flips). The seatbelt profile and the `apply_patch` gate are two halves of one delete boundary sharing one judgement and one allowlist, so a package that shipped only one of those directories would load an extension with no boundary and no memory.
- `bash-command-collapse.ts` and `tool-diff.ts` import `../theme-extra/colors.ts` for the `vars`-based extension colors (`bashOutput`, `addedLine` / `removedLine`). Ship the directory with either extension; without it the color silently falls back to the pi-native slot.
- `worktree/index.ts` imports `../background-tasks/worktree.ts` for `linkIgnoredDirs`. Unlike the color case above this is a **hard dependency**: without `background-tasks/` the extension fails to load at all.
- `package.json`'s `pi.extensions: ["./extensions"]` resolves a directory with exactly these rules, so the manifest and the convention directory behave identically.

## Tests

```bash
npm test        # node --test — 2792 tests, ~50 s
```

Test files run in parallel (`os.availableParallelism()` — 15 on the machine this was written on). The whole suite is more stable with reduced parallelism at about the same wall time:

```bash
node --test --test-concurrency=4 --test-force-exit   # 2792 tests, ~80 s
```

**On pi 1.3.0 the raw command does not exit** (1.4.0 still needs the flag in this tree). `codemode-tree/index.test.ts` registers its 12 cases and all of them pass, but its process keeps an open handle after the last test, so `node --test` waits forever. Reproduced at HEAD `1300eac` in a clean worktree, so it is a pi-version condition, not a sync regression. Add `--test-force-exit` — every test still runs, the flag only stops the process once the suite is done — or exclude that file. The measurements below were taken with `--test-force-exit`.

**Point the tests at a real pi entry.** `pi update --extensions` leaves `~/.pi/agent/npm/node_modules/@earendil-works/pi-coding-agent` an empty shell on this machine, and several suites resolve pi only from that copy; without `PI_TEST_PI_ENTRY` they skip themselves, which is why an unconfigured run reports 57 skipped. Use the entry the `pi` shim actually launches:

```bash
PI_TEST_PI_ENTRY=$(dirname "$(sed -n 's/^# cmd-shim-target=//p' "$(which pi)")")/index.js
node --test --test-concurrency=4 --test-force-exit
```

`web-search-tree/index.test.ts` skips 17 cases even then: it hard-codes the pi bundle entry under `~/.pi/agent/npm` (for `ToolExecutionComponent` and the loader) and the `@earendil-works/pi-coding-agent` tree there is the empty shell on this machine — `pi-web-access` itself is installed, so this is purely the loader copy.

**23 of the 2792 are skipped on purpose when you run inside a pi session** — they are the real-sandbox cases in `bash-command-collapse/render.test.ts`. The skip condition is *nested* seatbelt: they skip exactly when the test process's own shell is already inside `sandbox-exec` (in a pi session with the delete boundary on, the inner `sandbox_apply` fails with `Operation not permitted`, exit 71). They are the ones that prove the boundary is enforced by the **kernel** rather than by a pattern match, so run them when you touch `sandbox.ts` — from a plain terminal, or from a background task, which bypasses the boundary. **The recorded run was a background task, i.e. outside the boundary, so all 23 executed and the suite reported 0 sandbox skips** — the 17 skips in the table are the web-search-tree cases above, not these. Inside a session the same command reports 23 skipped and 23 fewer passes; the totals are otherwise identical.

**Upstream 2.5.5 removed the whole hard-coded-SGR class**: the render tests now read each slot out of pi's theme singleton instead of comparing literal escape bytes (`bash-command-collapse/render.test.ts` has a `slotAnsi()` helper for it), so the five colour assertions and the four preview-window / fence assertions that used to fail are **gone from the tree, not from the record**.

**The 2.5.5–2.5.6 baseline failure is fixed upstream and gone.** `auto-default-model/default-model.test.ts` no longer matches `/启动默认模型/`: upstream `44f1558` moved the assertion to the actual English copy (`/startup default model/`, plus a check that the parse error text rides along), so the file passes **6 of 6** on pi 1.5.2 here.

**One failure class remains on pi 1.9.1; it reproduces identically in `clients/pi/`** — it is upstream's, not this sync's, and per the rule below it is recorded rather than repaired here:

- **`interrupt-marker/interrupt-marker.e2e.test.ts` — 2 of 8 fail** (the `[anthropic]` and `[openai]` 「工具执行中止」 cases). Both expect `[Request interrupted by user for tool use]` and get `[Request interrupted by user]`, i.e. the tool-phase branch of the classifier no longer fires on pi 1.5.2's entry shape (unchanged through 1.9.1). The other six cases pass, including the regression `6b4defa` was written for. Re-run in `clients/pi/` on 1.9.1: **8 tests, 6 pass, 2 fail** — identical.

**`theme-extra/colors.test.ts`'s equivalence case is no longer cancelled by `--test-force-exit` on pi 1.9.1** — it was the one cancelled case through 2.6.1, and the 2.6.2 run reports **0 cancelled** (8 of 8 with the flag, 8 of 8 without it).

**The 2.5.10 tree removed the whole `markdownTransformer` failure class.** Through 2.5.9, `thinking-collapse/thinking-collapse.e2e.test.ts` failed **21 of 22** with `TypeError: h.transform is not a function`: pi 1.5.0 changed `LoadedExtension.markdownTransformer` from a bare function to a registration object `{ transformer, messageTypes }` while the harness kept assigning and calling the object. Upstream `ba83aaf`..`6b8107d` rewrote that harness for the `/thinkflow` work and now reads `extension.markdownTransformer.transformer`, so the file passes **25 of 25** and 21 of the 23 recorded failures are gone.
- **`pi-tui-image-fix/patch.test.ts` — 1 of 15 failed on pi 1.6.1, passes 12 of 15 with 3 skipped on pi 1.9.1** (`真实 pi：补丁后落点/无 wipe/回退 三项行为`, asserting `rows=3: 预清理应保留`). **New in 2.5.8, and it is a fixture-aliasing artifact, not a broken patch.** The fixture's child is `{ render: () => lines }` — it hands back *the same mutable array* every time. pi 1.6.1's `renderChildLines` memoises on `sameLines(parts[i], previous.parts[i])`, and since `parts[i]` **is** `previous.parts[i]` (one object, mutated in place by the fixture's `lines.push`), the comparison is trivially true, the memo is returned, and the flattened `lines` copy stays at its old length — so `doRender` sees no change and writes nothing at all. Measured directly: with that fixture the second `doRender` writes **0 bytes** on both the patched *and* the pristine chunk; change the child to `render: () => [...lines]` (what real pi components do — `Text`/`Box` build a fresh `result[]`) and all three row counts produce `\x1b[2K` with **no** `\x1b[3J` and **no** extra full redraw, i.e. exactly what the assertion wants. The patch itself is intact on 1.6.1 (`unrewrite` round-trips to the backup byte-for-byte, `rewrite` reproduces the installed chunk, and the sibling multi-image case passes). The fix belongs upstream in the fixture. **On 1.9.1 the three real-pi cases skip** (they resolve the installed bundle the same way `web-search-tree` does), so the file contributes 12 passes and 3 skips rather than 15 passes.

Measured on 2.6.2, against the pi the `pi` shim resolves — **1.9.1** on this machine — from outside the seatbelt boundary (a background task), with `PI_TEST_PI_ENTRY` pointed at the real bundle and `--test-force-exit`:

| pi entry | tests | pass | fail | cancelled | skipped |
| --- | --- | --- | --- | --- | --- |
| 1.3.0 (the pi the shim resolved in 2.5.2) | 1998 | 1971 | 9 | 1 | 17 |
| 1.4.0 (2.5.4 tree) | 2251 | 2224 | 9 | 1 | 17 |
| 1.4.0 (2.5.5 tree) | 2418 | 2399 | 1 | 1 | 17 |
| 1.4.0 (2.5.6 tree) | 2436 | 2417 | 1 | 1 | 17 |
| 1.5.2 (2.5.7 tree) | 2585 | 2544 | 23 | 1 | 17 |
| 1.6.1 (2.5.8 tree) | 2634 | 2592 | 24 | 1 | 17 |
| 1.8.0 (2.5.9 tree) | 2663 | 2619 | 23 | 1 | 20 |
| 1.8.0 (2.5.10 tree) | 2696 | 2673 | 2 | 1 | 20 |
| 1.9.1 (2.6.2 tree) | 2792 | 2770 | 2 | 0 | 20 |

The **+167 tests** (2251 → 2418) reconcile file by file, counted by `^\s*(test|it)\(` per file across the working tree and against `git show HEAD:<file>`: **+168 from eleven new test files** and **−37 from the two that upstream deleted**, then **+36 net from count moves in seventeen existing files**. The new files: `session-list-bg/index.test.ts` 12, `row.test.ts` 20 and `search-prompt.test.ts` 8, `thinking-collapse/thought.test.ts` 26 and `thinking-collapse.e2e.test.ts` 22 (it replaces `rainbow.e2e.test.ts`, whose 16 went with the feature), `explored-group/shrink.test.ts` 16, `glob-tool/engine.test.ts` 16 and `git-index.test.ts` 11, `working-indicator/label-shadow.test.ts` 15, `plan-mode/frame.test.ts` 13, `prompt-editor/slash-menu.test.ts` 9. The deleted ones: `thinking-collapse/rainbow.test.ts` 21 and `rainbow.e2e.test.ts` 16 — `/rainbow` was removed upstream, and `thinking-collapse.e2e.test.ts` revives the same end-to-end coverage for the new `/think-tail` behaviour. The moves: `tool-diff/diff-card.test.ts` 6 → 17 and `title-row.test.ts` 22 → 29, `memory/store.test.ts` 10 → 17, `prompt-editor/render.test.ts` 32 → 38, `plan-mode/consent.test.ts` 10 → 14, `working-indicator/index.test.ts` 38 → 42, `background-tasks/render.test.ts` 26 → 32 and `index.test.ts` 62 → 64, `glob-tool` +3 in `execute.test.ts` and `match.test.ts` with +1 in `render.test.ts`, `tool-diff` +7 +6, `explored-group/render.test.ts` 42 → 44; and two files **shrank** because the user-message-bar header they covered was deleted: `user-message-bar/bar.test.ts` 48 → 30 (−18) and `index.test.ts` 16 → 11 (−5). 168 − 37 + 36 = 167.

The **2.5.6 sync** (upstream `22ddb5a..4f120ca`) adds **+18** (2418 → 2436), all of it in the three test files the two upstream commits touched: `explored-group/render.test.ts` **44 → 51** (+7 for the consecutive-duplicate `× N` collapse), `session-list-bg/row.test.ts` **20 → 29** (+9 for the wash-colour logic) and `session-list-bg/index.test.ts` **12 → 14** (+2 for the end-to-end selected-row and border/header cases). No test file was added or deleted, so the runner total moves by exactly the raw per-file sum — the usual ~120 gap between a `^\s*(test|it)\(` grep over the tree and the runner's own count is unchanged.

The **2.5.7 sync** (upstream `4f120ca..db15520`, nineteen commits) adds **+149** (2436 → 2585). The raw per-file count is **+146**: **+98 from eleven new test files** (no deletions) — `interrupt-marker/core.test.ts` 23, `index.test.ts` 8 and `interrupt-marker.e2e.test.ts` 5, `worktree/index.test.ts` 17 and `git.test.ts` 14, `layout.test.ts` 5, `state.test.ts` 3 and `worktree.e2e.test.ts` 1, `memory/recall.test.ts` 15, `bash-command-collapse/git-meta.test.ts` 5 and `git-meta-wiring.test.ts` 2 — plus **+48 from count moves in eight existing files**: `tool-diff/title-row.test.ts` 29 → 44 (+15 for the red/green ratio bar), `background-tasks/table.test.ts` 25 → 37 (+12 for the running-only overview), `memory/store.test.ts` 17 → 24 (+7 for the index truncation), `background-tasks/index.test.ts` 64 → 68, `memory/index.test.ts` 24 → 28 (+4 each for the recall wiring), `bash-command-collapse/sandbox.test.ts` 63 → 65 (+2 for the worktree `.git` root), `pi-tui-image-fix/patch.test.ts` 12 → 15 (+3 for the version-bound backup) and `tool-diff/diff-card.test.ts` 17 → 18. The **three remaining** are `interrupt-marker/interrupt-marker.e2e.test.ts`: it writes **5** `test(` calls but runs **8** cases, because three of them are generated inside a `for (const api of ["anthropic", "openai"])` loop. That loop is the whole ~120-definition offset in miniature — a case the runner counts but a per-file grep cannot — and 98 − 0 + 48 + 3 = 149 reconciles exactly.

The **2.5.9 sync** (upstream `878b53c..dec7407`, ten commits, 2026-11-26 → 2026-12-07) adds **+29** (2634 → 2663), and the raw per-file count is **also +29** — **+44 from three new test files and count moves**, against **−15** from the one test file upstream deleted. New: `memory/lint.test.ts` **+17** and `statusline/context-estimate.test.ts` **+13** and `statusline/index.test.ts` **+5**. Moved: `memory/store.test.ts` 24 → 28 (+4 for the write-side lint wiring) and `statusline/line.test.ts` 59 → 64 (+5 for the estimate paths). Deleted: `memory/recall.test.ts` **−15**, gone with the recall layer. No loop-generated case among them, so the raw and runner deltas agree exactly — the third sync in a row where they do.

The **2.5.8 sync** (upstream `db15520..878b53c`, seven commits, 2026-11-15 → 2026-11-25) adds **+49** (2585 → 2634), and this time the raw per-file count is **also +49** — no new test file, no deletion, and no loop-generated case among the moved ones, so the two numbers agree exactly. All of it is count moves in twelve existing files: `background-tasks/index.test.ts` 68 → 76 (+8 for the pipefail / failure-conflict / notice-batching wiring) and `registry.test.ts` 16 → 22 (+6 for `PIPEFAIL_PRELUDE` and `scanFailureSignals`), `statusline/line.test.ts` 52 → 59 (+7 for pinning `(+a -b)` to the right edge), `worktree/index.test.ts` 17 → 23 (+6 for the `action:"exit"` tool paths), `git.test.ts` 14 → 18 (+4 for `exitTarget`), `layout.test.ts` 5 → 7 (+2 for `exitContinuationText`), `state.test.ts` 3 → 4 (+1 for `kind`) and `worktree.e2e.test.ts` 1 → 3 (+2 for the command round-trip and the fake-LLM-driven tool exit), `verify-loop/gate.test.ts` 24 → 28 (+4 for the background command tools), `memory/index.test.ts` 28 → 31 and `context.test.ts` 4 → 7 (+3 each for the overflow list and the widened recall trigger), and `bash-command-collapse/lookup-redirect.test.ts` 23 → 26 (+3 for the multi-stage pass-through). `memory/store.ts` gained `droppedEntries` without its test file moving at all — the overflow-list assertions live in `context.test.ts`, which is where the list is built.

The **2.5.10 sync** (upstream `dec7407..dbd9173`, nine commits, 2026-12-07 → 2026-12-08) adds **+33** (2663 → 2696), and the raw per-file count is **also +33** — no test file was added or deleted outright, so the two agree exactly for the fourth sync in a row. All of it is the `/thinkflow` rework: `thinking-collapse/window.test.ts` **62 → 92** (+30 for the row splitter, the flow state machine and the faint two-beat transition), `thinking-collapse/thinking-collapse.e2e.test.ts` **22 → 25** (+3 for the row-by-row frames, the `/thinkflow` toggle round-trip and the deleted `/think-tail` command) and the new `thinking-collapse/thinkflow.test.ts` **+5**, against **−5** in `thinking-collapse/thought.test.ts` (26 → 21, the configuration IO moved to `thinkflow.ts`).

The **2.6.2 sync** (upstream `dbd9173..56ffff7`, nine commits, 2026-12-08 → 2026-12-11) adds **+96** (2696 → 2792), and the raw per-file count is **also +96** — three new test files and two count moves, no deletion, so the two agree exactly for the fifth sync in a row. New: `thinking-collapse/summary.test.ts` **+41** (the offline sentence extractor), `thinking-collapse/light.test.ts` **+22** (the sweep's timeline and shape) and `thinking-collapse/light-render.test.ts` **+24** (the `Markdown.prototype.render` wiring). Moved: `thinking-collapse/thinking-collapse.e2e.test.ts` **25 → 35** (+10, the summary spinner's frames and eleven light-sweep cases replace the three row-by-row ones) and `thinking-collapse/window.test.ts` **92 → 91** (−1, the row splitter's cases were re-shaped for the per-row label and the hard cut). 41 + 22 + 24 + 10 − 1 = 96.

The **20 skipped** are the whole `web-search-tree/index.test.ts` suite (**17**, it resolves `pi-web-access` from `~/.pi/agent/npm` and skips when that copy is absent) plus **3** real-pi cases in `pi-tui-image-fix/patch.test.ts` that skip when they cannot resolve the installed bundle the same way. **Nothing is cancelled any more on pi 1.9.1**: through 2.6.1 `--test-force-exit` cancelled `theme-extra/colors.test.ts`'s equivalence case, and that file now reports 8 of 8 with the flag as well as without it. The **2 failures are the recorded baseline**, not noise: they are `interrupt-marker`'s tool-phase marker cases described above and they reproduce in `clients/pi/` (8 tests, 6 pass, 2 fail there too). The `markdownTransformer` class that dominated 2.5.7–2.5.9 is gone — upstream rewrote that harness with `/thinkflow` (see above) — and so is the `pi-tui-image-fix` fixture-aliasing class recorded in 2.5.8.

Run inside a pi session instead, the same suite reports 23 fewer passes and 23 more skips (the real-sandbox cases declared skipped rather than executed). That is not comparable test-for-test to the row above; the total is unchanged.

**The test count is the check.** A sync that changes it in either direction has changed something real: the +52 tests in 2.3.0, the +328 in 2.4.0, the +85 in 2.5.0 and the **+251 in 2.5.2** (1747 → 1998) all reconcile file by file against the files the sync added or edited. The 2.5.2 reconciliation: **189** come from twelve new test files (`background-tasks/table.test.ts` 22, `compaction-summary/compact-style.test.ts` 19 and `index.test.ts` 8, `mcp-tree/index.test.ts` 15 and `render.test.ts` 17, `skill-invocation-reorder/skill-invocation-reorder.test.ts` 12, `thinking-collapse/rainbow.test.ts` 21 and `rainbow.e2e.test.ts` 16, `tool-search-tree/index.test.ts` 18 and `render.test.ts` 26, `theme-extra/colors.test.ts` 8, `working-indicator/summary-continuation.test.ts` 7) and **62** from the eleven edited files (`background-tasks/index.test.ts` 48 → 57, `explored-group/render.test.ts` 35 → 40, `memory/index.test.ts` 21 → 24, `memory/render.test.ts` 11 → 18, `recap/index.test.ts` 3 → 5, `simple-task/render.test.ts` 3 → 7, `thinking-collapse/window.test.ts` 43 → 62, `working-indicator/index.test.ts` 26 → 38, `bash-command-collapse/render.test.ts` 53 → 54; `background-tasks/render.test.ts` 22 → 22 and `read-path-collapse/render.test.ts` 12 → 12 changed without moving their counts). 189 + 62 = 251.

The pure-logic modules are written so this works: they do not import `@earendil-works/pi-*` at all, take injected dependencies instead (a `widthOf` function, an `exec` function, a minimal theme interface), and are duck-typed against structural interfaces. That is why `thinking-collapse/window.ts`, `thinking-collapse/thought.ts`, `statusline/line.ts`, `tool-diff/title-row.ts`, `rewind/checkpoints.ts`, `prompt-editor/bash-prompt.ts`, `prompt-editor/slash-menu.ts`, `background-tasks/status.ts`, `background-tasks/table.ts`, `worktree.ts`, `render.ts`, `memory/render.ts`, `plan-mode/render.ts`, `plan-mode/consent.ts`, `plan-mode/frame.ts`, `explored-group/classify.ts`, `explored-group/phrases.ts`, `explored-group/shrink.ts`, `working-indicator/turn-marker.ts`, `working-indicator/summary-continuation.ts`, `working-indicator/label-shadow.ts`, `compaction-summary/compact-style.ts`, `mcp-tree/render.ts`, `tool-search-tree/render.ts`, `bash-command-collapse/lookup-redirect.ts`, `bash-command-collapse/sandbox.ts`, `allowlist.ts` and the rest can run under plain `node --test`. `background-tasks/worktree.test.ts` goes one step further and drives **real git** in a tmpdir fixture (`git init`, a commit, then create and clean up a worktree), because the three cleanup outcomes are the whole point of the feature and a fake `runGit` would only assert the arguments.

Two test files go the other way: [`prompt-editor/render.test.ts`](../extensions/prompt-editor/render.test.ts) loads the **real** extension through pi's own loader and asserts the `!` bash-mode render contract line by line and column by column, with only the surroundings faked (a `tui` that has just `terminal.rows` and `requestRender()`, an identity `borderColor`, keybindings that never match); [`user-message-bar/index.test.ts`](../extensions/user-message-bar/index.test.ts) does the same for the message box, comparing patched and unpatched frames of the same text at the same width — which is what proves the prototype patch landed on the class pi actually renders with, the one failure this feature can have. [`bash-command-collapse/render.test.ts`](../extensions/bash-command-collapse/render.test.ts) goes through the same loader and `ToolExecutionComponent` and asserts the rendered lines of the command block, including a failed command's status line. [`read-path-collapse/render.test.ts`](../extensions/read-path-collapse/render.test.ts) does it for the read block — the `• ` dot, its per-state color, the two-column indent, the absence of a background and of boundary blank lines, plus a control case proving other tools keep pi's default shell. All of them locate pi's library entry by reading the `# cmd-shim-target=` line out of the `pi` shim, and all **skip** — rather than failing or faking a pass — when pi cannot be resolved, because the copy under `~/.pi/agent/npm` is often an empty shell after `pi update --extensions`. Point them at a real entry with `PI_TEST_PI_ENTRY=/path/to/index.js`.

**Tests passing is not enough.** pi loads `.ts` with its own loader, and a construct node accepts can still fail there:

> A single invalid annotation (`readonly (readonly 0 | 1)[][]`) left 22 unit tests green while pi raised `ParseError` and refused to load the whole extension.

So every change ends with a real pi start. The cheapest reliable procedure is below.

## Running your checkout against a real pi

The extensions are already in this package, so a plain `pi -e ./path` **collides with any copy in `~/.pi/agent/extensions/`** and aborts:

```
Error: Failed to load extension ".../extensions/bash-command-collapse.ts":
  Tool "bash" conflicts with .../pi-coder/extensions/bash-command-collapse.ts
Hint: Start without extensions using "pi -ne".
```

Isolate the run instead — a scratch agent directory has no global extensions, so only the checkout loads:

```bash
PI_CODING_AGENT_DIR=$(mktemp -d) pi -e /absolute/path/to/pi-coder
```

Then check that all 43 loaded. **Do not look for the startup resource list** — `startup-logo` prunes it in full (`[Context]`, `[Skills]`, `[Prompts]`, `[Extensions]`, `[Themes]`), so nothing of it is printed. The visible signals of a successful load are the logo header, the statusline footer and the `❯ ` prompt; for the extension list itself use `pi config`, or the loader check below.

A headless start cannot show you any of that (`-p` exits after one turn and prints only the answer), so the fastest machine check is the same loader the `render.test.ts` files use — `discoverAndLoadExtensions` against the 43 entries (`extensions/*.ts` plus `extensions/*/index.ts`), asserting `errors: []`. It is also the cheapest way to catch a `ParseError` that `node --test` accepted, because it is pi's own loader and not node's. Point it at a real library entry the way those tests do (`PI_TEST_PI_ENTRY`). Note that the entry count is exactly `discoverAndLoadExtensions`'s input list: a `*.ts` **inside** a directory without an `index.ts` never becomes an entry (see the table at the top), so the seven helper-only directories add tests but no entries. Measured on 2.6.2 against pi **1.9.1**: all **43** entries load with `errors: []` **and `warnings: []`** (43 extension records from the 43 entries), and the capture confirms `worktree` still contributes both its tool and its command (the tool takes `action: "enter"|"exit"`), alongside `run_in_background` / `background_output` / `background_kill`, the four `memory_*` tools, `glob`, `tool_search`, `task_*`, `enter_plan_mode` / `exit_plan_mode`, `ask_user_question` and `web-search-tree`'s five — and that `/thinkflow` is registered while `/think-tail` is not. The 2.6.1 run of the same check was all 43 against pi 1.8.0; the 2.5.8 run was all 43 against pi 1.6.1; the 2.5.7 run was all 43 against pi 1.5.2 and confirmed the two extensions that release added (`worktree`, `interrupt-marker`) plus `/think-tail`; the 2.5.5 run was all 41 against pi 1.4.0 and confirmed `/think-tail` in place of the retired `/rainbow`; the 2.5.2 run was all 40 against pi 1.3.0 and confirmed `tool_search` plus `/rainbow`. (The 2.5.0 run of the same check was all 33 and confirmed `explored-group`'s `grep` / `find` / `ls`; the 2.4.0 run was all 32.) Against pi 0.85.1 and 0.87.1 the 2.4.0 run was **31 of 32**, the one error being `codemode-tree/index.ts` (`createCodemodeExtension is not a function` — that export arrived in 0.99.1), which leaves the rest untouched; that row was **not re-measured** this sync and should not be assumed to carry over.

`/reload` re-reads the checkout, so the loop is: edit → `/reload` → look. That works for `pi -e` runs as well as for an installed package; you do not need to restart pi for extension edits. `settings.json` and `AGENTS.md` are read once at startup, so those do need a restart.

For scripted checks, run pi inside tmux and grep the pane rather than trusting a single screenshot:

```bash
tmux new-session -d -s pi-check -x 200 -y 50 \
  "PI_CODING_AGENT_DIR=$(mktemp -d) pi -e $PWD; sleep 60"
sleep 15
tmux capture-pane -p -t pi-check | grep -i "failed to load\|parseerror"
tmux kill-session -t pi-check
```

## Traps this codebase already paid for

Everything below is documented because it cost real debugging time. The full reasoning is in the file headers named next to each item.

- **A hidden column still accepts the cursor.** `prompt-editor` hides the `!` of bash mode, but `Editor` keeps the cursor column in private state with no public setter, so the extension calls `setCursorCol(1)` directly and degrades to "the cursor stays at column 0" if pi ever renames it — a cosmetic regression only. Letting the cursor sit on the hidden column writes `x!ls` into the text, at which point pi decides it is no longer bash mode.
- **A `ctx` captured before a session replacement goes stale**, and reading `ctx.ui` throws `This extension ctx is stale after session replacement or reload`. The throw happens when you read the property, before any widget `render()` runs, so a `try/catch` inside `render()` cannot catch it. A timer that outlives the session takes the host process down with it (`exit=1`). `simple-task/` and `working-indicator/` therefore all three: catch inside the callback and stop the timer, wrap every `ctx.ui` access, and stop timers in `session_shutdown`. `user-message-bar/` hit the other half of the same hazard: pi invalidates the old `ctx` in its teardown while the previous session's user messages are still mounted and rendering, so a stale-context read from inside a **render tick** — where nothing can catch it — reaches the host's `uncaughtException` and kills pi (`/clear` was the reproduction). It resets its color source on `session_shutdown`, which fires before the invalidation, and reads the theme through a `try/catch`; the worst case is a few frames without the bar.
- **A throwing `renderCall` is silently swallowed** and replaced by `createCallFallback()`: something disappears from the UI and nothing is logged.
- **Tool registration is first-registration-wins per name.** A second extension registering `bash` is ignored without a warning — which is why everything that shapes `bash` rendering lives in one file.
- **Reading pi state at module top level breaks; patching a class prototype does not.** In the bundled CLI, `@earendil-works/pi-coding-agent` resolves through the loader's `virtualModules` to the same chunk `interactive-mode.js` uses — but importing `keyHint`/`keyText` yields another module instance's state (`Theme not initialized`, or an empty string), so key names are read from `~/.pi/agent/keybindings.json` instead. The rule is about *state*, not classes: `statusline/footer-suppress.ts` imports `FooterComponent` from the package root and patches `prototype.render`, and an A/B capture shows the patch landing on the instance pi itself constructs. `startup-logo` still wraps its package-root import in a `try/catch`.
- **Extensions are loaded before pi constructs the TUI.** That ordering is what makes the footer patch above possible at factory time, and it sets the price: anything installed that early must be reversible. `/reload` re-evaluates the module (the patch key is a `Symbol.for` in the global registry so a new instance releases the old one), and the 30 s cap covers the case where the handoff never happens.
- **Patching a pi-tui prototype works; patching the copy in `node_modules` does nothing** — silently. pi's bundled loader points extensions at its own inlined namespace, which is why `fenceless-code-block/` can patch `Markdown.prototype` and `index.test.ts` can assert it with pi's own renderer.
- **`usage.output` is always `0` while streaming**, so token counts must be estimated from streamed characters.
- **`renderResult` receives no `isError`**; read it from `context`. Reading `result.isError` silently paints failures as successes.

## Adding an extension

1. Decide the shape: a single `extensions/<name>.ts`, or `extensions/<name>/index.ts` plus helper modules.
2. Export `default function (pi: ExtensionAPI)`.
3. Put logic that deserves tests in a module that imports nothing from pi, and inject what it needs.
4. Add a header comment: what problem it solves, which pi internals it depends on, what you tried that did not work. These headers are the reason this package is maintainable.
5. `npm test`, then the tmux check above.
6. If the extension has a switch, follow the existing convention: `PI_<NAME>=off` disables it, read on each use rather than cached at load, and document it in the README table and [extensions.md](extensions.md).

A new tool name and a new command name must not collide with any other extension here; the list is in [extensions.md](extensions.md#commands).

## Keeping this package in sync

This package is a distribution copy, not the master copy. The author's live environment is `~/.pi/agent/`, snapshotted into a separate repository under `clients/pi/`; this package was produced by copying that snapshot verbatim (extensions, themes, skills, and the config files) with seven deliberate deltas:

1. `config/models.json` and `config/mcp.json` are not shipped, and the machine-local model selections were removed from `config/settings.json`: `defaultProvider`, `defaultModel`, `modelThinkingLevels`, `subagents.watchdog.main.model`, the `litellm-any/deepseek-flash-qd` entry inside `subagents.modelScope.allow` (the key itself is kept, with `allow: ["inherit"]`), and — new in 2.5.2, five entries since 2.5.4 — `subagents.defaultExtensions`, whose values are absolute `/Users/bachi/.pi/agent/extensions/…` paths. **The reviewer's pinned model stopped being a delta in 2.5.7**: upstream `abc39bc` replaced `agentOverrides.reviewer.model` with the portable `"inherit"` (and added a long `systemPrompt` plus `systemPromptMode: "append"`), so the whole reviewer override — `model`, `thinking: "low"`, the prompt and the tool whitelist — now ships byte-for-byte. Both excluded files hold machine-local values — gateway registrations and absolute paths of local MCP server executables. `config/settings.json` otherwise matches the snapshot, including the `theme` key (`pi-coder-1337`), the absent `lastChangelogVersion` (the snapshot dropped it on 2026-10-19 as machine state), `subagents.watchdog.enabled`, which the snapshot itself turned **off** on 2026-10-20 (847 reviews, 2 hits) and which is therefore shipped as `false`, and the whole `packages` array — `npm:pi-web-access`, `npm:pi-subagents` and `git:github.com/jayli/superpowers` are all public. See [configuration.md](configuration.md#what-is-not-shipped).
2. `config/subagent/config.json` (pi-subagents' own `timeoutMs` / `checkpointBeforeDeadlineMs` tuning, added to the snapshot on 2026-09-30) is not shipped either. It is not machine-local, but it configures a companion package rather than any extension here, and `pi-subagents` works zero-config without it.
3. `docs/handbook.zh.md` is the snapshot's README, kept verbatim as the Chinese handbook **except for the privacy scrub** — delta 7 below.
4. Everything else under `docs/`, plus `README.md` and `CHANGELOG.md`, is written for this package: extension count, test count and the switch tables have to be updated by hand.
5. `extensions/bash-command-collapse/render.test.ts` resolves the repository root by walking up to the first `.git` directory instead of the snapshot's hard-coded four `..` segments. The snapshot nests two levels deeper (`clients/pi/extensions/…` vs `extensions/…`), so the hard-coded form resolves the dangerous-mode probe into `$HOME` here and the test fails; the walk-up form works in both layouts. **`rsync` overwrites this file on every sync** — re-apply the delta afterwards, and expect it to be the one line `diff -r` reports.
6. `skills/pi-theme-from-palette/SKILL.md` points at this repository's paths instead of the snapshot's: the reference theme is `<package>/themes/pi-coder-1337.json`, the five reference skins are `<package>/themes/*.json` and the slot table is `<package>/assets/pi-coder-palettes.html` (the snapshot says `<repo>/clients/pi/themes/…` and `<repo>/docs/pi-coder-palettes.html`). The snapshot keeps the palette HTML in its `docs/`, this package keeps its own copy in `assets/` — the two files are byte-identical (the 2026-10-07 redesign is in both), so delta 6 is the paths only. **`cp` overwrites it on every sync**; re-apply the delta.

7. **The privacy scrub**, which the sync cannot carry because upstream does not have it. Ten passes (2.5.2 / 2.5.3 / 2.5.4 / 2.5.5 / 2.5.6 / 2.5.7 / 2.5.8 / 2.5.9 / 2.6.1 / 2.6.2) removed company-intranet and credential material from files that the package publishes: the handbook's internal-dashboard row, its follow-up paragraphs and its `~/.pi/agent/extensions/coding-monitor-sync/` storage row (delta 3 keeps everything else verbatim), the `mcp-tree` / `tool-search-tree` / `explored-group` / `memory` fixtures (`knowledge-bot`, `contact_platform`, `版本进展`, `example-workspace`, a neutral address), the real workspace path in `skill-invocation-reorder.test.ts` (`/Users/example/workspace/...`), and the example keys in `voice/*.test.ts` and `voice/aliyun.ts`'s mask comment (`sk-0123456789abcdef0123456789abcdef`). `assets/ayu2.png` had an intranet GitLab line painted out with an `ffmpeg` drawbox, and `voice/text.test.ts`'s sample conclusion named a private GitLab remote (`private GitLab` is the neutral form). **2.5.7 added two new sites**, both arriving with the new `interrupt-marker/`: a parenthetical naming the local dashboard-sync extension in `index.ts`'s header, and the same name in the slow-settled-handler fixture's comment in `interrupt-marker.e2e.test.ts` — plus a third in the handbook's new `interrupt-marker` row. **2.5.8 added no new site**: the seven incoming commits touched no new extension, so the scrub was exactly the standing list — thirteen delta-7 files under `extensions/` (beside delta 5's `render.test.ts`) plus nine scrubbed places in the handbook: the deliberate-differences heading (back to 「三处」) and the two lines under it, the `interrupt-marker` row's parenthetical, the skill-frequency parenthetical (back to `reading-notes`), the `mcp-tree` row's two spots, the dashboard storage row, the three-line follow-up paragraph, and the snapshot-convention line. **2.5.9 added no new site either.** **2.6.1 added one**: upstream's handbook now spells out the vendor hook's generated file name and its `injectPiExtension` entry point in the `extensions` bullet, so that bullet became `-/Users/bachi/.pi/agent/extensions/<vendor-hook>.js` with the mechanism described and the product name dropped, and the historical `~/.loongsuite-pilot/…` parenthetical went with it (`loongsuite` is on the term list for exactly this reason). **2.6.2 added one, and it is the first site outside the recorded term list**: the new `thinking-collapse/summary.ts` and `summary.test.ts` carry a third party's real home directory as a sample sentence (`/Users/hfy/mc-heavy`), which the term list cannot see — the sweep that found it was the "real user paths and e-mail addresses" pass, not the term list. It is now `/Users/example/mc-heavy` in the test and 「指向某个目录」 in the module's prose; the acceptance path is the `映射` family (`指向`), not the path literal, so the substitution changes no behaviour. **Every sync restores all of it** — `rsync` overwrites the `.ts` fixtures and `cp` overwrites the handbook — so re-apply the whole list afterwards and check it with `rg -n 'alibaba|taobao|coding-monitor|dingtalk|repo_bot|repo-bot|双十一|bachi-workspace|e08b024605|内网|loongsuite'` (expect no hits). Sweep the **new** files separately too: a new extension carries its own prose, and the recorded term list only catches what previous passes already knew about — 2.6.2's new site is the proof. **Four sweeps, not one** (2.5.8's practice): the term list over `extensions/ config/ themes/ skills/ docs/handbook.zh.md`; the handbook **per term** with `grep -c`, because one case-insensitive pass hides prose inside very long Markdown table rows; a credential-shape scan (`sk-`, hex ≥ 24, JWT, `ghp_`, `AKIA`, bearer, key-assignment) diffed against `git show HEAD:<file>` so only *newly introduced* strings surface; and a hostname/IP/port set-difference between the old and new handbook. One judgement worth keeping: the qoder catalog ids (`mode-24b28ef…`, since 2.5.8 `mode-6b51c5e2…` / `mode-7f5c1e7c…`, and since 2.5.9 `mode-3e7ce19f…`) are **routing identifiers** the gateway passes as `model:`, not credentials — the real key is `QODER_PAT` from the environment and never appears in the package; verify that in `gateway/config.yaml` before treating a hex string as a leak. The durable fix belongs upstream, in `clients/pi/`.

**A sync copies the snapshot; it does not redesign it.** Work that belongs upstream — fixing a pi-version coupling, adding a switch, changing a render — goes into `clients/pi/` first and arrives here on the next sync, which is what keeps `diff -r` meaningful (it is the only signal that nothing was silently dropped). Two things this rules out in practice: never "fix" a test here to make it pass (the standing failures plus the cancelled case are recorded, not repaired — see [Tests](#tests)), and never edit a file here without checking whether the change belongs in the snapshot instead.

So when the snapshot changes upstream:

```bash
SRC=/Users/bachi/jaylli/litellm-any/clients/pi   # the snapshot the extension lives in
DST=/Users/bachi/jaylli/pi-coder                 # this package
rsync -a --delete "$SRC/extensions/" "$DST/extensions/"
rsync -a --delete --include='*.json' --exclude='*' "$SRC/themes/" "$DST/themes/"
cp "$SRC/AGENTS.md" "$DST/config/AGENTS.md"
cp "$SRC/AGENTS.core.md" "$DST/config/AGENTS.core.md"   # the distilled core `core-rules` re-injects
cp "$SRC/README.md" "$DST/docs/handbook.zh.md"   # the handbook is the snapshot README, verbatim
for d in "$SRC"/skills/*/; do n=$(basename "$d"); mkdir -p "$DST/skills/$n"; cp "$d/SKILL.md" "$DST/skills/$n/SKILL.md"; done   # then re-apply delta 6
cp /path/to/litellm-any/docs/pi-coder-palettes.html "$DST/assets/pi-coder-palettes.html"
diff -r "$SRC/extensions" "$DST/extensions"     # expect: render.test.ts (delta 5) + the scrub in mcp-tree / tool-search-tree / explored-group / memory / voice / skill-invocation-reorder / interrupt-marker (delta 7)
diff -r "$SRC/themes" "$DST/themes"              # expect: only ayu1.png / ayu2.png, which live in assets/ here
diff "$SRC/README.md" "$DST/docs/handbook.zh.md"  # expect: only the delta-7 scrub
diff "$DST/config/settings.json" "$SRC/config/settings.json"   # expect: only the model selections + defaultExtensions of delta 1
npm test
# bump "version" in package.json, add a CHANGELOG entry, update the counts in README.md and docs/
```

**Run `rsync --dry-run` first and read its deletions.** Those two commands each carry `--delete`, and it is the deletions rather than the copies that cannot be undone. Before the transfer, `rsync -an --delete --out-format='%o %n' "$SRC/extensions/" "$DST/extensions/" | grep '^del'` lists exactly what will be removed; the file names should match the upstream removals you already know about from `git log` in the snapshot repository, and anything else is a size or path mistake worth stopping for. The 2.4.0 sync deleted nothing — every change was an addition — and 2.5.2 was the same, which is why their `diff -r` was clean apart from delta 5.

`config/settings.json` is **not** in that list of copies: it is hand-reconciled, because a blind `cp` would ship the gateway's model ids. Read delta 1, apply the snapshot's new keys by hand, and leave the model selections out.

The two `rsync --delete` runs are deliberate: a snapshot sync must remove what upstream removed. `cp -R` leaves stale files behind — `themes/pi-coder-summer-night.json` survived this way in 2.0.0–2.0.5 — and a stale theme or extension is invisible until someone notices it in `/theme` or a startup list. Because `--delete` is destructive, run it only against `extensions/` and `themes/`, where the destination is a pure copy of the source; never against `docs/`, `assets/` or `config/`.

`docs/handbook.zh.md` is the snapshot README with delta 7 applied, so it is not hand-edited here for anything else; the package-specific instructions live in the English docs. It still describes the snapshot's own repository layout (`cp clients/pi/...`), which is the machine it was written for.

Nothing else is copied. `config/settings.json` is the only file in the package that may differ from the snapshot in content, and `diff` on it is expected to show exactly the machine-local entries of delta 1 (the model selections and `defaultExtensions`) and nothing else; everything under `docs/`, plus `README.md`, `CHANGELOG.md` and `assets/`, is written for this package and is not touched by a sync.

Two things under `extensions/` are newer than the sync procedure above and belong in the checklist: `bash-command-collapse/sandbox.ts`, `allowlist.ts` and `sandbox-mode.ts` are **live code** (imported by `sandbox-boundary/`, and `sandbox-mode.ts` also by `plan-mode/`), not test helpers, so deleting that directory breaks two more extensions; `recap/subagents.ts` is likewise live code imported by `verify-loop/`; and the persistent allowlist at `~/.pi/agent/sandbox-allowlist.json` is **machine-local state**, deliberately absent from `clients/pi/` — a sync must never copy it in either direction.

Three more cross-directory imports arrived with 2.4.0 and carry the same warning: `statusline/line.ts` imports `STATUS_KEY` from `background-tasks/status.ts` **and** `REPORTING_STATUS_KEY` / `REPORTING_LABEL` from `voice/status.ts`, so the statusline is no longer droppable on its own; `voice/` and `web-search-tree/` both depend on nothing else here but both fail soft when their external counterpart is missing (`pi-web-access` absent, no Aliyun key). A fourth arrived in 2.5.2: `bash-command-collapse.ts` and `tool-diff.ts` import `theme-extra/colors.ts` for the `vars`-based extension colors, so a copy that drops `theme-extra/` silently loses that color rather than failing to load. The pattern behind all of these: a constant or a pure helper that two extensions must agree on lives in one file and is **imported**, never duplicated as a literal — a drifted literal produces no error at all, just a silently missing feature.

**Two more arrived in 2.5.7**, and one of them makes a formerly droppable directory load-bearing: `worktree/index.ts` imports `linkIgnoredDirs` from `background-tasks/worktree.ts` (the symlink-the-ignored-dirs helper the background-task worktree already used), so `background-tasks/` must ship with `worktree/` — dropping it is a hard load failure, not a lost color. And `bash-command-collapse/git-meta.ts` is **live code**, imported by `bash-command-collapse.ts` to add the main repo's `.git` to the delete boundary when the session cwd is a linked worktree (`git add` / `git commit` rename lock files, and rename is charged as an unlink on the source — without it a worktree session cannot commit). That file is a fourth live module in the helper-looking `bash-command-collapse/` directory, beside `sandbox.ts`, `allowlist.ts` and `sandbox-mode.ts`.

## Publishing

```bash
npm login                 # first time only
npm pack --dry-run        # inspect the tarball before publishing
npm publish
```

- The name is scoped, so `publishConfig.access: "public"` is already set — without it npm refuses to publish a scoped package publicly on a free account.
- `keywords` includes `pi-package`, which is what makes the package appear in the [pi.dev gallery](https://pi.dev/packages). Keep it.
- `files` decides the tarball contents; nothing else is uploaded. `.git` and `node_modules` are never included.
- Bump `version` before each publish (npm rejects re-publishing an existing version) and add the corresponding `CHANGELOG.md` entry.
- To test the exact artifact that would be published, pack it and install the **extracted directory** — pi treats a file path as a single extension, so a `.tgz` path fails with `Unknown file extension ".tgz"`:

  ```bash
  npm pack
  mkdir -p /tmp/pi-pkg && tar -xzf bachi-pi-coder-1.0.0.tgz -C /tmp/pi-pkg
  PI_CODING_AGENT_DIR=$(mktemp -d) pi install /tmp/pi-pkg/package
  ```

## How the package appears on pi.dev

The [package catalog](https://pi.dev/packages) is indexed from npm — there is no submission form or upload endpoint (`/api/*` answers `501 API routes are reserved for future features`). Publishing to npm with `pi-package` in `keywords` is the whole mechanism; the crawl picks the package up within minutes and it appears in the *Recently published* feed and in the full list.

The **detail page renders this README as its body**, so `README.md` is the gallery landing page, not just npm metadata:

- Relative links (`docs/extensions.md`, `extensions/tool-diff.ts`) are rewritten against the `repository` field, so they resolve in the gallery — both `https://github.com/jayli/pi-coder/blob/main/docs/...` and a jsDelivr CDN form are used.
- The page leads with the description, badges, and any `pi.image` / `pi.video` preview, then the README.
- Resource chips (`extension`, `theme`, …) come from the `pi` manifest, so an accurate manifest is also accurate marketing.
- The catalog adds a `report` link to `earendil-works/pi` issues automatically.

### Post-publish checklist

```bash
npm view @bachi/pi-coder version --registry=https://registry.npmjs.org   # the version you just pushed
curl -s -o /dev/null -w '%{http_code}\n' https://pi.dev/packages/@bachi/pi-coder   # 404 before indexing, 200 after
pi install npm:@bachi/pi-coder
```

Once the package exists on npm, two optional additions become safe (they render as broken until then):

1. **Badges** at the top of the README, as the reference packages do:

   ```markdown
   ![npm](https://img.shields.io/npm/v/@bachi/pi-coder?style=for-the-badge)
   ![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge)
   ![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Linux-blue?style=for-the-badge)
   ```

2. **A preview asset** — done: `package.json` declares `pi.image` pointing at `assets/demo-server-https.gif`, and the README links that capture instead of embedding it — GitHub proxies every off-domain image through camo, which answers `Content length exceeded` above 5 MiB (measured: 4.26 MB renders, 5.29 MB does not), and the capture is 13.3 MB. The README embeds `assets/ayu1.png` (1502×1690) at `width="700"` and links `assets/pi-coder-palettes.html`, a self-contained palette page, from its first line, its theme section and its documentation table. That one link goes through `raw.githack.com` rather than jsDelivr: jsDelivr serves every `.html` file as `text/plain`, so a browser shows the markup instead of the page ([jsdelivr#18111](https://github.com/jsdelivr/jsdelivr/issues/18111)). The assets live in `assets/`, which is not in the npm `files` list, so they stay out of the tarball. They are served through jsDelivr (`https://cdn.jsdelivr.net/gh/jayli/pi-coder@main/assets/...`) rather than `raw.githubusercontent.com`, which timed out intermittently from this machine; either form needs `assets/` to be on `main`. jsDelivr is not a guarantee of edge service either: an uncached blob answers 301 to `raw.githubusercontent.com`, and branch pointers (`@main`) are cached for 12 h, so a pushed replacement can stay invisible for a while (purge it with `https://purge.jsdelivr.net/gh/jayli/pi-coder@main/...`). jsDelivr does not serve GitHub files over 20 MB, so anything near that size has to be compressed first. The current capture is a 38.0 s, 1002×690, 16.67 fps GIF made from a 2042×1406 H.264 screen recording (75.96 s, no audio) played at **2×**: the source is a 2× Retina capture of a 1021×703 window, and its aspect (1.452) is narrower than the previous frame's (1.780) — filling 1002×563 would have meant centre-cropping 63 px off the top and bottom, which cuts away the terminal's title bar and its statusline (the model name, `Ctx`, `thinking`), the exact things the demo exists to show. So the frame follows the source instead: `scale=1002:690:flags=lanczos`, no crop and no pillarbox. It was encoded with `ffmpeg` (installed again on this machine by 2026-12-08) in one pass — `setpts=PTS/2,fps=100/6,scale=1002:690`, `palettegen(max_colors=256,stats_mode=diff)` + `paletteuse(dither=sierra2_4a,diff_mode=rectangle)` — then `gifsicle -O3 --lossy=80`: 10.1 MB → **7.03 MB**, with a time-aligned mean absolute error of **1.19/255** against the pre-optimization encode. Alignment has to be by timestamp, not frame index: `-O3` merges duplicate frames (634 → 598), so an index-based comparison reports an error for a file whose content matches. Three settings were measured and rejected: `dither=bayer` (2.39/255), `--lossy=60` (1.12/255 but 7.10 MB — no size win for the extra pass), and `--colors 128` (6.47 MB with the error at 3.54/255). The whole capture is **7.0 MB at 598 frames ≈ 12 KB per frame**, the same bytes-per-frame the two earlier captures landed on — a capture's size is still driven by its frame count, which is why halving the source duration halved the file. The previous capture (2.5.1) was a 64.3 s / 1002×563 file cut from a 1280×764 recording, encoded **without `ffmpeg`** through `AVFoundation` (`AVAssetImageGenerator`) into an ImageIO GIF (`--lossy=80`, 0.40/255 against its own pre-optimization encode); the one before that (2.5.0) used `ffmpeg`'s `scale=1002:563` + `dither=none` and `gifsicle -O3 --lossy=20`, 12.6 MB → 7.3 MB at 30.8 s. To use a video instead, upload an MP4 (a `github.com/user-attachments/...` URL works) and declare `pi.video`:

   ```json
   "pi": {
     "extensions": ["./extensions"],
     "themes": ["./themes"],
     "video": "https://github.com/user-attachments/assets/..."
   }
   ```

   `video` takes precedence over `image` when both are set; on desktop the video autoplays on hover and opens fullscreen on click. Re-publish after changing the manifest.
