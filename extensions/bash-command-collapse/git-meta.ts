/**
 * bash-command-collapse/git-meta.ts — 会话 cwd 在 **linked worktree** 里时，把主仓的 `.git`
 * 也算进沙箱的可删根。
 *
 * ## 为什么需要
 *
 * 会话 cwd 落到 `<repo>/.worktrees/<名>` 之后，主仓的 `<repo>/.git` 就在 cwd 之外了。
 * 而 `git add` / `git commit` 都要在 `.git` 里写锁文件再 rename —— **rename 按源路径计
 * unlink**（seatbelt 没有 file-write-rename），于是这些操作会被判成"边界外删除"而吃
 * `EPERM`，表现为 `unable to unlink '…/index.lock'` / `fatal: not a git repository`。
 * 结果是「进得去 worktree、提交不了」。
 *
 * ## 为什么不算扩大边界
 *
 * 从主仓根开会话时，`<repo>/.git` 本来就在可删根（项目目录）之下。这里只是把同一个目录
 * 补回到 worktree 会话的边界里，能力没有变宽。
 *
 * ## 为什么只在 linked worktree 里返回
 *
 * 主仓根会话下返回 `[]`，保证现有 profile 逐字节不变（普通会话不受这件事影响）。
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** 一次 git 调用的结果（与 worktree/git.ts 同形，但这里刻意不跨目录 import）。 */
export interface GitResult {
	code: number;
	stdout: string;
	stderr: string;
}

export type RunGit = (args: readonly string[], cwd: string) => GitResult;

const defaultRunGit: RunGit = (args, cwd) => {
	const r = spawnSync("git", ["--no-optional-locks", ...args], { cwd, encoding: "utf8" });
	return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

/**
 * 每个执行器一份 `cwd → 结果` 缓存。
 *
 * 每次 bash 执行前都会调一次 `gitMetaWriteRoots()`，而它的结果只取决于 cwd 的 git 布局
 * （主仓根 / linked worktree / 非 git 目录），同一会话里重复跑两个 `git rev-parse` 进程
 * 纯属白花（实测约 27ms/次，bash 又是最高频工具）。用 `WeakMap` 按执行器隔开：生产路径
 * 共用 `defaultRunGit` 这一份，注入的假执行器互不串味，也不延长其生命周期。
 *
 * 只缓存**成功判断出**的结果（`rev-parse` 两边都 exit 0）—— git 暂时失败 / 抛异常时
 * 原样返回 `[]` 且不落缓存，下一次仍会重试，保持原有行为。
 */
const rootsCache = new WeakMap<RunGit, Map<string, string[]>>();

/** 单个执行器最多记这么多个 cwd；满了丢最老的（Map 保持插入顺序）。 */
const ROOTS_CACHE_LIMIT = 64;

function rootsCacheFor(runGit: RunGit): Map<string, string[]> {
	let map = rootsCache.get(runGit);
	if (map === undefined) {
		map = new Map();
		rootsCache.set(runGit, map);
	}
	return map;
}

/**
 * 会话 cwd 在 linked worktree 里时返回 `[<主仓>/.git]`，否则 `[]`。
 *
 * 任何失败（不在仓库、git 不可用、空仓库）都返回 `[]` —— 这条只做"补一个根"的增强，
 * 判断不出来时保持原边界，绝不因此让 bash 起不来。
 */
export function gitMetaWriteRoots(cwd: string, runGit: RunGit = defaultRunGit): string[] {
	const cache = rootsCacheFor(runGit);
	const hit = cache.get(cwd);
	if (hit !== undefined) return [...hit];
	try {
		const gitDir = runGit(["rev-parse", "--path-format=absolute", "--git-dir"], cwd);
		const common = runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd);
		if (gitDir.code !== 0 || common.code !== 0) return [];
		const resolvedGitDir = realpath(gitDir.stdout.trim());
		const resolvedCommon = realpath(common.stdout.trim());
		if (!resolvedGitDir || !resolvedCommon) return [];
		// 主仓根会话：两者相同 ⇒ 什么都不加
		const result = resolvedGitDir === resolvedCommon ? [] : [resolvedCommon];
		cache.delete(cwd);
		cache.set(cwd, result);
		if (cache.size > ROOTS_CACHE_LIMIT) {
			const oldest = cache.keys().next();
			if (!oldest.done) cache.delete(oldest.value);
		}
		return [...result];
	} catch {
		return [];
	}
}

function realpath(target: string): string {
	if (!target) return "";
	try {
		return fs.realpathSync(target);
	} catch {
		// 路径不存在时退回词法解析（仍然远好于返回空串把它当成"没判断出来"）
		return path.resolve(target);
	}
}
