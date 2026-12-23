/**
 * connect/status.ts — `connect` 保留 status key 的单一来源。
 *
 * `index.ts` 用 `ctx.ui.setStatus(STATUS_KEY, "→ <peer>")` 发布 link 标记（等对端回复时是
 * `→ <peer> (waiting)`），`statusline/line.ts` 要认出这一条：**有后台任务 dock 时把它从第二行
 * 剔掉，给 dock 让位**（用户 2026-12-23 定，与 `rewind` 的 `◆ N checkpoints` 同一口径）——
 * 于是键名必须两边一致。与 `plan-mode` / `background-tasks` / `voice` / `rewind` 四个保留键
 * 同一套跨目录 import 取舍：两份字面量一旦漂移，那条 status 会静默不再让位，没有任何报错。
 *
 * 不 import pi / pi-tui，`node --test` 能直接 import（与 statusline 那侧同一个理由）。
 */

/** statusline 侧的保留 status key（`connect/index.ts` 发布、`statusline/line.ts` 识别）。 */
export const STATUS_KEY = "connect";
