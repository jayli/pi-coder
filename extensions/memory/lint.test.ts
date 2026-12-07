import assert from "node:assert/strict";
import { test } from "node:test";
import {
	CAP_WARN_RATIO, CAP_TARGET_RATIO, FILE_MAX_BYTES, FILE_MAX_LINES, DESC_LINT_CHARS,
	lintIndex, lintFile, lintDescription,
} from "./lint.ts";
import { INDEX_MAX_BYTES, INDEX_MAX_LINES } from "./store.ts";

test("lintIndex 低于 80% 闸不说话", () => {
	assert.equal(lintIndex(Math.floor(INDEX_MAX_BYTES * 0.79), 10), null);
});

test("lintIndex 到 80% 说 approaching + Compact it + 70% 目标", () => {
	const r = lintIndex(Math.floor(INDEX_MAX_BYTES * CAP_WARN_RATIO), 10)!;
	assert.equal(r.over, false);
	assert.match(r.text, /approaching/);
	assert.match(r.text, /Compact it/);
	assert.ok(r.text.includes(String(Math.floor(INDEX_MAX_BYTES * CAP_TARGET_RATIO))), "给出 17500 目标");
});

test("lintIndex 超限说 Error 并点明后果", () => {
	const r = lintIndex(INDEX_MAX_BYTES + 1, 10)!;
	assert.equal(r.over, true);
	assert.match(r.text, /^Error:/);
	assert.match(r.text, /silently dropped/);
	assert.match(r.text, /invisible to readers/);
});

test("lintIndex 行数维度独立触发（字节没超但行数超）", () => {
	const r = lintIndex(100, INDEX_MAX_LINES + 1)!;
	assert.equal(r.over, true);
	assert.match(r.text, /200-line/);
});

test("lintIndex 已丢弃条目时必须报 Error（字节闸先撞、content 仍在上限内）", () => {
	// buildIndex 是「先判后加」，所以写出的 content 恒 ≤ 上限；
	// 但 dropped > 0 意味着条目**已经**被静默丢掉，此时必须是 Error 档。
	const r = lintIndex(24971, 163, 39)!;
	assert.equal(r.over, true, "dropped>0 即已超限");
	assert.match(r.text, /^Error:/);
	assert.match(r.text, /invisible to readers/);
});

test("lintIndex dropped=0 且体积在闸下仍不说话", () => {
	assert.equal(lintIndex(1000, 10, 0), null);
});

test("lintFile 小文件不说话", () => {
	assert.deepEqual(lintFile("ok", 100, 5, []), []);
});

test("lintFile 超字节上限说 Error + 一事实一文件", () => {
	const r = lintFile("big", FILE_MAX_BYTES + 1, 5, []);
	assert.equal(r.length, 1);
	assert.equal(r[0]!.kind, "file-size");
	assert.equal(r[0]!.over, true);
	assert.match(r[0]!.text, /^Error:/);
	assert.match(r[0]!.text, /one fact per file/);
	assert.match(r[0]!.text, /summarize logs instead of appending/);
});

test("lintFile 超行数上限也触发", () => {
	const r = lintFile("long", 100, FILE_MAX_LINES + 1, []);
	assert.equal(r[0]!.kind, "file-size");
	assert.equal(r[0]!.over, true);
});

test("lintFile 中文字节口径：1400 汉字超 4096 字节", () => {
	const bytes = Buffer.byteLength("汉".repeat(1400), "utf-8");
	assert.ok(bytes > FILE_MAX_BYTES);
	assert.equal(lintFile("cn", bytes, 1, [])[0]!.over, true);
});

test("lintFile 续接命名且有前序文件 → continuation", () => {
	const r = lintFile("foo-2", 10, 1, ["foo.md", "foo-2.md"]);
	assert.equal(r.length, 1);
	assert.equal(r[0]!.kind, "continuation");
	assert.match(r[0]!.text, /continuation of/);
	assert.match(r[0]!.text, /Fold the durable facts back into/);
});

test("lintFile 续接命名但无前序文件 → 不报", () => {
	assert.deepEqual(lintFile("foo-2", 10, 1, ["foo-2.md"]), []);
});

test("lintFile 零填充前序也算存在", () => {
	assert.equal(lintFile("foo-02", 10, 1, ["foo-01.md"])[0]!.kind, "continuation");
});

test("lintFile -1 不算续接", () => {
	assert.deepEqual(lintFile("foo-1", 10, 1, ["foo.md"]), []);
});

test("lintDescription 缺失 → missing-description", () => {
	const r = lintDescription(undefined)!;
	assert.equal(r.kind, "missing-description");
	assert.match(r.text, /frontmatter/);
});

test("lintDescription 超 300 字符 → long-description", () => {
	const r = lintDescription("x".repeat(DESC_LINT_CHARS + 1))!;
	assert.equal(r.kind, "long-description");
	assert.match(r.text, /shorten it to one specific line/);
});

test("lintDescription 正常长度不说话", () => {
	assert.equal(lintDescription("a normal one-line description"), null);
});
