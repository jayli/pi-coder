/**
 * resume-limit — `/resume` 会话列表加载数量上限（默认 100）
 *
 * 设计依据：docs/superpowers/specs/2026-12-20-resume-limit-design.md。
 *
 * ## 为什么
 *
 * `/resume` 打开选择器时 pi 会把会话目录里**所有** `.jsonl` 逐个读一遍（算 `allMessagesText`
 * 给搜索用）。本机 529 个文件 → 当前目录视图 1.3 s、All 视图 4.9 s。
 *
 * ## 怎么做
 *
 * 模块求值时把 `SessionManager.list` / `SessionManager.listAll` 换成「只把最新的 N 个文件交给
 * pi 原实现」的包装：**不重实现扫描**，而是把选出的 N 个文件 symlink 进一个一次性临时目录
 * （`mkdtemp(join(tmpdir(), "pi-resume-limit-<pid>-"))`），用临时目录当 `sessionDir` 调原版
 * 静态方法，再把返回的 `SessionInfo.path`（含 `onProgress` 的 partial）映射回原文件路径。
 *
 * 三条容易踩的语义细节，都在下面逐步对应：
 *
 * 1. **默认目录视图不能调 `list(cwd, tmp)`**：`SessionManager.list` 在 `sessionDir` 非空且
 *    不等于默认目录时会多出一层 cwd 过滤（`filterCwd`），原版默认目录视图没有这层。
 *    默认目录视图改调原版 `listAll(tmp, …)`（customSessionDir 分支直接走 `listSessionsFromDir`、
 *    无 cwd 过滤），语义与 `list(cwd, undefined)` 一致。默认目录路径用
 *    `SessionManager.create(cwd).getSessionDir()` 拿（不落盘），不自己重实现编码规则。
 * 2. **并发**：`loadScope` 的 `currentLoad` / `allLoad` 会在切 Tab 时并发跑两条 ⇒ 每次调用一个
 *    `mkdtemp` 目录，`finally` 各删各的；`signal` 在每个异步点检查，中止也走 `finally`。
 * 3. **幂等**：`/reload` 会重新求值本模块（jiti `moduleCache: false`）。原函数存在
 *    `SessionManager[Symbol.for("litellm-any.pi-resume-limit.state")]` 槽位里：再次求值只换外层
 *    包装、内层永远调槽位里的原函数，绝不叠 wrapper；`PI_RESUME_LIMIT=off` 且有槽位时把原函数
 *    恢复回去。
 *
 * 出错（读目录 / stat / symlink / mkdtemp 任一失败）一律退回原版静态方法 —— 绝不因扩展让人
 * 打不开 `/resume`。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { SessionManager } from "@earendil-works/pi-coding-agent";

import {
	hasBasenameCollision,
	pickByFilename,
	pickByMtime,
	remapInfoPath,
	resolveResumeLimit,
	tempDirPrefix,
} from "./limit.ts";

/** 幂等槽位（挂在 SessionManager 类上；`/reload` 重新求值后仍认得）。 */
const STATE_KEY = Symbol.for("litellm-any.pi-resume-limit.state");

/** pi 的 `SessionInfo` 里本模块用到的字段（其余原样透传）。 */
export interface SessionInfoLike {
	path: string;
	id?: string;
	cwd?: string;
	name?: string;
	parentSessionPath?: string;
	created?: Date;
	modified?: Date;
	messageCount?: number;
	firstMessage?: string;
	allMessagesText?: string;
}

/** pi 的 `SessionListProgress`：`partial` 只在整批或每 10 个时给一次。 */
export type SessionListProgress = (loaded: number, total: number, partial?: SessionInfoLike[]) => void;

type ListFn = (
	cwd: string,
	sessionDir?: string,
	onProgress?: SessionListProgress,
	signal?: AbortSignal,
) => Promise<SessionInfoLike[]>;

/** pi 的 `listAll` 是单个函数、两种重载形状（`(onProgress, signal)` 或 `(sessionDir, onProgress, signal)`）。 */
type ListAllFn = (...args: unknown[]) => Promise<SessionInfoLike[]>;

/** `SessionManager` 里本模块会碰到的静态成员。 */
export interface SessionManagerLike {
	list: ListFn;
	listAll: ListAllFn;
	create: (cwd: string) => { getSessionDir(): string };
}

interface PatchState {
	originalList: ListFn;
	originalListAll: ListAllFn;
}

export interface InstallResumeLimitOptions {
	sessionManager: SessionManagerLike;
	/** `PI_RESUME_LIMIT` 的原始值（加载期读一次）。 */
	rawLimit: string | undefined;
}

function basenameOf(filePath: string): string {
	const index = filePath.lastIndexOf("/");
	return index < 0 ? filePath : filePath.slice(index + 1);
}

function cleanupTmpDir(tmp: string): void {
	try {
		fs.rmSync(tmp, { recursive: true, force: true });
	} catch {
		// 清理失败不影响返回值
	}
}

/** 建一次性临时目录、把 `files` symlink 进去。跨目录同名时用带序号的唯一名（
 * pi 不依赖文件名，返回前会映射回原路径；不能因为同名就退回全量）。 */
function createTmpWithSymlinks(
	files: string[],
	signal: AbortSignal | undefined,
): { tmp: string; basenameToOriginal: Map<string, string> } | undefined {
	if (files.length === 0) return undefined;
	let tmp: string | undefined;
	try {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), tempDirPrefix(process.pid)));
		const basenameToOriginal = new Map<string, string>();
		const collision = hasBasenameCollision(files);
		files.forEach((file, index) => {
			signal?.throwIfAborted();
			// 序号倒着编号，listSessionsFromDir 按文件名倒序排时仍保持 picked 顺序（新→旧）
			const name = collision
				? `${String(files.length - index).padStart(4, "0")}-${basenameOf(file)}`
				: basenameOf(file);
			fs.symlinkSync(file, path.join(tmp as string, name));
			basenameToOriginal.set(name, file);
		});
		return { tmp, basenameToOriginal };
	} catch (error) {
		if (tmp !== undefined) cleanupTmpDir(tmp);
		if (signal?.aborted) throw error;
		return undefined;
	}
}

/** 原样的 `onProgress` 包装：把 partial 的 path 也换回原路径。 */
function remapProgress(
	onProgress: SessionListProgress | undefined,
	basenameToOriginal: Map<string, string>,
): SessionListProgress | undefined {
	if (onProgress === undefined) return undefined;
	return (loaded, total, partial) => {
		onProgress(
			loaded,
			total,
			partial === undefined
				? undefined
				: partial.map((info) => ({ ...info, path: remapInfoPath(info.path, basenameToOriginal) })),
		);
	};
}

function remapInfos(infos: SessionInfoLike[], basenameToOriginal: Map<string, string>): SessionInfoLike[] {
	return infos.map((info) => ({ ...info, path: remapInfoPath(info.path, basenameToOriginal) }));
}

interface PreparedView {
	tmp: string;
	basenameToOriginal: Map<string, string>;
	/** `list()` 默认目录视图走 `listAll(tmp)`（无 cwd 过滤）。 */
	useListAll: boolean;
}

/**
 * `SessionManager.list(cwd, sessionDir, …)` 的取文件与 symlink 准备。
 *
 * - `sessionDir` 缺省 / 等于默认目录 ⇒ 默认目录视图：按文件名倒序取 N、调 `listAll(tmp)`；
 * - 其它 `sessionDir` ⇒ 自定义目录视图：按文件名倒序取 N、调 `list(cwd, tmp)`（保留 cwd 过滤）。
 */
async function prepareListView(args: {
	cwd: string;
	sessionDir: string | undefined;
	limit: number;
	defaultSessionDir: (cwd: string) => string | undefined;
	signal: AbortSignal | undefined;
}): Promise<PreparedView | undefined> {
	try {
		args.signal?.throwIfAborted();
		const defaultDir = args.defaultSessionDir(args.cwd);
		const isDefaultView =
			args.sessionDir === undefined ||
			(defaultDir !== undefined && path.resolve(args.sessionDir) === path.resolve(defaultDir));
		const dir = isDefaultView ? defaultDir : path.resolve(args.sessionDir as string);
		if (dir === undefined) return undefined;
		const names = (await fs.promises.readdir(dir)).filter((name) => name.endsWith(".jsonl"));
		args.signal?.throwIfAborted();
		const picked = pickByFilename(names, args.limit);
		if (picked.length === 0) return undefined;
		const files = picked.map((name) => path.join(dir, name));
		const created = createTmpWithSymlinks(files, args.signal);
		if (created === undefined) return undefined;
		return { ...created, useListAll: isDefaultView };
	} catch (error) {
		args.signal?.throwIfAborted();
		return undefined;
	}
}

/** 默认 `listAll` 的候选枚举：`<agentDir>/sessions/` 下每个子目录里所有 `.jsonl`（与 pi 原版同规则）。 */
async function listAllCandidateFiles(sessionsDir: string, signal: AbortSignal | undefined): Promise<string[]> {
	const entries = await fs.promises.readdir(sessionsDir, { withFileTypes: true });
	const dirs = entries
		.filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
		.map((entry) => path.join(sessionsDir, entry.name));
	const files: string[] = [];
	for (const dir of dirs) {
		signal?.throwIfAborted();
		try {
			const names = await fs.promises.readdir(dir);
			for (const name of names) {
				if (name.endsWith(".jsonl")) files.push(path.join(dir, name));
			}
		} catch {
			// 读不了的目录跳过（pi 原版也是 catch → []）
		}
	}
	return files;
}

async function statMtimes(paths: string[]): Promise<Array<{ path: string; mtimeMs: number }>> {
	const out: Array<{ path: string; mtimeMs: number }> = [];
	for (const filePath of paths) {
		try {
			const stats = await fs.promises.stat(filePath);
			out.push({ path: filePath, mtimeMs: stats.mtimeMs });
		} catch {
			// 拿不到 stat 的（已消失）跳过
		}
	}
	return out;
}

/** `SessionManager.listAll` 的取文件与 symlink 准备（两个重载共用一个实现）。 */
async function prepareListAllView(args: {
	customSessionDir: string | undefined;
	limit: number;
	agentDir: () => string;
	signal: AbortSignal | undefined;
}): Promise<PreparedView | undefined> {
	try {
		args.signal?.throwIfAborted();
		let files: string[];
		if (args.customSessionDir !== undefined) {
			const dir = path.resolve(args.customSessionDir);
			const names = (await fs.promises.readdir(dir)).filter((name) => name.endsWith(".jsonl"));
			files = names.map((name) => path.join(dir, name));
		} else {
			files = await listAllCandidateFiles(path.join(args.agentDir(), "sessions"), args.signal);
		}
		args.signal?.throwIfAborted();
		if (files.length === 0) return undefined;
		const mtimes = await statMtimes(files);
		args.signal?.throwIfAborted();
		if (mtimes.length === 0) return undefined;
		const picked = pickByMtime(mtimes, args.limit).map((file) => file.path);
		const created = createTmpWithSymlinks(picked, args.signal);
		if (created === undefined) return undefined;
		return { ...created, useListAll: true };
	} catch (error) {
		args.signal?.throwIfAborted();
		return undefined;
	}
}

/** 按 pi 原版 `listAll` 的解参规则拆 `(sessionDirOrOnProgress, onProgressOrSignal, signal)`。 */
function parseListAllArgs(
	sessionDirOrOnProgress: unknown,
	onProgressOrSignal: unknown,
	signal: unknown,
): { customSessionDir: string | undefined; onProgress: SessionListProgress | undefined; abortSignal: AbortSignal | undefined } {
	const customSessionDir = typeof sessionDirOrOnProgress === "string" ? sessionDirOrOnProgress : undefined;
	const onProgress =
		typeof sessionDirOrOnProgress === "function"
			? (sessionDirOrOnProgress as SessionListProgress)
			: typeof onProgressOrSignal === "function"
				? (onProgressOrSignal as SessionListProgress)
				: undefined;
	const abortSignal =
		typeof sessionDirOrOnProgress === "string" || typeof onProgressOrSignal === "function"
			? (signal as AbortSignal | undefined)
			: ((onProgressOrSignal ?? signal) as AbortSignal | undefined);
	return { customSessionDir, onProgress, abortSignal };
}

/**
 * 装上限包装。返回本次是否真的装了（`off` 时没装、或只是恢复了原版）。
 *
 * 幂等：原函数存在 SessionManager 类的 `Symbol.for` 槽位里；重复调用只换外层包装、内层永远调
 * 槽位里的原函数。
 */
export function installResumeLimit(options: InstallResumeLimitOptions): boolean {
	const sm = options.sessionManager;
	const slot = sm as unknown as Record<symbol, PatchState | undefined>;
	const limit = resolveResumeLimit(options.rawLimit);
	const existing = slot[STATE_KEY];

	if (limit === "off") {
		// off：有槽位就把原函数恢复回去（关闭整个扩展）
		if (existing !== undefined) {
			sm.list = existing.originalList;
			sm.listAll = existing.originalListAll;
		}
		return false;
	}

	const state: PatchState = existing ?? {
		originalList: sm.list,
		originalListAll: sm.listAll,
	};
	slot[STATE_KEY] = state;

	/** 默认会话目录：用 pi 自己的 create + getSessionDir（不落盘），不重实现编码规则。 */
	const defaultSessionDir = (cwd: string): string | undefined => {
		try {
			const manager = sm.create(cwd);
			const dir = manager?.getSessionDir?.();
			return typeof dir === "string" && dir.length > 0 ? dir : undefined;
		} catch {
			return undefined;
		}
	};

	const wrapperList: ListFn = async function (cwd, sessionDir, onProgress, signal) {
		const fallback = state.originalList;
		const view = await prepareListView({ cwd, sessionDir, limit, defaultSessionDir, signal });
		if (view === undefined) return fallback(cwd, sessionDir, onProgress, signal);
		try {
			const progress = remapProgress(onProgress, view.basenameToOriginal);
			const infos = view.useListAll
				? await state.originalListAll(view.tmp, progress, signal)
				: await fallback(cwd, view.tmp, progress, signal);
			return remapInfos(infos, view.basenameToOriginal);
		} catch (error) {
			if (signal?.aborted) throw error;
			return fallback(cwd, sessionDir, onProgress, signal);
		} finally {
			cleanupTmpDir(view.tmp);
		}
	};

	const wrapperListAll: ListAllFn = async function (...args) {
		const { customSessionDir, onProgress, abortSignal } = parseListAllArgs(args[0], args[1], args[2]);
		const fallback = () => state.originalListAll(...args);
		const view = await prepareListAllView({
			customSessionDir,
			limit,
			agentDir: getAgentDir,
			signal: abortSignal,
		});
		if (view === undefined) return fallback();
		try {
			const progress = remapProgress(onProgress, view.basenameToOriginal);
			const infos = await state.originalListAll(view.tmp, progress, abortSignal);
			return remapInfos(infos, view.basenameToOriginal);
		} catch (error) {
			if (abortSignal?.aborted) throw error;
			return fallback();
		} finally {
			cleanupTmpDir(view.tmp);
		}
	};

	sm.list = wrapperList;
	sm.listAll = wrapperListAll;
	return true;
}

export default function (pi: ExtensionAPI): void {
	void pi;
	installResumeLimit({
		sessionManager: SessionManager as unknown as SessionManagerLike,
		rawLimit: process.env.PI_RESUME_LIMIT,
	});
}
