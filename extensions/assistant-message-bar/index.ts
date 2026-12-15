/**
 * assistant-message-bar — 正文块行首 `•` + 左边距两格（接线）
 *
 * 本文件只做接线：补丁装在 pi 的 `AssistantMessageComponent.prototype.render` 上（`bar.ts` 是纯
 * 逻辑，不 import pi，`node --test` 能直跑）。为什么必须打原型补丁、为什么宽度不能靠补空格，
 * 见 `bar.ts` 文件头。
 *
 * 补丁在**模块求值 / session_start 时**装：
 *   - 标记补丁在模块求值时先装一次（此时取色源还是空，`bar.ts` 会画一个不上色的 `•`），这样它
 *     一定赶在第一次渲染之前到位，不依赖事件顺序。`session_start` 一到就把取色源补成
 *     `ctx.ui.theme` —— 那是个跨 `/theme` 换肤的活 Proxy，换肤下一帧即跟随。
 *
 * 取色源还必须在**会话被替换的那一瞬间**摘掉，否则会打死整个 pi（`user-message-bar` 2026-09-20
 * 实测过同一个坑）：pi 的 `teardownCurrent()` 顺序是 emit `session_shutdown` → `resetExtensionUI()`
 * → `session.dispose()`（里面 `extensionRunner.invalidate()`）—— 从第三步入起，旧 ctx 的**任何**
 * 属性读取都抛；而旧消息这时还挂在 `chatContainer` 上，pi 要等下一次 `renderCurrentSessionState()`
 * 才清。这段窗口里渲染 tick 抛出的异常没人接得住，直达 `uncaughtException` 让进程 `exit(1)`
 * （`/clear`、`/new`、`/resume`、`/fork`、`/reload` 全走这条路）。所以 `session_shutdown` 一到就
 * 把取色源复位成空，读皮肤再兜一层 try/catch —— 最坏只是那几帧标记不上色。
 *
 * 为什么只动正文、不动 thinking：thinking 行由 pi 用另一个 markdown 槽（`kind === "thinking"`）
 * 或 `Text` 渲染，`bar.ts` 按 `markdownSlots` 的 kind 把行区间划开，thinking 与空行一格不碰。
 *
 * `PI_ASSISTANT_MESSAGE_BAR=off` 关闭；`PI_ASSISTANT_MESSAGE_BAR_COLOR=<皮肤槽位名>` 换标记颜色
 * （默认 `muted`，即皮肤的弱化文字色，与用户消息的 `›` 同槽）。
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { AssistantMessageComponent } from "@earendil-works/pi-coding-agent";

import { DEFAULT_COLOR_NAME, installAssistantMessageBar, type ThemeColorSource } from "./bar.ts";

export default function (pi: ExtensionAPI) {
	if (process.env.PI_ASSISTANT_MESSAGE_BAR === "off") return;
	const colorName = process.env.PI_ASSISTANT_MESSAGE_BAR_COLOR?.trim() || DEFAULT_COLOR_NAME;

	const dropThemeSource = (): void => {
		installAssistantMessageBar({
			AssistantMessageComponent,
			theme: () => undefined,
			colorName,
		});
	};

	dropThemeSource();
	pi.on("session_start", (_event, ctx) => {
		installAssistantMessageBar({
			AssistantMessageComponent,
			theme: () => liveTheme(ctx),
			colorName,
		});
	});
	pi.on("session_shutdown", () => {
		dropThemeSource();
	});
}

/**
 * 读当前皮肤，**永不抛**：会话被替换 / reload 后 pi 会作废旧 ctx，读 `ctx.ui` 抛
 * `This extension ctx is stale …`，而渲染 tick 里的异常没人接得住，会打死整个 pi（见文件头）。
 * 读不到就当这一帧没有皮肤（标记不上色），下一个 `session_start` 补上。
 */
function liveTheme(ctx: ExtensionContext): ThemeColorSource | undefined {
	try {
		return ctx.ui.theme;
	} catch {
		return undefined;
	}
}
