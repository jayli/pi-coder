/**
 * connect 边框着色：接管编辑器实例的 `borderColor` 字段。
 *
 * pi 的 InteractiveMode 通过 `editor.borderColor = theme.getThinkingBorderColor(level)`
 * （bash 模式换成 `getBashModeBorderColor()`）来画输入框上下边框，并且会在 thinking 档位、
 * bash 模式、主题切换时反复重新赋值。所以不能只在渲染时改一次——要把 `borderColor` 改成
 * accessor：
 *   - setter 只记住 pi 最近赋的「原始着色函数」；
 *   - getter 返回一个稳定包装：当前连接有槽位时用**当前主题**的 `fg(slot, text)` 着色，
 *     否则退回原始着色函数（pi 自己最新的那个）。
 * 这样连接期间换 thinking 档位 / 进 bash 模式 / 换皮肤都仍然是连接色；断开后立刻回到 pi
 * 最新的原始色。渲染 tick 里不能抛异常：主题缺失或 fg 抛错都退回原始值。
 *
 * 纯逻辑模块：不 import pi，编辑器与主题都是结构化接口，可 `node --test` 直跑。
 */

/** 跨模块实例的幂等标记（同一编辑器重复安装只更新取色函数，不嵌套）。 */
export const BORDER_OVERRIDE = Symbol.for("pi.connect.borderOverride");

export type BorderThemeLike = {
	fg(slot: string, text: string): string;
};

/** 可被接管的编辑器最小形状：`borderColor` 是可读写的着色函数字段。 */
export type BorderEditorLike = {
	borderColor?: (text: string) => string;
};

type OverrideState = {
	original: ((text: string) => string) | undefined;
	wrapper: (text: string) => string;
	getSlot: () => string | undefined;
	getTheme: () => BorderThemeLike | undefined;
};

type EditorWithState = BorderEditorLike & { [BORDER_OVERRIDE]?: OverrideState };

const identity = (text: string): string => text;

/**
 * 安装/更新 borderColor 覆盖。`getSlot` 与 `getTheme` 每次渲染时现调用（单值在连接变化时
 * 变、主题在 `/theme` 时变）。重复调用不嵌套，只替换取色函数（保留已记录的原始值）。
 */
export function installBorderOverride(
	editor: BorderEditorLike,
	getSlot: () => string | undefined,
	getTheme: () => BorderThemeLike | undefined,
): void {
	const holder = editor as EditorWithState;
	const existing = holder[BORDER_OVERRIDE];
	if (existing) {
		existing.getSlot = getSlot;
		existing.getTheme = getTheme;
		return;
	}

	const state: OverrideState = {
		// 安装前已有的值（可能是 pi 的 thinking 着色函数，也可能尚未赋值）
		original: typeof editor.borderColor === "function" ? editor.borderColor : undefined,
		wrapper: identity,
		getSlot,
		getTheme,
	};
	state.wrapper = (text: string): string => {
		const slot = state.getSlot();
		if (slot !== undefined && slot !== "") {
			const theme = state.getTheme();
			if (theme) {
				try {
					return theme.fg(slot, text);
				} catch {
					// 槽位在当前皮肤里拿不到（换肤后旧槽失效）：退回原始色
				}
			}
		}
		return (state.original ?? identity)(text);
	};
	holder[BORDER_OVERRIDE] = state;

	Object.defineProperty(holder, "borderColor", {
		configurable: true,
		enumerable: true,
		get(): (text: string) => string {
			return state.wrapper;
		},
		set(next: unknown): void {
			// pi（或编辑器工厂）重新赋值：只更新原始函数，连接色由 wrapper 现算
			state.original = typeof next === "function" ? (next as (text: string) => string) : undefined;
		},
	});
}
