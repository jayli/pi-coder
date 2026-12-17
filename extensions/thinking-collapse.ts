/**
 * Remove thinking blocks from the interactive conversation body.
 *
 * Live thinking is rendered by `working-indicator` inside the spinner. Filtering happens before
 * pi's `AssistantMessageComponent` sees the message: an empty markdown transformer still leaves a
 * Markdown component and its paragraph spacer in the layout. Session storage and model context are
 * untouched; only the display child list is filtered.
 */

import { AssistantMessageComponent } from "@earendil-works/pi-coding-agent";
import {
	installThinkingContentFilter,
	type PatchablePrototype,
} from "./thinking-collapse/hide-content.ts";

export default function hideThinkingContent(): void {
	installThinkingContentFilter(AssistantMessageComponent.prototype as unknown as PatchablePrototype);
}
