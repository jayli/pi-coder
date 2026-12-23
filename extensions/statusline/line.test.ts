/**
 * Tests for line.ts — the statusline main line and the extension-status line.
 *
 * Run with:  node --test clients/pi/extensions/statusline/line.test.ts
 *
 * line.ts never imports pi / pi-tui, so plain fakes reach every branch: `plain` drops
 * colours (assert exact visible text), `painted` wraps each run as `color(text)` (assert
 * which theme colour slot every part uses).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	type StatuslineGitSource,
	type StatuslineSource,
	type StatuslineState,
	type StatuslineTheme,
	BRANCH_ICON,
	CONTEXT_TREE_PREFIX,
	DOCK_SEPARATOR,
	LEADING_INDENT,
	MODEL_ICON,
	PROMPT_LABEL,
	STATUS_TIPS,
	TIP_LABEL,
	WORKING_TIME_ICON,
	WORKING_TOKEN_ICON,
	abbreviateHome,
	composeFooterLines,
	ELLIPSIS,
	STATUS_PRIORITY,
	formatContextWindowBadge,
	formatExtensionStatuses,
	formatMainLine,
} from "./line.ts";
import { PROMPT_STATUS_KEY, WORKING_STATS_STATUS_KEY } from "../working-indicator/prompt-status.ts";
// 跨目录相对 import：模式指示的 status key 住在 plan-mode 那边，这里只用它锁住
// `STATUS_PRIORITY` 没写错字（两份字面量一旦漂移，排序会静默失效、没有任何报错）。
// 与 `recap` → `simple-task/gap.ts` 同一套取舍：同仓库、同目录树、一起安装。
import { STATUS_KEY as PLAN_MODE_STATUS_KEY } from "../plan-mode/render.ts";
// 后台任务 dock 的保留键住在 background-tasks 那边：这里 import 它而不是重写字面量，
// 两份字面量一旦漂移，下面的用例就会静默测不到真正的 dock 行。
import { STATUS_KEY as BACKGROUND_DOCK_STATUS_KEY } from "../background-tasks/status.ts";
// 结轮提示的第二行已经去掉，但 dock 值仍可能带换行（旧发布 / 未来的第二行），
// 所以拆行契约留着：这里直接给两行字面量，不再依赖发布侧生成。
import { formatBackgroundStatus } from "../background-tasks/status.ts";
// `└` 在 status.ts 里已随结轮提示一起删除，这里需要它只为验证拆行契约，所以本地钉一个
// 同字形常量（只用于伪造多行 dock 值，不与发布侧共用）。
const NOTE_GLYPH = "\u2514";
// rewind 的保留键同理：有后台任务时 statusline 要认出这条并剔掉它。
import { STATUS_KEY as REWIND_STATUS_KEY } from "../rewind/status.ts";
// connect 的 link 标记（`→ <peer>`）与 checkpoints 同一个让位口径（用户 2026-12-23 定）。
import { STATUS_KEY as CONNECT_STATUS_KEY } from "../connect/status.ts";

// 口播流程的保留键住在 voice 那边（与 dock 键同一套跨目录 import 取舍）：两份字面量一旦
// 漂移，主行末段的 `reporting` 会静默不显示、或者同一件事在第二行重复显示。
import {
	REPORTING_LABEL,
	REPORTING_STATUS_KEY,
} from "../voice/status.ts";

const plain: StatuslineTheme = { fg: (_color, text) => text };
const painted: StatuslineTheme = { fg: (color, text) => `${color}(${text})` };

/**
 * `composeFooterLines` 的两个注入量：真实现是 pi-tui 的 `truncateToWidth` / `visibleWidth`，
 * 用例里按码位算就够 —— 本文件出现的字符全是 1 列。
 */
const measure = (text: string) => [...text].length;
const truncateByCodePoint = (text: string, max: number, ellipsis: string) =>
	[...text].length > max ? `${[...text].slice(0, max - 1).join("")}${ellipsis}` : text;

const FLASH = { id: "qwen3.8-flash" };
const DOC = "\u{1f17c} qwen3.8-flash/xhigh | Ctx 0.0%";

function sourceOf(
	percent: number | null = 0,
	model: { id?: string } | null = FLASH,
	level = "xhigh",
	contextWindow?: number,
): StatuslineSource {
	const resolved = model === null ? undefined : model;
	return {
		model: resolved,
		thinkingLevel: level,
		getContextUsage: () =>
			percent === null ? undefined : { percent, ...(contextWindow === undefined ? {} : { contextWindow }) },
	};
}

function gitOf(
	branch: string | null,
	statuses: ReadonlyMap<string, string> = new Map(),
): StatuslineGitSource {
	return { getGitBranch: () => branch, getExtensionStatuses: () => statuses };
}

function stateOf(overrides: Partial<StatuslineState> = {}): StatuslineState {
	return { streaming: false, activeTools: new Map(), diffStat: undefined, tipIndex: 0, ...overrides };
}

describe("BRANCH_ICON", () => {
	it("pins the exact code point of the branch glyph", () => {
		// 近形字符很容易贴错，所以用转义把码位钉死，不依赖裸字形。
		assert.equal(BRANCH_ICON, "\u2325");
		assert.equal(BRANCH_ICON.codePointAt(0), 0x2325);
		assert.equal([...BRANCH_ICON].length, 1);
	});
});

describe("MODEL_ICON", () => {
	it("pins the exact code point of the model glyph", () => {
		// 同上：Ⓜ(U+24C2) / 🅜(U+1F15C) 与 🅼(U+1F17C) 近形，用转义钉死码位。
		assert.equal(MODEL_ICON, "\u{1f17c}");
		assert.equal(MODEL_ICON.codePointAt(0), 0x1f17c);
		assert.equal([...MODEL_ICON].length, 1);
	});

	it("is not an RGI emoji, which is what keeps it 1 column wide", () => {
		// pi-tui 的 graphemeWidth 先跑这条正则：命中 → 2 列；不命中 → 落到 eastAsianWidth，
		// U+1F17C 是 Ambiguous → 1 列。Ghostty 默认 unicode 宽度法同样按 1 列摆字，
		// 两边口径一致，`truncateToWidth` 的截断数学才成立。回归：换回 ⚡️ 这类 RGI emoji
		// 会让整行宽 1 列，而这条断言会先失败。
		const rgiEmojiRegex = /^\p{RGI_Emoji}$/v;
		assert.equal(rgiEmojiRegex.test(MODEL_ICON), false);
		// VS16 不改变结论（也不该加：Apple Color Emoji 里没有这个码位，加了只白占一个不可见码位）。
		assert.equal(rgiEmojiRegex.test(`${MODEL_ICON}\uFE0F`), false);
	});
});

describe("formatMainLine", () => {
	it("renders the documented line inside a repo", () => {
		assert.equal(
			formatMainLine(plain, sourceOf(0), gitOf("main"), stateOf({ diffStat: { added: 0, deleted: 0 } })),
			`${DOC} | \u2325 main (+0 -0)`,
		);
	});

	it("shows real diff counts", () => {
		assert.equal(
			formatMainLine(plain, sourceOf(), gitOf("main"), stateOf({ diffStat: { added: 12, deleted: 3 } })),
			`${DOC} | \u2325 main (+12 -3)`,
		);
	});

	it("shows zeros before the first git read lands", () => {
		assert.equal(formatMainLine(plain, sourceOf(), gitOf("main"), stateOf()), `${DOC} | \u2325 main (+0 -0)`);
	});

	it("shows a single no-git segment outside a repo", () => {
		assert.equal(
			formatMainLine(plain, sourceOf(), gitOf(null), stateOf({ diffStat: { added: 9, deleted: 9 } })),
			`${DOC} | \u2325 no git`,
		);
	});

	it("renders a detached head", () => {
		assert.ok(formatMainLine(plain, sourceOf(), gitOf("detached"), stateOf()).includes("\u2325 detached"));
	});

	it("appends thinking while streaming and the tool name instead once a tool runs", () => {
		assert.equal(
			formatMainLine(plain, sourceOf(), gitOf("main"), stateOf({ streaming: true })),
			`${DOC} | \u2325 main (+0 -0) | thinking`,
		);
		assert.equal(
			formatMainLine(
				plain,
				sourceOf(),
				gitOf("main"),
				stateOf({ streaming: true, activeTools: new Map([["bash", 1]]) }),
			),
			`${DOC} | \u2325 main (+0 -0) | bash`,
		);
	});

	it("annotates repeated and additional concurrent tools", () => {
		const twice = formatMainLine(plain, sourceOf(), gitOf("main"), stateOf({ activeTools: new Map([["read", 2]]) }));
		const several = formatMainLine(
			plain,
			sourceOf(),
			gitOf("main"),
			stateOf({ activeTools: new Map([["read", 1], ["bash", 1]]) }),
		);
		assert.ok(twice.endsWith("| read×2"), twice);
		assert.ok(several.endsWith("| read+1"), several);
	});

	it("questions the context when usage is unknown", () => {
		assert.equal(
			formatMainLine(plain, sourceOf(null, { id: "mystery" }), gitOf("main"), stateOf()),
			"\u{1f17c} mystery/xhigh | Ctx ? | \u2325 main (+0 -0)",
		);
	});

	it("survives a missing model", () => {
		assert.equal(
			formatMainLine(plain, sourceOf(null, null), gitOf(null), stateOf()),
			"\u{1f17c} no-model/xhigh | Ctx ? | \u2325 no git",
		);
	});

	it("appends the current thinking level to the model id", () => {
		for (const level of ["off", "low", "high", "max"]) {
			assert.ok(
				formatMainLine(plain, sourceOf(0, FLASH, level), gitOf("main"), stateOf()).startsWith(
					`\u{1f17c} qwen3.8-flash/${level} | `,
				),
				level,
			);
		}
	});

	it("drops the level suffix when it is empty or the getter throws", () => {
		assert.ok(
			formatMainLine(plain, sourceOf(0, FLASH, ""), gitOf("main"), stateOf()).startsWith(
				"\u{1f17c} qwen3.8-flash | ",
			),
		);
		const throwing: StatuslineSource = {
			model: FLASH,
			get thinkingLevel(): never {
				throw new Error("stale context");
			},
			getContextUsage: () => ({ percent: 0 }),
		};
		assert.ok(
			formatMainLine(plain, throwing, gitOf("main"), stateOf()).startsWith("\u{1f17c} qwen3.8-flash | "),
		);
	});

	it("appends the context window badge right after the thinking level", () => {
		assert.equal(
			formatMainLine(
				plain,
				sourceOf(0, FLASH, "xhigh", 1_048_576),
				gitOf("main"),
				stateOf({ diffStat: { added: 0, deleted: 0 } }),
			),
			`\u{1f17c} qwen3.8-flash/xhigh/1M | Ctx 0.0% | \u2325 main (+0 -0)`,
		);
	});

	it("keeps the badge when there is no thinking level", () => {
		assert.ok(
			formatMainLine(plain, sourceOf(0, FLASH, "", 1_048_576), gitOf("main"), stateOf()).startsWith(
				"\u{1f17c} qwen3.8-flash/1M | ",
			),
		);
	});

	it("omits the badge below one million tokens", () => {
		for (const contextWindow of [200_000, 128_000, 999_999, undefined]) {
			assert.ok(
				formatMainLine(plain, sourceOf(0, FLASH, "xhigh", contextWindow), gitOf("main"), stateOf()).startsWith(
					"\u{1f17c} qwen3.8-flash/xhigh | ",
				),
				String(contextWindow),
			);
		}
	});

	it("paints the badge like the thinking level", () => {
		assert.ok(
			formatMainLine(painted, sourceOf(0, FLASH, "xhigh", 1_048_576), gitOf("main"), stateOf()).startsWith(
				"dim(\u{1f17c}) accent(qwen3.8-flash)dim(/)mdCode(xhigh)dim(/)syntaxFunction(1M)dim( | )",
			),
		);
	});

	it("labels whole and fractional millions, and nothing below one million", () => {
		assert.equal(formatContextWindowBadge(1_048_576), "1M");
		assert.equal(formatContextWindowBadge(2_097_152), "2M");
		assert.equal(formatContextWindowBadge(1_500_000), "1.5M");
		assert.equal(formatContextWindowBadge(999_999), undefined);
		assert.equal(formatContextWindowBadge(0), undefined);
		assert.equal(formatContextWindowBadge(undefined), undefined);
	});

	it("treats throwing context getters as unknown", () => {
		const stale: StatuslineSource = {
			get model(): never {
				throw new Error("stale context");
			},
			get thinkingLevel(): never {
				throw new Error("stale context");
			},
			getContextUsage(): never {
				throw new Error("stale context");
			},
		};
		assert.equal(formatMainLine(plain, stale, gitOf("main"), stateOf()), "\u{1f17c} no-model | Ctx ? | \u2325 main (+0 -0)");
	});

	it("paints labels and separators dim, model / branch / percent by role", () => {
		assert.equal(
			formatMainLine(painted, sourceOf(0), gitOf("main"), stateOf({ diffStat: { added: 1, deleted: 2 } })),
			"dim(\u{1f17c}) accent(qwen3.8-flash)dim(/)mdCode(xhigh)dim( | )dim(Ctx) success(0.0%)dim( | )" +
				"dim(\u2325) accent(main) dim(()success(+1)dim( )error(-2)dim())",
		);
	});

	it("shifts the context colour at 70% and 90%", () => {
		const colored = (percent: number | null) => formatMainLine(painted, sourceOf(percent), gitOf("main"), stateOf());
		assert.ok(colored(69.9).includes("success(69.9%)"));
		assert.ok(colored(70).includes("warning(70.0%)"));
		assert.ok(colored(95.4).includes("error(95.4%)"));
		assert.ok(colored(null).includes("dim(?)"));
	});

	// 压缩后、下一条响应到达前：pi 的 `getContextUsage()` 返回 `percent: null`（它明说那时候
	// token 数不可信），statusline 靠本地估算补位 —— 否则每次 `/compact` 都会挂一段 `?`。
	// 实测那段窗口的中位 72s、p90 464s、最长 9.2 小时（见 context-estimate.ts 文件头）。
	describe("estimates the context while pi reports it unknown", () => {
		function sourceWith(
			usage: { percent: number | null; contextWindow?: number } | undefined,
			estimate: { tokens: number; contextWindow: number } | undefined,
		): StatuslineSource {
			return {
				model: FLASH,
				thinkingLevel: "xhigh",
				getContextUsage: () => usage,
				getEstimatedContextUsage: () => estimate,
			};
		}

		it("shows the estimate with a `~` marker instead of `?`", () => {
			assert.equal(
				formatMainLine(
					plain,
					sourceWith({ percent: null, contextWindow: 1_000_000 }, { tokens: 420_000, contextWindow: 1_000_000 }),
					gitOf("main"),
					stateOf(),
				),
				"\u{1f17c} qwen3.8-flash/xhigh/1M | Ctx ~42.0% | \u2325 main (+0 -0)",
			);
		});

		it("keeps the estimate's `~` even in the warning / error bands", () => {
			const colored = (tokens: number) =>
				formatMainLine(
					painted,
					sourceWith({ percent: null, contextWindow: 100 }, { tokens, contextWindow: 100 }),
					gitOf("main"),
					stateOf(),
				);
			assert.ok(colored(50).includes("success(~50.0%)"));
			assert.ok(colored(75).includes("warning(~75.0%)"));
			assert.ok(colored(99).includes("error(~99.0%)"));
		});

		it("prefers pi's own number whenever it has one", () => {
			// 估算值在也能拿到时**绝不**参与（带 `~` 的读数只在 pi 自己放弃时出现）
			assert.ok(
				formatMainLine(
					plain,
					sourceWith({ percent: 12.5, contextWindow: 1_000_000 }, { tokens: 900_000, contextWindow: 1_000_000 }),
					gitOf("main"),
					stateOf(),
				).includes("Ctx 12.5%"),
			);
		});

		it("falls back to `?` when there is nothing to estimate from", () => {
			const cases: StatuslineSource[] = [
				// 没有估算口（未接线 / 老 pi / print 模式）
				sourceWith({ percent: null, contextWindow: 1_000_000 }, undefined),
				// 有估算但没有分母
				sourceWith({ percent: null }, { tokens: 420_000, contextWindow: 0 }),
				// 估算口抛错
				{
					model: FLASH,
					getContextUsage: () => ({ percent: null }),
					getEstimatedContextUsage: () => {
						throw new Error("projection unavailable");
					},
				},
			];
			for (const source of cases) assert.ok(formatMainLine(plain, source, gitOf("main"), stateOf()).includes("Ctx ?"));
		});

		it("keeps the context-window badge from pi's usage, not the estimate", () => {
			// 分母必须与 `Ctx x%` 同一个窗口：估算侧只给 tokens，徽标仍取 pi 报的那个
			assert.ok(
				formatMainLine(
					plain,
					sourceWith({ percent: null }, { tokens: 420_000, contextWindow: 128_000 }),
					gitOf("main"),
					stateOf(),
				).startsWith("\u{1f17c} qwen3.8-flash/xhigh | Ctx ~328.1%"),
			);
		});
	});

	it("paints the state segment warning and nothing when idle", () => {
		assert.ok(
			formatMainLine(painted, sourceOf(), gitOf("main"), stateOf({ streaming: true })).endsWith("dim( | )warning(thinking)"),
		);
		assert.ok(
			formatMainLine(
				painted,
				sourceOf(),
				gitOf("main"),
				stateOf({ activeTools: new Map([["bash", 1]]) }),
			).endsWith("dim( | )warning(bash)"),
		);
		assert.equal(formatMainLine(painted, sourceOf(), gitOf("main"), stateOf()).includes("thinking"), false);
	});

	// 用户 2026-10-04：口播流程进行中，在「thinking 和 bash 等字样显示的位置」显示 reporting。
	describe("reporting (语音播报)", () => {
		const reporting = (value = REPORTING_LABEL) => new Map([[REPORTING_STATUS_KEY, value]]);

		it("shows reporting in the state segment while the voice pipeline runs", () => {
			assert.equal(
				formatMainLine(plain, sourceOf(), gitOf("main", reporting()), stateOf()),
				`${DOC} | \u2325 main (+0 -0) | ${REPORTING_LABEL}`,
			);
		});

		it("is gone once the voice extension clears it", () => {
			assert.equal(
				formatMainLine(plain, sourceOf(), gitOf("main"), stateOf({ streaming: true })),
				`${DOC} | \u2325 main (+0 -0) | thinking`,
			);
		});

		it("outranks the tool name and thinking, because the summary runs before the turn settles", () => {
			// 摘要是在结论那一条 turn_end 之后、`agent_settled` 之前跑的 —— 那段时间 streaming 仍为真，
			// 还会带着末轮工具的状态；排后面就会被 thinking / 工具名盖掉，而那正是最需要解释的窗口。
			assert.ok(
				formatMainLine(
					plain,
					sourceOf(),
					gitOf("main", reporting()),
					stateOf({ streaming: true, activeTools: new Map([["bash", 1]]) }),
				).endsWith(`| ${REPORTING_LABEL}`),
			);
		});

		it("paints it with the same warning slot as the other state words", () => {
			assert.ok(
				formatMainLine(painted, sourceOf(), gitOf("main", reporting()), stateOf()).endsWith(
					`warning(${REPORTING_LABEL})`,
				),
			);
		});

		it("does not render on the second line as well", () => {
			const statuses = new Map([
				[REPORTING_STATUS_KEY, REPORTING_LABEL],
				["cwd", " 📁 /tmp/repo"],
			]);
			const lines = composeFooterLines(
				plain,
				sourceOf(),
				gitOf("main", statuses),
				stateOf(),
				200,
				(text) => text,
				measure,
			);
			assert.ok(lines[0]?.endsWith(`| ${REPORTING_LABEL}`), lines[0]);
			assert.equal(lines[1]?.includes(REPORTING_LABEL), false, `第二行不该重复：${lines[1]}`);
			assert.ok(lines[1]?.includes("/tmp/repo"), lines[1]);
		});
	});
});

describe("STATUS_PRIORITY", () => {
	it("pins the exact status keys it reorders", () => {
		assert.deepEqual([...STATUS_PRIORITY], ["plan-mode"]);
	});

	it("matches the plan-mode extension's own status key", () => {
		// 漂移会让「模式指示排行首」静默失效（排序不命中就当成普通 key）。
		assert.equal(PLAN_MODE_STATUS_KEY, STATUS_PRIORITY[0]);
	});
});

describe("formatExtensionStatuses", () => {
	it("joins statuses set by other extensions", () => {
		const statuses = new Map([
			["cwd", " 📁 /Users/example/litellm-any"],
			["rewind", "◆ 3 checkpoints"],
		]);
		assert.equal(
			formatExtensionStatuses(plain, gitOf("main", statuses)),
			"📁 /Users/example/litellm-any | ◆ 3 checkpoints",
		);
	});

	it("keeps pre-coloured status text verbatim and uses the cwd path color for plain text", () => {
		const esc = String.fromCharCode(27);
		const coloured = `${esc}[2m` + "◆ " + "checkpoints" + `${esc}[0m`;
		const statuses = new Map([
			["rewind", coloured],
			["cwd", " 📁 /tmp/repo"],
		]);
		const rendered = formatExtensionStatuses(painted, gitOf("main", statuses));
		assert.ok(rendered.startsWith(coloured + "dim( | )"), rendered);
		assert.ok(rendered.endsWith("muted(📁) syntaxString(/tmp/repo)"), rendered);
	});

	it("paints only the cwd path with syntaxString and keeps its icon muted", () => {
		const rendered = formatExtensionStatuses(
			painted,
			gitOf("main", new Map([["cwd", " 📁 /Users/example/ttt/a"]])),
			{ home: "/Users/example" },
		);
		assert.equal(rendered, "muted(📁) syntaxString(~/ttt/a)");

		const withoutIcon = formatExtensionStatuses(
			painted,
			gitOf("main", new Map([["cwd", " /tmp/my repo"]])),
		);
		assert.equal(withoutIcon, "syntaxString(/tmp/my repo)");
	});

	it("skips blank values and reserved statusline / reporting / prompt / stats keys", () => {
		const statuses = new Map([
			["statusline", "stale"],
			["retry", "   "],
			[REPORTING_STATUS_KEY, REPORTING_LABEL],
			[PROMPT_STATUS_KEY, "must stay in the dedicated third line"],
			[WORKING_STATS_STATUS_KEY, "24m 21s · ↓ 13744 tokens"],
			["cwd", " 📁 /tmp/repo"],
		]);
		assert.equal(formatExtensionStatuses(plain, gitOf("main", statuses)), "📁 /tmp/repo");
		assert.equal(formatExtensionStatuses(plain, gitOf("main", new Map())), "");
	});

	it("caps the status line at five entries", () => {
		const statuses = new Map(
			Array.from({ length: 7 }, (_, i): [string, string] => [`k${i}`, `v${i}`]),
		);
		const rendered = formatExtensionStatuses(plain, gitOf("main", statuses));
		assert.equal(rendered.split(" | ").length, 5);
		assert.ok(rendered.endsWith("v4") && !rendered.includes("v5"), rendered);
	});

	it("puts the mode indicator first, regardless of registration order", () => {
		// 注册顺序是 cwd → rewind → plan-mode（加载目录字母序），但模式指示要靠前：
		// 它跟着会变长的路径 / 计数，而第二行超长只截断不折行，放尾部会被挤掉。
		const statuses = new Map([
			["cwd", " 📁 /Users/example/litellm-any"],
			["rewind", "◆ 3 checkpoints"],
			["plan-mode", "⏵ bypass"],
		]);
		assert.equal(
			formatExtensionStatuses(plain, gitOf("main", statuses)),
			"⏵ bypass | 📁 /Users/example/litellm-any | ◆ 3 checkpoints",
		);
	});

	it("keeps the mode indicator first even when it was registered last", () => {
		const statuses = new Map([
			["cwd", " 📁 /tmp/repo"],
			["plan-mode", "⏸ plan"],
		]);
		assert.equal(formatExtensionStatuses(plain, gitOf("main", statuses)), "⏸ plan | 📁 /tmp/repo");
	});

	it("priority ordering keeps non-priority keys in registration order", () => {
		const statuses = new Map([
			["zebra", "Z"],
			["plan-mode", "⏵ bypass"],
			["alpha", "A"],
		]);
		assert.equal(formatExtensionStatuses(plain, gitOf("main", statuses)), "⏵ bypass | Z | A");
	});

	it("a long cwd no longer pushes the mode indicator out of the five-item budget", () => {
		// 回归：老实现里 plan-mode 排第三，一旦前面两项再加上别人就容易被截掉。
		const statuses = new Map([
			["cwd", " 📁 /very/long/path/that/goes/on"] as [string, string],
			["rewind", "◆ 3 checkpoints"] as [string, string],
			["a", "A"] as [string, string],
			["b", "B"] as [string, string],
			["c", "C"] as [string, string],
			["plan-mode", "⏸ plan"] as [string, string],
		]);
		const rendered = formatExtensionStatuses(plain, gitOf("main", statuses));
		assert.ok(rendered.startsWith("⏸ plan | "), rendered);
		assert.equal(rendered.split(" | ").length, 5, "仍然限 5 条");
	});
});

describe("composeFooterLines", () => {
	function recorder() {
		const calls: Array<{ text: string; width: number; ellipsis: string }> = [];
		const truncate = (text: string, max: number, ellipsis: string) => {
			calls.push({ text, width: max, ellipsis });
			return [...text].length > max ? `${[...text].slice(0, max - 1).join("")}${ellipsis}` : text;
		};
		return { calls, truncate };
	}

	it("keeps the first two lines on one-space indent and pins the tree prefix on the third", () => {
		const { truncate } = recorder();
		assert.equal(CONTEXT_TREE_PREFIX, "   └ ", "第三行固定三格缩进 + 树枝符号");
		const statuses = new Map([["cwd", " 📁 /tmp/repo"]]);
		const lines = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main", statuses),
			stateOf(),
			200,
			truncate,
			measure,
		);
		assert.equal(lines.length, 3);
		for (const line of lines.slice(0, 2)) {
			assert.ok(line.startsWith(" "), JSON.stringify(line));
			assert.ok(!line.startsWith("  "), JSON.stringify(line));
		}
		assert.ok(lines[2]?.startsWith(`${CONTEXT_TREE_PREFIX}${TIP_LABEL} `), lines[2]);
		for (const line of lines) assert.equal(line.includes("\n"), false);
		assert.ok(lines[0]?.includes(`${DOC} | \u2325 main (+0 -0)`), lines[0]);
		assert.equal(lines[1], " 📁 /tmp/repo");
	});

	it("keeps the context line when no other extension set a status", () => {
		const lines = composeFooterLines(plain, sourceOf(), gitOf("main"), stateOf(), 200, (t) => t, measure);
		assert.equal(lines.length, 2);
		assert.ok(lines[1]?.startsWith(`${CONTEXT_TREE_PREFIX}${TIP_LABEL} `), lines[1]);
	});

	it("truncates an over-long line and leaves a short one intact", () => {
		// 不在 git 仓库（没有计数可钉）：超宽时走压缩阶梯，百分比受保护、模型段从尾部截断。
		const { calls, truncate } = recorder();
		const lines = composeFooterLines(
			plain,
			sourceOf(),
			gitOf(null, new Map([["cwd", " 📁 /tmp/repo"]])),
			stateOf(),
			20,
			truncate,
			measure,
		);
		assert.equal(calls[0]?.ellipsis, ELLIPSIS);
		assert.equal([...(lines[0] ?? "")].length, 20, lines[0]);
		assert.ok(lines[0]?.endsWith("0.0%"), `百分比受保护、落在行尾：${lines[0]}`);
		assert.equal(lines[0]?.includes("\n"), false);
		assert.equal(lines[1], " 📁 /tmp/repo");
	});

	it("renders nothing for a non-positive width", () => {
		assert.deepEqual(
			composeFooterLines(plain, sourceOf(), gitOf("main"), stateOf(), 0, (t) => t, measure),
			[],
		);
	});
});

describe("composeFooterLines — Prompt/Tip third line", () => {
	const WORKING_STATS = "24m 21s · ↓ 13744 tokens";
	const WORKING_STATS_WITH_TOKEN_ICON = `${WORKING_TOKEN_ICON} ${WORKING_STATS}`;
	const PAINTED_TREE_PREFIX = CONTEXT_TREE_PREFIX.replace("└", "dim(└)");
	const measurePainted = (text: string) =>
		measure(text.replace(/\w+\(/g, "").replace(/\)/g, ""));
	const truncatePainted = (text: string, width: number, ellipsis: string) =>
		measurePainted(text) <= width ? text : truncateByCodePoint(text, width, ellipsis);

	it("shows the published prompt as-is while a task is running, without an extra ellipsis", () => {
		const content = `${PROMPT_LABEL} Fix the statusline tests`;
		const lines = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main", new Map([[PROMPT_STATUS_KEY, "Fix the statusline tests"]])),
			stateOf({ streaming: true }),
			120,
			truncateByCodePoint,
			measure,
		);
		const line = lines.at(-1) ?? "";
		assert.ok(line.startsWith(CONTEXT_TREE_PREFIX), line);
		assert.ok(line.endsWith(content), line);
		assert.equal(measure(line), 120, "Prompt 初始靠右，末尾不再额外留两列空白");
		assert.equal(line, line.trimEnd(), "不能在 Prompt 后面补行尾空格");
	});

	it("does not append blank columns after Prompt", () => {
		// 宽字符挤不进最后一个预算列时，截断结果会短于一整行；行尾不能补空格凑满宽度。
		const width = 40;
		const measureWide = (text: string) => [...text].reduce((sum, ch) => sum + (ch.codePointAt(0)! > 0x2e80 ? 2 : 1), 0);
		const truncateWide = (text: string, max: number, ellipsis: string) => {
			let out = "";
			let used = 0;
			for (const ch of [...text]) {
				const w = ch.codePointAt(0)! > 0x2e80 ? 2 : 1;
				if (used + w > max) break;
				out += ch;
				used += w;
			}
			return used === max ? out : `${[...out].slice(0, Math.max(0, [...out].length - 1)).join("")}${ellipsis}`;
		};
		const line =
			composeFooterLines(
				plain,
				sourceOf(),
				gitOf("main", new Map([[PROMPT_STATUS_KEY, "汉汉汉汉汉汉"], [WORKING_STATS_STATUS_KEY, WORKING_STATS]])),
				stateOf({ streaming: true }),
				width,
				truncateWide,
				measureWide,
			).at(-1) ?? "";
		assert.equal(line, line.trimEnd(), line);
		assert.ok(measureWide(line) <= width, `不得超过行宽：${line}`);
	});

	it("re-anchors Prompt to the right edge when the text is replaced by a shorter summary", () => {
		const statuses = new Map([[PROMPT_STATUS_KEY, "a".repeat(60)]]);
		const state = stateOf({ streaming: true });
		const render = () =>
			composeFooterLines(
				plain,
				sourceOf(),
				gitOf("main", statuses),
				state,
				120,
				truncateByCodePoint,
				measure,
			).at(-1) ?? "";
		render();
		// 首帧是原始长提示词（被半屏上限截断），锚点落在屏幕中间；异步摘要短得多，
		// 到达后应重新贴齐右边界，而不是沿用旧锚点留下整段空白。
		statuses.set(PROMPT_STATUS_KEY, "Fix the statusline tests");
		const line = render();
		assert.equal(measure(line), 120, line);
		assert.ok(line.endsWith(`${PROMPT_LABEL} Fix the statusline tests`), line);
	});

	it("puts working stats on the left and Prompt on the right of the same row", () => {
		const prompt = "Fix the statusline tests";
		const statuses = new Map([
			[PROMPT_STATUS_KEY, prompt],
			[WORKING_STATS_STATUS_KEY, WORKING_STATS],
		]);
		const line =
			composeFooterLines(
				plain,
				sourceOf(),
				gitOf("main", statuses),
				stateOf({ streaming: true }),
				120,
				truncateByCodePoint,
				measure,
			).at(-1) ?? "";
		assert.ok(line.startsWith(`${CONTEXT_TREE_PREFIX}${WORKING_STATS_WITH_TOKEN_ICON}`), line);
		assert.ok(line.endsWith(`${PROMPT_LABEL} ${prompt}`), line);
		assert.equal(measure(line), 120, "Prompt 首次出现时仍靠右，但不再额外保留右侧空白");
		assert.ok(
			line.indexOf(PROMPT_LABEL) > measure(CONTEXT_TREE_PREFIX + WORKING_STATS_WITH_TOKEN_ICON),
			"两者之间至少留一格",
		);

		const paintedLine =
			composeFooterLines(
				painted,
				sourceOf(),
				gitOf("main", statuses),
				stateOf({ streaming: true }),
				160,
				truncatePainted,
				measurePainted,
			).at(-1) ?? "";
		assert.ok(
			paintedLine.startsWith(`${PAINTED_TREE_PREFIX}muted(${WORKING_STATS_WITH_TOKEN_ICON})`),
			paintedLine,
		);
		assert.ok(paintedLine.endsWith(`accent(${PROMPT_LABEL}) dim(${prompt})`), paintedLine);
	});

	it("shows the timer icon for time-only stats and switches to the token icon when tokens stream", () => {
		assert.equal(WORKING_TIME_ICON, "\u25f4");
		assert.equal(WORKING_TOKEN_ICON, "\u03df");

		const timeOnly = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main", new Map([[WORKING_STATS_STATUS_KEY, "2m 18s"]])),
			stateOf({ streaming: true }),
			60,
			truncateByCodePoint,
			measure,
		).at(-1) ?? "";
		assert.ok(timeOnly.startsWith(`${CONTEXT_TREE_PREFIX}${WORKING_TIME_ICON} 2m 18s`), timeOnly);
		assert.equal(timeOnly.includes(WORKING_TOKEN_ICON), false, timeOnly);

		const withTokens = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main", new Map([[WORKING_STATS_STATUS_KEY, WORKING_STATS]])),
			stateOf({ streaming: true }),
			120,
			truncateByCodePoint,
			measure,
		).at(-1) ?? "";
		assert.ok(
			withTokens.startsWith(`${CONTEXT_TREE_PREFIX}${WORKING_STATS_WITH_TOKEN_ICON}`),
			withTokens,
		);
		assert.equal(withTokens.includes(WORKING_TIME_ICON), false, withTokens);
	});

	it("keeps Prompt anchored as stats change, and only moves it right when stats actually collide", () => {
		const prompt = "abcdefghijklmnopqrstuvwxyz0123456789";
		const statuses = new Map([
			[PROMPT_STATUS_KEY, prompt],
			[WORKING_STATS_STATUS_KEY, "1m 48s"],
		]);
		const state = stateOf({ streaming: true });
		const render = () =>
			composeFooterLines(
				plain,
				sourceOf(),
				gitOf("main", statuses),
				state,
				66,
				truncateByCodePoint,
				measure,
			).at(-1) ?? "";

		const initial = render();
		const initialStart = initial.indexOf(PROMPT_LABEL);
		assert.ok(initialStart > 0, initial);

		// 读数增长但还没撞上 Prompt：位置不动。
		statuses.set(WORKING_STATS_STATUS_KEY, "1m 49s · ↓ 3 tokens");
		const beforeCollision = render();
		assert.equal(beforeCollision.indexOf(PROMPT_LABEL), initialStart, beforeCollision);

		// 真撞上后才右移，并且只移到“读数 + 一格空隙”为止。
		statuses.set(WORKING_STATS_STATUS_KEY, WORKING_STATS);
		const collided = render();
		const leftWidth = measure(`${CONTEXT_TREE_PREFIX}${WORKING_STATS_WITH_TOKEN_ICON}`);
		assert.equal(collided.indexOf(PROMPT_LABEL), leftWidth + 1, collided);
		const movedStart = collided.indexOf(PROMPT_LABEL);
		assert.ok(movedStart > initialStart);

		// 读数变短后不回跳，Prompt 仍钉在撞上后的位置；同一帧（文字不变）位置保持。
		statuses.set(WORKING_STATS_STATUS_KEY, "1m 49s");
		const shortened = render();
		assert.equal(shortened.indexOf(PROMPT_LABEL), movedStart, shortened);

		// 读数再长一列、重新撞上已经粘住的起点，才再右移一列。
		statuses.set(WORKING_STATS_STATUS_KEY, "24m 21s · ↓ 137440 tokens");
		const grewAgain = render();
		assert.ok(
			grewAgain.indexOf(PROMPT_LABEL) > movedStart,
			`读数再次挤压时才继续右移：${grewAgain}`,
		);
	});

	it("keeps stats left-aligned and drops Prompt when the row is too narrow", () => {
		const line =
			composeFooterLines(
				plain,
				sourceOf(),
				gitOf("main", new Map([
					[PROMPT_STATUS_KEY, "Fix the statusline tests"],
					[WORKING_STATS_STATUS_KEY, WORKING_STATS],
				])),
				stateOf({ streaming: true }),
				34,
				truncateByCodePoint,
				measure,
			).at(-1) ?? "";
		assert.equal(line, `${CONTEXT_TREE_PREFIX}${WORKING_STATS_WITH_TOKEN_ICON}`);
		assert.equal(line.includes(PROMPT_LABEL), false);
		assert.ok(measure(line) <= 34);
	});

	it("truncates stats to one row when even stats alone does not fit", () => {
		const line =
			composeFooterLines(
				plain,
				sourceOf(),
				gitOf("main", new Map([[WORKING_STATS_STATUS_KEY, WORKING_STATS]])),
				stateOf({ streaming: true }),
				20,
				truncateByCodePoint,
				measure,
			).at(-1) ?? "";
		assert.equal(measure(line), 20, line);
		assert.ok(line.startsWith(CONTEXT_TREE_PREFIX), line);
		assert.ok(line.endsWith(ELLIPSIS), line);
		assert.equal(line.includes(PROMPT_LABEL), false);
	});

	it("paints the Prompt label with accent and keeps the body dim", () => {
		const lines = composeFooterLines(
			painted,
			sourceOf(),
			gitOf("main", new Map([[PROMPT_STATUS_KEY, "Fix the statusline tests"]])),
			stateOf({ streaming: true }),
			120,
			truncatePainted,
			measurePainted,
		);
		const line = lines.at(-1) ?? "";
		assert.ok(
			line.endsWith(`accent(${PROMPT_LABEL}) dim(Fix the statusline tests)`),
			line,
		);
	});

	it("shows an ellipsis placeholder when a running task has no prompt yet", () => {
		const lines = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main"),
			stateOf({ streaming: true }),
			120,
			truncateByCodePoint,
			measure,
		);
		const content = `${PROMPT_LABEL} ${ELLIPSIS}`;
		const line = lines.at(-1) ?? "";
		assert.ok(line.startsWith(CONTEXT_TREE_PREFIX), line);
		assert.ok(line.endsWith(content), line);
		assert.equal(measure(line), 120);
	});

	it("uses a Tip while idle and ignores a stale prompt status", () => {
		const lines = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main", new Map([[PROMPT_STATUS_KEY, "stale task"]])),
			stateOf({ streaming: false, tipIndex: 1 }),
			200,
			truncateByCodePoint,
			measure,
		);
		assert.equal(lines.at(-1), `${CONTEXT_TREE_PREFIX}${TIP_LABEL} ${STATUS_TIPS[1]}`);
		assert.ok(lines.at(-1)?.startsWith(CONTEXT_TREE_PREFIX), "Tip 保持树形层级缩进");
	});

	it("paints the Tip label with accent and keeps the body dim", () => {
		const lines = composeFooterLines(
			painted,
			sourceOf(),
			gitOf("main"),
			stateOf({ streaming: false, tipIndex: 0 }),
			200,
			truncateByCodePoint,
			measure,
		);
		const line = lines.at(-1) ?? "";
		assert.ok(
			line.startsWith(`${PAINTED_TREE_PREFIX}accent(${TIP_LABEL}) dim(${STATUS_TIPS[0]})`),
			line,
		);
	});

	it("keeps the prompt body under the old half-screen cap and truncates it with one ellipsis", () => {
		const lines = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main", new Map([[PROMPT_STATUS_KEY, "abcdefghijklmnopqrstuvwxyz0123456789"]])),
			stateOf({ streaming: true }),
			40,
			truncateByCodePoint,
			measure,
		);
		const line = lines.at(-1) ?? "";
		assert.ok(line.startsWith(CONTEXT_TREE_PREFIX), line);
		const promptStart = line.indexOf(PROMPT_LABEL);
		assert.ok(promptStart > 0, line);
		const content = line.slice(promptStart);
		assert.ok(content.startsWith(`${PROMPT_LABEL} `), line);
		assert.equal(measure(line), 40, "右对齐到行尾，但不再额外留两列空白");
		assert.ok(line.endsWith(ELLIPSIS), line);
		assert.equal(line.endsWith(`……`), false, "截断产生的省略号不能叠成两个");
		const body = content.slice(`${PROMPT_LABEL} `.length);
		assert.ok(measure(body) <= 20, `正文应受半屏上限约束：${line}`);
	});

	it("passes short prompt text through unchanged, including a source trailing ellipsis", () => {
		for (const [prompt, expected] of [
			["short", "short"],
			[`short${ELLIPSIS}`, `short${ELLIPSIS}`],
			[`short${ELLIPSIS}${ELLIPSIS}`, `short${ELLIPSIS}${ELLIPSIS}`],
		] as const) {
			const line =
				composeFooterLines(
					plain,
					sourceOf(),
					gitOf("main", new Map([[PROMPT_STATUS_KEY, prompt]])),
					stateOf({ streaming: true }),
					80,
					truncateByCodePoint,
					measure,
				).at(-1) ?? "";
			assert.ok(line.endsWith(`${PROMPT_LABEL} ${expected}`), `${JSON.stringify(prompt)} => ${line}`);
		}
	});

	it("truncates a long Tip to one terminal row", () => {
		const lines = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main"),
			stateOf(),
			18,
			truncateByCodePoint,
			measure,
		);
		const line = lines.at(-1) ?? "";
		assert.equal(measure(line), 18, line);
		assert.ok(line.startsWith(`${CONTEXT_TREE_PREFIX}${TIP_LABEL} `), "Tip 应保持树形左对齐");
		assert.ok(line.endsWith(ELLIPSIS), line);
		assert.equal(line.includes("\n"), false);
	});
});

describe("composeFooterLines — background-task dock inline (用户 2026-12-05 定)", () => {
	const DOCK = "⚙ bg_1 running 12s · npm run test --silent";

	function lines(statuses: Map<string, string>, width = 200, home?: string) {
		return composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main", statuses),
			stateOf(),
			width,
			(t) => t,
			measure,
			home,
		);
	}

	it("把 dock 接在第二行尾部，而不是独占最后一行", () => {
		const rendered = lines(
			new Map([
				["cwd", " 📁 /tmp/repo"],
				[BACKGROUND_DOCK_STATUS_KEY, DOCK],
			]),
		);
		assert.equal(rendered.length, 3, "dock 仍在第二行，第三行留给 Prompt/Tip");
		assert.equal(rendered[1], ` 📁 /tmp/repo${DOCK_SEPARATOR}${DOCK}`);
		assert.ok(rendered[2]?.startsWith(`${CONTEXT_TREE_PREFIX}${TIP_LABEL} `));
	});

	it("段间用竖线，不是圆点（用户 2026-12-13 定）", () => {
		// 锁住**字形**而不是只引常量：值被改回去而测试跟着变时，这条会红。
		assert.equal(DOCK_SEPARATOR, " | ");
		const rendered = lines(
			new Map([
				["cwd", " 📁 ~/jayli/litellm-any"],
				[BACKGROUND_DOCK_STATUS_KEY, DOCK],
			]),
		);
		assert.equal(rendered[1], " 📁 ~/jayli/litellm-any | ⚙ bg_1 running 12s · npm run test --silent");
		// dock **内部**的那个圆点不动（id / 状态 / 时长与命令是一个整体）。
		assert.ok(rendered[1]!.includes("12s \u00b7 npm run test"), rendered[1]);
	});

	it("dock 前的分隔符与段间同色槽 dim，不是终端默认前景（用户 2026-12-23 定）", () => {
		// 只换字形不改着色时这条会红：裸 ` | ` 落在终端默认前景（白），比左边的段更抢眼。
		const rendered = composeFooterLines(
			painted,
			sourceOf(),
			gitOf(
				"main",
				new Map([
					["cwd", " 📁 /tmp/repo"],
					[BACKGROUND_DOCK_STATUS_KEY, DOCK],
				]),
			),
			stateOf(),
			200,
			(t) => t,
			measure,
		);
		assert.equal(rendered[1], ` muted(📁) syntaxString(/tmp/repo)dim( | )${DOCK}`);
	});

	it("dock 接在 cwd / checkpoints 之后，一直算是行尾那半", () => {
		const rendered = lines(
			new Map([
				["cwd", " 📁 /Users/example/ttt/a"],
				["rewind", "◆ 3 checkpoints"],
				[BACKGROUND_DOCK_STATUS_KEY, DOCK],
			]),
			200,
			"/Users/example",
		);
		// 有 dock 时 checkpoints 让位（见下一条），cwd 仍缩成 `~/ ttt/a`。
		assert.equal(rendered[1], ` 📁 ~/ttt/a${DOCK_SEPARATOR}${DOCK}`);
	});

	describe("有后台任务时 ◆ N checkpoints 与 connect 的 link 标记一起让位", () => {
		it("dock 在时隐藏 checkpoints，其余 status 照常", () => {
			const withDock = lines(
				new Map([
					["plan-mode", "⏵ bypass"],
					["cwd", " 📁 /tmp/repo"],
					["rewind", "◆ 3 checkpoints"],
					[BACKGROUND_DOCK_STATUS_KEY, DOCK],
				]),
			);
			assert.ok(!withDock[1]!.includes("checkpoints"), withDock[1]);
			assert.equal(withDock[1], ` ⏵ bypass | 📁 /tmp/repo${DOCK_SEPARATOR}${DOCK}`);
		});

		it("没有 dock 时 checkpoints 照旧显示", () => {
			const rendered = lines(
				new Map([
					["cwd", " 📁 /tmp/repo"],
					["rewind", "◆ 3 checkpoints"],
				]),
			);
			assert.equal(rendered[1], " 📁 /tmp/repo | ◆ 3 checkpoints");
		});

		it("空 dock 不当成 dock，checkpoints 仍在", () => {
			const rendered = lines(
				new Map([
					["rewind", "◆ 3 checkpoints"],
					[BACKGROUND_DOCK_STATUS_KEY, "   "],
				]),
			);
			assert.equal(rendered[1], " ◆ 3 checkpoints");
		});

		it("键名必须与 rewind 发布侧一致", () => {
			assert.equal(REWIND_STATUS_KEY, "rewind");
			assert.notEqual(REWIND_STATUS_KEY, BACKGROUND_DOCK_STATUS_KEY);
		});

		it("dock 在时 link 标记也不显示，模式与 cwd 照常（用户 2026-12-23 定）", () => {
			const withDock = lines(
				new Map([
					["plan-mode", "⏵ bypass"],
					["cwd", " 📁 /tmp/repo"],
					[REWIND_STATUS_KEY, "◆ 3 checkpoints"],
					[CONNECT_STATUS_KEY, "→ peer-2"],
					[BACKGROUND_DOCK_STATUS_KEY, DOCK],
				]),
			);
			assert.ok(!withDock[1]!.includes("→"), withDock[1]);
			assert.ok(!withDock[1]!.includes("checkpoints"), withDock[1]);
			assert.equal(withDock[1], ` ⏵ bypass | 📁 /tmp/repo${DOCK_SEPARATOR}${DOCK}`);
		});

		it("等回复的 link 标记（带 (waiting)）同样让位", () => {
			const withDock = lines(
				new Map([
					[CONNECT_STATUS_KEY, "→ peer-2 (waiting)"],
					[BACKGROUND_DOCK_STATUS_KEY, DOCK],
				]),
			);
			assert.equal(withDock[1], ` ${DOCK}`);
		});

		it("没有 dock 时 link 标记与 checkpoints 都照旧显示", () => {
			const rendered = lines(
				new Map([
					["cwd", " 📁 /tmp/repo"],
					[REWIND_STATUS_KEY, "◆ 3 checkpoints"],
					[CONNECT_STATUS_KEY, "→ peer-2"],
				]),
			);
			assert.equal(rendered[1], " 📁 /tmp/repo | ◆ 3 checkpoints | → peer-2");
		});

		it("空 dock 不当成 dock，link 标记仍在", () => {
			const rendered = lines(
				new Map([
					[CONNECT_STATUS_KEY, "→ peer-2"],
					[BACKGROUND_DOCK_STATUS_KEY, "   "],
				]),
			);
			assert.equal(rendered[1], " → peer-2");
		});

		it("键名必须与 connect 发布侧一致", () => {
			assert.equal(CONNECT_STATUS_KEY, "connect");
			assert.notEqual(CONNECT_STATUS_KEY, REWIND_STATUS_KEY);
			assert.notEqual(CONNECT_STATUS_KEY, BACKGROUND_DOCK_STATUS_KEY);
		});
	});

	it("dock 不再占 5 条 status 的预算，但也不再自占一行", () => {
		const statuses = new Map<string, string>([[BACKGROUND_DOCK_STATUS_KEY, DOCK]]);
		for (let i = 0; i < 6; i++) statuses.set(`k${i}`, `v${i}`);
		const rendered = lines(statuses);
		const joined = rendered[1]!;
		// 从**行尾**切掉 dock 再数头部：分隔符与段间那套同为 ` | `，从头部找
		// `indexOf(DOCK_SEPARATOR)` 会切在第一个段间隔上（2026-12-13 改竖线时暴露）。
		assert.ok(joined.endsWith(`${DOCK_SEPARATOR}${DOCK}`), joined);
		const head = joined.slice(0, joined.length - `${DOCK_SEPARATOR}${DOCK}`.length);
		assert.equal(head.split(" | ").length, 5, joined);
		assert.ok(head.endsWith("v4") && !head.includes("v5"), joined);
	});

	it("keeps pre-coloured dock text verbatim (the publisher paints its own segments)", () => {
		const esc = String.fromCharCode(27);
		const coloured = `${esc}[31m⚙ bg_1 exit=1${esc}[0m`;
		const rendered = composeFooterLines(
			painted,
			sourceOf(),
			gitOf("main", new Map([[BACKGROUND_DOCK_STATUS_KEY, coloured]])),
			stateOf(),
			200,
			(t) => t,
			measure,
		);
		assert.equal(rendered.length, 3, "主行 + 第二行（只有 dock）+ 固定 Tip 行");
		assert.equal(rendered[1], ` ${coloured}`, "不能再包一层 muted");
	});

	it("skips a blank dock value and emits no row for it", () => {
		const rendered = lines(
			new Map([
				["cwd", " 📁 /tmp/repo"],
				[BACKGROUND_DOCK_STATUS_KEY, "   "],
			]),
		);
		assert.equal(rendered.length, 3);
		assert.equal(rendered[1], " 📁 /tmp/repo");
	});

	it("leaves the footer exactly as before when no background task exists", () => {
		const rendered = lines(new Map([["cwd", " 📁 /tmp/repo"]]));
		assert.deepEqual(rendered, [
			` ${DOC} | ⌥ main (+0 -0)`,
			" 📁 /tmp/repo",
			`${CONTEXT_TREE_PREFIX}${TIP_LABEL} ${STATUS_TIPS[0]}`,
		]);
	});

	it("超宽时只截行尾（命令），dock 的 id / 状态 / 时长永远看得见", () => {
		// 真截断（与 index.ts 注入的 pi-tui `truncateToWidth` 同口径：按可见列数）。
		const truncate = (text: string, max: number, ellipsis: string) =>
			[...text].length > max ? `${[...text].slice(0, max - 1).join("")}${ellipsis}` : text;
		const rendered = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main", new Map([[BACKGROUND_DOCK_STATUS_KEY, DOCK]])),
			stateOf(),
			30,
			truncate,
			measure,
		);
		assert.equal(rendered.length, 3);
		const row = rendered[1]!;
		assert.equal([...row].length, 30, row);
		assert.ok(row.endsWith(ELLIPSIS), row);
		assert.ok(row.includes("bg_1 running 12s"), "头部三段永远看得见");
	});

	it("窄到连 cwd 都放不下时，先掉的也是左边那半，`…` 落在行尾", () => {
		const truncate = (text: string, max: number, ellipsis: string) =>
			[...text].length > max ? `${[...text].slice(0, max - 1).join("")}${ellipsis}` : text;
		const rendered = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main", new Map([
				["cwd", " 📁 /very/long/working/directory/name"],
				[BACKGROUND_DOCK_STATUS_KEY, DOCK],
			])),
			stateOf(),
			40,
			truncate,
			measure,
		);
		const row = rendered[1]!;
		assert.equal([...row].length, 40, row);
		assert.ok(row.endsWith(ELLIPSIS), row);
	});

	it("pins the reserved key to the publisher's literal", () => {
		assert.equal(BACKGROUND_DOCK_STATUS_KEY, "background-tasks");
		assert.notEqual(BACKGROUND_DOCK_STATUS_KEY, PLAN_MODE_STATUS_KEY);
	});

	it("dock 恒为单行：发布侧不再产出第二行，footer 也不多出 footer 行", () => {
		const single = formatBackgroundStatus(
			{ fg: (_slot, text) => text },
			[
				{
					id: "bg_1",
					command: "npm run test --silent",
					status: "running",
					startedAt: 0,
					endedAt: undefined,
					exitCode: undefined,
					signal: undefined,
				},
			],
			12_000,
			10_000,
		)!;
		assert.equal(single.includes("\n"), false, "发布侧只给一行");
		assert.equal(single, DOCK);

		const rendered = lines(new Map([[BACKGROUND_DOCK_STATUS_KEY, single]]));
		assert.equal(rendered.length, 3, "主行 + 并进 dock 的第二行 + Tip");
		assert.equal(rendered[1], ` ${DOCK}`);
	});

	it("多行 dock 值各自成行（拆行契约仍在，旧发布 / 未来第二行不被默默丢掉）", () => {
		const multi = `${DOCK}\n\n  ${NOTE_GLYPH} 说明`;
		const rendered = lines(new Map([[BACKGROUND_DOCK_STATUS_KEY, multi]]));
		assert.equal(rendered.length, 4, "主行 + dock 第二行 + 旧式额外行 + Tip");
		assert.equal(rendered[1], ` ${DOCK}`);
		// 行内缩进由发布侧给，footer 只加 LEADING_INDENT；空行不产生 footer 行。
		assert.equal(rendered[2], `${LEADING_INDENT}  ${NOTE_GLYPH} 说明`);
		for (const row of rendered) assert.equal(row.includes("\n"), false, JSON.stringify(row));
	});

	it("多行 dock 的额外行也参与截断", () => {
		const truncate = (text: string, max: number, ellipsis: string) =>
			[...text].length > max ? `${[...text].slice(0, max - 1).join("")}${ellipsis}` : text;
		const rendered = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main", new Map([[BACKGROUND_DOCK_STATUS_KEY, `${DOCK}\n  ${NOTE_GLYPH} 一段很长的额外说明`]])),
			stateOf(),
			30,
			truncate,
			measure,
		);
		assert.equal(rendered.length, 4);
		for (const row of rendered.slice(1)) {
			assert.ok([...row].length <= 30, `${row} 超宽`);
		}
		assert.ok(rendered[1]!.includes("bg_1 running 12s"), "第一行头部三段永远看得见");
	});
});

describe("abbreviateHome — 用户目录缩成 `~`（用户 2026-12-05 定）", () => {
	const HOME = "/Users/example";

	it("缩掉 home 前缀，保留路径边界", () => {
		assert.equal(abbreviateHome("/Users/example/ttt/a", HOME), "~/ttt/a");
		assert.equal(abbreviateHome("/Users/example", HOME), "~");
		assert.equal(abbreviateHome("/Users/example/", HOME), "~/", "尾随斜线也不算越界");
	});

	it("只在边界处缩：同名前缀 / 词中间出现都不动", () => {
		assert.equal(abbreviateHome("/Users/example2/ttt/a", HOME), "/Users/example2/ttt/a");
		assert.equal(abbreviateHome("x/Users/example/ttt", HOME), "x/Users/example/ttt");
		assert.equal(abbreviateHome("/tmp/repo", HOME), "/tmp/repo");
	});

	it("一个值里出现多个路径 / 带图标时逐段缩", () => {
		assert.equal(abbreviateHome(" 📁 /Users/example/ttt/a", HOME), " 📁 ~/ttt/a");
		assert.equal(
			abbreviateHome("/Users/example/a /Users/example/b", HOME),
			"~/a ~/b",
		);
		// `|` / `·` 也是段边界（别人拼过的 status 值）。
		assert.equal(abbreviateHome("/Users/example/a|/Users/example/b", HOME), "~/a|~/b");
		assert.equal(abbreviateHome("/Users/example/a \u00b7 /Users/example/b", HOME), "~/a \u00b7 ~/b");
	});

	it("home 缺省 / 空 / 根目录时原样返回", () => {
		assert.equal(abbreviateHome("/Users/example/a", undefined), "/Users/example/a");
		assert.equal(abbreviateHome("/Users/example/a", ""), "/Users/example/a");
		assert.equal(abbreviateHome("/usr/bin", "/"), "/usr/bin");
	});

	it("第二行的 cwd 真的被缩了，预着色的值不碰", () => {
		const rendered = formatExtensionStatuses(plain, gitOf("main", new Map([["cwd", " 📁 /Users/example/ttt/a"]])), {
			home: HOME,
		});
		assert.equal(rendered, "📁 ~/ttt/a");

		const esc = String.fromCharCode(27);
		const coloured = `${esc}[2m/Users/example/ttt/a${esc}[0m`;
		assert.equal(
			formatExtensionStatuses(plain, gitOf("main", new Map([["cwd", coloured]])), { home: HOME }),
			coloured,
			"发布侧自己着过色的文案属于它的版式，不动",
		);
	});

	it("composeFooterLines 把 home 透到第二行（主行不受影响）", () => {
		const rendered = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main", new Map([["cwd", " 📁 /Users/example/ttt/a"]])),
			stateOf(),
			200,
			(t) => t,
			measure,
			HOME,
		);
		assert.equal(rendered[0], ` ${DOC} | ⌥ main (+0 -0)`);
		assert.equal(rendered[1], " 📁 ~/ttt/a");
	});
});

describe("composeFooterLines — (+a -b) 优先显示（用户 2026-11-23 定）", () => {
	const LONG_BRANCH = "feat/kv9-carbine-and-rainy-lighting-with-a-very-long-name";

	function render(width: number, branch = LONG_BRANCH, diffStat = { added: 3, deleted: 23 }) {
		const lines = composeFooterLines(
			plain,
			sourceOf(),
			gitOf(branch),
			stateOf({ diffStat }),
			width,
			truncateByCodePoint,
			measure,
		);
		return lines[0] ?? "";
	}

	it("把计数钉在最右列，分支名被截断", () => {
		// 宽 50 落在阶梯 L3：`Ctx` 标签已掉、分支名被截，计数与百分比都不参与让位。
		const line = render(50);
		assert.equal([...line].length, 50, line);
		assert.ok(line.endsWith("(+3 -23)"), `计数必须在行尾：${line}`);
		assert.ok(line.includes(ELLIPSIS), `分支名该被截断：${line}`);
		assert.ok(line.includes("0.0%"), `百分比必须完整：${line}`);
		// 铺满 + 右对齐：省略号与计数之间只有一格间隔。
		assert.ok(line.endsWith(`${ELLIPSIS} (+3 -23)`), line);
	});

	it("终端越宽，被保住的模型段与分支前缀越多，计数位置不变", () => {
		// 60 / 80 都还在 L2（`Ctx` 标签 + 截断的分支名），模型段完整。
		for (const width of [60, 80]) {
			const line = render(width);
			assert.equal([...line].length, width, `${width}: ${line}`);
			assert.ok(line.endsWith("(+3 -23)"), `${width}: ${line}`);
			assert.ok(line.startsWith(`${LEADING_INDENT}${DOC}`), `${width}: ${line}`);
		}
	});

	it("主行装得下时一个字节都不改（计数照旧紧跟分支名）", () => {
		const short = composeFooterLines(
			plain,
			sourceOf(),
			gitOf("main"),
			stateOf({ diffStat: { added: 12, deleted: 3 } }),
			200,
			truncateByCodePoint,
			measure,
		);
		assert.equal(short[0], ` ${DOC} | \u2325 main (+12 -3)`);
	});

	it("窄到连计数都放不下时退回普通截断，不留半截计数", () => {
		const line = render(9);
		assert.equal([...line].length, 9, line);
		assert.equal(line.includes("(+3"), false, line);
	});

	it("不在 git 仓库时没有计数可钉，阶梯照走、百分比仍在行尾", () => {
		const lines = composeFooterLines(
			plain,
			sourceOf(),
			gitOf(null),
			stateOf({ diffStat: { added: 3, deleted: 23 } }),
			20,
			truncateByCodePoint,
			measure,
		);
		assert.equal([...(lines[0] ?? "")].length, 20, lines[0]);
		assert.ok(lines[0]?.endsWith("0.0%"), lines[0]);
		assert.ok(lines[0]?.includes(ELLIPSIS), `模型段该被截断：${lines[0]}`);
	});

	it("着色槽不变：括号 dim、新增 success、删除 error", () => {
		// 挪位置不改配色 —— 用户可以接受被盖住的字换色，但不是计数本身的颜色。
		const lines = composeFooterLines(
			painted,
			sourceOf(),
			gitOf(LONG_BRANCH),
			stateOf({ diffStat: { added: 3, deleted: 23 } }),
			50,
			truncateByCodePoint,
			measure,
		);
		assert.ok(lines[0]?.endsWith("dim(()success(+3)dim( )error(-23)dim())"), lines[0]);
	});

	it("第二行不受影响（钉计数只动主行）", () => {
		const lines = composeFooterLines(
			plain,
			sourceOf(),
			gitOf(LONG_BRANCH, new Map([["cwd", " 📁 /tmp/repo"]])),
			stateOf({ diffStat: { added: 3, deleted: 23 } }),
			50,
			truncateByCodePoint,
			measure,
		);
		assert.equal(lines.length, 3);
		assert.equal(lines[1], " 📁 /tmp/repo");
	});
});

/**
 * 主行的压缩阶梯（用户 2026-12-21 定）：**`Ctx` 百分比与 `(+a -b)` 同等优先、全程不参与让位**。
 *
 * 起因是旧行为把两者都放在「从尾部截断」的路径上：计数靠钉到最右列保住了，而夹在中间的
 * 百分比会被整段吃掉 —— 模型段却一个字符都不让。现在改成按固定阶梯让位，命中第一个装得下的
 * 即定稿：L1 末段状态 → L2 分支名 → L3 `Ctx` 标签 → L3b 丢 `⌥ ` 图标 →
 * **L3c 折模型后缀（只留 `🅼 <id>`）再给分支一次机会（用户 2026-12-23 定）** → L4 分支整段 → L5 模型段。
 *
 * 下面的 fixture 就是用户给的示例（`deepseek-flash-qd/max/1M`、`70%`、`(+4560 -1101)`），
 * 阶梯边界是量出来的（/tmp/sl-probe 探针，与 HEAD 逐宽对拍）：L1 ≥115 / L2 64–114 /
 * L3b 54–63（完整后缀 + 截断分支）/ **L3c 47–53（bare 模型 + 截断分支，本轮新增）** /
 * L5 27–46（模型从尾部截断；有后缀时 L4 不可达，L3c 恒先命中）/ bare 20–26 / ≤19 回退。
 * 用户 2026-12-23 实拍 fixture（`Qwen4-Max-Qoder/xhigh/1M` + `main` + `(+8104 -6056)`，全宽 62）：
 * L1 ≥62 / L3 58–61（完整后缀 + ⌥ main）/ L3b 54–57（完整后缀 + main 无图标）/
 * **L3c 45–53（bare 模型 + main，w45–46 截成 m…/ma…、w51–53 带 ⌥）** / L5 27–44 / bare 20–26 / ≤19 回退。
 * 与 HEAD 对拍：只有 L3c 档（USER 45–53 / deepseek 47–53）变化，其余逐字节相同；
 * 无后缀可折、非 git 两种情形零变化。
 */
describe("composeFooterLines — 主行压缩阶梯（用户 2026-12-21 定）", () => {
	const BRANCH = "feat/kv9-carbine-and-rainy-lighting-with-a-very-long-name";
	const STAT = { added: 4560, deleted: 1101 };
	const STAT_TEXT = "(+4560 -1101)";
	const PERCENT_TEXT = "70.0%";
	const MODEL_ID = "deepseek-flash-qd";
	const FULL_MODEL = `${MODEL_ICON} ${MODEL_ID}/max/1M`;

	function render(
		width: number,
		overrides: Partial<StatuslineState> = {},
		source: StatuslineSource = sourceOf(70, { id: MODEL_ID }, "max", 1_000_000),
	) {
		const lines = composeFooterLines(
			plain,
			source,
			gitOf(BRANCH),
			stateOf({ diffStat: STAT, ...overrides }),
			width,
			truncateByCodePoint,
			measure,
		);
		return lines[0] ?? "";
	}

	it("L0：装得下时逐字节不动", () => {
		assert.equal(
			render(120),
			` ${FULL_MODEL} | Ctx ${PERCENT_TEXT} | \u2325 ${BRANCH} ${STAT_TEXT}`,
		);
	});

	it("L1：末段状态先让位，其余三段一个字节不动", () => {
		// streaming 时全尺寸多一段 `| thinking`（宽 126）；降到 125 时它第一个掉，
		// 模型段 / `Ctx` 标签 / 分支名一个字节都不动。
		const fits = render(130, { streaming: true });
		assert.ok(fits.endsWith("| thinking"), `宽 130 该装得下：${fits}`);
		const squeezed = render(125, { streaming: true });
		assert.equal(squeezed.includes("thinking"), false, squeezed);
		assert.equal(squeezed.includes(ELLIPSIS), false, `分支名不该被截：${squeezed}`);
		assert.ok(squeezed.startsWith(` ${FULL_MODEL} | Ctx ${PERCENT_TEXT} | \u2325 ${BRANCH}`), squeezed);
		assert.ok(squeezed.endsWith(STAT_TEXT), squeezed);
	});

	it("L2：分支名从尾部截断，`Ctx` 标签与模型段都还在", () => {
		const line = render(80);
		assert.equal([...line].length, 80, line);
		assert.ok(line.startsWith(` ${FULL_MODEL} | Ctx ${PERCENT_TEXT} | \u2325 `), line);
		assert.ok(line.endsWith(`${ELLIPSIS} ${STAT_TEXT}`), line);
	});

	it("L3：掉 `Ctx` 标签（数字保持一位小数），把省下的列给分支名", () => {
		// 宽 60–63 是 L3；宽 64 还够放标签，所以那个边界正好是判据。
		const line = render(60);
		assert.equal([...line].length, 60, line);
		assert.equal(line.includes("Ctx"), false, `标签该掉：${line}`);
		assert.ok(line.includes(`| ${PERCENT_TEXT} | \u2325 feat/`), line);
		assert.ok(line.endsWith(`${ELLIPSIS} ${STAT_TEXT}`), line);
		assert.equal(render(64).includes("Ctx"), true, "宽 64 标签还放得下");
	});

	it("窄预算下分支用尽剩余列，而不是整段消失（用户 2026-12-21 复报）", () => {
		// 用户实拍：`🅼 deepseek-flash-qd/max/1M | 16.3%        (+0 -0)` —— 明明还剩 4 列，
		// 却因为 MIN_BRANCH_WIDTH=8 被整段丢掉，剩下 8 个空格全成了空白。
		// 现在：窄预算丢掉装饰性 `⌥ ` 图标，把剩余列全给分支名。
		const lineAt = (width: number) =>
			composeFooterLines(
				plain,
				sourceOf(16.3, { id: MODEL_ID }, "max", 1_000_000),
				gitOf("main"),
				stateOf({ diffStat: { added: 0, deleted: 0 } }),
				width,
				truncateByCodePoint,
				measure,
			)[0] ?? "";
		const at50 = lineAt(50);
		assert.equal([...at50].length, 50, at50);
		assert.ok(at50.includes("| main "), `宽 50 分支名该完整显示：${at50}`);
		assert.ok(at50.endsWith("main (+0 -0)"), at50);
		assert.equal(at50.includes("\u2325"), false, `窄预算下丢图标、把列让给名字：${at50}`);
		// 宽 48 只剩 2 列：至少留 1 列名字 + `…`，不能整段消失。
		const at48 = lineAt(48);
		assert.equal([...at48].length, 48, at48);
		assert.ok(at48.endsWith("m… (+0 -0)"), `宽 48: ${at48}`);
		assert.ok(at48.includes("16.3%"), at48);
	});

	it("L3c：折模型后缀（去 /xhigh/1M），把列让给分支名（用户 2026-12-23 定）", () => {
		const renderUser = (width: number) =>
			composeFooterLines(
				plain,
				sourceOf(27.4, { id: "Qwen4-Max-Qoder" }, "xhigh", 1_000_000),
				gitOf("main"),
				stateOf({ diffStat: { added: 8104, deleted: 6056 } }),
				width,
				truncateByCodePoint,
				measure,
			)[0] ?? "";
		// w49：用户期望形态 —— bare 模型 + 百分比 + 完整 main，计数钉行尾。
		assert.equal(
			renderUser(49),
			` ${MODEL_ICON} Qwen4-Max-Qoder | 27.4% | main   (+8104 -6056)`,
		);
		// w47：名字完整、无图标（余量 4 列 < MIN_BRANCH_WIDTH）。
		assert.ok(renderUser(47).endsWith("| main (+8104 -6056)"), renderUser(47));
		// w51：省下的列够带 ⌥ 图标。
		assert.ok(renderUser(51).includes("| \u2325 main"), renderUser(51));
		// w45/46：名字截到 1–2 列 + …，绝不整段消失。
		assert.ok(renderUser(45).endsWith("| m… (+8104 -6056)"), renderUser(45));
		assert.ok(renderUser(46).endsWith("| ma… (+8104 -6056)"), renderUser(46));
		// w44：L3c 余量 1 列 < MIN_BRANCH_NAME_WIDTH ⇒ 落空，与旧 L5 逐字节相同（整段从尾部截）。
		assert.equal(
			renderUser(44),
			` ${MODEL_ICON} Qwen4-Max-Qoder/xh… | 27.4% (+8104 -6056)`,
		);
		// w58–61：L3（完整模型 + 无标签百分比 + ⌥ main），后缀不折。
		assert.ok(renderUser(58).includes("/xhigh/1M"), renderUser(58));
		// w62：全宽，逐字节不动。
		assert.equal(
			renderUser(62),
			` ${MODEL_ICON} Qwen4-Max-Qoder/xhigh/1M | Ctx 27.4% | \u2325 main (+8104 -6056)`,
		);
		for (let width = 20; width <= 120; width++) {
			const line = renderUser(width);
			assert.ok(line.includes("27.4%"), `w=${width} 百分比丢了：${line}`);
			assert.ok(line.endsWith("(+8104 -6056)"), `w=${width} 计数不在行尾：${line}`);
			assert.ok([...line].length <= width, `w=${width} 超宽：${line}`);
		}
	});

	it("L3c 色槽：bare 段只有 dim 图标 + accent id，无 mdCode/syntaxFunction 残留", () => {
		// painted 主题的可见宽：按色槽词表剥 `slot(` 包装（泛正则 `\w+\(` 会误吞
		// 计数自带的 `success(+8104` 包装、少算 1 列）。每个标记剥掉其后第一个 `)`。
		const paintedVisible = (text: string): string => {
			let out = text;
			for (const slot of ["dim", "accent", "success", "error", "warning", "muted", "mdCode", "syntaxFunction", "syntaxString"]) {
				out = out.split(`${slot}(`).join("\u0000");
			}
			let idx: number;
			while ((idx = out.indexOf("\u0000")) !== -1) {
				const close = out.indexOf(")", idx);
				out = out.slice(0, idx) + out.slice(idx + 1, close) + out.slice(close + 1);
			}
			return out;
		};
		const measurePainted = (text: string) => measure(paintedVisible(text));
		const truncatePainted = (text: string, width: number, ellipsis: string) =>
			measurePainted(text) <= width ? text : truncateByCodePoint(text, width, ellipsis);
		const line = composeFooterLines(
			painted,
			sourceOf(27.4, { id: "Qwen4-Max-Qoder" }, "xhigh", 1_000_000),
			gitOf("main"),
			stateOf({ diffStat: { added: 8104, deleted: 6056 } }),
			49,
			truncatePainted,
			measurePainted,
		)[0] ?? "";
		assert.ok(line.startsWith(` dim(${MODEL_ICON}) accent(Qwen4-Max-Qoder)`), line);
		assert.equal(line.includes("mdCode"), false, line);
		assert.equal(line.includes("syntaxFunction"), false, line);
		// 可见文本与 plain 版 w49 逐字相同，且恰好 49 列（不超宽）。
		assert.equal(paintedVisible(line), ` ${MODEL_ICON} Qwen4-Max-Qoder | 27.4% | main   (+8104 -6056)`);
		assert.equal(measurePainted(line), 49, line);
	});

	it("无后缀可折时 L3c 落空，不产生新形态", () => {
		// level 缺 + 窗口 <1M ⇒ full==`🅼 deepseek-flash-qd`（无 /max），bare==full，
		// L3c 与 L3 同判、自动落空。不变量：模型段一旦出现就绝不带 `…`
		// （L3c 若误触发会先折后缀再截分支，但这里无后缀可折，截断只能落在 L5 的更早宽度）。
		const src = sourceOf(70, { id: MODEL_ID }, "", 500_000);
		for (let width = 20; width <= 120; width++) {
			const line = composeFooterLines(plain, src, gitOf(BRANCH), stateOf({ diffStat: STAT }), width, truncateByCodePoint, measure)[0] ?? "";
			assert.ok([...line].length <= width, `w=${width} 超宽：${line}`);
			assert.ok(line.includes(PERCENT_TEXT), `w=${width}: ${line}`);
			assert.ok(line.endsWith(STAT_TEXT), `w=${width}: ${line}`);
			assert.equal(line.includes("/max"), false, `w=${width} 不该有后缀：${line}`);
			// 分支可见时模型段必须完整（无后缀可折 ⇒ 不存在「bare 模型 + 截断分支」的新形态）。
			if (line.includes("feat")) {
				assert.ok(line.includes(` ${MODEL_ICON} ${MODEL_ID} | `), `w=${width}: ${line}`);
			}
		}
	});

	it("detached 是普通分支字符串，照走 L3c；branch=null 时 L3c 跳过", () => {
		// w49 余量 5 列：`detached`（8 列）截成 `detac…`，后缀仍折掉。
		const detached = composeFooterLines(
			plain,
			sourceOf(27.4, { id: "Qwen4-Max-Qoder" }, "xhigh", 1_000_000),
			gitOf("detached"),
			stateOf({ diffStat: { added: 8104, deleted: 6056 } }),
			49,
			truncateByCodePoint,
			measure,
		)[0] ?? "";
		assert.equal(detached, ` ${MODEL_ICON} Qwen4-Max-Qoder | 27.4% | detac… (+8104 -6056)`);
		// w53 余量够带图标且名字完整。
		const detachedFull = composeFooterLines(
			plain,
			sourceOf(27.4, { id: "Qwen4-Max-Qoder" }, "xhigh", 1_000_000),
			gitOf("detached"),
			stateOf({ diffStat: { added: 8104, deleted: 6056 } }),
			53,
			truncateByCodePoint,
			measure,
		)[0] ?? "";
		assert.ok(detachedFull.includes("| \u2325 detached (+8104 -6056)"), detachedFull);
		assert.equal(detachedFull.includes("/xhigh"), false, detachedFull);
		const noGit = composeFooterLines(
			plain,
			sourceOf(70, { id: MODEL_ID }, "max", 1_000_000),
			gitOf(null),
			stateOf(),
			30,
			truncateByCodePoint,
			measure,
		)[0] ?? "";
		assert.equal(noGit.includes("\u2325"), false, noGit);
		assert.ok(noGit.endsWith(PERCENT_TEXT), noGit);
	});

	it("L4：连 bare 模型 + 分支都放不下时分支整段去掉，模型段与百分比完整", () => {
		// 有后缀的模型：L3c 恒先于 L4 命中（bare 比 full 短，余量只多不少），所以
		// deepseek fixture 在 L3c 下限（47）以下直接落 L5 截断档，L4 对它不可达 ——
		// 这正是本轮要的改善：不再出现「完整后缀 + 无分支」。L4 仍守卫无后缀可折的情形。
		for (const width of [44, 45, 46]) {
			const line = render(width);
			assert.equal([...line].length, width, `${width}: ${line}`);
			assert.equal(line.includes("feat"), false, `${width} 分支该整段丢：${line}`);
			assert.ok(line.startsWith(` ${MODEL_ICON} ${MODEL_ID}`), `${width}: ${line}`);
			assert.ok(line.includes(ELLIPSIS), `${width} 模型段从尾部截断（L5）：${line}`);
			assert.ok(line.endsWith(STAT_TEXT), `${width}: ${line}`);
		}
		// 旧 L4 宽度 49/50/52 现在必须显示 bare 模型 + 截断分支（L3c）。
		for (const width of [49, 50, 52]) {
			const line = render(width);
			assert.ok(line.startsWith(` ${MODEL_ICON} ${MODEL_ID} | ${PERCENT_TEXT} | `), `${width}: ${line}`);
			assert.equal(line.includes("/max"), false, `${width} 后缀该折掉：${line}`);
			assert.ok(line.endsWith(STAT_TEXT), `${width}: ${line}`);
		}
		// 无后缀可折（level 缺 + 窗口 <1M）：L3c 落空，L4 在 42–46 可达（模型完整、分支丢）。
		const noSuffix = sourceOf(70, { id: MODEL_ID }, "", 500_000);
		for (const width of [42, 44, 46]) {
			const line = composeFooterLines(plain, noSuffix, gitOf(BRANCH), stateOf({ diffStat: STAT }), width, truncateByCodePoint, measure)[0] ?? "";
			assert.equal([...line].length, width, `${width}: ${line}`);
			assert.equal(line.includes("feat"), false, `${width} 分支该整段丢：${line}`);
			assert.equal(line.includes(ELLIPSIS), false, `${width} 模型段不该被截：${line}`);
			assert.ok(line.startsWith(` ${MODEL_ICON} ${MODEL_ID} | ${PERCENT_TEXT}`), `${width}: ${line}`);
			assert.ok(line.endsWith(STAT_TEXT), `${width}: ${line}`);
		}
	});

	it("L5：模型段从尾部截断，百分比与计数仍完整（用户给的示例形态）", () => {
		// 宽 41 落在 L5（47 起是 L3c；44–46 也是 L5 截断档，截到后缀里）。
		const line = render(41);
		assert.equal([...line].length, 41, line);
		assert.ok(line.startsWith(` ${MODEL_ICON} deepseek-flash-${ELLIPSIS} | ${PERCENT_TEXT}`), line);
		assert.ok(line.endsWith(STAT_TEXT), line);
		// w46：截断落在后缀里（`/ma…`），仍是 L5 —— L3c 在 47 才接得住分支。
		const at46 = render(46);
		assert.ok(at46.startsWith(` ${MODEL_ICON} ${MODEL_ID}/ma${ELLIPSIS} | ${PERCENT_TEXT}`), at46);
		assert.ok(at46.endsWith(STAT_TEXT), at46);
	});

	it("L5 极端：连模型段都放不下时整段丢，只留百分比 + 计数", () => {
		for (const width of [20, 24]) {
			const line = render(width);
			assert.equal([...line].length, width, `${width}: ${line}`);
			assert.equal(line.includes(MODEL_ICON), false, `${width}: ${line}`);
			assert.ok(line.includes(PERCENT_TEXT), `${width}: ${line}`);
			assert.ok(line.endsWith(STAT_TEXT), `${width}: ${line}`);
		}
	});

	it("百分比与计数在任何宽度下都不被截断（直到连它们自己都放不下）", () => {
		// 宽 20 是「百分比 + 计数」仍放得下的最窄档；宽 19 起回退到旧的两级。
		for (let width = 20; width <= 120; width++) {
			const line = render(width);
			assert.ok(line.includes(PERCENT_TEXT), `w=${width} 百分比丢了：${line}`);
			assert.ok(line.endsWith(STAT_TEXT), `w=${width} 计数不在行尾：${line}`);
			assert.ok([...line].length <= width, `w=${width} 超宽：${line}`);
		}
		for (const width of [16, 18]) {
			// 回退档：计数还在（靠 pinDiffStat），百分比保不住。
			const line = render(width);
			assert.ok([...line].length <= width, `w=${width} 超宽：${line}`);
			assert.ok(line.endsWith(STAT_TEXT), `w=${width} 计数仍该在：${line}`);
		}
	});

	it("估算值 `~42.0%` 与 `?` 同样受保护", () => {
		const estimating: StatuslineSource = {
			model: { id: MODEL_ID },
			thinkingLevel: "max",
			getContextUsage: () => ({ percent: null, contextWindow: 1_000_000 }),
			getEstimatedContextUsage: () => ({ tokens: 420_000, contextWindow: 1_000_000 }),
		};
		for (const width of [36, 46, 60]) {
			const line = render(width, {}, estimating);
			assert.ok(line.includes("~42.0%"), `w=${width}: ${line}`);
			assert.ok(line.endsWith(STAT_TEXT), `w=${width}: ${line}`);
		}
		const unknown = render(46, {}, sourceOf(null, { id: MODEL_ID }, "max", 1_000_000));
		assert.ok(unknown.includes("?"), unknown);
		assert.ok(unknown.endsWith(STAT_TEXT), unknown);
	});

	it("不在 git 仓库时没有计数可钉，阶梯照走", () => {
		// 没有计数 ⇒ 不钉行尾、不补空（宽 30 正好被模型段截断填满）。
		const lines = composeFooterLines(
			plain,
			sourceOf(70, { id: MODEL_ID }, "max", 1_000_000),
			gitOf(null),
			stateOf(),
			30,
			truncateByCodePoint,
			measure,
		);
		const line = lines[0] ?? "";
		assert.equal([...line].length, 30, line);
		assert.ok(line.endsWith(PERCENT_TEXT), line);
		assert.ok(line.includes(ELLIPSIS), `模型段该被截：${line}`);
		assert.equal(line.includes("\u2325"), false, line);
	});

	it("着色槽不变：百分比仍按 70/90 档上色，计数仍 success/error", () => {
		const lines = composeFooterLines(
			painted,
			sourceOf(70, { id: MODEL_ID }, "max", 1_000_000),
			gitOf(BRANCH),
			stateOf({ diffStat: STAT }),
			200,
			truncateByCodePoint,
			measure,
		);
		const line = lines[0] ?? "";
		assert.ok(line.includes(`dim(Ctx) warning(${PERCENT_TEXT})`), line);
		assert.ok(line.endsWith("dim(()success(+4560)dim( )error(-1101)dim())"), line);
	});
});
