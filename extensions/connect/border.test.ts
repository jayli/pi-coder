/**
 * connect/border.ts 的纯逻辑单测：接管编辑器的 borderColor（getter/setter），
 * 有连接槽位时用当前主题 fg 着色，断开后恢复 pi 最新赋的原始值，重复安装不嵌套。
 *
 *   node --test clients/pi/extensions/connect/border.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import { BORDER_OVERRIDE, installBorderOverride, type BorderThemeLike } from "./border.ts";

type FakeEditor = {
	borderColor?: (text: string) => string;
	borderColorWrites?: string[];
};

const TAG = (text: string): string => `<${text}>`;
const makeTheme = (label: string, throws = false): BorderThemeLike => ({
	fg: (slot: string, text: string) => {
		if (throws) throw new Error("Unknown theme color: " + slot);
		return `[${label}:${slot}:${text}]`;
	},
});

test("安装后：有槽位用主题 fg 着色；没槽位返回原始值；setter 更新原始值", () => {
	const editor: FakeEditor = { borderColor: TAG };
	let slot: string | undefined = "accent";
	const theme = makeTheme("t");
	installBorderOverride(editor, () => slot, () => theme);
	const access = editor as unknown as { borderColor: (text: string) => string };

	// 编辑器的原始赋值（constructor / pi）发生在安装之后
	editor.borderColor = (text: string) => `<orig1:${text}>`;
	assert.equal(access.borderColor("x"), "[t:accent:x]", "有槽位时用主题 fg");

	// pi 后来重新赋值（thinking 档位变化 / bash 模式）→ 仍用槽位色，但原始值被记住
	editor.borderColor = (text: string) => `<orig2:${text}>`;
	assert.equal(access.borderColor("x"), "[t:accent:x]", "重新赋值不改连接色");

	// 断开（槽位清空）→ 恢复 pi 最新赋的值，而不是安装时那个
	slot = undefined;
	assert.equal(access.borderColor("x"), "<orig2:x>", "断开恢复最新原始值");

	// 又连上（换了槽位）→ 新槽位
	slot = "success";
	assert.equal(access.borderColor("x"), "[t:success:x]");
});

test("没有原始 borderColor（undefined）时：无槽位返回原样文本", () => {
	const editor: FakeEditor = {};
	installBorderOverride(editor, () => undefined, () => makeTheme("t"));
	const access = editor as unknown as { borderColor: (text: string) => string };
	assert.equal(access.borderColor("abc"), "abc");
});

test("主题缺失 / fg 抛异常时退回原始值（渲染 tick 不能抛）", () => {
	const editor: FakeEditor = { borderColor: TAG };
	let theme: BorderThemeLike | undefined = undefined;
	installBorderOverride(editor, () => "accent", () => theme);
	const access = editor as unknown as { borderColor: (text: string) => string };
	assert.equal(access.borderColor("x"), "<x>", "没主题 → 原始值");

	theme = makeTheme("t", true);
	assert.equal(access.borderColor("x"), "<x>", "fg 抛异常 → 原始值");
});

test("重复安装幂等：不嵌套，且更新的是取色函数（getSlot / getTheme 可重新绑定）", () => {
	const editor: FakeEditor = { borderColor: TAG };
	let slot: string | undefined = "accent";
	installBorderOverride(editor, () => slot, () => makeTheme("t1"));
	const first = editor.borderColor;
	// 再装一次（不同取色函数）→ 同一 accessor 但改用新的取色
	installBorderOverride(editor, () => slot, () => makeTheme("t2"));
	assert.equal(editor.borderColor, first, "同一 accessor 引用");
	const access = editor as unknown as { borderColor: (text: string) => string };
	assert.equal(access.borderColor("x"), "[t2:accent:x]", "新的 getTheme 生效");
	slot = "warning";
	assert.equal(access.borderColor("x"), "[t2:warning:x]", "每次读取走最新 getSlot");
});

test("原始 borderColor 在安装前就存在时也保留它作为回退", () => {
	const editor: FakeEditor = { borderColor: (text: string) => `<pre:${text}>` };
	installBorderOverride(editor, () => undefined, () => makeTheme("t"));
	const access = editor as unknown as { borderColor: (text: string) => string };
	assert.equal(access.borderColor("x"), "<pre:x>");
});

test("BORDER_OVERRIDE 是一个稳定的 symbol 名（跨模块实例的幂等标记）", () => {
	assert.equal(typeof BORDER_OVERRIDE, "symbol");
	assert.equal(String(BORDER_OVERRIDE), "Symbol(pi.connect.borderOverride)");
});
