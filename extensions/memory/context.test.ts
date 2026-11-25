/**
 * memory/context 的纯函数测试。
 *   node --test clients/pi/extensions/memory/context.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";

import { MEMORY_DISCIPLINE, buildMemoryContext } from "./context.ts";
import type { MemoryEntry } from "./store.ts";

function entry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
	return {
		name: "sample",
		description: "a sample memory",
		type: "project",
		modified: "2026-09-26T00:00:00.000Z",
		body: "the body",
		filename: "sample.md",
		...overrides,
	};
}

test("空库不注入", () => {
	const result = buildMemoryContext([]);
	assert.equal(result.text, undefined);
	assert.equal(result.totalCount, 0);
});

test("注入块 = 纪律 + 索引 + 工具指引", () => {
	const result = buildMemoryContext([entry()]);
	assert.ok(result.text !== undefined);
	assert.ok(result.text!.includes(MEMORY_DISCIPLINE));
	assert.ok(result.text!.includes("- [sample](sample.md) — project — a sample memory"));
	assert.ok(result.text!.includes("memory_read <name>"));
});

test("纪律文本带时态判据与读取端核实义务", () => {
	assert.ok(MEMORY_DISCIPLINE.includes("past-tense observations"));
	assert.ok(MEMORY_DISCIPLINE.includes("present-tense claims"));
	assert.ok(MEMORY_DISCIPLINE.includes("Verify it still exists"));
	assert.ok(MEMORY_DISCIPLINE.includes("secrets"));
});

test("超索引上限时附警告行", () => {
	const many = Array.from({ length: 250 }, (_, i) =>
		entry({ name: `m-${String(i).padStart(3, "0")}`, filename: `m-${String(i).padStart(3, "0")}.md` }),
	);
	const result = buildMemoryContext(many);
	assert.ok(result.text!.includes("WARNING"));
	assert.ok(result.droppedCount > 0);
});

// =============================================================================
// 溢出清单（2026-11-25：模型连被丢条目的存在都不知道）
// =============================================================================

test("溢出清单：被丢条目的 name 与 description 也注入（零模型成本）", () => {
	// 索引按 modified 降序，所以最旧的那几条被丢 —— 拿名字可辨认的写。
	const many = Array.from({ length: 250 }, (_, i) =>
		entry({
			name: `m-${String(i).padStart(3, "0")}`,
			filename: `m-${String(i).padStart(3, "0")}.md`,
			description: `desc-for-${String(i).padStart(3, "0")}`,
			modified: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
		}),
	);
	const result = buildMemoryContext(many);
	const text = result.text!;
	assert.ok(text.includes("Not loaded into the index"), `要有溢出清单标题：${text.slice(-800)}`);
	// m-000 最旧 ⇒ 被丢 ⇒ 必须出现在溢出清单里（带描述）
	assert.ok(text.includes("m-000"), "被丢条目的名字必须在");
	assert.ok(text.includes("desc-for-000"), "被丢条目的描述也要在（否则模型无法判相关性）");
	assert.ok(text.includes("memory_read"), "要告诉模型怎么取全文");
});

test("溢出清单最多 20 条，超出折成 +N more", () => {
	const many = Array.from({ length: 250 }, (_, i) =>
		entry({
			name: `m-${String(i).padStart(3, "0")}`,
			filename: `m-${String(i).padStart(3, "0")}.md`,
			description: "d".repeat(140),
			modified: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
		}),
	);
	const text = buildMemoryContext(many).text!;
	const section = text.slice(text.indexOf("Not loaded into the index"));
	const rows = section.split("\n").filter((line) => line.startsWith("- "));
	assert.ok(rows.length <= 20, `溢出清单最多 20 行，实测 ${rows.length}`);
	assert.match(section, /\+\d+ more/, "超出部分要折成 +N more");
	assert.match(section, /memory_search/, "要指一条找到其余的路");
});

test("索引装得下时没有溢出清单（零开销）", () => {
	const text = buildMemoryContext([entry()]).text!;
	assert.ok(!text.includes("Not loaded into the index"));
});
