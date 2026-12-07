/**
 * memory/lint — CC 2.1.308 的写入侧回压规则（纯函数，无 pi 依赖）。
 *
 * CC 把这些批评挂在 PostToolUse 钩子上（`a4t` / `d4t` / `c4t`），模型每次写完记忆
 * 文件后立刻看到。pi 没有 PostToolUse，等价位置是 `memory_write` / `memory_forget`
 * 的工具结果文本 —— 由 index.ts 调用本模块并把 `text` 追加到结果末尾。
 *
 * **这是 CC 的库从来不会长到装不下的原因**：它在 70% 就要求模型合并，而不是等溢出后
 * 想办法捞。阈值逐位取自反编译：`hGo=0.8`（警告线）、`aQ=0.7`（目标线）、
 * `mce=4096` / `vHe=200`（单文件召回上限）、`l4t=300`（description 长度闸）。
 *
 * 回压是**建议不是拒绝**：写入照样成功（CC 原文 "The write succeeded, but …"）。
 */

import { INDEX_MAX_BYTES, INDEX_MAX_LINES } from "./store.ts";

/** 到上限的这个比例就开始催压缩（CC `hGo`）。 */
export const CAP_WARN_RATIO = 0.8;
/** 催压缩时给出的目标比例（CC `aQ`）。 */
export const CAP_TARGET_RATIO = 0.7;
/** 单条记忆正文的字节上限（CC `mce`）：超出部分别的会话看不到。 */
export const FILE_MAX_BYTES = 4096;
/** 单条记忆正文的行数上限（CC `vHe`）。 */
export const FILE_MAX_LINES = 200;
/** description 超过这个字符数就要求压成一行（CC `l4t`）。 */
export const DESC_LINT_CHARS = 300;

export type MemoryLintKind =
	| "index-size"
	| "file-size"
	| "continuation"
	| "missing-description"
	| "long-description";

export interface MemoryLint {
	kind: MemoryLintKind;
	/** true = 已超限（Error 档）；false = 接近上限（approaching 档）。 */
	over: boolean;
	text: string;
}

/** 字节数的人类可读形式（文案用；断言只匹配关键短语，不锁死格式）。 */
function humanBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes}B`;
	return `${(bytes / 1024).toFixed(1)}KB`;
}

interface Dimension {
	frac: number;
	over: boolean;
	sizeDesc: string;
	capDesc: string;
	targetDesc: string;
}

/**
 * 两维（字节 / 行数）取占比更大的那一维决定文案口径 —— 与 CC `BKe` 同构。
 * 低于警告线返回 null（不说话）。
 */
function pickDimension(
	bytes: number,
	byteCap: number,
	lines: number | undefined,
	lineCap: number | undefined,
): Dimension | null {
	const dims: Dimension[] = [
		{
			frac: bytes / byteCap,
			over: bytes > byteCap,
			sizeDesc: humanBytes(bytes),
			capDesc: humanBytes(byteCap),
			targetDesc: humanBytes(Math.floor(byteCap * CAP_TARGET_RATIO)),
		},
	];
	if (lines !== undefined && lineCap !== undefined) {
		dims.push({
			frac: lines / lineCap,
			over: lines > lineCap,
			sizeDesc: `${lines} lines`,
			capDesc: `${lineCap}-line`,
			targetDesc: `${Math.floor(lineCap * CAP_TARGET_RATIO)} lines`,
		});
	}
	const worst = dims.reduce((a, b) => (b.frac > a.frac ? b : a));
	return worst.frac < CAP_WARN_RATIO ? null : worst;
}

/**
 * 索引体积回压（CC `a4t` → `Yye`）。
 *
 * `sizeBytes` / `lineCount` 必须是**重建后索引的真实值** —— 拿旧值或估算值判闸，
 * 会在超限那一刻漏报。
 */
export function lintIndex(sizeBytes: number, lineCount: number, dropped = 0): MemoryLint | null {
	const dim = pickDimension(sizeBytes, INDEX_MAX_BYTES, lineCount, INDEX_MAX_LINES);
	// buildIndex 是「先判后加」，写出的 content 恒 ≤ 上限 ⇒ 字节闸先撞时光看体积永远不会 over。
	// 但 dropped > 0 意味着条目**已经**被静默丢掉，那就是 CC 说的 "already invisible to readers"。
	const over = dim === null ? dropped > 0 : dim.over || dropped > 0;
	if (dim === null && !over) return null;
	const size = dim ?? {
		sizeDesc: humanBytes(sizeBytes),
		capDesc: humanBytes(INDEX_MAX_BYTES),
		targetDesc: humanBytes(Math.floor(INDEX_MAX_BYTES * CAP_TARGET_RATIO)),
	};
	const target = Math.floor(INDEX_MAX_BYTES * CAP_TARGET_RATIO);
	const text = over
		? `Error: this write left the memory index at MEMORY.md at ${size.sizeDesc}, over its ${size.capDesc} read limit. ` +
			"The write succeeded, but everything past the limit is silently dropped each time the index is loaded — " +
			`entries at the end are already invisible to readers${dropped > 0 ? ` (${dropped} dropped now)` : ""}. ` +
			`Rewrite it to under ${target} bytes / ${size.targetDesc} now: ` +
			"keep one line per entry, move detail into topic files, and merge or drop stale entries."
		: `The memory index at MEMORY.md is ${size.sizeDesc}, approaching its ${size.capDesc} read limit. ` +
			`Compact it to under ${target} bytes / ${size.targetDesc} now: keep one line per entry, ` +
			"move detail into topic files, and merge or drop stale entries.";
	return { kind: "index-size", over, text };
}

/** 续接命名判据（CC `D2o`）：`foo-2` 且目录里有前序文件才算续接。 */
function continuationBase(name: string, siblingNames: readonly string[]): string | undefined {
	const match = /^(.*\D)-(\d{1,2})$/.exec(name);
	if (match === null) return undefined;
	const [, base, digits] = match;
	const n = Number(digits);
	if (base === undefined || n < 2) return undefined;
	const prev = String(n - 1);
	const candidates = [`${base}.md`, `${base}-${prev}.md`, `${base}-${prev.padStart(digits!.length, "0")}.md`];
	return candidates.some((c) => siblingNames.includes(c)) ? base : undefined;
}

/**
 * 单条记忆的回压（CC `d4t`）：体积超限 + 续接命名。两条可同时命中。
 *
 * `bodyBytes` 必须是 UTF-8 **字节**数（中文 3 字节/字），按字符数判会让超限文件漏网。
 */
export function lintFile(
	name: string,
	bodyBytes: number,
	bodyLines: number,
	siblingNames: readonly string[],
): MemoryLint[] {
	const lints: MemoryLint[] = [];
	const dim = pickDimension(bodyBytes, FILE_MAX_BYTES, bodyLines, FILE_MAX_LINES);
	if (dim !== null) {
		const head = dim.over
			? `Error: this write left the memory file at ${name}.md at ${dim.sizeDesc}, over the ${dim.capDesc} recall limit. ` +
				"The write succeeded, but recall shows other sessions only the first " +
				`${humanBytes(FILE_MAX_BYTES)} / ${FILE_MAX_LINES} lines of a memory file, so everything past that is invisible unless they open it. `
			: `The memory file at ${name}.md is ${dim.sizeDesc}, approaching the ${dim.capDesc} recall limit. `;
		lints.push({
			kind: "file-size",
			over: dim.over,
			text:
				head +
				`Rewrite it to under ${dim.targetDesc} now: keep one fact per file, split distinct facts into their own files, ` +
				"and summarize logs instead of appending. Do not continue it as a `-2` file.",
		});
	}
	const base = continuationBase(name, siblingNames);
	if (base !== undefined) {
		lints.push({
			kind: "continuation",
			over: false,
			text:
				`\`${name}.md\` looks like a continuation of \`${base}.md\`. ` +
				`Recall treats every file independently and shows only its first ${humanBytes(FILE_MAX_BYTES)}, so chained parts are rarely found. ` +
				`Fold the durable facts back into \`${base}.md\` (summarized to under ${humanBytes(Math.floor(FILE_MAX_BYTES * CAP_TARGET_RATIO))}) ` +
				"or give this file its own one-fact name and description.",
		});
	}
	return lints;
}

/**
 * description 回压（CC `d4t` 的两条 lint）：缺失 / 过长。
 *
 * `missing-description` 经 `memory_write` **不可达** —— 那里的 `!description` 拒绕比回压更强（直接不写）。
 * 保留它是为了与 CC 的六条规则逐条对应，并供其它调用方（如手改正文后的体检）复用。
 */
export function lintDescription(description: string | undefined): MemoryLint | null {
	if (description === undefined || description.trim() === "") {
		return {
			kind: "missing-description",
			over: false,
			text:
				"This memory file has no frontmatter `description`, so recall cannot reliably select it for future sessions. " +
				"Add the frontmatter block (name, description, metadata.type) at the top.",
		};
	}
	if (description.length > DESC_LINT_CHARS) {
		return {
			kind: "long-description",
			over: false,
			text:
				`This memory file's \`description\` is ${description.length} characters. ` +
				`Recall matches on it as a one-line summary; shorten it to one specific line (about ${Math.floor(DESC_LINT_CHARS / 2)} characters) ` +
				"that says what question the file answers.",
		};
	}
	return null;
}
