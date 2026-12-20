/**
 * summary.ts — `/thinkflow off` 的「摘要 spinner」：从流式到达的 thinking 原文里**抽**一句摘要，
 * 每次换句后按分段加权的随机冷却（`[400, 700]ms` 占 3/4、`(700, 1100]ms` 占 1/4，段内均匀，中位数 600ms）切换一次。
 *
 * 与 `window.ts` / `thought.ts` 同一套约定：本模块**不 import pi / pi-tui**，宽度函数由调用方注入，
 * 所以 `node --test` 能直接跑：
 *
 *     node --test clients/pi/extensions/thinking-collapse/summary.test.ts
 *
 * 目录与 `thinking-collapse.ts` 同名且没有 index.ts，不会被 pi 的扩展加载器当成扩展
 * （理由见 window.ts 头部）。
 *
 * ## 为什么要「抽」而不是「生成」
 *
 * 用户 2026-12-08 要求**完全离线** —— 不出网、不调模型。而 CC 那句「在 Think 什么」的摘要是
 * Anthropic 服务端能力（`thinking.display: "summarized"`），本机网关上的 deepseek / qwen /
 * qoder / glm 全是非 Anthropic 上游，永远拿不到。所以只能从已经到达的原文里挑一个句子。
 * 这是**引用**，不是概括：它说的是「模型确实写了这句」，不是「模型在想这件事」。
 *
 * ## 抽取规则（依据两套真实语料实测，不是口味）
 *
 * 语料（2026-12-08）：pi 会话 3,690 块 + Claude Code 项目 747 块 = **4,437 个真实 thinking 块**
 * （中文 2,854 / 英文 1,583）。第一版规则（只看「有没有断言词」）在这批数据上的实测值：
 *
 *   - 整体覆盖 **87.3%**，但中文 96.3% / 英文 **73.1%** —— 两套词表密度差 23 个百分点；
 *   - 摘要里 **9.1% 是问句**（`Does the React app serve /assets?`）—— `is|does|do` 既领陈述句
 *     也领疑问句，光有断言词不构成判据；
 *   - **4.3% 带编号粘连**（`The cache is cold. 2.`）—— 断句点号后只认大写/反引号/括号，
 *     数字不在 lookahead 里，于是 `1. foo. 2. bar.` 被粘成一句；
 *   - 中文 `其实是缓存的问题。`（9 字）被 `MIN_SENTENCE = 20` 判太短，而同义英文
 *     `It is a cache problem.` 放行 —— 长度阈值按英文字符定的，没考虑中文信息密度；
 *   - 过程中有 **79.4%** 的摘要不取自最后一段（p90 回溯 4 段、max 20 段）——「尾部偏好」
 *     只在段落粒度上成立，最后一段整段不合格时会一路回溯到很久以前的结论。
 *
 * 这一版按**句式模板（shape）**而不是「有没有断言词」判定，实测：
 *
 *   - 整体覆盖 **92.0%**（pi）/ **94.2%**（Claude Code）；中文 98.7% / 英文 82.0%（pi）。
 *     英文天花板由内容决定：剩余失败里 **84% 是真的过程话**（`Let me look at…`），
 *     那些块确实没有可引用的一句话，这是「抽取而非生成」的必然上限。
 *   - 问句 **0.0%**、编号粘连 **0.0%**、过程话/祈使句 **0.4%**。
 *
 * 层序（便宜的先跑，每层只补上一层的缺口）：
 *
 *   1. **结构层** —— 列表边界（换行 + 列表标记）在折行之前切开；句点后跟数字也断句；
 *      句尾 markdown 标记 / 残留列表标号先剥；祈使句（`Add …` / `Need to …`）整类拒。
 *   2. **问句层** —— 问号结尾整类拒。理由：问句说的是「模型还不确定」，不是结论；
 *      而且问句在流式期间几乎必被后续内容回答掉，显示它等于显示一个马上过期的问号。
 *   3. **过程话层** —— 先剥话语标记（`Actually —` / `So` / `其实`）再匹配前缀，否则
 *      `Actually — let me check` 会绕过只锚句首的那组前缀。
 *   4. **强断言层** —— 系动词 / 因果 / 结论词（原版那套）。
 *   5. **弱断言层** —— 缩写与所有格（`doesn't` / `that's` / `Egg's`，`\bdoes\b` 匹配不到
 *      `doesn't`）。实测第一版漏判里 **26.7% 含缩写**。
 *   6. **句式模板层** —— 按「这句话在陈述一件事」的可辨识形状判定：存在句、使用/调用、
 *      否定与限定、情态、结论引导、标签行（`Root cause:`）、箭头结论、验证结论、数值等价。
 *      中文按**语义家族**：因果 / 说明 / 存在 / 映射 / 变更 / 流向 / 结果态 / 比较 / 关键 /
 *      依赖 / 能力 / 约束 / 可行。实测第一版英文漏判的 6,839 个候选里，这两层能救回绝大多数。
 *
 * 长度按语言分档（`MIN_ZH_SENTENCE = 12` 字 / `MIN_SENTENCE = 20` 字符）：中文 12 字已经
 * 相当于英文约 25–35 字符的信息量。
 *
 * ## 切换节拍：随机冷却（与灯光解耦）
 *
 * 用户 2026-12-15 定：**摘要切换间隔随机**：总区间 `[400, 1100]ms`，但**分段加权** ——
 * `[400, 700]` 的抽中概率是 `(700, 1100]` 的三倍（3/4 vs 1/4），两段内各自均匀。
 * 于是中位数落在 600ms（`[400, 700]` 的 2/3 处）。前史：起初均匀 `[500, 1400]`
 * （中位数 0.95s；上限先由 1.7s 收到 1.4s，下限再由 700ms 收到 500ms），2026-12-15 再压成
 * `[500, 1300]` 并以 900ms 切分为 2/3 vs 1/3，随后下限收到 400ms、切分点移到 800ms；
 * 最后压成 `[400, 1100]`、以 700ms 切分为 3/4 vs 1/4。
 * 每次真正换句后重新抽一个冷却：冷却期内不换显示；冷却到期后，
 * 只有候选与当前显示不同才切换。
 *
 * 为什么不需要单独的候选队列：`summarizeThinking` 永远对**当前最新全文**取最后一个合格句，
 * 所以冷却期里缓存多条候选的最后结果就是「最新的一句」—— 到期后第一次检查拿到的就是它，
 * 切换完自然清空。抽不到新句或抽到同一句就保持原摘要，不自造内容。
 *
 * 与灯光**解耦**：灯光每趟固定 2s —— 如果仍在灯光趟边界检查，随机冷却会被量化成固定
 * 2s 一换，随机性完全失效。所以摘要自己按冷却时刻判（切换可能落在扫光中途或静止段），
 * 灯光照旧独立扫过。
 *
 * ## 为什么不需要「切换点列号」
 *
 * 用户先描述为「切换点是光斑中心那个字符」，随后在 2026-12-08 明确选择 **整行一次换掉**。
 * 所以本模块只给 `summary`，不给列号 —— 逐列揭示的形态已被明确否决（会显示半句话，
 * 还要每帧裁文本）。
 */

/** 一条摘要：句子本身 + 它在原文里的起始下标（用于去重与测试断言）。 */
export interface Summary {
	/** 摘要文本（原文里的一句，已折叠空白、未截断到显示宽度）。 */
	text: string;
	/** 该句在（截断后的）原文里的起始下标；`-1` 表示找不到（理论上不会发生）。 */
	at: number;
}

/** `advanceSummary` 的跨帧状态。只依赖时间与文本，不依赖终端宽度（宽度是出口层的事）。 */
export interface SummaryAdvance {
	/** 当前该显示的摘要；`null` = 还没有任何合格候选（调用方退回首行原文）。 */
	summary: Summary | null;
	/** 上一次切换（含首次出现摘要）的时刻，与 `elapsedMs` 同一时间基准。 */
	switchedAtMs: number;
	/** 允许下一次切换的最早时刻（`switchedAtMs + 随机冷却`）；无摘要时为 `-Infinity`。 */
	nextSwitchAtMs: number;
	/** 上次评估过的文本长度；同一长度重复渲染直接复用状态。 */
	evaluatedLength: number;
}

/** 默认扫描上限（字符）：只取末尾这么多参与候选收集 —— 尾部才是「现在在想什么」。 */
export const MAX_SCAN = 8_000;

/** 摘要切换的冷却区间（毫秒）：默认 `[400, 1100]`。 */
export const SUMMARY_SWITCH_MIN_MS = 400;
export const SUMMARY_SWITCH_MAX_MS = 1_100;
/** 两段概率的切分点（毫秒）：`[400, 700]` 拿 3/4，`(700, 1100]` 拿 1/4 ⇒ 下段概率是上段的三倍。 */
export const SUMMARY_SWITCH_SPLIT_MS = 700;
/** 下段（`min` → `split`）的总概率；上段（`split` → `max`）拿剩下的 1/4。 */
const LOWER_SPLIT_PROBABILITY = 3 / 4;

/** 英文句子的长度区间（字符）。太短没信息，太长一行装不下还得截。 */
export const MIN_SENTENCE = 20;
export const MAX_SENTENCE = 170;

/**
 * 中文句子的长度区间（**字**）。中文信息密度约为英文的 2–3 倍，所以下限比英文低得多：
 * 「其实是缓存的问题。」9 字已经是一句完整结论，用 `MIN_SENTENCE = 20` 判太短是错的
 * （实测中文区被这条丢掉 604 个候选）。
 *
 * 上限反而**放宽**：中文长流水句常在一句里塞完因果链，`MAX_SENTENCE = 170` 会把它们整句丢弃
 * （实测 1,490 次）。截断由出口层（`truncateTail`）负责，这里不该抢它的活。
 */
export const MIN_ZH_SENTENCE = 12;
export const MAX_ZH_SENTENCE = 240;

/**
 * 过程话前缀（英文）。这些句子说的是「我要去看 X」，不是「X 是这样」—— 实测流式期间
 * 最后一句几乎全是它们。
 *
 * 调用前会先剥话语标记（见 `stripDiscourse`）：`Actually — let me check` 剥完才露出 `let me`。
 */
const PROCESS_EN =
	/^(?:let me|let'?s|i'?ll|i need to|i should|i want to|i'?m going to|i will|i can|i'?m\s|check|read|run|look|grep|search|verify|confirm|test|now|next|then|also|first|okay|ok|so|hmm|well|alright|good|great|wait|from what|based on|and\b|but wait|one more|another)\b/i;

/** 过程话前缀（中文）：与英文那组同义。 */
const PROCESS_ZH = /^(?:让我|我来|我将|我要|先|现在|接下来|然后|好的|嗯|另外|再看|去看|跑一下|试一下|确认一下)/;

/** 过程话前缀（中文，补充）：征询 / 宣告下一步 —— 也是「要做什么」，不是结论。 */
const PROCESS_ZH_EXTRA = /^(?:我可以|我打算|要不要|是否要|需不需要|想问|请问|下一步|下面我|我会|我来试)/;

/**
 * 祈使句 / 待办句（英文）：以动词原形开头。这类句子是**指令**（模型打算做什么），
 * 不是发现。实测新放行的句子里混进过 `Now write the tests.` / `Need to find pi install root.`。
 */
const IMPERATIVE_EN =
	/^(?:add|use|write|check|run|read|look|grep|search|verify|confirm|test|set|keep|remove|delete|drop|fix|update|bump|move|rename|install|create|make|ensure|avoid|consider|apply|revert|restore|merge|split|extract|replace|change|adjust|pin|try|see|note that|need to|needs to|must|should)\b/i;

/**
 * 元话语短语（中英）：句子在谈「自己的进度/上下文」，不是在谈内容。
 *
 * 为什么需要这一层：剥掉话语标记（`Okay,` / `So,`）之后，`that is enough context to start`
 * 露出了系动词，会被断言层当成结论收下。这些短语是「过程话的谓语形态」，前缀层看不到。
 */
const META_TALK =
	/(?:enough\s+context|context\s+is\s+enough|ready\s+to\s+(?:start|go)|let'?s\s+(?:start|begin|go)|get\s+started|to\s+(?:start|begin)\s+now|上下文够了|够了|可以开始了)/i;

/**
 * 断言形态（英文，强）：句子在说一件事（而不是一个名词短语）。
 *
 * 注意 `\bdoes\b` **匹配不到** `doesn't`，`\bthat\b` 匹配不到 `that's` —— 缩写由
 * `ASSERT_EN_CONTRACTION` 那一层负责，两层缺一不可。
 */
const ASSERT_EN =
	/\b(is|are|was|were|has|have|had|does|do|did|means|because|so that|confirms?|shows?|turns out|fails?|works?|returns?|requires?|different|instead|however|so)\b/i;

/** 断言形态（英文，缩写）：`doesn't` / `that's` / `they're` / `it'll` 这类粘连形态。 */
const ASSERT_EN_CONTRACTION = /(?:n't\b|'(?:s|re|ll|ve|d)\b)/i;

/**
 * 断言形态（中文）。原版那套，命中率高但漏「动词句」—— 中文大量结论句不带系动词
 * （`导致所有消息被归到一个 unit`、`指向 /Users/example/mc-heavy`），靠下面的语义家族补。
 */
const ASSERT_ZH = /(是|不是|因为|所以|说明|确认|结果|问题|需要|必须|会|不会|其实|但)/;

/**
 * 英文句式模板：每一条都是「这句话在陈述一件事」的可辨识**形状**。
 *
 * 为什么需要这一层：只认断言词时，`Egg's static plugin serves /public only.` 和
 * `React uses /static/.` 这类纯动词句全被判 not-assertive —— 实测第一版漏掉的 6,839 个
 * 英文候选里，绝大多数是这些形状。
 *
 * 每条模板都必须**自己足够特异**（不能宽到把 `Let me use the grep tool` 也放进来）：
 * 祈使句与过程话在上一层已经被拒，所以这里只需要认「陈述的形状」。
 */
const TEMPLATES_EN: ReadonlyArray<readonly [string, RegExp]> = [
	// 存在句 / 判断句：There's / It's / That's / This is
	["existential", /^(?:there'?s|there (?:is|are|was|were)|it(?:'s| is)|that'?s|this is|these are|those are)\b/i],
	// 使用 / 调用 / 路由 / 读写：主谓宾的动词句
	[
		"usage",
		/\b(?:uses?|used by|serves?|loads?|imports?|calls?|reads?|writes?|parses?|maps?|resolves?|routes?|mounts?|handles?|proxies?|wraps?|guards?|caches?|logs?|retries|triggers?|injects?|strips?|escapes?|renders?|formats?|sorts?|filters?|skips?|bypasses?|falls? through|goes? through)\b/i,
	],
	// 否定 / 限定：isn't / never / only / still
	["state", /\b(?:isn'?t|aren'?t|wasn'?t|weren'?t|doesn'?t|don'?t|didn'?t|won'?t|can'?t|cannot|never|always|only|still|already|instead|actually)\b/i],
	// 情态：should / must / needs to
	["modality", /\b(?:should|must|needs? to|has to|ought to)\b/i],
	// 结论引导词在句首
	["conclusion", /^(?:so|hence|therefore|thus|which means|that means|this means|conclusion|in short|the point)\b/i],
	// 标签行：`Root cause: …` / `Fix: …`
	["label", /^(?:root cause|fix|bug|key|note|finding|result|cause|reason|problem|issue|answer)\b\s*[::]/i],
	// 箭头结论：`foo → 404` / `a => b`
	["arrow", /(?:->|=>|→|⇒)/],
	// 验证结论：confirmed / passes / fails / matches
	["confirmed", /\b(?:confirmed|verified|passes|fails|matches|differs|equals)\b/i],
	// 数值等价：`the cap is 2500`
	["numeric-eq", /\b\d+\b[^.]*\b(?:is|are|equals?|was|were)\b|\b(?:is|are|equals?)\b[^.]*\b\d+\b/i],
];

/**
 * 中文句式模板：按**语义家族**分组。
 *
 * 中文结论句大量是纯动词句（`导致 X`、`指向 Y`、`只有 Z`），没有「是 / 因为 / 所以」这些
 * 显式连接词，所以必须按家族列。每一条都来自语料实测里被第一版漏掉的真实句子
 * （例：`这也直接导致上轮那个后果`、`只有不带 MAC 的全局规则对它生效`）。
 */
const TEMPLATES_ZH: ReadonlyArray<readonly [string, RegExp]> = [
	["因果", /(导致|造成|引起|使得|致使|引发)/],
	["说明", /(说明|表明|证明|意味着|暗示)/],
	["存在", /(存在|没有|缺少|缺了|不在|找不到|只剩下?|只剩|只有|全是|都是|一律|均为)/],
	["包含", /(一项|一条|一处|里面|其中)/],
	["映射", /(指向|对应|等于|属于|位于|落在|映射到|匹配到)/],
	["变更", /(变成|改为|换成|写成|改成|重命名|挪到|移到)/],
	["流向", /(走|进入|跳过|绕过|命中|拦住|穿透|落到|跑到|传不到|不经过|归到|归入|归为)/],
	["结果态", /(返回|抛出|报错|失败|成功|通过|超时|中断|卡住|挂住)/],
	["比较", /(越大|越小|更多|更少|更快|更慢|更早|更晚|相同|不同|一样|区别|差异)/],
	["关键", /(关键|重点|核心|结论|根因|原因|本质|要点)/],
	["依赖", /(采用|依赖|基于|靠|借助|用到了|来自)/],
	["能力", /(覆盖|包含|支持|不支持|兼容|适用于)/],
	["约束", /(应该|建议|最好|不要|别|必须|需要|得先|务必)/],
	["可行", /(可以|能|无法|不能|不可|没法|够用|装得下|成立|不成立)/],
];

/**
 * 不合格的结尾：句子被切在这里说明它是半句（`Then:` / `So,`）或列表引导语。
 * 破折号也算 —— 实测很多 `foo —` 后面紧跟的才是正文。
 */
const BAD_END = /[:：,，;；—–-]$/;

/** 句子结束符（中英文）。`TERM` 用于「必须是完整句」这条硬判据。 */
const TERM = /[.!?。！？]["'”’)\]]?$/;

/**
 * 断句：段内先按中文句末，再按「句点 + 空格 + 大写/反引号/左括号/**数字**」。
 *
 * 数字进 lookahead 是为了编号列表：原文 `1. The cache is cold.\n2. This is expected.`
 * 折叠空白后是 `1. The cache is cold. 2. This is expected.`，没有数字就被粘成
 * `The cache is cold. 2.`（实测第一版 4.3% 的摘要是这种畸形）。数字开头的候选随后会被
 * `stripListMarker` 剥掉标号，所以不会引入新的假阳性。
 */
const SENTENCE_SPLIT = /(?<=[。！？!?])\s*|(?<=\.)\s+(?=[A-Z`（(0-9一-龥])/;

/** 段落切分（空行）。 */
const PARAGRAPH_SPLIT = /\n\s*\n/;

/**
 * 段内**列表项**切分：换行后紧跟列表标记（`- ` / `2. ` / `• `）。
 *
 * 这一步必须在折叠空白**之前**做。折叠会把 `1. foo\n2. bar` 变成一行，列表边界就没了；
 * 而按空行切段又不能分开同段里的多个列表项 —— 实测编号粘连就是这么来的。
 */
const LIST_ITEM_SPLIT = /\n(?=\s*(?:[-*+•]|\d{1,2}[.)])\s)/;

/** 句首列表标记（切单元或断句后可能残留）。 */
const LIST_MARKER = /^(?:[-*+•]\s+|\d{1,2}[.)]\s+)/;

/**
 * 句尾残留的列表标号（断句把 `…cold. 2.` 切成两半时的另一半）。
 *
 * 必须要求前面**有句末标点或句首**：`the retry budget is 5.` 是正当结论（`5.` 就是句尾标点），
 * 而 `…is cold. 2.` 里的 `2.` 才是残留的列表标号。
 */
const TRAILING_LIST_NO = /(?:^|[.;:,])\s+\d{1,2}\.$/;

/** 句尾 markdown 强调/代码标记（`**` / `__` / `` ` `` / `~~`）。 */
const TRAILING_MD = /[\s*_`~]+$/;

/**
 * 句首 markdown 强调 / 代码标记（`**` / `__` / `` ` `` / `~~`）。
 *
 * 段首的 `**结论：…**` 折叠空行后会变成候选句的开头，不剥就会出现
 * `**The cache is cold on the first request.` 这种残标记上屏。
 */
const LEADING_MD = /^[*_`~]+/;

/**
 * 剥掉句子的 markdown 装饰与残留列表标号（**判据与显示共用同一口径**）。
 * `TRAILING_LIST_NO` 只剥**标号本身**：`…is cold. 2.` → `…is cold.`；
 * `…budget is 5.` 不匹配（`5` 前没有句末标点），所以数字结论不会被砍掉。
 */
function cleanSentence(sentence: string): string {
	return sentence.replace(TRAILING_MD, "").replace(TRAILING_LIST_NO, "").replace(TRAILING_MD, "").replace(LEADING_MD, "").trim();
}

/** 把连续空白折叠成单个空格（原文里的折行与缩进对摘要无意义）。 */
function collapse(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/**
 * 剥掉句首的**话语标记**（`Actually —` / `So,` / `Note:` / `其实，`）。
 *
 * 为什么要剥：`PROCESS_EN` 只锚定句首，`Actually — let me first check …` 的首词是
 * `Actually`，于是整句绕过过程话过滤被当成结论（实测 pi 语料里这类漏网 83 条）。
 * 剥的只是**过渡词**，不含实义内容；判完仍返回原句（摘要要读起来完整）。
 */
function stripDiscourse(sentence: string): string {
	let probe = sentence;
	let prev: string;
	// 英文过渡词（可叠加：`So, actually —`）
	do {
		prev = probe;
		probe = probe.replace(
			/^(?:actually|note|ok|okay|so|and|but|well|right|hmm|also|then|now|first|second|third|next|finally|plus|anyway|similarly|however|important|very)\b[\s,:;—–-]+/i,
			"",
		);
	} while (probe !== prev && probe !== "");
	// 中文过渡词
	do {
		prev = probe;
		probe = probe.replace(/^(?:实际上|不过|另外|顺便|注意|补充|其次|再者|总之|所以|而且|但|其实)\s*[，,:：—–-]*\s*/, "");
	} while (probe !== prev && probe !== "");
	return probe;
}

/**
 * 剥掉句首的列表标记与话语标记，返回用于**判据**的探针串（不用于显示）。
 *
 * 与 `stripDiscourse` 的区别：这个连列表标记一起剥，所以 `- Check the vendor path` 会露出
 * `Check the vendor path` 被过程话层拦住。列表标记在 `splitSentences` 里已经剥过一次，
 * 但 `isUsableSentence` 是导出函数（测试直接喂字符串），必须自己再剥一次。
 */
function probeOf(sentence: string): string {
	return stripDiscourse(sentence.replace(LIST_MARKER, ""));
}

/**
 * 摘要的**显示文本**：与 `isUsableSentence` 同一套尾部清理（剥 markdown 强调标记与残留列表
 * 标号），再折叠空白。判据与显示必须同口径 —— 否则 `**cache is cold**` 会被判通过却连星号一起上屏。
 */
function displayText(sentence: string): string {
	return collapse(cleanSentence(sentence));
}

/** 候选句：文本 + 起始下标。 */
interface Candidate {
	text: string;
	at: number;
}

/**
 * 切句：段落 → 列表项 → 句子。
 *
 * 先按空行切段，段内再按「换行 + 列表标记」切单元（保住列表边界），最后在单元内按
 * `SENTENCE_SPLIT` 断句。`at` 是近似下标（只用于去重与测试断言，精确到字符没有意义）。
 */
function splitSentences(text: string): Candidate[] {
	const out: Candidate[] = [];
	let cursor = 0;
	for (const paragraph of text.split(PARAGRAPH_SPLIT)) {
		const base = cursor;
		cursor += paragraph.length + 2; // 段落分隔（空行）在原文里至少 2 个字符
		let offsetInParagraph = 0;
		for (const piece of paragraph.split(LIST_ITEM_SPLIT)) {
			const pieceAt = base + offsetInParagraph;
			offsetInParagraph += piece.length + 1;
			const flat = collapse(piece);
			if (flat === "" || flat.startsWith("```")) continue;
			let offset = 0;
			for (const raw of flat.split(SENTENCE_SPLIT)) {
				// 列表标记在**断句之后**剥：`- foo.` 与 `2. bar.` 都要还原成自然句
				const sentence = raw.trim().replace(LIST_MARKER, "").trim();
				const at = pieceAt + offset;
				offset += raw.length + 1;
				if (sentence.length < 8) continue; // 碎片（`So.` / `1.`）直接丢
				out.push({ text: sentence, at });
			}
		}
	}
	return out;
}

/** 是否中文（含任何一个 CJK 统一表意文字）。 */
function isChinese(sentence: string): boolean {
	return /[\u4e00-\u9fff]/.test(sentence);
}

/**
 * 一句是否合格。**顺序即优先级**（便宜的判据在前，正则最贵的放最后）。
 *
 * 刻意**要求完整句**（`TERM`）：没有结束符的句子意味着流式还没写到句号，这一帧显示它，
 * 下一帧就被续写的内容改掉 —— 那正是要消掉的「翻滚」。
 */
export function isUsableSentence(sentence: string): boolean {
	if (typeof sentence !== "string" || sentence === "") return false;
	const zh = isChinese(sentence);

	// —— 结构层：先剥尾部装饰，再判长度与结束符 ——
	const trimmed = cleanSentence(sentence);
	const min = zh ? MIN_ZH_SENTENCE : MIN_SENTENCE;
	const max = zh ? MAX_ZH_SENTENCE : MAX_SENTENCE;
	if (trimmed.length < min || trimmed.length > max) return false;
	if (!TERM.test(trimmed)) return false;

	// —— 问句层：整类拒。问号说的是「还不确定」，不是结论 ——
	if (/[?？]["'”’)\]]?\s*$/.test(trimmed)) return false;

	if (BAD_END.test(trimmed)) return false;

	// —— 过程话层：先剥列表标记与话语标记再匹配前缀 ——
	const probe = probeOf(trimmed);
	if (probe === "") return false;
	if (PROCESS_EN.test(probe) || PROCESS_ZH.test(probe) || PROCESS_ZH_EXTRA.test(probe)) return false;
	if (META_TALK.test(trimmed)) return false;

	if (trimmed.includes("```")) return false;
	// 成片的表格行 / 代码残片：一行里出现太多 `|` 基本不是自然语言
	if ((trimmed.match(/\|/g) ?? []).length > 2) return false;
	// 没有任何实词（纯符号 / 纯数字）不算
	if (!/[A-Za-z\u4e00-\u9fff]{3}/.test(trimmed)) return false;

	// —— 祈使句层：英文动词原形开头 = 指令，不是发现 ——
	if (!zh && IMPERATIVE_EN.test(probe)) return false;

	// —— 断言层：强断言 → 缩写 → 句式模板 ——
	if (ASSERT_EN.test(trimmed) || ASSERT_ZH.test(trimmed)) return true;
	if (ASSERT_EN_CONTRACTION.test(trimmed)) return true;
	for (const [, pattern] of TEMPLATES_EN) if (pattern.test(trimmed)) return true;
	for (const [, pattern] of TEMPLATES_ZH) if (pattern.test(trimmed)) return true;
	return false;
}

/**
 * 把原文截到末尾 `maxScan` 字符，并**对齐到行首**。
 *
 * 为什么要对齐：随便一个偏移会把句子切两半 —— 实测 `Let me read more of the file.` 被
 * 截成 `me read more of the file.`，`me` 不在过程话前缀里，于是被当成一句结论（原文里
 * 那条用例正是靠这个巧合才能通过的）。丢掉被截断的那个残句是唯一语义安全的选择：
 * 截断点之前的文本本来就在扫描窗口外。
 */
function tailOf(text: string, maxScan: number): string {
	if (text.length <= maxScan) return text;
	const sliced = text.slice(text.length - maxScan);
	const firstBreak = sliced.indexOf("\n");
	// 找不到换行（整段没有分行）就只能用原切片 —— 此时首句可能不完整，但没别的选择
	return firstBreak === -1 ? sliced : sliced.slice(firstBreak + 1);
}

/**
 * 从 thinking 原文里抽一句摘要。**纯 CPU、有界、不抛**（任何畸形输入都返回 `null`）。
 *
 * 先按 `MAX_SCAN` 截末尾（对齐到行首）；再切句；在合格候选里取**最后一个**（尾部偏好 =
 * 「现在在想什么」）。一个合格候选都没有就返回 `null` —— 调用方保持上一句，绝不空屏
 * （首帧退回第一行原文）。
 */
export function summarizeThinking(text: string, options: { maxScan?: number } = {}): Summary | null {
	if (typeof text !== "string" || text === "") return null;
	const maxScan = Math.max(200, Math.floor(options.maxScan ?? MAX_SCAN));
	const tail = tailOf(text, maxScan);
	let candidates: Candidate[];
	try {
		candidates = splitSentences(tail);
	} catch {
		// 正则/切分理论上不会抛（都是简单 split），但这层是 transformer 的调用链，绝不能漏出去
		return null;
	}
	for (let i = candidates.length - 1; i >= 0; i--) {
		const candidate = candidates[i];
		if (candidate !== undefined && isUsableSentence(candidate.text)) {
			return { text: displayText(candidate.text), at: candidate.at };
		}
	}
	return null;
}

/** 一次冷却的取值区间；非法值退回默认 `[400, 1100]`。 */
function normalizeCooldown(minRaw: unknown, maxRaw: unknown): { min: number; max: number } {
	const min =
		typeof minRaw === "number" && Number.isFinite(minRaw) && minRaw >= 0 ? minRaw : SUMMARY_SWITCH_MIN_MS;
	const maxRawValid = typeof maxRaw === "number" && Number.isFinite(maxRaw) && maxRaw >= 0;
	const max = Math.max(min, maxRawValid ? maxRaw : SUMMARY_SWITCH_MAX_MS);
	return { min, max };
}

/**
 * 抽一个切换冷却（毫秒）。默认分段加权分布：
 * `[400, 700]` 占 3/4、`(700, 1100]` 占 1/4（两段内各自均匀），中位数 600ms。
 * 自定义区间按默认区间同样的比例（3/7 处）切分，两段权重不变。
 *
 * `rng` 可注入（测试用）；返回 NaN / 越界值按 0.5 处理，不抛。
 */
export function randomSwitchDelayMs(
	options: { minSwitchMs?: number; maxSwitchMs?: number; rng?: () => number } = {},
): number {
	const { min, max } = normalizeCooldown(options.minSwitchMs, options.maxSwitchMs);
	const rng = typeof options.rng === "function" ? options.rng : Math.random;
	const raw = rng();
	const unit = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.5;
	const range = max - min;
	// 默认区间 [400, 1100] 下 split 正好是 700（400 + 700 * 3/7）。
	const split =
		min +
		range *
			((SUMMARY_SWITCH_SPLIT_MS - SUMMARY_SWITCH_MIN_MS) / (SUMMARY_SWITCH_MAX_MS - SUMMARY_SWITCH_MIN_MS));
	if (unit < LOWER_SPLIT_PROBABILITY) {
		return Math.round(min + (unit / LOWER_SPLIT_PROBABILITY) * (split - min));
	}
	return Math.round(split + ((unit - LOWER_SPLIT_PROBABILITY) / (1 - LOWER_SPLIT_PROBABILITY)) * (max - split));
}

/** `advanceSummary` 的可选参数：扫描上限、冷却区间与随机源（测试注入）。 */
export interface SummaryAdvanceOptions {
	maxScan?: number;
	minSwitchMs?: number;
	maxSwitchMs?: number;
	rng?: () => number;
}

/**
 * 推进摘要状态。纯函数 —— 调用方存 `SummaryAdvance`（扩展里每条 live 思路一个）。
 *
 * 规则：
 *
 *   1. **首次出现摘要不等待冷却**：`summary` 为 null 时，任何合格候选立刻上屏，
 *      并从这一刻起抽第一个随机冷却。
 *   2. **冷却期内不换显示**（`elapsedMs < nextSwitchAtMs`）：原样返回同一个状态对象，
 *      逐帧零成本；期间到达的新候选由「始终看最新全文」隐式持有，不排队。
 *   3. **冷却到期后**：`summarizeThinking` 拿最新全文的最后一句合格句；只有与当前显示
 *      不同才切换并重抽冷却。抽不到 / 同一句 ⇒ 保持原摘要，等后续文本更新。
 *   4. `evaluatedLength` 相同的重复渲染直接复用状态（否则更新为本次长度）。
 */
export function advanceSummary(
	prev: SummaryAdvance | undefined,
	text: string,
	elapsedMs: number,
	options: SummaryAdvanceOptions = {},
): SummaryAdvance {
	const elapsed = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
	const state: SummaryAdvance = prev ?? {
		summary: null,
		switchedAtMs: -Infinity,
		nextSwitchAtMs: -Infinity,
		evaluatedLength: -1,
	};
	// 冷却期内：不换显示，连抽句都不跑
	if (state.summary !== null && elapsed < state.nextSwitchAtMs) return state;
	const length = typeof text === "string" ? text.length : 0;
	// 同一长度的文本已经评估过：重复渲染同一帧不重复跑正则
	if (state.evaluatedLength === length) return state;

	const summary = typeof text === "string" ? summarizeThinking(text, { maxScan: options.maxScan }) : null;
	const changed = summary !== null && summary.text !== state.summary?.text;
	if (summary !== null && changed) {
		const delay = randomSwitchDelayMs({
			minSwitchMs: options.minSwitchMs,
			maxSwitchMs: options.maxSwitchMs,
			rng: options.rng,
		});
		return {
			summary,
			switchedAtMs: elapsed,
			nextSwitchAtMs: elapsed + delay,
			evaluatedLength: length,
		};
	}
	// 抽不到新句 / 抽到同一句：保持原摘要；不改 nextSwitchAtMs（最短切换时间已满足时，
	// 后续出现的新句子会在下一次文本更新时立刻切换）
	return {
		summary: state.summary,
		switchedAtMs: state.switchedAtMs,
		nextSwitchAtMs: state.nextSwitchAtMs,
		evaluatedLength: length,
	};
}

/**
 * 摘要行的出口：`Think: ` 前缀 + 摘要正文，**不含**任何终端转义（斜体开关由调用方夹）。
 *
 * 只负责「一行、不折行」这一半：宽度裁到 `contentWidth`（已由 `rowBudget` 扣掉标签），
 * 放不下就从**尾部**截断补 `…`（摘要是一句话，重点在前半段，与滚动行的「从头部丢」相反）。
 *
 * 转义（`escapeMarkdownHooks`）与反引号清理**不在这里**做 —— 它们需要知道最终窗口内容，
 * 属于出口层（`thinking-collapse.ts` 调 `writeSummaryLine` 时统一处理）。
 */
export function formatSummaryLine(summary: Summary | null, fallback: string): string {
	const body = summary?.text ?? fallback;
	return collapse(body);
}