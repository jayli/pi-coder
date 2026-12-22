/**
 * connect 边框配色的纯逻辑：固定品牌优先级候选池、去重、排除 dim/muted、选空闲槽、
 * 全局登记表（`<connect dir>/colors.json`）的读写/残留清理/占用/释放。
 *
 * 刻意只依赖 Node stdlib + protocol.ts（不 import pi），全部可 `node --test` 直跑。
 */

import fs from "node:fs";
import path from "node:path";
import { socketPathFor } from "./protocol.ts";

/**
 * 连接边框配色候选（固定优先级）：warning → syntaxString（String 色）→ thinkingHigh（high 色）→
 * accent。第一对建联占 warning，后续依次占用空闲候选；四个都被占用后才复用。
 */
export const BORDER_COLOR_SLOTS = ["warning", "syntaxString", "thinkingHigh", "accent"] as const;

export type BorderColorSlot = (typeof BORDER_COLOR_SLOTS)[number];

export type ColorPoolEntry = { slot: BorderColorSlot; color: string };

export type ColorAllocation = { slot: string; color: string; pair: [string, string]; pid?: number };

const ALLOCATIONS_FILE = "colors.json";
const LOCK_DIR = "colors.lock";

export function allocationsPath(dir: string): string {
	return path.join(dir, ALLOCATIONS_FILE);
}

/**
 * `theme.colors` 的值可能是 rgb 对象 / indexed 对象 / 字符串；统一成可比较的键。
 * 认不出来返回 undefined（该槽不进池）。
 */
export function colorKey(value: unknown): string | undefined {
	if (typeof value === "string") {
		const trimmed = value.trim();
		return trimmed === "" ? undefined : trimmed;
	}
	if (!value || typeof value !== "object") return undefined;
	const record = value as { kind?: unknown; r?: unknown; g?: unknown; b?: unknown; index?: unknown };
	if (record.kind === "rgb" && typeof record.r === "number" && typeof record.g === "number" && typeof record.b === "number") {
		return `rgb:${record.r},${record.g},${record.b}`;
	}
	if (record.kind === "indexed" && typeof record.index === "number") return `indexed:${record.index}`;
	return undefined;
}

/**
 * 从当前主题的角色表（`ctx.ui.theme.colors`）解析配色池：按固定优先级排列、按色值去重
 *（保留先出现的槽，即优先级高的槽）、排除与 dim / muted 同值的槽。缺槽 / 值不可解析时跳过。
 */
export function buildColorPool(colors: unknown): ColorPoolEntry[] {
	if (!colors || typeof colors !== "object") return [];
	const table = colors as Record<string, unknown>;
	const dim = colorKey(table.dim);
	const muted = colorKey(table.muted);
	const seen = new Set<string>();
	const pool: ColorPoolEntry[] = [];
	for (const slot of BORDER_COLOR_SLOTS) {
		const key = colorKey(table[slot]);
		if (key === undefined || key === dim || key === muted) continue;
		if (seen.has(key)) continue;
		seen.add(key);
		pool.push({ slot, color: key });
	}
	return pool;
}

/** 无序 pair 的规范键（字典序）。 */
export function pairKey(a: string, b: string): string {
	return a <= b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

/** pair 归一成有序 [小, 大]，与 pairKey 一致。 */
export function normalizePair(a: string, b: string): [string, string] {
	return a <= b ? [a, b] : [b, a];
}

/** 一个候选槽已被多少条分配占用（按槽名或色值匹配都算占用；一条分配只计一次）。 */
function allocationLoad(entry: ColorPoolEntry, allocations: ColorAllocation[]): number {
	let count = 0;
	for (const item of allocations) {
		if (item.slot === entry.slot || item.color === entry.color) count += 1;
	}
	return count;
}

/**
 * 按固定优先级选配色：先按列表顺序取第一个未被占用的槽（按槽名与色值都算占用 ——
 * 换肤后同色不同槽也不给）；全部被占用时，允许复用，取当前占用条数最少的槽（并列取列表靠前者）。
 * 池为空时返回 undefined。
 */
export function pickUnusedSlot(pool: ColorPoolEntry[], allocations: ColorAllocation[]): ColorPoolEntry | undefined {
	if (pool.length === 0) return undefined;
	const usedSlots = new Set(allocations.map((item) => item.slot));
	const usedColors = new Set(allocations.map((item) => item.color));
	const free = pool.filter((entry) => !usedSlots.has(entry.slot) && !usedColors.has(entry.color));
	if (free.length > 0) return free[0];
	let best = pool[0]!;
	let bestLoad = allocationLoad(best, allocations);
	for (const entry of pool.slice(1)) {
		const load = allocationLoad(entry, allocations);
		if (load < bestLoad) {
			best = entry;
			bestLoad = load;
		}
	}
	return best;
}

/** 读登记表：文件缺失 / 损坏 / 形状不对都返回空数组（容忍并逐项过滤）。 */
export function readAllocations(dir: string): ColorAllocation[] {
	let raw: unknown;
	try {
		raw = JSON.parse(fs.readFileSync(allocationsPath(dir), "utf8"));
	} catch {
		return [];
	}
	const list = (raw as { allocations?: unknown } | null)?.allocations;
	if (!Array.isArray(list)) return [];
	const result: ColorAllocation[] = [];
	for (const item of list) {
		if (!item || typeof item !== "object") continue;
		const record = item as Record<string, unknown>;
		if (typeof record.slot !== "string" || record.slot === "") continue;
		if (typeof record.color !== "string" || record.color === "") continue;
		const pair = record.pair;
		if (!Array.isArray(pair) || pair.length !== 2) continue;
		if (typeof pair[0] !== "string" || typeof pair[1] !== "string") continue;
		if (pair[0] === "" || pair[1] === "") continue;
		result.push({
			slot: record.slot,
			color: record.color,
			pair: normalizePair(pair[0], pair[1]),
			...(typeof record.pid === "number" && Number.isInteger(record.pid) && record.pid > 0 ? { pid: record.pid } : {}),
		});
	}
	return result;
}

/** 原子写登记表：同目录 tmp 文件 + rename（目录不存在则先建）。 */
export function writeAllocations(dir: string, allocations: ColorAllocation[]): void {
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const tmp = path.join(dir, `.${ALLOCATIONS_FILE}.${process.pid}.${Date.now()}.tmp`);
	fs.writeFileSync(tmp, JSON.stringify({ allocations }), { encoding: "utf8", mode: 0o600 });
	fs.renameSync(tmp, allocationsPath(dir));
}

/** 默认 pid 存活判定：`process.kill(pid, 0)` 不抛即认为活着（EPERM 也当活着）。 */
export function isPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "EPERM";
	}
}

/**
 * 清理失效条目：条目带 pid 时按进程存活判定（进程结束 = 条目失效，哪怕 socket 文件还在）；
 * 没带 pid 的老条目退回按两端 socket 文件是否存在判定。`socketExists` / `pidAlive` 可注入以便测试。
 */
export function pruneStaleAllocations(
	allocations: ColorAllocation[],
	socketExists: (sessionId: string) => boolean,
	pidAlive: (pid: number) => boolean = isPidAlive,
): ColorAllocation[] {
	return allocations.filter((item) => {
		if (typeof item.pid === "number") return pidAlive(item.pid);
		return socketExists(item.pair[0]) && socketExists(item.pair[1]);
	});
}

/** 删除 pair 对应的条目（无序、幂等）；返回新数组。 */
export function removeAllocation(allocations: ColorAllocation[], pair: [string, string]): ColorAllocation[] {
	const key = pairKey(pair[0], pair[1]);
	return allocations.filter((item) => pairKey(item.pair[0], item.pair[1]) !== key);
}

/** 加入一条分配；同一 pair 已存在时替换为新槽（避免一对占两个色）。 */
export function addAllocation(allocations: ColorAllocation[], allocation: ColorAllocation): ColorAllocation[] {
	const normalized: ColorAllocation = {
		slot: allocation.slot,
		color: allocation.color,
		pair: normalizePair(allocation.pair[0], allocation.pair[1]),
		...(typeof allocation.pid === "number" ? { pid: allocation.pid } : {}),
	};
	return [...removeAllocation(allocations, normalized.pair), normalized];
}

/** 在锁目录保护下串行执行同步读写（同机多进程）。拿不到锁（2s 超时）直接无锁执行。 */
function withLock<T>(dir: string, fn: () => T): T {
	const lockPath = path.join(dir, LOCK_DIR);
	let locked = false;
	try {
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	} catch {
		// 目录建不了时 fn 自己会失败/返回
	}
	const deadline = Date.now() + 2_000;
	for (;;) {
		try {
			fs.mkdirSync(lockPath);
			locked = true;
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") break;
			// 崩溃遗留的旧锁（目录 > 10s）：直接清掉重试
			try {
				const stat = fs.statSync(lockPath);
				if (Date.now() - stat.mtimeMs > 10_000) {
					fs.rmdirSync(lockPath);
					continue;
				}
			} catch {
				// 锁已消失 / stat 失败：稍等再重试
				try {
					const waiter = new Int32Array(new SharedArrayBuffer(4));
					Atomics.wait(waiter, 0, 0, 10);
				} catch {
					break;
				}
				continue;
			}
			if (Date.now() > deadline) break;
			try {
				// 等 10ms（扩展运行期允许短暂阻塞：同机登记文件极小）
				const waiter = new Int32Array(new SharedArrayBuffer(4));
				Atomics.wait(waiter, 0, 0, 10);
			} catch {
				// 该死锁环境不支持 Atomics.wait：直接让出
				break;
			}
		}
	}
	try {
		return fn();
	} finally {
		if (locked) {
			try {
				fs.rmdirSync(lockPath);
			} catch {
				// 锁已不在
			}
		}
	}
}

export type ReserveOptions = {
	/** 某会话的 socket 是否还在；默认看 `<dir>/<id>.sock` 是否存在。 */
	socketExists?: (sessionId: string) => boolean;
	/** 某 pid 是否还活着；默认 `process.kill(pid, 0)`。 */
	pidAlive?: (pid: number) => boolean;
};

/**
 * 发起方为自己的 pair 申请一个颜色（锁内完成）：读登记表 → 清理失效条目 → 已有同一 pair
 * 且仍是候选列表里的槽则复用（同步为新皮肤下的色值）→ 否则按固定优先级挑一个写入。
 * 候选全被占用时仍会挑占用最少的候选复用；只有池为空才返回 undefined。
 */
export function reserveColor(
	dir: string,
	pool: ColorPoolEntry[],
	pair: [string, string],
	options: ReserveOptions = {},
): ColorAllocation | undefined {
	if (pool.length === 0) return undefined;
	const socketExists = options.socketExists ?? ((id: string) => fs.existsSync(socketPathFor(dir, id)));
	const pidAlive = options.pidAlive ?? isPidAlive;
	return withLock(dir, () => {
		const raw = readAllocations(dir);
		const current = pruneStaleAllocations(raw, socketExists, pidAlive);
		const normalizedPair = normalizePair(pair[0], pair[1]);
		const existing = current.find((item) => pairKey(item.pair[0], item.pair[1]) === pairKey(...normalizedPair));
		if (existing) {
			const entry = pool.find((candidate) => candidate.slot === existing.slot);
			if (entry) {
				const refreshed: ColorAllocation = { ...existing, color: entry.color };
				const next = refreshed.color === existing.color ? current : addAllocation(current, refreshed);
				if (next !== current || current.length !== raw.length) writeAllocations(dir, next);
				return refreshed;
			}
		}
		const others = current.filter((item) => pairKey(item.pair[0], item.pair[1]) !== pairKey(...normalizedPair));
		const picked = pickUnusedSlot(pool, others);
		if (!picked) return undefined;
		const allocation: ColorAllocation = { slot: picked.slot, color: picked.color, pair: normalizedPair, pid: process.pid };
		writeAllocations(dir, addAllocation(current, allocation));
		return allocation;
	});
}

/** 断开时释放 pair 的登记（无序、幂等；锁保护）。 */
export function releaseColor(
	dir: string,
	pair: [string, string],
	options: { socketExists?: (sessionId: string) => boolean; pidAlive?: (pid: number) => boolean } = {},
): void {
	const socketExists = options.socketExists ?? ((id: string) => fs.existsSync(socketPathFor(dir, id)));
	const pidAlive = options.pidAlive ?? isPidAlive;
	withLock(dir, () => {
		const current = readAllocations(dir);
		if (current.length === 0) return;
		const pruned = pruneStaleAllocations(current, socketExists, pidAlive);
		const next = removeAllocation(pruned, pair);
		if (next.length !== current.length || pruned.length !== current.length) writeAllocations(dir, next);
	});
}
