/**
 * connect 会话发现（sessions.ts）的纯逻辑单测：元数据读写、按 cwd 列出正在运行的会话。
 *
 *   node --test clients/pi/extensions/connect/sessions.test.ts
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	listOnlineSessions,
	readSessionMetadata,
	removeSessionMetadata,
	sessionMetadataPath,
	writeSessionMetadata,
} from "./sessions.ts";
import { socketPathFor } from "./protocol.ts";

function withDir<T>(fn: (dir: string) => T): T {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-connect-sessions-"));
	try {
		return fn(dir);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * 造一个**真的没人监听的 socket inode**：子进程 listen 后被 SIGKILL，内核来不及 unlink
 *（终端被关 / 进程被杀时就是这么留下残留的）。文件是真 socket，连它必然 ECONNREFUSED。
 */
async function withOrphanSocket<T>(dir: string, id: string, fn: () => Promise<T> | T): Promise<T> {
	const file = socketPathFor(dir, id);
	const child = spawn(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`import net from "node:net";const s=net.createServer();s.listen(${JSON.stringify(file)},()=>console.log("up"));setInterval(()=>{},1000);`,
		],
		{ stdio: ["ignore", "pipe", "ignore"] },
	);
	await new Promise<void>((resolve, reject) => {
		child.stdout.once("data", () => resolve());
		child.once("exit", () => reject(new Error("probe child exited before listening")));
	});
	child.kill("SIGKILL");
	await new Promise<void>((resolve) => child.once("exit", () => resolve()));
	assert.equal(fs.lstatSync(file).isSocket(), true, "残留文件必须是真 socket inode");
	try {
		return await fn();
	} finally {
		try {
			fs.unlinkSync(file);
		} catch {
			// ignore
		}
	}
}

/** 真的在监听的 socket（用完关掉并删文件）。 */
async function withLiveSocket<T>(dir: string, id: string, fn: () => Promise<T> | T): Promise<T> {
	const file = socketPathFor(dir, id);
	const server = net.createServer();
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(file, () => resolve());
	});
	try {
		return await fn();
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
		try {
			fs.unlinkSync(file);
		} catch {
			// ignore
		}
	}
}

test("元数据写入 / 读取 / 删除往返；损坏或形状不对返回 undefined", () => {
	withDir((dir) => {
		assert.equal(readSessionMetadata(dir, "s1"), undefined);
		writeSessionMetadata(dir, { sessionId: "s1", cwd: "/tmp/proj", pid: 123, name: "named", startedAt: 1000 });
		assert.deepEqual(readSessionMetadata(dir, "s1"), {
			sessionId: "s1",
			cwd: "/tmp/proj",
			pid: 123,
			name: "named",
			startedAt: 1000,
		});
		assert.equal(fs.readdirSync(dir).some((f) => f.endsWith(".tmp")), false, "临时文件已 rename 掉");

		// 无 name 时不写该字段
		writeSessionMetadata(dir, { sessionId: "s2", cwd: "/tmp/proj", pid: 124, startedAt: 1001 });
		assert.deepEqual(readSessionMetadata(dir, "s2"), { sessionId: "s2", cwd: "/tmp/proj", pid: 124, startedAt: 1001 });

		fs.writeFileSync(sessionMetadataPath(dir, "bad1"), "{not json", "utf8");
		assert.equal(readSessionMetadata(dir, "bad1"), undefined);
		fs.writeFileSync(sessionMetadataPath(dir, "bad2"), JSON.stringify({ sessionId: "other", cwd: "/x", pid: 1, startedAt: 1 }));
		assert.equal(readSessionMetadata(dir, "bad2"), undefined, "sessionId 不匹配");
		fs.writeFileSync(sessionMetadataPath(dir, "bad3"), JSON.stringify({ sessionId: "bad3", cwd: "/x", pid: 0, startedAt: 1 }));
		assert.equal(readSessionMetadata(dir, "bad3"), undefined, "pid 非法");

		removeSessionMetadata(dir, "s1");
		assert.equal(readSessionMetadata(dir, "s1"), undefined);
		removeSessionMetadata(dir, "s1"); // 幂等
	});
});

test("listOnlineSessions：只列同 cwd + socket 真在监听 + 进程存活的会话（排除自己），按 startedAt 排序", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-connect-list-"));
	const cwdA = path.join(dir, "proj-a");
	const cwdB = path.join(dir, "proj-b");
	fs.mkdirSync(cwdA);
	fs.mkdirSync(cwdB);
	const servers: net.Server[] = [];
	const listen = async (id: string): Promise<void> => {
		const server = net.createServer();
		servers.push(server);
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(socketPathFor(dir, id), () => resolve());
		});
	};
	try {
		for (const id of ["me", "a1", "a2", "b1", "dead"]) await listen(id);
		writeSessionMetadata(dir, { sessionId: "me", cwd: cwdA, pid: 1, startedAt: 10 });
		writeSessionMetadata(dir, { sessionId: "a1", cwd: cwdA, pid: 11, startedAt: 20 });
		writeSessionMetadata(dir, { sessionId: "a2", cwd: cwdA, pid: 12, name: "worker", startedAt: 15 });
		writeSessionMetadata(dir, { sessionId: "b1", cwd: cwdB, pid: 13, startedAt: 5 });
		// 缺 socket 的元数据不列出
		writeSessionMetadata(dir, { sessionId: "nosock", cwd: cwdA, pid: 14, startedAt: 1 });
		// 死 pid 不列出（用 pidAlive 注入）
		writeSessionMetadata(dir, { sessionId: "dead", cwd: cwdA, pid: 99, startedAt: 2 });

		const alive = (pid: number): boolean => pid !== 99;
		const sessions = await listOnlineSessions(dir, cwdA, "me", { pidAlive: alive });
		assert.deepEqual(
			sessions.map((item) => item.sessionId),
			["a2", "a1"],
			"按 startedAt 升序、排除自己/异目录/缺 socket/死进程",
		);
		assert.equal(sessions[0]?.name, "worker");
		// 不传 selfSessionId 时自己也列出
		assert.deepEqual(
			(await listOnlineSessions(dir, cwdA, undefined, { pidAlive: alive })).map((item) => item.sessionId),
			["me", "a2", "a1"],
		);
		// 目录不存在返回空
		assert.deepEqual(await listOnlineSessions(path.join(dir, "nope"), cwdA, "me"), []);
	} finally {
		await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("listOnlineSessions：无活监听的残留 socket 不列出（元数据缺失也不靠 session 文件放行）", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-connect-orphan-"));
	const sessionDir = path.join(dir, "sessions");
	fs.mkdirSync(sessionDir);
	const cwd = path.join(dir, "proj");
	fs.mkdirSync(cwd);
	try {
		await withOrphanSocket(dir, "orphan-1", async () => {
			// 老版本启动的会话：没有 meta.json，但 session 文件头 cwd 对得上 —— 仍不能列出
			fs.writeFileSync(
				path.join(sessionDir, `2026-12-20T11-34-24-676Z_orphan-1.jsonl`),
				JSON.stringify({ type: "session", id: "orphan-1", cwd, timestamp: "2026-12-20T11:34:24.676Z" }) + "\n",
				"utf8",
			);
			const listed = await listOnlineSessions(dir, cwd, "me");
			assert.deepEqual(listed.map((item) => item.sessionId), [], "死 socket 不得进选单");
		});
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("listOnlineSessions：pid 活着但 socket 没人监听时也不列出", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-connect-orphan-pid-"));
	const cwd = path.join(dir, "proj");
	fs.mkdirSync(cwd);
	try {
		await withOrphanSocket(dir, "stale-pid", async () => {
			writeSessionMetadata(dir, { sessionId: "stale-pid", cwd, pid: process.pid, startedAt: 10 });
			const listed = await listOnlineSessions(dir, cwd, "me");
			assert.deepEqual(listed.map((item) => item.sessionId), [], "pid 存活不等于 socket 可连");
		});
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("listOnlineSessions：真在监听的会话照常列出（探活不误杀）", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-connect-live-"));
	const cwd = path.join(dir, "proj");
	fs.mkdirSync(cwd);
	try {
		await withLiveSocket(dir, "live-1", async () => {
			writeSessionMetadata(dir, { sessionId: "live-1", cwd, pid: process.pid, startedAt: 10 });
			const listed = await listOnlineSessions(dir, cwd, "me");
			assert.deepEqual(listed.map((item) => item.sessionId), ["live-1"]);
		});
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("listOnlineSessions：确证死亡的残留 socket 被清掉，活着的 socket 文件不动", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-connect-reap-"));
	const cwd = path.join(dir, "proj");
	fs.mkdirSync(cwd);
	try {
		await withLiveSocket(dir, "live-2", async () => {
			writeSessionMetadata(dir, { sessionId: "live-2", cwd, pid: process.pid, startedAt: 10 });
			await withOrphanSocket(dir, "orphan-2", async () => {
				await listOnlineSessions(dir, cwd, "me");
				assert.equal(fs.existsSync(socketPathFor(dir, "orphan-2")), false, "残留应被回收");
				assert.equal(fs.existsSync(socketPathFor(dir, "live-2")), true, "活 socket 不能被删");
			});
		});
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
