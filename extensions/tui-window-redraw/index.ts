/**
 * index.ts — pi 启动时自动给 bundle 打「视口上方有变化时窗口化重绘」补丁。
 *
 * 修的问题：regular（非全屏）模式下，只要**视口上方**有任何一行变化，pi 就
 * `fullRender(true)` —— 清屏 + **清空整个 scrollback** + 从第 0 行整份重画。实测写出量随会话
 * 长度线性增长（视口 20 行、改视口上方 1 行）：100 行 → 4.6KB；1000 行 → 47KB；3000 行 → 143KB。
 * 而视口内的变化只写 35–384 字节、不清屏。
 *
 * 触发源是分组扩展的「组长代画整棵树」契约：每次成员加入 / 就绪 / 拿结果都改**组长那一行**，
 * 组一长组长就在几百行之上。实现细节与改法见 `patch.ts` 顶部。
 *
 * ## 为什么是「扩展改 bundle」而不是「扩展改行为」
 *
 * 判定发生在 `TuiMainScreen.doRender()` 内部，扩展拿不到任何接缝能改这件事 —— 组件只能决定
 * 自己 `render()` 返回什么行，管不到 pi 拿到那些行之后怎么处理。唯一可行的位置是 runtime 真正
 * 执行的那份 bundle chunk（`pi-tui-image-fix` 修 kitty 图片闪烁走的是同一条路）。
 *
 * ## 自愈语义（关键 —— 回答「pi update 之后要不要重跑」）
 *
 * `pi update --self` 会换掉整个 `dist/bundle/chunks/`。本扩展**每次启动**都检查一次：
 *
 *   - 缺补丁 → 补上，并 `notify` 一行；
 *   - 已打过 → 静默（不打扰）；
 *   - 锚点找不到（上游改了这段代码，或已经自己修好了）→ **什么都不做**，只在中枢日志记一句；
 *     宁可不修，也不要往陌生代码里塞字符串。
 *
 * 所以升级后**不需要手动重跑**：下一次启动 pi 就自动补回。代价是升级后那一会话仍用旧代码
 * （从第二次启动起恢复正常）。
 *
 * ## 关掉
 *
 * `PI_TUI_WINDOW_REDRAW=off` 完全停用（连状态检查都不跑）。想恢复上游原始字节：
 * `node cli.ts --restore`。
 */

import fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { applyPatch, describeStatus, status } from "./patch.ts";

/**
 * 诊断日志。**不用 console.***：扩展的 stderr 会干扰 TUI（alt-screen 里冒一行会打乱布局）。
 * 写文件而不是写屏幕，出问题时可查。
 */
function log(line: string): void {
	try {
		const dir = `${process.env.HOME}/.pi/agent`;
		fs.mkdirSync(dir, { recursive: true });
		fs.appendFileSync(`${dir}/tui-window-redraw.log`, `[${new Date().toISOString()}] ${line}\n`);
	} catch {
		// 记不下就算了：这个扩展失败绝不能让 pi 起不来。
	}
}

export default function (pi: ExtensionAPI) {
	if ((process.env.PI_TUI_WINDOW_REDRAW ?? "").toLowerCase() === "off") {
		log("disabled via PI_TUI_WINDOW_REDRAW=off");
		return;
	}

	// 扩展加载期就修：此刻 bundle 已经加载完，但这一帧还没开始画，顺序上是安全的。
	let notice: string | undefined;
	try {
		const before = status();
		const result = applyPatch();
		if (!result.ok) {
			log(`apply failed (${result.reason}): ${result.detail}`);
		} else if (result.changed) {
			log(`applied to ${result.relative} (backup ${result.backup})`);
			notice = "窗口化重绘修复已重新应用（pi 升级后自愈）";
		} else if (result.reason === "already-patched") {
			log(`already patched: ${describeStatus(result.status)}`);
		} else {
			// anchor-missing 等：不打扰用户，只留痕迹。
			log(`skipped (${result.reason}): ${describeStatus(before)}`);
		}
	} catch (error) {
		log(`unexpected error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
	}

	if (notice) {
		// 只有真的改了文件才提示 —— 每次启动都弹一行会很烦。
		pi.on("session_start", (_event, ctx) => {
			try {
				ctx.ui.notify(notice, "info");
			} catch {
				// stale ctx / 非交互模式：忽略。
			}
		});
	}
}
