/**
 * Tests for normalizeTaskTexts — task_set 对对象数组的兼容归一化。
 *
 * 背景：2026-12-15 两次实测里，MiniMax-M4-Qoder / deepseek-flash-qd 把 TodoWrite 式的
 * 对象数组直接塞进 task_set（{description,status}、{label,status}、{item:[...]} 等），
 * 旧 schema `string[]` 让 pi 直接校验失败。这里钉住各种实测形状都能提取出任务文案。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { normalizeTaskTexts } from "./types.ts";

test("纯字符串数组：trim 与空串过滤保持原样", () => {
	assert.deepEqual(normalizeTaskTexts(["  a  ", "", "b"]), ["a", "b"]);
});

test("对象项：按文本字段优先级提取（label > title > task > description …）", () => {
	assert.deepEqual(
		normalizeTaskTexts([
			{ description: "详细描述", label: "短标签", status: "pending" },
			{ id: 0, label: "第二步", status: "in_progress" },
			{ status: "pending", title: "第三步" },
			{ status: "pending", task: "第四步" },
			{ tasks: "第五步", status: "pending" },
			{ description: "第六步", status: "pending" },
		]),
		["短标签", "第二步", "第三步", "第四步", "第五步", "第六步"],
	);
});

test("对象项：item / items / tasks 数组递归展开", () => {
	assert.deepEqual(normalizeTaskTexts([{ item: ["a", "b"] }, { items: ["c"] }, { tasks: ["d"] }]), ["a", "b", "c", "d"]);
});

test("单键对象：键就是任务文案（值为空串也算）", () => {
	assert.deepEqual(normalizeTaskTexts([{ "改 test-arm-dig.js 判据（RED）": "" }]), ["改 test-arm-dig.js 判据（RED）"]);
});

test("只有元数据的对象不编造文案；混合列表仍保留可提取项", () => {
	assert.deepEqual(normalizeTaskTexts([{ status: "pending" }, { id: 1 }, { label: "ok" }, 123, null]), ["ok"]);
});
