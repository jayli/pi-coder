/**
 * summary.test.ts — `summary.ts` 的规则矩阵（纯逻辑，不 import pi）。
 *
 *     node --test clients/pi/extensions/thinking-collapse/summary.test.ts
 *
 * 语料依据见 summary.ts 头部：本机 16,705 个真实 thinking 块的实测数（96% 覆盖率、
 * 中文只占 11%、段落数 p50 10）。
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
	advanceSummary,
	isUsableSentence,
	MAX_SENTENCE,
	MAX_ZH_SENTENCE,
	MIN_SENTENCE,
	MIN_ZH_SENTENCE,
	randomSwitchDelayMs,
	SUMMARY_SWITCH_MAX_MS,
	SUMMARY_SWITCH_MIN_MS,
	SUMMARY_SWITCH_SPLIT_MS,
	summarizeThinking,
} from "./summary.ts";

// ---------------------------------------------------------------------------
// isUsableSentence：单句判据
// ---------------------------------------------------------------------------

test("isUsableSentence 接受带断言形态的完整句", () => {
	const accepted = [
		"The `f_id` in the 501 attachments column and the `fileId` in dws's fileId are in **different ID spaces**.",
		"On macOS menu text color is actually `controlTextColor` or `labelColor`.",
		"The earlier corpus measurement showed 7-char hex tokens are almost always commit ids in this data.",
		"For fixture-heavy DOM tests, prose + exact assertion targets is reasonable.",
		"其实保守做法：保留一切，在报告里提一句。",
		"这个函数是原子的，因为它先写临时文件再 rename。",
	];
	for (const sentence of accepted) {
		assert.equal(isUsableSentence(sentence), true, `应接受: ${sentence}`);
	}
});

test("isUsableSentence 拒绝过程话（英文）", () => {
	const rejected = [
		"Let me check bg_2 output.",
		"Now let me read the remaining parts of the file.",
		"Next, verify the following items.",
		"Then run the full selftest to confirm no regressions.",
		"Also I should update the README for this change.",
		"First, look at how the handler is wired.",
		"Okay, that is enough context to start.",
		// 话语标记在前：必须剥掉 `Actually —` 才露出 `let me`，否则整句绕过前缀检查
		// （实测 pi 语料里这类漏网 83 条）
		"Actually — let me first check whether the running Egg process has file watching.",
		"Check memory for the alilang interception entry.",
		"Based on what I read earlier, this should work.",
		// 列表标记在前：剥掉 `- ` 才露出过程话
		"- Check the vendor path and whether the app works today at root.",
	];
	for (const sentence of rejected) {
		assert.equal(isUsableSentence(sentence), false, `应拒绝: ${sentence}`);
	}
});

test("isUsableSentence 接受承接词领起的真结论", () => {
	// 这些句子以 `So` / `Also` 开头，但它们**在陈述结论**（旧测试把它们连同
	// `So the answer is not what I expected.` 一起当成过程话，是旧规则的误判：
	// 语料里 `So /assets/* falls through to router → 404.` 是真正的根因陈述）。
	const accepted = [
		"So the answer is not what I expected.",
		"So `/assets/*` falls through to router → 404.",
		"So config may have changed.",
		"Also bilibili uses `upos-*` CDN with HTTP/3.",
		// 剥掉 `Actually` 后是一个纯动词句：靠句式模板层（existential / usage）收下
		"Actually, Egg 3's middleware loading happens in `egg-core/lib/loader/mixin/middleware.js`.",
	];
	for (const sentence of accepted) {
		assert.equal(isUsableSentence(sentence), true, `应接受: ${sentence}`);
	}
});

test("isUsableSentence 拒绝过程话（中文）", () => {
	const rejected = [
		"让我先看一下这个文件的开头部分。",
		"现在需要确认一下日志里有没有这一行。",
		"接下来我会跑一遍完整的测试用例。",
		"好的，这个方案看起来可行。",
		"然后我要去检查一下路由表的配置。",
	];
	for (const sentence of rejected) {
		assert.equal(isUsableSentence(sentence), false, `应拒绝: ${sentence}`);
	}
});

test("isUsableSentence 拒绝半句（没有结束符）", () => {
	// 流式没写到句号 ⇒ 下一帧必被改写 ⇒ 正是要消掉的翻滚
	assert.equal(isUsableSentence("The earlier measurement showed the value is"), false);
	assert.equal(isUsableSentence("其实保守做法是保留一切在报告里提一句"), false);
});

test("isUsableSentence 拒绝半句结尾（冒号/逗号/破折号）", () => {
	const rejected = [
		"The changes to the module are：", // 全角冒号
		"The important detail is,", // 逗号
		"这里的关键点——", // 破折号
		"A tree with base <= 53 has a canopy:" // 冒号
	];
	for (const sentence of rejected) {
		assert.equal(isUsableSentence(sentence), false, `应拒绝: ${sentence}`);
	}
});

test("isUsableSentence 长度边界", () => {
	const shortOk = "Abc is xyzzy and it works."; // 长于 MIN
	assert.ok(shortOk.length >= MIN_SENTENCE);
	assert.equal(isUsableSentence(shortOk), true);

	assert.equal(isUsableSentence("It is."), false, "太短");
	assert.equal(isUsableSentence(`It is this. ${"and this thing is long ".repeat(12)}`), false, `超过 ${MAX_SENTENCE}`);
});

test("isUsableSentence 拒绝代码块残片与表格", () => {
	assert.equal(isUsableSentence("```js const a = 1;``` and this is fine."), false);
	assert.equal(isUsableSentence("| a | b | c | d | and that is all."), false);
});

test("isUsableSentence 拒绝纯符号 / 纯数字", () => {
	assert.equal(isUsableSentence("1234 5678 9012 -- 3456 (7890)."), false);
	assert.equal(isUsableSentence("--- ... --- !!.", ), false);
});

// ---------------------------------------------------------------------------
// summarizeThinking：整段抽取
// ---------------------------------------------------------------------------

test("summarizeThinking 取最后一个合格候选（尾部偏好）", () => {
	const text = [
		"Let me look at the file first.",
		"",
		"The handler returns undefined when the flag is off.",
		"",
		"Let me run the tests now.",
		"",
		"The baseline is 349 passing tests on this machine.",
	].join("\n");
	const summary = summarizeThinking(text);
	assert.equal(summary?.text, "The baseline is 349 passing tests on this machine.");
});

test("summarizeThinking 无合格候选时返回 null（不自造）", () => {
	const text = "Let me check the file.\n\nNow let me read the tests.\n\nThen run them.";
	assert.equal(summarizeThinking(text), null);
});

test("summarizeThinking 空输入 / 非字符串 → null", () => {
	assert.equal(summarizeThinking(""), null);
	assert.equal(summarizeThinking(null as unknown as string), null);
	assert.equal(summarizeThinking(undefined as unknown as string), null);
});

test("summarizeThinking 只在末尾 maxScan 范围内找（尾部才是现在）", () => {
	const early = "The very first conclusion is that the cache is cold.";
	const filler = "Let me read more of the file.\n\n".repeat(400); // 远超 200 字符
	const late = "The current finding is that the lock is orphaned.";
	const summary = summarizeThinking(`${early}\n\n${filler}\n\n${late}`, { maxScan: 400 });
	assert.equal(summary?.text, late, "早于窗口的那句不该被选中");
});

test("summarizeThinking 在窗口内没有候选 → null（不回退到窗口外）", () => {
	const early = "The very first conclusion is that the cache is cold.";
	const filler = "Let me read more of the file.\n\n".repeat(400);
	assert.equal(summarizeThinking(`${early}\n\n${filler}`, { maxScan: 400 }), null);
});

test("summarizeThinking 处理中文原文", () => {
	const text = "让我想想。\n\n这个方案的代价是每次请求都要重新解析配置。\n\n然后再看看别的地方。";
	const summary = summarizeThinking(text);
	assert.equal(summary?.text, "这个方案的代价是每次请求都要重新解析配置。");
});

test("summarizeThinking 折叠段内换行与多余空白", () => {
	const text = "The result\n   is that   the token\ncount is wrong.";
	const summary = summarizeThinking(text);
	// 断句依赖句点，折叠后是一整句
	assert.equal(summary?.text, "The result is that the token count is wrong.");
});

test("summarizeThinking 跳过代码围栏段落", () => {
	const text = ["```js", "const a = 1; // this is all code here", "```", "", "The real finding is that a is never read."].join("\n");
	const summary = summarizeThinking(text);
	assert.equal(summary?.text, "The real finding is that a is never read.");
});

test("summarizeThinking 畸形输入不抛", () => {
	assert.doesNotThrow(() => summarizeThinking("\u0000\u0001\u0002"));
	assert.doesNotThrow(() => summarizeThinking("\n\n\n\n"));
	assert.doesNotThrow(() => summarizeThinking("a".repeat(100_000)));
	assert.equal(summarizeThinking("\n\n\n\n"), null);
});

// ---------------------------------------------------------------------------
// advanceSummary：随机冷却切换
// ---------------------------------------------------------------------------

const SENTENCE_A = "The handler returns undefined when the flag is off.";
const SENTENCE_B = "The baseline is 349 passing tests on this machine.";
const SENTENCE_C = "The cache is cold on the first request.";

/** 固定随机源：0 → 最短冷却，0.5 → 中位冷却（0.6s），3/4 → 分段点 0.7s，1 → 最长冷却。 */
const fixedRng = (value: number) => () => value;

function lcgRng(): () => number {
	let state = 12345;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 0x100000000;
	};
}

test("advanceSummary 首次调用立即给摘要，并开始一个 [0.4s, 1.1s] 冷却", () => {
	const state = advanceSummary(undefined, SENTENCE_A, 0, { rng: fixedRng(0.5) });
	assert.equal(state.summary?.text, SENTENCE_A);
	assert.equal(state.switchedAtMs, 0);
	assert.equal(state.nextSwitchAtMs, 600);
});

test("冷却期内出现新候选不切换（返回同一个状态对象）", () => {
	const first = advanceSummary(undefined, SENTENCE_A, 0, { rng: fixedRng(0.5) });
	const during = advanceSummary(first, `${SENTENCE_A}\n\n${SENTENCE_B}`, 500, { rng: fixedRng(0.5) });
	assert.equal(during, first, "冷却期内必须原样返回（逐帧零成本）");
	assert.equal(during.summary?.text, SENTENCE_A);
});

test("冷却到点后切到最新一句（冷却期里有多条只留最新）", () => {
	const first = advanceSummary(undefined, SENTENCE_A, 0, { rng: fixedRng(0.5) });
	// 冷却期间陆续来了 B、C 两句；到点后只应切到最新的 C，而不是较早的 B
	const during = advanceSummary(first, `${SENTENCE_A}\n\n${SENTENCE_B}`, 500, { rng: fixedRng(0.5) });
	assert.equal(during.summary?.text, SENTENCE_A);
	const text = `${SENTENCE_A}\n\n${SENTENCE_B}\n\n${SENTENCE_C}`;
	const next = advanceSummary(first, text, 1_200, { rng: fixedRng(0.5) });
	assert.equal(next.summary?.text, SENTENCE_C, "应取最新候选，不能停在较早的 B");
	assert.equal(next.switchedAtMs, 1_200);
	assert.equal(next.nextSwitchAtMs, 1_800, "切换后重新抽冷却");
});

test("同一个候选到期时不切换、也不重置冷却；新句子一到立刻切", () => {
	const first = advanceSummary(undefined, SENTENCE_A, 0, { rng: fixedRng(0.5) });
	const repeated = advanceSummary(first, `${SENTENCE_A}\n\nLet me look at something else.`, 1_200, {
		rng: fixedRng(0.5),
	});
	assert.equal(repeated.summary?.text, SENTENCE_A);
	assert.equal(repeated.nextSwitchAtMs, first.nextSwitchAtMs, "保持下一次允许切换的时刻");
	const next = advanceSummary(
		repeated,
		`${SENTENCE_A}\n\nLet me look at something else.\n\n${SENTENCE_B}`,
		1_300,
		{ rng: fixedRng(0.5) },
	);
	assert.equal(next.summary?.text, SENTENCE_B, "冷却已满足 ⇒ 新句子到达即切换");
	assert.equal(next.switchedAtMs, 1_300);
	assert.equal(next.nextSwitchAtMs, 1_900);
});

test("首帧抽不到 → summary 为 null（不启动冷却）；首个候选出现立即显示", () => {
	const none = advanceSummary(undefined, "Let me check the file.", 0, { rng: fixedRng(0.5) });
	assert.equal(none.summary, null);
	assert.equal(none.nextSwitchAtMs, -Infinity, "还没有摘要，不启动冷却");
	const later = advanceSummary(none, `Let me check the file.\n\n${SENTENCE_A}`, 50, { rng: fixedRng(0.5) });
	assert.equal(later.summary?.text, SENTENCE_A, "首个候选出现时应立即显示");
	assert.equal(later.nextSwitchAtMs, 650);
});

test("冷却到期但抽不到新句时保留上一句", () => {
	const first = advanceSummary(undefined, SENTENCE_A, 0, { rng: fixedRng(0.5) });
	const next = advanceSummary(first, `${SENTENCE_A}\n\nLet me check again.`, 2_000, { rng: fixedRng(0.5) });
	assert.equal(next.summary?.text, SENTENCE_A, "必须保留上一句，不能清空");
});

test("同一长度重复渲染返回同一个状态对象（不重复跑正则）", () => {
	const first = advanceSummary(undefined, SENTENCE_A, 0, { rng: fixedRng(0.5) });
	assert.equal(advanceSummary(first, SENTENCE_A, 900, { rng: fixedRng(0.5) }), first);
	const expired = advanceSummary(first, SENTENCE_A, 5_000, { rng: fixedRng(0.5) });
	assert.equal(expired.summary?.text, SENTENCE_A);
});

test("randomSwitchDelayMs 分段加权抽 [0.4s, 1.1s]：[0.4s, 0.7s] 概率是 (0.7s, 1.1s] 的三倍", () => {
	assert.equal(SUMMARY_SWITCH_MIN_MS, 400);
	assert.equal(SUMMARY_SWITCH_MAX_MS, 1_100);
	assert.equal(SUMMARY_SWITCH_SPLIT_MS, 700);
	assert.equal(randomSwitchDelayMs({ rng: fixedRng(0) }), 400);
	assert.equal(randomSwitchDelayMs({ rng: fixedRng(1 / 3) }), 533, "下段内均匀");
	assert.equal(randomSwitchDelayMs({ rng: fixedRng(0.5) }), 600, "中位数 0.6s");
	assert.equal(randomSwitchDelayMs({ rng: fixedRng(3 / 4) }), 700, "分段点 0.7s");
	assert.equal(randomSwitchDelayMs({ rng: fixedRng(7 / 8) }), 900, "上段内均匀");
	assert.equal(randomSwitchDelayMs({ rng: fixedRng(1) }), 1_100);
	const rng = lcgRng();
	let lower = 0;
	let upper = 0;
	for (let i = 0; i < 900; i++) {
		const delay = randomSwitchDelayMs({ rng });
		assert.ok(delay >= 400 && delay <= 1_100, `冷却越界: ${delay}`);
		if (delay <= 700) lower++;
		else upper++;
	}
	assert.ok(lower > upper * 2.2 && lower < upper * 3.8, `下段概率应约为上段三倍：lower=${lower} upper=${upper}`);
	assert.ok(lower > 500 && upper > 100, `两段都要有足够样本：lower=${lower} upper=${upper}`);
});

test("advanceSummary 非法参数不抛，非法 rng 退回 0.5", () => {
	assert.doesNotThrow(() => advanceSummary(undefined, "It is fine.", Number.NaN, { rng: fixedRng(Number.NaN) }));
	const state = advanceSummary(undefined, SENTENCE_A, -5, { rng: fixedRng(Number.NaN) });
	assert.equal(state.summary?.text, SENTENCE_A);
	assert.equal(state.switchedAtMs, 0);
	assert.equal(state.nextSwitchAtMs, 600, "非法 rng 按 0.5（中位）处理");
	const custom = advanceSummary(undefined, SENTENCE_A, 0, {
		minSwitchMs: 100,
		maxSwitchMs: 1_000,
		rng: fixedRng(0.5),
	});
	assert.equal(custom.nextSwitchAtMs, 357, "自定义冷却区间生效");
});
// ---------------------------------------------------------------------------
// 结构层：列表边界 / 断句 / 标记剥离（2026-12-08 补充，依据两套真实语料实测）
// ---------------------------------------------------------------------------

test("编号列表不再粘连出「…cold. 2.」这种畸形摘要", () => {
	// 旧断句只认「句点 + 空格 + 大写」，数字不在 lookahead 里 ⇒ 两个列表项被粘成一句，
	// 摘要尾巴上挂一个孤零零的 `2.`。实测旧规则 4.3% 的摘要是这种形状。
	const text = "Findings:\n\n1. The cache is cold on the first request.\n2. This is expected.";
	assert.equal(summarizeThinking(text)?.text, "The cache is cold on the first request.");

	const bullets = "Two things:\n\n1. `a` is never read.\n2. `b` is always null.";
	assert.equal(summarizeThinking(bullets), null, "两个列表项都太短，一个都不该被凑成畸形句");
});

test("列表项在折叠空白之前就切开（同段多列表项）", () => {
	// 关键：按空行切段分不开同一段里的两个列表项，必须靠「换行 + 列表标记」这一刀
	const text = "- The first thing is that the lock is orphaned.\n- The second thing is that the retry budget is 5.";
	assert.equal(summarizeThinking(text)?.text, "The second thing is that the retry budget is 5.");
});

test("句首列表标记不进摘要正文", () => {
	const summary = summarizeThinking("- The lock is orphaned because the process died.");
	assert.equal(summary?.text, "The lock is orphaned because the process died.");
});

test("句尾 markdown 强调标记不进摘要正文", () => {
	assert.equal(
		summarizeThinking("The root cause is clear.\n\n**The cache is cold on the first request.**")?.text,
		"The cache is cold on the first request.",
	);
	assert.equal(
		summarizeThinking("The lock is **orphaned because the process died.**")?.text,
		"The lock is **orphaned because the process died.",
		"剥尾部标记不该损伤正文里的配对标记",
	);
});

test("尾部截断对齐到行首（不切出「me read more…」这种残句）", () => {
	// 旧实现直接 slice，句子被切成 `me read more of the file.` —— `me` 不在过程话前缀里，
	// 于是这句被当成结论收下（原文用例靠这个巧合才通过）
	const text = "The very first conclusion is that the cache is cold.\n\n" + "Let me read more of the file.\n\n".repeat(400);
	assert.equal(summarizeThinking(text, { maxScan: 400 }), null, "窗口内只有过程话 ⇒ 必须返回 null");
});

// ---------------------------------------------------------------------------
// 问句层：整类拒（实测旧规则 9.1% 的摘要是问句）
// ---------------------------------------------------------------------------

test("问句整类拒（中英）", () => {
	const rejected = [
		"Does the React app at /web/ serve its own /assets?",
		"Do any requests have query strings?",
		"Why does the retry loop spin forever?",
		"Is the cache cold on the first request?",
		"`/` 是否继续是 mc-heavy？",
		"要不要我把这三处写成实施计划？",
	];
	for (const sentence of rejected) {
		assert.equal(isUsableSentence(sentence), false, `问句不该当结论: ${sentence}`);
	}
	// 句中的问号不影响（只要结尾是陈述）
	assert.equal(
		isUsableSentence("The question `does it work?` is answered by the test suite."),
		true,
		"句中出现问号但结尾是陈述句，应接受",
	);
});

// ---------------------------------------------------------------------------
// 断言层：缩写 / 句式模板（实测旧规则英文覆盖 73.1%，漏判里 26.7% 含缩写）
// ---------------------------------------------------------------------------

test("缩写形态算断言（\\bdoes\\b 匹配不到 doesn't）", () => {
	const accepted = [
		"That isn't the case in this version.",
		"It doesn't return early when the flag is off.",
		"Egg's static plugin only serves /public.",
		"They're the same ID space.",
		"The cache's eviction policy is the problem here.",
	];
	for (const sentence of accepted) {
		assert.equal(isUsableSentence(sentence), true, `应接受: ${sentence}`);
	}
});

test("句式模板：英文纯动词句 / 存在句 / 结论行", () => {
	const accepted = [
		"React uses /static/ instead of /assets/.",
		"Egg's static plugin serves `/public` only.",
		"There's no `priority` in egg-core middleware loading.",
		"Root cause: the middleware skips `/assets/*`.",
		"`/assets/atlas.png` falls through to Egg's router → 404.",
		"The baseline is 349 passing tests on this machine.",
		"Confirmed: the lock file is orphaned.",
		"It isn't handled by any middleware in this chain.",
	];
	for (const sentence of accepted) {
		assert.equal(isUsableSentence(sentence), true, `应接受: ${sentence}`);
	}
});

test("句式模板：中文语义家族（无显式连接词的动词句）", () => {
	const accepted = [
		"这也直接导致上轮那个后果。",
		"密钥校验失败应该立刻返回。",
		"所有消息被归到一个 unit。",
		"输出只有 access-logger OK。",
		"这个路径指向 /Users/example/mc-heavy。",
		"请求会跳过 pathProxy 中间件。",
		"配置文件里根本没有这一项配置。",
	];
	for (const sentence of accepted) {
		assert.equal(isUsableSentence(sentence), true, `应接受: ${sentence}`);
	}
});

// ---------------------------------------------------------------------------
// 祈使句层（实测新放行的句子里混进过 `Now write the tests.`）
// ---------------------------------------------------------------------------

test("英文祈使句 / 待办句拒掉", () => {
	const rejected = [
		"Now write the tests.",
		"Need to find pi install root from PATH shim.",
		"Add `/assets` support to the router.",
		"Use `npm run restart` to reload both apps.",
		"Remove the empty probe2 dir.",
		"Keep changes minimal and consistent with the surrounding code.",
	];
	for (const sentence of rejected) {
		assert.equal(isUsableSentence(sentence), false, `祈使句不是发现: ${sentence}`);
	}
	// 同一动词的陈述形态必须留下
	assert.equal(isUsableSentence("The app uses `npm run restart` to reload both PM2 apps."), true);
});

test("元话语（谈自己的进度）拒掉", () => {
	assert.equal(isUsableSentence("Okay, that is enough context to start."), false);
	assert.equal(isUsableSentence("上下文够了。"), false);
});

// ---------------------------------------------------------------------------
// 长度分档：中文按字计（实测中文区被 MIN_SENTENCE=20 丢掉 604 个候选）
// ---------------------------------------------------------------------------

test("中文短结论按 12 字下限收下（英文同义句对照）", () => {
	// 旧规则一律 20 字符 ⇒ 下面这些全被判太短，而 9 字的英文句反而放行。
	// 注意 12 是**实测定的**：再降到 8/10 只有 0.1~0.3% 的选择差异，且多出的几条
	// 参差不齐（`这样我能准确报告差异。` 是过程话、`"其实是缓存的问题。` 带引号残片），
	// 所以不再往下降。
	assert.equal(isUsableSentence("问题出在密钥校验这一步。"), true, "12 字已是一句完整结论");
	assert.equal(isUsableSentence("其实是缓存的问题。"), false, "9 字低于中文下限（刻意保持）");
	assert.equal(MIN_ZH_SENTENCE, 12);
	assert.equal(MIN_SENTENCE, 20, "英文字符下限不变");
});

test("中文长流水句放宽到 240 字（截断交给出口层）", () => {
	// 实测中文区被 MAX_SENTENCE=170 整句丢弃 1,490 次 —— 中文长流水句常在一句里塞完因果链
	const long = "这里的关键问题在于密钥校验失败时必须立刻返回而不能继续往下走否则会拿到半初始化的客户端对象。".repeat(4);
	assert.ok(long.length > MAX_SENTENCE, "样本必须超过英文字符上限");
	assert.ok(long.length <= MAX_ZH_SENTENCE, "但要在中文上限内");
	assert.equal(isUsableSentence(long), true, "中文长句不该整句丢弃");
	const tooLong = "这里的关键问题在于密钥校验失败时必须立刻返回而不能继续往下走否则会拿到半初始化的客户端对象。".repeat(10);
	assert.ok(tooLong.length > MAX_ZH_SENTENCE);
	assert.equal(isUsableSentence(tooLong), false, `超过 ${MAX_ZH_SENTENCE} 字才丢`);
	assert.equal(MAX_ZH_SENTENCE, 240);
});

// ---------------------------------------------------------------------------
// 不抛 / 不变式
// ---------------------------------------------------------------------------

test("任何输入都不抛，且返回的摘要一定通过 isUsableSentence", () => {
	const inputs = [
		"",
		"\u0000\u0001\u0002",
		"\n\n\n\n",
		"a".repeat(100_000),
		"```\ncode only\n```",
		"| a | b |\n| 1 | 2 |",
		"- \n- \n- ",
		"1. 2. 3. 4. 5.",
		"??????",
	];
	for (const input of inputs) {
		let summary: ReturnType<typeof summarizeThinking>;
		assert.doesNotThrow(() => {
			summary = summarizeThinking(input);
		}, `不该抛: ${JSON.stringify(input.slice(0, 40))}`);
		if (summary !== null && summary !== undefined) {
			assert.equal(isUsableSentence(summary.text), true, `返回的摘要必须自身合格: ${summary.text}`);
		}
	}
});

test("摘要在原文里确实出现过（引用而非概括）", () => {
	const text = [
		"Let me look at the middleware chain.",
		"",
		"The pathProxy middleware skips `/assets/*` entirely.",
		"",
		"Let me confirm with the commit diff.",
	].join("\n");
	const summary = summarizeThinking(text);
	assert.equal(summary?.text, "The pathProxy middleware skips `/assets/*` entirely.");
	// 去掉空白与 markdown 后必须能在原文里找到连续片段
	const squash = (s: string) => s.replace(/[\s*_`]/g, "");
	assert.ok(squash(text).includes(squash(summary?.text ?? "✗")), "摘要必须是原文的子串");
});
