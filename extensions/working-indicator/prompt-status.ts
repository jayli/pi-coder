/**
 * working-indicator → statusline 的跨扩展状态键。
 *
 * working-indicator 负责压平提示词、必要时异步请模型压成一句，同时发布当前段的 token /
 * 时长读数；statusline 负责把两者排到 footer 的专用第三行。值本身是未展示的纯文本（空值由
 * 发布侧清掉），因此这里只固定键名，不在两边各写一份字面量。
 */
export const PROMPT_STATUS_KEY = "working-prompt";
export const WORKING_STATS_STATUS_KEY = "working-stats";
