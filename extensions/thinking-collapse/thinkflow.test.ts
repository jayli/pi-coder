/**
 * Tests for thinkflow.ts — `/thinkflow` 的配置 IO（`~/.pi/agent/thinkflow.json`）。
 *
 * Run with:  node --test clients/pi/extensions/thinking-collapse/thinkflow.test.ts
 *
 * 被测模块不 import pi / pi-tui，所以能直接跑。这里钉住四件事：出厂默认（行行切换）、
 * 坏文件一律退回默认、原子写不漏临时文件、三个路径覆盖（`PI_THINKFLOW_CONFIG` /
 * `PI_CODING_AGENT_DIR` / `~` 展开）。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
	DEFAULT_THINKFLOW_CONFIG,
	THINKFLOW_CONFIG_FILENAME,
	loadThinkflowConfig,
	saveThinkflowConfig,
	thinkflowConfigPath,
} from "./thinkflow.ts";

function tempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("thinkflow config", () => {
	it("defaults to the row-by-row flow", () => {
		// 用户 2026-12-08 定：`off`（行行切换）是出厂形态；`on`（水流滚动）要显式开或写盘
		assert.equal(DEFAULT_THINKFLOW_CONFIG.scroll, false);
		assert.equal(THINKFLOW_CONFIG_FILENAME, "thinkflow.json");
	});

	it("falls back to the default for missing / broken / wrong-shaped files", () => {
		const dir = tempDir("pi-thinkflow-");
		assert.deepEqual(loadThinkflowConfig(path.join(dir, "nope.json")), DEFAULT_THINKFLOW_CONFIG);
		for (const [name, content] of [
			["bad.json", "{ not json"],
			["array.json", "[]"],
			["null.json", "null"],
			["str.json", '"hello"'],
			["wrong-type.json", '{"scroll":"no"}'],
		] as const) {
			const file = path.join(dir, name);
			fs.writeFileSync(file, content);
			assert.deepEqual(loadThinkflowConfig(file), DEFAULT_THINKFLOW_CONFIG, `${name} 应退回默认值`);
		}
	});

	it("round-trips a saved value and leaves no temp file behind", () => {
		const file = path.join(tempDir("pi-thinkflow-"), "nested", "deeper", "thinkflow.json");
		assert.deepEqual(saveThinkflowConfig(file, { scroll: true }), { scroll: true });
		assert.deepEqual(loadThinkflowConfig(file), { scroll: true });
		assert.deepEqual(saveThinkflowConfig(file, { scroll: false }), { scroll: false });
		assert.deepEqual(loadThinkflowConfig(file), { scroll: false });
		// 原子写不该留下临时文件
		assert.deepEqual(fs.readdirSync(path.dirname(file)), ["thinkflow.json"]);
	});

	it("honors PI_THINKFLOW_CONFIG and PI_CODING_AGENT_DIR", () => {
		assert.equal(thinkflowConfigPath({ PI_THINKFLOW_CONFIG: "/tmp/explicit.json" }), "/tmp/explicit.json");
		assert.equal(thinkflowConfigPath({ PI_CODING_AGENT_DIR: "/tmp/agent" }), "/tmp/agent/thinkflow.json");
		assert.ok(thinkflowConfigPath({}).endsWith(".pi/agent/thinkflow.json"));
	});

	it("expands a leading ~ in the override", () => {
		assert.equal(thinkflowConfigPath({ PI_THINKFLOW_CONFIG: "~/x.json" }), path.join(os.homedir(), "x.json"));
	});
});
