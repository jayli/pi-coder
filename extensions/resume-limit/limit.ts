/**
 * resume-limit/limit.ts — `/resume` 会话列表加载数量上限的纯逻辑（不 import pi）。
 *
 * 设计依据：docs/superpowers/specs/2026-12-20-resume-limit-design.md。
 *
 * 两个截取口径按 pi 原版的排序分别定义，不混用：
 *   - 「当前目录 / 自定义会话目录」视图：pi 的 `listSessionsFromDir` 先按**文件名倒序**排再并发
 *     读每个文件，所以这里也按文件名倒序取前 N（文件名自带 ISO 时间戳，天然最近优先）。
 *   - All 视图：pi 的 `listAll` 先按 **mtime 倒序**、平局按 basename 倒序排候选，再并发读，
 *     所以这里用同一个比较器（`pickByMtime`）。
 */

/** 未配置 `PI_RESUME_LIMIT`（或值非法）时用的默认上限。 */
export const DEFAULT_RESUME_LIMIT = 100;

/**
 * 解析 `PI_RESUME_LIMIT`：
 *   - 未设 / 空串 / 非法值（0、负数、小数、带后缀、科学计数、纯空白以外非正整数）→ 默认 100；
 *   - `off`（忽略大小写与首尾空白）→ `"off"`（关闭整个扩展）；
 *   - 正整数 → 该值（上限）。
 */
export function resolveResumeLimit(raw: string | undefined): number | "off" {
	const trimmed = (raw ?? "").trim();
	if (trimmed === "") return DEFAULT_RESUME_LIMIT;
	if (trimmed.toLowerCase() === "off") return "off";
	if (!/^[0-9]+$/.test(trimmed)) return DEFAULT_RESUME_LIMIT;
	const value = Number(trimmed);
	return Number.isSafeInteger(value) && value > 0 ? value : DEFAULT_RESUME_LIMIT;
}

/** 按文件名倒序取前 `limit` 个（返回新数组，不改调用方数组）。 */
export function pickByFilename(names: string[], limit: number): string[] {
	return [...names].sort((a, b) => b.localeCompare(a)).slice(0, Math.max(0, limit));
}

/**
 * 按 mtime 倒序、平局按 basename 倒序取前 `limit` 个（与 pi `listAll` 的候选比较器一致：
 * `(b.stats?.mtimeMs ?? -Infinity) - (a.stats?.mtimeMs ?? -Infinity) || basename(b).localeCompare(basename(a))`）。
 */
export function pickByMtime<T extends { path: string; mtimeMs: number }>(files: T[], limit: number): T[] {
	const basename = (value: string): string => value.slice(value.lastIndexOf("/") + 1);
	return [...files]
		.sort((a, b) => b.mtimeMs - a.mtimeMs || basename(b.path).localeCompare(basename(a.path)))
		.slice(0, Math.max(0, limit));
}

/** 平铺进同一个临时目录要求跨目录 basename 唯一：有重复即碰撞。 */
export function hasBasenameCollision(paths: string[]): boolean {
	const seen = new Set<string>();
	for (const value of paths) {
		const name = value.slice(value.lastIndexOf("/") + 1);
		if (seen.has(name)) return true;
		seen.add(name);
	}
	return false;
}

/** 把 `SessionInfo.path`（`<tmp>/<basename>`）换回原路径；表里没有就原样返回。 */
export function remapInfoPath(remapped: string, basenameToOriginal: Map<string, string>): string {
	const basename = remapped.slice(remapped.lastIndexOf("/") + 1);
	return basenameToOriginal.get(basename) ?? remapped;
}

/** `mkdtemp(join(tmpdir(), tempDirPrefix(pid)))` 的前缀（末尾带 `-`）。 */
export function tempDirPrefix(pid: number): string {
	return `pi-resume-limit-${pid}-`;
}
