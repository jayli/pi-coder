# Themes

Five themes ship with this package: `pi-coder-1337` (the one `config/settings.json` selects), `pi-coder-nightfox`, `pi-coder-catppuccin`, `pi-coder-ayu` and `pi-coder-coffee`. All five carry the `pi-coder-` prefix, so their names cannot collide with themes from another installed package. Before 2.0.0 they shipped as `summer-night`, `catppuccin` and `ayu`; `pi-coder-summer-night` (an iceberg.vim palette) existed through 2.0.5 and was replaced by `pi-coder-1337`. The last two were added in 2.4.0, both produced by the [`pi-theme-from-palette`](../skills/pi-theme-from-palette/) skill that ships with this package.

## Switching themes

Two ways, both with the same result:

- `/theme` — the picker from `theme-command.ts`. Arrow keys preview live, Enter persists to `settings.json`, Esc leaves settings untouched. `/theme pi-coder-1337` switches directly.
- `/settings` → Theme — pi's built-in path, which also mixes in the light/dark auto modes.

pi loads themes from three places:

```
~/.pi/agent/themes/*.json      # global
.pi/themes/*.json              # project, after the project is trusted
<package>/themes/*.json        # packages — this is how these five arrive
```

The copy commands in [installation.md](installation.md#apply-the-global-config-files) put them in the global directory as well; that is optional, since the package already provides them.

## The five themes

### `pi-coder-1337`

The reference theme every other theme is built against, and the thinnest port: it takes Codex CLI's built-in syntax theme `1337` (Mark Herpich's Sublime palette, one of the 32 themes two-face bundles into the Codex binary; `[tui] theme = "1337"` in `~/.codex/config.toml` selects it). It was re-derived from the theme blob embedded in the local codex executable (a zlib-compressed scope→color table) and reconciled scope by scope against upstream's `1337.tmTheme`: all 48 named scopes matched, 37 of them byte-identical, and the remaining 11 are Codex merging a scope into `None` — neither side ever held two different values for one scope. **It is also the reference all the other themes are built against**: the skill copies the 37 secondary slots from this file byte-for-byte.

1337 defines **code syntax only** — `background` `#191919`, `foreground` `#f8f8f2`, `caret`, `selection` `#515151`, `lineHighlight`, `invisibles` `#3b3a32`, plus those 48 named scope entries in 28 distinct foreground colors. It has no UI slots at all, so of pi's 56 `colors` slots the syntax slots translate directly and the UI slots are picked from the same 28 values:

| pi slot | 1337 scope | Value |
| --- | --- | --- |
| `syntaxComment` | `comment` | `#6d6d6d` |
| `syntaxString` | `string` | `#fbe3bf` |
| `syntaxNumber` | `constant.numeric` | `#fdb082` |
| `syntaxVariable` | `variable` | `#e9fdac` |
| `syntaxKeyword` | `keyword` (`storage` and `entity.name.tag` share its value) | `#ff5e5e` |
| `syntaxFunction`, `syntaxType` | `entity.name.function` / `entity.name.class` / `entity.other.inherited-class` (all three same) | `#8cdaff` |
| `syntaxOperator` | no matching scope → falls back to `foreground` | `#f8f8f2` |
| `syntaxPunctuation` | `punctuation.definition.*` | `#ffffff` |

Two merges are deliberate. 1337 splits function/class names (`#8cdaff`) from library functions (`support.function`, `#6699cc`) while pi has one `syntaxFunction`: the shared value wins and `syntaxType` follows it. `#6699cc` (`support.function`) is no longer `mdLink`: as of 2026-10-28 `mdCode` / `mdLink` follow Codex 0.164's renderer and both are `#63a8f8` (ChatGPT blue, the dark-background accent fallback Codex uses when the theme defines no markdown scopes), each behind its own `vars.mdCodeBlue` / `vars.mdLinkBlue`, while `#6699cc` stays `thinkingLow`. And `mdHeading` does **not** take 1337's `markup.heading` (`#75715e`): that value is only 3.58:1 on `#191919`, and pi paints the startup list's `[Skills]` / `[Extensions]` section labels with `mdHeading` too; it uses `constant.language`'s orange `#ff8942` (7.46:1) instead.

The remaining UI slots come from 1337's own palette: `border` ← `selection` (`selectedBg` now points at `userBg` instead, so the `/resume` selected row and the prompt box share one surface — see `session-list-bg/`), `borderMuted` ← `invisibles`, `warning` ← `constant.numeric`, `success` ← git-gutter's insertion green `#a6e22e`, `toolTitle` ← the body foreground `fg` (`#f8f8f2`, changed 2026-12-05: every title word is the body colour, bold, so `syntaxFunction` / `syntaxType` stay on `#8cdaff` and the title no longer shares it), `toolOutput` ← `variable.parameter.function`, `mdListBullet` ← `storage.type` `#fbdfb5`, `bashMode` ← `variable.parameter`, `customMessageLabel` ← the PHP namespace pink `#ffb2f9`. The thinking ladder follows 1337's own cool→warm order, with the top two levels locked (below).

**Four values are locked to the removed `pi-coder-summer-night`**, not to 1337: `toolDiffAdded` / `toolDiffRemoved` (the diff foregrounds) and `thinkingXhigh` / `thinkingMax`. The diff line backgrounds are no longer slots of their own: they live in `vars.addedLine` / `vars.removedLine` and [`tool-diff.ts`](../extensions/tool-diff.ts) reads them from there (see [Custom tokens](#custom-tokens)). The old `toolDiffAddedBg` / `toolDiffRemovedBg` colors keys were dropped when pi 1.2.0 made the schema strict; the values did not move. Making the line backgrounds more visible means changing `vars.addedLine` / `vars.removedLine`, not `toolSuccessBg`.

`error` is deliberately **not** 1337's `markup.deleted` (`#f92672`): it shares one `vars.removedRed` (`#e27878`) with `toolDiffRemoved`, so editing one place changes both — 6.02:1 on `#191919` and 6.43:1 on `toolErrorBg`. `#f92672` and 1337's `support.constant` `#ecfdb9` are the only two 1337 values this theme gives up. `accent` / `borderAccent` are `#8cdaff`, the same value as `vars.funcBlue` but a **separate** variable, so tuning the accent does not repaint `syntaxFunction` / `syntaxType` with it. `mdCode` is the deep cyan `#0d92c1` (accent's previous value, 4.94:1), kept in its own `vars.mdCodeCyan`.

Four backgrounds are specified rather than derived: `userMessageBg` / `customMessageBg` `#242424`, `toolSuccessBg` `#202020`, `toolErrorBg` `#171010`, and `export.cardBg` `#181825` with `export.pageBg` `#111111`. `toolPendingBg` points at the same `vars.successCard` as `toolSuccessBg`, so a pending card and a finished one share one background — see [pending and success share a background](#pending-and-success-share-a-background).

The file has 36 `vars` and 56 colors (plus the three `export` keys), with no `#` literal in `colors` and no empty value. It also defines `vars.bashOutput` (`#999999`, its own variable) where `pi-coder-catppuccin` does not.

**All five skins point `selectedBg` at the same surface as `userMessageBg`** (2026-10-28): the `/resume` list's selected row, `/tree` and the pickers all follow `selectedBg`, and the user wanted them on the prompt box's surface. The change is in which `vars` entry `colors.selectedBg` points at, never in the variable itself — `pi-coder-1337`'s `selection` is also used by `border`, `mdCodeBlockBorder`, `mdQuoteBorder` and `thinkingMinimal`, so editing the value would have dragged those along. The connected rule: any skin that does not spell out `searchMatchBg` inherits it from `selectedBg` through pi's `theme-tokens.js` fallback, so **ayu and catppuccin write their old values out explicitly** (`searchMatchBg: "selectedBg"` / `"selected"`), otherwise the transcription's search-hit background would have jumped to the user-message surface too. Without that pin, `session-list-bg/`'s "keep the fill past the `…`" fix would have gone silently inert whenever the two ended up equal.

### `pi-coder-catppuccin`

A port of Catppuccin Mocha from [bacnh85/pi-extensions](https://github.com/bacnh85/pi-extensions), **re-calibrated in 2.5.7 against opencode's catppuccin role table**. The palette lives in `vars` (23 of them, of which 17 are upstream Mocha names) and `colors` only references it — 54 slots plus three `export` keys, no `#` literal in `colors`. It is the only theme that declares `appearance: "dark"`. **No slot is an empty string any more**: `text` now points at `vars.fg` (`#f8f8f2`, aligned with 1337's foreground rather than Mocha's `#CDD6F4`) and `syntaxVariable` at `red`. The rename `text` → `fg` is deliberate — six slots follow it (`text`, `userMessageText`, `searchMatchText`, `customMessageText`, `mdCodeBlock`, `syntaxPunctuation`). Roles were remapped throughout: `accent` `blue`, `mdHeading` `mauve`, `mdCode` `blue`, `mdQuote` `yellow`, `bashMode` `teal`, `customMessageLabel` `pink`, `error` `red`, `warning` `yellow`, and both tool backgrounds at `crust`. The unused helper vars (`pendingPanel`, `successPanel`, `exportInfoTint`, `selected`, `dimText`, `secondaryText`, `macchiatoLavender`, `maroon`, `sapphire`, `subtext1`) were dropped along with the slots that referenced them. **It now defines `vars.bashOutput`** (`#9399B2`), so bash output no longer falls back to `toolOutput` here. No color in any of the five themes is an integer — `bgAnsi()` emits `48;5;N` for one, which mixes poorly with a truecolor palette.

The two diff backgrounds moved to **1337's values** (`diffAddedBg` `#1c241b`, `diffRemovedBg` `#2e1c21`) while keeping catppuccin's own variable names, which `tool-diff.ts` looks up as the second spelling. So a diff line now reads the same in both skins.

One deliberate deviation from upstream beyond the layout: `thinkingXhigh` and `thinkingMax` leave the palette's `blue` for a neutral grey (`vars.thinkingGrey`, `#626262`), for the reason under `pi-coder-ayu` below. The top two levels are no longer one color across the package: `pi-coder-1337` locks them to `#696969`.

### `pi-coder-ayu`

A port of the official `ayu-dark` palette from [iodic/pi-ayu-themes](https://github.com/iodic/pi-ayu-themes), reformatted to the same four-section shape as `pi-coder-catppuccin.json` and with all 52 colors going through `vars`. Like `pi-coder-1337` — and unlike `pi-coder-catppuccin` — it defines `vars.bashOutput`.

Four deliberate deviations from upstream:

1. **Strings vs. added diff lines.** Upstream points `syntaxString` (strings in code) and `toolDiffAdded` (the foreground of added diff lines, including line numbers and `+`) at the same green `#AAD94C`. Here `syntaxString` points at a darker `stringGreen` (`#67a567`) so code strings and diff additions do not glow identically; diff additions keep the upstream green. Side effect: the new green is close in luminance to `muted`, so strings and comments are told apart mostly by hue.
2. **Thinking borders.** Upstream paints `thinkingXhigh` red (`#D95757`). Here `thinkingXhigh` and `thinkingMax` are both a neutral grey (`#626262`, the same treatment `pi-coder-catppuccin` uses), because the editor border takes the color of the current level and this setup defaults to `xhigh` — a red border reads as an error. The top two levels are now distinguished from each other only by luminance.
3. **Pending tool cards share the success background.** Upstream has `toolPendingBg: #10151F` (darker) and `toolSuccessBg: #171F24` (lighter), so a finished card is the lighter one; this file keeps `toolSuccessBg: #10151F` and points `toolPendingBg` at the same variable, so the two states are one color. The pending value moved several times before settling (`#171F24` → `#191919` → `#1d1c1d` → `#1b1c1d` → `#1f1f1f` → `#171717` → `""` → `toolSuccessBg`), always on a `vars` entry of its own: only `toolPendingBg` changed, while `userMessageBg` / `customMessageBg` keep `#1b1c1d`. The `vars` entries the old values lived on (`pendingCard` `#101017`, `toolPendingBg` `#171717`) are gone along with every other variable no slot references — see the trimming rule below.
4. **User message text has a fixed color.** `userMessageText` points at `textColor` (`#dbdbdd`, a var added for it) rather than `fg`, the terminal's default foreground, so user messages read the same on any terminal.

### Pending and success share a background

All five themes point `toolPendingBg` at the same variable as `toolSuccessBg` (`successCard` `#202020` in 1337 / coffee / nightfox, `toolSuccessBg` `#10151F` in ayu, `crust` `#11111B` in catppuccin since 2.5.7), so a tool card does not change color when it finishes. Until 2026-09-28 it was the empty string in all three, which meant "terminal default" — the same visual result (nothing changes at the moment the card finishes) reached from the other side. The change came with the tree-shaped tool blocks: `bash-command-collapse`, `read-path-collapse`, `tool-diff`, `simple-task`, `plan-mode`, `memory`, `background-tasks` and `ask-user-question` all declare `renderShell: "self"`, which bypasses pi's `contentBox` entirely, so **no background is painted for those blocks in any state** and the pending/success question does not arise for them. What is left using pi's default shell is every other tool (`grep` / `find` / `ls`, MCP tools, …) — `glob` and the tool blocks with no renderer are self-shell too, and for those a card that keeps one background across the pending→success transition is the calmer of the two options.

## Anatomy of a theme file

```jsonc
{
  "$schema": "...",
  "name": "pi-coder-1337",     // must equal the file name (minus .json)
  "vars": { "panelBg": "#0e1622", ... },
  "colors": { "bg": "panelBg", ... },
  "export": { "pageBg": "panelBg", "cardBg": "bg", "infoBg": "infoBg" }
}
```

- Every non-`#` value in `colors` is looked up in `vars`. A missing reference throws `Variable reference not found`, **the whole theme fails to load**, and pi falls back to the built-in `dark` theme without an error message. This is the single most common way to break a theme.
- An empty string means "terminal default foreground". Since 2.5.7 no slot in any of the five themes uses it — catppuccin's `text` and `syntaxVariable`, the last two, now point at `fg` and `red`.
- `export` only affects HTML produced by `/export`; when it is missing, pi derives those colors from `userMessageBg`. In these files it is set explicitly, and through `vars` references like every other color.
- **`vars` holds only variables a slot still uses**: blanking a color to `""` leaves the variable it pointed at referenced by nothing, and those entries are deleted rather than kept as spares (they cannot break loading either way, but they do read as if something used them). The single exception is `pi-coder-catppuccin`'s `pendingPanel` (`#0b151f`), kept whole as a ready value should the pending background ever come back. So the five files carry 35 / 31 / 27 / 45 / 45 `vars` for 56 / 52 / 52 / 56 / 56 colors.

## Custom tokens

Three extension-owned colors are **not** part of pi's official theme schema. Since pi **1.2.0** the schema is strict (`additionalProperties: false` on `colors`, `export` and the top level), so they cannot live in `colors` any more — one unknown key invalidates the **whole theme** and pi silently falls back to `system`. They live in `vars` instead, which has no key-name restriction:

| Variable | Read by | Effect |
| --- | --- | --- |
| `addedLine` | `tool-diff.ts` | Full-line background of added diff lines. |
| `removedLine` | `tool-diff.ts` | Full-line background of removed diff lines. |
| `bashOutput` | `bash-command-collapse.ts` | Foreground of bash output text only. |

`tool-diff` also accepts `diffAddedBg` / `diffRemovedBg`, the naming `pi-coder-ayu` and `pi-coder-catppuccin` use; both spellings are tried in that order. All five themes define the two diff backgrounds (as `addedLine` / `removedLine` in 1337, coffee and nightfox, as `diffAddedBg` / `diffRemovedBg` in ayu and catppuccin), and all five define `vars.bashOutput` (`#999999` in 1337 / coffee / nightfox, `#6B7385` in ayu, `#9399B2` in catppuccin).

### How `vars` are read

`vars` is documented by pi for custom values, but `createTheme()` only registers `colors` entries in the lookup table — `getFgAnsi()` / `theme.colors` cannot see a `vars` entry at all (measured 2026-10-12). So [`extensions/theme-extra/colors.ts`](../extensions/theme-extra/colors.ts) reads the active theme's **source file** (`theme.sourcePath`, available for user themes and the built-in dark / light alike), parses `vars`, and converts the value with pi-tui's own `foregroundAnsi` / `backgroundAnsi` — the same pair pi uses internally, so the SGR bytes match `getFgAnsi()` for the same value in both `truecolor` and `256color` mode. The file is cached by mtime and the theme object by `WeakMap`, so `/theme` and `/reload` pick up a changed skin.

Fallbacks are unchanged: a theme without `vars.bashOutput` (pi's built-ins; all five of these now define it) leaves bash output on `toolOutput`; a theme without a diff background name leaves `tool-diff` on `toolSuccessBg` / `toolErrorBg`. A value that is not a real color (a chained name, a typo) is caught and falls back the same way. `PI_THEME_VARS=off` disables the whole `vars` read — the escape hatch for a new extension paired with an old skin that still carries the deleted names.

### `bashOutput` in detail

pi's built-in bash renderer hardcodes output text to `toolOutput`, a slot shared by every tool (`read`, `grep`, `ls` all use it). To give bash output its own color, `bash-command-collapse.ts` temporarily swaps that one key in the module-level theme singleton while it delegates to the built-in renderer — the swap window must be synchronous, and it can only touch this one key. The value comes from `vars.bashOutput` through `themeVarAnsi()`; when the theme does not define it, nothing is swapped.

- Themes without the variable are unaffected — bash output simply uses `toolOutput`.
- To split the color out for any theme, add one **`vars`** entry; there is no `colors` line to add, and adding one now breaks the theme on pi 1.2.0+.
- `bashOutput` does not appear in the `/theme` preview swatches, which only draw pi's standard token list.

## Editing or porting a theme

Renaming a theme means changing **three** places: the file name, the `name` field inside it, and `theme` in `settings.json`. `loadThemeJson()` resolves `${name}.json`, so a mismatch shows the old name in the picker or leaves `theme` pointing at nothing. If the theme lives in `~/.pi/agent/themes/`, only the file name and `name` field matter; pi matches the setting by name.

A theme cannot verify itself. `toolDiffAddedBg` misspelled is silently ignored, and a bad `vars` reference silently drops you to `dark`. After writing a theme, at minimum:

```js
// parse with pi's own loader and resolve every token
validateThemeJson(path, themeJson)
const theme = loadThemeFromPath(path, "truecolor")   // and "256color"
for (const key of Object.keys(colors)) {
  theme.getFgAnsi(key); theme.getBgAnsi(key)   // throws on a missing vars reference
}
```

If you are porting an upstream theme, parse both files and compare `getFgAnsi()` / `getBgAnsi()` per token name. Identical values mean a faithful port; a difference is either an oversight or a deviation that belongs in a comment.

## Adding a theme

The [`pi-theme-from-palette`](../skills/pi-theme-from-palette/) skill ships with this package and automates exactly the above: it takes a foreign palette (a vim colorscheme, a tmTheme plist, a Codex theme export, or a bare hex list), re-derives the **22 primary slots** from it, copies the other 34 from `pi-coder-1337` (plus the three extension-owned `vars`), and then runs pi's own loader over both files in `truecolor` **and** `256color`, asserting that the secondary slots did not move (`LEAK` must be `none`) and that no `vars` reference dangles. Two rules it enforces, both learned the hard way:

- A new value gets a **new variable name**. Editing a value on an existing `vars` entry silently repaints every other slot that references it — and the shared variables are not obvious ones (`selection`, `comment`, `funcBlue`, `number`, `softFg`).
- Primary-versus-secondary is judged on the **resolved value**, never on the variable name. Identical names do not prove identical output.

Both `pi-coder-coffee` and `pi-coder-nightfox` were produced this way. Re-derived from the files rather than asserted: nightfox differs from `1337` in **20** slots and coffee in **21**, every one of them a primary slot, with zero secondary drift and unchanged `export` and key order. Neither is at 22 because `toolTitle` now follows the body foreground in every skin (2026-12-05), so it is no longer a per-palette choice — and coffee, rebuilt on VS Code 2026 Dark in 2.5.9, additionally leaves `selectedBg` on VS Code's list selection (`#383A3B`) while `userMessageBg` stays `#242424`, the only skin that breaks the "both point at the same surface" convention. In 2.6.3 coffee's `vsHeading` / `mdHeading` moved from `#79C0FF` to `#97D8EA` (the `thinkingMedium` / `tagAttr` blue), so `##` headings no longer share the link/code blue.
