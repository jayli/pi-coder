/**
 * context-estimate.ts — 压缩之后的本地上下文估算（纯逻辑，不 import pi / pi-tui）
 *
 * ## 为什么需要它
 *
 * pi 1.8.0 的 `getContextUsage()` 在**最近一次压缩之后、还没有任何 LLM 响应之前**明确返回
 * `percent: null`（源码注释：“the last assistant usage reflects pre-compaction context size …
 * context token count is unknown until the next LLM response”）。statusline 把 `null` 渲染成
 * `Ctx ?`，于是每次 `/compact`（以及阈值自动压缩、溢出恢复）之后都有一段 `?`：
 *
 * - 实测 75 个含压缩的会话文件：68 个在压缩后有正常响应，`?` 持续到那条响应为止 ——
 *   中位 72s，p90 464s，最长 9.2 小时（缩压完就聊别的去了）；另外 7 个压缩完就结束，`?` 永久。
 *
 * 那段时间里上下文**不是真的未知**：`ctx.sessionManager.buildSessionProjection()` 就是即将发给
 * 模型的完整消息列表（含系统提示 + 工具声明 + 压缩摘要 + 保留的近期轮次），把它按字数折成 token
 * 就是一个可用的估计。pi 内部有个同样思路的 `estimateTokens`（compaction 兜底与压缩预算都用它），
 * 但它按 **chars / 4** 一把尺子量所有文本 —— 对中文为主的会话低估得厉害。
 *
 * ## 为什么不是直接复用 pi 的 `estimateTokens`
 *
 * 两个原因：① 它没有从包入口导出（`estimateProjectedContextTokens` 在 `dist/core/compaction/` 里，
 * 而这个包的 `exports` 只开 `.` 与 `./rpc-entry`，深路径 import 会 `ERR_PACKAGE_PATH_NOT_EXPORTED`）；
 * ② 它不认识 CJK。**用 68 个真实「压缩后第一条响应」校准过**（把当时的 projection 估一遍，与
 * 那条 assistant 的真实 `usage.totalTokens` 比）：
 *
 *   | 量法                      | p10  | 中位 | p90  | 均值 |
 *   | ------------------------- | ---- | ---- | ---- | ---- |
 *   | 一律 chars/4（pi 的口径） | 0.53 | 0.78 | 1.25 | 0.80 |
 *   | 汉字 1 token、其余 /4     | 0.84 | 0.96 | 1.35 | 1.03 |
 *
 * 所以这里按「CJK 一个字 ≈ 一个 token、其它 4 字符 ≈ 一个 token」折算。误差仍在 ±40% 量级
 * （工具声明的 JSON、空白、英文散文的 token 密度各不相同），因此**渲染侧必须带 `~` 前缀**，
 * 不能让估算值冒充实测值：`Ctx ~42.0%`。
 *
 * ## 与 pi 的口径哪里对齐
 *
 * 消息形状的处理逐条照抄 pi 的 `estimateTokens`（`dist/core/compaction/compaction.js`），
 * 免得「同一份会话，pi 的预算与 statusline 的读数差一大截」：
 *
 * - `system`：正文 + `sections` 里每个非空段 + `toolsAdded` 的 JSON —— 工具声明是最大的一块；
 * - `assistant`：`text` + `thinking` + `toolCall`（工具名 + 参数的 JSON）；
 * - 图片块折 `IMAGE_CHARS = 4800` 字符（≈1200 token，与 pi 同值；**不能按 base64 长度算**，
 *   那会把一张截图估成上万 token）；
 * - `compactionSummary` / `branchSummary`：只算 `summary`；
 * - `bashExecution`：`excludeFromContext` 为真时算 0；
 * - 系统消息只算**最后一条**（pi 的 `estimateProjectedContextTokens` 就是「当前系统消息一次 +
 *   其余非 system 消息」，投影里通常也只有一条）。
 */

/** 估算只需要这些字段；pi 的 `Message` 结构兼容（多出来的字段一律忽略）。 */
export interface EstimatedMessage {
	role: string;
	content?: unknown;
	summary?: string;
	sections?: Record<string, string | undefined>;
	toolsAdded?: unknown;
	command?: string;
	output?: string;
	excludeFromContext?: boolean;
}

/** 单个图片块折算的字符数（pi 的 `ESTIMATED_IMAGE_CHARS`，≈1200 token）。 */
export const IMAGE_CHARS = 4800;

/** CJK 与全角标点：这些字符在 tokenizer 里基本一个字符一个 token，按 /4 量会低估一半以上。 */
const CJK_PATTERN = /[\u2e80-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/gu;

function countCjk(text: string): number {
	return text.match(CJK_PATTERN)?.length ?? 0;
}

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	let text = "";
	for (const block of content as { type?: string; text?: string }[]) {
		if (block?.type === "text" && typeof block.text === "string") text += block.text;
		else if (block?.type === "image") text += "x".repeat(IMAGE_CHARS);
	}
	return text;
}

/** 一条消息的可见字符（与 pi 的 char 统计逐项对齐，见文件头）。 */
function messageText(message: EstimatedMessage): string {
	switch (message.role) {
		case "system": {
			let text = contentText(message.content);
			for (const section of Object.values(message.sections ?? {})) {
				if (section) text += section;
			}
			if (message.toolsAdded !== undefined && message.toolsAdded !== null) {
				text += JSON.stringify(message.toolsAdded) ?? "";
			}
			return text;
		}
		case "assistant": {
			if (!Array.isArray(message.content)) return "";
			let text = "";
			for (const block of message.content as {
				type?: string;
				text?: string;
				thinking?: string;
				name?: string;
				arguments?: unknown;
			}[]) {
				if (block?.type === "text" && typeof block.text === "string") text += block.text;
				else if (block?.type === "thinking" && typeof block.thinking === "string") text += block.thinking;
				else if (block?.type === "toolCall") {
					text += `${block.name ?? ""}${JSON.stringify(block.arguments ?? {})}`;
				}
			}
			return text;
		}
		case "bashExecution":
			return message.excludeFromContext ? "" : `${message.command ?? ""}${message.output ?? ""}`;
		case "compactionSummary":
		case "branchSummary":
			return message.summary ?? "";
		default:
			return contentText(message.content);
	}
}

/** 单条消息的 token 估算：CJK 一个字一个 token，其余四字符一个 token。 */
export function estimateMessageTokens(message: EstimatedMessage): number {
	const text = messageText(message);
	if (text.length === 0) return 0;
	const cjk = countCjk(text);
	return Math.ceil(cjk + (text.length - cjk) / 4);
}

/**
 * 整份上下文的 token 估算：最后一条 system 消息算一次，其余消息逐条累加
 * （逐条 `ceil` 的口径与 pi 的 `estimateTokens` 一致）。
 */
export function estimateContextTokens(messages: readonly EstimatedMessage[]): number {
	let lastSystem = -1;
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (messages[index]?.role === "system") {
			lastSystem = index;
			break;
		}
	}
	let total = 0;
	for (let index = 0; index < messages.length; index += 1) {
		const message = messages[index];
		if (!message) continue;
		if (message.role === "system" && index !== lastSystem) continue;
		total += estimateMessageTokens(message);
	}
	return total;
}
