/**
 * Think spinner 的纯文本层。
 *
 * 流式 thinking 已经不再进入对话内容；它只作为 working spinner 行尾的一小段文字出现。
 * 这里沿用原来的离线摘要器与随机冷却（`thinking-collapse/summary.ts`），只把出口从
 * Markdown 单行改成「给定剩余列数、超长从尾部省略」的 spinner 文本。颜色、斜体与扫光
 * 属于渲染层，留在 index.ts。
 */

import {
	advanceSummary,
	formatSummaryLine,
	type SummaryAdvance,
} from "../thinking-collapse/summary.ts";
import { MAX_PROMPT_SCAN_CHARS, flattenPrompt, type WidthFn } from "./working-summary.ts";

export type ThinkSpinnerState = SummaryAdvance;

export type TruncateFn = (text: string, width: number, ellipsis: string) => string;

/** 推进当前 thinking 段的摘要状态；正文增长与冷却到期都走同一份原逻辑。 */
export function advanceThinkSpinner(
	prev: ThinkSpinnerState | undefined,
	text: string,
	elapsedMs: number,
): ThinkSpinnerState {
	return advanceSummary(prev, text, elapsedMs);
}

/**
 * 生成 spinner 行尾显示的文本。有合格摘要就显示摘要；首帧/无候选时退回压平后的原文，
 * 保证 Think 一开始就有内容，而不是等第一句完整结论。超过剩余列数时从尾部补 `…`。
 */
export function formatThinkSpinnerBody(
	state: ThinkSpinnerState | undefined,
	text: string,
	maxWidth: number,
	widthOf: WidthFn,
	truncate: TruncateFn,
): string {
	if (!Number.isFinite(maxWidth) || maxWidth < 1 || text === "") return "";
	const fallback = flattenPrompt(text);
	const body = formatSummaryLine(state?.summary ?? null, fallback);
	if (body === "") return "";
	if (widthOf(body) <= maxWidth) return body;
	return truncate(body, Math.floor(maxWidth), "…");
}

/**
 * `/thinkflow on` 的 spinner 出口：保留最新到达的尾部，超宽时从头部省略。
 *
 * 这是旧滚动行在 spinner 行尾里的等价形态；默认 `/thinkflow off` 不走这里，而是使用上面的摘要
 * 抽取。两者不折行、不进入对话内容，也不改变已有灯光逻辑。
 */
export function formatThinkSpinnerFlow(
	text: string,
	maxWidth: number,
	widthOf: WidthFn,
): string {
	if (!Number.isFinite(maxWidth) || maxWidth < 2 || text === "") return "";
	// 旧摘要器只看末尾；滚动模式同样只看最新的一段，避免长 reasoning 固定停在最早的 4000 字。
	const source =
		text.length > MAX_PROMPT_SCAN_CHARS ? text.slice(text.length - MAX_PROMPT_SCAN_CHARS) : text;
	const flat = flattenPrompt(source, source.length);
	if (flat === "" || widthOf(flat) <= maxWidth) return flat;
	const budget = Math.floor(maxWidth) - widthOf("…");
	const chars = [...flat];
	let used = 0;
	let start = chars.length;
	while (start > 0) {
		const width = Math.max(0, widthOf(chars[start - 1] ?? ""));
		if (used + width > budget) break;
		used += width;
		start -= 1;
	}
	return `…${chars.slice(start).join("")}`;
}
