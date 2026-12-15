/**
 * rewind/status.ts — `rewind` 保留 status key 的单一来源。
 *
 * `index.ts` 用 `ctx.ui.setStatus(STATUS_KEY, "◆ N checkpoints")` 发布，`statusline/line.ts`
 * 要认出这一条（有后台任务在跑时把它从第二行剔掉，给 dock 让位，用户 2026-12-05 定）——
 * 于是键名必须两边一致。与 `plan-mode` / `background-tasks` / `voice` 三个保留键同一套
 * 跨目录 import 取舍：两份字面量一旦漂移，那条 status 会静默退化成普通条目，没有任何报错。
 *
 * 不 import pi / pi-tui，`node --test` 能直接 import（与 statusline 那侧同一个理由）。
 */

/** statusline 侧的保留 status key（`rewind/index.ts` 发布、`statusline/line.ts` 识别）。 */
export const STATUS_KEY = "rewind";
