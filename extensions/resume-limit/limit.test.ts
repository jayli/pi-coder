/**
 * Tests for limit.ts — `/resume` 会话列表上限的纯逻辑（不 import pi）。
 *
 * Run with:  node --test clients/pi/extensions/resume-limit/limit.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
	DEFAULT_RESUME_LIMIT,
	hasBasenameCollision,
	pickByFilename,
	pickByMtime,
	remapInfoPath,
	resolveResumeLimit,
	tempDirPrefix,
} from "./limit.ts";

test("resolveResumeLimit: 缺省 / 空 / 非法值回到默认 100", () => {
	assert.equal(DEFAULT_RESUME_LIMIT, 100);
	assert.equal(resolveResumeLimit(undefined), 100);
	assert.equal(resolveResumeLimit(""), 100);
	assert.equal(resolveResumeLimit("   "), 100);
	assert.equal(resolveResumeLimit("0"), 100);
	assert.equal(resolveResumeLimit("-3"), 100);
	assert.equal(resolveResumeLimit("abc"), 100);
	assert.equal(resolveResumeLimit("5abc"), 100);
	assert.equal(resolveResumeLimit("1.5"), 100);
	assert.equal(resolveResumeLimit("1e3"), 100);
});

test("resolveResumeLimit: 正整数原样生效，off（不分大小写、忽略空白）关闭", () => {
	assert.equal(resolveResumeLimit("5"), 5);
	assert.equal(resolveResumeLimit(" 7 "), 7);
	assert.equal(resolveResumeLimit("007"), 7);
	assert.equal(resolveResumeLimit("100"), 100);
	assert.equal(resolveResumeLimit("off"), "off");
	assert.equal(resolveResumeLimit(" OFF "), "off");
	assert.equal(resolveResumeLimit("Off"), "off");
});

test("pickByFilename: 按文件名倒序取前 limit 个，不改原数组", () => {
	const names = [
		"2026-12-20T01-00-00-000Z_a.jsonl",
		"2026-12-20T03-00-00-000Z_c.jsonl",
		"2026-12-20T02-00-00-000Z_b.jsonl",
	];
	assert.deepEqual(pickByFilename(names, 2), [
		"2026-12-20T03-00-00-000Z_c.jsonl",
		"2026-12-20T02-00-00-000Z_b.jsonl",
	]);
	assert.deepEqual(names, [
		"2026-12-20T01-00-00-000Z_a.jsonl",
		"2026-12-20T03-00-00-000Z_c.jsonl",
		"2026-12-20T02-00-00-000Z_b.jsonl",
	], "pickByFilename 不能改调用方的数组");
});

test("pickByFilename: limit 大于文件数时全部返回且已排序", () => {
	const names = [
		"2026-12-20T01-00-00-000Z_a.jsonl",
		"2026-12-20T03-00-00-000Z_c.jsonl",
		"2026-12-20T02-00-00-000Z_b.jsonl",
	];
	assert.deepEqual(pickByFilename(names, 10), [
		"2026-12-20T03-00-00-000Z_c.jsonl",
		"2026-12-20T02-00-00-000Z_b.jsonl",
		"2026-12-20T01-00-00-000Z_a.jsonl",
	]);
});

test("pickByMtime: 按 mtime 倒序，平局按 basename 倒序（与 pi listAll 候选排序同口径）", () => {
	const files = [
		{ path: "/sessions/--a--/2026-12-20T01-00-00-000Z_x.jsonl", mtimeMs: 1000 },
		{ path: "/sessions/--b--/2026-12-20T02-00-00-000Z_x.jsonl", mtimeMs: 5000 },
		{ path: "/sessions/--c--/2026-12-20T03-00-00-000Z_y.jsonl", mtimeMs: 5000 },
		{ path: "/sessions/--d--/2026-12-20T04-00-00-000Z_z.jsonl", mtimeMs: 2000 },
	];
	assert.deepEqual(pickByMtime(files, 2).map((file) => file.path), [
		"/sessions/--c--/2026-12-20T03-00-00-000Z_y.jsonl",
		"/sessions/--b--/2026-12-20T02-00-00-000Z_x.jsonl",
	]);
	assert.deepEqual(pickByMtime(files, 3).map((file) => file.path), [
		"/sessions/--c--/2026-12-20T03-00-00-000Z_y.jsonl",
		"/sessions/--b--/2026-12-20T02-00-00-000Z_x.jsonl",
		"/sessions/--d--/2026-12-20T04-00-00-000Z_z.jsonl",
	]);
	assert.deepEqual(pickByMtime(files, 10).length, 4);
	assert.equal(files[0]?.path, "/sessions/--a--/2026-12-20T01-00-00-000Z_x.jsonl", "不能改原数组");
});

test("hasBasenameCollision: 跨目录同名才碰撞", () => {
	assert.equal(
		hasBasenameCollision(["/sessions/--a--/2026-12-20T01-00-00-000Z_x.jsonl", "/sessions/--b--/2026-12-20T01-00-00-000Z_x.jsonl"]),
		true,
	);
	assert.equal(
		hasBasenameCollision(["/sessions/--a--/2026-12-20T01-00-00-000Z_x.jsonl", "/sessions/--a--/2026-12-20T02-00-00-000Z_y.jsonl"]),
		false,
	);
	assert.equal(hasBasenameCollision([]), false);
});

test("remapInfoPath: 按 basename 换回原路径，查不到就原样返回", () => {
	const map = new Map([
		["2026-12-20T01-00-00-000Z_x.jsonl", "/real/--a--/2026-12-20T01-00-00-000Z_x.jsonl"],
	]);
	assert.equal(
		remapInfoPath("/tmp/pi-resume-limit-1-abc/2026-12-20T01-00-00-000Z_x.jsonl", map),
		"/real/--a--/2026-12-20T01-00-00-000Z_x.jsonl",
	);
	assert.equal(remapInfoPath("/tmp/other/unknown.jsonl", map), "/tmp/other/unknown.jsonl");
});

test("tempDirPrefix: pi-resume-limit-<pid>- 前缀", () => {
	assert.equal(tempDirPrefix(4242), "pi-resume-limit-4242-");
});
