/**
 * connect 会话发现纯逻辑：每个正在监听的会话在 socket 目录写一份 `<sessionId>.meta.json`
 *（cwd / pid / name / startedAt），`/link` 无参时据此列出**当前目录**正在运行的其他会话。
 *
 * 元数据缺失（例如本改动之前启动、仍在跑的会话）时只靠探活判定，socket 文件 mtime 当排序起点。
 *
 * **存活判据是「真的能连上」而不是「文件存在」**：进程被 SIGKILL / 终端被关时
 * `session_shutdown` 不会跑，socket inode 就留在目录里（实测），`existsSync` 与 pid 存活
 * 都看不出区别 —— 只有 `net.connect` 能（残留必然 ECONNREFUSED）。所以逐个探活，
 * 只把连得上的放进选单，并顺手回收确证死亡的残留。
 *
 * 刻意只依赖 Node stdlib（不 import pi），可 `node --test` 直跑。
 */

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { isValidSessionId, socketPathFor, SOCKET_SUFFIX } from "./protocol.ts";

export type SessionMetadata = {
	sessionId: string;
	cwd: string;
	pid?: number;
	name?: string;
	startedAt: number;
};

export function sessionMetadataPath(dir: string, sessionId: string): string {
	return path.join(dir, `${sessionId}.meta.json`);
}

/** 原子写元数据（tmp + rename），写失败抛给调用方（接线层吞掉）。 */
export function writeSessionMetadata(dir: string, metadata: Required<Pick<SessionMetadata, "sessionId" | "cwd" | "pid" | "startedAt">> & { name?: string }): void {
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = sessionMetadataPath(dir, metadata.sessionId);
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	const payload: SessionMetadata = {
		sessionId: metadata.sessionId,
		cwd: metadata.cwd,
		pid: metadata.pid,
		...(metadata.name ? { name: metadata.name } : {}),
		startedAt: metadata.startedAt,
	};
	fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
	fs.renameSync(tmp, file);
}

export function readSessionMetadata(dir: string, sessionId: string): SessionMetadata | undefined {
	let raw: unknown;
	try {
		raw = JSON.parse(fs.readFileSync(sessionMetadataPath(dir, sessionId), "utf8"));
	} catch {
		return undefined;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const record = raw as Record<string, unknown>;
	if (record.sessionId !== sessionId || !isValidSessionId(sessionId)) return undefined;
	if (typeof record.cwd !== "string") return undefined;
	if (typeof record.pid !== "number" || !Number.isInteger(record.pid) || record.pid <= 0) return undefined;
	if (typeof record.startedAt !== "number" || !Number.isFinite(record.startedAt)) return undefined;
	return {
		sessionId,
		cwd: record.cwd,
		pid: record.pid,
		...(typeof record.name === "string" && record.name.trim() !== "" ? { name: record.name.trim() } : {}),
		startedAt: record.startedAt,
	};
}

/** 删除元数据；不存在 / 删不掉都静默（调用方在断开/退出路径上）。 */
export function removeSessionMetadata(dir: string, sessionId: string): void {
	try {
		fs.unlinkSync(sessionMetadataPath(dir, sessionId));
	} catch {
		// 不存在 / 已删
	}
}

function normalizeCwd(cwd: string): string {
	const resolved = path.resolve(cwd);
	try {
		return fs.realpathSync(resolved);
	} catch {
		return resolved;
	}
}

function defaultPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "EPERM";
	}
}

export type ListSessionsOptions = {
	/** 判定进程存活；默认 `process.kill(pid, 0)`。 */
	pidAlive?: (pid: number) => boolean;
	/** 探活超时（毫秒）；本地 Unix socket 正常是亚毫秒级。 */
	probeTimeoutMs?: number;
};

/** 探活结果：连得上 / 确证没人监听 / 不确定（超时等）。 */
export type SocketProbe = "live" | "dead" | "unknown";

/** 只有这些错误能证明「没人监听」；其余（超时 / EACCES / EAGAIN…）一律当不确定。 */
const DEAD_SOCKET_CODES = new Set(["ECONNREFUSED", "ENOENT", "ENOTSOCK", "ECONNRESET", "EPIPE"]);

/**
 * 真的去连一下对端 socket，判它能不能连。
 * 连上就立即断开：对端只看到一个瞬时连接（它的 accept 回调不会把它当 activeConnection，
 * 所以不会弹「已断开」）；hello 不读，不影响对端状态。
 */
export function probeSocket(file: string, timeoutMs = 1000): Promise<SocketProbe> {
	return new Promise((resolve) => {
		let settled = false;
		const socket = net.createConnection({ path: file });
		const finish = (result: SocketProbe): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				socket.destroy();
			} catch {
				// ignore
			}
			resolve(result);
		};
		const timer = setTimeout(() => finish("unknown"), timeoutMs);
		timer.unref?.();
		socket.once("connect", () => finish("live"));
		socket.once("error", (error: NodeJS.ErrnoException) => {
			finish(error?.code && DEAD_SOCKET_CODES.has(error.code) ? "dead" : "unknown");
		});
	});
}

/**
 * 回收一个**已探活确证死亡**的 socket 残留：只删 socket inode（普通文件一律不碰），
 * 并一并删它的元数据。删不掉（沙箱边界 / 权限）静默忽略 —— 下次探活依旧会把它排除。
 */
export function reapDeadSocket(dir: string, sessionId: string): void {
	const file = socketPathFor(dir, sessionId);
	try {
		if (!fs.lstatSync(file).isSocket()) return;
	} catch {
		return;
	}
	try {
		fs.unlinkSync(file);
	} catch {
		// 删不掉：不影响选单正确性
	}
	removeSessionMetadata(dir, sessionId);
}

/**
 * 列出 socket 目录里**真的连得上**且 cwd 匹配的会话（排除自己），按 startedAt 升序、同刻按 id。
 *
 * 三道门：① 元数据里的 pid 必须存活（便宜的前置过滤）；② cwd 匹配；③ **socket 探活连得上**。
 * 元数据缺失（本改动之前启动、仍在跑的会话）时只靠探活 + socket 文件 mtime 排序，
 * 不再读 session 文件头当存活凭据（那份头只能证明「曾经跑过」，正是死会话被列出的根因）。
 * 探活判死的残留顺手回收；判不确定的不列出也不删。
 */
export async function listOnlineSessions(
	dir: string,
	cwd: string,
	selfSessionId: string | undefined,
	options: ListSessionsOptions = {},
): Promise<SessionMetadata[]> {
	const pidAlive = options.pidAlive ?? defaultPidAlive;
	let names: string[];
	try {
		names = fs.readdirSync(dir);
	} catch {
		return [];
	}
	const targetCwd = normalizeCwd(cwd);
	const candidates: SessionMetadata[] = [];
	for (const name of names) {
		if (!name.endsWith(SOCKET_SUFFIX)) continue;
		const sessionId = name.slice(0, -SOCKET_SUFFIX.length);
		if (!isValidSessionId(sessionId)) continue;
		if (selfSessionId && sessionId === selfSessionId) continue;
		const file = socketPathFor(dir, sessionId);
		let stat: fs.Stats;
		try {
			stat = fs.lstatSync(file);
		} catch {
			continue;
		}
		if (!stat.isSocket()) continue;
		const metadata = readSessionMetadata(dir, sessionId);
		if (metadata) {
			if (metadata.pid !== undefined && !pidAlive(metadata.pid)) {
				reapDeadSocket(dir, sessionId);
				continue;
			}
			if (normalizeCwd(metadata.cwd) !== targetCwd) continue;
			candidates.push(metadata);
			continue;
		}
		// 无元数据：用 socket 文件自己的 mtime 当 startedAt（listen 时刻）。
		candidates.push({ sessionId, cwd, startedAt: stat.mtimeMs });
	}
	const probes = await Promise.all(candidates.map((item) => probeSocket(socketPathFor(dir, item.sessionId), options.probeTimeoutMs)));
	const sessions: SessionMetadata[] = [];
	for (let i = 0; i < candidates.length; i++) {
		const item = candidates[i]!;
		const probe = probes[i]!;
		if (probe === "dead") {
			reapDeadSocket(dir, item.sessionId);
			continue;
		}
		if (probe !== "live") continue;
		sessions.push(item);
	}
	sessions.sort((a, b) => a.startedAt - b.startedAt || a.sessionId.localeCompare(b.sessionId));
	return sessions;
}
