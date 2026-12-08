/**
 * thinkflow.ts — `/thinkflow` 的配置 IO（`~/.pi/agent/thinkflow.json`）与 agent 目录解析。
 *
 * 与 `window.ts` / `thought.ts` 同一套约定：本模块**不 import pi / pi-tui**，所以
 * `node --test` 能直接跑：
 *
 *     node --test clients/pi/extensions/thinking-collapse/thinkflow.test.ts
 *
 * 目录与 `thinking-collapse.ts` 同名且没有 index.ts，不会被 pi 的扩展加载器当成扩展
 * （理由见 window.ts 头部）。
 *
 * ## 两个形态
 *
 *   - `scroll: false`（**出厂默认**）—— 行行切换（`buildThinkingRowView` + `advanceFlow`）：按终端宽度切行、
 *     只显示**已经填满的那一行**（正在填的那一行不显示），填满的瞬间老行淡出、新行淡入。
 *   - `scroll: true` —— thinking 压成一条连续滚动的行（`window.ts` 的 `buildThinkingWindow`），
 *     `/thinkflow on` 切到这个。
 *
 * 命令见 `thinking-collapse.ts` 的 `/thinkflow on|off|status`；本模块只管读写与路径。
 *
 * ## 三个路径来源（优先级从高到低）
 *
 *   1. `PI_THINKFLOW_CONFIG` —— 显式文件路径（测试隔离用；`~` 开头会展开）；
 *   2. `PI_CODING_AGENT_DIR` —— 整个 agent 目录（pi 自己的覆盖变量）；
 *   3. `~/.pi/agent/thinkflow.json`。
 *
 * ## 读与写
 *
 * `loadThinkflowConfig` 对「文件不存在 / JSON 坏了 / 字段类型不对」一律退回出厂默认（**不抛**）：
 * 配置是装饰，读不到就该照常工作。`saveThinkflowConfig` 走原子写（同目录临时文件 + rename），
 * 失败时清掉临时文件再抛 —— 让 `/thinkflow` 能提示「没落盘」，但不留垃圾。
 */

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** 配置文件名（放在 pi 的 agent 目录下）。 */
export const THINKFLOW_CONFIG_FILENAME = "thinkflow.json";

/** `/thinkflow` 的落盘形状。 */
export interface ThinkflowConfig {
	/**
	 * `false`（默认）= 行行切换（按宽度切行、只显示已填满的那一行 + 两拍淡入淡出）；`true` = 水流滚动。
	 */
	readonly scroll: boolean;
}

/** 出厂默认：行行切换（`/thinkflow off`，用户 2026-12-08 定）。 */
export const DEFAULT_THINKFLOW_CONFIG: ThinkflowConfig = { scroll: false };

/** pi 的 agent 目录（`PI_CODING_AGENT_DIR` 可覆盖）。 */
export function agentDir(env: NodeJS.ProcessEnv = process.env): string {
	const envDir = env.PI_CODING_AGENT_DIR;
	if (envDir && envDir.length > 0) {
		return envDir.startsWith("~") ? join(homedir(), envDir.slice(1)) : envDir;
	}
	return join(homedir(), ".pi", "agent");
}

/** 配置文件路径（`PI_THINKFLOW_CONFIG` 优先，其次 `PI_CODING_AGENT_DIR`）。 */
export function thinkflowConfigPath(env: NodeJS.ProcessEnv = process.env): string {
	const override = env.PI_THINKFLOW_CONFIG;
	if (override && override.length > 0) {
		return override.startsWith("~") ? join(homedir(), override.slice(1)) : override;
	}
	return join(agentDir(env), THINKFLOW_CONFIG_FILENAME);
}

/** 读配置。文件不存在 / JSON 坏了 / 字段类型不对 → 一律退回默认值（不抛）。 */
export function loadThinkflowConfig(configFile: string): ThinkflowConfig {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(configFile, "utf8"));
	} catch {
		return { ...DEFAULT_THINKFLOW_CONFIG };
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_THINKFLOW_CONFIG };
	const scroll = (raw as Record<string, unknown>).scroll;
	return { scroll: typeof scroll === "boolean" ? scroll : DEFAULT_THINKFLOW_CONFIG.scroll };
}

/** 写配置（`/thinkflow on|off` 用）。原子写：先写同目录临时文件再 rename 覆盖。 */
export function saveThinkflowConfig(configFile: string, patch: Partial<ThinkflowConfig>): ThinkflowConfig {
	const next = { ...loadThinkflowConfig(configFile), ...patch };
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
