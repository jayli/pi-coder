/**
 * edit-guard 的纯逻辑：判定「这次 edit 是不是盲改」、给失败结果补「最近匹配」提示。
 *
 * 不 import 任何 pi 模块：输入就是会话里真实的 toolCall / toolResult 形状，
 * 单测不需要解析 pi 包（与 interrupt-marker/core.ts 同款）。
 *
 * ## 为什么要有这道守卫
 *
 * 14 天全库实测（2026-12-18）：edit 2250 次、失败 140 次（6.2%）。失败里 59 次是
 * `Could not find edits[N]`、44 次 `Could not find the exact text`、12 次 overlap、
 * 8 次 duplicate、6 次 bad-json、4 次 no-change、4 次 ENOENT、3 次 empty-oldText。
 * **其中只有 2 次属于「本会话从未见过这个文件的内容」** —— 也就是说 pi 的 edit
 * 失败绝大部分不是盲改，而是「见过，但记岔了」（行号/空白/引号差异），**所以：
 *
 *   - 守卫只拦「会话里根本没有任何关于该文件的证据」这一小类（14 天 2 次、2 次都是真失败），
 *     不学 CC 的「没 read 过就拦」—— 那个口径在 pi 的真实用法下会误拦 150 次成功编辑
 *     （很多文件是在 bash 里 `cat`/`grep` 见过的，或 write 自己刚写的）。
 *   - 真正的收益在另一条：失败后给「最近匹配」的行号 + 原文，把「读文件→重发」的
 *     往返（~2 轮）压成 1 轮。
 *
 * ## 守卫的「证据」口径
 *
 * 三种任一成立即放行：
 *   1. 本会话成功 read / write 过该路径（同一规范路径）；
 *   2. oldText 里最长的一行（≥ 10 字符，strip 后）在之前的任意 tool 输出里出现过；
 *   3. oldText 没有任何 ≥ 10 字符的行（小改动 / 无语义锚点）—— 一律不拦，宁可不拦。
 */

/** 会话里"见过"的最小集合：读过的文件、出现在工具输出里的文本。只增不减。 */
export interface EvidenceStore {
	/** 文件内容出现过的路径（resolve 后的规范路径）。 */
	seenPaths: Set<string>;
	/** 稀疏采样的「见过」文本（锚点查询用，见 addEvidence）。 */
	text: string;
	/** 已被截断时置位（防止无限增长）。 */
	capped?: boolean;
}

const TEXT_CAP = 200_000;

export function createEvidence(): EvidenceStore {
	return { seenPaths: new Set<string>(), text: "" };
}

/** 追加一段工具输出文本（尾部保留 TEXT_CAP 字符）。 */
export function addEvidence(store: EvidenceStore, chunk: string): void {
	if (!chunk) return;
	store.text += "\n" + chunk;
	if (store.text.length > TEXT_CAP) store.text = store.text.slice(-TEXT_CAP);
}

/** 记录一个成功 read/write 过的路径。 */
export function noteSeenPath(store: EvidenceStore, path: string | undefined): void {
	if (typeof path === "string" && path !== "") store.seenPaths.add(path);
}

export function resetEvidence(store: EvidenceStore): void {
	store.seenPaths.clear();
	store.text = "";
}

/** 从 toolResult 的 content（string | 数组）里取纯文本。 */
export function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	let out = "";
	for (const block of content) {
		if (block && (block as { type?: unknown }).type === "text") {
			out += String((block as { text?: unknown }).text ?? "");
		}
	}
	return out;
}

/** edit 入参里本守卫关心的字段（pi 的 EditToolInput 是 { path, edits: [{oldText,newText}] }）。 */
export interface LooseEditInput {
	path?: unknown;
	edits?: unknown;
}

/**
 * 从一次 edit 的 oldText 里抽「锚点」：每个 edit 取最长的一行（strip 后 ≥ 10 字符，
 * 截 80 字符），作为「之前是否见过这段文本」的探针。
 *
 * 只需要一行：整块匹配失败常常是块内**某一行**变了，但其余行仍原样存在；只要有一行
 * 在之前的输出里出现过，就说明模型看过这个文件，不是盲改。
 */
export function anchorsOf(edits: unknown): string[] {
	if (!Array.isArray(edits)) return [];
	const out: string[] = [];
	for (const edit of edits) {
		const oldText = (edit as { oldText?: unknown } | null)?.oldText;
		if (typeof oldText !== "string") continue;
		let best = "";
		for (const line of oldText.split("\n")) {
			const s = line.trim();
			if (s.length >= 10 && s.length > best.length) best = s;
		}
		if (best !== "") out.push(best.slice(0, 80));
	}
	return out;
}

/**
 * 判定：这次 edit 要不要拦（盲改）。
 *
 * 返回非 null = 拦（附提示语）；null = 放行。
 * 放行条件见文件头「守卫的证据口径」三条。
 */
export function guardEdit(input: LooseEditInput | undefined, store: EvidenceStore, resolvedPath: string | undefined): string | null {
	if (!resolvedPath) return null;
	if (store.seenPaths.has(resolvedPath)) return null;
	const anchors = anchorsOf(input?.edits);
	if (anchors.length === 0) return null;
	if (anchors.some((a) => store.text.includes(a))) return null;
	const rel = typeof input?.path === "string" && input.path !== "" ? input.path : resolvedPath;
	return (
		`[edit-guard] 这个 edit 被拦下了：本会话还没看过 \`${rel}\` 的内容 —— ` +
		`既没有 read/write 过它，oldText 的锚点也没在之前的任何工具输出里出现过。\n` +
		`请先 read 该文件（或先用 grep 打开它），确认要改的原文再 edit。`
	);
}

/** 把 edit 的路径与 cwd 解析成规范路径（~ 展开 / 相对路径拼 cwd / 去尾斜杠）。纯字符串，不碰 fs。 */
export function resolveLoosePath(raw: unknown, cwd: string | undefined, home: string | undefined): string | undefined {
	if (typeof raw !== "string" || raw.trim() === "") return undefined;
	let p = raw.trim();
	if (p === "~" && home) p = home;
	else if (p.startsWith("~/") && home) p = home + p.slice(1);
	if (!p.startsWith("/")) p = (cwd ?? "") + "/" + p;
	// 折叠 `//` 与 `/./`、`/../`（简单实现，够用；不触碰符号链接）
	const parts = p.split("/");
	const out: string[] = [];
	for (const part of parts) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
			else out.push("..");
			continue;
		}
		out.push(part);
	}
	return "/" + out.join("/");
}

// =============================================================================
// 失败提示：最近匹配（nearest match）
// =============================================================================

/** 失败消息里能定位到某个 edits[N] 的两种形状。 */
export type EditFailureKind =
	| { kind: "notFound"; index: number }
	| { kind: "duplicate"; index: number }
	| { kind: "other" };

export function classifyEditFailure(text: string): EditFailureKind {
	// `Could not find edits[2] in …` / `Could not find the exact text in …` / `Found 2 occurrences of edits[2] in …`
	const block = /edits\[(\d+)\]/.exec(text);
	if (/Could not find/.test(text) || /old text must match|oldText must match|old text did not match/i.test(text)) {
		return block ? { kind: "notFound", index: Number(block[1]) } : { kind: "notFound", index: 0 };
	}
	if (/occurrences? of/.test(text)) {
		return block ? { kind: "duplicate", index: Number(block[1]) } : { kind: "duplicate", index: 0 };
	}
	return { kind: "other" };
}

/** 两字符串的 Dice 系数（bigram，2|A∩B|/(|A|+|B|)）。对短行近似、够用、O(n)。 */
export function diceCoefficient(a: string, b: string): number {
	if (a === b) return 1;
	if (a.length < 2 || b.length < 2) return 0;
	const map = new Map<string, number>();
	for (let i = 0; i < a.length - 1; i++) {
		const g = a.slice(i, i + 2);
		map.set(g, (map.get(g) ?? 0) + 1);
	}
	let hits = 0;
	for (let i = 0; i < b.length - 1; i++) {
		const g = b.slice(i, i + 2);
		const c = map.get(g) ?? 0;
		if (c > 0) {
			map.set(g, c - 1);
			hits++;
		}
	}
	return (2 * hits) / (a.length - 1 + b.length - 1);
}

/** 归一化一行：strip + 空白折叠（匹配时对空白差异宽容）。 */
function normLine(s: string): string {
	return s.trim().replace(/\s+/g, " ");
}

export interface NearestMatch {
	/** 文件里的行号（1-based）。 */
	line: number;
	/** 该行原文（截 200 字符）。 */
	text: string;
	/** 相似度 0..1。 */
	score: number;
}

/**
 * 在文件内容里找与失败块最相似的一行。返回最佳一行；相似度 < minScore 时返回 undefined。
 *
 * 探针 = 失败块 oldText 里「最长的一行」（≥ 8 字符）；逐行用 Dice 系数比对。
 * 14 天实测（88 个可读文件的 not-found 失败）：64 个 ≥ 0.6、58 个 ≥ 0.75 —— 阈值 0.6 取召回与
 * 精确的折中；< 0.6 的宁可不提示，免得给出误导性的「最近行」。
 */
export function findNearestMatch(fileContent: string, oldText: string, minScore = 0.6): NearestMatch | undefined {
	const oldLines = oldText.split("\n").map(normLine).filter((l) => l.length >= 8);
	if (oldLines.length === 0) return undefined;
	let probe = "";
	for (const l of oldLines) if (l.length > probe.length) probe = l;
	probe = probe.slice(0, 160);
	const lines = fileContent.split("\n");
	let best: NearestMatch | undefined;
	for (let i = 0; i < lines.length; i++) {
		const candidate = normLine(lines[i] ?? "").slice(0, 200);
		if (candidate === "") continue;
		const score = diceCoefficient(probe, candidate);
		if (score > (best?.score ?? 0)) best = { line: i + 1, text: candidate.slice(0, 160), score };
		if (score === 1) break;
	}
	if (!best || best.score < minScore) return undefined;
	return best;
}

/** 把最近匹配提示拼在失败消息后面。 */
export function enhanceEditFailure(message: string, input: LooseEditInput | undefined, readFile: (path: string) => string | undefined, resolvedPath: string | undefined): string {
	const failure = classifyEditFailure(message);
	if (failure.kind === "other") return message;
	const edits = input?.edits;
	if (!Array.isArray(edits) || failure.index >= edits.length) return message;
	const oldText = (edits[failure.index] as { oldText?: unknown } | null)?.oldText;
	if (typeof oldText !== "string" || oldText === "") return message;
	const content = resolvedPath ? readFile(resolvedPath) : undefined;
	if (typeof content !== "string" || content === "") return message;
	const hint = findNearestMatch(content, oldText);
	if (!hint) return message;
	const verb = failure.kind === "duplicate" ? "重复命中" : "没找到块";
	return (
		`${message}\n\n[edit-guard] edits[${failure.index}] ${verb}。文件里最相似的一行是 ${hint.line}: ` +
		`"${hint.text}"（相似度 ${hint.score.toFixed(2)}）—— 对照它改 oldText（常见是缩进/引号/行尾空白差异）。`
	);
}
