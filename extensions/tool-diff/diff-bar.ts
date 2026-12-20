/**
 * diff-bar.ts — `/diff-bar` 的配置 IO（`~/.pi/agent/diff-bar.json`）。
 *
 * 与 `thinking-collapse/thinkflow.ts` 同一套约定：本模块**不 import pi / pi-tui**，
 * 所以 `node --test` 能直接跑：
 *
 *     node --test clients/pi/extensions/tool-diff/diff-bar.test.ts
 *
 * 目录与 `tool-diff.ts` 同名且没有 index.ts，不会被 pi 的扩展加载器当成扩展。
 *
 * 开关控制 diff 卡片 add / del 行行首那根竖线 `▏`（见 `tool-diff.ts` 的 `DIFF_BAR` / `leadingCell`）：
 * `bar: true` 是出厂默认（画竖线），`/diff-bar off` 写 `false`。关掉后首格退回空格、宽度不变。
 *
 * ## 三个路径来源（优先级从高到低）
 *
 *   1. `PI_DIFF_BAR_CONFIG` —— 显式文件路径（测试隔离用；`~` 开头会展开）；
 *   2. `PI_CODING_AGENT_DIR` —— 整个 agent 目录（pi 自己的覆盖变量）；
 *   3. `~/.pi/agent/diff-bar.json`。
 *
 * ## 读与写
 *
 * `loadDiffBarConfig` 对「文件不存在 / JSON 坏了 / 字段类型不对」一律退回出厂默认（**不抛**）。
 * `saveDiffBarConfig` 走原子写（同目录临时文件 + rename），失败时清掉临时文件再抛。
 */

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** 配置文件名（放在 pi 的 agent 目录下）。 */
export const DIFF_BAR_CONFIG_FILENAME = "diff-bar.json";

/** `/diff-bar` 的落盘形状。 */
export interface DiffBarConfig {
	/** `true`（默认）= add / del 行行首画竖线 `▏`；`false` = 首格退回空格。 */
	readonly bar: boolean;
}

/** 出厂默认：画竖线（与既有观感一致）。 */
export const DEFAULT_DIFF_BAR_CONFIG: DiffBarConfig = { bar: true };

/** pi 的 agent 目录（`PI_CODING_AGENT_DIR` 可覆盖）。 */
export function agentDir(env: NodeJS.ProcessEnv = process.env): string {
	const envDir = env.PI_CODING_AGENT_DIR;
	if (envDir && envDir.length > 0) {
		return envDir.startsWith("~") ? join(homedir(), envDir.slice(1)) : envDir;
	}
	return join(homedir(), ".pi", "agent");
}

/** 配置文件路径（`PI_DIFF_BAR_CONFIG` 优先，其次 `PI_CODING_AGENT_DIR`）。 */
export function diffBarConfigPath(env: NodeJS.ProcessEnv = process.env): string {
	const override = env.PI_DIFF_BAR_CONFIG;
	if (override && override.length > 0) {
		return override.startsWith("~") ? join(homedir(), override.slice(1)) : override;
	}
	return join(agentDir(env), DIFF_BAR_CONFIG_FILENAME);
}

/** 读配置。文件不存在 / JSON 坏了 / 字段类型不对 → 一律退回默认值（不抛）。 */
export function loadDiffBarConfig(configFile: string): DiffBarConfig {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(configFile, "utf8"));
	} catch {
		return { ...DEFAULT_DIFF_BAR_CONFIG };
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_DIFF_BAR_CONFIG };
	const bar = (raw as Record<string, unknown>).bar;
	return { bar: typeof bar === "boolean" ? bar : DEFAULT_DIFF_BAR_CONFIG.bar };
}

/** 写配置（`/diff-bar on|off` 用）。原子写：先写同目录临时文件再 rename 覆盖。 */
export function saveDiffBarConfig(configFile: string, patch: Partial<DiffBarConfig>): DiffBarConfig {
	const next = { ...loadDiffBarConfig(configFile), ...patch };
	mkdirSync(dirname(configFile), { recursive: true });
	const tmp = `${configFile}.tmp-${process.pid}-${Date.now()}`;
	writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
	try {
		renameSync(tmp, configFile);
	} catch (err) {
		try {
			unlinkSync(tmp);
		} catch {
			// 收不掉就算了：一个 .tmp 不值得再抛一次盖住真正的错误
		}
		throw err;
	}
	return next;
}
