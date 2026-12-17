/**
 * Pure prototype-patch logic for removing thinking blocks before pi-tui builds the component tree.
 * No pi imports, so `node --test` can exercise the wrapper with a fake prototype.
 */

const PATCH_KEY = Symbol.for("litellm-any.pi-thinking-hidden.patched");

type ContentBlock = { type?: unknown };
export type MessageWithContent = { content?: unknown };
export type UpdateContent = (this: unknown, message: MessageWithContent, ...rest: unknown[]) => unknown;
export type PatchablePrototype = {
	updateContent?: UpdateContent;
	[PATCH_KEY]?: boolean;
};

/**
 * Install the pre-render filter. A malformed message / host version without `updateContent` is left
 * byte-for-byte alone. The symbol marker makes reloads idempotent and prevents wrapper stacking.
 */
export function installThinkingContentFilter(prototype: PatchablePrototype): boolean {
	if (prototype[PATCH_KEY]) return false;
	const original = prototype.updateContent;
	if (typeof original !== "function") return false;
	prototype[PATCH_KEY] = true;
	prototype.updateContent = function patchedUpdateContent(
		this: unknown,
		message: MessageWithContent,
		...rest: unknown[]
	): unknown {
		const content = Array.isArray(message?.content) ? message.content : undefined;
		if (content === undefined || !content.some((block) => (block as ContentBlock | null)?.type === "thinking")) {
			return original.call(this, message, ...rest);
		}
		const visible = content.filter((block) => (block as ContentBlock | null)?.type !== "thinking");
		return original.call(this, { ...message, content: visible }, ...rest);
	};
	return true;
}
