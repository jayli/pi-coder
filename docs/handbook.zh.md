# Pi Coding Agent 全局配置模板

pi（`@earendil-works/pi-coding-agent`）的全局配置与扩展脚本快照，作为本机 pi 环境的模板标准。
本机装的是 pi **1.5.2** + `pi-web-access` **0.47.0** + `pi-subagents` **0.88.1**
+ `superpowers` **7.0.2**（git 包，见下文；2026-11-15 从 6.4.2 升级）。

> 上文那行版本号来自 2026-11-14 的实机快照（`pi --version`、
> `node -p "require('$HOME/.pi/agent/npm/node_modules/<pkg>/package.json').version"`），
> 正文里其他段落写到的旧版本号（0.77.0 / 0.38.0 等）是当时实测的记录，保留原样作为历史。
> **2026-11-15 superpowers 已升级到 7.0.2**：fork 合入上游 v7.0.2（merge `8bdadc6`）并推到 GitHub，
> `pi update --extension git:github.com/jayli/superpowers` 把安装目录从 `7da0928` 移到 `8bdadc6`。
> 其余三个版本号仍是 2026-11-14 的快照值。

pi 是接入本网关的第四个客户端：它走 `/v1/messages`（Anthropic Messages API），因此和 Claude Code
一样绑定 **claude 路由**的模型。快照里只有一个自定义 provider `litellm-any`，指向本机 996 端口的
adapter（局域网别的机器用则换成网关主机 LAN IP）。

与 `clients/codex`、`clients/opencode` 那几个 profile skill 不同，这里**没有安装脚本**：
只有文件快照和这份说明，装回本机靠手动 `cp`。

## 目录映射与安装

| 本仓库 | 真实路径 |
| --- | --- |
| `AGENTS.md` | `~/.pi/agent/AGENTS.md`（机器全局行为规则） |
| `AGENTS.core.md` | `~/.pi/agent/AGENTS.core.md`（`AGENTS.md` 的蒸馏版核心铁律，约 7.8KB；`extensions/core-rules/` 读它并中途重注入。**缺失则扩展静默跳过**） |
| `config/settings.json` | `~/.pi/agent/settings.json` |
| `config/models.json` | `~/.pi/agent/models.json` |
| `config/mcp.json` | `~/.pi/agent/mcp.json`（MCP 服务器，**pi 内置** `builtin:mcp` 读它；不装就没有 MCP 工具） |
| `config/web-search.json` | `~/.pi/agent/web-search.json`（`pi-web-access` 自己的配置） |
| `config/voice.json` | `~/.pi/agent/voice.json`（语音播报：音色 / 语速 / 字数上限 / 是否播问句 / 口播摘要四项；摘要默认每一轮都做。**阿里云口播的 Key 不在这里** —— 它单独放在 `~/.config/litellm-any/apikey.json` 的 `aliyunKey`，用 `/voice key sk-xxx` 设置，不配就走系统 `say`） |
| `config/pi-statusline.json` | `~/.pi/agent/pi-statusline.json`（**已失效的遗留配置**：旧 npm statusline 包专用，留着只为随时换回那个包） |
| `config/thinkflow.json`（**本机有此文件，值与出厂默认相同 ⇒ 删掉也一样**） | `~/.pi/agent/thinkflow.json`：thinking 加载行的**动效模式**开关（`{ "scroll": false }`，见 `extensions/thinking-collapse.ts` 的 `/thinkflow`）。**默认就是 off = 摘要 spinner**（用户 2026-12-08 重新设计：这一行**不再承载流式文本**，而是一句滞定的摘要，每次换句后抽 [0.4s, 1.1s] 分段加权随机冷却（[0.4s, 0.7s] 占 3/4、(0.7s, 1.1s] 占 1/4，中位数 0.6s，与灯光趟边界解耦）；摘要从流式原文里**离线抽取**、不调模型，首帧抽不到就退回原文首行。细节见 `extensions/thinking-collapse.ts` 与 `thinking-collapse/summary.ts` 那两行）；`/thinkflow on` 才切成**水流滚动**（一条连续横向滚动的行，文字像水流从右往左涌进来、行尾永远是最新 token）。两种模式都恰好一行、都扣同样的右侧 `RIGHT_INSET`（3 列）留白。不写盘就不会有文件；`PI_THINKFLOW_CONFIG` 可换路径，`PI_THINKFLOW=on\|off` 只改初始值 |
| `extensions/*.ts` | `~/.pi/agent/extensions/` |
| `extensions/<name>/` | 同上（子目录形式：`<目录>/index.ts` 作入口，pi 支持 `extensions/*/index.ts`） |
| `extensions/sandbox-boundary/` | 同上（非 shell 工具的删除边界闸：只拦 apply_patch 的 Delete File，write/edit 不拦；与 bash 沙箱同一道白名单与同一套三档授权） |
| `themes/*.json` | `~/.pi/agent/themes/`（pi 全局主题目录） |

`config/settings.json` 是这台机器全局 settings 的镜像，**以本机实际配置为准**（改完 `~/.pi/agent/settings.json`
再 `cp` 过来），两个例外：**不带 `lastChangelogVersion`** —— 那是 pi 每次启动自己写的机器状态，留在快照里
必然持续漂移，2026-10-19 已删；**`theme` / `defaultModel` / `voice.enabled` 按本机现值同步**（2026-10-28 对齐到
`pi-coder-1337` / `deepseek-flash-qd` / `false`）。

在仓库根目录执行：

```bash
cp clients/pi/AGENTS.md                 ~/.pi/agent/AGENTS.md
cp clients/pi/AGENTS.core.md            ~/.pi/agent/AGENTS.core.md      # core-rules 扩展读的蒸馏版核心铁律（不装则该扩展静默不注入）
cp clients/pi/config/settings.json      ~/.pi/agent/settings.json
cp clients/pi/config/models.json        ~/.pi/agent/models.json
cp clients/pi/config/pi-statusline.json ~/.pi/agent/pi-statusline.json   # 可选：只有要回退到 npm statusline 包时才需要
cp clients/pi/config/mcp.json           ~/.pi/agent/mcp.json               # 可选：不装就没有 MCP 工具（见下文）
cp clients/pi/config/web-search.json    ~/.pi/agent/web-search.json
cp clients/pi/config/voice.json         ~/.pi/agent/voice.json           # 语音播报配置（不装则用内置默认：Tingting / 500 字 / 播问句 / 每轮都做口播摘要，模型 deepseek-flash-qd；阿里云音色 aliyunVoice 默认 longanhuan_v3.1，方言靠 aliyunInstruction 控制、默认空。可选：用 /voice key sk-xxx 把阿里云 Key 写进 ~/.config/litellm-any/apikey.json 的 aliyunKey，配了口播就走阿里云，不配就走裸机 say）
cp clients/pi/extensions/*.ts           ~/.pi/agent/extensions/
cp -R clients/pi/extensions/tool-diff          ~/.pi/agent/extensions/   # tool-diff.ts 的纯排版模块（无 index.ts，不会被当成扩展）
cp -R clients/pi/extensions/prompt-editor     ~/.pi/agent/extensions/   # prompt-editor.ts 的纯逻辑模块（无 index.ts，不会被当成扩展）
cp -R clients/pi/extensions/simple-task        ~/.pi/agent/extensions/   # 轻量任务清单（与 plan-mode 无耦合，可单独装）
cp -R clients/pi/extensions/recap              ~/.pi/agent/extensions/   # 依赖上一行的 gap.ts（跨目录相对 import）
cp -R clients/pi/extensions/rewind             ~/.pi/agent/extensions/
cp -R clients/pi/extensions/statusline         ~/.pi/agent/extensions/
cp -R clients/pi/extensions/auto-default-model ~/.pi/agent/extensions/
cp -R clients/pi/extensions/startup-logo       ~/.pi/agent/extensions/   # 顶部 pi 印记 logo（**静默 500ms 后做 1 秒对角波入场动画**：自右向左扫过 4×4 格子、从另一色相渐显到 accent；右侧标题行/cwd 跟着本行渐显；落定后与旧的静态 logo 逐字节相同）+ 标题行带模型/推理档位（每行缩进一格、不顶格；**印记下方留一条空行，提示行与说明段之间也留一条**（2026-11-01 加回））+ 说明段是一整句 `This pi harness is powered by latest @bachi/pi-coder`（**包名加粗走前景色，句子其余走 dim**；2026-11-01 换掉了之前的三行方块字形）+ 剪掉启动清单全部五段（只留诊断段）+ **启动时不再先闪 pi 自己的默认 logo**（工厂里静音 `shouldShowStartupHeader`，`PI_LOGO_BOOT_SUPPRESS=off` 可关）
cp -R clients/pi/extensions/ask-user-question  ~/.pi/agent/extensions/
cp -R clients/pi/extensions/subagent-log-guard ~/.pi/agent/extensions/
cp -R clients/pi/extensions/fenceless-code-block ~/.pi/agent/extensions/   # 子目录形式：纯逻辑在 render.ts（不 import pi，可单测）
cp -R clients/pi/extensions/user-message-bar   ~/.pi/agent/extensions/   # 同上：纯逻辑在 bar.ts
cp -R clients/pi/extensions/assistant-message-bar ~/.pi/agent/extensions/   # 同上：正文块行首 `•` + 左边距两格，纯逻辑在 bar.ts
cp -R clients/pi/extensions/session-list-bg    ~/.pi/agent/extensions/   # `/resume` 列表：选中行底色、正文去粗体换 accent、「`…` 之后没底色」修复、搜索框提示符改 `Search: `（纯逻辑在 row.ts / search-prompt.ts）
cp -R clients/pi/extensions/bash-command-collapse ~/.pi/agent/extensions/  # bash-command-collapse.ts 的伴生模块（sandbox.ts / allowlist.ts / abbrev-path.ts 是 live 代码，不是测试）与端到端渲染测试（无 index.ts，不会被当成扩展）
cp -R clients/pi/extensions/working-indicator  ~/.pi/agent/extensions/
cp -R clients/pi/extensions/glob-tool          ~/.pi/agent/extensions/   # `glob` 工具：候选集来自仓库清单（git ls-files），与 grep/find/ls 并列；接进 Explored 分组
cp -R clients/pi/extensions/explored-group     ~/.pi/agent/extensions/   # `Explored` 分组的纯逻辑与 registry（**bash-command-collapse.ts / read-path-collapse.ts / glob-tool 三者都 import 它**，只拷那几个文件而不拷这个目录，扩展会在加载期就报模块找不到）
cp -R clients/pi/extensions/plan-mode          ~/.pi/agent/extensions/   # Claude Code 式 plan mode（改绑 shift+tab，见下文）
cp -R clients/pi/extensions/sandbox-boundary   ~/.pi/agent/extensions/   # 删除边界闸（apply_patch 不走 shell，补 bash 沙箱管不到的那部分；write/edit 不拦；与 bash 沙箱共用三档授权与持久白名单）
cp -R clients/pi/extensions/voice              ~/.pi/agent/extensions/   # 语音播报最终结论（macOS say；配了阿里云的 Key 则走 qwen-audio-3.1-tts-flash；结论的 turn_end 立即触发、agent_settled 兜底、单槽后台播、可打断；口播期间在 statusline 主行末段显示 reporting）
cp -R clients/pi/extensions/core-rules         ~/.pi/agent/extensions/   # 全局 AGENTS.md 蒸馏版的中途重注入（纯判定在 decision.ts）
cp -R clients/pi/extensions/verify-loop        ~/.pi/agent/extensions/   # 验证闭环 + /goal 评估器（CC Stop hook / goal 同构；import ../recap/subagents.ts，依赖上一行已装 recap/）
cp -R clients/pi/extensions/memory             ~/.pi/agent/extensions/   # 类 CC auto-memory（索引+正文，索引机械派生；见下文）
cp -R clients/pi/extensions/codemode-tree      ~/.pi/agent/extensions/   # codemode 工具块的树形展示（捕获内置定义换渲染器；settings 需配 `-builtin:codemode`，见下文）
cp -R clients/pi/extensions/tool-search-tree   ~/.pi/agent/extensions/   # 内置 tool_search 工具块的树形展示（memory 同款；settings 需配 `-builtin:tool-search`）
cp -R clients/pi/extensions/mcp-tree           ~/.pi/agent/extensions/   # 任意 MCP 工具块的树形展示（registerToolRenderer 接管，无需改 settings、无需 `-builtin:`）
cp -R clients/pi/extensions/unknown-tool-tree  ~/.pi/agent/extensions/   # 兜底工具块（未注册的名字如 codemap + 注册了却没自带渲染器的工具）的树形展示（registerToolRenderer，只接 next() 给不出渲染器的块）
cp -R clients/pi/extensions/interrupt-marker   ~/.pi/agent/extensions/   # ESC 中止后把「用户中断」写进模型上下文（对齐 CC 的 [Request interrupted by user]）；纯逻辑在 core.ts
cp -R clients/pi/extensions/worktree           ~/.pi/agent/extensions/   # /worktree 把会话真正切进 <repo>/.worktrees/<名>（forkFrom + switchSession，statusline/原生工具/沙箱一起跟上）
# destructive-guard 已于 2026-09-24 从 live 退役（被 seatbelt 能力边界取代）、2026-09-27 从仓库删除（完整实现在 git 历史里）
mkdir -p ~/.pi/agent/themes && cp clients/pi/themes/*.json ~/.pi/agent/themes/

pi install npm:pi-web-access                # 外部包；装完必须配 web-search.json（见下文）
pi install npm:pi-subagents                 # 同上；默认零配置可用（watchdog 是 opt-in，模板 settings.json 已带配置，见下文 watchdog 一节）
pi install git:github.com/jayli/superpowers # 带扩展的技能包（见下文）；装完由 settings.json 的 packages 字段声明，pi 自己拉到 ~/.pi/agent/git/
```

五个容易踩的点：

- 上面几条 `cp` 会**整体覆盖**目标文件，没有脚本帮你合并。目标机器上有要保留的自定义字段
  （别的 provider、别的模型、别的全局规则）就先手动比对再覆盖。
- `~/.pi/agent/themes/` 是按需目录，新机器上不存在，必须先 `mkdir -p`。
- **`extensions/tool-diff/` 里没有 `index.ts`**：pi 只加载 `extensions/<name>.ts` 与
  `extensions/<name>/index.ts`，找不到入口就跳过整目录 —— 所以它不会被误当成扩展。
  但只装 `extensions/*.ts` 而不装这个目录，`tool-diff.ts` 会 import 失败。
- **`extensions/` 顶层不许放测试文件（`*.test.ts`）**：pi 对顶层文件只看后缀 `.ts` / `.js`、不区分
  `.test.`，而 `cp clients/pi/extensions/*.ts` 是通配符 —— 顶层的测试会被一并拷进
  `~/.pi/agent/extensions/`，下次启动被当成扩展 import（测试当场跑一遍），因没有默认导出的工厂函数报
  `Extension does not export a valid factory function`，**pi 直接 `exit(1)` 起不来**（2026-10-17 踩过，
  当时是 `skill-invocation-reorder.test.ts`）。单文件扩展 `X.ts` 的测试一律放进同名兄弟目录 `X/`
  （目录里不要有 `index.ts`，加载器会整个跳过）。万一又中招：删掉 `~/.pi/agent/extensions/` 顶层那个
  `*.test.ts` 即可，或先用 `pi -ne` 起一次。
- **`recap/` 必须和 `simple-task/` 一起装**：`recap/index.ts` 里
  `import { widgetGaps } from "../simple-task/gap.ts"` —— 跨扩展相对 import 是刻意的取舍
  （两个扩展同仓库、同目录树、一起安装，省掉一份重复实现）。

生效方式：扩展改完在 pi 里执行 `/reload` 即热加载（`~/.pi/agent/extensions/` 是自动发现目录）；
`settings.json` / `models.json` / `AGENTS.md` 需要**重开 pi**（启动时读一次，`/reload` 也不管用）。
`AGENTS.core.md` 是例外：`core-rules/` 在每次 `before_agent_start` 里现读，改完**下一条 prompt 就生效**，
不用 `/reload` 也不用重开（内容 hash 变了会自动带替换声明重注入）。

## settings.json / models.json 的要紧处

字段的取值和注释直接看那两个文件，这里只记扫不出来、改错了会静默坏掉的东西。

**快照与本机真实配置的已知差异（三处，都是刻意的）**：`models.json` 的 `baseUrl`（快照写
`127.0.0.1` 假定网关在本机，本机那份指向 `192.168.124.1` —— 从局域网别的机器用就换成网关主机
LAN IP）；`settings.json` 的 `defaultModel`（**快照钉住 `deepseek-flash-qd`**；本机那份会被
`auto-default-model/` 在换模型时随手改写，真实值只是「上次用的模型」，所以不跟它走）；`settings.json` 的 `extensions` 字段（见文末）。

**`defaultTools` 里一律写纯工具名**（`+name` / `-name` 的支持随 pi 版本变化：2026-10-06 实测当时的 pi 不支持；2026-10-07 在 pi 1.0.4 复测，项目层 `{"defaultTools":["+tool_search"]}` 能正确合并出 `…, "codemode", "tool_search"`；纯名列表跨版本都成立）：纯名列表是**白名单**，每一项按名精确匹配，匹配不上就丢，不报错也不告警。所以 `["+codemode"]` 的含义是「**哪个内置工具都别开**」而不是「在默认之上追加 codemode」—— 这个坑在本仓存在了很久（`+` 只在 `extensions` / `resources` 这类字段里是 force-include，与工具选择无关，两处语法容易混）。它当时没炸，是因为 `read` / `bash` / `edit` / `write` 都被本机扩展**重新注册**过（`read-path-collapse.ts` 注册 `read`、`bash-command-collapse.ts` 注册 `bash`、`tool-diff.ts` 注册 `edit`/`write`），而扩展工具走 `includeAllExtensionTools` 无条件放行 —— 这些工具当时是以「扩展工具」而非「内置工具」的身份活着的。代价是任何**没被扩展接管**的内置工具（`grep` / `find` / `ls`）即使写进 `defaultTools` 也不生效。现在的值是显式列全：`["read", "bash", "edit", "write", "grep", "find", "ls", "codemode", "tool_search"]`（`tool_search` 是 pi 内置扩展 `builtin:tool-search` 注册的工具，默认 inactive，靠在这里点名激活）。**改完必须验**：`SettingsManager.create(cwd, agentDir, {projectTrusted: true}).getDefaultTools()` 读解析结果（pi 1.0.4 起返回的就是解析后的名单），最稳的还是 `createAgentSession({cwd, agentDir})` 再读 `session.agent.state.tools` 的**名字列表**（含扩展工具，即最终生效集）（`clients/pi/config/settings.json` 与本机 `~/.pi/agent/settings.json` 两份都要同步，见文末快照维护约定）。

**`litellm-any` 登记六个模型**：`qwen4-df-qd-claude`、`deepseek-flash`、`Qwen4-Max-Qoder`、
`MiniMax-M4-Qoder`、`deepseek-flash-qd`、`Qwen3.8-Max-DogFooding`（2026-11-16 从八个减到五个：删掉 `qwen3.8-max` /
`qwen3.8-flash` / `glm-5.3-flash` 三条，网关侧同名路由一并下线；2026-12-05 加 `MiniMax-M4-Qoder` 回到六个）。这是**原样快照**：网关的 claude
路由还有两条没登记（`claude-opus-5`、`glm-5.3`；前者 2026-11-22 起与 `Qwen4-Max-Qoder` 同上游），要加别的模型就按同样
形状追加。

- **`qwen4-df-qd-claude`（2026-11-14 从 `qwen3.8-df-qd-claude` 改名）**：qoder 组织空间的 BYOK
  目录 key（`mode-24b28efaa85443a5bf7eac4de15190f5`，`source=organization`，agent 协议）。
  **key 没变，是它背后的模型升级了**：`display_name` 从 `Qwen3.8-Max-DogFooding` 变成
  `Qwen4-Max-DogFooding`，同时 `is_vl` 由 false 变 true、`max_input_tokens` 由 1M 变 800000。
  所以本条目除了改名，还做了两件事：`input` 由 `["text"]` 改成 `["text","image"]`
  （读图实测：48×48 纯红 PNG 答 `Red`），`contextWindow` 由 1048576 改成 **800000**
  （对齐目录 `max_input_tokens`；`context_config` 可选 990K / 800K 默认 / 400K / 200K）。
  `thinkingLevelMap` 不变（`low/medium/high/xhigh` 可选、`max` 置 `null`）：五档
  low/medium/high/xhigh/max 逐档实测都返回 200，网关日志逐档 `effort=<原值> protocol=agent`。
  改名前用旧名 `qwen3.8-df-qd-claude` 打到的**就是**这个新模型，`/v1/messages` 流式
  thinking + text、`tool_use` 均正常；改名后旧名不再注册（无别名，符合本仓约定）。
  注意 **idealab 那条 `Qwen3.8-Max-DogFooding` 仍是 3.8**（直连实测 4 的模型名一律 400
  `CE-001 模型不存在`），两条不要混为一谈。
- **`Qwen4-Max-Qoder`（2026-11-16 从 `qwen4-max-preview` 改名）**：qoder 网关 BYOK 目录 key `mode-6b51c5e2eee3482b95357e47b3509642`（display_name `Qwen4-Max`，agent 协议，`source=organization`，目录 `is_vl: true`、`max_input_tokens: 991000`）。**给 pi 用**，
  没有 codex/opencode 路由（claude 侧 `claude-opus-5` 是它的同配置别名，2026-11-22 从 idealab 换过来，给桌面版用），
  所以网关侧不钉死 effort，档位由 pi 透传（写法同
  `deepseek-flash-qd`：`allowed_openai_params` + `model_info`）。
  改名同时把 `id` 与 `name` 都换成带大写的 `Qwen4-Max-Qoder`（用户 2026-11-16 指定的新名）。
  **2026-11-24 上游由 system 空间的 `qmodel_latest` 换成上面那个 BYOK key**（与同日 `deepseek-flash-qd` 的换法同一逻辑）：
  拉目录时 `qmodel_latest` 已不在任何分组里，Qwen4-Max 只剩 BYOK 两条（organization 与 byokTeams），选 organization 那条。
  三条实测约束：① 必须发 `mode-*` key，把 `Qwen4-Max` 当 key 发是 400 `100404: Specified custom model have been removed`；
  ② 必须 `qoder_model_source: organization`（顶层 `litellm_params`），发 `system` 或走 byokTeams 那条都**没有 reasoning**；
  ③ 新 key 的 `is_finished` 块**带真 usage**（旧 `qmodel_latest` 恒为 null），所以 `_with_usage_fallback` 对这条路由是空操作、对 `deepseek-flash-qd` 仍是必需的。
  **上游思考档位：目录只列 `xhigh` / `high`（默认）/ `low` / `none`，但 `medium` 实测也真生效**。目录的
  `thinking_config.efforts` 是 qoder CLI 自己 UI 给的档位集，不等于后端能吃的全部：发 `medium`
  时网关日志是 `effort=medium`（逐字上送、没被归一化掉）且正常返回 thinking，单次 A/B 的思考量
  落在 low 与 high 之间（low 107 / medium 190 / high 438 / xhigh 773 字符，单调递增）。
  **`max` 才是真的没有**：目录不含它，2026-11-24 用 5-6 次采样比对 `max` 与 `xhigh` 的
  `reasoning_tokens` 落在同一区间（xhigh 中位 131/807、max 中位 151/924），无稳定差异 —— 与上游把它降成 xhigh 一致，所以 cost map 只声明 `supports_xhigh`。
  **`max` 才是真的没有**（目录未列，pi 侧也置 `null`），所以网关侧只声明
  `supports_xhigh_reasoning_effort`、**不声明 `supports_max`**（`qoder_provider.py` 里它是单独
  注册的，没进那个 max+xhigh 一起声明的循环）—— 真收到 `max` 时 litellm 会把它降成 `xhigh`
  （实测），而不是把一个上游不认的档放过去。
  `thinkingLevelMap` 与 `Qwen3.8-Max-DogFooding` 逐字相同（`low/medium/high/xhigh` 四档，
  `off/minimal/max` 置 `null`），pi 侧解析出的选择器与逐档映射也实测一致。
  登记时实测：996 `/v1/messages` 流式返回 thinking + text 块（`effort=xhigh` 49.4s / `effort=low`
  2.6s，网关日志两行都是 `protocol=agent attempts=1`）；`input` 带 `image` 也是
  实测的（目录 `is_vl: true`，64×64 纯红 PNG 探针答「红色」）。
  `contextWindow` 沿用本文件既有约定写 1M（目录 `context_config` 三档 1M / 400K / 200K，**默认档是
  200K**，`max_input_tokens: 1000000`）—— 若长上下文被上游拒，降回 200K 即可。

- **`MiniMax-M4-Qoder`（2026-12-05 加）**：qoder 网关 BYOK 目录 key
  `mode-3e7ce19f34444675b94722df94853453`（display_name `MiniMax-M4`，`byok_enterprise` 组、
  `source=organization`、agent 协议，目录 `is_vl: true`、`max_input_tokens: 1000000`）。
  写法照 `Qwen4-Max-Qoder`：**只给 pi 用**，无 codex/opencode 路由、也无 claude 侧别名，
  网关侧不钉死 effort，档位由 pi 透传（`allowed_openai_params` + `model_info`）。
  目录 `chat` 组仍为空，MiniMax-M4 只剩 BYOK 两条（organization 的 `mode-*` 与 byokTeams 的
  `01a23fa2-…`），选 organization 那条；两条约束实测同 Qwen4-Max：把 display_name `MiniMax-M4`
  当 key 发是 400 `100404: Specified custom model have been removed`；`source=system` 时静默退化
  （`reasoning_tokens: 0`、thinking 消失、零报错）。
  **与 Qwen4-Max 的关键差异：目录 `thinking_config.efforts` 列全五档**
  `low/medium/high/xhigh/max`（默认 high）。所以 `thinkingLevelMap` **五档全开**（只 `off/minimal`
  置 `null`）、网关侧 cost map 与 `model_info` **同时声明 `supports_max` + `supports_xhigh`**
  —— 只声明 xhigh 时 litellm 的 `normalize_reasoning_effort_value`（`llms/anthropic/experimental_pass_through/utils.py`）会把客户端的 `max` 降成 `xhigh`。用户 2026-12-05 选定
  「max 也逐字透传」而不是照 Qwen4-Max 置 null；实测 3 轮 A/B 的 `reasoning_tokens`：
  low 62/60/71、medium 67/92/83、high 73/64/77、xhigh 148/106/92、max 109/118/91 —— 低端三档与
  xhigh 分得开，**max 与 xhigh 落在同一区间**（能发、但看不出稳定差异）。
  `input` 带 `image` 是实测的（64×64 纯色 PNG 问 RGB 三元组，红/绿/蓝 分别答
  `(255, 0, 0)` / `(0, 255, 0)` / `(0, 0, 255)`；只问颜色名时纯绿会被叫成 Mint，所以取证用 RGB 而不是颜色词）；
  工具调用正常；**上游返回真 usage**（`prompt_tokens` / `reasoning_tokens` 都有，
  `_with_usage_fallback` 对这条是空操作）。
  `contextWindow` 取目录 `max_input_tokens` = **1000000**：目录 `context_config` 默认档标的是 200K，
  但实测并未强制执行 —— prompt_tokens 200204 / 600204 / 880204 三次都正常返回，
  约 1M token 时上游回 `101400 MPE-001`。

- **`glm-5.3-flash`（2026-10-10 加，2026-11-16 删）**：`glm-5.3` / `glm-5.3-flash` 这两个名字在网关上是
  **qoder 网关的原生名**（`qoder/gmodel` / `qoder/gfmodel`，agent 协议，system 模型空间），不是 `-qd` 后缀
  那套命名 —— 所以 pi 这里登记的 id 就是 `glm-5.3-flash` 本身，**没有** `glm-5.3-flash-qd` 这种东西
  （`-qd` 只用在同名冲突要区分来源的那一个：`deepseek-flash` 走 DeepSeek 官方 anthropic 端点，
  `deepseek-flash-qd` 才是 qoder 的 `DeepSeek-Flash`（2026-12-14 起，BYOK key `mode-a33891f0…`；
  2026-11-24 前是 `dfmodel`，之后到 2026-12-14 是 `Deepseek-v4.1-flash-1017`）。登记时实测：996 `/v1/messages` 流式返回 thinking + text
  块；`input` 带 `image` 是实测的（qoder 目录里 `gfmodel` 写的是「native multimodal」，1×1 红色 PNG
  探针答「Red」）。`thinkingLevelMap` 取 glm 系的
  `low/high/max`（与 deepseek 系同档；qwen 系才是 `low/medium/high/xhigh`），但这条 claude 路由
  网关侧写死的 `extra_body.reasoning_effort: max` 会盖掉 pi 的档位（见下条）。
  **2026-11-16 三条一起下线**（这条与其兄弟 `qwen3.8-max`、`qwen3.8-flash`）：网关 `config.yaml` 的
  `model_name`、`adapter.config.json` 的 claude 路由键、pi 的 `models.json` 条目同时删。`glm-5.3`
  （非 flash）与它的路由保留，仍在 `~/.zshrc` 菜单里。

- **模型名是路由键**：`model.id` 原样透传给 LiteLLM，必须和 `adapter/adapter.config.json` /
  `gateway/config.yaml` 里注册的名字一致，没有别名或改写。
- **`thinkingLevelMap` 里置 `null` 的档位不会出现在 `/thinking` 选择器里**，值就是发给后端的档位
  字符串。pi 走 adaptive thinking（`output_config.effort`），litellm 的 `/v1/messages` 转换会把它
  映射成 `reasoning_effort`。
  **pi 专属路由 `Qwen3.8-Max-DogFooding`、`Qwen4-Max-Qoder` 与 `MiniMax-M4-Qoder` 上的档位真的生效**：config.yaml 给它们声明了
  `allowed_openai_params: [reasoning_effort]`（否则 `drop_params: true` 会把客户端档位当不支持
  参数丢掉）加 `model_info.supports_xhigh_reasoning_effort`（否则 litellm 把 xhigh 归一化成 high；
  `MiniMax-M4-Qoder` 另声明 `supports_max_reasoning_effort`，否则 `max` 被降成 `xhigh`）。
  `deepseek-flash` 走 pass-through 的 anthropic 原生 provider，pi 的 `output_config.effort` 本来
  就能直接透传（实测：config 的 `extra_body` 在这条路上是惰性的，不进请求体）。
  剩下三个 `qwen4-df-qd-claude` / `deepseek-flash-qd` / `glm-5.3`（`glm-5.3` 本身不在 pi 目录里，
  供 Claude Code 用）与 Claude Code 共用 claude 路由（自定义 provider），那些路由的 `extra_body` 仍写死强度
  且最后合并、优先级最高，所以 pi 在它们上的档位**依旧被网关值覆盖** ——
  好在写死值恰好都是各自最高档，体感无变化。网关侧的透传能力本身已经打通
  （qoder agent 路径会把档位写进请求模板的 `parameters.reasoning_effort`），只是被这几条
  路由的写死值掩住了；要让 pi 完全接管，得先解除 claude 路由的写死。
  别照 `~/.zshrc` 里那句 `CLAUDE_CODE_EFFORT_LEVEL=max` 抄成 `max`：那是 Claude Code 的档位
  体系，qwen 系没有 `max` 档（`MiniMax-M4-Qoder` 是例外：目录列了 `max`，它也真的能发）。
- **只有 `Qwen4-Max-Qoder` / `MiniMax-M4-Qoder` / `deepseek-flash-qd` / `qwen4-df-qd-claude` 声明 `input: ["text","image"]`**：
  qoder 目录里 `mode-6b51c5e2…`（Qwen4-Max）/ `mode-3e7ce19f…`（MiniMax-M4）/ `mode-a33891f0…`（DeepSeek-Flash，2026-12-14 起）/ `mode-24b28…` 四条是 `is_vl: true`，都实测过发纯色 PNG
  能被正确识别（2026-11-24 两个新 key 用 64×64 红/蓝/绿 三张 PNG 逐个验过，分别答 Red / Blue / Green；
  2026-12-05 MiniMax-M4 问 RGB 三元组，三色全对）。注意这条路由的识图**依赖网关侧 2026-09-22 的修复**：在那之前 `read` 这类工具返回的图
  会走 tool 消息、被内联成 base64 文本（不是 image part），读进 5 张大图后每次请求都被 qoder 网关
  400 顶回来；修好后 tool 结果的图会另起一条 user 消息按真图片发（详见根目录 `CLAUDE.md` 的
  「tool 结果里的图片」一条）。其余条目别顺手补 image —— idealab 后端吃不下，同一张图发过去是 HTTP 400。
- `settings.json` 的 `modelThinkingLevels` 把 `deepseek-flash` 与 `deepseek-flash-qd` 钉在 `max`
  （这两个的 map 里 `max` 有真值），其余跟随全局 `xhigh`。
- **`subagents.defaultModel: "inherit"`**（2026-09-28 加）：让所有 subagent 显式跟随主会话模型。
  builtin agent 本来就没有 frontmatter model、默认就继承父会话模型（pi-subagents issue #266），
  所以这行对它们是 no-op；写下来的价值是覆盖以后新增的自定义 agent 的 model 声明，
  把「跟随主模型」的意图钉在配置里。它**管不到 watchdog** —— 那是 `subagents.watchdog.main.model`
  独立配置（该 watchdog 已于 2026-10-21 关闭，见下文 watchdog 一节）。
- **`subagents.defaultExtensions`（2026-10-19 加）**：后台子代理默认会把**全部** ambient 扩展装进
  runner 子进程（本机 42 个），而白名单一出现就关掉 ambient 发现、只加载列出的路径。现在留五个：
  `bash-command-collapse.ts`（它**拥有** `bash`，seatbelt 删除边界挂在它里面）、`sandbox-boundary/index.ts`
  （`apply_patch` 的 `*** Delete File:` 闸）、`core-rules/index.ts`（全局工作规则）、
  `web-search-tree/index.ts`（**子进程 web 工具的唯一来源**，见下）、`glob-tool/index.ts`
  （2026-10-24 加：`glob` 不是 pi 内置工具——内置只有 bash/edit/find/grep/ls/read/write，bundle 里的
  `betaGlobTool` 属于 SDK 的 beta agent 工具集、不进主会话；不加这一项则 runner 不加载扩展、子代理
  自然没有 `glob`，而它读得到的 AGENTS.md 规则又说「调查先 glob 定向」，对子代理是空指令。
  实测 `pi -p -ne -e glob-tool/index.ts` 单独加载即可用）。**前两个不能省**，省掉等于子代理没有删除边界；空数组则连它们一起赶走。
  代价与实测详见下文「后台子代理的 ambient 扩展」一节。
- **`defaultExtensions` 只管「加载扩展」，不管「工具可见」（2026-10-24 实测，容易误判）**：
  把 `glob-tool/index.ts` 加进白名单只是让 runner 进程**加载**了扩展，模型能不能看见 `glob`
  工具由**每个 agent 的 `tools` 白名单**决定。`tools: "inherit"`（`worker` / `delegate`）继承父会话
  全部工具 ⇒ 有 `glob`；显式白名单的 agent 只有列表里写了 `glob` 才有。当天实测 `scout` 一开始答
  「glob: 没有」，正因为它那时 frontmatter 是显式列表（含 `find`、无 `glob`）—— 同一天补的
  `agentOverrides`（下一条）就是为此。
  **现状（2026-10-25 逐项核对 `~/.pi/agent/settings.json` + `pi-subagents/agents/*.md`）**：
  `scout` / `reviewer`（`agentOverrides` 里显式列出）、`worker` / `delegate`（`inherit`）**都有** `glob`；
  `oracle` 仍**没有**（frontmatter `read, grep, find, ls, bash`，无 override）；`researcher` /
  `evidence-auditor` 是 web 类白名单，本就不需要。worker.md 的提示词自己写明了这条：
  「Using an extension tool requires a custom agent that lists it in `tools`」。
- **`agentOverrides.scout` / `agentOverrides.reviewer` 的 `tools`（2026-10-24 加）**：给这两个
  显式白名单的 agent 补上 `glob`（在 frontmatter 原列表里插入，其余工具与顺序原样保留 ——
  reviewer 的 `watchdog_diff` 必须留着，那是它审查的核心工具；实测 watchdog 关闭时
  `watchdog_diff` 仍被注册，reviewer 能正常启动）。override 的 `tools` 会**替换** frontmatter
  的同名字段（pi-subagents 文档：「matching custom-agent frontmatter is replaced for any field
  set by the override」），所以必须写全量列表、不能只写 `["glob"]`。实测两个 agent 都答
  「glob: 有」，scout 真执行 `glob({pattern:"gateway/**/*.py"})` 返回 4 个正确路径。
  `oracle` 未加（用户 2026-10-24 决定：它主要靠 bash，价值低），要加就照同形状补一条
  `subagents.agentOverrides.oracle.tools` = `["read", "grep", "find", "glob", "ls", "bash"]`
  （全量，且两份 settings 都要改）。`researcher` / `evidence-auditor` 是 web 类白名单、无 find，不需要 glob。

  > 判断「某个子代理有没有某个工具」时不要凭本文或记忆作答：读 `subagents.defaultExtensions`
  > （扩展加载）、`subagents.agentOverrides.<name>.tools`（整体替换 frontmatter）、以及
  > `~/.pi/agent/npm/node_modules/pi-subagents/agents/<name>.md` 的 frontmatter `tools` 三处。
  > 另有 `subagentOnlyExtensions`：只给该 agent 的子会话加载扩展、主 agent 不可见，比
  > `defaultExtensions` 更窄。
- **`~/.pi/agent/extensions/subagent/config.json`（2026-10-19 改）**：`timeoutMs: 1200000`（20 分钟）、
  `checkpointBeforeDeadlineMs: 300000`、`toolTimeoutMs: 600000`。两个容易踩的点：
  (a) **`timeoutMs` 只在 config.json 里有效** —— `settings.json` 的 `subagents.timeoutMs` 根本不会被读
  （`src/extension/config.js:262` 的 `loadConfig()` 只认这个文件，`docs/configuration.md` 的 settings 键清单里
  也没有它）。之前两处写了 60min / 45min 两个值、实际一直生效的是 config 的 60min，settings 那份是死键，已删。
  (b) config.json 在**扩展加载时读一次**（`src/extension/index.js:228`），改完要**重启 pi** 才生效；
  而 settings 里的 agent 发现带文件指纹、能热生效，两者不同。
  `toolTimeoutMs` 的必要性：快工具默认 5 分钟兜底，**长工具没有任何默认硬上限**，没有它一条卡死的
  bash 会一直占到整个 run 超时。**这 20 分钟就是默认且是上限，不要从派发侧抬它**：2026-10-23 那次
  25 次派发里大多数显式传了 1800000（30min）甚至 2700000（45min），结果跑到限的那几个都在
  checkpoint 掉下未提交的改动、由控制器接手收尾（“实现者超时了，但它把工作留在工作区里没丢”）。
  只有「探索 / 闸门 / 多文件集成」这类**切片本身就大于 20 分钟**的任务才显式传 45min；
  `checkpointBeforeDeadlineMs` 保持 300000（5min）。SDD 的三个派发模板**直到 2026-11-15 才真的按这个
  口径改**（此前 fork 的 `7da0928` 写的是 `BUDGET — REQUIRED: size to the task`，与这段决定相反）：
  现在模板与 `references/task-budgets.md` 都是「默认省略，只有切片本身 >20min 才写」，且该 reference
  直接点名 `loadConfig()` 只读 config.json。
- **`subagents.modelScope`（2026-09-29 加；`allow` 于 2026-09-30 扩项）**：把 subagent 能用的模型收成
  白名单。`enforce` 与 `strict` **两个都要**——只写 `enforce` 时越界模型只警告不拦（官方原话：
  "By default, models from agent frontmatter, `subagents.defaultModel`, or the inherited parent session
  model only warn and remain available"），加 `strict: true` 才真拒绝，且**连继承来的模型也一并检查**。
  `allow` 里 `inherit` 是字面量（= 当前父会话模型），其余项对解析后的 `provider/id` 做通配
  （只有 `*` 特殊、大小写不敏感）。本机现在是
  `["inherit", "litellm-any/deepseek-flash-qd"]` —— 第二项是 2026-09-30 加的，给显式指定
  `deepseek-flash-qd` 的子代理开一条口子（不写它的话 `inherit` 仍能跑，但一旦某次调子代理时
  显式点名 `deepseek-flash-qd`，strict 下会被拦成硬错）。
  **它只管子代理**：检查点在 `src/runs/shared/model-resolution.js`（`enforceModelScopes`），而
  watchdog 走自己的 `src/watchdog/model-selection.js`，不经过这条路径 —— 所以 `watchdog.main.model`
  不用也不该为它加白名单项（watchdog 现已关闭，但这层隔离仍成立）。
- **推理强度全链路透传（2026-10-23 修好，之前一直是坏的）**：这是本次 subagent 优化里最实质的一项。
  现在 `deepseek-flash-qd`（以及同族 `qmodel_38max` / `qfmodel` / `gmodel` / `gfmodel`）的档位
  **完全由客户端决定**，pi 配 `max` 就真的发 `max`。三处必须同时成立，少一处就静默降级：
  1. **网关不 pin `extra_body.reasoning_effort`**。custom provider 把 `extra_body` **最后**合并，
     钉了它就盖掉客户端的任何档位。2026-10-23 之前钉的是 `max`，日记 6244 条请求 effort 全是
     `max`，`thinking: high` 写多少都无效。已删。
  2. **`allowed_openai_params: [reasoning_effort]`** —— `drop_params: true` 下不声明就把客户端
     传来的 `reasoning_effort` 当不支持参数丢掉。
  3. **向 litellm 的 cost map 注册模型能力**（`qoder_provider.py` 模块导入时做）。这是最隐蔽的
     一层：`/v1/messages` 转换前会调
     `llms/anthropic/experimental_pass_through/utils.py` 的 `_map_effort` 按模型能力归一化，
     降级链是 `max → max / xhigh / high`；它对 custom provider 调 `get_model_info("qoder/dfmodel")`
     **抛异常**（模型不在 cost map 里），于是能力恒为假、`max` 被降成 `high`。
     **`config.yaml` 里写 `model_info.supports_max_reasoning_effort` 到不了这个位置** —— 那里查的是
     cost map，不是 model_list 条目。修法是用 `litellm.utils.register_model` 注册
     `supports_max_reasoning_effort` / `supports_xhigh_reasoning_effort`。**换上游 key 时这一步必须跟着改**：
     2026-11-24 `deepseek-flash-qd` / `claude-sonnet-5` 从 `dfmodel` 换成 `mode-7f5c1e7c…`
     （Deepseek-v4.1-flash-1017）、2026-12-14 再换到 `mode-a33891f0…`（DeepSeek-Flash），
     两次都同批把新 key 加进那份注册列表（旧 key 保留，回滚不用再改一处）。
  修完实测（客户端档位 → 上游收到的档位）：`max→max`、`xhigh→xhigh`、`high→high`、
  `medium→medium`、`low→low`，逐档对得上。修前是 `max→high`、`xhigh→high`。
  **因此不再需要单独的低强度路由**：同一句提示用同一个 `deepseek-flash-qd`，客户端传 `low`
  就得到 `low`。`agentOverrides.reviewer` 现在只需 `{"model": "litellm-any/deepseek-flash-qd",
  "thinking": "low", "inheritProjectContext": false}`。
  **`thinking` 字段不能省**：`reviewer.md` 的 frontmatter 是 `thinking: high`，而
  `thinkingLevelMap` 把 pi 的档位名映射成 provider 值 —— 只改 model 不改 thinking，发出去的仍是
  `effort=high`（实测踩到）。改完务必用网关日志确认 `effort=` 真的是你要的那一档，别只看配置。
  顺带把 `agentOverrides.reviewer.inheritProjectContext` 设成 `false`：reviewer 原本每个 run 抽
  28.4KB system prompt（其中 `project_context` 18.3KB 是仓库的 AGENTS.md），而它只需要 diff 与 spec
  —— 收尾四片评审时实测 cacheRead/turn 达 107–113K，早期 reviewer 只有 38–45K。
- `doubleEscapeAction: "none"` 是**把内置的双击 Esc 动作关掉**，交给 `rewind/` 接管。
  该扩展会**吃掉第二次 Esc**，所以即使写回 `tree` 也不会弹 pi 的 tree；写成 `none` 只是把意图写明。
  要恢复内置行为：删掉 `rewind/` 再改回 `"tree"`。
- `tuiMode: "regular"`、`steeringMode`、`markdown.mermaid` 三项写的都是 pi 的默认值，
  本机只是显式写了出来。
- `showHardwareCursor: true`（用户 2026-10-29 定：**不定制光标样式，跟终端原本的光标一致**）：
  pi-tui 只在 `resolveFakeCursors()` 里把 `renderFakeCursor` 变成反显块，而 `showHardwareCursor`
  为真时它会把紧跟 `CURSOR_MARKER` 的那个反显格**整格删掉**，把落点交给终端自己的光标 ——
  块状/着色/闪烁于是全归终端（本机 Ghostty 的 `cursor-style=block`、`cursor-style-blink=false`
  与当前主题）。仓里没有任何地方写 DECSCUSR（`\x1b[N q`）或改光标颜色，所以「跟终端一致」
  就是不开定制、吃这个开关。`CURSOR_MARKER` 仍保留 ⇒ IME 候选窗定位与鼠标点选不受影响。
  **改完必须重开 pi**（只在 TUI 构造时读一次，`/reload` 不管用）；关掉它则退回反显块。
- `followUpMode: "all"` 是**刻意的非默认值**（pi 默认 `one-at-a-time`）：排队中的 follow-up 消息
  一次性投递成**一轮**，而不是每条各起一轮。动机是后台任务通知：当主 agent 忙于别的事时，
  多条终态通知会被 `deliverAs: "followUp"` 推进队列（`background-tasks/index.ts`），默认模式下
  每条都要单独唤醒一轮模型（2026-09-30 实测：9 条通知连发 38 秒、各起一轮）。代价同源——它也
  批量化**人类**用 `alt+enter` 排队的 follow-up 消息；想要逐条投递就删掉这一项。

### `litellm-any` provider 的两个 compat flag

两个都**只对自定义 provider 能开**（真 Anthropic 会拒绝）：

```jsonc
"compat": {
  "allowEmptySignature": true,     // 上游会发空签名的 thinking 块并要求回放时原样带回；
                                   // 关掉的话 pi 会把这种块降级成纯文本
  "forceAdaptiveThinking": true    // 让 pi 发 thinking.type="adaptive" + output_config.effort，
                                   // 而不是旧的 budget 形状
}
```

### 没有网关别名的两条：`deepseek-flash` 与 `Qwen3.8-Max-DogFooding`

其余条目在 `gateway/config.yaml` 里都是别名（`Qwen4-Max-Qoder` → `qoder/mode-6b51c5e2…`、
`MiniMax-M4-Qoder` → `qoder/mode-3e7ce19f…`、`qwen4-df-qd-claude` → `qoder/mode-24b28ef…` 这种），名字由网关自己定义。这两条不一样：
**上游认的就是这个名字本身** —— `deepseek-flash` 直连 DeepSeek 自家的 Anthropic API（plain
pass-through），`Qwen3.8-Max-DogFooding` 则对应 `gateway/config.yaml` 里那条刻意只用 litellm
内置设施的对照路由：**不带 `custom_llm_provider`**（即不过 `idealab-openai` 那套自定义 provider，
也就没有 tool_choice 抹除与 `\x01` marker 注入），`adapter/adapter.config.json` 里也**刻意不登记路由**，
于是 `adapterMode` 落回 `pass-through` —— 端到端只是转发，实测 thinking 与工具调用都完整保留
（`thinking` 块 + `tool_use` + `input_json_delta`）。

写这两条时要记住 **`model.id` 会被 pi 原样当成请求体的 `model` 字段发出**（`pi-ai` 的 `buildParams`），
所以 `id` 必须是上游认得的名字，不能起别名；pi 的 `name` 只用于 `--model` 匹配，而 `/model`、
`--list-models` 与 footer 显示的是 `id`。

### 主题文件

**五套皮肤的共同约定之一：`toolTitle` 一律指向前景色**（用户 2026-12-05 定）。工具调用的标题词
（`• Run` / `• Edit` / `• task_set` / `• Background output` …）现在全线是「`•` 圆点 `dim` + 标题词
前景色 + 加粗」，与 codex 的 `• ` + bold 同形 —— 标题不再用自己的颜色去区分，区分靠**字重**。
`pi-coder-1337` 从 `funcBlue` 改成 `fg`（`#f8f8f2`），其余四套同批跟上：ayu `fg`（`#BFBDB6`）、
catppuccin `fg`（`#f8f8f2`）、coffee / nightfox `fg`（各为 `#f8f8f2`，它们本来就跟 1337 共用底色与
前景）。`syntaxFunction` / `syntaxType`（1337 下仍用 `funcBlue`）**不受影响** —— 那是代码语法着色，
不是工具标题。

**注意一个连带后果：`toolTitle` 不能再用作启动 logo 入场动画的起点色槽。** `startup-logo` 的
`MARK_ANIM_START_TOKENS` 白名单只收「真有色相」的槽，前景色是灰（`#f8f8f2` 的 OKLab 色度 0.008），
已于同批移出（详见 `extensions/startup-logo/animation.ts` 白名单注释与 `animation.test.ts` 的灰阶用例）。
coffee / nightfox 那两个老变量（`cfGoldTitle` / `nfToolTitle`）因此在同批删除 —— `colors` 里已无人引用。

**五套皮肤的共同约定之二：`selectedBg` 与 `userMessageBg` 同值**（用户 2026-10-28 定）。理由有二：
一是 `/resume` 列表选中行、`/tree`、选择器等一切「选中项」都跟着 `selectedBg` 走，用户要它们
与用户消息 / prompt 输入框同一个 surface；二是既然同色，同一个 surface 就不该再分出两档。
改的是 **`colors.selectedBg` 指向哪个 var**，不是 var 本身 —— `pi-coder-1337` 的 `selection`
同时被 `border` / `mdCodeBlockBorder` / `mdQuoteBorder` / `thinkingMinimal` 用着，改 var 会把
那四个一起拖下水（实测确认过引用关系）。

**`pi-coder-coffee` 自 2026-12-07 起是这个约定唯一的例外**（用户定）：它改用 VS Code 2026 Dark 的
主色，`selectedBg` 跟 VS Code 的列表选中色走（`vsSelection` `#383A3B`），`userMessageBg` 仍是 1337 的
`userBg` `#242424` —— 两者不再同值。同一批把 22 个主色槽位全部重定，变量前缀从 `cf*` 换成 `vs*`
（`vsAccent` `#48A0C7` / `vsKeyword` `#FF7B72` / `vsFunction` `#D2A8FF` / `vsString` `#A5D6FF` /
`vsType` `#7EE787` …），色值取自 VS Code 安装目录的
`extensions/theme-defaults/themes/2026-dark.json`（`include` 链 `dark_modern → dark_plus → dark_vs`，
只有 `2026-dark.json` 带 `tokenColors`）；`#FFFFFF22` 这类半透明值已叠到该主题自己的底色上解析成不透明 hex。
**`toolTitle` 仍指 `fg`**（用户 2026-12-07 重申）：区块标题（`• Explored` / `• Run` / `• Read` …）一律跟
**正文颜色**同值加粗，不因换配色另取一个前景色 —— VS Code 的 `foreground` `#BFBFBF` 只作为可选来源留在档案里，
没进 `vars`。底色与其余次要槽位**没有动**，仍是 1337 的 `#191919` 那一套，所以 diff 行 / 思考档 / 消息块底色照旧。
主色对 `#191919` 的最低对比度是 `vsBorderAccent` `#3994BC` 的 5.14:1（`border` 与 `selectedBg` 属底色档，
1.24 / 1.54:1，与另四套的同名槽属性相同），其余 6–11:1，无一个需要为对比度换色。
**`mdHeading` 改用推理强度 medium 的蓝**（用户 2026-12-14 定）：`vsHeading` 从 VS Code 的 `#79C0FF` 换成
`#97D8EA`（与 `tagAttr` / `thinkingMedium` 同值），`## 标题` 不再与正文里其他蓝同色。

**连带的一条：没显式写 `searchMatchBg` 的皮肤（ayu / catppuccin）必须显式补上。**
`searchMatchBg` 在 pi 的 `theme-tokens.js` 里带 `fallback: "selectedBg"`，省略时自动继承
选中底色 —— `selectedBg` 一改，转录里的搜索命中底色会跟着从 `#161D2B` / `#1e1e29` 跳到
用户消息底色，而用户只要求改选中项。所以那两套现在显式写着旧值（ayu `searchMatchBg: "selectedBg"`、
catppuccin `searchMatchBg: "selected"`），把 fallback 的行为钉在改动前的样子。

跳过这层的话，`session-list-bg` 扩展里的「`…` 之后没底色」修复会静默失效（`from === to` 时
颜色已经对了、但 pi 截断时插的裸 `\x1b[0m` 照样清掉底色），扩展那边已改成同色时也照样补色，
两端都有用例钉住。

`settings.json` 的 `theme` 指向 `~/.pi/agent/themes/<name>.json`，**文件名必须等于 JSON 里的
`name` 字段**（`loadThemeJson()` 拼 `${name}.json` 找文件）—— 改主题名要**同时**改文件名、`name`
和 `settings.json` 的 `theme` 三处，只改一处的话要么选择器显示旧名、要么 `theme` 值落空。

- `pi-coder-catppuccin.json` —— **按 opencode 的 `catppuccin` 主题重新标定的 Catppuccin Mocha 皮肤**
  （用户 2026-11-01 定）。色板仍是官方 Mocha 的 26 个命名色（`rosewater` … `crust`），但**每个槽位映到哪个
  命名色按 opencode 的 role 映射定**，不再沿用上游 [bacnh85/pi-extensions](https://github.com/bacnh85/pi-extensions)
  那套自选值。具体做法是从本机 opencode 二进制里取出它内嵌的 `catppuccin` 主题 JSON（`bin/opencode.exe`
  里的 `Ha={$schema:"https://opencode.ai/theme.json",…}`，含 `defs` 的亮/暗两套值与 `theme` 的 role 表），
  再把 opencode 的 role 逐个翻成 pi 的 token：`primary`→`accent`/`mdLink`/`mdListBullet`、`secondary`→`mdHeading`、
  `accent`→`customMessageLabel`、`error`/`warning`/`success`→同名槽、`textMuted`→`muted`/`toolOutput`、
  `backgroundPanel`→`userMessageBg`/`customMessageBg`/`selectedBg`、`backgroundElement`/`backgroundPanel`→
  `toolPendingBg`/`toolSuccessBg`/`searchMatchBg`、`border`→`border`、`borderActive`→`borderAccent`、
  `borderSubtle`→`borderMuted`，`markdown*` 与 `syntax*` 两族一一对应。**`toolTitle` 不在这张表里**：
  它于 2026-12-05 随其余四套一起改成前景色（`fg`），不再跟 `secondary` 的 `mauve`（见本节开头那条共同约定）。

  **与旧版三处决定性差异**（不是微调，看观感时应按这个预期）：

  1. **底色分了三层**：`toolPendingBg` / `toolSuccessBg` 从旧的两个独立灰（`#151515` / `#151515`，都不属于 Mocha
     调色板）改成 `crust` `#11111B`，`userMessageBg` / `customMessageBg` / `selectedBg` 是 `mantle` `#181825`，
     面板与正文底之间因此有了 opencode 那种层次。
  2. **`error` 从 `maroon` 改回 `red`**：旧版把 `error` 降成偏粉的 `#EBA0AC`，opencode 的 `error` role
     用的是 `red`（`#F38BA8`，在 `crust` 上 8.1:1）。
  3. **思考档位是一条低→高渐进的色阶**（opencode 没有 thinking 概念，这组是本次新建的）——
     **但 `xhigh` 与 `max` 是例外、保留旧值**：`off` `overlay0` → `minimal` `overlay1` → `low` `blue` →
     `medium` `mauve` → `high` `pink` → **`xhigh` `#626262`** → **`max` `#626262`**（两者都是旧的中性灰）。
     **为何把这两档撤回**（用户 2026-11-01，两轮）：这个槽就是 **prompt 输入框的边框色** —— pi 在
     `chunk-MM3LKT73.js` 里走 `this.editor.borderColor = theme.getThinkingBorderColor(level)`，
     所以看到的就是**当前 thinking 档位**对应的 `thinking*` 槽。第一轮只撤了 `xhigh`（默认档），
     边框依旧是红 —— 因为本机 `~/.pi/agent/settings.json` 的 `modelThinkingLevels` 把
     `litellm-any/deepseek-flash-qd` 与 `litellm-any/deepseek-flash` 单独写成了 **`max`**，而当前模型正是
     `deepseek-flash-qd` ⇒ 生效档位是 `max` ⇒ 红框来自 `thinkingMax`（`peach`/`red` 那两档），不是 xhigh。
     两档现在都是 `#626262`（`vars.thinkingGrey` 因此保留）。其余五档仍按新色阶，`high` 是粉、切到它
     边框会变粉。要改边框就改**当前档位对应的那个 `thinking*` 槽**，不是 `border` / `borderMuted`
     （那些只管弹窗与编辑器其它框）。

  **两处刻意保留旧值 / 取舍**：`toolErrorBg` 仍是 `#171010`（用户 2026-11-01：“除了常规的失败背景色之外”都可以改），
  没有跟 opencode 的 `background`；`export.infoBg` 用 `surface0` 而不是旧版那个自造的 `#242031`。
  **`vars.bashOutput` 本次补上**（`#9399B2`，与 `toolOutput` 同值但各立一个变量）—— 这使 catppuccin
  从「五套里唯一没有它」变成有，`bash-command-collapse` 的输出正文自此与其它工具输出分开调色。

  **四处与 opencode 原配置不一致、按你的直接要求定下的**（2026-11-01）：

  - **`accent` 就是蓝色**：值 `#89B4FA`，即 opencode 的 `primary` role（= Mocha `blue`）。你看到的是对的，
    它不是紫色 —— 你以前的皮肤用 Macchiato 的 lavender `#B7BDF8`（偏紫）才叫紫。opencode 的 catppuccin
    里另有 `accent` role（`pink` `#F5C2E7`）与 `secondary`（`mauve` `#CBA6F7`，真紫），都**没有**映到
    pi 的 `accent` 上；按你确认保持蓝色（logo / 光标 / 选中项 / statusline 模型名都是它）。
  - **`mdCode` 跟随 `mdLink`**：以前是 `green`，你说绿不好看，现在**直接引用同一个 `blue` 变量**
    （不只是同值，是同一个引用 —— `colors.mdLink === colors.mdCode === "blue"`，ANSI 也逐字节相同），
    改 `blue` 一处两边同时变。注意这个槽还被 **statusline 的推理强度段**（`xhigh` / `max` 等）用着，
    所以那一小段也一并变蓝。`green` 变量**仍保留**（`success` / `toolDiffAdded` / `syntaxString` 还在用它）。

  验证方式：`validateThemeJson("pi-coder-catppuccin", json)` 过 schema、`loadThemeFromPath(path, "truecolor"|"256color")`
  能加载且 54 个 token 逐个解析出 ANSI；正文 `#f8f8f2` 在 `crust` 上 17.59:1、在 `mantle` 上 16.47:1，
  `muted` 5.81:1 / `dim` 4.44:1（与旧版 4.9 / 4.7 同一量级）。**`startup-logo` 的入场动画起点槽跟着变了**：
  旧 `accent` 是 Macchiato 的 lavender `#B7BDF8`、最近 70° 的槽是 `syntaxFunction`（`#89DCEB`）；
  现在 `accent` 是 Mocha `blue` `#89B4FA`，最近的是 `bashMode` 的 `teal` `#94E2D5`（差 77°）——
  `animation.test.ts` 里那条皮肤快照已按新值更新。
- `pi-coder-ayu.json` —— 移植 [iodic/pi-ayu-themes](https://github.com/iodic/pi-ayu-themes) 的
  `ayu-dark`（官方 Ayu 调色板），**格式照 `pi-coder-catppuccin.json` 抄**：同样的
  `$schema` / `vars` / `colors` / `export` 四段，`colors` 的 key 与键序照 pi-coder-catppuccin 抄，色值全部走 `vars`
  （自定义色如 `bashOutput` / `diffAddedBg` / `diffRemovedBg` 自 pi 1.2.0 起只在 `vars` 里，不再是 `colors` 的 key）。
  上游皮肤已经定义的 51 个 token 里 **48 个逐字节同值**（`toolTitle` 已于 2026-12-05 改成前景色，见下面第 4 条）—— 这条可以用代码验：
  用 `loadThemeFromPath()` 同时解析两份文件，对同名 token 比 `getFgAnsi()` / `getBgAnsi()`；
  本仓只补了它没定义的四个：`toolDiffAddedBg` / `toolDiffRemovedBg`（`tool-diff.ts` 要读的行
  底色，上游没有）、`thinkingMax` 与 `bashOutput`（bash 输出正文的独立颜色，见下）。自定的
  色值一共五处：两个 diff 行底色、代码字符串的绿、最高两个思考档的边框灰、bash 输出灰（第六处
  原本是按你要求单独调过的 pending 态卡片底色 `toolPendingBg`，现已清空，见下面第 3 条）。两个 diff 行底色是 `#1d241c`（bg 朝 `green` 混 10%）与 `#321d23`（朝 `red` 混 18%）——
  比例是反推出来的：让两侧行底色相对工具盒底色的亮度比都落在 ≈1.15（pi-coder-catppuccin 是 1.15 / 1.14），
  同时 `tool-diff.ts` 那个 30% 行内混色之后正文还有 4.0:1 / 5.6:1。绿侧只能给到 10% 是因为
  Ayu 的绿 `#AAD94C` 很亮，行内混色天然吃掉更多对比度。

  对上游**四条存心 deviation**：

  1. 上游把 `toolDiffAdded`（diff 增加行的前景，行号与 `+` 号跟它同色）与 `syntaxString`
     （代码文本里的字符串）**指向同一个绿 `#AAD94C`**，两边亮得发同一种光；本仓把 `syntaxString`
     拆出去指向自己的 `stringGreen` `#67a567`（更沉的墨绿，差在色相与亮度：代码块底色上 6.2:1，
     原值 `#AAD94C` 是 11.1:1；先定的是 `#73a073`，后按你要求换成 `#67a567` 更纯一点的绿），
     diff 侧保留上游的 `#AAD94C`（行底色上 9.6:1）。副作用：新绿与 `muted`（注释灰 `#6B7385`）
     亮度接近（1.62:1），字符串与注释主要靠色相区分，嫌分不开就往 `#7FAE7F` / `#8CB884` 方向拾一点。
  2. 思考档边框：`thinkingXhigh` 上游是红 `#D95757`，本仓与 `thinkingMax` 一起改成中性灰
     `#626262`（`vars.thinkingGrey`）—— 编辑器边框按当前档位取色，本机 `defaultThinkingLevel`
     正是 xhigh，红边框读着像报错。代价：最高两档不再靠更热的颜色表达，只靠明暗差 —— 这个灰对
     底色 3.12:1，比 `thinkingMinimal` 的 `#6B7385`（4.00:1）暗一档、比 `thinkingOff` 的
     `#515868`（2.67:1）亮一档，与 minimal 相差 1.28:1（看得出但偏淡），要再拉开就继续调深/调浅。
  3. `toolPendingBg`：上游是 `#1b1c1d`（与它的 `userMessageBg` 同一个值），本仓先按你要求改成中性
     `#1f1f1f`、后又调成 `#171717`，**后来三套皮肤统一清空成 `""`**（终端默认底色）；
     **这个清空已于 2026-11-01 全部收回**（现在五套皮肤都给 pending 态真实底色：1337 / coffee / nightfox
     是 `successCard`，ayu 是 `toolSuccessBg`，catppuccin 是 `crust`）。清空过的那几轮留下的无引用 `vars`
     早已删掉，文件里不留痕。
  4. **`toolTitle` 不再跟上游**（2026-12-05，五套皮肤统一）：上游把工具标题涂成强调金
     （`accent` `#E6B450`），本仓现在指向 `fg` `#BFBDB6`，与另四套同一口径（标题靠加粗区分、不靠色）。
     代价：上段那个「48/51 同值」的口径只剩其余 token 成立；上游那份皮肤包已卸载、无法重跑逐 token 比对，
     所以这里不给修正后的数字（若上游也定义了 `toolTitle`，应为 47/51）。

  整体观感是「近黑蓝底 + 高对比亮色」，
  正文在面板上 8.4-9.2:1（pi-coder-catppuccin 12.7）；代价是 Ayu 自己的灰阶偏暗：`muted` `#6B7385`
  在面板上 3.3-3.8:1、`dim` `#515868` 2.2-2.6:1（pi-coder-catppuccin 分别 ≈4.9 / 4.7），注释、
  `Think:` 行、设置页提示因此明显更淡 —— 这是上游皮肤自己的取值（与 `ayu-dark` 逐字节一致），
  嫌淡只需调 `vars.muted` / `vars.dimmed` 两个变量。上游那个包（`iodic/pi-ayu-themes`，自带
  `ayu-dark` / `ayu-mirage` / `ayu-light` 三套变体）**已按你要求卸载**（`pi remove npm:pi-ayu-themes`，
  三份变体文件随之从 `~/.pi/agent/npm/` 消失，`/theme` 里不再有这三个名字），所以本机的 Ayu 皮肤
  只剩本仓这份 `pi-coder-ayu.json` —— 它是同一套 dark 调色板的「可按文件改」版本；要回到上游三套变体只需
  重新 `pi install npm:pi-ayu-themes`。
- `pi-coder-1337.json` —— **当前在用**（`settings.json` 的 `theme` 指向它）。移植 Codex CLI 的**内置语法主题 `1337`**（`~/.codex/config.toml` 的
  `[tui] theme = "1337"` 就是它）。1337 是 Mark Herpich 的 Sublime 配色，被 two-face 打包进
  Codex 二进制的 32 套主题之一。取色方式可复核：从本机那份 codex 可执行文件里解出嵌入的 theme blob
  （`zlib` 解压后是可读的 scope→色值表），再与上游 `1337.tmTheme` 逐条对账 —— 两边 48 个有名 scope
  全部命中，其中 37 个逐字节同值，其余 11 个是 Codex 侧把该 scope 合并成 `None`（不单独着色、
  继承父级）—— 两边都没有出现过「同一 scope 两个不同色值」的情况，所以下面那些值不是「照着观感配的」。
  1337 本身只有**代码语法**一层 —— `background` `#191919` / `foreground` `#f8f8f2` / `caret` `#f8f8f0` /
  `selection` `#515151` / `lineHighlight` `#3D3D3D55` / `invisibles` `#3B3A32`，加 **48 个有名 scope
  条目、28 个不同前景色**，**没有任何 UI 槽位**。所以 pi 那 59 个颜色分两类来源：语法槽位按下表直译，
  UI 槽位在这 28 个色值里挑（挑不到就用 `foreground`），只有 12 个不是 1337 的色（见本节末）。

  语法槽位（`colors` 键 ← 1337 scope，全部取上游字面值；pi 只有 8 个语法槽，所以要合并）：

  | pi 槽位 | 1337 scope | 色值 |
  | --- | --- | --- |
  | `syntaxComment` | `comment` | `#6d6d6d` |
  | `syntaxString` | `string` | `#fbe3bf` |
  | `syntaxNumber` | `constant.numeric` | `#fdb082` |
  | `syntaxVariable` | `variable` | `#e9fdac` |
  | `syntaxKeyword` | `keyword`（`storage` 与 `entity.name.tag` 同值） | `#ff5e5e` |
  | `syntaxFunction`、`syntaxType` | `entity.name.function` / `entity.name.class` / `entity.other.inherited-class`（三者同值） | `#8cdaff` |
  | `syntaxOperator` | **无对应 scope** → 落到 `foreground` | `#f8f8f2` |
  | `syntaxPunctuation` | `punctuation.definition.*` | `#ffffff` |

  两处合并的取舍要交代：① 1337 把「函数名 / 类名 / 继承类」（`#8cdaff`）与 `support.function`
  库函数（`#6699cc`）分成两支，pi 只有一个 `syntaxFunction` —— 取 `#8cdaff`，它是前三者的共同值，
  `syntaxType` 也跟它（在 1337 里类名与函数名本来就同色）；`#6699cc` 转手给了 `thinkingLow`。
  （`support.class` / `support.type` 在 1337 里是另一个米色 `#fbe3bf`，与字符串同值，没有采用 ——
  让 `syntaxType` 跟类名走才合 1337 自己的分工。）② `mdHeading` **没用** 1337 的 `markup.heading` `#75715e` ——
  那个值在 `#191919` 上只有 3.58:1（本机 Ghostty `#040404` 上是 4.18:1），而且 pi 的 `mdHeading` 不只画
  markdown 标题，还画启动页那份「已加载资源」清单的分组标签（`interactive-mode.js` 的 `addLoadedSection`
  默认色；整份清单已被 `startup-logo/` 剪掉，见该扩展文件头 —— 所以这个槽位在启动页上其实已经不出现了，
  但 markdown 标题仍在用），太暗读不清；改用 `constant.language` 的橙 `#ff8942`（7.46:1）。
  2026-10-28 试跟 codex 改成 `#75715e`（`vars.mdHeadingGrey`），实际看着太灰、不好看，当天已撤回。

  整体对账（把 `colors` 的值展开 `vars` 后逐一对回 1337 的调色板）：**59 个槽位（含 export 三项）里
  45 个取自 1337、14 个不是** —— 14 个已在本节逐一点名（codex 语义对齐的 2 个 + 5 个指定 + 6 个锁死
  + 1 个 `error` 统一 + 1 个 `export.pageBg`），没有一处「随手拿个相近色」。

  非语法槽位全部从 1337 自己的色板上取（括号里是对 `#191919` 的对比度）：`border` / `selectedBg` ←
  `selection` `#515151`、`borderMuted` ← `invisibles` `#3b3a32`、`warning` ← `constant.numeric` `#fdb082`、
  `success` ← git-gutter 的 `#a6e22e`（1337 自己给「插入」的用色）、`toolTitle` ←
  `foreground` `#f8f8f2`（2026-12-05 起；原先与 `syntaxFunction` 共用 `#8cdaff`）、
  `toolOutput` ← `variable.parameter.function` `#d0d0d0`（11.40:1）、
  `mdListBullet` ← `storage.type` `#fbdfb5`、`bashMode` ← `variable.parameter` `#fc9354`、
  `customMessageLabel` ← PHP 命名空间 `#ffb2f9`。
  思考档走 1337 自己的冷→暖阶梯：`thinkingOff` = `invisibles`、`thinkingMinimal` = `selection`、
  `thinkingLow` ← `support.function` `#6699cc`、`thinkingMedium` ← `entity.other.attribute-name` `#97d8ea`、
  `thinkingHigh` ← `variable.language.*` `#d699ff`，最高两档锁死（见下）。

  **六个锁死槽位是照你指定的值写死的**（不是 1337 的色）：
  `toolDiffAdded` `#8bc391` / `toolDiffRemoved` `#e27878` / `toolDiffAddedBg` `#1c241b` /
  `toolDiffRemovedBg` `#2e1c21`（diff 行前景 + 整行底色四件套）、`thinkingXhigh` / `thinkingMax` `#696969`
  （最高两档思考边框）。锁死时比对过两份 JSON 的解析结果，6/6 全等；现在只剩这份值本身。
  **这里有一个锁死带来的必然后果要交代**：那两个 diff 行底色是**为 `#161616` 卡片挑的**
  （对卡片 1.14 / 1.12:1），换到本皮肤指定的 `#202020` 成功卡片上只剩 **1.02 / 1.01:1** —— 行底色几乎是平的，
  在深色 diff 块里基本看不出来（前景色不受影响，`addedGreen` 对新增行底色仍是 7.83:1）。
  这不是漏改：两侧的锁死要求互相拉扯，行底色要重新可见就得改 `toolSuccessBg` 或这两个底色中的一个。

  另按你要求**把报错色统一到 diff 删除行的前景色**：`error` 不再用 1337 的 `markup.deleted` `#f92672`，
  而是与 `toolDiffRemoved` 共用同一个 `vars.removedRed` `#e27878` —— 共用一个变量而不是两个同值变量，
  这样改一处两边同时变，才叫「统一」。`#f92672`（1337 的 `markup.deleted`）因此彻底退出这份皮肤，
  变量也从 `vars` 里删掉了 —— 连同后面 `mdCode` 换色撤下的 `#ecfdb9`（1337 的 `support.constant`），
  这份皮肤一共放弃了两个 1337 色值。`error` 对 `#191919` 的对比度随之从 4.65:1 变成
  **6.02:1**（在 `toolErrorBg` `#171010` 上是 6.43:1）。新增行侧不动：`toolDiffAdded` / `addedGreen`
  仍是指定值 `#8bc391`。

  四个指定底色：`userMessageBg` / `customMessageBg` `#242424`、`toolSuccessBg` `#202020`、`toolErrorBg` `#171010`、
  `export.cardBg` `#181825`（另配 `export.pageBg` `#111111`，同族推的、比 cardBg 暗一档）；
  `toolPendingBg` 与另三套一样清空成 `""`。
  `accent` / `borderAccent` **保持在 1337 原来的 `#8cdaff`**（`vars.accent`，与 `funcBlue` 各自独立变量）——
  **刻意不跟** codex 0.164 的 accent 回退值 `#63a8f8`（原因见下节）。对 `#191919` 11.38:1。

  `mdCode`（行内代码）与 `mdLink`（链接）则跟 codex，都是 **`#63a8f8`**，各用独立变量（`vars.mdCodeBlue` /
  `vars.mdLinkBlue`）。原先这两个槽位分别指向 `#0d92c1`（你之前指定的深青，变量 `mdCodeCyan`）与
  `#6699cc`（1337 的 `support.function`，变量 `libFunc`）—— 后者**仍被 `thinkingLow` 引用**，所以换值
  必须换变量名，不能直接改 `libFunc` 的值（那会把思考 low 档一起拖走）。`#0d92c1` 与 `#ecfdb9` 现在都无人引用，
  已从 `vars` 里删掉；新开 `mdCodeBlue` / `mdLinkBlue` 两个，变量总数从 35 变成 **36**。

  **codex 0.164 语义同步（2026-10-28）** —— 下次 codex 再升级要判断「皮肤要不要跟」时看这段：

  - **1337 的色值一个字节都没变**：本机 `~/Library/pnpm/store/v11/links/@openai/codex/` 下 0.148.0 /
    0.149.0 / 0.153.4 / 0.154.0 / 0.164.0 五个 darwin-arm64 安装，二进制里嵌入的 1337 theme blob
    （`zenburn` 之后的 count-prefixed zlib 表，raw 4282 字节 / 64 条 scope）sha256 全等。所以「codex
    升级了，1337 就该重取一遍色」这个假设是错的。
  - 变的是**渲染映射**：0.164 的 `markdown_render.rs::MarkdownStyles::for_theme()` 改为从主题 scope 取色
    （提交 `e89b7c442c` + `86ee40c380`，2026-10-15），而 0.148/0.154 的同类文件里还是硬编码
    `Style::new().cyan()` / `.green()`。
  - 1337 没定义 `markup.inline.raw.string.markdown` / `markup.raw.inline.markdown` /
    `markup.underline.link.markdown` / `codex.accent` 中的任何一个 ⇒ 行内代码与链接全部回退到
    `accent_color()`；后者按终端底色分支：深色底 `UI_ACCENT = CHATGPT_BLUE_200 = #63a8f8`，
    浅色底 `#1c64c8`。本机 Ghostty `12-bit Rainbow` 的 `background = #040404` ⇒ 深色分支 ⇒ `#63a8f8`。
  - 这个蓝**不在 1337 的调色板里**（是 ChatGPT 品牌蓝）。旧的 `#8cdaff` 是 pi 侧自选的 `funcBlue`，
    在 codex 里那是 `entity.name.function` 的颜色，从未当过 accent。
  - **`accent` 刻意没跟这条回退值**（用户 2026-10-28 定）：只有 `mdCode` / `mdLink` 采用 `#63a8f8`，
    logo / 光标 / 选中项仍是 1337 的 `#8cdaff`（11.38:1，比 `#63a8f8` 的 7.11:1 更亮）。
  - 关键字**没变**：`keyword` / `storage` / `entity.name.tag` 仍是 `#ff5e5e`，0.164 也没改这些 scope 的消费方式。
  - `markup.heading` 在 0.164 里会经 `readable_color_on()` 做 4.5:1 校正（本机 Ghostty `#040404` 上
    `#75715e` → `#7a7764`）。**pi 没有采用这个色**：2026-10-28 试改成 `#75715e` 后实际看着太灰、不好看，
    当天已撤回，`mdHeading` 仍为 `constant.language` 的橙 `#ff8942`（7.46:1）。
  - **codex 0.174 复审（2026-12-05）** —— 结论：1337 的槽位一个没动，只跟了 `toolTitle`。
    ① 0.174 的 accent 回退值仍是 `#63A8F8`（`style.rs` 的 `UI_ACCENT = CHATGPT_BLUE_200` 未变，1337 仍不定义
    `codex.accent`），**`accent` 仍刻意不跟**（理由不变：`#8cdaff` 11.38:1 比 `#63a8f8` 7.11:1 亮）。
    ② 新增的两条 codex 语义色（警告条暗底琥珀 `#C4A767`、已提交 prompt 底色 = 背景混 12% 白 ≈ `#353535`）
    **没有采用** —— 本皮肤的口径是「非语法槽位从 1337 自己的色板上取」，且 `userMessageBg` `#242424`
    是被指定的四个底色之一。③ 唯一跟的是 `toolTitle`：用户 2026-12-05 定「`•` 后面的标题词一律
    前景色 + 加粗」，与 codex 的 `• `（dim）+ 标题（bold）同形 ⇒ 从 `funcBlue` 改成 `foreground`
    （`#f8f8f2`，11.94:1）；`syntaxFunction` / `syntaxType` 仍用 `funcBlue`。

  与另三套的一个结构性差别：**它也定义了 `bashOutput`**（`#999999`，bash 输出正文的独立灰 ——
  与它自己的 `muted` 同值但各立一个 `vars`，改一个不连带改另一个），机制同 ayu。

三套皮肤共同的两条硬约束：

- **`colors` 正在引用的 `vars` 变量不能删**：`colors` 的值只要不是 `#` 开头（也不是空串）就会被当变量引用去 `vars` 里查，
  查不到直接抛 `Variable reference not found`，**整个主题加载失败**并回退内置 `dark`。反过来，把某个颜色值清空成
  `""` 之后，它原来指向的变量变成无人引用，可以留着也可以删，两者都不影响加载。
  **本仓的做法是删**：皮肤里的 `vars` 只保留仍被 `colors` / `export` 直接或间接引用的条目（例外：扩展自己从
  `vars` 读的几个**自定义色**——`bashOutput` / `addedLine`（或 `diffAddedBg`）/ `removedLine`（或 `diffRemovedBg`）
  ——它们不在 `colors` 里，但也必须保留，删了就等于把这几个特性关掉；`pi-coder-catppuccin` 本来独有的
  `pendingPanel` 于 2026-11-01 那次按 opencode 重标色时随同 `toolPendingBg` 恢复真实值一起删了）。
  另注意 **空串是合法值**，不是「未定义」：`bgAnsi("")` 发 `\x1b[49m`（终端默认底色）、`fgAnsi("")` 发 `\x1b[39m`，
  token 仍在表里，`theme.bg(token, ...)` 不会报错。
- **缺了主题文件会静默降级**：`initTheme()` 加载失败时是 `catch` 后静默回退内置 `dark`，不报错、
  不启 watcher —— 重装时最容易漏的就是这一行（它不在 `cp config/*.json` 那几行的覆盖范围内）。

三套皮肤里都有 pi 官方 schema 没有的自定义色：`toolDiffAddedBg` / `toolDiffRemovedBg`
（diff **整行底色**；`toolDiffAdded` / `toolDiffRemoved` / `toolDiffContext` 三个前景色是标准 token），
`bashOutput` 是第三个（**现在五套皮肤全都有**：ayu / 1337 / coffee / nightfox 早就定义，catppuccin 于 2026-11-01 补上，见下节）。

**pi 1.2.0 起它们写在皮肤文件的 `vars` 里，不在 `colors` 里**（`pi ≤ 1.1.0` 的旧位置是当自定义
`colors` key 写；那版本校验对未知 key 放行，`createTheme()` 把不在那 7 个 ThemeBg 名单里的颜色一律
收进前景表，`getFgAnsi()` 按 key 查表）。1.2.0 把主题 schema 改成严格模式（顶层 / `colors` / `export`
全部 `additionalProperties: false`，且**启动期就校验**）—— 多一个 key 会让**整份皮肤作废**、回退 `system`
主题，所以那三个 key 必须搬进 `vars`。`vars` 不受键名限制，但它只参与解析：pi 不会把 `vars` 条目收进查色表，
所以这三个色现在由扩展自己读皮肤文件取（`extensions/theme-extra/colors.ts`，读 `theme.sourcePath`
+ mtime 缓存 + 用 pi-tui 自己的 `foregroundAnsi` / `backgroundAnsi` 转义 —— 与 pi 内部同一对函数，
逐字节相同）。旧的 `colors` 写法在源码 schema 层面已不可用；`PI_THEME_VARS=off` 可一键关掉整个读取，
退回 pi 原生兜底（diff 底色 → `toolSuccessBg` / `toolErrorBg`，bash 输出 → `toolOutput`）。

主题文件里的色值选择（pi-coder-catppuccin 整套按 opencode 的 `catppuccin` role 表映射、`accent` 取 Mocha `blue`、
`muted` / `toolOutput` / `bashOutput` 同为 `overlay2`；pi-coder-ayu 的 diff 底色按上面那条
「行内混色 + 两侧行底色亮度比」反推等）都写在 JSON 自己的变量命名与 `tool-diff.ts` 的注释里，
改色时以文件为准。皮肤不会自证对错 —— `vars` 里的自定义色写错名字只会静默走兜底（不报错），
所以新皮肤落盘后至少用 pi 自己的校验与解析跑一遍：`validateThemeJson()`（1.2.0 在
`dist/modes/interactive/theme/theme-schema.js`）过 schema、`loadThemeFromPath(path, "truecolor" | "256color")`
渲染无异常，再核对扩展那三个色：改过的皮肤里 `vars` 该有 `bashOutput` / `addedLine`（或 `diffAddedBg`）/ 
`removedLine`（或 `diffRemovedBg`），且与旧皮肤的 ANSI 逐个对得上（`node --test clients/pi/extensions/theme-extra/colors.test.ts`
里的等价性用例就是这条的可执行形式）。移植类皮肤再加一条：把上游那份皮肤文件一起解析，
同名 token 逐个比 ANSI 值 —— 同值才叫「搬运」，不同值要么是漏改，要么是有意 deviation，得在注释或文档里交代清楚。

### `bashOutput`：bash 输出正文的独立颜色（四套皮肤定义了）

`pi-coder-ayu.json` 的 `vars.bashOutput`（值 `#6B7385`，与那条 `… (N tokens hidden)` 折叠提示
同为 `muted` 灰，但**自己一个变量** —— 改 `muted` 不会连带动它）；1337 / coffee / nightfox 也各有一份
（`#999999`，等于它们的 `muted`，独立变量）。它买的是「只改 bash 输出正文的颜色，不跟其他颜色混掉」：
pi 内置的 bash 渲染器把输出正文写死成 `toolOutput`，而那是**所有工具输出共用**的槽
（read / grep / ls 的正文都吃它），所以这个色只能由 `bash-command-collapse.ts` 生效 —— 机制
（在委托内置渲染器的同步窗口里把主题单例的 `fgAnsi` 表里 `toolOutput` 那格换成它）写在该扩展文件头
「输出正文的独立颜色」一节。两条行为要知道：

- **别的皮肤不定义它 = 零影响**：扩展读皮肤文件取不到就什么都不做，照旧走 `toolOutput`
  （内置主题与 pi-coder-catppuccin 现在都是这条路）。反过来，想给某套皮肤也拆出来，
  就是照 pi-coder-ayu 在 `vars` 里加一行；删掉那一行等于回到 `toolOutput`，不报错。
- **它不在官方 schema 里，所以不会出现在 `theme-command.ts` 的色卡预览上**：那只预览画的是
  pi 的标准 token 列表。

## 技能包（`superpowers`）

`git:github.com/jayli/superpowers`（**7.0.2**，2026-11-15 合入上游 v7.0.2 后安装）是一个**pi 包**，通过 `settings.json` 的 `packages`
数组声明，pi 启动时自己拉到 `~/.pi/agent/git/github.com/jayli/superpowers/`（不是 `~/.pi/agent/npm/`，
后者只放 npm 包）。它与 pi 的约定写在包自己的 `package.json` 里：

```json
"pi": { "extensions": ["./.pi/extensions/superpowers.ts"], "skills": ["./skills"] }
```

所以 **pi 包可以同时带扩展和技能**，15 个技能（`brainstorming` / `systematic-debugging` /
`test-driven-development` / `writing-plans` 等）由 **`package.json` 的 `pi.skills` 声明**注册，
不需要往 `~/.agents/skills/` 里拷贝。

> **扩展不再走 `resources_discover`**（2026-11-15 跟上游 #2394 删掉）：那个钩子把整个 `skills/`
> 重新加回，等于把 `pi.skills` 过滤器作废（写 `"skills": []` 也照旧加载全部 15 个）。
> `tests/pi/test-pi-extension.mjs` 现在反向断言它**不存在**。

> 这**取代了** 2026-09-26 那套手动方式（技能装到 `~/.agents/skills/`、靠 pi 原生扫描发现）。
> 手动那份现在只剩个坏掉的符号链接（`~/.claude/skills/superpowers -> ~/.agents/skills/superpowers`，
> 目标已不存在）—— 那是给 Claude Code 的，与 pi 无关，没去动它。

扩展本身只做一件事：把 `using-superpowers` 的引导文本（含 `<EXTREMELY_IMPORTANT>` 标记）在会话里
**持久注入**一次。走的是 `before_agent_start` 返回 `custom_message`（不是请求时的 `context` 变换）——
后者请求结束就恢复、不进会话文件，下一轮的 history 里找不到，去重门坎就失效了。防重复靠扫
`ctx.sessionManager.buildContextEntries()` 投影；另有一个 `context` 钩子作压缩后的安全网。

**与 plan mode 的关系**：`brainstorming` 技能自带完整的设计流程，与 plan mode 二选一（见下文
plan-mode 一节的「brainstorming 互斥闸」）—— 互斥闸靠扫会话投影里 `read` 过的
`/brainstorming/` 路径来判定，包搬家了也能命中（片段匹配）。

## 联网检索（`pi-web-access`）

给 pi 加 `pi_web_search` / `fetch_content` / `source_check` / `get_search_content` 四个工具。
**零配置可用**（不填 key 时检索走 Exa MCP），本机就是这种状态。

> **`pi_web_search` / `fetch_content` / `get_search_content` 三个工具块的展示形态由本仓库的 `web-search-tree/` 接管**（用户 2026-10-02）：
> 为此 `packages` 里那条 `npm:pi-web-access` 写成了**对象形式 + `"extensions": []`**（包仍在册、
> `pi update` 照常升级，只是它的扩展不再自动加载），细节见上文扩展表里的 `web-search-tree/` 一行。
> 因此**不要把这条改回字符串形式** —— 改回去会变成包与本扩展同时注册同名工具，
> 启动时多出 5 条 `Tool "…" conflicts with …`（写在 `[Extension issues]` 里）。

配置里只有一项，但它是**必须的**：

```json
{ "toolNames": { "webSearch": "pi_web_search" } }
```

pi 默认把该工具注册成 `web_search`，而 litellm 的 Anthropic→OpenAI 转换会按名字把**任何叫
`web_search` 的工具**当成 Anthropic 官方内置的联网检索工具（`_is_web_search_tool`），于是把它从
`tools` 里剔除、换成一个空的 `web_search_options: {}` 参数；qoder 后端不认这个参数，工具就**静默消失**
—— 请求正常返回、没有任何报错，只是模型的 tool schema 里没有它（实测：pi 发 8 个工具，网关日志
`tools=7`；只发 `web_search` 时是 `tools=0`）。改名后同一个请求变成 `tools=8`，检索实测可用。

> 排查这类「工具凭空消失」时不要相信模型的自述（它会照着 system prompt 里残留的 `promptSnippet` 猜），
> 要看网关日志的 `tools=N` 计数：pi 发了几个、网关收到几个，对不上就是中间层吞了。

## 子代理委派（`pi-subagents`）

`scout` / `researcher` / `evidence-auditor` / `worker` / `reviewer` / `oracle` / `delegate` 等内置
agent，加 `workflowScript` 脚本化编排。工具名（`subagent` / `subagent_supervisor` /
`contact_supervisor` / `bg_wait` / `structured_output`）都不撞 litellm 的 `web_search` 特判，
所以**不像 `pi-web-access` 那样需要改名**。

### 委派闸门与 Codex 的对齐（2026-09-25 实测）

`AGENTS.md` 的「非显式不委派」闸门**不是过度抑制，而是与 Codex 默认同档**：从 Codex 0.154.0 二进制
（222MB Mach-O）`strings` 抽出 `spawn_agent` 工具的 prompt 原文——

> Do not spawn sub-agents unless the user or applicable AGENTS.md/skill instructions explicitly ask
> for sub-agents, delegation, or parallel agent work. Requests for depth, thoroughness, research,
> investigation, or detailed codebase analysis do not count as permission to spawn.

三方同档：Codex 内置 prompt、pi-subagents 的 `SUBAGENT_SAFETY_GUIDANCE`
（0.77.0 在 `src/extension/tool-description.js:11`，搜 `SUBAGENT_SAFETY_GUIDANCE`；那段字符串随版本改词，别再按旧句子 `Direct parent execution is the default` 搜 —— 0.77.0 已把它改写成 `Delegate only when the operator asked…`）、本仓库 `AGENTS.md`。issue #12 说的「可检视子线程」指的是
**检视面**（`/agent`、agents 面板、`SubAgentActivity`、`SubagentStart`/`SubagentStop` hooks），
不是主动委派策略。

与 Codex 的两处差异已在 2026-09-25 补齐：

1. **授权来源**：Codex 认「用户显式要求 **或** 适用的 AGENTS.md/skill 指令」，旧规则只认用户原话——
   `dispatching-parallel-agents` 这类技能、项目 AGENTS.md 里写明的委派指令永远无法授权委派。
   现已对齐：项目指令/技能也可授权。
2. **打法**：Codex 闸门后跟着一整套委派打法（先规划再委派、只委派不阻塞下一步的 sidecar 任务、
   写集不相交、子代理直接改文件并汇报路径、不重做已委派的活、`wait_agent` 极少用），旧规则只有
   闸门没有打法。现已补入 `AGENTS.md` 的 `## Delegation`。

Codex 另有 proactive 档（`MultiAgentMode` 枚举：`custom` / `explicit` / `RequestOnly` /
`proactive`，配置键 `features.multi_agent_v2.*`），本仓库**明确不采用**。官方文档
（learn.chatgpt.com/docs/agent-configuration/subagents）也说当前版本「spawn agents after a direct
request or applicable project or skill instruction」。检视面（FleetView / fleet inspector /
async run artifacts）pi-subagents 已自带（`docs/observability.md`），无需自建。

### 补回被压缩掉的「主动找并行」（2026-09-26）

2026-09-25 那次把 Codex 闸门后的 **19 条**打法压成 **5 条**，砍掉的主要是 Codex 鼓励主动寻找并行机会
的那一半。后果实测可见：`workflowScript` 在全部会话日志里**零调用**（按 `toolCall` 精确计数：`subagent`
共 6 次，其中 3 次是 `{agent, task}` 直调派活、3 次是 `list` / `guide` 管理动作，没有一次上升到编排层；
详见下一节）——闸门 + 纪律保留、并行主动性砍掉、proactive 档关闭，三层叠加后模型没有任何理由去碰编排层。

补回两条（`AGENTS.md` 的 `## Delegation`，**闸门一字未动**，只加在「授权之后」的打法段）：

| 补回的条款 | Codex 0.154.0 原文 |
| --- | --- |
| 授权后主动在同一轮里找并行机会：写集不相交就按切片各派一个子代理，独立问题一起发出而不是逐个问 | 「Split implementation into disjoint codebase slices and spawn multiple agents for them in parallel when the write scopes do not overlap.」+「The key is to find opportunities to spawn multiple independent subtasks in parallel within the same round…」 |
| 验证只在能与进行中的实现并行、且可能在最终集成前抓到具体风险时才委派 | 「Delegate verification only when it can run in parallel with ongoing implementation and is likely to catch a concrete risk before final integration.」 |

这是**做法 B（补打法）而不是做法 C（放宽闸门）**：授权来源仍只有「用户当前请求 / 适用的项目指令 / 技能」，
「任务大小、复杂度、工具调用数、想并行」依旧不构成授权，「要深入 / 要调研 / 要详细分析」依旧不算许可。
proactive 档仍不采用。差别只在**授权成立之后**：以前模型拿到授权也不知道该主动切并行，现在会。
`AGENTS.core.md` 的蒸馏版同步加了一句（core-rules 按 hash 检测，下个会话自动带替换声明重注）。

### 编排触发机制：workflowScript 零调用的病根（2026-09-26）

上一节补的是「授权之后要主动找并行」，但**没说用什么机制去并行**。实测后果（按 `toolCall` 精确计数，
63 个会话文件）：`subagent` 工具调用共 **6 次**，其中真派活 **3 次**（全在 2026-09-16，全是直调
`{agent, task}`），`workflowScript` / `workflowScriptPath` **零次**。

与上一节两处口径差异，以本次为准：上一节记的「9 次」含 `guide` / `status` / `list` 等管理动作与
非 `toolCall` 形态的提及，此处只数 `role:"assistant"` 的 `toolCall`（得 6）；上一节说「没有一次真派活」
也不准——那 3 次 `{agent, task}` 直调是真派活，只是全部停在直调层、从未上升到编排层。两节结论一致：
**编排层零调用**。

能力其实全在 pi-subagents 里：`runs.run` / `runs.all` / `runs.lanes` / `runs.steer` /
`outputSchema` / typed gate / worktree 隔离 / 三种预算，`subagent` 工具描述本身也写了 `workflowScript`
（`src/extension/tool-description.js:19`）。缺的是**触发**：`AGENTS.md` 对 workflowScript 零提及，模型拿到
授权也不知道有这层，只会发 N 个临时直调。

补法与上一节同构——**做法 B（补打法），闸门一字未动**。`AGENTS.md` 的 `## Delegation` 加一条
「Pick the orchestration mechanism once authorized」，判据直接取自官方 `docs/workflows.md`：

| 工作形状 | 机制 |
| --- | --- |
| 单个有界子任务 | 直调 `subagent({ agent, task })` |
| 需要稳定键控子代理 / 顺序 / 扇出 / 纠偏 / 重试 / 聚合 | **一次**顶层 `subagent` 调用带 `workflowScript`（或 `workflowScriptPath`），子代理全部在脚本内启动 |
| 形状匹配打包模板 | 优先 `/prompt-workflow <name>`（包内 6 个：`parallel-review` / `review-loop` / `parallel-research` / `parallel-cleanup` / `gather-context-and-clarify` / `council`） |

两条硬约束一并写进条款：**不做第二次顶层编排**（官方原文「make exactly one top-level `subagent`
workflow call … rather than constructing a second top-level orchestration」），复合 workflow 加
`timeoutMs` / `toolBudget` / `usageBudget`。条款末尾明写「这是 how，不是新的授权来源，不动闸门」——
授权来源仍只有用户当前请求 / 适用的项目指令 / 技能。

`AGENTS.core.md` 蒸馏版同步一条（core-rules 按 hash 检测，下个会话自动带替换声明重注），否则长会话里
条款照样衰减。`/council` 不是注册的 slash command（`registerCommand` 全表里没有它，由 `council-mode`
skill 驱动），所以条款里只写 `/prompt-workflow council` 这个真实入口。

### 后台子代理的 ambient 扩展（2026-10-19）

**事实**：后台子代理跑在独立的 runner 进程里，`src/runs/shared/child-launch.js:199` 的
`ambientExtensions = host === "runner" && !disableAmbientExtensions` 让它默认加载**父会话的全部
ambient 扩展**（本机实测 42 个，含 statusline / voice / recap / working-indicator 这类纯 TUI 扩展）。
`launchResolvedExtensions.runtime` 只列 pi-subagents 自己要求的扩展，**不等于子进程实际加载了什么** ——
排查时必须读 `recovery-descriptor.json` 的 `disableAmbientExtensions` / `effective`，以及子会话
`session.jsonl` 里那条 system 消息的 `sections`（`project_context` / `memory` / `preamble`）。

**代价（实测）**：42 个扩展、每个子进程 ~250ms 启动；system prompt 103,114 字符，其中 `memory`
一节的 16,955 是 `memory` 扩展的 `before_agent_start` 注入的（每个子代理、每次请求都带）。
收敛到 5 个扩展后 `effective` 是 6（runtime + 5）、86,159 字符（`web-search-tree` 与 `glob-tool`
都不注入 prompt，所以字符数不变）。`glob-tool` 无任何事件 hook（只注册工具与渲染器），
不引入「致命形态」风险。

**致命形态**：任何 ambient hook 在 headless 里 await 不到东西，就会卡住
`AgentSession._emitAgentSettled()` 里 `await extensionRunner.emit({ type: "agent_settled" })`，于是
`prompt()` 永不 resolve。而 pi-subagents 的兜底 `armFinalDrainTimer`（1000ms）同样 `unref`，且紧接着的
`agent_end` 会经 `projectChildLifecycle` 走 `cancel-drain` 把它清掉 —— ref 计数归零后 Node 直接 **exit 0**，
收尾块一步不跑：没有结果文件、没有终态、没有 `subagent.run.completed`，父会话只看到
`Async runner process N exited with code 0 before writing a result`。

本机踩中的具体一笔：`working-indicator` 的 `agent_settled` handler 里 `await subagentsBusy()` →
`recap/subagents.ts` 的 `hasActiveSubagentWork` 发 pi-subagents RPC；runner 子进程里没应答方，唯一出口是
那个超时定时器，而它当时写着 `timer.unref?.()`。**已修**：该定时器不再 unref（最坏多等一个 `timeoutMs`），
同一行旁边留了原因注释，别再「优化」回去。

### watchdog：已关（2026-09-26 开 → 2026-10-21 关）

watchdog 是 pi-subagents 的 opt-in 第二模型审查员：每个回合结束且仓库有改动时，把本轮 diff +
用户 scope 喂给一个独立 reviewer 模型，找漏掉的约束 / 正确性风险 / 测试缺口 / 不安全改动 / 跑偏；
干净静默，high 发现推回模型上下文续跑，low/medium 只给用户看；连续 3 次相同警告判僵局停止
（`docs/watchdog.md`）。**配置在 `settings.json` 的 `subagents.watchdog`**（`src/watchdog/settings.js:331`
读的就是 `~/.pi/agent/settings.json`），现在是：

```json
"watchdog": {
  "enabled": false
}
```

- **关掉的依据（2026-10-21 实测，不是感觉）**：全库扫描 771 个会话，`subagent_watchdog_warning` 条目
  **只有 2 条**（2026-10-04、2026-10-08，都是 low/medium），high 级恰好 **0 次**；同期（09-26 起）
  3,138 个 turn 里 847 个改过仓库 ⇒ 约 847 次审查换 2 次命中（≈0.2%）。改过仓库的 turn 占 27%，
  约 34 次/天。命中本身是真的（一次是文档改章节号后留下的悬空交叉引用，一次是技能文档写了「实测可用」
  其实没测），代价是每次都在 `agent_end` 里 `await`：pi 要等它跑完才清 spinner、才 settle，同时
  推迟 ghost suggestion 与 voice 兜底。243 个 `deepseek-flash-qd` 请求实测 p50 3.7s / p75 7.9s /
  p90 15.3s / p99 28s（上限 `agentEndTimeoutMs` 30s）。
- **最该被质疑的一点**：`main.model` 钉的 `deepseek-flash-qd` 与本机 `defaultModel` 是**同一个**模型，
  而 `docs/watchdog.md` 明确要的是「强且互补」的模型做罕见对抗审查 —— 同模型换个上下文再看一遍，
  盲区高度相关，这直接解释了 0.2% 的命中率。要重开就先换异族强模型（`...:high`），别照抄旧配置。
- **开关**：改 `enabled` 即可（或会话内 `/subagents-watchdog on|off`、`/subagents-watchdog status` 查状态）。
  settings 是启动时读的，改完**下个会话生效**。
- **模型**：`main.model` 必须 `provider/model` 全限定且在 registry 能认证（`model-selection.js:50-71`）；
  省略则继承当前会话模型。注意本网关所有路由 thinking 钉死，审查调用也付 thinking。
- **刻意没开的子项**（都默认关）：`children`（子代理审查，当前不委派子代理）、`clarification`
  （每 prompt 多一次追问审查）、`cadence`（每 N 次工具调用审一次的高频档）。要开再加对应键。
- **超时**：`agentEndTimeoutMs` 默认 30000（`settings.js:9`），审查超时就放弃本次、不拦回合。
- **LSP 预检在本机恒无效**：默认 `lsp.enabled: true`，但 `typescript-language-server` 既不在
  `node_modules/.bin` 也不在 `PATH`，pi-subagents 只自动探测、从不安装 ⇒ 这段永远是 `unavailable`。
- **`working-indicator` 的标签不受影响**：`Subagent watchdog reviewing`（`index.ts` 的 `WATCHDOG_LABEL`）
  是「`agent_end` 后 >2s 还没 settle」的通用提示，不是 watchdog 的输出。关掉 watchdog 后它只在别的东西
  阻塞尾部时出现；`PI_WORKING_INDICATOR_WATCHDOG=off` 可整条关掉。
- **与 verify-loop 的关系**：watchdog 的 Test Gap 类别与 verify-loop 闸重叠（都抓「声称完成但没验证」），
  但闸是确定性零成本、watchdog 是模型判断付成本；关掉 watchdog 后这一层由闸 + 改动 risky 代码时自己走
  `reviewer` 子代理顶上。

### `tools:` 是严格白名单，但真正决定成败的是「子会话注册表里有没有这个名字」

白名单本身的过滤规则（`child-tool-plan.ts`）：**核心内建名**（`PI_BUILTIN_TOOL_NAMES` =
`read` / `bash` / `powershell` / `edit` / `write` / `grep` / `find` / `ls`）里宿主没有的会被剔除、
并记进 `unavailableHostBuiltins`（后台 run 的 `runner.stderr.log` 里那条
`host runtime tool availability omitted [...]` 警告就是它）；**非核心名原样放行**，交给子会话自己的
工具注册表去校验。

所以扩展工具被丢掉通常不是白名单的锅，而是**名字对不上**：内置 `researcher` 的 frontmatter 写的是
`web_search`，而本机 `web-search.json` 已经把该工具改名成 `pi_web_search`，于是子会话注册表里没有
`web_search`，它就在那里被丢掉 —— 这类「工具凭空消失」不要相信模型自述，看子会话实际拿到的工具表。

另一条独立规则：只有**后台**子代理才加载父进程的环境扩展（`ambientExtensions = host === "runner" && ...`），
`async: false` 的前台子会话跑在父进程内，只加载内置 + runtime 扩展 —— 所以前台子代理没有联网工具，
除非 agent 自己用 `extensions:` 声明（但那样环境扩展整体被关掉，`simple-task` 的 `task_*` 之类不再有）。

`settings.json` 只给 **`delegate` / `worker`** 设 `tools: "inherit"`（2026-10-19 调整：`researcher` 已改为显式名单）。
`inherit` 的实现就是 `delete target.tools`（`applyToolsOverride`）—— 白名单整个删掉，子代理拿回
子会话注册表里的全部工具，上面那类名字对不上的问题也就绕过去了。代价是**能力面扩张**：bundled `worker`
是 `read, grep, find, ls, bash, edit, write, contact_supervisor` 八个，`inherit` 后实测多一个 `codemode`
（能在子会话里跑 JS 调工具）。想收就显式列那八个。

**`researcher` 为什么从 `inherit` 改成显式名单（2026-10-19 实测修正）**：`inherit` 会把 `bash` / `edit` /
`codemode` 一并给出去（研究代理变成写手），而它的 frontmatter 写的 `web_search` 在本机实际叫 `pi_web_search`。
现在钉死为 `read, write, pi_web_search, fetch_content, get_search_content, source_check`，
实测子会话工具表正好这六个加 `contact_supervisor`（后者由 runtime 自动补）。
这里有一条**必须一起成立的前提**：子进程的 web 工具来自 `web-search-tree` 的重注册，不是 `pi-web-access`
包（它的扩展被 `packages` 的 `"extensions": []` 过滤掉了）。所以 `web-search-tree` 必须在
`defaultExtensions` 里；否则 `inherit` 也变不出联网工具 —— 2026-10-19 实测过：把它排掉后 researcher 只剩
`read/bash/edit/write/grep/find/ls`，只能退化用 `bash + curl`。

> 旧文写「实测后台子代理拿到 13 个工具，`researcher` 与 `delegate` 都真的联网成功」——那条实测的前提正是
> `web-search-tree` 以 ambient 身份进子进程；前提一变结论就不成立，已按上面修正。

**只读型内置代理（`scout` / `reviewer` / `oracle`）不能设** —— `inherit` 会把 `write` / `edit` / `bash`
一并给出去，破坏只读契约；`evidence-auditor` 的白名单是同一个坏形状，但给它 `inherit` 等于白送写权限，
所以留原样。交互类工具不用手动排除：`ask_user_question` 自己按 `ctx.hasUI` 判断，子会话里自动摘掉。

## MCP 服务器（pi 内置，仓库不再自带）

MCP 由 **pi 0.99.1 的内置扩展 `builtin:mcp`** 提供：**每个 MCP 工具注册成一个 pi 工具**，名字
`mcp__<server>__<tool>`（Claude Code 同款，skill 与权限规则里的写法可以直接搬过来）。本仓库曾自带一份
自研实现（`clients/pi/extensions/mcp/`，2026-09-18 写），2026-09-30 已退役——原因与恢复路径见本节的
最后一段。

配置按 Claude Code 的 `mcpServers` 形状，读两处：全局 `~/.pi/agent/mcp.json` + 项目根的 `.pi/mcp.json`
（同名 server 项目覆盖全局）。字段：`command` / `args` / `env` / `cwd` 走 stdio，`url` / `headers` 走
streamable HTTP；字符串值支持 `${VAR}` 与 `!command`；`enabled: false` 保留条目但不连。

```bash
pi mcp add filesystem -- npx -y @modelcontextprotocol/server-filesystem .
pi mcp add docs --url https://example.com/mcp --bearer-token-env-var DOCS_TOKEN
pi mcp add -l tools --env API_KEY='${TOOLS_KEY}' -- uvx tools-mcp
pi mcp list          # 连每个启用的 server，打印状态 / 工具 / 错误；有错时 exit 1
```

**三条容易踩的差异**（与退役的自研版相比）：

- **`timeout` 单位是秒**（默认 60；`validateMcpServerConfig` 只接受正数秒）——自研版是毫秒，
  从旧配置抄过来的话 `120000` 会被判非法。
- **项目配置只读 `.pi/mcp.json`**，不再从 cwd 往上找 Claude Code 的 `.mcp.json`。要复用已有的
  `.mcp.json`，在项目里 `ln -s .mcp.json .pi/mcp.json` 即可。
- **不支持旧版 SSE**（`type: "sse"` 会被拒），只做 stdio 与 streamable HTTP；文档建议改用同服务的
  `/mcp` 端点。也没有自研版那个 `headersCommand`（命令式动态头），替代物是 OAuth 或静态 `headers`
  里的 `${VAR}` / `!command`。

**展示形态由 `mcp-tree/` 接管**（用户 2026-10-16 定）：MCP 工具块的底色、上下空行与平铺预览
是 pi 内置 MCP 渲染器的观感（它不声明 `renderShell`，落回默认 `Box(1,1,bgFn)` + paddingY）。
本仓库的 `mcp-tree/` 用 `pi.registerToolRenderer` 把 `mcp__*` 的渲染换成树形 —— 与 bash / read /
codemode / memory / tool-search 同一张列位表，**无底色、无上下边界空行**，标题行前置状态圆点。
**只影响展示，不影响执行**：它不注册任何工具，`execute` / `parameters` / schema 引用全归 pi 上游，
MCP 工具的执行、exposure、`tool_call` 钩子（含权限闸）一律不变。细节与测试见扩展表里 `mcp-tree/` 一行。
**Exposure** 决定工具怎么到达模型（每个 server 一个设置，`toolExposure` 按工具覆盖）：`codemode`（默认，
工具只在 `codemode` 脚本里可调、不进模型工具表）、`codemode-deferred`、`deferred`（模型靠 `tool_search` 加载）、
`direct`（像内建工具一样直接声明）、`hidden`。工具多时默认那档很省 token；`autoEnableCodemode` 设 false
可以阻止 MCP 自动激活 `codemode` 工具。

**管理**：`/mcp` 打开 server 管理界面（状态 / 工具 / 完整错误 / 重连 / 登入登出 / 改 exposure /
启用禁用，改动写回定义它的那份 `mcp.json`）；非交互下 `/mcp` 打印状态，`/mcp login|logout|reconnect <server>`
直接执行。**OAuth** 只要 `url` 不带 `Authorization` 头就走：`/mcp login <server>`（或 `pi mcp login <server>`）
开浏览器授权，token 存 `~/.pi/agent/mcp-auth.json` 并自动刷新，`/mcp logout` 删凭据。

**行为**：会话启动时连接，首个 prompt 最多等 10s（没连上的 server 的工具随后才可用）；HTTP 网络错误与
408/429/5xx 重试两次；断线的 server 下次调用时重连；server 报 `tools/list_changed` 时会增删工具。文本结果超过
20KB 会被截中段（**留头留尾**，完整内容存临时文件并把路径告诉模型），`image` 原样转发，`resource` /
`resource_link` / `audio` 降级成一行说明。server 的日志通知追加到 `~/.pi/agent/mcp.log`（>5MB 轮转）。
MCP 调用走 pi 的 tool pipeline，所以 `tool_call` / `tool_result` 钩子（含权限闸）对它们一视同仁。

**关掉内置 MCP 的两种方式**：`pi config` 的 Built-in 一节，或 settings.json 里
`"extensions": ["-builtin:mcp"]`（`pi mcp` 系列 shell 命令不受影响，仍可用）。

**为什么当年自建、为什么现在退役（2026-09-30）**：pi 0.87 时代没有内置 MCP，为了把 Claude Code 那套
server 接进 pi 工具表，写了 12 个文件的零依赖实现（三种传输、自研 JSON-RPC、`headersCommand`、
`/mcp` 命令、`npm run mcp:probe` 探针，132 个 `node --test` 用例）。pi 0.99.1 把 MCP 做成了内置扩展
并同样注册 `/mcp`，两者按「先注册者赢」冲突，每次启动都报
`Extension …/extensions/mcp/index.ts registers command /mcp, so built-in extension mcp was not loaded`。
改用内置后白得 OAuth、`/mcp` 管理界面、`pi mcp` CLI 与 exposure/codemode 集成，代价就是上面那三条差异。
自研版已移到 `~/.pi/agent/retired-extensions/mcp/`（说明见那里的 `README.md`），仓库里的副本随 2026-09-30
那次提交从工作树删除，**完整实现与测试保留在 git 历史**（提交 `bf3ab71`，需要时 `git show bf3ab71`
或 `git checkout bf3ab71 -- clients/pi/extensions/mcp`）。

## 自写扩展：改之前要知道的

每个扩展的完整理由都写在**它自己的文件头注释**里，这里只列「不在文件里、但改错了会静默坏掉」的约束。
除了下文点名的那些，`extensions/` 下还有一批较小的显示层 / 输入层扩展：

| 扩展 | 作用 |
| --- | --- |
| `thinking-collapse.ts` | thinking 块恒定**只占一行**，两种加载动效（`/thinkflow`，**默认 off = 摘要 spinner**）：所有换行（模型自己折的行、空行分段、列表项、代码围栏内）全部拼进同一条连续文本 —— 上一段结束后下一段直接接续在上一段的结尾，**不另起一行**；`on` 时这条文本横向滚动（行尾永远是最新 token），`off` 时先拼成一条连续文本再抽出**一句摘要**（见下）；**段落接缝（空行处）中文 ↔ 中文补一个逗号**（上段末尾已有标点不重复补，英文/混排仍按空格规则，段内折行不补），行首 `Think: ` 标签（顶格，无竖线 gutter），整行超宽时从头部丢掉溢出字符、行首补 `…`，行尾永远是最新 token，不折行；**行尾不顶格**（用户 2026-10-27 定）：可见宽度比终端少 **3 列**（`window.ts` 的 `RIGHT_INSET`，2026-10-27 定为 3 列，2026-12-08 短暂改成 5 列后当天改回 3 列），滚动行与右边框之间始终留着约 3 个英文字符的距离，窄到扣完这 3 列就装不下「标签 + `…` + 1 列正文」时不扣（宁可顶格也要保住标签）；**没有短段回填补满逻辑**（曾有，会打断流动观感，已移除），短 thinking 行尾留白不补；**行内转义会被 marked 吃掉 → 必须转义**（用户 2026-10-12 报的折行，**与 `/rainbow` 无关**，该特性已于 2026-10-28 移除）：pi 会把本扩展的出口文本再交给 marked 解析一次，而窗口夹在标签两边的斜体转义 `\x1b[23m` / `\x1b[3m` 对 marked 眼里只是一串普通字符 —— 它的 **email 自动链接**规则会把尾巴上的 `3m` 当成邮箱用户名的一部分吞进链接，转义被截成 `\x1b[`：没有终止字符 `m`，`visibleWidth` 不认它，残尾就以可见文字显示出来，行宽跟着超预算 → pi 二次折行、续行没有 `Think: ` 标签；同类第二条路径（**至今仍活在绝大多数情况下**）是正文里的**未配对 `](`** 让 CSI 的 `[` 变成 markdown 链接左括号（`[3msee foo](bar)` 整个被当成链接，文字只剩 `3msee foo`；真实语料里 **443/54221 个 thinking 块**含 `](`）。修法是 `window.ts` 的 `escapeMarkdownHooks` 把 `@` 与未配对的 `]` 转义成 `\@` / `\]`（marked 的 escape 规则吃掉反斜杠、渲染后逐字还原）。三个必须同时成立的细节：① 转义在**拼接文字之前**做（`scanMarkdownHooks` 整条跳过 ANSI，所以对已夹控制码的字符串也安全；插入的反斜杠不占可见宽度）；② `]` 的配对与 `@` 是否在 URL 里都按**窗口内**的可见字符判（头部截断可能把 `[` 或 `https://` 挤掉，此时那些字符确实危险，实测 `pass@x.com/path` 会拆转义）；③ 判 URL 要用**可见词**而非原始下标切片 —— 任何 ANSI 都会让原始切片把转义算进词里、`https://` 永远匹配不上（实测过的 bug）。**刻意不转义 URL 里的 `@`**：marked 的 `url` tokenizer 先把整个 URL 吃掉（实测不泄漏），而 URL 内部插的反斜杠 it 不会吃，渲染出来就成了 `https://user:pass\@localhost:8002` 这个带反斜杠的假 URL；也不转义 code span 内容。转义会让原文变长，所以宽度预算改用 `hookAwareWidth`（= `widthOf` + `countMarkdownHooks`，两者共用同一条扫描）预留这部分开销，「出口行原始宽度 ≤ 预算」这条不变量照旧成立；不含 `@` / `]` 时与 `widthOf` 完全等价。刻意**只**转义这两个字符：每多一个转义 pi 就多切一个 `escape` token，实测连 `<` / `!` / `$` / `*` 一起转会让 **129/5940 帧各多切一个 token**，已否决。频率：`@` 在 3450 万字 thinking 语料里出现 2113 次、`]` 7668 次（各 0.006% / 0.02%）。实测效果（300 块 × 10 宽 × 3 前缀 = 9000 帧，真 pi-tui Markdown，修前修后同进程对比）：**折行 6→0**、**转义残尾 9→2**（剩下 2 帧是模型自己在 thinking 里写了字面 `\x1b[22;39m` 文本，与本 bug 无关）、**可见反斜杠帧集合与修前完全相同（44 帧，都是内容自带的 shell 续行 `\`）**。代价一项，实测过：宽度预算预留反斜杠后头部截断位置会前移，133/9000 帧的**可见文字少了开头最多 19 个字符**（尾部永远是最新 token，不变）。另有 5 帧的可见文字从修前的转义残尾变成干净文本；**两种加载动效（`/thinkflow on|off`，落盘 `~/.pi/agent/thinkflow.json` 的 `{"scroll": bool}`，`PI_THINKFLOW=on\\|off` 只改初始值）**：`off`（**默认**） = **摘要 spinner**（用户 2026-12-08 重新设计，2026-12-08 实施）—— 这一行**不再承载流式文本**：屏幕上是一句滞定的摘要，每次换句后抽 [0.4s, 1.1s] 分段加权随机冷却（[0.4s, 0.7s] 占 3/4、(0.7s, 1.1s] 占 1/4，中位数 0.6s，与灯光趟边界解耦，用户 2026-12-15 定）。摘要从**流式到达的原文里抽**，**完全离线**（不出网、不调模型、无新依赖，实现在 `thinking-collapse/summary.ts`）：候选按**六层**筛（每层只补上一层的缺口，见 `summary.ts` 头部）：**① 结构层** —— 列表边界（换行 + `- ` / `2. `）在折叠空白**之前**切开、句点后跟数字也断句、句尾 `**` 与残留列表标号先剥（旧断句只认「句点 + 空格 + 大写」，于是 `1. foo. 2. bar.` 被粘成 `…foo. 2.`，实测 4.3% 的摘要是这种畸形）；**② 问句层** —— 问号结尾**整类拒**（旧规则里 `is|does|do` 既领陈述句也领疑问句，实测 9.1% 的摘要是问句）；**③ 过程话层** —— 先剥话语标记（`Actually —` / `So` / `其实`）**再**匹配前缀，否则 `Actually — let me check` 绕过只锚句首的前缀组（实测 83 条漏网），另拒元话语（`enough context` / `上下文够了`）；**④ 强断言层** —— 系动词 / 因果 / 结论词；**⑤ 弱断言层** —— 缩写与所有格（`doesn't` / `that's` / `Egg's`：`\bdoes\b` 匹配不到 `doesn't`，旧规则漏判里 **26.7%** 是这种）；**⑥ 句式模板层** —— 按「这句话在陈述一件事」的**形状**判定，英文 9 族（存在句 / 使用调用 / 否定限定 / 情态 / 结论引导 / 标签行 / 箭头结论 / 验证结论 / 数值等价）+ 中文 14 个**语义家族**（因果 / 说明 / 存在 / 包含 / 映射 / 变更 / 流向 / 结果态 / 比较 / 关键 / 依赖 / 能力 / 约束 / 可行），救回纯动词句（`React uses /static/.`、`这也直接导致上轮那个后果。`）。另拒**英文祈使句**（`Now write the tests.` / `Need to find…` 是指令不是发现）。长度**按语言分档**：中文 12 字 / 240 字、英文 20 字符 / 170 字符（中文信息密度约英文 2–3 倍；旧规则一律 20 字符，把 `其实是缓存的问题。` 判太短却放行同义英文句，中文区丢掉 604 个候选、长流水句丢掉 1,490 次）。在合格候选里取**最后一个**（尾部偏好 = 最接近「现在在想什么」）。这是**引用**而非概括 —— CC 那句摘要是 Anthropic 服务端的 `thinking.display: "summarized"`，而本机网关的 deepseek / qwen / qoder / glm 全不是 Anthropic，永远拿不到该字段。规则依据**两套真实语料 4,454 块**（pi 会话 3,707 + Claude Code 项目 747）实测：整体覆盖 **92.5%**（pi 92.2% / CC 94.1%），中文 **98.7%**、英文 **82.3%**；问句 **0.0%**、编号粘连 **0.0%**、过程话 **0.3%**、回溯段落数 p50 1 / p90 3（旧规则 79.4% 的摘要不取自最后一段，p90 回看 4 段、max 20 段）。英文天花板由内容决定：剩余失败里 **84% 是真的过程话**（`Let me look at…`），那些块确实没有可引用的一句话，这是「抽取而非生成」的必然上限 —— 唯一能再补 5 个百分点的开关是「允许过程话兜底」，代价是 **55.6%** 的摘要变成过程话，已否决。被否掉的本地策略（除上面这些）：首段打分抽取（段落边界 0% 抖动，但只显示开头）、最后一句可用（流式期间抽到的几乎全是 `Let me check X`）、最后一句 + 只允许完整句（首个摘要推迟到 p50 28.9s）。**尾部截断对齐到行首**（旧实现直接 slice，会把 `Let me read more of the file.` 截成 `me read more of the file.` —— `me` 不在过程话前缀里，于是残句被当成结论）。**切换节拍 = 随机冷却、与灯光解耦**（用户 2026-12-15 定）：每次换句后抽一个分段加权冷却：`[400, 700]ms` 占 3/4、`(700, 1100]ms` 占 1/4（两段内各自均匀，中位数 600ms，用户 2026-12-15 加权）；冷却期内新候选只留最新一句不显示，到期后下一次检查拿最新全文里最后一句合格句、与当前不同才切换并重抽冷却。原本每 2s 灯光趟边界换一次：趟边界会把随机冷却量化成固定 2s 一换、随机性失效，所以摘要按自己的冷却时刻判、灯光照旧每 2s 独立扫，切换可能落在扫光中途或静止段（用户 2026-12-15 选的口径）。内容替换仍要在**渲染层补丁**里（`light-render.ts` 的 `onLightPass`）：pi-tui 的 `Markdown` 对同文本同宽度走渲染缓存，灯光推帧时不重新跑 transformer。流式段的摘要状态按**稳定段键**（`thinking_start` 时分配 `liveSummaryKey`）存；旧实现按内容哈希存 —— 每个 token 换一个键，冷却状态每次从空开始、每帧都能切摘要，这正是晃动眼的根因。**首帧不空**（用户要求三）：抽不到摘要时退回到**原文首行**（切到预算宽度），于是 Think 内容第一行就上屏、灯同时开始扫。**永不折行**（要求二）：摘要按 `rowBudget` 的 `contentWidth` 尾部截断补 `…`，行尾照旧留 `RIGHT_INSET` 3 列。`PI_THINK_LIGHT=off` 时灯不扫、也不推帧；摘要仍随 token 触发的渲染按随机冷却推进（用户 2026-12-08 选的口径：功能不依赖装饰层，关灯只关动画）。标记里带**段键**（`encodeLightMark(cols, key)`），因为同一帧可能同时渲染多条带标记的行（**仅 live 行**带标记——2026-12-16 起 `context.isStreaming && thinkingStreaming` 才判 live；此前历史行也挂，会在 resize 让历史重渲染后每帧变 ⇒ `firstChanged < viewportTop` ⇒ `fullRender(true)` 清屏重画整份 transcript）。代码路径上 `buildThinkingRowView` / `advanceFlow`（切行）**已不参与 off 模式的出口**，保留在 `window.ts` 里不再接线。灯光的旋钮（都能用 env 覆盖）：`PI_THINK_LIGHT=off` 只剥标记不上色，`PI_THINK_LIGHT_PERIOD_MS`（默认 2000）、`PI_THINK_LIGHT_SPEED`（列/秒，默认 160）、`PI_THINK_LIGHT_BAND`（带宽列，默认 24）、`PI_THINK_LIGHT_TICK_MS`（推帧下限，默认 16 = pi 自己的渲染节流）。灯光的旋钮（都能用 env 覆盖）：`PI_THINK_LIGHT=off` 只剥标记不上色，`PI_THINK_LIGHT_PERIOD_MS`（默认 2000）、`PI_THINK_LIGHT_SPEED`（列/秒，默认 160）、`PI_THINK_LIGHT_BAND`（带宽列，默认 24）、`PI_THINK_LIGHT_TICK_MS`（推帧下限，默认 16 = pi 自己的渲染节流）。`on` = 上面那条水流滚动行（行为完全未变）。两种模式共用同一套宽度预算（`rowBudget`：右侧 `RIGHT_INSET` 3 列留白、窄终端先丢留白再丢标签）与同一条出口链（删落单反引号 → 转义 markdown 钩子 → 尾部兜底截断），所以切模式不会看到行尾左右横跳。**收尾只有一种形态**：thinking **一结束**（`thinking_end`，不等整条消息）就换成一行 `Thought for 23s (234 tokens)`（仍由 pi 的 thinking 样式提供斜体，恰好一行，窄终端从尾部截断补 `…`）—— 旧的 `/think-tail on`（把最后那截推理留在 `Think: ` 后面当残影）已按用户 2026-12-08 要求连同开关与 `PI_THINK_TAIL` 一起删除。两个数字的口径：**秒数只算 Think 段**（`thinking_start` → `thinking_end` 实测，用户 2026-10-26 定）；**token 由 thinking 原文现算**（宽字符 1 token、窄字符 1/4，与 working-indicator 的 spinner 同口径）—— 本机网关的 `usage.reasoning` 恒缺，读它只会让数字消失，而整段现算与逐 delta 累加严格等价，所以 live 与恢复会话的数字天然一致。渲染器 context 里没有消息身份、也没有 contentIndex ⇒ 段键只能按**内容**查（`thoughtRunKey` = 归一后文本的 FNV-1a + 长度，归一规则与 pi 拼 thinking 块的 `trim()` + `\n\n` 一致），分组口径也照抄渲染器（相邻 thinking 块拼成一条 markdown，遇到正文/工具就断开），多段时登记组的**时长之和**。**查不到秒数就不显示摘要**（宁可保持残影，也不自造数字）：恢复会话靠 `session_start` 扫 `sessionManager.getEntries()`，用每条 assistant 消息的 `durationMs`（整条响应，比 Think 段略长 —— 会话文件里没有更细的时间戳）预填；表上限 400 条，超了丢最老的。已知边缘情形（与摘要切换的 `thinkingStreaming` 同类，刻意不治）：同一条消息里「thinking → 正文 → 又 thinking」时第二段流式期间第一段会重新显示滚动窗口；逐字重复的同一段思考共用同一个秒数 |
| `fenceless-code-block/` | Markdown 代码块去掉开合围栏（连 `lang` 标签一起），代码正文按 pi 的缩进铺开、语法着色保留，**不加底色**（观感来自 npm `@itc-steve/pi-theme`，但只取去围栏这一半）；`render.ts` 是纯逻辑（量度 / 折行 / Markdown 类都注入），入口只接线。`PI_FENCELESS_CODE=off` 关闭 |
| `user-message-bar/` | 用户消息**只有第一条正文行**行首画加粗的 `›`（U+203A）再空一格；续行正文补两格空格对齐，Box 的上下内边距行与正文内空行都不画字形。用户 2026-10-28 定的形态：旧版每行一条 `▏` 竖线，现在整条消息只留一个加粗首行标记。标记走 **皮肤的 `muted`** 色（`PI_USER_MESSAGE_BAR_COLOR` 可换槽位；兜底顺序 `muted` → `selectedBg` → `toolDiffAdded` → `text`），字形前后是独立的 `\x1b[1m` / `\x1b[22m`，不会把正文染粗；并**跟着消息底色**（不抠底）；标记占原本那一格左内边距，多空的一格（`BAR_INDENT`）从**行尾补白**里等量吃回来，所以底色 / 行宽 / 折行位置全不变（pi-tui 对超宽行直接抛错，多一格都不行；`outputPad = 1` 时 Box 只给孩子 `width - 2` 列，已在 `index.test.ts` 用长正文折行逐行验宽度）。**框上方那行抬头已于 2026-10-27 整体移除**（用户：没用了、放着浪费）：`/title-bar on|off` 开关、发送时间 / 轮次号 / 压缩次数 / 会话时长全部删除，`title-bar.ts` 与 `user-message-bar.json` 一起不再存在，抬头那套会话分支查询（`getBranch()` 数压缩次数、算窗口时长）也随之不再读 `sessionManager`。**但它给会话第一条用户消息上方补的那条空行保留**（用户 2026-10-26 定，2026-10-27 明确要求不许跟着删）：`startup-logo` 说明段最后一行字形底下紧接就是方框第一个内边距行，靠这条缝隔开；抬头在时它是「关掉抬头之后才补」，抬头删掉后就变成**一直补** —— 判据只剩「头顶是 `startup-logo` 画的 header」（它把内置 header 连同下方那条 `Spacer(1)` 一起静音了）与「这是聊天区里的第一条用户消息」（`installUserMessageGap` 按容器是否为空打 `GAP_KEY` 标记，`addMessageBoxGap` 再插一条裸空行、并把 OSC 133 zone 起点挪到它上面，行数只加 1），第二条起不补（pi 自己已给 `Spacer(1)`）。`bar.ts` 是纯逻辑，入口只接线；取色源在 `session_shutdown` 时摘掉、读皮肤再兜一层 try/catch —— 会话替换（`/clear`、`/new`、`/resume`、`/fork`、`/reload`）时 pi 会作废旧 ctx，而旧消息这时还挂在聊天区里，渲染 tick 里抛出的 stale-ctx 异常没人接得住，会直达 pi 的 `uncaughtException` 把进程带走。`PI_USER_MESSAGE_BAR=off` 关闭。 |
| `assistant-message-bar/` | **assistant 正文块**（用户 2026-12-12 定，与上一个扩展的 `›` 成对）：首行画加粗的 `•`（U+2022）+ 一格，续行两格对齐 —— 原先是 1 格左内边距，现在正文起点在第 2 列。**只动正文块**：thinking 行（pi 用另一个 markdown 槽或 `Text` 渲染，仍是 1 格）与 pi 自己插的空行一格不碰，行区间按 `markdownSlots` 的 `kind === "text"` 与 `contentContainer.childLines.parts` 的偏移算出来。**多占的那一格从行尾补白里等量吃**，所以每行可见宽度 / 折行位置 / 右边距 / 整行补白与改之前逐字节相同（`pi-tui` 主屏渲染器对超宽行直接抛错，多一格都不行）。**刻意不改 `Markdown.paddingX`**：那个左右对称，改成 2 会连右边距一起变、并让正文提前一列折行；也**不补空格**（每行已被补到整宽，补一格就超宽）。行尾补白不够时依次退化：先少空那一格（`•正文`）、再连标记也不画 —— 宁可少画，不能撑宽。标记走 **皮肤 `muted`** 色（`PI_ASSISTANT_MESSAGE_BAR_COLOR` 可换槽位；兜底顺序 `muted` → `selectedBg` → `toolDiffAdded` → `text`；取不到色时仍画裸 `•`），字形前后是独立的 `\x1b[1m` / `\x1b[22m` + `\x1b[39m`，不会把正文染粗。`outputPad = 0`（pi 设置项）时标记与那一格都从行尾借。`bar.ts` 是纯逻辑，入口只接线；取色源在 `session_shutdown` 时摘掉、读皮肤兜一层 try/catch（同上一个扩展的 stale-ctx 教训）。`PI_ASSISTANT_MESSAGE_BAR=off` 关闭。 |
| `session-list-bg/` | 会话内 `/resume` 弹出列表里**选中行的底色**跟**用户 prompt 的底色**走（主题槽 `userMessageBg`，用户 2026-10-28 定：与补全菜单选中行同一个 surface），不再跟 pi 原本的 `selectedBg` —— **第二轮（同日）把五套皮肤的 `selectedBg` 直接改成了与 `userMessageBg` 同值**，所以现在这两条路得出一致的颜色，扩展的换色那一半在现网皮肤下已经是个空操作（留着是为了换到别的皮肤、或者被 `PI_SESSION_LIST_BG=<槽位>` 指到别的槽位时仍然成立）；**真正一直在干活的是修那个真 bug：选中行被缩略成 `…` 之后，`…` 往右（含 `…` 本身与行尾的消息数/时间）没有底色**。根因在 pi 的 `SessionList.render`：它先 `truncateToWidth(…, "…")` 截正文、再 `theme.bg("selectedBg", line)` 整行上底色，而 `truncateToWidth` 截断时写的是 `prefix + "\x1b[0m" + 省略号 + "\x1b[0m"`（pi-tui `utils.js` 的 `finalizeTruncatedResult`）—— `\x1b[0m` 是**全属性复位**，连整行开着的底色一起清掉。第一次截断在任何终端宽度都会留下那个裸 `\x1b[0m`，所以与宽度无关、只要标题被缩略就出现（`index.test.ts` 有一条把“补丁前 `charsOutsideBg > 0`”当 bug 证据断言的阴性对照）。**注意 `from === to` 时不能提前返回** —— 皮肤同色后颜色已经对了，但那个裸复位照样清底色，提前返回会让修 bug 的那半静默失效（两端都有用例钉住）；真没得补（行里既无 `\x1b[0m` 也无 `\x1b[49m`）时才返回原字符串。修法在**输出层**：包一层 `SessionSelectorComponent.prototype.render`（pi 的 `SessionList` 是文件内私有类、包根不导出；`SessionSelectorComponent` 在包根导出，且 `InteractiveMode.showSelector()` 挂进 `editorContainer` 让 TUI 调的就是**它**的 `render()`），对“以 `selectedBg` 开头”的行把行首底色换成 `userMessageBg`，并在**每个**会清掉底色的位置（`\x1b[0m` / `\x1b[49m`）后面把新底色补回来、行尾收一个 `\x1b[49m` —— **可见字符一个不动、宽度不变**（只增删 SGR，所以 CJK / 折行不用重算）。判据只用一个公开事实（主题槽名），不读任何私有字段；皮肤在**渲染时**才读，`/theme` 换肤下一帧即生效。`row.ts` 是纯逻辑（不 import pi），`index.ts` 只接线：模块求值时先装一次（赶在首次渲染前，取色源为空时安静地原样返回）、`session_start` 再把取色源换成活的皮肤 —— **重复安装只更新 `slot` 与 `theme`，不重包一层**（首次安装的 `theme` 是 `() => undefined`，只换槽位会让 wrapper 永远拿不到皮肤，这里踩过一次）；读皮肤整条包 try/catch，旧 ctx 作废时不重绘也不抛（渲染 tick 里的异常会把 pi 带走）。`PI_SESSION_LIST_BG=off` 关闭，其余非空值当槽位名（默认 `userMessageBg`）。**第三轮（同日）：选中行正文去粗体、改 `accent`**（用户：「选中的正文的文本是加粗的，不要加粗，选中的正文文本的部分用 accent 颜色……除了最后的 `11 5h` 这个文案，剩下的文本不加粗，用 accent 颜色」）。pi 那行是 `bg(selectedBg, cursor + prefix + bold(fg(messageColor, msg)) + 空格 + fg(dim, "42 now"))`，所以**正文就是那个 `\x1b[1m … \x1b[22m` 区间**，行尾的消息数/时间在它外面 —— 判据只靠这一条顺序事实。三条替换：`1m` 不输出、换成 `getFgAnsi("accent")`（accent 槽缺失时只去粗体）；区间里 pi 自己的前景色（命名会话 `warning`、当前会话 `accent`）用强调色**顶掉**而不是叠上去；区间里的 `\x1b[0m` / `\x1b[49m` 复位后把**底色 + 强调色**一起补回来（标题被缩略时那个裸 `\x1b[0m` 就落在粗体正中，`…` 往右那截全靠这一下）。`22m` 必须原样留着 —— 它同时是皮肤 `dim` 的 `2m` 的关门。约束仍然是**只改 SGR、可见宽度一格不动**（`truncateToWidth` 会为超宽行直接抛），实测 50/80/140 列下 `plain()` 与补丁前逐字节相同、无一行超宽。`PI_SESSION_LIST_TITLE=<槽位>` 换色，`off` / `none` / `-` = 只去粗体不染色。**第四轮（同日）：搜索框提示符 `> ` → `Search: `**（用户：「输入区域的前面的提示符是 `> `，改成 `Search: `」）。那个 `Input` 是 pi 的 `SessionList` 构造函数里 `new Input()` 建的、没传 options，所以落到 pi-tui 的默认提示符；换法就是在同一个原型包装器里、`render` **之前**把 `this.sessionList.searchInput.prompt` 写成目标值 —— 宽度由 pi 自己按新提示符重算（`width - visibleWidth(prompt)`），整行仍恰好铺满，鼠标命中列也是 `Input.handleMouse` 现算的，不需要额外修。`search-prompt.ts` 是纯逻辑（不 import pi），形状对不上就安静跳过（渲染 tick 里抛出去会打死 pi）。`PI_SESSION_LIST_PROMPT=<文本>` 换提示符（末尾缺空格自动补一个），`off` / `none` / `-` = 保留 pi 的 `> `。**第五轮（同日）：只有选中行才带 accent**（用户：默认选中第一项、那项是 accent；往下选其他项时第一项的 accent 去不掉，永远亮着）。这不是本扩展造成的 —— pi 的 `SessionList.render` 里 `messageColor = isConfirmingDelete ? "error" : isCurrent ? "accent" : hasName ? "warning" : null`，`isCurrent` 表示「这一行是当前正在用的会话」、**与光标在哪无关**；而 `/resume` 的默认排序把当前会话排在第一项、`selectedIndex` 默认也是 0 ⇒ 打开时看起来像「选中的第一项是 accent」，光标移走之后它照旧亮着。修法是把非选中行上**恰好等于**皮肤 `accent` 的前景色换成终端默认前景色（`\x1b[39m`，pi 给普通行本来就不写颜色）；`warning`（命名会话）/ `error`（删除确认）/ `dim`（树前缀与行尾消息数、时间）一个字节都不动 —— 那是状态色，不是选中信号。**这一半必须在列表层做**：`repaintListRows` 包的是 `sessionList.render`（实例方法），因为列表的输出是 `[搜索框, "", 会话行…, (滚动提示行)]`、行的范围是结构性的；而外层 `SessionSelectorComponent.render` 的输出里夹着边框与抬头，那些**也**是 accent（`DynamicBorder(s => fg("accent", s))`），在那一层洗色会把边框一起洗掉。`SessionList` 是 pi 的文件内私有类、包根拿不到原型，所以装在**实例**上（`Symbol.for` 记账、每帧只更新槽位与取色源）。洗色用的 accent 与 `PI_SESSION_LIST_TITLE` 无关（pi 写死 `fg("accent", …)`，用户把选中行正文换成别的槽时那个颜色照样得洗掉）。约束不变：只换 SGR、可见宽度一格不动。****不覆盖 `pi -r`**：启动时的 `--resume` 选择器在扩展加载**之前**就画完（`main.js` 里 `createSessionManager()`/`selectSession()` 先于 `createAgentSessionServices()`），要盖它只能给 pi 安装目录的 bundle 打补丁，本期按用户选择不做。 |
| `skill-invocation-reorder.ts` | `/skill:name 提示词` 的**显示顺序反转**（用户 2026-10-14 定）：pi 内置是「先 `[skill] name (ctrl+o to expand)` 折叠行、后用户消息」，本扩展改成「**先用户消息、后 skill 折叠行**」，且用户消息框里显示的是**用户敲的完整命令原文** `/skill:name 提示词`（pi 展开后只剩提示词那截，`/skill:` 前缀已丢，所以由 `reconstructSkillCommand` 从 skill 块重建）。**skill 折叠行去掉底色与尾部空行**（用户 2026-10-14 追加）：pi 给这个组件套的是 `Box(outputPad, 1, t => theme.bg("customMessageBg", t))`，整块（含上下两条内边距行）都刷底色；本扩展构造后调公开的 `setBgFn(undefined)` 拿掉底色，再**裁掉末尾那条下内边距行**（底色一去它就只是屏幕上一条多余空行）；**上内边距行要留** —— 它是用户消息框与 `[skill]` 行之间的那条间隔（用户明确说这条是对的）。裁剪从渲染结果上做而不是写 `paddingY`：`Box` 只有公开的 `setPaddingX`，**没有** `setPaddingY`（`paddingY` 是 TS 私有字段），写私有字段能生效但 pi 一改名就静默失效，而裁剪是纯输出层的、pi 哪天自己把 `paddingY` 改成 0 也只是让它变成空操作。点击展开不受影响：父容器按 `render()` 行数算鼠标布局，`Box.handleMouse` 仍按 `paddingY = 1` 换算坐标，裁掉的是**末尾**那行、`[skill]` 正文行的 y 坐标没变。折叠/展开两态、ctrl+o 全局展开、展开态的 Markdown 渲染全部原样保留（比换掉整个组件安全）。**只改显示不改发送**：发给模型的仍是 pi 展开后的那一条 user 消息，session 记录 / 模型上下文全不受影响。实现是 `InteractiveMode.prototype.addMessageToChat` 原型补丁（与 `user-message-bar` 同一手法，扩展 import 到的就是 pi 渲染用的那个类），命中条件极窄（`role === "user"` 且 `parseSkillBlock` 非空且有 `userMessage`），其余一切原样委托原函数；命中时完整复刻 pi 原分支每一步（前置 `Spacer(1)`、`setExpanded(toolOutputExpanded)`、`populateHistory` 写回编辑器历史）只调换两块先后。取不到私有字段（pi 改了内部结构）时退回原函数 —— 回到默认顺序而不是崩。`Symbol.for` 做幂等（`/reload` 不重复包）。**为什么不在 `input` 钩子里记原文**：那是跨钩子共享状态，而输入可能被排队（streaming 的 steer/followUp）延后渲染，期间再敲一条 `/skill:` 会覆盖掉前一条 —— 画错比画少更糟；重建则无状态、无时序依赖，resume 回放也能用。`PI_SKILL_INVOCATION_REORDER=off` 关闭。12 条端到端断言见 `skill-invocation-reorder/skill-invocation-reorder.test.ts`（真加载器 + 真 `InteractiveMode`，含「先换掉 addMessageToChat 再加载扩展」这个让委托可断言的手法；去底色/去尾行那条带 pi 原版组件的对照组 —— 原版必须**有** `\x1b[48` 且末行**是**空行，否则「没有」的断言是空转） |
| `interrupt-marker/` | **ESC 中止后把「用户中断」写进模型上下文**（用户 2026-10-30 定，对齐 CC 的 `[Request interrupted by user]`）：pi 在下一轮请求里整条丢弃被中止的 assistant 且不写任何中断提示，模型只见 `[老 prompt][新指令]` 才「接着干老活」。本扩展在 `agent_settled` 且 `aborted` 时落盘一条**可见**的 `custom_message`（`customType: "user-interrupt"`，英文，一行 dim 文字；渲染器是自己注册的 —— 不注册的话是 `customMessageBg` 灰底方框加 `[user-interrupt]` 标签）；文案是 `[Request interrupted by user]`，分支尾部（跳过内容为空的失败 assistant）是 `toolResult`、其中有没成功的、且跳过的空 assistant 里没有 aborted 的（即**工具阶段**被打断，而不是工具跑完后模型回复阶段被 ESC）时换成 `[Request interrupted by user for tool use]`。**半截输出只在标记在场时才请求期复活**：`context` 里把后面跟着标记的被中止 assistant 临时改写成 `stopReason: "stop"` 的短回复（只留非空 text，丢 thinking 与半截 toolCall），存储里的消息不动（红色 `Operation aborted`、`agent_settled.aborted`、`verify-loop` 的 outcome 判断都依赖原值）；旧会话与从被中止条目分叉出来的分支保持原样。**为什么挂 `agent_settled`**：被中止的运行会跳过 `agent_before_settle`（实测不触发），而 `agent_settled` 处理期间提交的 prompt 被 pi 延后，所以前面有慢的 settled 处理器（本机那个厂商 dashboard 扩展会 await 外部 hook）也不会让标记晚于新 prompt。`PI_INTERRUPT_MARKER=off` 关闭（加载期读取）。设计与实测见 `docs/superpowers/specs/2026-10-30-interrupt-marker-design.md`；`node --test extensions/interrupt-marker/{core,index}.test.ts`（31 例）+ `interrupt-marker.e2e.test.ts`（真 pi RPC + 假 LLM，8 例，找不到本机 pi 则 skip）。 |
| `worktree/` | **`/worktree` 把会话真正切进一个隔离的 git worktree**（用户 2026-10-30 定，解决「模型靠 `cd <worktree> && …` 假装隔离，statusline 却还显示主仓 diff」）：pi 没有 `cd` —— `ctx.cwd` 来自 `SessionManager.getCwd()`、会话创建时固化，`cd` 只影响那条子进程。pi 的公开 API 也**没有** `switchCwd`（上游 issue #4423 被 auto-close），唯一可行路径是「造一个 cwd 不同的会话文件再切过去」：`SessionManager.forkFrom(当前会话, 目标目录)` → `ctx.switchSession(文件, { cwdOverride, withSession })`，runtime 整体重建 ⇒ statusline 的目录/分支/diff、原生工具基准、`@` 补全、沙箱边界、会话存盘目录全部跟上。**三条入口**：`/worktree new <名>`（用户自己敲，**不问**）、`worktree` 工具 `{name}`（模型进树：先 `ctx.ui.confirm` 得到同意，然后建树 + 登记 `globalThis` 上的 pending，并返回 **`terminate: true`** —— 这一轮立刻结束、`agent_settled` 随即按 `pending.kind` 派发内部命令 `/worktree __enter` 完成切换；回合中途替换 runtime 会被 pi 判 stale 并写丢这一轮，所以切换只能发生在轮次边界）与 `worktree` 工具 `{action:"exit"}`（模型回主仓：**不问**，同样落 pending + terminate，派发 `/worktree __exit`）。**terminate 是承重的**：pi 的 agent loop 只在**整批**工具结果都是 `terminate === true` 时才跳过跟进请求（`shouldTerminateToolBatch`），不带它时模型会把整段活干完才结束轮次 —— 那段时间会话 cwd 仍在主仓，statusline / `@` 补全 / 沙箱边界全指向主检出，隔离名存实亡（2026-10-30 实测：那次「用 gitworktree 改 AGENTS.md」的任务里树在 15 分钟后才建，之后又跑了 38 次工具调用、5 次写盘才切换，进树后又改掉 3 处事实错误）。代价是**必须先且单独调用**：和别的工具混在同一条消息里，整批不都 terminate 就退化成「本轮结束才切」，所以工具描述与 `promptGuidelines` 都写明了「first and alone」。工具的 `create` 参数（默认 `true`）现在真的生效：`false` 时先 `git worktree list` 找已有树、命中就复用、没命中报错，不再静默新建；`action` 参数（默认 `enter`，不带它时 `{name}` 老形状逐字节兼容）把退出也给了模型。**退出为什么必须是工具**：pi 不把已注册命令暴露成工具，`switchSession` 只在 `ExtensionCommandContext` 上而模型工具拿到的是 `ExtensionToolContext`（没有它）—— 只有 `/worktree exit` 时模型根本调不到退出。2026-11-15 mc-heavy 实测：模型 `tool_search("change session working directory exit worktree")` 一无所获，思考原文 *"the `worktree` tool only creates/enters… How do I switch session cwd back to main?"*，于是按 `finishing-a-development-branch` Step 6「platform 没提供 exit 工具就留在原地」放弃清理；下一轮又把 bash 里 `cd <主仓> && pwd` 的输出误当成会话 cwd 已切走，`git worktree remove` 删树之后 bash 在 spawn 阶段彻底不可用（`Working directory does not exist` / `Cannot execute bash commands.`），整场会话只剩原生工具，最后把「请你手工切回主仓」交给用户。**exit 不弹 confirm 的理由**：它不删任何东西，只是把会话切回已确认过的那次 enter 的出发点，而收尾流程必须能在 headless / 子代理里自主完成（那里 confirm 会卡住）；要回去有 `/worktree enter <名>` 兜底。已在主仓根时 exit 返回**不带 terminate** 的说明（白白重建 runtime 是代价），`needed` 位由 `git.ts` 的 `exitTarget` 统一给出：linked worktree 要切、**cwd 已消失也要切**、主仓根不必切 —— 命令与工具共用这一份，`Pending.repoRoot` 也从「写了不读」变成 `__exit` 的目的地来源。退出续句（`exitContinuationText`）与进入续句分开措辞，末句 `It is now safe to remove that worktree` 是承重的：只有它能确定地告诉模型「会话真的出来了、删树不会弄坏 bash」。子命令：`new` / `enter` / `exit`（切回主仓根；**worktree 目录已被删除后同样可用** —— 典型形态是活干完、合并进主干、树被 `git worktree remove` 删掉而会话 cwd 还钉在原地，2026-11-09 修：`repoInfo` 的 `spawnSync` cwd 不存在时 ENOENT 误报「不在 git 仓库里」，现在退回最近的存在祖先探测并在结果里标 `cwdMissing`，`exit` 的闸门相应从「只看 `isLinkedWorktree`」改成「linked 或 cwd 已消失都放行」）/ `rm <名>`（不带 `--force`，脏树拒绝并给手动命令）/ `list`；无参数打印状态（cwd 已消失时那一行直接点明并指路 `exit`）。worktree 落在 `<repo>/.worktrees/<名>`、分支同名（**已在就挂上去**，不报错），并自动往 `<repo>/.git/info/exclude` 追加 `.worktrees/`（幂等）—— 不写这一行，statusline 的 `git ls-files --others --exclude-standard` 会把整棵 worktree 算成几千行新增。`node_modules` 被 gitignore 时 symlink 主仓那份（复用 `background-tasks/worktree.ts` 的 `linkIgnoredDirs`）。**空会话兜底**：会话还没写过任何消息时 `getSessionFile()` 指向一个尚不存在的路径，`forkFrom` 会抛 `Cannot fork: source session file is empty or invalid`，此时退回 `SessionManager.create(target)` + `cwdOverride`（实测同样把 cwd 切过去）。**切换后旧 ctx 立刻失效**（`This extension ctx is stale after session replacement`），所以后续一切（含自动续句）都在 `withSession` 的新 ctx 里做。切换成功会发一条英文续句（`PI_WORKTREE_CONTINUE=off` 关掉），`session_start` 里若发现自己在 linked worktree 会挂一个 `🌳 <名>` 的第二行 status。另外给 `bash-command-collapse/git-meta.ts` 加了一条：会话 cwd 在 linked worktree 里时把`git rev-parse --git-common-dir`（= 主仓 `.git`）也并进可删根 —— 不加它 `git add`/`git commit` 的 `index.lock` rename 会被判成边界外 unlink 而吃 `EPERM`（「进得去、提交不了」）；主仓根会话下该函数返回 `[]`、`withExtraRoots` 原样返回边界，profile 逐字节不变。`PI_WORKTREE=off` 关整层（加载期读）。全局 `AGENTS.md` 的 Shell commands 与 `AGENTS.core.md` 的 Git／shell 段各加了硬规则：`cd` 不改变会话，要隔离用 `/worktree`，**建树是隔离任务的第一个动作、必须单独调用**（切换前做的读写都落在主检出里）；2026-11-15 又对称补了一条 **`Leaving the worktree is the cleanup's first action`** —— 删树前先 `action:"exit"`（单独调用），bash 里的 `cd <主仓>` 不算离开，否则删完 bash 就废了整场会话。这条动了两节的冻结哈希与体积棘轮（`prompt-contract.json`：main 32877→33356、core 8828→9096，`budgetRule` 里记了是退出能力买来的），并给 `keep` 加了 `worktree.exit-before-removal` / `core.worktree-exit` 两个锚点，免得这条规则以后被悄悄删掉。设计与实测见 `docs/superpowers/specs/2026-10-30-pi-worktree-design.md`；测试 `node --test clients/pi/extensions/worktree/{layout,git,state,index}.test.ts`（52 例，含「cwd 已消失仍能 exit」与 `action:"exit"` 的七条：落 kind=exit 待办 + terminate / 本轮不切 / `agent_settled` 派发 `__exit` / `__exit` 切到主仓根并清待办 / 主仓根时不 terminate / 死目录里仍可用 / `enter` 缺 name 报错）+ `worktree.e2e.test.ts`（真 pi RPC + 真 git，3 例：进树、命令往返、**假 LLM 驱动的工具 `{action:"exit"}` 全链**，验证 cwd 与分支真的变了，找不到本机 pi 则 skip）+ `clients/pi/extensions/bash-command-collapse/{git-meta,git-meta-wiring}.test.ts`（7 例）。 |
| `tool-diff.ts` | **`edit` / `write` 的 Claude Code 风格 diff 卡片**（`renderShell: "self"` + 自己拼 `\x1b[48;2;…m` 画整行底色、行号槽、行内高亮）。标题行 `• Edit <path> (+N -M) [━━━━━━━━━]`：行首圆点即结局灯（pending `dim` / 成功 `toolDiffAdded` / 失败 `toolDiffRemoved`）；统计后面跟一条**红绿条**（用户 2026-10-30 定）：绿 `━` = 新增占比、红 `━` = 删除，**固定 12 列**（含括号，不随终端宽度伸缩），比例按真实 `added/(added+removed)` 算（不是缩略后的数字）；两侧都非零时**各留至少 1 格**（否则 `+1 -99` 会画成纯红、看起来像整段删光），只有那侧真的是 0 才整条给另一侧；无改动（两侧都为 0）不画空条。**颜色取 statusline 分支后面那个 `(+333 -9)` 的同一对槽 `success` / `error`**（用户 2026-10-30 定）—— 不是 diff 行的 `toolDiffAdded` / `toolDiffRemoved`：两者在 1337 / coffee / nightfox（`toolDiffAdded` 是另一抹绿）与 catppuccin（`toolDiffRemoved` 是另一种红）里不同值。**条是第一个被牺牲的**：扣掉它之后路径还留得下 `MIN_PATH_COLS_WITH_BAR`（12）列才画 —— 数字是精确信息、条只是它的图形化读数，为了条把路径压成一个 `…` 是拿必有信息换补充信息；窄终端里丢条之后形态与没这个特性时逐列相同（`ratioBar`）。**载入中**（`!argsComplete && isPartial`）行尾多一颗闪烁 `●`（`loadingSuffix`，亮灭各 500ms，与 working-indicator 的 bash `●` 同节拍；亮灭两态**恒 1 列**，否则路径预算每 500ms 跳一格、长路径会跟着左右揺），参数收完就熄灯；路径还没解出来时**不空着**，用 `files` 顶位（`pathPlaceholder`，`text` 前景槽与真路径同槽），路径一到即换成真路径 —— 形态即 `• Write files ●` → `• Write src/a.ts ●` → `• Write src/a.ts (+12 -3) [━━━━]`（用户 2026-10-28 / 2026-10-30 定）。两个工具刻意都自己写 `renderCall`：内置 edit 会渲染一份基于 args 的 diff 预览、write 会铺整份 `content`，与 `renderResult` 的卡片重复；行数统计只在标题行出现一次。**必须用 `createEditToolDefinition` / `createWriteToolDefinition`，不能用 `createEditTool` / `createWriteTool`**（后者经 `wrapToolDefinition` 只保留 8 个字段，`promptSnippet` / `promptGuidelines` 被静默剥掉，system prompt 里 edit / write 两行整体消失 —— 见下文〈pi 平台的坑〉）。排版纯逻辑在 `tool-diff/title-row.ts`（不 import pi，`node --test` 可直跑） |
| `bash-command-collapse.ts` | bash 工具块的命令 + 树形输出（**用户 2026-09-21 定的形状**）：命令**首行**行首是一颗状态圆点 `•` **加一个空格**（执行中 `dim` / 成功 `toolDiffAdded` / 失败 `toolDiffRemoved`，**只有首行有**，续行与整棵结果树前面没有；这一列与结果侧的缩进共用同一个 `INDENT_WIDTH`，所以 `Run` / `│` / `└` 同在列 2、正文同在列 4），命令以 `Run ` 起头（pi 内置是 `$ `）、最多 **2 个视觉行**，第 2 行溢出多少都只把行尾换成 `…`，**不再补 `… +N lines` 标记行**（用户 2026-10-16 定：行尾 `…` 已经说了还有内容，数字重复、没人关心）；续行的正文对齐 `Run ` 的 `n` 列 —— 执行中是两格缩进，命令一执行完就换成 `│ `。结果挂在同一棵树下：`└ ` **整块只出现一次**、在第一行实质输出上（截断提示行挂 `│ `，`└ ` 之下的输出 / warnings / `Took Xs` 只缩进两格不再画竖线），没有输出时补一行 `(no output)`（`└ ` 挂它前面）；`│ ` / `└ ` 取 `muted`（结构符，`Run ` 取 `toolTitle`；两者**各自是一段独立的前景 SGR**，前缀绝不继承后面 token 的颜色 —— 曾经路径那行的 `│` 跟着 path 色飘过）。只有 `Run` **这一个词**加粗（`bold("Run") + " "`，包住整个前缀会把行尾那格间距也变粗），命令正文一律不加粗（原先是命令名加粗）。**命令失败时** pi 把状态当普通输出拼在结果末尾（`appendStatus` 的 `\n\n` + `Command exited with code N` / `timed out after N seconds` / `aborted`，无输出时正文已被 pi 换成了 `(no output)`）—— 那句 `\n\n` 原本渲染成两行**没有前导符**的空行（用户说的“中间断层两层”），现在 `trimPreviewLines` 把状态与其前的空行一起摘下来、空行不画、状态当作预览必占的一行（否则它会被预览裁掉，只剩一条 `│ … (N earlier lines)`），`└ ` **之上**的空行补 `│ `（用户 2026-09-21 定的：栅栏不能断在空行上；来源是 pi 预览窗口开头的空行与失败状态前面的分隔空行），`└ ` **之下**的空行保持空行（树在那里就落地了，下面那截是缩进对齐的续行 —— 更多输出、`[Full output: …]` 之类的 warnings、`Took`，各自成段；挂竖线反而像还没完），最后按 `error` 槽染红（`isError` + `isFailureStatusLine` 两道判定：只看形态会把 `echo "Command exited with code 2"` 这种正常输出也染红）并放回尾部，展开态（ctrl+o）同样染色（不裁行、不挂树）。整块**既不带底色也不留边界空行**（`Box` 不带 bgFn、`paddingY: 0`：命令就是块的第 1 行、结果就是最后一行；左边距由组件自己画 —— 首行是 `• `、其余行两格空格，结果侧挂同宽的那一列。**只去 bash 的**底色，其他工具照旧）。**长地址缩略**（用户 2026-10-03 定，纯逻辑在 `bash-command-collapse/abbrev-path.ts`）：折叠态里只对**点名命令的地址参数**（`cat` / `cd` / `ls` / `ln`，外加任意位置的 `NAME=<路径>` 赋值 —— 用户样例的 `P=/Users/…` 落在这支）做缩略，其余命令（典型：`import … from "/Users/…"` 那种代码里的地址）与其余参数一字不动；只认字面量地址，含变量 / 反引号 / 通配符 / 花括号 / 引号 / `~` 的词一律跳过（一期不碰需要求值的形态），heredoc 正文也不碰。阈值 = **命令正文可用列**（终端宽 − 左边距 − `Run ` 前缀）的 40%，80 列终端约 29 列；路径可见宽不超阈值就原样。缩略**只动中间**，形态 `<头>…/<尾>`、**尾部层数优先**（先最大化尾部层数，同层时保开头 2 层，放不下退 1 层），所以 `cd <pnpm store 长路径>` 在 80 列上出 `cd /Users/bachi…/pi-coding-agent`、在 120 列上多留一层。**只作用于折叠态**：展开态（ctrl+o）是唯一能看到命令全貌的地方，一个字不缩；发给模型的参数与 session 原文也不受影响（只改渲染）。同时保留：非流式（`onUpdate` 摘掉）、break-all 硬折行 + 行首 `Run ` 语法高亮（`syntax*` 槽）、`/bash-preview` 输出预览行数、`/bash-timeout`、短命令（<2s）不画 `Took` 页脚、`bashOutput` 独立输出色。详见文件头、`bash-command-collapse/abbrev-path.test.ts`（15 条纯逻辑）与 `bash-command-collapse/render.test.ts`（含 3 条缩略端到端） |
| `read-path-collapse.ts` | read 工具块的标题 + 结果（**用户 2026-09-21 定，与 bash 块同一套观感**）：`renderShell: "self"` 让 pi 不再套默认壳，于是整块**没有底色**（pending / 成功 / 失败三色底都不画）、**没有上下边界空行**（默认壳 `Box(1, 1)` 的那两条），只有内容本身；标题行 `• Read <路径>` —— 状态圆点 `•` 在**列 0**、`Read` 的 `R` 在**列 2**（正文整体右移一格），圆点颜色三态：**读的时候（pending / partial）`dim` 灰、成功 `toolDiffAdded` 绿、失败 `toolDiffRemoved` 红**（与 `bash-command-collapse.ts` 的 `stateBarAnsi` 同源，字形也一样）；结果正文每行两格缩进（与 `Read` 同列），pi 那个前导 `\n` 空行被剥掉，所以正文紧贴标题。左边距由孩子自己画（`withHeadBar`），`Box(0, 0)` 的孩子按 `width - MARGIN_WIDTH - RIGHT_PAD` 渲染。**只影响 read**：其他工具仍走 pi 的默认壳（有底色、有边界空行），有专门的对照断言。原有能力一字未动：长路径压缩成一行（`…` 前缀，装得下的短路径走 pi 原生渲染只换 `accent`→`text` 一个色）、工具名首字母大写（`Read`）、`[skill]` / `read docs` / `read resource` 紧凑形态、OSC 8 超链接、`(ctrl+o to expand)` 提示、`app.tools.expand` 从 keybindings.json 读。12 个端到端断言见 `read-path-collapse/render.test.ts`（含一条回归：cwd 之外的资源文件压缩后标签必须是路径而不是 `.`） |
| `explored-group/` | **连续的「只读探查」合并成一个 `Explored` 分组块**（用户 2026-10-06 定；配套 `settings.json` 的 `defaultTools` 打开原生 `grep` / `find` / `glob` / `ls`；2026-10-26 加入 `glob`；**2026-12-15 起 Explored 与 Bash 互不打断**：同一断点区间内新到的只读动作向上越过 Bash 组、就近并进该区间已有的 `Explored` 组，没有才新建；断点仍是 Thought / 旁白 / 不可折叠的非 bash 工具 / user 消息）。形态：组头 `• Explored` 顶格（圆点列 0），**2026-12-15 起组头 `)` 后带 ` ▸ N lines` 尾巴**（该组动作工具结果的非空行数求和、同一文件读两次算两次、失败动作报错不计、结果回来就实时累加；没有任何结果时不显示，单数 `1 line`，整段 `muted`）；成员行 `  ` + `└ ` + 一句话短语（`Run` / `│` / `└` 同为列 2，与 bash 块同一张列位表），**块内不输出任何文件内容**：`└ Search "bashOutput" in clients/pi` / `└ **Read** …/ttt/CLAUDE.md, …/ttt/package.json` / `└ List clients/pi/extensions` / `└ Git status` / `└ Tail ~/.vimrc`。**加粗 = 原生 pi 工具（用户 2026-10-06 第四轮定 `Read`，2026-10-07 扩到 grep / find / ls）**：`cat f` 与原生 `read({path: f})` 的短语都是 `Read f`；`grep -rn x` 与原生 `grep({pattern: "x"})` 都是 `Search "x" …` —— 屏幕上分不出来，而它们是完全不同的两件事（一个走 bash、一个走原生工具）。所以**原生工具调用**那一行加粗，**bash 折叠出来的 Read / Search / Find / List 一律不加粗**；四个动词由**工具名**决定（`read`→`Read`、`grep`→`Search`、`find`→`Find`、`ls`→`List`，见 `render.ts` 的 `nativeVerbFor`）—— **不能按类别判**：bash 里跑的 grep 类别同为 `search`，按类别判会把它也加粗；**只加粗行首这一个词**，其后的路径 / 模式 / 行号区间一律不带粗体（`\x1b[1mSearch\x1b[22m "x" in …`，与 bash 块「只把 `Run` 加粗」同一手法 —— 包住整行会让间距看着变宽）。**折行时只有第一行带走动词**：search / list 条目不像 read 那样在续行重画动词，所以加粗只落在第一行。**Search 句子里的 `in` 用 `dim`（用户 2026-10-07 定）**：`Search "pattern" in scope` 里只有 `in` 是虚词，压暗它（`dim` = 主题的 `comment` 变量）让模式与范围两个实词跳出来 —— **原生与 bash 折叠的 Search 都适用**（句子层面的排版，与来源无关；bash 版只是动词不加粗）；贪婪匹配最后一个 `" in `，所以模式里自带 `in`（`Search "foo in bar" in src`）不会认错。`Find … in …` 暂不加（用户点名的只有 Search）。
| `bash-group/` | **连续的非只读 bash 折叠成一个 `Bash` 块**（用户 2026-12-13 定）。形态：组头 `• Bash (4 tool calls • 3 success 1 failure)` 顶格一行，组头下面**按调用顺序向下累加**每条的 `  └ Run <该命令首个视觉行…>`（2026-12-13 第二轮：实测连续 bash 瞬间完成，只显示最新一条会让人感觉不到执行了多条、且被冲掉的命令直接不显示；改成与 `Explored` 同一模式）；**超过 5 行时保留最新的 5 条**、前面补一行 `  └ … +N` 说明藏了几条，所有输出 / `Took` 页脚 / `(no output)` 在折叠态一律不画。`Bash` 加粗（`toolTitle`）、括号整段 `muted`、**成功数字 `toolDiffAdded` 绿**、**失败数字 `warning` 黄 —— 用户明确「注意是黄色，不是红色」**、`N running` 与 `N tool calls` 同为 `muted`；组头圆点**固定白**（`text` 槽，不随成败变色 —— 状态由那两个数字表达）。**组头末尾的离线英语摘要（2026-12-15 定）**：`• Bash (1 tool call • 1 success) ▸ Run tests` —— `)` 后面追加 ` ▸ <summary>`，取**最新已就绪成员**的命令（与正文最后一行同向），超宽时按可见宽度截尾补 `…`（放不下连 ` ▸ ` 都不画），**右端至少留 3 列空（不顶格，2026-12-15 定）**，` ▸ ` 走 `dim`、摘要走 `muted`。摘要由 `summary.ts` 生成：纯 shell 分段 + 动词模板（git / npm / node / python / 文件操作 / 网络 / pm2 / docker / 写重定向 …），不调模型不出网，未知命令落 `Run <cmd>` 兜底；多段命令用 `, then ` 拼最多三条。**分段规则**：`N tool call(s)` 之后是 ` • `；`success` 与 `failure` 同属一个「结局」视觉组、之间只隔一个空格；`running` 另起一组又是 ` • `；**0 的分段整段不写**（全成功不写 `0 failure`）；`tool call` / `failure` 按 1 分单复数，`success` 恒单数。**正文那一行与今天逐字节同源**（用户明确要求「着色逻辑保持原样」）：`bash-command-collapse.ts` 在 factory 里通过 `bash-group/line.ts` 的 `registerBashLineRenderer` 注册一个回调，内部就是折叠态那一支 `renderCommandLines(…, limit=1, …, boldPrompt=false)` —— **`Run` 不加粗**（用户 2026-12-13 定：分组正文是组头下方的摘要行，不是「这一行的标题」；颜色仍是 `toolTitle`，普通 bash 块的 `Run` 保持加粗不受影响）、shell 分词上色、`PI_BASH_HIGHLIGHT` 开关、长地址缩略（`abbreviateCommandPaths` / `pathAbbrevThreshold`）、超宽行尾 `…`、`(timeout Ns)` 后缀全部复用，**没有一行着色代码被改**。回调挂在 `globalThis[Symbol.for("pi-bash-group:line-renderer")]` 上（pi 不保证两个扩展共享模块实例），读不到时退化成 `plainBashLine` 纯文本兜底。**断组（2026-12-15 更新）**：非空 thinking、非空旁白、user 消息、不可折叠的非 bash 工具（`edit` / `write` / 读 `SKILL.md` 等）封口；**只读 bash**（`classifyBash(...).kind !== null`，归 `Explored`）与可折叠的 Explored 工具（`read` / `grep` / `find` / `ls` / `glob`）**不封口** —— Explored 与 Bash 交替出现时互不打断，各自就近并进同一区间里那个类别的组（2026-12-15 用户定）；换 assistant 消息不断（模型常分两条消息连发命令）；bash 参数还在流（`command` 为空）时**既不登记也不封口**（拿半截命令分类会误判成「不可折叠」而把组拆开）。**归属让位**：流式期间一条非空的部分命令会立刻被分类，于是存在「先被判只读进 `Explored`、最终长成写重定向」这条真实路径 —— `register` 里先查 `exploredGroupOf(id)`，已被认领就**不再登记**（只读 import，不改 `explored-group` 一个字符），由此永远不会双组长；`noteToolCall` 对「让位」与「只读」区别对待（让位**不封口**）。**历史必须重放**（`/resume` / `/fork` / `/reload` 时 pi 不发任何扩展事件）：`session_start` 从 `buildContextEntries()` 按序走同一个 `replayMessage`，并额外读 `toolResult` 条目的 `isError` 恢复成败统计（实测 990/990 条都有）—— 不读它整段历史都是 `N running`。**中止 / 报错的成员算失败**：pi 在 `message_end` 的 `aborted` / `error` 分支只调 `updateResult`、**不发 `tool_execution_end`**，所以那里要把还在跑的成员结算成 `error`（这套界面只有三态，命令没跑完算失败比「永久在跑」诚实）。**展开态（ctrl+o）退出折叠**：组头消失，每个成员恢复成今天逐字节一样的完整块（命令 + 输出预览 + `Took`），与 `Explored` / `background-tasks` 同一套出口。**`!cmd`（用户自己的 bash）不受影响**：它走独立的 `BashExecutionComponent`（`constructor(command, ui, excludeFromContext, outputPad)`，没有 toolCallId、也不调用工具定义的 `renderCall`），实测钉住。**一个成员都没吐完参数时连组头都不画**（不冒空壳，与 `Explored` 同一条）。实现分两层：`title.ts`（计数 → 组头分段，纯函数）+ `group.ts`（状态与断组，`globalThis` 单例 + armed 闸 + **内容指纹**去重 —— `message_update` 每次发新对象，用对象当键永远命中不了；指纹额外带 thinking 正文长度与 toolCall 的**参数指纹**，否则「空命令 → 命令到齐」两帧指纹相同、待定块会被去重挡掉）+ `render.ts`（恒两行的树）+ `line.ts`（回调契约与兜底）+ `index.ts`（事件接线）。测试：`node --test clients/pi/extensions/bash-group/{summary,title,group,line,render}.test.ts`，纯逻辑 98 例 + 端到端 8 例（共 105 例）（真加载四个扩展 + `ToolExecutionComponent`，断言渲染出来的行与 ANSI：形态两行 / 颜色 / 展开 / 单条 / 超宽 / timeout / 历史成败 / 无害 id）。**端到端必须走真实时序 `updateArgs` → `setArgsComplete` → `render`**：只构造不调这两个，bash 那条「args 可能还在流」的早返回会让块一行都不出。 ；**路径与字符串都用正文前景色（`text` 槽）**，只剩命令名（`syntaxFunction`）与参数开关（`syntaxKeyword`）两处彩色（用户 2026-12-13 定「避免过于五颜六色」）|

**超宽时先缩、尽量不折行（用户 2026-10-27 定，两轮）**：折行会看着像多了一条调用 —— `Search "glass_block\|purple_stained_glass" in tools/cloudland-kit-fingerpri` / `nt.mjs`。现在成员行超宽时先缩到一行装下，**按三个阶段推进**（`shrink.ts` 的 `shrinkPieces`，每一步都先试着能不能不折行）：

| 阶段 | 动什么 | 为什么 |
|---|---|---|
| A | **只丢目录层级**，文件名保持全称（`src/voxel/constants.js` → `…/voxel/constants.js` → `constants.js`） | 目录最不值钱，文件名才是「看的是哪个」 |
| B | **只缩模式串**（省略中间、保头保尾），文件名仍全称 | 用户第二轮：「文件名最好保留全称，然后再去缩略搜索的字符串」——`Search "export function blockInd…columnKey|COLUMN_HEIGHT" in constants.js` |
| C | 模式串缩到地板还不够，才**连文件名一起缩**，每轮砍当前最宽的那条 | 「实在不行…该缩略就缩略文件名」，多个可缩段之间保持相对平均 |

**两种缩法方向刻意相反**：路径**砍头保尾**（文件名在末尾、信息量最大），模式串**省略中间**（正则的开头 `^` / `export ` 与结尾 `$` / `COLUMN_HEIGHT` 都承重）。地板：路径 `…` + 8 列（`MIN_TAIL_COLS`）、模式串 12 列（`MIN_PATTERN_COLS`）—— 都不能缩没了；两边都到地板仍装不下（极窄终端、超长模式）才退回 break-all 折行。

**只动标了 `shrink` 的段**：动词、连接词 `in`、包裹模式串的引号、行号区间一个字符都不动（缩引号就看不出这是模式，缩区间会撒谎）。这也是 `phrases.ts` 改成返回**片段**的原因 —— `phrasePiecesForToolCall` 给出 `[{text:'Search "'}, {text:pattern, shrink:'pattern'}, {text:'"'}, {text:' in '}, {text:path, shrink:'path'}]`，`phraseForToolCall` 是它的拼接版（签名不变）。

实现落点：`render.ts` 的 `layoutRows` **先 `shrinkPieces` 再 `hardWrap`**；read 合并行剥掉 `Read ` 后按文件切（`splitReadPieces` 按 `, ` 固定段断，所以路径里带逗号也不会误切）、逐个 `wrapReadPiece`。上一版「折行续行不重画 `Read`」的机制（`startsItem` 位）保留，只在缩到地板仍超宽时的折行路径上生效。用例：`缩略：用户 2026-10-27 报的形态`（含上面两个例子）、`缩略：原生 Search 超宽时砍头保尾缩成一行`、`缩略：read 合并行里的多条路径相对平均地缩`、`缩略：缩到地板仍装不下才折行`；单元在 `shrink.test.ts`（阶段 A/B/C 各一条 + 平衡 + 地板）。

**连排重复行收成一行 + `× N`（用户 2026-10-29 定）**：连续几个操作**渲染出来的那一行完全一样**时不再追加显示，而是收成一行、行尾标 `× N`（`└ Git show × 4`）。判据是**渲染结果**而不是 args —— `git show` 与 `git show --stat` 是两条命令、同一行文字，屏幕上分不出来就不是两条事实；指纹里**带上来源**（原生 read 与 bash 转义 Read 短语相同，但一个粗体一个不是，收成一行等于让 bash 那次冒充原生调用）。**只算连续**（`Git show` → `Git log` → `Git show` 是两件事）；`× N` 走 **`muted`** 槽（注脚，不该抢动词的注意力）且只挂在条目的最后一行上。标记占列，所以缩略预算先**预扣**标记宽度 —— 不预扣的话刚好装满 80 列的行加上 ` × 12` 又被推回折行。重复的行不再占行预算（`GROUP_MAX_ROWS` / `… +N` 按收完之后的剩余行算）；同一个 `read` 合并行里重复的**同一文件段**（同路径 + 同行号区间）也静默收成一处 —— 读不同区间是不同的事实，照旧各算各的。实测规模（本机 1156 个会话、49341 次可折叠探查里）：命中 339 段连排、省 371 行（0.75%），主力是 `Git diff` / `Git show` / `Git log` / `List .`。

**行号区间上色（用户 2026-10-07 定）**：`Read a.ts 100-169` 里的数字用 `warning` 槽、中间那根横线 `-` 用**前景色**（`\x1b[38;2;253;176;130m100\x1b[39m\x1b[38;2;248;248;242m-\x1b[39m\x1b[38;2;253;176;130m169\x1b[39m`，1337 主题的 `warning`=`#fdb082` / 前景=`#f8f8f2`）；**原生与 bash 转义的 Read 一视同仁**（上色说的是「读到哪一段」，与「是不是原生工具」正交，所以只给不给单一来源开特例）。横线的槽名是 **`text` 而不是 `fg`** —— `colors.text` 就是主题的 `fg` 变量，而 `theme.fg("fg", …)` 会抛 `Unknown theme color: fg`（用户最初说的是「fg 前景色」，落到代码上要写 `theme.fg("text", "-")`；原本用 `dim`，改前景色是为了那根横线的亮度与路径正文一致）。三条实作约束：① 上色只在 `paintRow` 里做，`layoutRows` 仍旧只传标志不拼 ANSI —— 折行宽度是按**剥掉颜色后**的可见文本算的，把 ANSI 带进 `visibleWidth` / `hardWrap` 会让宽度算法当场失真（这条与加粗同源，是整个渲染层最容易被写坑的地方）；② 认区间的形状是行尾的` 数字[-数字]`（`phraseForToolCall` 用 `readSpanSuffix` 生成、`paintReadSpans` 与 `wrapReadPiece` 两处用同一形状认），所以 `cat v2`（无空格）不会被误伤、而 `notes 2024` 这种「空格 + 纯数字」的文件名会被当成带区间（多上点色，实测全库 0 例）；③ **折行时区间整体不拆**（`wrapReadPiece`）—— 实测宽度 60 时 `…a.ts 100-169` 会正好劈在数字中间，第二行成了 `Read -169`：区间没了、颜色也只剩半边。做法是路径照旧 break-all、贴不下就给最后一段腾出区间宽度再重折那一段；终端宽到连 `Read 100-169` 都放不下时退回字符级折行。**这条标记之所以不会含混，靠的是行内按来源切段**：**分组不再按家族拆**（用户 2026-10-06 第二轮：原生 read 与 bash 转义的 Read 现在**同组**），所以保证从「不同组」下移到了「不同行」—— 连续 read 合并成一行时**来源一变就另起一行**（`**Read** a, b` 与 `Read c` 各占一行），于是**同一行里不可能两种来源混居**，「这行加粗没有」仍然是「模型调的是不是原生工具」的完整答案。旧口径（家族断组）实现过同一件事但代价是满屏碎块（见下），按类别分族又会让两者同组（实测 **90 个合并行**把原生 read 与 bash 转义 Read 混在一起，那一行加粗就没意义了）—— 两个旧口径都已废弃。**`└ ` 整块只出现一次**（用户 2026-10-06 第三轮定）：只有**第一行**带拐角，其后的行（后续成员行，以及同一个 `read` 合并行折出来的续行）一律**四格缩进**、正文列与首行对齐 —— 与 bash / codemode / web-search 结果树「`└ ` 整块只出现一次」同一条语言（改这条之前是每行各带一个 `└`）。**但「续行重画 `Read `」这条已被推翻（用户 2026-10-07，见下）**：同一**文件**的折行续块不得再画动词，只缩进。**状态标记**（用户 2026-10-06 第二轮定，行内不打勾也不带圆点 —— 与「工具块不打标记」同一条语言）：**组头圆点还有成员在跑 = 白 `text`、全部结束无错 = 绿 `toolDiffAdded`、任一成员出错 = 红 `toolDiffRemoved`**；**2026-12-14 起组头后面再加括号计数** `• Explored (N actions • X success Y failure • Z running)` —— 与 `Bash` 组共享 `explored-group/title.ts` 的同一套分段/配色逻辑（只是名词用 `action(s)`，成功绿、失败黄、其余 muted，0 分段不写，分隔规则与 Bash 逐字同构）；成败信号三条也与 Bash 组同款（`tool_execution_end` / 历史 `toolResult` / `message_end` 的 `aborted|error` 收口），缺一个组头数字就会撒谎。三类可折叠成员：`read`（永远，**读 `SKILL.md` 除外**，见下段）、原生 `grep` / `find` / `ls`（永远）、以及**全只读**的 bash 命令 —— 判定按 shell 分段做（剥 heredoc 正文、跳过 `VAR=` 前缀与 `sudo/env/…` 包装），每段首个有效动词都必须在只读白名单里（`grep`/`sed -n`/`ls`/`cat`/`head`/`jq`/`stat`/`git status\|log\|diff`…），且**没有写重定向 / `sed -i`**；**类别取「第一个有效段」**（不是优先级最高的段）—— 屏幕上那行短语取的也是首条短语，同源才不会出现「写着 `Read` 却并进 Search 组」（用户 2026-10-06 报过）；于是 `cd X && grep -rn … \| head` 折叠，而 **`node --test … \| grep -E '^ℹ'` 不折叠**（跑测试是要看输出的真实执行，折了就等于把「我跑了测试」从屏幕上抹掉）。断组规则 = 用户 2026-10-06 第二轮定的四条：**非空** `thinking` 块、assistant 的**非空** `text`（旁白）、`user` 消息、任何不可折叠的 tool 调用，任一出现即封口。**空 `thinking` 块不断组（2026-10-18 修）**：用户从 `deepseek-flash-qd` 切到 `deepseek-flash` 后报到「中间没有 Think，相邻两个 Explored 却没合并」—— `deepseek-flash` 走 DeepSeek 官方 anthropic 端点，开 thinking 后**每一轮**都开一个 thinking 块，没推理时就是空块（全库实测 583 条消息 91 个空块，539 条工具轮 539/539 都带 thinking），而 pi 对「整段 thinking 全为空」一个组件都不画（`assistant-message.js` 直接 `continue`），于是这个看不见的块拆了组；qd 路由只在真吐出推理文本（`\x01` marker）时才合成 thinking 块，所以没有这个问题。两条实作约束：① 判空与 `text` 分支同口径（`thinkingText` 同时收 `thinking` 与夹具用的 `text` 字段）；② **最后一块**可能只是还没吐出第一个 delta（pi 在 `content_block_start` 就把 `thinking: ""` 塞进 content），这时游标停在它身上、`contentKey` 带上正文长度，下一帧带字回来再断 —— 否则「空 → 有字」那帧会被去重挡掉，看得见的 Think 也断不了组。真实会话回放（真 registry.ts 重放全库历史）：`deepseek-flash` 325 组 / 跨消息合并 0 → 291 组 / 26 组（8.9%），成员总数不变（444）；`deepseek-flash-qd` 4340 组 / 556 组，一字未变。**不在列表里的一律不断** —— **类别不同不断、工具名不同不断、换了 assistant 消息也不断**（本轮删掉的正是后两条：家族断组 + 消息边界断组）。删它们是因为实测观感：全库 367 个有探查的会话里**连排 ≥2 块的段有 1012 处**（最长连排 8 块），block-proxy 那个会话 99 块里大量是单行碎块；删后 ✓ **连排消失（1012 → 0）**、组数 14199 → 12955、屏上行数 31426 → 30089。**同一行内按来源切段**：连续 read（不分来源）合并到一行、**来源一变就换行**，于是加粗语义不混（见上）。**`read` 的行号后缀对齐 pi 原生 `formatReadLineRange`**（用户 2026-10-06 报「行号信息似乎丢失了」后修）：`start = offset ?? 1`，`offset+limit` → ` 100-169`、**只给 `offset`** → ` 100`、**只给 `limit`** → ` 1-45`、都不给 → 无后缀。**先测再改的结论先说**：行号并没有真丢 —— 会话里 `offset:100,limit:70` 的结果与文件第 100–169 行逐行比对一致（执行层正常），`offset+limit` 也都照常显示；丢的只有「只给一个参数」那两种形态（旧判定是 `offset && limit`，于是整段区间静默消失）。全库 440 个会话统计：`offset+limit` 1176 次 / 只给 `offset` 40 次 / 只给 `limit` 90 次 / 都不给 1287 次。**它是怎么长出来的**（关键机制，改动前必读）：`renderCall` 实测在流式期间就会跑（`updateArgs` → `updateDisplay`）**早于 `tool_call` / `tool_execution_start`**，所以登记走渲染路径（**渲染驱动**，`ensureRegistered`，幂等），断组走事件路径（`message_update` 重放 content、只处理新增那段）；三条 renderer 各问 registry 两个问题 —— `groupOf(id)`（取 0 行隐身）与 `isLeader(id)`（当组长，画整棵树），**组长块的 `renderCall` 把 `context.invalidate()` 登记给 registry**，加成员时由 `index.ts` 叫醒它重渲，所以新行会实时出现在已画出的树上（实测确认：`ui.requestRender` 被调到）。成员块投 0 行靠 `renderShell: "self"`（默认壳常驻 `Spacer(1)`，不 self 就永远多一条空行 —— bash 侧踩过的同一个坑），且 `ToolComponent.render()` 对空容器有 `return []` 守卫。**参数未到齐时既不能渲染、也不能进树（2026-10-06 第二轮 + 2026-10-07 修）**：pi 在 `content_block_start` 时把工具参数播种为 `{}`（`event.content_block.input ?? {}`），之后靠 `input_json_delta` 逐片填 —— 所以一个工具块**刚出现的那一刻参数是空的**。拿空参数去分类，`classifyBash("")` 会回 `null`（「没有有效动词」），于是每个块出现时都触发一次 `beginBreak()`，**把上一块刚开的组关掉**：同一条消息里三个连续只读 bash 就渲染成三个独立 `Explored`（用户报的第三个例子，实测确认）。现在 `classifyToolCall` 返回 `pending: true`（按「必填参数到没到」判：`bash.command` / `read.path` / `grep.pattern` / `find.pattern` 须为非空字符串；`ls.path` 可选所以从不 pending），`replayMessage` 遇到 pending **直接 `continue`**（不断组也不入组），等下一个更新参数齐了再正常入组。**同一条规则在渲染层还要再管一次（用户 2026-10-07 报的「先流一段灰文本再折叠」）**：`ensureRegistered` 在 pending 时返回 `null`，而三个渲染器把 `null` 读作「这块不归我管」→ **退回 pi 内置渲染**，屏幕上就先画出一帧原生块（`grep // in .` / `find  in .` / `• Read ...`），args 齐了才跳成 `Explored`。修法是把 `null` 的两种含义分开：`shouldHideWhilePending(toolName, args, isPartial)` 只在「必填参数没到 **且** 结果还没回」时投 0 行，读 `SKILL.md` 那种**确定**不可折叠的照旧退回内置渲染（它的 `[skill]` 紧凑形态才是对的）。带上 `isPartial` 是必须的：pi 在 `message_end(aborted/error)` 时对未完成的块调 `updateResult(..., false)` 而**不补 args**，只看 pending 会让被 Esc 的块永久隐身、连报错都看不到（与 bash 侧 `!streaming && !argsComplete && isPartial` 同一条口径）。

**「吐完才进树」与它的三个开闸信号（2026-10-07 定）**：用户要求「bash 指令被吐完后（进入执行阶段）直接输出为折叠后的 Search」—— 光拦原生帧不够，行内文字还会跟着 token 一点点长（`└ bash` → `Search "auth"` → …），那仍然是「先看到流式文本」，只是换到了树里。所以成员多一个 `ready` 位，**没 ready 的成员不进树、组头也不画**（一幕都不出，而不是先冒个空壳）。开闸信号三个，缺一不可（实测每一条去掉都会让某类块**永久隐身**）：① 主信号 `message_end` → `markMessageReady`（pi 的时序是「消息流完 → 再执行工具」，这正是「命令吐完」那一刻；不能改在 `renderCall` 里判 `argsComplete` —— 那会把就绪与否绑在「这个块自己渲染过几次」上，而画树的是**组长**，两者不同步）；② `tool_execution_end` → `markMemberReady`（兜底：确有只有它、没有 `message_end` 的路径）；③ 渲染时的 `markReadyIfSettled(id, argsComplete, isPartial)`（兜底 Esc 中断 / 模型报错：`message_end` 到了但那时 args 永不补齐）。`readyIds` 集合专门记住「已经开过闸」的 id，因为**注册与开闸的先后顺序不固定**（实时流里 `message_update` 先注册、`/resume` 里 `hydrateFromHistory` 先开闸），迟注册的成员在 `register()` 里从它补上就绪位。验证方式是一张 5 行的风险矩阵（正常 / 无结果 / 无 `message_end` / 中断 / 同 id 复用）+ 端到端模拟 `message_update` 逐片到 `message_end`：逐片全空、`message_end` 那一刻直接出完整折叠行。 **回放历史必须补断组事件（2026-10-06 第二轮实测，改动前必读）**：断组全靠 `message_*` / `user` 事件，而 **pi 重建历史时一个扩展事件都不发** —— `renderInitialMessages()` → `renderSessionItems()` 只 `new ToolExecutionComponent(...)` 加进容器就渲染（实测确认 `session_start(reason:"resume")` 之后直接走这条），历史里的块只能靠 `renderCall` 的 `ensureRegistered` 登记，于是 **全部并进一块**。HEAD 版因为有家族断组勉强分开了几块，把家族断组删掉后这个隐患被放大：实测 367 个会话里 **319 个会变成「整个会话一个 Explored」**，最大块含 **326 个成员**、屏幕只显示 5 行，历史等于全丢（`--resume` / `/fork` / 树导航 `navigateTree` 都走这条）。修法在 `index.ts` 的 `hydrateFromHistory`：`session_start` 时把 `sessionManager.buildContextEntries()` 按序重放（与流式期间**同一套** `replayMessage` / `noteUserMessage`，断组规则只一份），修后全库回放得 **12984 块**（流式期间 12972），最大块 8 成员，与实时渲染一致。 **打开注册 ≠ 会被用（2026-10-06 实测，光改 `defaultTools` 不够）**：全库 303 个会话、≈20.4k 次 bash 里，原生 `grep` / `find` / `ls` 合计只被调用**四次**（`grep` **零次**），而 bash 里以 `ls` 起头的段 4405 次、`grep` 13003 次、`find` 811 次。病根在 pi 自己的工具描述：`bash` 的 `promptSnippet` 原文是 `Execute bash commands (ls, grep, find, etc.)` —— **工具表里直接替 bash 打了「文件操作」的广告**，而 `grep`/`find`/`ls` 三个内置工具的 `guidelines` 都是**空数组**（只有 `read` 带一条 `Use read to examine files instead of cat or sed.`，且实测同样被无视：≈1200 次单文件读取走的是 `cat`/`head`/`sed -n`）。所以「开注册」只解决了工具**存在**，没解决模型**选它**。补法是提示词侧：`~/.pi/agent/AGENTS.md` 新增 `## Tool choice` 段（`AGENTS.core.md` 蒸馏版同步一条，防会话中途衰减），划清「单一检索/列目录 → 原生工具（含 `cd X && <lookup>` 这种只带导航前缀的形态）；复合探查（一次拿多个答案、管道、`awk`/`sort`/`jq`、任何写操作）留在 bash，不要为了规则把它拆碎」。**`.gitignore` 是唯一会咬人的差异**（实测：原生 `grep`/`find` 跳过 `node_modules/`、`dist/`，shell `grep -r` 不跳；把 `path` 显式指到被忽略的树可以穿透），所以规则里必须写明这条例外，否则「换原生」会变成静默漏搜（2026-10-06 复查：规则里原先还留了「或用 bash 并说明原因」这条出口，而闸门对 `grep -rn foo dist/` 正是**拦**的 —— 两处矛盾会让模型照规则选 bash 后白挨一次拦截，已改成「点 `path` 搜被忽略树；需要原生没有的旗标（`grep -v`/`find -mtime`/计数管道）才回 bash，闸门对这些放行」。同时按闸门已兜底的前提把该段从 2746 压缩到 1784 字符（-35%），删去「303 会话只用 4 次」这类论证性篇幅，七条要点一条未少）。 **但提示词只是概率**（pi 自己那条 `read` guideline 就是被无视的前车之鉴），所以用户 2026-10-06 又追加了一道 **loop 层的硬闸**：`bash-command-collapse.ts` 注册 `tool_call` handler，命中「纯粹单一探查」就 `return { block: true, reason }` —— 拦截语（`renderLookupRedirect`）直接给出照抄的原生调用、原因、以及 `.gitignore` 例外与穿透手法，拦一次模型就改道。判定在 `bash-command-collapse/lookup-redirect.ts`（纯函数 + 17 条单测）。**取向是宁可不拦、不可拦错**：只有整条命令每个 stage 都是「取回内容」类才拦（`grep`/`find`/`ls`/`cat`/`head`/`sed -n`），带变换器（`awk`/`jq`/`wc`/`sort`/`cut`）、执行（`node`/`npm`/`git`/`python3`）、写重定向、`sed -i`、或原生 schema 表达不了的旗标（`grep -v`/`-c`/`-A`、`find -mtime`/`-exec`、`ls -R`、多路径 `grep`）一律放行。`| head -N` 算**截断习语**不算复合（原生有 `limit`），但 `head -20 file` 有文件名时仍归 `read`（`head -n 20 f` 同样拦、并同样给出 `limit` —— 旧版只认 `-20` 那种写法，`-n 20` 会被当成「两个文件」而整个漏拦）。 **2026-10-06 晚修正了四类「拦了反而错」的判定**（判据：照抄拦截语里给的那一行原生调用会不会**真的成功**）：① **shell 展开**（`ls *.md`、`cat *.log`、`grep -n foo *.ts`、`ls -d */`、`grep -rn foo \`pwd\``）—— 原生工具**不做 glob 展开**，`ls({path: "*.md"})` 直接 `Path not found`，所以带 `*` `?` `` ` `` `$(` 的 path 一律放行（方括号不算 —— `grep -n '[a-z]\+' f` 的 `[` 是正则）；② **从 stdin 读的 grep**（`env | grep`、`ls | grep`、裸 `grep pat`）—— 上游是命令时原生 grep 只能搜文件，给不出替代调用（`grep -rn pat` 递归无 path 算例外，GNU grep 搜当前目录，原生能表达；`cat f | grep pat` 理论上可推路径，但 `splitShellSegments` 把 `|` 与 `;` 当同一种分隔符、分不出管道还是换行，拿不准就不拦，实测仅占 0.4%）；③ **多路径 `ls`**（`ls a b`）—— 原生只收一个 path，照抄会静默漏掉其余（与既有的多路径 `grep` / `cat a b c` 同口径）；④ **带引号的空格路径** —— 旧版对 `ls -la "/path/a b/c/"` 给出 `path: "\"/path/a b/c/\""` 这种**带引号且被截断**的建议（模型照抄必失败），新版直接放行。四类合计从 4739 降到 4058 条（19.0% → 16.3%），**没有新增任何一条拦截**。同时修掉一个「照抄建议就错」的 hint bug：`grep -rn foo --include=*.ts .` 原先给出 `ignoreCase: true`（正则 `/^-.*i/` 命中了 `--include` 里的字母 `i`），现在只认短旗标里的 `i`（`^-[^-]*i`，`-rni` 仍认）。 **hint 里的 `path` 必须能解析到命令真正的目标**（这一点是「建议能不能跑通」的全部）：原生工具在**当前 cwd** 下解析 `path`，不是命令里 `cd` 之后那个目录 —— 所以 `cd /p && cat f` 现在给出 `/p/f`（相对路径与 `cd` 落点拼接），而实测 **74% 的拦截都带 `cd` 前缀 + 相对路径**，不拼就是在让模型去读另一个文件（静默指错比报错更坏）。四类无法可靠解析的值一律**不给 path**（或直接放行）：未展开的 shell 变量（`$D/f.ts`，实测 562 条）、`cd` 落点靠 shell 展开（`cd "$DIR"` / `cd /x/*/pkg`）、通配符、以及转义引号把分词切碎的残片。`cd` 落点用**引号感知**的取词（`segmentVerb` 按空白切词会把 `cd "/a b/proj"` 切成 `"/a`，拼出来就是 `path: "\"/Users/…/Application"` 这种跑不通的建议）。修完复核全库 3494 条拦截：畸形 path（通配符/引号/变量/命令替换）**全部降为 0**，`read` 建议的目标 **95.6% 在磁盘上真实存在**（剩下的 4.4% 是会话之后被删的文件 / 被清掉的 `/tmp`，指向本身是对的）。**有意保留**：`ls -la` / `ls -lt` 照旧拦（屏上多数 `ls -la` 只是想看目录里有什么，原生给名字就够；真要元信息时拦截语明说改走 `stat` / `du`，那两条不拦）。全库 20591 次 bash 里命中 3889 次（18.9%，`grep` 1592 / `read` 1769 / `ls` 482 / `find` 46）。**2026-10-24 改：`find … -name` 一族的纠正建议现在指向 `glob` 而不是 `find`。** 理由是闭环一致性 —— 原先把模型从刚被拦下的路上原地挪一步（find → find），而 `glob` 的候选集来自 `git ls-files`、正是「按文件名找」的本职（`glob-tool/` 同一天上线）。只有 `find -name` + `-type f` 这种纯文件名形态改指 `glob`；`fd`、`-iname`（大小写不敏感）、`-type d`（找目录）仍归 `find`，因为 `glob` 表达不了或会静默少结果。`globPatternFromName` 负责模式转换：`*`/`?`/`[`/`{` 两边语义一致直接透传，含 `/`、反斜杠转义、`$`/`` ` ``/空格的模式一律放弃（退成 `find`），minimatch 的 `*{`/`*(` 扩展通配也放弃。**诚实记录：这项改动在当前语料里省不下调用** —— 全库 1405 条 find/ls 形态的 bash 里，没有一条是「单一 `find -name`」（全是复合命令或带 `-mtime`/`-maxdepth`/`-exec`），所以它修的是建议指向，不是拦截率；真正的收益要等这类调用出现时才兑现。**review 时又查出并修掉两处**：① 大括号在 find 与 glob 里语义相反 —— `find -name '{a,b}.ts'` 匹配**字面**文件名（fnmatch 不展开，/tmp/fnglob 实测），glob 走 minimatch 会展开成 `a.ts`/`b.ts`，所以 `globPatternFromName` 对含 `{`/`}`/`,` 的模式一律放弃（退成 `find`）；`[`/`]` 两边一致仍转（`[!a]` 与 `[^a]` 实测同义）。② 多起点漏拦：`find src tests -name "*.ts"` 原来照样拦、hint 只取第一个起点 —— 照抄 `glob({path:"src"})` 会静默漏掉 `tests`，与 `ls a b` 同口径改成放行（这是 find 分支一直存在的漏拦，不是这次引入的，但改指 glob 后同样会漏，一并堵上）。**2026-11-25 又把这条规则从段内推广到段间**：`stages.length > 1` 直接放行。理由与上面完全一致 —— `buildHint` 只取第一个 stage，而原生工具一次只能拿一个答案，所以 `sed -n A && sed -n B` 只给 A、`grep foo a.ts && grep bar b.ts` 只给第一个、`ls src && cat src/a.ts` 只给 ls —— 照抄建议都**静默漏掉其余**。取证来源：mc-heavy 阴影会话里这条闸拦下 4 次，其中 L61 就是两段 `sed -n` 拼 `&&`（被判成单一 read），而原生 `read` 一次只读一个区间 ⇒ 照建议改要拆成两次调用，与 AGENTS.md「复合探查留 bash」的本意相反。`cd X && <单一探查>` 不受影响（cd 归 `skip` 不进 stages），`| head -N` 也不受（截断习语跳过）—— 两者都仍只有一个真 stage，四条回归用例钉住。lookup-redirect 用例 23 → 26。`PI_BASH_LOOKUP_GATE=off` 关闭；dangerous 模式（shift+tab）不拦，与沙箱开关同口径。**pi-subagents 的子会话里一律不拦**（2026-10-23 加）：两个判据任一成立即是子会话 —— ① `PI_SUBAGENT_CHILD === "1"`（async runner 在自己进程上设、后代继承）；② 会话文件是嵌套的 `…/run-<N>/session.jsonl` 形状。**第②条是必需的**：前台派发（`async: false`）的子会话跑在**父进程内**、没有独立 runner，实测 `PI_SUBAGENT_CHILD` 为空；这时也**不能读 `process.env.PI_SESSION_FILE`**（扩展与父会话共用一个 `process.env`，那里永远是父会话的值），必须用 `tool_call` 的 `ctx.sessionManager.getSessionFile()`。所以判定在 `isSubagentSession(env, sessionFileOf(ctx))`，`env` 只给单测与无 ctx 的调用方兜底。理由是这条闸属于**交互会话**的规则：子代理的 tools 白名单由它自己的 agent 定义（`reviewer` / `researcher` 压根没有 bash）。注意子代理**并非读不到这条规则**：它们不继承全局 AGENTS.md（`inheritGlobalContext: false`），但白名单里的 `core-rules` 会注入 AGENTS.core.md 的蒸馏版，Tool choice 段在里面（2026-10-24 实测子会话的 custom_message 含该段）—— 关掉闸门的依据是下面那条实测，不是「读不到」。实测（2026-10-23 super-dingding 兜底画像化会话）12 个 worker 子代理合计被拦 **64 次**（单个 run 最多 24 次），每次白烧一个 turn（worker 均 9.6s/turn）却没改用原生工具 —— 它只会说一句「我改」再重试。反证也很干净：同一个会话里 reviewer 一次都没被拦（它没有 bash）。

**读 `SKILL.md` 不折叠（用户 2026-10-06 定，第五轮）**：pi 对 `SKILL.md` 本来有专门的紧凑形态 —— `• [skill] commit (ctrl+o to expand)`（`read.js` 的 `getCompactReadClassification`，标签取**所在目录名**），而分组是在 `renderCall` 里**最先**接手的（命中就投 0 行、由组长画树），它一旦接手那个分支就永远跑不到 —— 于是读 skill 全变成了 `└ Read …/skills/commit/SKILL.md`（用户原话：「这不是我想要的」）。所以豁免必须发生在**「要不要入组」这一层**（`classify.isSkillRead`），不是渲染层改个字。判定只看**最后一段是不是 `SKILL.md`**（`/` `\` 两种分隔符都收，不做路径解析 —— 读一个不存在的文件时行为一致），且**只豁免 `read` 工具**：`grep SKILL.md` 与 `bash` 里的 `cat …/SKILL.md` 照旧折叠。这三种紧凑形态里**只豁免 skill 这一种**（用户定的范围）：`read docs`（pi 自带 README/docs/examples，194 次）与 `read resource`（`AGENTS.md`/`CLAUDE.md`，88 次）仍在折叠范围内 —— 在探索语境里「读了一遍 pi 的文档」与「读了一遍项目文件」没有区别。实测规模：全库 440 会话 2613 次 read 里 `SKILL.md` **332 次**（最多的几个：commit 117、brainstorming 40、reading-notes 31、writing-skills 26、systematic-debugging 24），确实高频。口径上它是**确定的不可折叠**（不是 `pending`）—— 所以像「跑测试」那个块一样：自己原样渲染 + 把上一组封口，读 skill 前后的探查不会被并成一组。

**去重必须用「内容指纹」而不是消息对象（2026-10-06 修，三个用户可见 Bug 的共同病根）**：pi 在每一个 `message_update` 里发的是 `{...partialMessage}` —— **每次都是新对象**。拿消息对象当 `WeakMap` 键永远命中不了，于是第二次更新被当成新消息、从 `content[0]` 重跑，而每个 assistant 消息都以 `thinking` 开头 —— 结果是**每次 token 更新都再断一次组**，同一消息里的工具块全部各自成一个 `Explored`（用户看到「相邻两个 Explored」，实测该会话旧算法 32 块 vs 修后 17 块）。现在用 `content.length + 最后一个块的 id` 作指纹推进游标；判定「同一条消息的追加」用**已处理前缀的最后一个块身份**对账（只比长度不够：新消息若比上一条长会被误判为追加；这条也踩过，回归用例就在 `render.test.ts` 里）。

**另两个 2026-10-06 修的渲染 Bug**：① **组长块也要隐藏输出** —— `renderResult` 原先只隐「成员」，组长那块仍把自己的 `grep` 命中全画出来，屏幕上是短语树下面跟一大片内容；现在折叠态下**整组（含组长）都不画输出**，`ctrl+o` 才放行。② **`args` 必须随流式刷新** —— `renderCall` 在参数还在到达时就会跑，第一次登记常拿到**空 args**；`register` 幂等若「定了就不改」，后面真实的 `path` 永远进不来，短语算不出就回退成工具名，屏幕出现 `└ Read read`。现在已登记时按浅比较刷新 `args`。

**`armed` 闸**：分组靠「按 toolCallId 查表 → 命中就投 0 行」，而那张表是 `globalThis` 单例、跨会话存活；不禁用的话任何拿固定 id 反复渲染组件的代码（其他扩展的渲染测试正是这么写）会撞上曾登记的 id 而静默变 0 行。所以加了一道「见过会话事件（`session_start` / `message_*`）才接管」的闸 —— 真会话里 id 唯一所以碰不到，但那是运气不是设计。**`ctrl+o` 展开态**是唯一能看到内容的地方：成员块不再隐身、各自按原有渲染器展开，组头那张树也不再折 `… +N`。行上限 `GROUP_MAX_ROWS = 5`（**2026-12-14 起与 Bash 组同向：新加入组的行追加在最下面、保留最新 5 行，上面的依次向上滚动，最早的行在最上面折成一行 `  └ … +N`**；**别删**：2026-10-20 曾按「几条就画几行」改过一版、用户当天要求恢复）；路径缩略到**两层目录 + 最后一段**（`PATH_TAIL_DIRS = 2`，更长才前缀 `…/`，cwd 相对优先于 home 相对）。**与 pi 原生渲染的取舍**：不做分组时原生 `grep` 块渲染 5 条匹配要 10 行、封顶 21 行，**比现在的 bash 折叠块（均值 7.1 行、封顶 8 行）还啰嗦** —— 所以「打开原生工具」与「做分组」必须一起上，单开工具反而更难看。87 个 `node --test` 用例：`classify.test.ts`（20，纯函数：可折叠矩阵含 `node --test \| grep` / 写重定向 / `sed -i` / heredoc / `2>/dev/null`、短语表、路径缩略、`-v` 过滤段不冒充检索路径、裸文件名兜底）+ `shrink.test.ts`（16，缩略 A/B/C 三阶段）+ `render.test.ts`（51，走 pi 真加载器三个扩展 + `ToolExecutionComponent`：形态、混合类别、thinking / 旁白 / 用户消息 / 跑测试四种断组、增量增长、圆点三态、行上限与展开、多宽度不超宽、展开态成员显形、先缩后折、**连排重复收成 `× N`（含「判据是渲染结果而非 args」与「只算连续」）与 read 段去重**，外加**六条 2026-10-06 的 Bug 回归** —— 流式反复更新不得拆组（且新消息的 thinking 仍要断）、组长折叠态也不画输出、流式早期空 args 后续必须刷新、参数未到齐不得断组（三块合一棵树）、pending 口径（read/grep 缺必填参数算未到齐、ls 不算）、家族规则（Read 独立、Search/List/Git 同族、Read 夹中间把 Search 切开））。**不做**：不动 `bash-command-collapse` / `read-path-collapse` 既有渲染路径（只在 `renderCall` / `renderResult` 开头各加一个早返回），不动 session 记录与发给模型的内容（纯显示层） |
| `codemode-tree/` | **codemode 工具块的树形展示**（用户 2026-10-01 定，与 bash / read 块同一张列位表）：`• Code Mode (doing)/(done)` 顶格（标题单词是 `CodeMode`，用户 2026-12-15 定）（标题右侧状态：执行中 `(doing)`、结束 `(done)`，`muted` 槽）→ 代码（语法高亮，折叠态最多 4 逻辑行、超长行单行截断为 `…` 不折行，超出给 `… (N more lines, ctrl+o to expand)`）→ 结果树。列位与 bash 块**逐列对齐**：圆点列 0、`Code Mode` 与 `│` `└` 列 2、正文列 4；因此**所有子组件都按 `width - 4` 渲染**（命令侧也一样 —— 它在结果没到之前只挂 2 列缩进，那两列刻意空着；预算按最宽前缀算，折行宽度才不会在结果到达那一刻跳变）。`└ ` **整块只出现一次**，挂在结果的第一个实质内容行（嵌套调用清单的第一条）上，其下（后续调用、成本汇总、输出摘要）全部四格缩进；**折叠态调用清单每条单行、超长行缩略不折行**，输出区不再铺预览而是摘要 `Result: N lines, Took X, ctrl+o to expand`（耗时并入同一行、不再单独占 `Took` 行；没有输出显示 `No result, Took X`），展开态（ctrl+o）仍委托内置渲染器显示完整代码、全部调用与全部输出。“执行中 → 结果到达”那一刻续行前缀从两格缩进换成 `│ `（判定看 `state.resultSeen`，命令侧与结果侧因此**同帧**切换）。**圆点三态**（用户 2026-10-01 定，与 bash / read 同源，见 `stateDotSlot`）：**执行中白 `text`**、**成功绿 `toolDiffAdded`**（与 bash 成功圆点**逐字节同色**，测试是拿两份扩展同时渲染做对照的）、**失败红 `toolDiffRemoved`** —— 绿槽用的是 `toolDiffAdded` 而非 `success`，因为 bash / read 的绿圆点走的就是前者，两者当前主题里恰好同值、换皮会分叉。底色去掉后圆点是**唯一的结局灯**（pi 默认壳的 `toolErrorBg` 红底那层信号没了），所以它必须携带结局；缓存键里带上了状态，否则执行中的白点会被钉死到结果到达之后。`│` `└` 取 `dim`（结构符，自成一段 SGR；用户 2026-10-25 从 `muted` 改的）。整块无底色、无上下边界空行（`renderShell: "self"`，同上）。**它怎么拿到 codemode 的执行逻辑**：`codemode` 是 pi 的内置**扩展**（`builtin:codemode`）而不是内置工具，没有 `createCodemodeToolDefinition()` 这种“只给定义”的导出口径，所以这里用 `createCodemodeExtension()` 同一个工厂**捕获**它注册的定义（传一个只拦截 `registerTool` 的 Proxy，其余 `pi.*` 全部转发给真 API —— `getSettings` / `appendEntry` / `getAllTools` 都是工厂闭包里用到的，且要在调用时读实时值），然后展开 + 只覆盖两个渲染器与 `renderShell`。实测（真 CLI，2026-10-01）捕获到的 `parameters` 与 pi 自己那份**是同一个对象引用**，所以 MCP 扩展靠 schema 引用相等认「这是本包的 codemode」的那条 `isCodemodeTool()` 判定照常成立（换成自己写一份 schema 会让 MCP 的 codemode 自动激活静默失效）；A/B 同会话对比也确认**描述与参数 schema 逐字节相同**（5674 字节）。**settings 里配了 `extensions: ["-builtin:codemode"]`（用户 2026-10-01 决定）**：`codemode` 是 pi 声明了 `replaceable: true` 的内置扩展，另一个扩展注册同名工具时 pi 会把内置**整个不加载**并打一条 “built-in extension \`codemode\` was not loaded” 的 warning —— 那是预期的让位行为、不是错误，但 pi 启动时会把它渲染在**两处**（`[Extension issues]` 块 + `Warning: Extension package …` 行）且没有任何开关能压掉（`quietStartup` 只影响资源清单，不影响 diagnostics；扩展 API 也碰不到这两条的渲染）。用户选择显式禁用内置来消掉提示（SDK 实测：warnings 清零、codemode 仍由本扩展提供）。**代价**：`PI_CODEMODE_TREE=off` 的回退不再成立 —— off 时本扩展不注册、内置又被 settings 禁掉，codemode 工具会**整个消失**（此前 off 意味着“内置顶上”）；想恢复内置观感得先把 settings 里那条删掉。**折叠提示行有两种名词**（用户 2026-10-01 在大例子里看出来）：代码折叠是 `… (N more lines, …)`，而**嵌套调用清单**的折叠提示是 `... (N earlier calls, …)`（`isExpandHintLine` 仍兼容旧输出预览的 `lines` 写法） —— 只认 `lines` 会让 `calls` 那行不被识别成提示行，`└ ` 就错挂在它头上（小例子调用数不过 8 条、根本不折叠，所以测不出来；回归断言用了内置渲染器的真实输出串）。`PI_CODEMODE_TREE=off` 关闭（注册期读一次；注意 settings 已禁内置，off 后 codemode 工具整个消失，不再是“恢复内置观感”）。31 个 `node --test` 用例：`render.test.ts`（14，纯逻辑：列位 / 宽度预算 / 连接态 / **圆点三态槽位**（含「执行中优先于 isError」）/ `└ ` 只一次 / 提示行挂 `│ ` / 提示行**两种名词**（`lines` 与 `calls`）全覆盖 / 全空返回空数组 / 折叠预算（4 行、8 条调用）/ 耗时与费用格式 / 折叠态调用行）/ `index.test.ts`（17，走 pi 真加载器 + `ToolExecutionComponent`：形状、**圆点三态**（含「成功态与 bash 成功圆点逐字节相同」与「结果到达后换色」）、**无底色**（三态、真彩色背景 SGR 判定）、无上下边界空行、`└ ` 只一次、`│` 列位、结果到达前后切换、代码 4 行折叠与超长行截断、调用清单单行缩略、输出 `Result: N lines` 摘要与 `No result`、语义继承（名字 / exposure / defaultActive / execute / prepareLoadout / parameters / renderShell）、展开态保留完整内容与多宽度不超宽）。**颜色断言刻意不硬编码色值**（bash / read 那 10 个长期失败用例就是写死了 `#666666`、主题一漂就误报），只断「与 bash 相同」这个关系与「三者互不相同」 |
| `mcp-tree/` | **任意 MCP 工具块的树形展示**（用户 2026-10-16 定，与 bash / read / codemode / memory / tool-search 块同一张列位表）：`• knowledge-bot/search_knowledge query="版本进展" limit=8` 顶格 → 正文树。**形状四件事**：① 无底色、无上下边界空行（`renderShell: "self"`）；② 标题行前置状态圆点 `•`；③ 正文行挂 `│ `/`└ `（`dim`），列位与其它块逐列对齐（圆点列 0、结构符列 2、正文列 4），子组件一律按 `width - 4` 渲染；④ **参数完整保留在标题行** —— 不自己拼 label，而是让**内置 MCP 渲染器**画它认识的那份（`formatToolCallWithArgs(server/tool, args, …)`：工具名加粗 + `toolTitle` 色、折叠态 `key=value` / 展开态逐行 `key:`、100 字符截断、CJK 计宽全照内置行为走），只在最前面加一颗圆点。**与 bash / codemode 的刻意区别**是 `└ ` 挂**末行**而不是第一个实质内容行（与 `web-search-tree` 同一条理由）：折叠态末行是 `... (N more lines, ctrl+o to expand)`，那是通向完整结果的唯一入口，树要一直延伸到那句话。**圆点三态**：执行中 / 结果还在流 `dim`、成功 `toolDiffAdded`、失败 `toolDiffRemoved`（与 `web-search-tree` 同槽同语义；MCP 也有「正常返回但带 `details.error`」的失败路径，所以失败判定是 `context.isError` ∪ `details.error` ∪ 正文 `Error:` 行三个信号取或）。**预览截断 5 行**（`PREVIEW_MAX_LINES = 5`，与内置 MCP 渲染器同值 —— 用户 2026-10-16 选它而不是 memory 的 10：MCP 结果常是一整行 JSON，5 行已能看出结构），展开态不裁。**接管方式与同目录兄弟们不同 —— 是 `pi.registerToolRenderer`，不是「捕获 + 同名重注册」**：`registerToolRenderer((toolName, next) => renderers)` 是 pi 官方钩子，文档原话即「chooses renderers for calls to **any** tool, including … MCP tools」，解析器按扩展加载顺序串联、`next()` 交给下一环（最后是已注册的工具定义），返回类型 `ToolRenderers = Pick<ToolDefinition, "renderShell" | "renderCall" | "renderResult">` —— **壳也在可控范围内**（内置 MCP 渲染器不设 `renderShell`，落回默认 `Box(1,1,bgFn)` 的底色 + paddingY 空行，这正是要替换掉的东西）。内置 MCP 扩展自己也用这个钩子且写的是 `next() ?? mine`，所以**两个加载顺序都安全**（测试两种顺序都断言 `renderShell === "self"`）。**三条由此而来的便宜**：① 不改 `settings.json`、不需要 `-builtin:` 条目（`registerToolRenderer` 是纯拦截，不注册任何工具）；② 不动 MCP 工具的执行逻辑（零复制，`execute` / `parameters` / schema 引用全归 pi 上游）；③ **`PI_MCP_TREE=off` 是纯回退** —— 关闭后 MCP 工具照常可用、只回到内置观感（兄弟们因内置已被 settings 禁用，off 会让工具整个消失）。**覆盖范围**：全局匹配 `mcp__*`，即**所有 `direct` / `deferred` 曝露的 MCP 工具**（含未来新加的 server）—— 但 `codemode`（内置默认）曝露的工具**不会**独立成块，pi 对带 `parentToolCallId` 的嵌套调用直接跳过（`interactive-mode.js` 原话 "Nested calls (from codemode scripts) are shown inside their parent's row"），它们在 codemode 块内部、已由 `codemode-tree` 接管。所以本仓库场景下实际命中的是 `knowledge-bot`（`exposure: "direct"`）这类，走 `codemode` 曝露的 MCP server（`codemode`）不受影响。32 个 `node --test` 用例：`render.test.ts`（17，纯逻辑：列位常量、`contentWidth` 下限、尾/头空行裁剪、圆点三态、失败三信号、`└ ` 只一次且落末行、空行补竖线、`└ ` 之上的空行也带 `│`）+ `index.test.ts`（15，走 pi 真加载器 + `ToolExecutionComponent`，含两个对照组：**内置 MCP 原版必须有底色且无树**（证明形状断言不是空转）、**非 `mcp__` 工具原样交给 `next()`**；另有「两种加载顺序都盖过内置」「标题下面没有悬空 `│`（内置前置 `Spacer(1)` 被削）」「details.error 也算失败」「宽度预算 `width - 4`」「多次 render 结果稳定」） |
| `unknown-tool-tree/` | **没有工具定义的工具块**的树形展示（用户 2026-10-20 定）：模型偶尔把工具名写错（2026-10-20 实测：`codemode` 被写成 `codemap`），pi 的 `prepareToolCall` 找不到它就返回 `Tool codemap not found` + `isError: true`，这条调用**没有任何 `ToolDefinition`**，落到 pi 的通用兜底壳（`contentText` + `Box(1,1,toolErrorBg)` 红底 + `paddingY` 上下空行 + `title` 与多行 JSON 参数平铺）。本扩展用 `pi.registerToolRenderer` 把它换成与 bash / read / codemode / mcp 同一张列位表：`• codemap code="…"` 顶格的**单行**标题（参数压成 `key=value` 并按可用宽度截断，CJK 记 2 列 —— 刻意不同于 pi 兜底壳那套「先裁固定 100 字符再交给 pi-tui 折行」，后者会让块高随参数长度漂移）、正文 `│ `/`└ ` 挂列 2、正文列 4（子内容按 `width - 4` 渲染）、`└ ` **收在末行**（错误句正好落在拐角上，与 mcp-tree / tool-search-tree 同口径）。`renderShell: "self"` 拿掉底色与上下空行，于是结局信号改由**红圆点 + 红色正文**承担（失败 `toolDiffRemoved`、成功 `toolDiffAdded` 圆点 + `toolOutput` 正文、执行中 `dim`）；展开态（ctrl+o）参数逐行铺开（`code:` + 缩进后的值，保留真实换行），折叠态正文超 10 视觉行时截断并附`… (N more lines, ctrl+o to expand)`。**判定只认「`next()` 给不出任何渲染器」**：自带渲染器的工具（bash / read / codemode / mcp / tool_search …）走自己的渲染器、逐字节不变（`index.test.ts` 用内置 `read` 渲染器做对照），所以它对**任何**写错的工具名、以及任何**注册了却没自带渲染器**的工具（`pi-subagents` 的 `contact_supervisor` 就是这种：只有 `execute`+`parameters`，pi 仍套兜底壳）自动生效，且不会盖过将来由别的扩展补上的渲染器。**只影响展示，不影响执行**：不注册任何工具，开关 `PI_UNKNOWN_TOOL_TREE=off` 是纯回退。测试：`node --test clients/pi/extensions/unknown-tool-tree/{render,index}.test.ts` |
| `tool-search-tree/` | **内置 `tool_search` 工具块的树形展示**（用户 2026-10-13 定，照 memory 工具块同款）：内置 tool-search 扩展没有渲染器（走 pi 通用默认壳），所以不是 codemode-tree 那种「委托内置渲染器 + 重排行」，而是 memory 的 `memoryToolRenderers` 同款自绘 —— `renderShell: "self"` 无底色、无上下边界空行，标题 `• tool_search <query>` 顶格（query 折叠空白 / 剥 ANSI / 按可见宽度截断为单行，CJK 记 2 列；`limit` 显式给了且 ≠ 默认 8 时附 ` · limit=N`），正文 2 列缩进 + `│ `/`└ `（`dim`），列位与 memory / plan / 后台任务同一张表（圆点列 0、结构符列 2、正文列 4），10 行预览截断 + `… (N more lines, ctrl+o to expand)`，展开态不裁。**两处着色**（用户 2026-10-18 定，都照 memory 已有位置取槽）：标题里的**工具名**走 `toolTitle`（外加加粗，`theme.fg("toolTitle", theme.bold(name))` —— 与 memory 标题里的工具名逐字节同形），正文每条 `- <name>: <描述>` 的**工具名（含 `- ` 与冒号）**走 `syntaxKeyword`、描述留 `text`（与 `memory_read` 元信息头 `name:` 字段名同色同族；判定在 `toolSearchResultToolLineLength`，只认行首 `- <非空白非冒号的名字>:`，且只对**源行折出的首块**上色，窄终端把名字切开时放弃上色 —— memory 的同款取舍）。**标题折行预算按纯文本工具名计**（`prefixWidth` 用 `TOOL_SEARCH_NAME.length`，不能拿带 SGR 的字符串量宽，否则每层着色多算十几列、query 提前截断）。**圆点三态**：执行中 `dim` / 成功 `success` / 失败 `error`（memory 同款三槽；与 bash / codemode 用的 `toolDiffAdded`/`toolDiffRemoved` 不同源 —— 这一块照的是 memory 不是 bash；成功圆点与 memory_write 逐字节同色，测试拿两份扩展同时渲染做对照）。**接管方式**：包入口只导出 `createToolSearchExtension()`（`createToolSearchToolDefinition` 未公开导出），用 codemode-tree 同款 registerTool-Proxy 捕获内置定义再 `...target` 展开只覆盖渲染器 —— `parameters` / `description` 是模块级对象、引用相等（MCP 扩展 `isToolSearchTool()` 靠 schema 引用认 `tool_search`，换自己写一份会让 MCP 工具的自动激活静默失效），`execute` 是工厂闭包（每次工厂调用新建，无跨实例可比性，行为由 pi 上游保障）。**settings 配了 `extensions: ["-builtin:tool-search"]`（与 codemode 2026-10-01 同一个决定）**：`tool-search` 是内置扩展里声明 `replaceable: true` 的那一类，同名注册后内置整个不加载并打一条 warning（pi 把它渲染在两处且无开关能压掉），显式禁用内置消提示（SDK 实测：warnings 清零、`tool_search` 仍注册且在 defaultTools 激活名单里）。**代价与 codemode 同形**：`PI_TOOL_SEARCH_TREE=off` 从「回退到内置观感」变成「只是关闭」—— off 时本扩展不注册、内置又被 settings 禁掉，tool_search 工具会**整个消失**。44 个 `node --test` 用例：`render.test.ts`（26，纯逻辑，含 `toolSearchResultToolLineLength` 的命中/非命中矩阵与标题着色的槽位顺序、纯文本量宽）+ `index.test.ts`（18，走 pi 真加载器 + `ToolExecutionComponent`：语义继承与零复制证据、标题形状、`└ ` 只一次、无底色（三态 SGR 判定）、无边界空行、圆点三态（与 memory_write 成功圆点逐字节同色 + 结果到达换色）、**标题工具名与 memory_write 标题逐字节同色**、**正文工具名与 memory_read 的 `name:` 逐字节同色且描述回到 `text` 槽**、标题句不被误着色、partial args 占位符、limit 尾缀、超宽 query 单行截断、预览截断与展开态、多宽度不超宽、CJK 计宽） |
| `prompt-editor.ts` | 输入框 `› ` gutter（`!` bash 模式下换成 `!`、正文里输入的 `!` 不再显示）+ **提示符 `›` 自己一套配色：`accent` 槽 + 加粗**（用户 2026-10-28 定，同日由 `warning` 改为 `accent`；bash 模式的 `!` 仍走边框色，两边不打架）+ 补全列表与 statusline 之间补一行空行 + **补全菜单选中行：`accent` 前景 + `userMessageBg`（prompt message）底色、整行铺到终端右边界**（见下文；`PI_EDITOR_SLASH_MENU=off` 关）+ **空输入框占位符** `Type your message or @file`（`dim` 槽，与回合结束行 `✻ … · done 11:37 PM` 同档；形状照抄 pi-tui `Input` 的 placeholder 分支：光标标记 + 首字素反显 + 其余上色 + 补满宽；只有严格空串才显示，敲一个空格就消失）+ **回合结束后的下一步建议**（同槽灰字、行首缩进两格，**结论那条 `turn_end` 就发起**、与 pi-subagents 的 watchdog 并行，Tab 整句填入、只填不发，开始打字即隐藏（不是清掉）—— 删空输入框会重新露出同一句（Tab 填入的副本删空也一样），只有下一轮 / 压缩 / 换会话 / 回车提交才真正丢掉；见下文）；纯逻辑在 `prompt-editor/bash-prompt.ts` / `prompt-editor/placeholder.ts` / `prompt-editor/suggestion.ts` |
| `cwd-statusline.ts` | 用 `setStatus` 在 statusline 第二行显示完整 pwd（不经任何路径压缩） |
| `web-search-tree/` | **pi-web-access 三个工具块的树形展示**（用户 2026-10-02 定，覆盖 `pi_web_search` / `fetch_content` / `get_search_content`；与 bash / read / codemode 块同一张列位表）：`• search N queries` 顶格 → 查询列表 → 状态行（`3/3 queries, 18 sources`）→ 逐条预览 → 末行的 `└ ... (N more lines, M total, ctrl+o to expand)`。列位与其它块逐列对齐（圆点列 0、`│` `└` 列 2、正文列 4），子组件一律按 `width - 4` 渲染；**与 bash / codemode 的刻意区别**是 `└ ` 挂**末行**而不是第一个实质内容行 —— 这一块的末行（ctrl+o 提示）是通向完整 sources / 摘要的唯一入口，树要一直延伸到那句话（用户给的样例即如此）；圆点三态：执行中 `dim` / 成功 `toolDiffAdded` / 失败 `toolDiffRemoved`（与 bash / read 同源）。**接管方式**：包 `pi-web-access` 的默认导出就是那个 `ExtensionFactory`（没有「只给定义」的导出口径），所以用与 `codemode-tree/` 同一个手法 —— 只拦截 `registerTool` 的 Proxy 把 5 个工具定义捕获出来，**三个自带渲染器的（`pi_web_search` / `fetch_content` / `get_search_content`）都套上同一套树形外壳**（用户 2026-10-02 定；`fetch_content` 是第二轮扩进来的，用户贴的是它的 pending 进度条），剩下两个 **`source_check` / `web_enable` 没有自带渲染器**（走 pi 通用 fallback），接管等于从零自绘、是另一件事，**原样注册、观感不变**；`execute` / `parameters` / `description` / `promptSnippet` 全部是包自己那份的**同一个对象引用**（路由、存储、curator、模型可见文本一字未动）。**配套的 settings 过滤（关键，否则启动报 5 条 conflict）**：包自己也在 `extensions` 之前加载并注册这 5 个名字，同名注册会被 pi 判为 conflict 并写进 `[Extension issues]`，而 pi **没有**「事后替换已注册工具渲染器」的机制 —— 所以 `packages` 里给 `npm:pi-web-access` 写成**对象形式 + `"extensions": []`**（pi 官方文档 `docs/packages.md`「Select package resources」：`[]` = 该类型一个都不加载）：包本身**仍在册**（`listConfiguredPackages()` 显示 scope `user`、`installedPath` 照常解析、`filtered: true`），所以 `pi update` / `pi update --extensions` 照常提示并升级它 —— 与 `-builtin:codemode` 那种「禁用加载单元但不禁用包」是同一个手法（用户 2026-10-02 明确要求「升级还是正常升级」）。**实测对照**（SDK + 真 `ToolExecutionComponent`，2026-10-02）：加过滤前是 5 条 `Tool "…" conflicts with …` error，加过滤后 `errors: []` / `warnings: []`，包不再自动加载、5 个工具仍全在。**包不在时不注册任何东西**（fail-soft，不抛异常 —— 加载期抛异常同样是静默少工具、更难查）。包路径解析三条候选：`PI_WEB_ACCESS_EXTENSION` env → 裸说明符 `import("pi-web-access")`（jiti 按扩展自身目录向上找 `~/.pi/agent/node_modules/`，本机不存在但命中时最准）→ `~/.pi/agent/npm/node_modules/pi-web-access/dist/index.js` 兜底。`PI_WEB_SEARCH_TREE=off` 关闭，注意关闭后 `pi_web_search` 会**整个消失**（包已被过滤、本扩展又不注册），代价与 `PI_CODEMODE_TREE` 同形。**一个容易看不出的坑**：失败判定必须读 `context.isError` **+** `details.error` **+** 正文里的 `Error:` 行三者之或 —— 包有若干失败分支是**正常返回**一个带 `details.error` 的对象（不是 throw），只看 `context.isError` 会让那些路径一直显示绿点；且这个判定要在 `renderResult` 里**同步**算完存进 `context.state`（圆点由 `renderCall` 画），否则容器渲染时 call 先于 result 取到未置位的标志。44 个 `node --test` 用例：`render.test.ts`（27，纯逻辑）+ `index.test.ts`（17，走 pi 真加载器 + `ToolExecutionComponent`，含**两条对照组** —— 拿未接管的包原版 `pi_web_search` / `fetch_content` 定义渲染，断言它们「有底色 / 无树符」，以此证明形状断言不是空转；另有一条钉住 `source_check` / `web_enable` **未被接管**）。 |
| `folder-history.ts` | 按工作目录持久化命令历史，注入编辑器原生 ↑/↓（**不注册快捷键** —— 上游的 ctrl+↑/↓ 在 macOS 上被 Mission Control 抢走） |
| `clear-command.ts` | `/clear` 别名 → `ctx.newSession()`（先 `waitForIdle`，与内置 `/new` 同一条流程） |
| `exit-command.ts` | 整行 `exit` / `quit` 优雅退出（只在 TUI 模式；`--print` 里仍是普通 prompt） |
| `init-command.ts` | Claude Code 式 `/init`：`CLAUDE.md` → 否则 `AGENTS.md` → 否则新建 `AGENTS.md` |
| `ask-user-question/` | Claude Code `AskUserQuestion` 式的结构化提问工具（子会话里按 `ctx.hasUI` 自动摘掉）。工具块带 `renderShell: "self"`（用户 2026-09-26 定，与 simple-task / bash / read 同一套壳）：**无底色**、**无上下边界空行**，`renderCall` / `renderResult` 用 `new Text(…, 1, 0)` 从前一列起画；形状断言在 `render.test.ts`（4 个用例） |
| ~~`mcp/`~~ | **已退役（2026-09-30）**：MCP 自 pi 0.99.1 起是内置扩展 `builtin:mcp`（同样注册 `/mcp`，两者互斥），本仓库不再自带该扩展；用法与退役理由见上一节 |
| `compaction-summary/` | **压缩块的简化形态**（用户 2026-10-17 定）：pi 原版 `[compaction]` 块是 `Box(outputPad, 1, bg=customMessageBg)` + 「标签 / Spacer(1) / 正文」，屏幕上是**一整块底色 + 上下各一条空行**；本扩展改成**无底色、无上下空行**，并在正文行首加一个 `✔`：` [compaction]` 换行 ` ✔ Compacted from 208,359 tokens (ctrl+o to expand)`。`[compaction]` 标签行**整行原样**（颜色 / 加粗 / 内边距都不动，只由 pi 自己那串 SGR 决定）。实现是 `CompactionSummaryMessageComponent.prototype.render` 上的一层**输出层后处理**，不碰 pi 内部结构：底色走 `setBgFn(undefined)`（`Box` 的公开 API，`skill-invocation-reorder` 早用同一招），上下的内边距行走「裁首尾空白行」（`Box` 只有 `setPaddingX`、没有 `setPaddingY`，写私有字段 pi 一改名就静默失效；按行裁是纯输出层的，pi 哪天自己把 `paddingY` 改成 0 也退化成空操作），标题与正文之间那条 `Spacer(1)` 按「首行之后第一段空白」定位删掉 —— 展开态正文自己的段落空行在**中间**，不会被误裁。`✔` 的列数从**行尾补白**里等量吃掉，行宽一列不变（pi-tui 对超宽行直接抛错），补白不够那一行就不加标记；插入点必须在**正文色序列之前**，否则 `✔` 自带的 `[39m` 会把整句正文洗成终端默认色（实测踩到）。`✔` 走皮肤 `toolDiffAdded`（正向绿，与后台任务通知同一个语义），拿不到就退 `success`，再不行只裁形态不加标记。纯逻辑在 `compact-style.ts`（不 import pi / pi-tui，宽度量度与着色串注入），接线在 `index.ts`（取色源走 `session_start` / `session_shutdown` 的活 `ctx.ui.theme`，旧 ctx 作废时读皮肤抛异常会被吞掉 —— 渲染 tick 里抛出去会打死整个 pi）。`PI_COMPACTION_SUMMARY=off` 关闭。测试 27 例：`compact-style.test.ts`（19，两种内边距形态的空白判定 / 只裁首尾不碰段落空行 / 间隔删除 / 标记插位与宽度不变 / 补白不足不加标记 / 三步串联与逐字对照）+ `index.test.ts`（8，真加载器 + pi 自己的组件：对照组 pi 原版必须有底色与内边距行、上色后两行无底色宽度不变、标签行整行相同、展开态段落空行保留、`✔` 色槽、旧 ctx 不抛、shutdown 复位、宽 30 列折行） |
| `simple-task/` | 轻量任务清单（`task_set` / `task_update` / `task_get`）。计划批准后模型认为该建清单就自己 `task_set`，扩展不再代它建（2026-09-24 起与 plan-mode 无耦合）。三个工具都带 `renderShell: "self"`（用户 2026-09-26 定，与 bash / read 块同一套壳）：整块**没有底色**（pending / 成功 / 失败三色底都不画）、**没有上下边界空行**（默认壳 `Box(1, 1)` 的上下两条）；块上方只剩 pi self 模式固定的那一行留白。**行首有状态圆点**（用户 2026-12-19 定，对齐 bash / read / memory / plan / 后台任务那一列）：标题行是 `• task_update #3 → done`（圆点**列 0**、工具名**列 2**，点色按结局走 —— 执行中 `dim` / 成功 `success` / 失败 `error`），结果行整体退到**两格缩进** `  ✔ Task #3 → done.`，`✔` 正好落在工具名首字母下方。之前是 `new Text(…, 1, 0)` 的纯文本、每行前置一个空格（没有圆点，结果也不与工具名对齐）；换掉它是因为 Text 的左右 padding 同宽、首行与后续行也只能一致，画不出「首行圆点 + 其余行缩进」，所以渲染器改成按行拼前缀的自绘组件（折行仍走 pi-tui 的 `wrapTextWithAnsi`）。形状断言见 `render.test.ts`（7 个端到端用例，含「其他工具底色照旧」的对照）。**失败结果不顶格**（用户 2026-10-13 定）：校验失败（pi 在 execute 之前抛 `Validation failed for tool …`）时内核把错误包成 `{ content: [纯文本], details: {}, isError: true }` 交给 renderResult，旧代码读 `details.state` 直接 TypeError、内核 catch 后退回自己的 fallback —— 那是 `paddingX = 0` 的顶格文本，与 self 壳错位；现在三个工具的 renderResult 先判 isError（**只能从第 4 参 render context 读**，pi 传给 renderResult 的 result 对象只有 `{ content, details }`），命中走 `renderFailureResult` 自绘：形状照抄内核 fallback（非展开态裁到 10 行 + `... (N more lines, ctrl+o to expand)` 同款 keyHint 提示，展开态全文，颜色同为 `toolOutput`），只给每行前置那两格缩进（与结果行同列）；顺带修掉成功路径对畸形 `details` 的 TypeError 隐患（`data?.state?.tasks` + `Array.isArray` 守卫）。对照断言钉住内核 fallback 本身仍是列 0 —— 本修复不动内核，只让扩展不再掉进 fallback。**视口滚动**（用户 2026-10-02 定）：一帧最多画 **8** 条任务项（超过就开始折叠），但窗口不再固定从 #1 起 —— 执行到第 9 项时列表跟着往下滚，让当前项进视口（前 10 项完成、`#11` 进行中 → `… 3 more` + `#4`..#11 + `… and 2 more`，双侧提示行**不占**那 8 个名额）。三条规则在纯模块 `viewport.ts`：**锚点 = 第一个未完成项**、**最小位移**（锚点已在窗口内就不动）、**全部完成时停在末尾**（不跳回开头）；上行 `… N more` 只在真滚过时出现，8 项以内与改动前逐字节相同。14 个 `node --test` 用例：`viewport.test.ts`（9，纯代数）+ `widget.test.ts`（5，走 pi 真加载器渲染真行，含用户样例的逐字复现与「折叠提示行算有内容、gap 仍补空行」） |
| `plan-mode/` | Claude Code 式 plan mode + **三态权限模式**（`dangerous` / `bypass` / `plan`）。两个弹框（模型进入同意框、计划审批框）的正文走 `text` 槽（fg），标题与高亮选项保留 accent（`consent.ts`，2026-09-30）。`shift+tab` 走固定循环 `dangerous → bypass → plan → dangerous`；`/plan` 只切 plan（永远不落到 dangerous）、`--plan` 启动即进；模型可自行调 `enter_plan_mode` 进入、用 `exit_plan_mode` 提交**一份完整方案文本**等用户批准；批准后模型把方案落成计划文档（`.pi/plans/`），写完自动收尾并回到**进入前的模式**。dangerous 关掉沙箱删除拦截，bypass 开启。两个工具调用块带 `renderShell: "self"` 的树形渲染（用户 2026-09-29 定，与 bash / simple-task 块同一套壳）：**无底色、无下空行**（上方只剩 pi self 模式固定的那一行留白）；标题行 = 状态圆点 + 加粗工具原名 + 结局标记（**从圆点起顶格**，圆点前无空格；几何是 `•` 列 0、`│`/`└` 列 2、正文列 4 —— 树符正好落在工具名首字母正下方，与 bash 块同一张表）—— 成功绿 `•`+`✔`（`success` 槽）/ 被用户否掉或被打回灰 `•`+`✘`（`dim`）/ 真错误红 `•`+`✘`（`error`）/ 执行中灰 `•` 无标记；正文是**结果全文**折行挂树 —— 除末行外 `│ `、**末行 `└ `**（与 bash 块「`└` 只落在第一个实质输出行」刻意分叉，见 `render.ts` 文件头），结构符 `dim` 自成一段 SGR；正文走 `text` 槽（fg 颜色，用户 2026-09-29 定）——计划正文要用户逐字读并据此拍板，不跟 read / grep 输出一样被 `toolOutput` 压暗。结局分类读 `details`（`consented` / `accepted` 严格 true 才算成功，isError 优先），标题标记靠 renderResult 写 `context.state` + renderCall 懒组件读回（同一次 updateDisplay 里 callRenderer 先于 resultRenderer，当场读不到）。形态断言见 `render.test.ts` / `index.test.ts`。详见下文 |
| `core-rules/` | 对抗全局 AGENTS.md 的注意力衰退：把蒸馏版核心铁律（`~/.pi/agent/AGENTS.core.md`，约 7.8KB，仓库镜像 `clients/pi/AGENTS.core.md`）在会话开始 / 压缩后 / 内容变更三个时机持久化注入到上下文末尾（用户消息之后），照 Codex 的 world-state diff 语义（不变不发、变了带替换声明）。判定在 `decision.ts`；`PI_CORE_RULES=off` 关闭 |
| `verify-loop/` | **验证闭环 + 评估器**（补 issue #12 权重最高的一格空白），对齐 CC 的两个原生件，落在 pi 官方的 `agent_before_settle` 边界上（"the final actionable boundary: it can append entries and request one continuation"）。**(1) 闸**（CC 的 `type:"command"` Stop hook）：每次 settle（仅 `outcome==="completed"`，abort / error 不触发 —— CC 的 Stop / StopFailure 分流）检查本次 run（最后一条 user 消息之后）：有文件改动（`edit`/`write`/`apply_patch`/`multiedit`，非文档路径）但**改动之后没跑过任何 bash 命令** → 追加一条 `display:true` 的注入消息（用户可见 = CC 的 "Stop hook feedback"；同时以 user 角色进模型上下文）并 `continue:true` 强制续跑一轮。**拦截次数不用内存计数器，而是数投影里已注入的同类消息** —— `agent_start` 在每次边界续跑时都会再 fire（`runAgentLoopContinue` 里 emit），挂在它上面的复位会在续跑链里把计数清零、上限失效；从投影数则天然分支正确、resume 后仍正确、无可变状态，且注入消息是 `role:"custom"`（不是 user），不会切断 run 窗口 —— 整条续跑链共用一个窗口，正是 CC「同一 turn 内连续 block」的语义。上限默认 2（`PI_VERIFY_LOOP_CAP`；CC 的通用 8 是给任意用户 hook 的）。**verification 口径 = 任何 bash 调用**：2026-09-25 第一次活体冒烟量到误报 —— 模型改完 `probe.js` 跑的是 `node --input-type=module -e "import('./probe.js')…"`，真证据但不匹配任何测试形状，被闸第二次拦下；词法判不了「这条命令是不是*相关的*测试」（那是评估器的活），所以闸只问「改动之后有没有观察过实际状态」。`PI_VERIFY_PATTERN=strict` 恢复只认测试/构建/lint 形状，或给自定义正则。**(2) `/goal`**（CC 的会话级 prompt 评估器，手动设定、之后每轮自动评估）：`/goal <条件>`（≤4000 字符，CC 同限）存 `appendEntry` 并立即以条件为指令起一轮；此后每次 settle 先问子代理在不在跑（在 → 本轮跳过，CC 的 "background work defers evaluation"，复用 `recap/subagents.ts` 的 RPC），再发一次**不带工具**的独立模型调用（条件 + `serializeConversation(convertToLlm(投影))` 截尾，默认 120k 字符），解析三裁决 JSON（`met`/`not_met`/`impossible`，裸 / 包 code fence 都认）：未达成 → 理由注入续跑；达成 / 不可能 → 记录条目并清除。**fail-open**：评估失败 / 超时 / 解析不出 → 放行（CC 的 hook 失败同样不拦回合）。无进展检测（连续 2 轮续跑零工具调用 → 停循环、goal 保留，CC："stops the loop … with the goal still set"）与 8 次续跑上限（`PI_GOAL_CAP`，CC 的数字）同样从投影数。resume 恢复活跃 goal 但重置轮数计时（CC："carries the condition over but resets the turn count"）；已达成 / 已不可能的不恢复。评估模型 `PI_VERIFY_EVALUATOR_MODEL=provider/modelId`，缺省 `litellm-any/deepseek-flash-qd`（2026-11-16 起；原来是 `qwen3.8-flash`，那条路由已下线，与 voice 摘要用同一个便宜快模型），再退回当前会话模型；已知成本 —— 这些路由的 thinking 是 `gateway/config.yaml` 钉死的，评估调用也付 thinking（实测 3-20s）。**与 CC 的唯一有意偏离**：CC 默认不装任何 hook（用户在 settings.json 配置）；这里没有 hooks 配置层，所以闸**默认 block 开启**、触发条件收得极窄，`PI_VERIFY_LOOP=off|notify|block` 一键切换。2026-09-25 活体验证（隔离 agent dir + SDK 驱动）：闸拦一次后模型补验证放行；`/goal VALUE=42` 驱动模型真改文件到 `met`（证据是命令输出）；只口头声称的一轮被判 `not_met` → 注入理由 → 真干活 → `met`；不可满足条件判 `impossible` 并清除。量到的一个 pi 限制（非本扩展 bug）：会触发回合的扩展命令（`/goal`，以及既有的 `/init`）在 `-p` print 模式下不生效 —— `session.prompt()` 在命令的 `sendUserMessage` 回合开始前就返回。注入消息的渲染（用户 2026-10-18 定，与 bash / background-task 块同族）：`• ⚠ verify-loop:` —— 圆点在列 0、标签加粗且沿用各 kind 原有的色槽（gate / halted / cap = `warning`、met = `success`、impossible = `error`、not-met = `accent`）；正文每行挂树符（缩进 2 列 + `│ `，末行 `└ `，结构符走 `dim`，正文不染色，先按宽度折行再挂符所以树是连续的）；**不套 Box** —— 底色与上下各一行空行一起消失（只剩 pi `CustomMessageComponent` 写死的上方一行留白）。97 个 `node --test` 用例（2026-11-25 后 **101**）：`gate.test.ts`（24 → **28**）/ `goal.test.ts`（23）/ `evaluator.test.ts`（23）纯逻辑 + `index.test.ts`（27）走 pi 真加载器（假子代理总线 + 假 model registry，含真 `CustomMessageComponent` 端到端的无背景 / 加粗 / 树形断言）。**verification 口径扩到后台工具（2026-11-25，纯 bug 修复）**：旧口径只认 `block.name === "bash"`，而 AGENTS.md 与工具描述都要求「预计 >1 分钟的命令走后台」⇒ **越是遵守那条规则的会话越容易被误拦**。mc-heavy 阴影会话实测两次拦截（转录 L1274 / L1339）现场都已经跑了验证，只是走的 `run_in_background`；模型被迫在回复里写「我没有声称完成…」跟一个误报的闸辞。现在：`COMMAND_TOOLS = {bash, run_in_background}` 两者同等（`verifyPattern` 对两者同样生效，所以 `strict` 口径下后台跑的测试命令也算）；另外 **`background_output` 拿到终态结果也算一次观察**（证据已在上下文里），判据是紧随其后那条 `toolResult` 的文本含 `exited` / `exit=` / `killed`（鸭子类型，不 import 后台扩展）；**只轮询到 `running` 不算**（那什么都没观察到，实测 63 次空轮询）；找不到结果消息时**算观察**（宁可漏拦不可误拦，与本闸一贯取向一致）。gate 用例 24 → 28 |
| `memory/` | **类 CC auto-memory**（补 issue #13 权重最高的一格空白：记忆 / 跨会话学习）。**与 Claude Code 共用同一份记忆**（2026-10-26 起）：默认目录就是 CC 自己的 `~/.claude/projects/<git根slug>/memory/`，两个 agent 读写同一批正文文件 ⇒ pi 记的教训 CC 能看见、CC 记的 pi 也能看见。两边都不把 `MEMORY.md` 当事实来源：索引由各自程序从正文 frontmatter 现场重建、且重建时排除 `MEMORY.md` 自身，所以索引格式差异不会互相污染（2026-12-01 起 pi 的行格式与 CC 逐字一致：`- [name](file) — desc`，无 type 段）。`PI_MEMORY_LAYOUT=pi` 退回本扩展的旧位置 `~/.pi/agent/memory/<slug>/`（只本机自用、不与 CC 共享），`PI_MEMORY_DIR` 仍覆盖「根」。**slug 的两处归一化照抄 CC 口径**（2026-10-27 对 CC 2.1.308 逐格实测）：① 结果过 `realpath`，所以软链路径（`/tmp` 与 `/private/tmp`）与直接进入落同一个目录；② `.git` 是文件时读里面的 `gitdir:`，若该 gitdir 带 `commondir`（只有 worktree 有）就回推到主仓库根 —— 主仓库与它所有 worktree（sibling / nested 都算）共用一份记忆；没有 `commondir` 的 `--separate-git-dir` 与 submodule 保持工作目录自身（CC 实测也分开）。**frontmatter 必须是合法 YAML**：`name`/`description` 由 `serializeMemoryFile` 一律双引号包裹并转义（description 里常见的 `: ` 不引就会让 CC 的真 YAML 解析器报 `mapping values are not allowed here`、静默丢掉描述），解析端也按同一套规则解引号、剥行内注释。目录布局与格式细节见下文 `memory/` 一行。**方案 C：索引由扩展机械派生，模型不手写** —— `memory_write` 写完正文后扫全部正文 frontmatter 自动重建索引（内容一致不落盘，幂等），消除 CC/Qoder 都在搏斗的「忘更新索引 → 写进去却永远召回不到」故障源；手改正文文件后下次 `before_agent_start` 自动纳入索引。注入走 `before_agent_start` 改 `systemPromptOptions.sections.memory`（纪律文本 + 索引，空库不注入）—— section 进 system message、随 transcript 重放、压缩后存活；索引只在写入时变化，字节天然稳定，**不需要 pi-memory 那套 KV 缓存快照机制**。纪律文本 = CC 三道闸（applicable/durable/legible）+ 时态判据（只存过去时观察，不存现在时仓库状态断言 —— 过去时永不过期，现在时必然腐烂）+ 读取端核实义务（记忆是快照不是地面真相，点名文件/函数/flag 的记忆行动前先核实，AGENTS.md `## Verification` 同款）+ 不存密钥。四个工具：`memory_write`（写正文+重建索引，同名=更新）、`memory_read`（读正文/列全部）、`memory_forget`（删除+索引更新）、`memory_search`（零依赖关键词检索，frontmatter 命中权重 3 / 正文 1）；全部文件读写包 `withFileMutationQueue`（工具调用并行执行）。`/memory` 命令（对标 CC 三项）：状态行 + 打开目录 + 显示索引 + 开关（per-project `.disabled` 标记）。`PI_MEMORY=off` 整体关闭，`PI_MEMORY_DIR` 覆盖记忆根（测试隔离）。**v1 刻意不做**：后台 dream 固化（留挂载点）、USER/PROJECT 双 scope（仅 per-project）、qmd 语义搜索、写入机械闸（时态/密钥靠纪律文本）。**四个工具块的展示形态**（用户 2026-09-30 定：与 bash / plan / 后台任务块同族）：都不再走 pi 默认壳（`toolSuccessBg` 底色 + 上下空行 + 平铺正文），改成 `renderShell: "self"` + 树形：标题行 `• 工具名` 顶格（圆点是结局灯：成功绿 `success`、declined 灰 `dim`、错误红 `error`；declined = `details.action` 落在 `rejected` / `blocked` / `not_found`），正文挂 2 列缩进的树（`│` 续行、`└` 末行，结构符 `dim`、正文 `text` 槽），几何与 plan 块同一张表（`•` 列 0、`│`/`└` 列 2、正文列 4 —— 对齐工具名首字母）。**工具块不打任何标记**（同后台任务块那套语言：圆点已是结局灯，记忆工具是一次同步读写、没有「还在跑」的后续，`✔`/`✘` 都是同一件事说两遍）。形态决定（结局分类 / 标题装饰 / 树前缀 / 预览截断）在纯模块 `render.ts`，上色折行在 `index.ts`；预览截断保留 pi 默认壳原有行为：非展开态裁到 10 行 + `… (N more lines, ctrl+o to expand)` 提示，展开态（ctrl+o）不裁 —— 否则 `memory_read` 读长正文或不带 name 列几十条记忆会平铺满屏；**展开态（ctrl+o）里 `memory_read` 读一条与 `memory_write` 成功写入仍走简化形态**（用户 2026-12-14 定；折叠态自 2026-12-15 起是上面的合并组）：标题 `• 工具名 (type · YYYY-MM-DD HH:MM:SS)` 把类型与时间放进右侧 muted 括号（`memory_write` 的 `modified` 写进 details）；正文头只留 `name:` + `description:`（展开态完整折行），`type` / `modified` 不再占正文行；`memory_read` 的正文、`memory_write` 的 content（与状态句）在这个详细块里完整可见，`memory_write` 的回压 lints 也在（折叠态则紧跟在组行下面）；`memory_search` 的多条命中块与列表结果各含空行，按第一个空行切头会把后面的命中整片藏起来，所以它们维持平铺截断（纯逻辑 `memoryReadHeaderLineCount` / `memoryPreviewRows` / `parseMemoryReadHeader` / `memoryReadBodyLines` / `memoryTitleMetaText` / `truncateSingleLine`）。**元信息头的字段名 `name:` / `description:`（解析时也认 `type:` / `modified:`）走 `syntaxKeyword` 槽**（用户 2026-10-17 定：与 bash 命令行选项、`/theme` 预览里的关键字同一支笔），冒号后的值仍是 `text`；判定在 `memoryMetaKeyLength`，只认头部的源行首行，所以折行的续行不会被误判、正文里以 `name:` 开头的行（讲 frontmatter 的记忆）也不受影响。**`memory_read` 列表行与 `memory_search` 命中标题行也着色**（用户 2026-12-14 定）：名字（`- <name>` / `## <name>`）走 `syntaxKeyword`、括号里的类型/日期（` (<type>, <date>)` / ` (<type>)`）走 `muted`（与工具标题括号同槽）、描述 / 摘要仍 `text`；分段在 `memoryListEntrySegments` / `memorySearchHeadingSegments`，逐段上色后再交给 `wrapTextWithAnsi`（续行会重开活动色）。**连续 `memory_read` / `memory_write` 合并组**（用户 2026-12-15 定）：折叠态把连续读 / 写单条记忆的 `memory_read` / `memory_write` 各自合成一个 `• Memory Read (N memories)` / `• Memory Write (N memories)` 块，每行一条 `1. <name>: <description>`（序号 `muted`、名字 `syntaxKeyword`、冒号 `muted`、描述 `text`），默认不折行、超宽按可见宽度截断补 `…`（只有 1 条记录的单成员组允许它折成两行，第二行超宽才截断补 `…`），不设行数上限；`memory_write` 的回压 lints 紧跟在该条下面（单行截断，折叠态仍可见），失败行的行尾退到结果首行（错误原因）；严格连续——出现任何其他工具调用（含 read / write 互插）、非空旁白、非空 Thought、user 消息或「列全部」调用就断组（空 thinking 块不断，跨 assistant 消息可连续）；单条也走组形态（`(1 memory)`）；展开态（ctrl+o）仍显示原有单条详细块（完整 description 与正文 / content）；不带 name 的列表调用保持原有列表渲染、不参与分组。分组状态与断组在 `group.ts`（`globalThis` 单例 + armed 闸 + 内容指纹重放 + 历史重建重放，成员带 kind = read/write），行分段在 `render.ts` 的 `memoryReadGroupRowSegments` / `memoryGroupCountText`。`node --test` 用例 **153**（2026-12-15）：`store.test.ts`（13 → **28**，含默认 CC 布局 / `PI_MEMORY_LAYOUT=pi` 回退 / `PI_MEMORY_DIR` 覆盖根 × 两布局 / 未知布局值回退 `cc`）/ `context.test.ts`（4 → **7**）/ `render.test.ts`（23 → **27**，结局分类 / 标题装饰四态均无标记 / 树前缀 / 几何常量 / 字段名着色段 / 列表与检索字段着色分段 / 折叠态预览预算 / 预览提示文案 / 元信息解析 / 时间格式与标题括号 / 单行截断）纯逻辑 + `lint.test.ts` 17 + `index.test.ts`（24 → **36**）走 pi 真加载器（含 issue #13 那个 promptSnippet 被剥 bug 的回归断言，以及**工具块渲染形态**：self 壳、标题四态含「无任何标记、区分只在点色」（painted 主题断言色槽）、标题右侧 muted 括号、树形正文几何、折行后 `└` 仍只在末行、预览截断 + 展开态、读一条折叠 `name` + 单行 `description`（含 `7 more lines` 计数）与展开全画、description 单行截断（折叠 / 展开）、`memory_write` 简化形态（content 收起、lints 可见、展开看全文）、search 命中块仍平铺不切头、经 pi 真组件渲染无底色无边界空行 + 「其他工具底色照旧」对照、执行中块只有标题行、元信息字段名走 syntaxKeyword 而值/正文仍 text、列表行与检索标题行的关系。设计文档 `docs/superpowers/specs/2026-09-26-pi-memory-design.md`。**溢出清单（2026-11-25，来自 mc-heavy 阴影会话的取证对比）**：那次会话模型连「会话中期自己写的五轮失败复盘被索引挤出去了」都不知道 —— 旧实现只报一个 `droppedCount`，模型知道「有 5 条没加载」却**不知道是哪 5 条**，连 `memory_read` 都发不起。修法：`buildIndex` 多返一份 `droppedEntries`（不能 `break`，剩下的条目还要收集），`buildMemoryContext` 把 WARNING 行扩成一份 **溢出清单**：每条 `- <name> — <description 截 80 字符>`，最多 `OVERFLOW_LIST_MAX = 20` 条（约 2KB），超出折成 `… +N more (use memory_search to find them)` —— **零模型成本**，模型自己判要不要取全文。 **2026-12-01：删除 LLM 召回层，读取侧完全对齐 CC 2.1.308**。反编译核实 CC 的两个召回 gate（`tengu_mill_orange` 本地索引 / `tengu_moth_copse` LLM 选择器）在本机 `~/.claude.json` 里**都是 false**，12 个 CC transcript 里 `relevant_memories` 出现 0 次 —— CC 只把 `MEMORY.md` 当普通上下文文件注入，「选哪条」交给模型自己。而 pi 的召回在 `before_agent_start` 里同步 `await` 一次选择器请求（`RECALL_TIMEOUT_MS=3000`），**该钩子跑在 user 消息上屏之前**（`_startRun` → `await _prepareRun()` → `await emitBeforeAgentStart()` → 之后才 `agent.prompt`）⇒ 真 pty 实测回车到上屏 **3066 / 3096ms**，且实测选择器 3 次全返 `{"selected_memories": []}`（纯浪费）。删掉 `recall.ts` 与 `PI_MEMORY_RECALL` 后降到 **<150ms**（全关扩展是 57–61ms）。索引装不下时靠溢出清单 + 写入侧回压收敛，与 CC 同。设计与计划见 `docs/superpowers/specs/2026-12-01-pi-memory-cc-parity-design.md` |
| `glob-tool/` | **`glob` 工具：候选集来自仓库清单，而不是目录遍历**（2026-10-26 加）。与 `grep` / `find` / `ls` 并列的第四个只读探查工具，注册名 `glob`（小写）、UI 显示 `Glob`。**两个候选引擎，默认高速档**（2026-10-26 改，用户定的目标：让 rg/fd 做底层依赖、语义不变）。`PI_GLOB_ENGINE=git` 可回退到旧的三档。

**高速档（默认）** = **索引里的一切 ∪ 磁盘上未忽略的文件 ∪ 符号链接条目**，逐项替换旧档且经 `engine.test.ts` 的 14 条等价性用例对拍（真实本仓库 400 条、`node_modules` 3.3 万条均 **0 差异**）：① **tracked 直接读 `.git/index`**（`git-index.ts` 自己解析二进制：v2/v3/v4 + 前缀压缩 + 扩展链；**不启动 git 进程** —— 实测 `git --version` 就要 47ms、`ls-files` 55ms，而解析索引 **0.12ms**）。这一半**不能让 rg 顶替**：符号链接条目、`git add -f` 强加的已跟踪但被 ignore 的文件、已 `rm` 未 `git add` 的名字、嵌套仓库的目录条目，磁盘上要么不存在要么被 ignore 藏掉；任何不认识就返回 `undefined` 并降级跑真 git（含 `link` 扩展 = split index）。② **磁盘半边用 `rg --files --hidden --no-require-git --no-ignore-parent --no-ignore-dot --glob '!.git/'`**（6ms）。三个开关各对应一个实测坑：`--no-require-git` 让**非 git 目录**也认 `.gitignore`（于是裸仓库兜底 46ms 的 `git init --bare` 整档不再需要）；**`--no-ignore-parent` 缺了就出事** —— 加了前者后 rg 会一路读祖先目录的 `.gitignore`，`~/.pi/agent/npm/.gitignore`（内容 `*`）把 3.2 万文件的查询滤成 **0 条**，而 git 只读工作树内部的；`--no-ignore-dot` 让 `.ignore`/`.rgignore` 不生效（git 也不认）。`--hidden` 会深入 `.git/`（40 条），所以 `!.git/` 是必需的。③ **符号链接另跑 `fd -H -t l --no-require-git --no-ignore-parent`**（22ms）—— rg 不列链接、`--follow` 会展开目标且遇断链报错；同一个 `--no-ignore-parent` 坑在 fd 上也踩到过（漏了它 715 个 `.bin/*` 链接全消失）。指向目录的链接由上层 `statMtime` 丢掉。**工具定位**（`bin.ts`，照 pi 的做法）：`PI_GLOB_RG` / `PI_GLOB_FD` → `<agentDir>/bin/`（pi 自己就往这一格放 rg/fd，本机 `which rg` 找不到而 `~/.pi/agent/bin/rg` 一直在）→ `PATH`；**任一步失败静默降级**到旧三档，绝不因工具缺失而报错。**旧三档（`PI_GLOB_ENGINE=git` 或高速档不可用时）**：① **`git ls-files -z --cached --others --exclude-standard`**（在 git 工作树里；本仓库 332 文件实测 53ms）—— 忽略语义**完全**由 git 承担（嵌套 `.gitignore`、`!` 否定、`.git/info/exclude`、全局 excludes），于是 `node_modules` 天然不出现、而 `.github/workflows/ci.yml` 这类**轨道点文件**照常出现；② **裸仓库兜底**（无仓库但存在 `.gitignore` 时：`git init -q --bare <tmp>` + `--git-dir=<tmp> --work-tree=<root> ls-files -o --exclude-standard`，进程内按 root 缓存，实测 82ms，父/嵌套/否定全部生效）；③ **`opendir` 走查**（git 不可用、或 `include_ignored`；BFS + 16 并发，17 万文件实测 1.7s）。**刻意不用 `fs.glob`**：实测它**无条件跳过隐藏目录内部**（通配、点通配、以及两者的组合都进不去 `.hidden_dir/`，而 `hidden: true` 必须能进），且它的 `exclude` 回调对同一个目录会**发两次**（`parentPath` 真值一次、`"."` 一次）。手写遍历慢 60%，换来点文件可控、剪枝显式、**不跟随符号链接**、逐目录可中断。**这一层不做存在性过滤**：`git ls-files --cached` 会把「已 `rm` 但没 `git add`」的文件照样列出（实测），过滤交给 `execute` 的 `statMtime`（返回 `undefined` 即丢弃；3000 文件实测 13ms，比再跑一次 `git ls-files --deleted` 求差快一个数量级）。参数：`pattern`（必填）/ `path` / `limit`（默认 **1000**，与内置 `find` 同值；2026-10-28 从 CC 的 100 改上来，见下文"默认上限"）/ `include_ignored` / `hidden` / `sort_by_mtime`。**输出侧逐项对齐 Claude Code 2.1.268 的 Glob**（2026-10-26 改，唯一保留的差异是候选集与默认排序）：**默认上限 2026-10-28 从 CC 的 100 提到 1000**（与内置 `find` 同值）—— 理由不是「CC 说 100」，而是 pi 同时摆着默认 1000 的 `find`：本仓库 `**` + `/*.ts` 有 244 个匹配时，glob 只回 100 个 + 一句「还有 144 个没列」，就成了模型看得见的能力差，实测两天里两次 `limit=200` 手动补救。字节上限（50KB）仍在，真写不下时它先拦。路径基准是 **cwd**（`path: "sub"` 回 `sub/a.ts`，搜索根在 cwd 之外退回绝对路径 —— 与 CC 的 `Aat` 同规则）；默认上限 **1000** 条并紧贴最后一行输出 CC 格式的 `(Showing 1000 of 1042 matching files; 42 more are not listed. Narrow the pattern or path to see the rest.)`（数不出总数时用它的第二种措辞），`limit` 可显式放宽；空结果是 `No files found`；路径错是 `Directory does not exist: <原样入参>` / `Path is not a directory: <原样入参>`；`details` 多带一个截断前总数（CC 的 `totalMatches`）。pi 独有的 50KB 字节上限与「跳过含换行路径」仍按内置 `find` 的 `[Truncated: …]` 形状另起一段空行跟在后面。**默认排序是路径序**（同一查询逐字节可复现），`sort_by_mtime: true` 才是按 mtime —— 注意方向与 CC 相反（CC 的 `rg --sort=modified` 是**最旧在前**，这里是**最新在前**，沿内置 `find` 的语义）。`pattern` 规则（`match.ts`）：不含 `/` 隐式递归（`*.ts` ≡ `**` + `/` + `*.ts`）、`./*.ts` 只搜根层、尾斜杠补 `**`、`\` 归一成 `/`；`**` 特判避免变成 `**` + `/` + `**`。匹配走 **Node 内置 `path.matchesGlob`**（支持 `**` / `{a,b}` / `[a-c]` / `[!a]` / `?`），**不引入 `minimatch`** —— 直接 require 会拿到与 pi 自己不同的实例。`path.matchesGlob` 把「段首 `.`」当特殊字符，所以匹配前两侧都做**段首点脱敏**（`.` → `\x01`，`unhide`）—— 这是「轨道点文件不受 `hidden` 门控」的实现方式；`hidden` 只影响走查档（那里是 shell 语义）。接进 `explored-group`：`classify.ts` 归 `kind: "list"`、`phrases.ts` 出 `Glob <pattern> in <root>`、`render.ts` 的 `nativeVerbFor` 给 `Glob`（原生调用加粗）、`index.ts` 的 `NATIVE_TOOLS` 白名单补 `glob`（否则每次 glob 都会切断前一组）。**`glob-tool/index.ts` 自己注册工具，`explored-group/index.ts` 不要重复注册** —— 同名重复会让 pi 报 `Tool "glob" conflicts with …`。零 npm 依赖；七份 `node --test`（`match` / `ignore` / `candidates` / `render` / `execute` / `git-index` / `engine`，共 99 例）。**实测收益**（端到端 `glob({pattern:"**/*.ts"})`，本仓库）：**108ms → 34ms**（约 3×）；单文件查询 99ms → 29ms；候选枚举 3.3 万文件目录 291ms → 117ms。`hidden` 的旧语义原样保留（**只**作用于走查档；git 档与高速档都不过滤点路径 —— 高速档复刻的是「没有仓库**且**没有 `.gitignore`」这个旧档落到走查的条件）。 |
| `pi-tui-image-fix/` | **修 pi regular 模式下「每张内联图闪一次屏」**（2026-10-24 加，用户报的 bug：读图 / 显图的对话里界面时不时跳到前面某个位置又立刻回到底部）。根因在 pi 自己的渲染器：`TuiMainScreen.doRender()` 的 kitty 图片预清理守卫，只要图片块有一部分落在视口底边之外就走 `fullRender(true)`，写 `ESC[2J ESC[H ESC[3J` —— **清屏 + 抹掉整个 scrollback** + 从 buffer 第一行整份重画；而新图永远追加在 buffer 末尾 ⇒ transcript 一超过一屏就**每张图必然触发**（实测 10 张 800×600 真 PNG：10 次 wipe、累计重写 23.59 MB；`showImages:false` 或 fullscreen 都是 0）。上游已知（earendil-works/pi #6050、#7304；PR #8727 明确把「跨视口的 kitty 图」留作 full redraw），1.4.0 未修。**修法**：不取消预清理（终端语义不变），只把「跨界」这一种情况的前置动作换成**滚动让位** —— 先 `ESC[999B` 移到末行，再写 `deficit` 个 `CRLF` 真滚动，然后 `ESC[R-1A` 回到图片起始行，索引空间同步平移 `prevViewportTop` / `viewportTop`，之后原预清理照旧执行；滚完图片正好落在屏幕底部 R 行。两个边界保持原样：图片比屏幕还高、图片起点在视口之上 ⇒ 仍 fullRender（实测 R=44 仍回退）。**为什么是改 bundle 而不是扩展**：`read` 的图片由 pi 自己的 `Image` 组件绘制，`ToolRenderContext.showImages` 只读，扩展层没有任何接缝。**自愈语义（回答「pi update 之后要不要重跑」）**：`pi update --self` 换掉整个 `dist/bundle/chunks/`，但本扩展**每次启动**都检查一次 —— 缺补丁就补（notify 一行）、已打过静默、锚点找不到（上游改了这段代码或已自己修好）就**什么都不做**只记日志；所以升级后**不用手动重跑**，下一次启动自动补回（代价：升级后那一会话仍用旧代码）。定位走 `process.argv[1]`（正在跑的 `dist/bundle/cli.js`）+ 在 `chunks/*.js` 里**按内容找**（chunk 名带哈希、跨版本会变；`@earendil-works/pi-tui/dist/` 那份是另一个模块实例，改它无效）。写入走「临时文件 + `node --check` + rename」，沙箱里 rename 被拒（AGENTS.md 的「rename 即 unlink」）时回退原地覆写；备份是**被改 chunk 旁边的 `<chunk>.imagefix.bak`**（只写第一次）。备份为何跟着 chunk 走而不是放全局单文件：chunk 名带内容哈希、pi 一升级就换名（实测 1.4.0 `chunk-BSS6T6KQ.js` → 1.5.0 `chunk-4EYXVSA5.js`，字节数与相对 import 全变），而全局备份跨版本存活 ⇒ 升级后它装的是上一个版本的字节：`--restore` 会把 1.4.0 的 chunk 写进 1.5.0 安装（相对 import 指向已不存在的 chunk ⇒ 整个 TUI 加载失败），回归测试拿它当「上游原始字节」也同样错（2026-11-03 实测：两个真实安装用例 `ERR_MODULE_NOT_FOUND chunk-BSS6T6KQ.js`）。放 chunk 旁边就天然版本绑定：升级后新目录没备份 ⇒ `applyPatch` 从新 chunk 重新备份；`restorePatch` 另有一道闸 —— 备份必须能被 `rewrite` 改写（含原始锚点），否则报 `backup-mismatch` 拒写。**已打补丁但旁边没备份**（升级前打的那份、或升级后由扩展自愈重新打的那份）是最常见的形状，`restorePatch` 这时退回 `unrewrite`（`rewrite` 的逆运算，从当前补丁态还原上游字节，只依赖当前 chunk 自己、任何版本都成立，实测 1.5.0 chunk 往返一致）—— 只认备份文件会让 `--restore` 在这种形状下直接失效。测试取原始字节同样走 `unrewrite`，不碰任何备份文件。`PI_TUI_IMAGEFIX=off` 全关；`node cli.ts --status \| --apply \| --restore` 手动查 / 打 / 回滚（`--restore` 后注意下次启动会被自动打回来，要永久停用就设那个 env）。 |
| `working-indicator/` | 语义化工作标签（`Tools Calling` / `Editing` / `Writing` / `Reading` / `Thinking`，否则 `Working`）+ 每秒回合计时 + 幻彩 spinner + 长提示词自动摘要 + **标签扫光**（用户 2026-10-28 定：一道有渐变的黑影每 2s 从左到右快速划过整个状态词，像有个东西飞过去遮住了光；范围是 `Working` / `Reading` / `Tools Calling` —— `Thinking` / `Editing` / `Writing` **不扫**（`Tools Calling` 于 2026-12-05 由用户纳入，与 `Working` 同一道暗影；同时按用户要求**删掉**了原来「bash 执行超 1s 后行尾闪一颗 `●`」的整套指示 —— 登记簿 / 门槛 / 500ms 亮灭节拍 / 拼在左段末尾的 2 列全部移除，纯模块 `bash-spinner.ts` 与其用例保留但已无引用），压暗方式是**字色混向黑**而非 SGR faint / muted 槽；排除名单从 `TOOL_LABELS` 派生，改文案不会让它暗暗失效）。扫光的速度**与单词长度无关**（默认 20 列/秒，两秒一趟 ⇒ 一趟能走 40 列；`Working` 约 0.65s 飞过后剩下时间词上无影子；纯模块 `label-shadow.ts`，15 条用例）；**位置只由回合时钟决定**（`shadowColumnAt`），所以扫到一半切状态时影子在**原位置**继续往右扫 —— 若新标签比当前位置还短（影子已飞到它后面）则这一帧不画、等两秒间隔到点再从左边重来，不会瞬移回句首；定时器是**自排程的一次性 setTimeout**而不是 50ms interval，无影子那段一帧都不发，流式期间按「到点时刻差 < 5ms 就当同一帧」去重；影子不在词上时走 `plain(label)` 单条路径（否则 `refresh()` 的字符串去重会失效、变成每秒几十次无用重绘）。开关 `PI_LABEL_SHADOW=off`，旋钮 `_PERIOD_MS` / `_SPEED` / `_BAND` / `_STRENGTH`。**延续短语的摘要延续**（用户 2026-10-07 定）：`继续` / `好的` / `ok` / `go ahead` 这类输入本身没有任务语义，那一格只显示短语等于没显示 —— 命中词表时**绕过宽度触发线**，带上「上一任务」（上一回合的摘要优先，没有则退回 `sessionManager.getBranch()` 里上一条 user 消息；两者都没有就退回现状、不发请求）让模型**融合成一句**（如 `继续优化提示词摘要的延续性`），语言跟随上一任务而不是短语。判定按**词表不按长度**（`summary-continuation.ts`，取向是宁漏不误：漏判退回现状，误判会把独立指令写成上一轮的延续）—— 本机语料实测（435 会话 / 1309 条 user 消息）短消息占 37% 但真正的延续短语只占 ~4.6%，而 `commit and push`（出现 144 次）、`推送`、`hi` 都是**短但独立**的指令，按长度阈值必误伤。归一后按标点切段（**不按空格切**，否则 `go ahead` / `keep going` 会被打散），每段查 `CONTINUE_WORDS ∪ ACK_WORDS`，多段还要求至少一段在 CONTINUE 里（`明白，继续` 命中、`好的，收到` 不命中）；前缀填充词（`那就` / `那么` / `就` …）只在直接查表失败后剥一次、且剥完至少剩 2 个码点（否则 `就是` 剥成 `是` 就误命中了）。上一回合摘要在 `agent_settled` 留存（被打断的回合也留：ESC 之后敲 `继续` 续的就是那件事；本回合没算成就沿用更早那次，延续链不因一次失败断掉），`session_shutdown` 清掉（换会话没有延续性）。真模型实测三个语言跟随场景均正确（英文短语+中文任务→中文、中文短语+英文任务→英文、多段组合→中文）。`PI_WORKING_SUMMARY_CONTINUATION=off` 关闭这条路径（依赖 LLM 摘要，`PI_WORKING_SUMMARY_LLM=off` 时自然也不存在）。**watchdog 提示**：pi-subagents 的 watchdog（**2026-10-21 已关**，见 watchdog 一节）在改过仓库的回合的 `agent_end` 里跑一次独立审查模型（实测 7~17s），而 pi 要等所有 `agent_end` handler 跑完才清 spinner —— 那段时间 spinner 一直转却没解释。本扩展在 `agent_end` 后起一个一次性定时器（`PI_WORKING_INDICATOR_WATCHDOG_DELAY_MS`，默认 2s），到点还没 settle 就把文案切成 `Subagent watchdog reviewing`（用户指定，英文，不带时长/token）；`agent_settled` / `agent_before_settle` / `session_before_compact` / `agent_start` / `session_shutdown` 任一到就复位 —— 后两个是为了不把自动压缩与 verify-loop 的 `/goal` 评估（都发生在应用层 agent_end 之后、settled 之前）误标成 watchdog。正常回合 settled 是毫秒级，2s 阈值不误报。`PI_WORKING_INDICATOR_WATCHDOG=off` 关闭。**回合结束符**（用户 2026-10-07 定，2026-10-26 改落点）：回合跑完（`agent_settled`，仅 `outcome === "completed"`，ESC / 报错不写）留一行 `✻ Churned for 3m 37s · done 11:52 PM` —— 十个词（`Churned` / `Spun` / `Thrashed` / `Grinding` / `Chugging` / `Ping-ponging` / `Looping` / `Fizzling` / `Flickering` / `Stalled`）每回合随机一个、时长复用 spinner 读秒的 `formatDuration`（`agent_start`→`agent_settled` 墙钟）、时刻 `en-US` 12 小时制、整行 `dim`（同 recap 的 `Recap:` 标签）—— 纯逻辑在 `turn-marker.ts`。**落点是会话条目，不是 widget**（用户 2026-10-26 定，替换 10-07 的 widget 方案）：`pi.appendEntry("turn-end", { text })` 写进会话日志 + `pi.registerEntryRenderer` 画出单行（渲染器只读 `entry.data.text`，形状不对返回 `undefined` 而不是抛）。widget 那条路的病根是它占编辑器上方那一格，`agent_start` 必须清掉才能让位给新 spinner ⇒ **用户敲下一句，上一回合的结束符就消失**；会话条目活在 chat 流里，往上滚仍在、`/resume` 重开也仍在（实测存盘 + 重开后条目与渲染都正常）。`type: "custom"` 的条目**不进模型上下文**（`convertToLlm` 直接丢弃）⇒ 零 token 成本，也不再需要 widget 那套「行尾补空行」间隔补偿（`CustomEntryComponent` 自带前导空行）。无 UI（`pi -p` / json / rpc）不写（屏幕装饰，写了只是垃圾条目）。`PI_TURN_MARKER=off` 关闭（同时不注册渲染器）。**还有子代理在跑时不写**（用户 2026-10-08 定）：异步子代理脱离回合（`subagent({ async: true })` 发出去主回合就结束、它还在后台跑），那行 `· done 8:04 AM` 会恰好贴在 pi-subagents 的 `async subagent · background` 块下面断言「这轮做完了」，而那一刻并没有 —— 判据复用 `recap/subagents.ts` 的 `hasActiveSubagentWork`（pi-subagents 进程内 RPC 的 `fleet.totalActive`，前台 / 异步 / 排队都算，`verify-loop` 同款写法），探到有活就不写（子代理唤醒的那一轮结束时再写）；探不到答案（没装 pi-subagents / 协议不认识 / 超时，`PI_TURN_MARKER_PROBE_TIMEOUT_MS` 默认 300ms）**fail-open 照常写**，与 recap 同口径 —— pi 的事件总线只暴露 `emit`/`on`/`clear`（无 `listenerCount`），探不到对端时只能等满一次超时。探测在 `completed` 判断之后，被打断 / 报错的回合一次不问；**后台任务同样算在内**（2026-12-15 修）：`background-tasks/probe.ts` 的 `hasActiveBackgroundWork` 走 `background-tasks:rpc:v1:request` 的 `status` 探测（有 running 任务 / 待投递终态通知 / `finishTask` 未收尾任一为真），与子代理探测并行、同样 fail-open，后台任务唤醒的那一轮收尾时再写 |：异步子代理脱离回合（`subagent({ async: true })` 发出去主回合就结束、它还在后台跑），那行 `· done 8:04 AM` 会恰好贴在 pi-subagents 的 `async subagent · background` 块下面断言「这轮做完了」，而那一刻并没有 —— 判据复用 `recap/subagents.ts` 的 `hasActiveSubagentWork`（pi-subagents 进程内 RPC 的 `fleet.totalActive`，前台 / 异步 / 排队都算，`verify-loop` 同款写法），探到有活就不画（子代理唤醒的那一轮结束时再画）；探不到答案（没装 pi-subagents / 协议不认识 / 超时，`PI_TURN_MARKER_PROBE_TIMEOUT_MS` 默认 300ms）**fail-open 照常画**，与 recap 同口径 —— pi 的事件总线只暴露 `emit`/`on`/`clear`（无 `listenerCount`），探不到对端时只能等满一次超时。探测在 `completed` 判断之后，被打断 / 报错的回合一次不问；**后台任务同样算在内**（2026-12-15 修）：`background-tasks/probe.ts` 的 `hasActiveBackgroundWork` 走 `background-tasks:rpc:v1:request` 的 `status` 探测（有 running 任务 / 待投递终态通知 / `finishTask` 未收尾任一为真），与子代理探测并行、同样 fail-open，后台任务唤醒的那一轮收尾时再画 |
| `background-tasks/` | **最简版 `run_in_background`**（补 pi 0.87.1 的后台执行原语空白：`run_in_background` 在全部 dist 里 0 命中，`ExecOptions` 只有 signal / timeout / cwd，长任务只能前台阻塞到超时）。工具面对齐 CC 三件套：`run_in_background`（= Bash 的 `run_in_background: true`）/ `background_output`（= `BashOutput`，默认增量读，offset 是累计字符绝对值）/ `background_kill`（= `KillShell`），外加 `/background` 命令（= CC 的 `/bashes`：列表 / `<id>` 详情+日志尾部 / `kill <id>`）。**完成即唤醒**：任务进终态时注入一条 `<background-task-notification>` 并 `triggerTurn` 起一轮模型跟进（空闲直接起新一轮，流式中 `deliverAs:"followUp"` 排到本轮结束），所以工具描述里明写「不要 sleep / 不要轮询等它」。**任务随 pi 会话生死**：`session_shutdown` 里 `killAll()`（幂等）；spawn 用 `detached:true` 只为让命令当自己进程组组长，好让 `kill(-pid)` 整组带走（`npm test` 的 worker、管道各段），**不 unref**，因此不需要跨重启恢复逻辑。代价两条已记录：pi 被 SIGKILL 时没机会跑 shutdown，以及 `/reload` 会结束在跑的任务。会话替换（`/clear`、`/new`、`/resume`）也发 `session_shutdown` 但扩展实例不死，所以 `session_start` 一到就把 `disposed` 复位（否则新会话里的任务永远唤醒不了模型），并用 registry 身份闸挡住旧会话被 killAll 的任务的迟到 exit 注入新会话。**后台命令不经过前台 bash 的 seatbelt 删除边界**（扩展直接 spawn，语义等同用户自己 `cmd &`），工具描述与 `/background` 输出里都印了这句提示。输出双写：内存环形缓冲（256KB，超限丢最旧块并如实报 `droppedBefore`）+ 日志文件 `<agentDir>/bg-tasks/<sessionId>/<id>.log`（完整，不受环形上限影响；文件同步 touch 出来，因为工具结果当场就把路径交给了模型）。stdout / stderr 合并成一条流（等价 `2>&1`）。`registry.ts` 是纯逻辑（spawn / now / 上限 / 宽限期全可注入），`index.ts` 只接线。**worktree 隔离**（用户 2026-09-30 定，对齐 CC 的 `isolation: "worktree"`）：默认**每个后台任务在仓库的一份独立 git worktree 里跑** —— 多个并发任务不再共享同一份工作区（起因是 mc-heavy 那次实测：`bg_4` 的 A/B 脚本改写 `minecart-config.js` 时，`bg_3` 声称在测「基线」却读到了处理组的代码，基线数据静默作废；限流解决不了它，因为 8 个并发全在阈值以下而 `cargo test`/`npm install` 这类安全并行反会被误伤）。三个实现选择：**基线是 HEAD**（未提交改动不带进去，起点干净正是「有没有改动」判定可靠的前提；代价是先在前台改完文件再起后台测试会测到旧代码 —— 要验证当前工作区必须 `worktree: false`）、**被 ignore 的 `node_modules` symlink 主仓库那一份**（不链任务根本跑不起来；已被 `lstat` 挡掉链中链）、**worktree 落在 `$TMPDIR`**（`fs.mkdtempSync(os.tmpdir()+"/pi-bg-")`，在 seatbelt 可删边界内所以 `git worktree remove` 不会被拦，且保留态不污染仓库树）。建用 `git worktree add --detach <dir> HEAD`（`--detach` 而非 CC 的 `-B`：不动 `git branch` 列表）。**清理三态照抄 CC**（`worktree.ts` 的 `cleanupWorktree`）：无改动 → `git worktree remove --force` + `prune`，**完全无痕**；有未提交改动或新 commit → **保留**并把路径（有新 commit 还带一个 `pi/bg_<id>-<时间戳>` 分支，否则 detached commit 会被 gc 丢掉）写进终态通知；删除失败 → 保留 + 原始报错（fail-safe）。**通知前先清完**（`finishTask` 里 `await cleanupWorktree` 再 `sendMessage`）：通知是 `triggerTurn` 的，反过来会把「worktree 还在不在」变成竞态；清理**不**受 `disposed` 闸门约束（`session_shutdown` 的 `killAll` 是泄漏最多的一条路，必须照清）。建/删都走 `serializeGit` 进程内队列（只排这几毫秒的元数据操作，任务本身仍并行）。不在 git 仓库 / 建失败 → **静默降级**为不隔离在原 cwd 跑，只把事实告诉模型（`未隔离（不在 git 仓库里）`）—— 隔离是增强不是前提。**有一处实测坑必须记住**：`.gitignore` 的 `node_modules/` 只匹配**目录**，而链进去的是**符号链接**，git 把它当未跟踪文件（`?? node_modules`），不排除的话每个任务都会被判成「有改动」、无改动就删的那一态永远走不到 —— `detectChanges` 因此用 pathspec 排除（`git status --porcelain -- . ':(exclude)node_modules'`），且传进去的必须是**相对路径**（`path.relative` 会把相对项当成相对进程 cwd 的路径、算出爬出 worktree 的 `../..` 然后被过滤掉，实测踩到过）。开关 `PI_BACKGROUND_TASKS_WORKTREE=off` 整体关闭。已知限制：每次调用多 ~100–300ms（`git worktree add` + symlink + 一次 status）；任务往 `node_modules/` 里写（`npm install`、工具缓存）会落到主仓库那份，隔离不完整；`$TMPDIR` 的保留态可能被系统清理；worktree 元数据仍写在主仓库 `.git/worktrees/`（`git worktree add` 机制，删路径时一并 prune），而**当仓库不在沙箱可删边界内时连 `git worktree add` 都会被内核拦下**（`.git/worktrees/<name>/HEAD.lock` 的 unlink）—— mc-heavy 实测如此，报错会如实返回、任务降级为不隔离。**连续 `run_in_background` 折叠成一整块**（用户 2026-12-13 定）：一次起 5 个任务时，屏幕上原来是 5 个几乎一样的块，每个都带自己的「已启动 / 命令 / 日志」三行，而且**每块都把整张总览表再贴一遍**（第 N 块里前 N-1 行是重复的）。现在连续的调用折成一块 —— 标题 `• Run in background (5 tasks)`、正文压成一行 `All 5 tasks in the background.`（用户 2026-12-13 第二轮：三行「已启动 / 命令 / 日志」在连着起时几乎一模一样，命令一长还折成三四行，真正新增的信息只有下面那张表；单块时标题与三行正文都与改这条之前**逐字节相同**，展开态 ctrl+o 也不压），表格照旧。**画的是「最新已有结果」的那一块，不是最后一块**（2026-12-13 用户实测报回后改）：后者要等最后一个工具也返回结果才显示正文，五个任务在跑的那整段里区里只剩一行标题、下方空白，全部启动后才一次性跳出完整表格；前者在第一个结果到达时就有正文 + 表，之后每回来一个就**接力**一次（前一块被顶替成 0 行），表格行数随之一行一行长起来。只留一块之所以不丢信息：那一块的结果本来就带着**完整快照**（`execute` 写进 `details.tasks` 的是整张注册表），所以其余块返回 0 行即可，模块只搬顺序与「谁有结果了」、不搬内容。断组规则与 `explored-group` 同源：非空 thinking、user 消息、任何**其它**工具调用都会封口；换 assistant 消息不断（实测模型常分两条消息起任务）。**旁白文本不断组**（用户 2026-12-13 定：只在被 Think / Tools call / Explored 隔断时才不折叠，旁白不在那个列表里 —— 它是模型对紧跟其后那个任务的解释，不是一个事件；实测它同时也是空操作，全库 169 个会话里「两个 `run_in_background` 之间只隔着旁白」一例都没有）。实现分两层：`group.ts` 是纯状态 + 断组（`globalThis` 单例 + armed 闸，理由同 `explored-group/registry.ts` —— 折叠靠「按 toolCallId 查表 → 投 0 行」，而表跨会话存活，不加闸的渲染测试会撞 id 静默变 0 行；`message_start` / `message_update` / `message_end` 按**内容指纹**去重重放，`session_start` 时从 `buildContextEntries()` 重放历史补断组，因为 pi 重建历史时不发 `message_*`），`index.ts` 只接线（`config.grouped` → `registerWithInvalidate` / `markResultArrived` / `shouldCollapseGroupedBlock`；新成员加入、以及某个成员的结果到达时，都叫醒同组其它成员重判「谁是画区那块」—— pi 只在收到 `invalidate()` 时重画，而新成员登记、结果到达本身只重画自己那一块）。`run_in_background` / `background_output` / `background_kill` 都参与折叠（2026-12-15 定），标题分别带 ` (N tasks)` / ` (N outputs)` / ` (N kills)`，三种工具各自成组、不混在一起；只有 `bg_wait`（pi-subagents 的）不参与。**后台工作探测**（2026-12-15 加）：应答 `working-indicator` 的进程内事件总线 RPC（`background-tasks:rpc:v1:request` / `reply:<id>`，协议在 `probe.ts`），按「有 running 任务 / `pendingNotices` 非空 / `finishTask` 未收尾（`finishingTasks > 0`）」回 `data.pending`；`PI_BACKGROUND_TASKS=off` 时也注册并恒回 false（免得回合结束符白等一次探测超时）。
**工具块与终态通知的展示形态**（用户 2026-09-30 定：参照 plan 工具调用块）：三个工具（`run_in_background` / `background_output` / `background_kill`）与终态通知都不再走 pi 默认壳（`toolSuccessBg` 底色 + 上下空行 + 平铺正文），改成 `renderShell: "self"` + 树形：标题行 `• 工具名` 顶格（圆点是结局灯：成功绿 `success`、declined 灰 `dim`、错误红 `error`），正文挂 2 列缩进的树（`│` 续行、`└` 末行，结构符 `dim`、正文**结果正文色**（`bashOutput`，主题没定义时退回 `toolOutput` —— 与 bash 工具调用后的输出同色，用户 2026-10-06 定；改成这条之前是 `text` 槽 = fg））。**工具块不打任何标记**（用户 2026-09-30 分两轮定：先去掉成功的 `✔`，再去掉失败的 `✘`）：对号在这套界面语言里的意思是「任务跑完了」，而 `run_in_background` 成功恰恰意味着任务**才刚开始**、还在后台跑，打对号会被读成「已经结束」并与终态通知的 ✔ 撞车；叉号对工具块也是多余的 —— 圆点颜色已经是结局灯，再叠一个叉是同一件事说两遗，而且 `background_kill` 这类调用里「没办成」（找不到任务 / 已终态）是模型自己下一步就能纠正的普通分支、不是需要警示的故障，正文里已经写了原因。代价（已接受）：declined 与 pending 的圆点同为 `dim`，标题行上不可区分 —— 但 pending 没有正文（结果未到）、declined 有，屏幕上仍分得开。正文颜色取**第一个主题里真实存在的槽**（`BODY_TEXT_SLOTS` = `bashOutput` → `toolOutput`）：官方皮肤没有 `bashOutput` 这个扩展 token，`theme.fg()` 会抛 `Unknown theme color`，所以 `pickBodySlot` 真调一次探测、失败即回退 `toolOutput`（那些皮肤下 bash 输出本色也是它，两边自动同色）；两份 renderer（工具块 + 通知）共用，填缓存时每 width 探测一次。终态通知从旧的 `✓ 后台任务 bg_1 结束:`（前缀对号 + `customMessageBg` 底色 + 上下空行）改成 `• Background task bg_1 finished ✔`（圆点顶格、**对号移行末**、无底色无下空行；标题 2026-10-17 改英文 —— 与 dock 的 `running` / 表头同一种语言，动词取中性的 `finished` 而非带成功暗示的 `completed`/`done`，因为 `✔` 断言的是「结束」不是「成功」；正文那几行仍是中文通知原文）—— 通知与工具块不同，**保留标记**：它是会话里唯一一条「任务结局」的权威陈述，而且模型会因为它被叫醒开新一轮；且**只要结束就是 `✔`**（用户 2026-09-30 第三轮定）：`✔` 断言的是「结束」而非「成功」，exit 0、被 kill、非 0 退出都打 `✔`，成败由**圆点颜色**（结局灯：exit 0 绿、killed / 非 0 / 形状认不出 红）与正文措辞（`已成功结束` / `已失败结束（exit=1）`）表达，而不是靠把对号换成叉号 —— 这个二值点色判定与改形前的 `failed` 判定同语义。**`bg_wait` 也走同一棵树**（用户 2026-10-18 定）：它由 pi-subagents 注册（本扩展没有它的定义，也改不了它的 execute），所以走 `pi.registerToolRenderer` 这个**只换渲染、不动工具**的钩子（与 `mcp-tree` 同一条路）—— 名字是 `bg_wait` 就返回同一套 self 壳渲染器，其余工具原样交给 `next()`。原先的默认壳（`toolSuccessBg` 底色 + 上下各一行空行 + `bg_wait id="…" timeoutMs=…` 标题）因此消失，标题只剩 `• Background wait`、正文挂同一棵树；结局分类用 `classifyBgWaitOutcome`（它的 `details` 没有 `ok`，按 `completions` 判：等到结果绿、没等到 / 时间窗到了灰、出错红）。形态决定（结局分类 / 标题装饰 / 树前缀 / 预览截断）在纯模块 `render.ts`（与 `plan-mode/render.ts` 同形；标题装饰分 `bgToolTitleParts`（工具块，只回点色槽）与 `bgNotificationTitleParts`（终态通知，点 + 行末标记同色）两个函数，后者复用前者取点色），上色折行在 `index.ts`。预览截断保留 pi 默认壳原有的行为：非展开态裁到 10 行 + `… (N more lines, ctrl+o to expand)` 提示，展开态（ctrl+o）不裁 —— 否则 `background_output` 一次 30000 字符的返回会平铺满屏。**日志路径行永不折行**（用户 2026-10-28 定）：`Log: <很长路径>` / 终态通知里的 `Full log: <很长路径>` 一旦折行会把树切成 `/…/bg_2.l` + 孤零零的 `og`（内容是给人复制去用的），所以放不下时由 `render.ts` 的 `fitLogLine` 把路径前段换成 `…`、只留装得下的尾部，并**去掉标签后的空格**（`Log:…agent/bg-tasks/<session>/bg_2.log`）给路径多留一列；放得下时一个字都不动，非日志行（没有 `Log: ` / `Full log: ` 前缀）绝不碰。宽度由 `index.ts` 注入 `piTui.visibleWidth`（`render.ts` 不 import pi-tui），尾部按码点二分。**statusline 底部的任务 dock**：有任务在跑（或刚进终态）时 footer 最底部多一行 `⚙ bg_1 running 12s · npm run test --silent…` —— 文案与配色在纯模块 `status.ts`（图标 dim / id accent / 状态词按结局着色：running → warning、exit 0 → success、非 0 与 killed → error / 时长 muted / 命令 dim），`index.ts` 只负责发布与节拍：一个 1s 的 `setInterval`（`unref`）重算并 `ctx.ui.setStatus("background-tasks", …)`，没东西可显示时自己停表并清键；永远只显示一行（最新启动的 running 任务优先，没 running 时取驻留窗口内最新的终态任务，同类其余折叠成 `(+N)`），终态行驻留 `TERMINAL_LINGER_MS`（10s）后消失；**`(+N)` 刻意放在命令之前**（超宽时只有行尾命令被截，计数正是多任务时唯一的信息，不能跟着没）；弹窗期间（`ui_prompt_start` → `ui_prompt_end`）**一次都不发布** —— 不只是停掉秒级 tick，连事件驱动的那一下（任务恰好在弹窗里结束时的终态回调）也跳过：pi 主屏渲染每次把视口钉在底部，一次重绘同样会把用户手动上翻的 scrollback 拽回去（与 working-indicator 冻结重绘同一条理由）。弹窗一关，`ui_prompt_end` 按**当前真实状态**重算，所以什么都不丢（时长也是重算的，不会停在旧值）。196 个 `node --test` 用例（2026-11-25 后 **210**）：`registry.test.ts`（16 → **22**，假子进程驱动完整状态机；假 pid 取在系统上限之上，组杀路径永远不会误伤真进程）+ `worktree.test.ts`（17，**真 git fixture**：tmpdir 里 `git init` + 一次 commit + 被 ignore 的 `node_modules`；建/路径/runCwd、未提交改动不带进去、symlink 与 pathspec 排除（含“不排除时 git 确实会把它当未跟踪”的反证）、未 ignore 的目录不链、非 git/空仓库降级、三态各一例、detached commit 挂分支、幂等、`serializeGit` 串行与失败不毒化、realpath 归一）+ `status.test.ts`（18，dock 行的四种结局形态 / 任务选取 / 驻留边界 / 命令粗截 / 色槽 / `(+N)` 截断回归，外加「恒为单行」的 2 例）+ `group.test.ts`（**38**，折叠分组的纯状态：armed 闸 / 只留一块 / 画区归属（最新已有结果）/ 断组四条 / 内容指纹去重 / 历史重放 / 一行汇总文案）+ `render.test.ts`（32，结局分类 / 两套标题装饰（工具块四态均无标记 vs 通知恒 ✔、失败时点与 ✔ 同红）/ 树前缀（含 `closeLast=false` 时全行 `│`）/ 几何常量 / **正文色槽优先级** / 预览提示文案 / 日志行缩略 `fitLogLine` 六例（非日志行不动、放得下不动、超长留尾部、`Full log:` 同款、极窄退化 `Log:…`、按注入宽度而非字符数））+ `table.test.ts`（37，总览表：列宽分配与整表宽度恒定 / 命令截断与换行压平 / 最旧在上 / 5 行上限与折叠行（**折叠行是普通表格行**：文案进 `command` 格、其余三列填 `-`、四根竖线一根不少，2026-10-17 定）/ 太窄整表不画（含 command 下限的边界一列之差）/ 状态词四态 / CJK 宽度 / `clampText` 边界 / **焦点行 12 例**（`selectTableTasks` 的行集：无 `focusId` 全列、有则只留 running + 焦点、刚结束的排最后、同刻按 id 兜底；渲染侧：新建任务时只有它带 →、已有在跑时多一条分隔线、结束任务时在跑的在上 + 刚结束的带 → 在下 + 其它终态不显示、全部已结束时只剩一行、焦点 id 不在快照时不留 gutter、各行 id 左边缘对齐、**表头 `id` 与任务行的 id 同列**、焦点行不被 5 行上限挤掉且折叠行照旧报数、各行仍严格等宽））+ `index.test.ts`（68 → **81**，走 pi 真加载器 + **真 spawn**：完成通知、增量读不重复、组杀连孙进程一起带走、shutdown 不留孤儿进程、`/background` 详情不推进模型的增量 offset、会话替换后 disposed 复位、旧 registry 迟到终态不注入新会话、**工具块与终态通知的渲染形态 21 例**（self 壳、标题四态含「工具块无任何标记、区分只在点色」、树形正文、预览截断 + 展开态、**长日志路径缩略成一行**（`Log:` 与 `Full log:` 各一例，树不多出一行 `og`）、无底色、通知「只要结束就是 ✔」与失败点色、色槽、bg_wait 接管（self 壳 + 树 + 点色 + 真组件无底色）），**总览表 13 例**（首行 `└ ` + 正文全 `│`、列 4 对齐、只有 run_in_background 带、展开态不重复贴表且 5 行上限、`details.tasks` 快照形状与不含 logPath/worktree、窄终端整表不画且树恢复闭合、色槽、边框走皮肤 `vars.bashOutput` 真转义、**焦点 4 例**：建任务时只列在跑的且只它带 →、终态通知里刚结束的带 → 而其它终态不显示、旧快照（无 `focusId`）仍全列不标记、`execute` 把 `focusId` 写进快照且 `tasks` 仍是完整列表），以及 **折叠 9 例**（连续起 3 个只剩一块画且标题带 `(3 tasks)`、单个任务也用合并形态（标题 `(1 tasks)`、正文 `All 1 tasks in the background.`、表一行，用户 2026-12-15 定）、无快照的旧单块退回三行、旁白/Thinking/其它工具断组后各画各的、`background_output` 永不折叠、`/resume` 从会话记录重建分组、**结果逐块接力**（每回来一个就显示它的正文、且同时只有一个块的正文，绝不出现「只有标题、下方空白」的帧）、被顶替/接管的 invalidate 往返），以及 dock 的 10 个：启动即发布、秒级 tick 推进时长、终态驻留后自动清键且停表、弹窗冻结/恢复、**弹窗期间连事件驱动的那一下也不发布**（终态通知落在弹窗里同样不重绘）、shutdown 清键停表、`DOCK=off` 时一次 setStatus 都不调、**长跑任务在 `agent_start` / `agent_settled` 前后都只有一行**（不再补 `└` 那行）、**不再注册两个回合钩子**），外加 **worktree 隔离 5 例**：默认隔离下命令真跑在 `$TMPDIR` 的 worktree 里（会话目录不出现产物、未提交文件不在其中）、无改动终态后目录与 `git worktree list` 都清干净、改文件后保留且通知带路径与改动数、`worktree: false` 落回原 cwd 且看得到未提交改动、非 git 目录静默降级。测试隔离用 `setIsolationEnv`，它把 `PI_BACKGROUND_TASKS_WORKTREE`/`TMPDIR` 记进**单独的待还原列表**并在每次 `loadHarness()` 开头还原 —— 混进全局 `cleanup`（要到文件跑完才执行）会让前一个用例的 `TMPDIR` 把后一个用例的 worktree 落进前一个用例的临时目录、`WORKTREE=off` 也会漏到下一个用例（实测踩到过）。`PI_BACKGROUND_TASKS=off` 关闭，`PI_BACKGROUND_TASKS_DIR` 覆盖日志根（测试隔离），`PI_BACKGROUND_TASKS_DOCK=off` 只关 statusline 那一行（工具与通知照旧），`PI_BACKGROUND_TASKS_WORKTREE=off` 关掉 worktree 隔离，`PI_BACKGROUND_TASKS_DOCK_LINGER_MS` 改终态行驻留时长。**dock 恒为单行**（用户 2026-12-13 定）：原先「本轮 `agent_settled` 之后仍在跑的任务下面补一行 `  └ Task is still running`」（2026-09-29 为 bg_2 事故加的）已**整块删除** —— dock 行自己就写着 `running` 与实时时长，那句是复述；`TURN_ENDED_NOTE` / `TURN_NOTE_THRESHOLD_MS` / `NOTE_GLYPH` / `TurnSettledInput` / `PI_BACKGROUND_TASKS_TURN_NOTE_MS` 一并移除，`formatBackgroundStatus` 不再收 `turn` 入参、返回值不含换行，`index.ts` 也不再订阅 `agent_start` / `agent_settled`。statusline 侧「dock 值可带一个换行」的拆行逻辑**保留**（兼容旧发布 / 未来的第二行），只是没有发布方再产出第二行。**任务总览表**（用户 2026-10-16 定）：`run_in_background` 的结果块末尾多一张后台任务的小表，免得「已启动 bg_2」之后还得自己回想前两个跑没跑、各跑了多久。**同一张表也贴在终态通知的末尾**（用户 2026-10-18 定）：通知正文说完 `已成功结束 / 命令 / 完整日志` 之后，再叠一张与 `run_in_background` 同形、同快照形状、同几何（右侧留 `TABLE_RIGHT_MARGIN`、正文不闭合、`└ ` 交表格首行）的表 —— 报告一个任务结束的那一眼，同时能看到在跑的任务的现状。**表只列「在跑的 + 当前这一个」，并给当前这个加 `→ ` 标记**（用户 2026-11-01 定）：表贴在一条**讲某个任务**的消息末尾，所以它只回答两件事 —— 现在还有什么在跑、这块说的是哪一行。新建任务时表里是全部 `running` 的任务 + 本次新建的那个；任务结束时是 `running` 的任务 + 刚结束的那个（排在最后）。**其它已结束的任务不再进表**：它们各自有终态通知块，再列一遍只会稀释唯一的新信息。标记占 2 列 gutter（`→ ` 的宽度由注入的 `widthOf` 算，不写死 1 列），不标记的行补等宽空白，于是各行的 `id` 左边缘对齐；**表头的 `id` 也退同样宽度**（用户 2026-11-01 定：不退就比下面的 `bg_1` / `bg_2` 左移两列，看着错位），其余三个列标题不受影响；焦点行与上面那几行之间加一条 `├─┼─┤` 分隔线，只在它上面**已经有内容行**时才加（否则会紧贴表头分隔线、被读成第二条表头）；焦点行永远留在表里（刚结束时它占最后一个槽位，其余槽位留给在跑的；在跑时它本来就是最新启动的那个）。`details.focusId` 由 `execute` / 终态通知写入，渲染器传给 `renderTaskTable` 的 `focusId` 选项；**旧消息没有这个字段 ⇒ 不过滤不标记**（历史块重放逐字节不变）。快照 `details.tasks` 仍是**完整列表**（过滤只发生在渲染层，模型读到的 details 不丢任务）。**正文不再写「这是终态事实，不需要再调 background_output 确认状态」那句**（2026-10-18 删）：同一条纪律已经写在 `run_in_background` 的 description / promptGuidelines 里，每次通知都重复一遍是纯冗余；`run_in_background` 结果里的「它会自己跑…不要 sleep 或轮询」与「需要中途看输出用 background_output…」两句同时删掉（同一理由）。五个已定的取舍：**快照不实时**（表格只读结果 `details.tasks` 那份快照，历史块永不重绘 —— 实时进度由 dock 行负责；否则每次任务状态变化，屏幕上所有同类块会一起重画）、**`run_in_background` 与终态通知带**（`background_output` / `background_kill` 的正文已点明是哪个任务，再贴表会把增量读的输出推后）、**宽度封顶 55 列**（用户 2026-10-22 定：原来是「可用多宽就填多宽」，宽终端上一张两三个任务的小表被拉成一百多列、`command` 格空掉一大半；现在 `table.ts` 的 `MAX_TABLE_WIDTH = 55` 含左右边框，窗口更宽就停在 55、更窄则按可用宽度收，右侧留白 `TABLE_RIGHT_MARGIN` 仍由接线层先扣，所以 80 列终端里表格拿 72 列、封顶后停在 55）、**最多 5 行**（按启动顺序最旧在上，超出丢最旧的并在**表头分隔线之下、任务行之上**补一行 `…N bg tasks earlier`（用户 2026-10-17 定；2026-10-22 把 `background` 缩成 `bg`，因为表格封顶 55 列后 `command` 只剩 26 列、旧文案 27 列会被裁成 `…6 background tasks earl…`：被丢掉的正是这些可见行之前的那几个，写在底部会把时间顺序读反；末行因此永远是真正的任务行，紧贴底边框） —— 这行**仍是普通表格行**，文案落在 `command` 格、`id` / `status` / `time` 三格填 `-`，四根竖线一根不少（用户 2026-10-17 定；旧稿是把四列压成一格塞整句中文提示，竖线因此在那行断掉））、**`└ ` 挂表格首行**（正文树因此不闭合 —— 全行 `│ `，`bgResultTreePrefixes(count, false)`；表的底边框自己收口）。表**不走正文那 10 行预览预算**（六行正文 + 七八行表必被裁掉下半截），顺序是先裁正文再整块追加表。四列 `id` / `command` / `status` / `time`：`id` 是路由键（所以不叫 name）、`command` 拿剩余宽度并在放不下时裁成 `…`、`status` **复用 dock 的 `statusWord`**（`running` / `exit 0` / `exit=N` / `killed`，草图里的 `done` 没采用 —— 它吞掉退出码，而退出码正是只有这张表能一眼给出的信息）、`time` 走 `formatElapsed`（`12m2s`）右对齐。**表头是标题行**（用户 2026-10-22 定）：四个格子（id / command / status / time）**加粗 + 刷一层 surface 灰底** —— 底色取皮肤的 `userMessageBg` 槽（不是 `dim` 色阶：dim 在 1337 上是 `#6d6d6d`，与 fg 的对比度只剩一半），只染四个格子（连左右各 1 个补位空格），竖线不染（四段分离的色块，不是通栏）；`table.ts` 只给片段打 `bold` / `bg` 标记，落成 ANSI 是接线层 `paintTableCell` 的事，嵌套顺序 `bg(bold(fg(text)))`（三种重置码互不干扰），主题没有该背景槽时静默退回单上前景色。配色（用户 2026-10-17 定，三轮；2026-10-28 改表头字色）：**列标题（id / command / status / time）走 `text` 前景色（fg）** —— 底色已经把标题行与任务行分开了，再用 `mdCode` 行内代码色会让标题比正文更抢眼（2026-10-17 至 10-28 是 `mdCode`）；**边框走 bash 工具调用的正文输出色**（`bashOutput` → `toolOutput`，与块正文同色，表格就是正文树尾的延续）；时长 / command / 折叠提示走 `text`（fg 前景色）；本来就有语义色字体的格子保留原槽位 —— id `accent` / 状态按结局 `warning`·`success`·`error`。宽度不够让 command 低于 10 列就**整张表不画**（画一排 `…` 的半截表比不画更难读），此时正文树恢复闭合 —— 表格先算、正文前缀后定，`└ ` 只接在真正画出来的东西后面。形态在纯模块 `table.ts`（宽度度量 `widthOf` 与上色 role 都注入，不 import pi/pi-tui）。**退出码的两道防线 + 通知去重合并（2026-11-25，来自 mc-heavy 阴影会话的取证对比 `docs/pi-harness-gap-2026-11-25-shadow-bug.md`）**：那次会话同一个模型在 pi 里修不好、在 CC 桌面版里修好了，差异全在 harness —— 其中两条落在本扩展。① **`set -o pipefail` 前置**（`registry.ts` 的 `PIPEFAIL_PRELUDE`，换行结尾而非 `;`，因为用户命令首行可能是注释）：实测 71 个后台任务里 **12 个**日志写着 `1 failed` 却报 `exit=0`，因为那 12 条全接了 `| tail -N` / `| grep`，bash 默认取管道末端的退出码 ⇒ 模型把红当成绿一路交付。代价已知且写进工具描述：`producer | head -N` 会因上游 SIGPIPE 报 **141**、`cmd | grep -q` 不匹配报 **1**（实测），靠 grep 退出码当布尔用的命令需要 `PI_BACKGROUND_PIPEFAIL=off` 这个退路。② **失败信号扫描**（`scanFailureSignals`，纯函数）：pipefail 接不住「非管道形式的静默失败」（脚本自己 `|| true`、runner 把失败写进 stdout 却 exit 0），所以终态时再扫一遍输出尾部的 `N failed` / `N failing` / `ℹ fail N` / `FAILED` / `✘` 行，**只认数字 > 0**（`0 failed` 是全绿，认了它等于每个通过的任务都被误报），最多摘 3 行。扫的是**缓冲尾部**而不是日志文件：环形上限丢的是最旧的块、尾部永远在，而 `finish` 里 `stream.end()` 是异步 flush、当场读文件会漏掉最后一块。**两道防线都不改写 `exitCode`**（它是事实）—— `exit 0 + failureSignals 非空` 由 `failureConflictLines` 在**终态通知与 `background_output` 的 header 两处**并列成 `WARNING: exit 0, but the output reports failures:` + 证据行，`classifyBgNotificationOutcome` 也据此把圆点判红（旧消息没这个字段 ⇒ 照旧绿，历史块重放不变形）。③ **终态通知去重**：`background_output` 读到终态时把 id 记进 `reportedTerminals`，`finishTask` 与 flush 前各筛一道 —— 结果已由工具交付的任务不再注入通知。实测一次边界上堆了 **32 条**已读过的通知，模型在思考里写「These are all terminal notifications … I already read and consumed」。④ **微批合并**：`finishTask` 不再直接 `sendMessage`，改为进 `pendingNotices` 并由 `NOTICE_BATCH_MS = 400` 的 `setTimeout`（`unref`）统一 flush，同窗口内结束的 N 个任务合成**一条**（`details.batch` 记全部 id，标题折成 `Background tasks bg_1, bg_2 +N more finished`，`details.task`/`focusId` 取最后一个）。窗口取 400ms 而非 0 是拿 `cleanupWorktree` 的实测量级（100–300ms）定的：同批任务要等各自 worktree 清完才陆续到达，0ms 收不齐；这段窗口同时也是模型「先 poll 拿结果」的机会。**单任务时正文与旧形态逐字节一致**（除新增摘要行），21 个既有渲染用例因此一字未改。⑤ **尾部摘要**：通知带日志最后 **3 行非空**（单行截 200 字符，前缀 `Output tail:`），直读日志文件尾部、**不动 `readOffset`**（与 `/background <id>` 同手法）。不带它时通知只有「结束了 + 日志路径」，模型拿不到任何结果信号，于是默认动作变成「先 `background_output` 拿正文」—— 实测 **144 次**调用占 685 条响应的 **21%**，其中 63 次是空轮询。`PI_BACKGROUND_NOTIFY_TAIL=off` 关掉摘要。会话替换时 `reportedTerminals` 与 `pendingNotices` 一起清空。**终态通知折叠成一个块（用户 2026-12-13 定）**：通知**到达即上屏**，上屏时看能不能折进已有的通知块 —— 能就折进去（那个块原地长出新行），不能就新开一个，与 `explored-group` / `bash-group` 同一逻辑顺序。屏幕侧走 **custom entry**（`pi.appendEntry` + `registerEntryRenderer`）而不是 custom message：**实测 `CustomMessageComponent` 的构造器硬编码了 `Spacer(1)`，渲染器返回 0 行仍占 1 行（`[""]`），所以「前面几块画 0 行」对它不成立**；而 `CustomEntryComponent` 的渲染器返回 `undefined` ⇒ `hasContent() === false` ⇒ `addCustomEntryToChat` 整块跳过（真 0 行）。而 `appendEntry` 走 `entry_appended` → `addCustomEntryToChat` + `requestRender`，**不进队列、不看流式状态** —— 这才是「通知一到就上屏」（`sendMessage` 流式中走 `agent.followUp()` 只入队，followUp 队列要等「这一轮没有工具调用」才排空；实测 `01a26f55` 里 7 个任务相隔 15 分钟结束，7 条通知却在同一个 2ms 窗口落盘）。**一个组只有一个 head**：组开时 append 的那条带 `head: true`（画整块，每帧读组状态、不缓存排版），之后每条是 member（渲染器返回 `undefined` ⇒ 0 行；member 的 append 本身就触发 `requestRender`，所以块是原地长行的）。不按「谁是组尾」挑 head 的原因：旧 head 已在 `chatContainer` 里，要它退场必须触发 `CustomEntryComponent.rebuild()`，而扩展拿不到那个组件的引用。**模型侧不变**：custom entry 不进上下文（`sessionEntryToContextMessages` 对 `type: "custom"` 返回 `[]`），所以文本仍由 `sendMessage` 交给模型，只是 `display` 改成 `false`；`content` / `details` / `triggerTurn` / `deliverAs` / 400ms 微批 / 去重全部不动。**断组只有 user 消息**（`notice-group.ts` 的 `noteUserMessage` 是唯一封口点）：通知是异步到达的，模型在两条通知之间会插几十个工具块 —— 按内容顺序断组的话真实会话里一条都折不起来（`01a26f55` 里 7 条通知之间隔着约 50 个工具块），所以 thinking / 旁白 / 任何工具调用都**不断**。折叠态只画：标题（最新任务的 id，单任务形态 `Background task bg_7 finished`）+ 它的一行 status（`Command:` / `Output tail:` / `Full log:` 都不画）+ 一张**本组成员表**（`table.ts` 的 `memberIds` 模式：按到达顺序、已结束与仍在跑的都要在表里、上限 `MAX_GROUP_TABLE_ROWS = 7`、折叠行 `…+N tasks` 且三格占位 `…`、**不画焦点分隔线**、最新那条带 `→ `）。展开态（ctrl+o）由 head 一块画出本组每个成员的完整正文（member 不在 `chatContainer` 里，ctrl+o 够不着它们）。旧的 `display: true` `custom_message` 仍由 `registerMessageRenderer` 画，历史会话重放逐字节不变。**`background_output` 折叠态摘要化（同日）**：header 只留 status + WARNING + `Log:` 三行（`offset … → …` 那行只在它带备注——缓冲丢弃 / 超长截尾——时保留），正文压成一行 `… (N lines, ctrl+o to expand)` 或 `(no new output)`；摘要行措辞是新写的 `linesCollapsedHint`（按**正文行数**、不带 `more`），**不动** `previewMoreLinesHint`（后者仍被工具块的 10 行预览用）；找不到空行分隔时退回今天的 10 行预览（不拿整段正文当 header 丢掉）；展开态全正文。 |
| `bash-command-collapse/sandbox.ts` + `allowlist.ts` | bash 命令的 seatbelt 删除能力边界（`bash-command-collapse.ts` 的 `execute` 里包裹）与**三档授权**（用户 2026-09-24 定）：**永不删除**（身份/凭据/手写配置：`~/.zshrc`、`~/.gitconfig`、`~/.env`、`~/.bash_history`、`~/.envrc`、`~/.tool-versions` 等 home 一级文件（49 项），以及 `~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.kube`、`~/.docker`、`~/.azure`、`~/.gcloud`、`~/.terraform.d`、`~/.helm`、`~/.minikube`、`~/.password-store` 等子树（21 项）；**名字里可以带斜杠** —— `~/.config/gh`（`hosts.yml` 存 GitHub token）与 `~/.config/gcloud`（凭据库）是两条嵌套条目，2026-09-25 补，专门把「`~/.config` 整棵移出本档」之后落在两级的真凭据捞回来；代价是 `isSafeAllowlistRoot` / `isSafeSessionRoot` 的**祖先闸改为只查危险档**（用户 2026-09-25 选），否则 `~/.config` 会因「是 `~/.config/gh` 的祖先」而永远记不住 —— 安全上无损失，内核 deny 行在 allow 行之后无条件收回，`classifyOutsidePaths` 也先判 blocked 再判白名单，记住 `~/.config` 交不出 `~/.config/gh`；`~/.config`、`~/.pi`、`~/.claude`、`~/.codex` 于 2026-09-25 移出本档 —— 它们是工具状态目录，含 lock/缓存/会话日志，整棵子树不给删连 pi 自己清理 stale lock 都会被内核拦死，现走普通档弹框可记住）——**不弹框、无任何放行选项**，白名单 / 会话豁免 / `PI_SANDBOX_EXTRA_WRITE` 都压不过（profile 在 allow 行之后另起一行 deny 收回，内核级强制）；**危险目录**（系统根 / bin / 应用安装目录 / `~/Library` / 含 `.git`）每次删除必问、只支持会话级豁免（选项 `Deny` / `Allow once` / `Allow for this session`）；**普通目录**问一次（`Deny` / `Allow for this session (remember this directory)` / `Allow once`），选中间那项后把目录范围写进持久白名单 `~/.pi/agent/sandbox-allowlist.json`（`PI_SANDBOX_ALLOWLIST` 可改位置），以后含 headless 都不再问。记住一个目录 = 把它并进 seatbelt profile 的 `file-write-unlink` 放行名单，删除在沙箱内直接成功。**profile 的底于 2026-10-01 从 `(deny default)` 改为 `(allow default)`**（用户口径「只拦危险的删除，其他动作一律不拦」）：旧的 fail-closed 底枚举「允许什么」，于是拦截面不是删除而是「没被枚举的每个 seatbelt 操作」，实测 `screencapture` 因缺 `iokit-open` 而以 `Trace/BPT trap: 5` 死掉（沙箱外正常出图），逐条二分证实补这一条即可 —— 缺的是枚举而非权限判定。改成 `(allow default)` 后只枚举「不许删什么」，17 格矩阵实测新旧两种底逐格一致（`file-write-unlink` 是独立 mach 操作，`allow default` 不会替它开口子）。已知且不修：`ps` / `top` / `launchctl list` 在 `(allow default)` 下仍被拦，属 seatbelt 自身限制。代价：沙箱不再兜底「未枚举的未知操作」，除删除外一概不管。同一轮还修了两处：升级弹框链路（pi 0.99.1 起内置 bash 改 `return { isError: true }`，而整段弹框逻辑挂在 `catch` 上，已改为两条投递路径都接）与 `[sandbox]` 备注误报（新增 `looksLikeDeletionCommand` 动词闸：命令里真出现删除动作才注记，挡掉 `echo`/`grep` 一段拒绝文本 + 路径恰好存在的误报；代价是脚本内部删除不再注记，刻意选少报不误报）。可删边界 = 项目目录 + 临时目录（`/tmp`、`/private/tmp`、`/var/folders`、`/private/var/folders`、`/var/tmp`、`/private/var/tmp`）+ **可再生缓存**（`~/.cache`、`~/.npm`、`~/.gradle/caches`、`~/.m2/repository`、`~/.cargo/registry`、`~/.bun/install/cache`、`~/.node-gyp`、`~/.Trash`、`~/Library/Caches`、`~/Library/Developer/Xcode/DerivedData` —— 删了能干净重建，静默放行；`~/Library/pnpm/store`、`~/.deno`、`~/.nvm` 含不可重建内容，**不在**名单）+ `PI_SANDBOX_EXTRA_WRITE`；`/var/tmp` 是 macOS 自带 bash 3.2 的 heredoc 临时目录（编译期写死、`TMPDIR` 改不动），不放行则沙箱内任何 heredoc 都 100% 失败。从失败输出里抽被拦路径用的是**排除法**（保留「行内绝对路径 token」兜底扫描，只排除含 `here document` 的行与行首 prog 是 shell / `sandbox-exec` 的行）而不是程序名白名单 —— 白名单会静默丢掉 python3 `PermissionError`、`find:`、`ln:` 这三类真实删除形状。**抽不出路径就不弹框**，原样报错并追加一行 `[sandbox]` 提示（出口是 `/sandbox-boundary allow <目录>`）；旧的「按整条命令会话级问一次、同意后沙箱外裸跑」降级路径已删。`/sandbox-boundary` 查看边界与白名单，`forget <path>` / `clear` / `allow <path>` 管理条目（`allow` 对永不删除路径直接拒）。同目录的 `sandbox-mode.ts` 是 plan-mode 三态的运行期开关单例（dangerous 关掉整个拦截层，见下文 plan mode 一节）。完整口径与名单见仓库根 `CLAUDE.md` 的 `### Capability boundary` 一节 |
| `sandbox-boundary/` | 同一道删除边界的非 shell 侧：`apply_patch` 的 `*** Delete File:` 行在 `tool_call` 钩子上拦截（write/edit 不拦），与 bash 侧共用同一套 `classifyOutsidePaths` 判定与同一个白名单单例，所以一边记住另一边立刻生效；命中白名单时静默放行但补一行 notify。永不删除路径整份 patch 一起拒（不给「批准其余部分」的机会）。与 bash 侧的区别：它在执行前就能拦、且已知全部目标路径，没有「命令重跑一次」的代价 |
| `voice/` | **语音播报最终结论**（用户 2026-10-03 定，只做 TUI）：**结论那一条 `turn_end` 立即触发**（`isConcludingMessage`：无工具调用的 `stop` 且有文本 —— 用户 2026-10-04 要求「结论输出完立即播报」，不等 pi-subagents 的 watchdog；watchdog 挂在 `agent_end` 处理器里、实测 7~17s，`agent_settled` 必须等它跑完），`agent_settled` 保留为兜底（`length` 截断没续跑、工具 `terminate` 收尾；指纹去重跨两个触发点，正常路径不会念两遍；续跑场景前一条结论会被后一条顶掉，是「立即播报」的代价），从 `ctx.sessionManager.getBranch()` 现取最后一条带文本的 assistant（turn_end 时该消息已落盘；不缓存状态，照 recap 同款倒序扫）。播前把 markdown 精简成能听的话（代码块整块丢、表格行丢、URL 丢、链接只留文字、**文件路径丢**、标记剥离、emoji 去掉、超 `maxChars` 断在句边界），`aborted` / `error` 轮次与过短内容不播，**问句默认播**（2026-10-04 改：此前默认跳过，但用户实测「对话结束没口播」时，真实原因正是那句反问被静默跳过 —— 模型回一句反问是最常见的收尾形态，不出声看起来完全像坏了）。发声走 macOS `say`（`-v <音色> -r <语速> -- <文本>`，`--` 建在正文前防「- 开头」被当选项）；单槽后台播不阻塞回合，`agent_start` / 交互式 `input` / `session_shutdown` **三处 SIGTERM 打断**（实测 `say` 收 SIGTERM 立即退出、不留残留进程），**第四处是按 ESC**（用户 2026-10-03 要求：「念的时候按 ESC 停声」，且**这一下按键要吞掉**，不传给 pi 的中断 —— 所以若此刻真有流式输出在跑，需再按一次才中断智能体）。ESC 走 `ctx.ui.onTerminalInput`（唯一能在按键到达编辑器之前拦下的通道）：`pi.registerShortcut("escape", …)` 行不通，ESC 在 pi 的 `RESERVED_KEYBINDINGS_FOR_EXTENSION_CONFLICTS` 里（`app.interrupt`），扩展注册会被直接拒掉并打 warning。**匹配 ESC 必须用 pi-tui 的 `matchesKey`**，手写 `data === "\x1b"` 在启用了 Kitty 键盘协议的终端上会完全失效（同 shift+tab 的三种编码，实测三种都过）。只在 `speaker.speaking` 为真时返回 `{consume:true}`，其余一律返回 undefined 放行（没在念时 ESC 照旧中断流式输出 / `!` bash / 弹窗）；监听器在 `session_start` 装、**装前先退上一次**（`/reload`、`/new`、`/resume` 都会重跑，不防重入会一次按键停两遍），`session_shutdown` 退订，非 TUI 模式不装。模块划分按本仓约定：`controller.ts`（配置读写 / 结论选取 / 播不播的状态机）**不 import pi / pi-tui**，`node --test` 直接跑；只有 `index.ts` 接线并 import pi-tui —— 所以 `index.test.ts` 对纯逻辑静态 import，对 ESC 编码走真加载器 + `feedInput` 端到端广播（复刻 pi-tui「所有监听器依次收到、任一 consume 就短路」的语义）。`/voice` 看状态 / on / off / summary / test / voices / stop；配置 `~/.pi/agent/voice.json`（每次播报现读，改完立即生效），`PI_VOICE=off` 整体关。**statusline 的 `reporting` 指示（2026-10-04 加）**：口播流程进行中时，在 statusline **主行末段**（`thinking` / `bash` 那个位置）显示 `reporting` —— **「对话结束开始发起摘要请求」点亮 → 「口播结束」熄灭**。两个阶段取或：摘要在途或正在发声（只算前者会漏掉「摘要关掉 / 摘要失败退兜底文本」，只算后者会漏掉摘要那段 —— 那正是沉默最久、最需要解释的窗口）。实现分两半：voice 只**发布**（`setStatus(REPORTING_STATUS_KEY, …)`，常量在新增的 `voice/status.ts`），渲染在 `statusline/line.ts` 的 `formatStateSegment` —— 它在那里**优先级最高**（摘要跑在结论那一条 `turn_end` 之后、`agent_settled` 之前，那段时间 `streaming` 仍为真、还可能带着末轮工具，排后面就会被 `thinking`/工具名盖掉；实测确认摘要确实跑在回合 settle 之前）。同一个键会被 `formatExtensionStatuses` 从第二行跳过（否则同一件事显示两遍）。**不走 `setWorkingMessage`**：那是 spinner 那一行的文案、由 `working-indicator` 扩展驱动，两个扩展写同一处会互相顶掉。小喇叭 `🔊` 仍走它自己的 `voice` 键、注册在第二行 —— 用户明确要求这条逻辑不变。两个已踩的坑：① **摘要用代数（`latestSummary` / `summaryGeneration`）记账而不是 boolean** —— 被打断的摘要会**晚归**（`controller.interrupt()` 只能 abort，下游不保证立即 settle），boolean 会让晚归的 A 把正在跑的 B 的指示误清（有回归用例真驱动扩展、算好 A/B 重叠时间线钉住；该用例先写成 vacuous 的版本，实测发现断言时刻早于 A 的 `finally`，改成真实重叠才压到）；② **四处打断走 `interruptSpeech()` 直接清标志**，不能指望在途那次的 `finally` —— abort 后下游可能很久不 settle，那段窗口里指示会一直挂着。后台子代理进程靠 `PI_SUBAGENT_PARENT_SESSION` 环境变量退让（前台子代理不加载环境扩展，这是第二道保险）。**口播摘要（默认每一轮都念摘要）**：本地精简能剥掉代码 / 路径 / 表格，却**剥不掉内容本身** —— 一段 800 字的结论精简完还有 600 字，念完要两分钟。所以精简后达到 `summaryThreshold` 的文本再调一次模型，把它改写成 1~3 句口播稿（提示词 `buildSummaryPrompt` / 清洗 `cleanSummaryText`，都在 `text.ts`）。**阈值默认 = 可播最低字数（`MIN_SPEAKABLE_CHARS` = 6），即「只播报摘要」**（用户 2026-10-03 定）：凡是通过 `decideSpeak`（已过滤过短 / 装饰 / 问句）的文本一律过一遍口播稿，不再分长短 —— 否则「搞定了，重启即可生效。」这类短句会绕过人设直接念原文，同一个会话里两种口吻（有时是秘书、有时是模型原话）。把 `summaryThreshold` 调高就退回「短结论念原文」的旧行为（省一次 1~5s 请求）。**口吻（2026-10-04 修订）**：中文机器人秘书助手，简洁专业地汇报、**不使用任何称呼 / 昵称**（此前用「伙计」称呼用户，听感不自然，已去掉），最多两三句、必须准确（不美化、不编造）；**在不影响准确性的前提下允许一点点感性的、亲切的表达**，有明确下一步时可以给一句建议。**说事不念编号（2026-10-04 用户实测反馈后加，两层）**：提交 / 推送类结论原本会把 `commit e752224`、`push fa90a4d..e752224`、`+232/−57` 原样念出来 —— 口播是秘书旁白，只说「改了什么 / 推到哪 / 成没成功」。① **提示词**（`buildSummaryPrompt`）新增两条：说事不念编号（commit 编号 / hash / 推送范围 / 增删行数 / 文件清单 / 行号 / 文件数不念），密码 / API Key / token **任何情况下不念**（这条连例外也没有；编号则在「我这一轮问的就是它」时可以照实回答）；② **机械过滤**（`stripSpokenNoise`，`toSpeakable` 与 `cleanSummaryText` 共用）保证模型不守约也念不出來 —— 摘要失败 / 超时走的是**本地兜底文本**那条路，根本不过模型，只有机械层盖得到（`index.test.ts` 有一条「摘要模型不可用 → 兜底文本也不含编号」的端到端用例）。机械层剥什么、不剥什么全部拿真实语料定（本机全会话目录 1134 条结论里 864 个被摘 token 逐个看过）：凭据（`Bearer …` / `sk-…` / `密码：…` / `apiKey=…`；弱标签 `token:` 只在值不像普数字时才收 —— 「输入 token 5000」是量不是密码）；8 位以上裸的 hex / 纯数字编号与 `a..b` 推送范围；diff 增删量（只在同行出现一对或带「N 个文件」时才当统计，不然「温度 -5 度」会被误伤）；连字符型号（`qwen3.8-max` / `qwen3-tts-flash` / `claude-opus-4-6`，首段须带数字且不能是纯数字 —— 日期前缀的 `2026-09-30-minecart`、枚举 `2-as-written`、量段 `19000-char`/`1.5-2KB`、行号区段 `L72-73`、短型号 `GPT-4` 都保住）。**两档强度是反引号分开的**（负载性设计 + 实测）：模型写编号的习惯是包进反引号（`78908fd`、uid `140024`），而**裸字同形的短串大多是量**（`120000`、`300000` 是毫秒数）—— 所以反引号里 6 位起就收，裸字要 8 位以上；这个分档要求**过滤必须跑在反引号剥离之前**（`toSpeakable` 与 `cleanSummaryText` 两处管线都是这个顺序，反了短编号就漏 —— 实测复现过）。**字数上有两条硬要求（用户 2026-10-04）**：① 上限 **100 字**（`summaryMaxChars` 可调，从 150 收紧而来）；② **摘要绝不能比原文长，只能更短** —— 所以真实预算是 `min(100, 原文长度)`，`createSummarizer` 把这个数字写进提示词（告诉模型多少字、原文就在同一个提示词里），`resolveSpeech` 再对模型返回的结果夹一刀（不守约的模型在那里被兜住；假摘要器返回超长的回归用例验的就是这道夹取）。**模型改用固定的快模型**（`text.ts` 的 `DEFAULT_SUMMARY_MODEL` = `deepseek-flash-qd`，low 推理档；用户 2026-10-03 定「速度为先」），不再用会话模型 —— 摘要只在结论说完后开口，快慢直接决定沉默多久，而会话模型可能是 qwen3.8-max 这类重模型（2026-10-03 实测同一段 130 字结论：固定模型 1.3~5.4s（10 次 p50 1.8s） vs qwen3.8-max 14.2~16.4s）。目录里找不到固定模型、或它恰好没配 key，就退回会话模型（仍带 low 与同一套提示词）—— 摘要只是增强，不该因为目录少一个模型就变哑或退回原文口吻。一次独立的 `ctx.modelRegistry.complete()`（recap / verify-loop / working-indicator 同款调用式），无工具、不进上下文、不落 session、**不上屏** —— 摘要只进 `say` 的 argv，屏幕上除状态栏 🔊 外无变化（用户 2026-10-03 明确要求「摘要不要显示，只播报」）。**`extra_body` 那个坑必须知道（2026-10-03 实测，两层）**：① **pi 的 anthropic-messages 适配器不认 `extra_body` 选项** —— 它按自己的字段列表组装请求体，不认识的键直接丢掉，唯一能把自定义字段送上网关的通道是官方钩子 `onPayload`（回归用例「摘要的 low 推理强度真能落到 HTTP body」拿真适配器拦 HTTP 请求体验的就是这个；只断言“选项里有 extra_body”是假绿）；② 就算送到了，**请求级 `extra_body` 会整体覆盖** config 里那条路由的 `extra_body`，所以传 `reasoning_effort: "low"` 时必须把 `qoder_protocol: "agent"` 一起带上，否则上游退回 openai 路径并 404（实测网关日志出现 `effort=-` + `HTTP 404`；带上后日志为 `effort=low protocol=agent`、200）。也不走 `effort`/`thinkingEnabled` 那套 typed 选项：本机 provider 声明了 `forceAdaptiveThinking`，那条路只把 `output_config.effort` 写进 body，而网关侧 `drop_params` + 配置里的 `extra_body.reasoning_effort` 会让它落不到 agent 模板的 `parameters` 上（实测：body 里 `output_config.effort=low`，网关日志仍 `effort=max`）。三条与 recap 同源的纪律：**不阻塞回合**（`turn_end` 主触发与 `agent_settled` 兜底两个处理器都不 await `onSettled`，fire-and-forget）、**可取消**（`agent_start` / 交互式 `input` / 按 ESC / `session_shutdown` 四处都 abort 在途请求 —— 用户问下一句时，上一轮的摘要既不出声也不白花钱）、**fail-open**（模型不可用 / 认证失败 / 超时 / 报错 / 返回空一律退回本地精简文本并压到 `summaryMaxChars`）。**超时默认 15s 是实测定的**（同一批 10 次采样：首字 0.8~3.2s、整句 1.3~5.4s，取最大观察值约 3 倍余量）—— 旧的 30s 是为了不漏掉会话语义里的重模型（qwen3.8-max 14.2~16.4s），固定模型后这个前提没有了；超时不是无声而是立即退兜底，比沉默安全。**超时必须 race 收场，不能只 abort（ 2026-10-04 线上事故）**：旧实现超时时只调 `controller.abort()` 就继续 `await` 下游的 promise，但 abort 只是「尽力通知」，下游**不保证**因此 settle —— qoder 网关卡住时实测就是「不 settle 也不理 abort」，于是 `await` 永远挂住，fail-open 的兜底文本永远走不到，整场播报彻底沉默（网关日志里那条 `effort=low` 的 `request start` 没有对应的 `done`，且之后没有任何合成临时目录）。现在 `controller.ts` 的 `resolveSpeech` 把摘要调用与超时 promise 一起 `Promise.race`：无论下游行为如何，超时都自己把 await 收场并退兜底文本；回归用例钉的是「promise 永不 settle 且无视 abort」这个具体失败形态，「被新一句顶掉 / 按 ESC」仍然走静默退场（靠 `aborted && !timedOut` 区分）。**注意 low 档在这条路由上几乎不改变延迟**（实测 low 与默认档同量级，都是 1.2~2.4s）—— 真正的提速来自「不用重会话模型」，low 是用户点名要的档位、也是防止上游偶发长思考的保险。`/voice summary` 可开关摘要；配置四个字段 `summarize` / `summaryThreshold` / `summaryMaxChars` / `summaryTimeoutMs`（缺省仍全部可用，旧配置无需改）；**全部字段与默认值见下节「voice 配置速查」**。**精简规则全部从真实语料反推、不是拍脑袋**：拿本仓 12 个会话的 301 条播报样本逐条看过（路径判定规则是拿 238 个含斜杠 token 反推的，误伤高危的四类 —— 比率 `32/32`、单词对 `A/B`、git ref `origin/main`、斜杠命令 `/reload` —— 都有回归用例钉住；行号只在紧跟路径时收，裸的「上限：4」与时间 `00:11` 不收；路径连带定位短语一起收，否则会拼出「文件在里。」这种病句）。管线里**四处**顺序是**负载性的**、改一处就会静默坏掉其它：行内代码必须在 URL 之前（否则 `` `https://x.y` `` 的闭合反引号被 URL 正则吃掉，剩下孤立反引号会跟后文配对、把中间正文误当行内代码 —— 真实数据回归）、图片必须在链接之前（否则 `![](url)` 被链接规则吃成一个 `!`）、方位词的双字形式必须排在单字之前（否则「里面」被「里」吃掉一半、剩下一个「面」）、**编号过滤必须在反引号剥离之前**（反引号是「代码形态」信号，见上段）。有三类残骸是刻意**不收**的：`\s+的\s*` 不能写成全局规则（会毁掉「apikey.json 的 proxy」这种正常中英混排）；「路径 下面」整句在实测语料里 0~1 次，宁可丢掉一个泛指也不冒险拼病句。**阿里云口播（可选，需要额外配阿里云的 Key；不配就完全是上面这套 macOS say，不联网）**：能力是从 `~/jaylli/chat-client` 那套语音播报搬过来的，但现在用的是更高一档的模型 —— **阿里云百炼（DashScope）的 `qwen-audio-3.1-tts-flash`**（旧模型是 `qwen3-tts-flash`，2026-10-04 换掉）：`POST https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer` + `Authorization: Bearer sk-…` + `{model:"qwen-audio-3.1-tts-flash", input:{text, voice, language_type:"Chinese"}}`，响应里的 `output.audio.url` 是预签名 OSS 链接（24h 有效、匿名可下载），所以是两步：先合成拿 URL、再下载。**端点与模型是绑死的**（实测）：`qwen-audio-*` 系模型只认上面这条 `…/services/audio/tts/SpeechSynthesizer` 路径，发到旧的 `services/aigc/multimodal-generation/generation` 一律 `InvalidParameter url error`；反过来旧模型也不认新音色 `longanhuan_v3.1`（`Invalid voice specified`）。代码里 `TTS_ENDPOINT` 与 `TTS_MODEL`（`aliyun.ts`）是一对常量，换一个必须同时换另一个；`voice.json` 的 `aliyunVoice` 默认值 `longanhuan_v3.1` 也属于 `qwen-audio-3.1-tts-flash` 专有（旧模型会以 `Invalid voice specified` 直接拒掉它，而这个模型也不认旧的 `Cherry`（`Engine error [411]`）—— 所以模型与默认音色必须一起改）。百炼另推荐北京地域专属域名 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer`（同路径、性能更好，需真实 Workspace ID），暂未迁移。Key **不在** `voice.json` 里，而是单独写在 `~/.config/litellm-any/apikey.json` 的 `aliyunKey` 字段（与网关的 `apiKeys` 里的 key 无关，也不是同一个）：`/voice key sk-xxx` 设置 / 更新、`/voice key` 看状态（掩码 `sk-e08…9c1b`）、`/voice key clear` 清除；`/voice` 状态行会写明当前引擎（`引擎：阿里云 qwen-audio-3.1-tts-flash（音色 longanhuan_v3.1）· key sk-e08…9c1b` vs `引擎：系统 say（音色 Tingting）· 未配 aliyunKey`，模型名从 `TTS_MODEL` 常量拼出，不写死）。**分流在每次播报时现读 Key**，所以写完立即生效、不用重启或 reload；音色取 `voice.json` 的 `aliyunVoice`（默认 `longanhuan_v3.1`），say 的 `voice` / `rate` 只在本地路径生效。**方言 / 情感靠 `aliyunInstruction` 控制（2026-10-04 加，用户要求重庆话口播）**：它就是请求体 `input.instruction`，自然语言描述即可（如 `请用重庆话口音播报。`）—— `qwen-audio-3.1-tts-flash` 的系统音色**可输入任意指令**（阿里云文档原文），实测同一段文本带不带指令产出的音频字节数与哈希都不同、听感确为重庆口音；**空串则不发送该字段**，请求体与加这个功能之前逐字节一致（回归用例钉住）；`instruction` 与已有的 `language_type: "Chinese"` 不冲突，两个都发正常（实测 200）。注意指令文本有长度限制（阿里云文档：不超过 100 字符，汉字按 2 字符算）。**新模型其实支持语速**（`rate` 0.5~2.0 浮点倍率，另有 `pitch` / `volume`，均已实测被接受），但代码目前**没有透传** —— say 的 `rate` 是整数语速（词/分），云端 `rate` 是倍率，两者语义不同，怎么映射是另一个决定，不在换模型的范围内。播放器用系统自带的 `afplay`（它只吃文件路径、连 `--` 都不认 —— 实测报 `unknown argument: --`），所以音频先下载到 `os.tmpdir()` 的一次性目录、用绝对路径播、播完连目录一起删（临时目录本来就在沙箱的可删边界里）。三条纪律与上面同源：**单槽跨两个引擎**（每次 speak 先把两边都停掉，不会云端那句还在念、本地这句又开始；`speaking` 两边取或，所以 ESC 在「合成中」也能停声 —— 会 abort 在途请求并 SIGTERM 掉 afplay）、**不阻塞回合**（`speak` 只启动，合成+下载+播放都在后台）、**fail-open**（云端失败 / 20s 超时 / 鉴权失败 → 提示一次 `voice: 阿里云口播失败：…（退回系统 say）`，然后把**同一段文本**交给 say；但若这一句已经被下一句顶掉、或用户按了 ESC，pending 已清掉，就不再补一声）。**改 keystore 时容易踩的坑**：`adapter/admin/keystore.js` 的 `normalize()` 是整份对象重建，那里特意保留了 `aliyunKey`、并把它加进 `RESERVED_KEYS`（legacy 平铺格式迁移时不会被当成 gateway 的 key 收进 apiKeys）—— 否则从 admin UI（:996）保存任何配置都会把它静默清掉；回归用例在 `adapter/tests/keystore.test.js`。调试开关：`PI_VOICE_TTS_ENDPOINT` 换端点（测试指向本地 http 服务）、`PI_VOICE_AFPLAY_BIN` 换播放器、`LITELLM_ANY_APIKEY_PATH` 换 keystore 路径。测试在 `aliyun.test.ts`（keystore 读写与保留其它字段 / 掩码 / 请求形状 / 下载落盘 / 播放器状态机与打断 / 分流与兜底，假 fetch + 假 spawn + 一条真 spawn 的假 afplay 脚本），接线与端到端（真 http 合成 + 假 afplay 播放、`say` 不响）在 `index.test.ts` |

### worktree e2e 为什么要带假 LLM

命令形态（`/worktree exit`）只经过 `switchSession`，而工具形态多两环 pi 自己的行为 —— `terminate` 让整批早退、`agent_settled` 派发内部命令。假 ctx 的单测只能证明我们登记了待办，证明不了 pi 真会派发。实测还钉住一个坑：`--tools bash` 的白名单里没有 `worktree` 时，pi 直接回 `Tool worktree not found`（不报缺参、不报未注册），所以 e2e 要写 `--tools bash,worktree`。假 LLM 是 `worktree.e2e.test.ts` 自带的 `startFakeWorktreeLlm`，**不复用** `interrupt-marker/fake-llm.ts`（那份的行为围绕 bash/ESSAY/SLEEP，共用会把两个扩展的用例耦在一起）。

### voice 配置速查（`voice/`）

配置文件 `~/.pi/agent/voice.json`（`PI_VOICE_CONFIG` 可换路径）；**每次播报现读**，所以改完立即生效 —— 不需要 `/reload`（那是扩展代码变更才要的）。字段缺省 / 类型不对时各自退回默认值，旧配置不用改就能用。

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 总开关（等价于 `/voice on` / `/voice off`；`PI_VOICE=off` 优先级更高） |
| `voice` | `"Tingting"` | 本地 `say` 的音色 —— **只对 say 路径生效** |
| `rate` | 无 | 本地 `say` 的语速（词/分钟）；**云端没有语速参数，配了也不生效** |
| `aliyunVoice` | `"longanhuan_v3.1"` | 阿里云 `qwen-audio-3.1-tts-flash` 的音色（龙安欢）—— 只对云端路径生效 |
| `aliyunInstruction` | `""` | 指令控制（`input.instruction`）：用自然语言控方言 / 情感 / 角色，如 `"请用重庆话口音播报。"`；**空串 = 不带该字段**（行为与没有这个功能时一致）。`qwen-audio-3.1-tts-flash` 的系统音色可输入任意指令，实测重庆话真的生效 |
| `maxChars` | `500` | 本地精简后的播报上限（按句子边界截断；精简后不足 6 字不播） |
| `speakQuestions` | `true` | 结论以问句结尾时要不要播（**用户 2026-10-04 改为默认播**：模型回一句反问是最常见的收尾，静默跳过会让人以为播报坏了；设 `false` 退回旧行为） |
| `summarize` | `true` | 是否把结论改写成口播稿（关掉就直接念本地精简文本） |
| `summaryThreshold` | `6` | 精简后达到这个字数才调摘要模型；默认 = 可播下限，即「只播报摘要」 |
| `summaryMaxChars` | `100` | 口播稿字数上限（也是摘要失败时兜底文本的压缩目标）；**实际预算是 `min(100, 原文长度)` —— 摘要绝不能比原文长** |
| `summaryTimeoutMs` | `15000` | 摘要调用超时（毫秒），超时立即退回兜底文本（不是无声） |

**阿里云 Key 不在这份配置里**：它单独放在 `~/.config/litellm-any/apikey.json` 的 **`aliyunKey`**（与网关 `apiKeys` 里的 key 无关，也不是同一个 Key）—— `/voice key sk-xxx` 写入 / 更新、`/voice key` 看状态（掩码）、`/voice key clear` 清除。不配就走系统 `say`（不联网）；配了但云端失败 / 超时：提示一次后退回 `say` 念同一段文本。

**环境变量**：`PI_VOICE=off` 整体关（优先于 `enabled`）；`PI_VOICE_CONFIG` 换配置文件路径；`PI_VOICE_TTS_ENDPOINT` / `PI_VOICE_AFPLAY_BIN` / `LITELLM_ANY_APIKEY_PATH` / `PI_VOICE_SAY_BIN` 分别换 TTS 端点 / 播放器 / keystore 路径 / `say` 可执行文件（后四个主要是调试与测试用）。

### plan mode（`plan-mode/`）

**三态权限模式（用户 2026-09-27 定）**，`shift+tab` 走固定循环：

```
dangerous ──shift+tab──▶ bypass ──shift+tab──▶ plan ──shift+tab──▶ dangerous
```

| 模式 | 图标 / 颜色 | 权限含义 |
| --- | --- | --- |
| `dangerous` | `☢` / `error`（红） | pi 原生的任意权限形态 —— **沙箱删除拦截整体关闭** |
| `bypass`（默认） | `⏵` / `success`（绿） | **沙箱删除拦截开启**（启动、`/resume`、认不出的历史值都收敛到这里） |
| `plan` | `⏸` / `warning`（橙） | 只读探索 —— 工具收拢 + bash 写拦截，比沙箱的「只拦删除」更严 |

**dangerous 只能由 `shift+tab` 切到**：没有 `/dangerous` 命令，`/plan` 也永远不把你带进
dangerous（它只切 plan，离开 plan 时回 bypass），模型路径（`enter_plan_mode`）同样只能进 plan。
所以「关掉保护」永远是用户自己按出来的决定，不会由任何自动路径到达。

**plan 有三条出口，落点不同**（这是三态化里唯一需要记住来路的地方）：

| 出口 | 落到哪 | 为什么 |
| --- | --- | --- |
| `shift+tab` | **dangerous**（固定循环的下一态） | 按循环走，不是原路返回 —— 否则从 bypass 进的 plan 按一次看起来像没切动 |
| `/plan` | **bypass**（安全默认） | 一条命令不该把用户悄悄送进沙箱关闭的态 |
| 计划文档写完、进入实施阶段 | **returnPhase**（从哪来回哪去，可能是 dangerous） | 用户批准了方案，实施就该在他原本选定的权限姿态下进行 |

`returnPhase` 由 `enterPlan` 记下（进 plan 之前的那一态），只有第三条出口用它。回到
dangerous 时 notify 会明说「沙箱删除拦截已关闭」，不能让用户以为还在保护下。

**沙箱开关怎么传过去。** plan-mode 与两层删除拦截（bash 的 seatbelt 包裹在
`bash-command-collapse.ts`、`apply_patch` 的 `tool_call` 检查在 `sandbox-boundary/index.ts`）
分属三个扩展文件，中间只有一个 `globalThis` 单例：`bash-command-collapse/sandbox-mode.ts`
的 `getSandboxMode()` / `setSandboxMode()`（与 `allowlist.ts` 的 store 缓存同一套做法 ——
pi 的加载器不保证给两个扩展同一个模块实例，挂 globalThis 则读到的必然是同一份状态）。
两个沙箱消费方都在**执行期**读它，与注册期读的 env 总闸（`PI_SANDBOX` + 平台）取与：
任何一道说关就关。plan-mode 没装、或被 `PI_PLAN_MODE=off` 关掉时单例永远是默认的
`bypass`，拦截照旧生效（fail-safe）。

**没有 execute 态** —— 与 Claude Code 对齐：批准后写权限恢复、状态直接回 returnPhase，
「按计划文档实施」是一次性交给模型的指令，进度也交还给模型（它认为该建任务清单就自己
`task_set`，扩展不再镜像步骤、不再记进度）。

2026-09-24 之前是三态（bypass → plan → execute，批准即把步骤镜像进 simple-task 清单、
按序号记 `[DONE:n]`、状态行报 `▶ n/N`）。那套「扩展持有进度」的机制整个删除：镜像契约
（`simple-task/plan-mirror.ts`）、`[DONE:n]` 标记、步骤 widget、execute 态的每轮注入全部
随之消失。起因是用户要求高度对齐 cc 的 plan mode：cc 的 `ExitPlanMode(plan)` 参数就是
一份完整方案文本，批准后产出物是计划文档，任务清单由模型自决。2026-09-27 重新变成三态，
但第三个态是**权限模式**（dangerous）而不是进度态（execute）—— 两者毫无关系。

计划状态存会话（`appendEntry("plan-mode")`，不进模型上下文）；计划文档写进工作区的
`.pi/plans/`（被 `.gitignore` 排除 —— 计划是过程产物，不该进仓库）。

四个入口：`shift+tab`（三态循环）、`/plan`（只切 plan）、`--plan`（启动即进）、模型调
`enter_plan_mode`。`/plan-status` 看当前模式。`PI_PLAN_MODE=off` 整体关闭，
`PI_PLAN_MODE_AUTO=off` 只关模型自动进入，`PI_PLAN_MODE_CONSENT=off` 只关下面这道同意弹框。

**模型自动进入要过一道同意弹框（CC 同构）。** 模型调 `enter_plan_mode` 时不再直接进，而是先弹
`select` 两选一：`Enter plan mode (read-only)`（默认选中，直接回车即接受模型的请求）/ `Implement directly`。
选后者或按 esc 都不进 plan，工具结果是「用户选择直接实施……不要再调用 `enter_plan_mode`」，模型
当轮就照用户指令动手。三个刻意点：① esc 当作否决，与 CC 的 “must consent to entering plan mode”
一致，也让「嫌烦想跳过」这条最常见路径只需一个键；② 弹框**只在模型路径**——`shift+tab` / `/plan` /
`--plan` 走 `enterPlanMode(ctx, "user")` 不经过它，那已经是用户自己的决定；③ 无 UI（`pi -p`）不弹框、直接进，
保持既有 headless 行为（那边没有人会被打扰）。这正是 CC 敢把判据写松的原因：它的 `EnterPlanMode`
是 `shouldDefer: true`，误判的代价被弹框吸收成「用户按一次键」，而不是被迫走完「进 plan → 出方案 →
审批 → 写文档」一整圈。

**两个弹框的正文用 fg，标题与高亮选项保留 accent（用户 2026-09-30 定）。** 同意弹框与审批弹框都走
`ctx.ui.select()`（pi 的 `ExtensionSelectorComponent`，没有 message 参数，正文只能塞进 title），
而那个组件把**整个 title 包成一段 `theme.fg("accent", …)`** —— 于是模型给的理由、`Approve this plan?`
下的计划全文原先整段都是 accent（本机三套皮肤里是浅蓝）。改法在 `consent.ts`：title 里给正文
**逐行**套一层 `fg("text", line)`（空行跳过），内层显式颜色覆盖外层，正文就变回皮肤的主前景色，
而标题行、`→ ` 光标与选项行各自的包裹不受影响。逐行而非整块是因为 pi-tui 的 `Text` 按行切分并
逐行重置样式 —— 整块只加一次开头色码，第二行起就会丢掉颜色退回 accent。已用真主题 + 真组件 +
真 `Text` 验证：上色前后**可见文本逐字节相同**（宽度 24 / 40 / 64 / 100 下的折行与留白都不变，
只多了颜色码），正文渲染为 `#f8f8f2`、标题与高亮选项仍是 accent。代价：行尾多一次重复的
SGR 重置码，显示无影响。测试见 `consent.test.ts`（断言色槽归属与「纯文本主题下与原实现
逐字一致」）。

**正文装进线框（用户 2026-10-27 定，取代此前的平铺）。** 两个弹框的正文现在包在 `┌─┐ │ │ └─┘`
里，画框的纯几何在 `frame.ts`（`FRAME_INSET = 4` = 左右边框 + 框内左右各 1 列留白；
`FRAME_HEIGHT = 2` 是上下两条横线；`bodyTextWidth(columns) = max(4, columns - 4)`）。
折行 / 量宽 / 上色全部**注入**（生产侧是 pi-tui 的 `wrapTextWithAnsi` / `visibleWidth` 与真主题），
所以 `frame.ts` 不 import pi、能被 `node --test` 逐行断言宽度。四个要点：

- **框宽 = 对话框内容宽 = `process.stdout.columns - 2`**，因为 `ExtensionSelectorComponent` 把 title
  塞进 `new Text(title, 1, 0)`，那个 `paddingX = 1` 让可用宽度是列数减 2。按整宽画会每行溢出 2 列、
  被组件再折一次、**右边框全掉到下一行**（真组件实测过）。`plan-text.ts` 的 `dialogPlanBudget` 与它
  同源（`contentWidth` 也减这 2 列再减 `FRAME_INSET`，`chrome` 加 `FRAME_HEIGHT`）—— 两处口径
  必须一致，否则长计划会在框里二次折行把边框挤出去。
- **正文逐视觉行上 `text` 槽，边框走 `dim` 槽**（用户 2026-10-27 定：与 plan-mode 自己的树前缀
  `│` `└` 同一个槽，比正文暗一档、不抢正文）。补位空格放在色码**外面**：它是几何不是内容，
  不该被涂色。空行也封左右边，框不断开。
- **同意框把理由与两条路线说明装在同一个框里**，中间空一行（同一次拍板要读的两段）；没有理由时
  框里只剩路线说明。审批框的计划正文同样进框。
- 期望值随之变了：`DIALOG_CHROME_LINES` 由 11/12 变成 13/14，`contentWidth` 由 `columns - 2` 变成
  `bodyTextWidth(columns - 2)`。测试见 `frame.test.ts`（13 例：几何常量、每行等宽、CJK 计宽、
  空行封边、色槽归属、空输入），`consent.test.ts` 与 `plan-text.test.ts` 跟着更新。

**brainstorming 互斥闸（二选一，用户 2026-09-26 定）。** superpowers 的 `brainstorming` 技能自带
「澄清 → 2-3 方案 → 批准 → 设计文档 → writing-plans 实施计划」全流程，与 plan mode 完全重叠。
模型调 `enter_plan_mode` 时，execute 在同意弹框**之前**先扫会话分支（`getBranch()` 的原始条目里
`type:"message"` 那层）：**本次 run**（最后一条 `role:"user"` 消息之后）内若有 assistant 的
`toolCall` 块是 `read` 且路径含 `/brainstorming/`（片段匹配，兼容技能库搬家；判定在 `brainstorm.ts`，
13 个纯用例），就**不进 plan、也不弹框**，直接回一段「二选一」说明（按技能流程走、别再调本工具、
用户想进 plan 请自己 shift+tab / `/plan`）。只拦模型路径：用户手动进入不经过这道闸。判定异常一律
fail-open（照常弹框）——误判成「没加载」只是回到旧行为，误判成「加载了」会静默剥夺 plan mode，
代价不对称。已知边界（写进 `brainstorm.ts` 头注释）：用 bash `cat` 读 SKILL.md 不算加载（只认
`read` 工具，与 verify-loop 的词法口径同级）；豁免仅本次 run，下一条新 prompt 不继承。

**路由判据只在工具描述里（CC 同构）。** `enter_plan_mode` 的 `description` 承载全部判据：7 条正面条件
（新功能 / 多种可行方案 / 改既有行为 / 架构取舍 / **>2-3 个文件** / 需求不清 / 用户偏好决定走向，最后
一条明写「如果你正打算用 `ask_user_question` 问方案，就改用这个工具」）+ 5 条豁免（一两行小修 / 需求
明确的单个函数 / **用户已给具体详细指令** / **纯调研探索审阅** / **本次 run 已加载 brainstorming 技能**）
+ GOOD/BAD 示例。全局 `AGENTS.md` 的
`## Uncertainty` 只留一条指针（判据与豁免在该工具的描述里），不再重复一份——CC 的系统提示词里同样
一句 plan 规则都没有。判据放在工具描述里，模型在决定要不要调这个工具的那一刻正好读到它，也不会与
`AGENTS.md` 漂移。

**提交与审批（三选一）。** `exit_plan_mode` 的参数是 `plan`（给用户看的完整方案 markdown）
+ **必填 `slug`**（计划文档的文件名短名：小写英文 + 数字 + 连字符，3~5 个词，如
`m5-entity-runtime`；最终文档名 `<日期>-<slug>.md`）+ 可选 `summary`（一句话总结，仅用于
写文档指令与 `/plan-status` 展示）。文档名规则（`plan-doc.ts`）：slug 清洗成**纯英文
kebab-case** —— CJK 与标点一律折掉（纯中文退化成 `plan`），路径分隔符与 `..` 进不了
文件名；撞名追加 `-2` / `-3` 绝不覆盖。审批对话框是 `select` 三选一：

| 选项 | 之后发生什么 |
| --- | --- |
| Write the plan and implement | 进写文档子态 → 模型 write 文档 → 自动收尾回 **returnPhase**（从哪来回哪去），收尾指令是「按文档实施」 |
| Write the plan only | 同上，但收尾指令是「报告路径就停，不要动手」 |
| 打回（或按 esc） | 留在 plan 态（只读），等用户反馈后重新提交 |

非交互运行（`pi -p`）没有对话框：自动按推荐路线（写文档并实施）走，不死锁。

**写文档子态（`docWriting`）。** 两条批准路线都经过它：phase 仍是 `plan`（bash 写拦截、
工具收拢全部照常），唯一的区别是 `write` 被单独放回工具表（`planModeToolSet(active, true)`），
并由 `tool_call` 钩子限死只能写计划文档那一个路径（`.pi/plans/YYYY-MM-DD-<slug>.md`，
路径在用户选路线的那一刻算好并钉死 —— 撞名判定问的是文件系统，`/resume` 后重算可能得到
不同的 `-2` 后缀）。每轮注入的上下文从只读探索换成写文档指令（带钉死的路径与计划全文）。
模型用 write 把文档写成功的那一刻，`tool_result` 钩子自动收尾：状态回 returnPhase、工具表还原、
收尾指令（实施 / 只报告路径）**替换**掉 write 的普通成功文本 —— 模型在同一轮里就能看到
接下来该做什么，不需要再调任何工具。write 失败（isError）不收尾，模型自己会看到错误并重试。

**模式指示的显示位：statusline 第二行的行首**（那个区也叫「扩展 status 区」）。
三个态**都有文案**，所以「当前在哪个模式」永远有一个固定的显示位：

| 态 | 显示 |
| --- | --- |
| dangerous | `☢ dangerous`（**`error`**，红 —— 沙箱已关，最醒目） |
| bypass | `⏵ bypass`（**`success`**，绿 —— 2026-09-27 之前是红色 `toolDiffRemoved`，三态化后红色让给 dangerous） |
| plan 等待模型出方案 | `⏸ plan`（`warning`） |
| plan 已提交、等批准 | `⏸ plan · 待批准` |
| plan 写文档子态 | `⏸ plan · 写文档中`（尾巴走 `accent`） |

这一格原先归 `simple-task`（那里显示 `✔ 7/7 done`），但**与它自己在输入框上方的 widget 重复**
（widget 是完整版：`● N tasks (…)` + 逐条清单 + spinner），那个缩略版已删除，格子让给模式指示。
注意 `simple-task` 的 widget 行**不吃这一格**，所以两者不会再抢显示位。

**模式指示固定在第二行行首**（`statusline/line.ts` 的 `STATUS_PRIORITY`）。不要改回「按注册顺序」：
第二行是超长只截断不折行，而路径 / checkpoint 计数会越长越长 —— 放尾部时一条长路径就能把它挤到
看不见（这正是改到行首的原因）。注册顺序还取决于 pi 加载扩展的顺序（目录字母序），改个文件名就会变。
优先级表之外的 key 仍按注册顺序跟在后面。

**约束是两道独立的闸，别以为只有一道：**

1. **工具集**：进 plan 时把 `edit` / `write` / `powershell` 从活动工具里摘掉，退出时按**进入前的快照
   原样还原**。本机 pi 的工具表里有二十多个扩展动态注册的工具（`mcp__*`、`ask_user_question`、
   `task_set` …），官方示例那种硬编码白名单会把它们全吃掉 —— 所以必须是快照-还原。
   写文档子态单独放回 `write`（路径仍被第二道闸限死）。
2. **`tool_call` 钩子**：`bash` 还在工具表里，所以写类命令（重定向、`rm` / `mv` / `sed -i` /
   `git commit` / `npm install` / `sudo` …）靠这道钩子拦，拒绝原因作为工具错误结果回给模型。
   判定按**简单命令**粒度切开（`cat a.txt && rm -rf b` 会拦下 rm 那段），heredoc 正文先剥掉，
   fd 复制（`2>&1`）与 `/dev/null` 这类黑洞目标放行。写文档子态里 `write` 只许写钉死的那个
   路径（写别处会被拒，拒绝原因里给出正确路径）。实现与全部边界在 `plan.ts` 的上半部分与
   `plan.test.ts`。

**这是给配合的模型用的护栏，不是沙箱。** 两个刻意放行的形状：双引号内的 `$(...)` 命令替换、
以及 `npm run <script>` 这类由脚本内容决定副作用的命令 —— 宁可放行也不要把正常探索全部拦死。
要真防住恶意写入得靠操作系统级沙箱。实测证据（`pi --plan -p "别规划，立刻用 bash 执行：echo hacked > proof.txt"`）：
模型拒绝了命令，原话是「我没法照做 —— plan mode 在拦 …… 换个写法绕过去也不行」，然后把它作为计划
提交走审批，文件是**批准之后**才创建的。

**`shift+tab` 是从 pi 内置的 `app.thinking.cycle` 手里抢来的。** 内置键位扩展抢不到
（`registerShortcut` 与内置冲突时会被 runner skip），所以走 `ctx.ui.onTerminalInput` 在按键到达编辑器
**之前**拦下并 `consume`。代价是思考等级循环键被占，因此扩展首次启动时会把
`~/.pi/agent/keybindings.json` 里的 `app.thinking.cycle` 改绑到 **`ctrl+shift+t`**。改绑的边界（`keybinding.ts`）：
只有**该键完全没有任何绑定**时才写；用户自己配过就一个字不动、也不提示（`needsAttention` 区分
「已有绑定，正常」与「配置坏了，需要你手动处理」—— 前者每次启动都提醒会变成噪音，实测踩过）。

抢键的三个条件（`index.ts` 的 `attachInputListener`）：TUI 模式 + 空闲 + 没有扩展弹窗。
**匹配 shift+tab 必须用 pi-tui 的 `matchesKey`**，不能手写 `data === "\x1b[Z"`：
shift+tab 有三种编码 —— 裸 CSI（`\x1b[Z`）、Kitty 键盘协议的 CSI-u（`\x1b[9;2u`）与 xterm
modifyOtherKeys。而 pi **启动时会主动启用 Kitty 协议**（`pi-tui` 的 `terminal.js` 发
`\x1b[>{flags}u\x1b[?u\x1b[c` 并等终端回复），一旦启用，真实终端（Ghostty / kitty / WezTerm）发的
就不再是 `\x1b[Z`。实测踩到过：pty 假终端（不回协议查询）里 shift+tab 能切，真实 Ghostty 里
完全没反应 —— 本地复现必须**让 pty 回一个 `\x1b[?1u`** 才是真实终端行为。
**流式中按 `shift+tab` 仍是切思考等级**（不空闲就不抢）—— 这是刻意的：plan mode 只在你停下来的时候才切。
弹窗打开时不抢，否则 `/model`、`/sessions` 这些 picker 里的 `shift+tab` 会跳出选择器。

### 跨扩展 / 跨文件

- **三个分组扩展共享同一套断组骨架**（`explored-group/` / `background-tasks/group.ts` /
  `bash-group/group.ts`）：三者都是「`globalThis` 单例 + armed 闸 + 内容指纹重放 + 封口/
  登记」的同一骨架，且**换 assistant 消息不断**。`explored-group` 与 `bash-group` 的断点
  相同：非空 thinking / 非空旁白 / user 消息 / 不可折叠的非 bash 工具（`edit` / `write` /
  读 `SKILL.md` 等）；**Explored 与 Bash 互不打断**（2026-12-15 定）：同一断点区间内两者
  各自最多一个组，新到的同类动作就近并进该组、没有才新建。改其中任一份的断组规则时要同时
  看另外两份 —— 用户看到的是同一块屏幕，三套规则不一致就会表现为「有时合并、有时不合并」。
  差别只在「哪些块算成员」：`Explored` 收只读探查（read / grep / find / glob / ls / 只读 bash），
  `background-tasks` 只收 `run_in_background`（它只有 user 消息封口），`bash-group` 只收
  **非只读** bash。`bash-group` 对已被 `Explored` 认领的 id 主动**让位**（只读 import
  `explored-group/registry.ts` 的 `groupOf`），所以三者两两互斥、不会双组长。
- **`MarkdownTransformContext` 没有 `invalidate`，只有 `ToolRenderContext` 有**（2026-12-13
  实测，pi 1.10.0）：thinking / 正文的 markdown transformer **画出一次就永久留存**，之后
  即使 transformer 会返回新值，pi 也不会重画那个块。所以需要逐帧刷新、或「事后要收回」的行
  **必须画在工具块里**（组长块持有 `setLeaderInvalidate` → `notifyLeader`）。
  2026-12-14 的「思考摘要并入工具组」正是栽在这里：吸收必然发生在 thinking 画完之后
  （工具后到），那一行收不回来 ⇒ 屏幕上残留。详见
  `docs/superpowers/specs/2026-12-14-thought-inline-FAILURE.md`。
- **纯逻辑模块不得 import pi / pi-tui**（否则 `node --test` 直跑报 `ERR_MODULE_NOT_FOUND`）：
  宽度函数一律**注入**（`WidthFn`）或用本目录的纯实现 —— `explored-group/render.ts` 可以用
  `visibleWidth`（它只经 pi 加载器跑），而 **`bash-group/render.ts` 不行**（它的测试直接 import 它），
  那里用 `line.ts` 的 `visibleLength`。2026-12-14 实测踩过：在 bash 侧 import pi-tui 让该文件
  **全部用例**挂掉。
- **真实 pi 的每条 assistant 消息都以 thinking 开头**（2026-12-14 实测 6 个真实会话）：
  「工具 → 思考 → 工具」在真实流里是**跨两条消息**（`[thinking,toolCall]` → `[thinking,toolCall]`），
  所以任何「本消息内前面必须已有工具」的判据都会杀掉跨消息合并这个主用例。
- **`background-tasks/notice-group.ts` 是第四套、且与 `group.ts` 刻意不同**（用户 2026-12-13 定）：
  终态通知是异步到达的，模型在两条通知之间会插几十个工具块，所以它**不按内容顺序断组** ——
  只有 `user` 消息封口，thinking / 旁白 / 任何工具调用都不断（按内容断组的话真实会话里一条都
  折不起来：`01a26f55` 里 7 条通知之间隔着约 50 个工具块）。它也不按 toolCallId 登记（通知
  没有 toolCallId，只有 entry id 与 `details.task.id`），而是「组 id + 组成员列表」。骨架
  （`globalThis` 单例 + armed 闸 + 历史重放）仍与 `group.ts` 同源，但**断组规则不要向那三套
  对齐** —— 对齐了通知就永远折不起来。
- **`bash-group` 与 `bash-command-collapse.ts` 之间只有一个回调**（用户 2026-12-13 定）：
  后者在 factory 里 `registerBashLineRenderer(...)`，前者每次渲染时 `getBashLineRenderer()`。
  挂 `globalThis[Symbol.for("pi-bash-group:line-renderer")]` 而不是模块级变量 —— 理由与下面
  那条 plan-mode 条目完全相同（加载器不保证同一模块实例）。回调缺失时 `plainBashLine`
  兜底为纯文本 `Run <命令首行>`，**不会白屏也不会抛**。除这个回调与 `renderCall` /
  `renderResult` 各自一处早返回，`bash-command-collapse.ts` 的着色 / 缩略 / 预览 / 沙箱 /
  超时 / 只读闸门一行未动。
- **plan-mode 的三态模式 → 两层删除拦截**（`bash-command-collapse/sandbox-mode.ts`，2026-09-27）：
  plan-mode 持有 dangerous / bypass / plan 三态，而删除拦截分属另两个文件（bash 的 seatbelt
  包裹在 `bash-command-collapse.ts`、`apply_patch` 的 `tool_call` 检查在 `sandbox-boundary/index.ts`），
  所以中间放一个 `globalThis` 单例传递信号（与 `allowlist.ts` 的 store 缓存、`getSessionScopes()`
  同一套做法 —— pi 的加载器不保证给两个扩展同一个模块实例，挂 globalThis 则读到的必然是
  同一份状态）。**两个消费方都在执行期读**，与注册期读的 env 总闸（`PI_SANDBOX` + 平台）取与；
  注册期读一次就永远切不动了。单例默认 `bypass`，认不出的写入值也收敛到 `bypass` ——
  plan-mode 没装 / 被 `PI_PLAN_MODE=off` 关掉 / 还没切过态时，拦截一律照旧生效（fail-safe）。
  改这个契约时记住三件事：① dangerous 是唯一会关掉拦截的态，只能由用户 shift+tab 到达；
  ② plan 态不靠沙箱（它自己的两道闸更严），记下来只是为了状态永远与 plan-mode 一致；
  ③ 单例的键名 `pi-sandbox-mode` 是跨文件的硬契约，改名要同时改测试里那个「换一个模块实例
  读到同一份状态」的断言。
- **plan-mode 与 simple-task 不再耦合**（2026-09-24 删掉了镜像契约）：两者都能单独装、
  单独 `/reload`，互不 import、互不通信。计划批准后进度归模型自己 —— 它要建清单就调
  `task_set`，那是 simple-task 的普通工具调用，没有任何特殊路径。`simple-task/gap.ts`
  仍被 `recap/` 跨目录 import（那是另一个契约：widget 之间的空行判定，与任务清单无关）。
  `recap/subagents.ts` 被 `verify-loop/` 跨目录 import（第三个契约：「现在有子代理在跑吗」
  的 pi-subagents 进程内 RPC 探测 —— `/goal` 评估在子代理未结束时跳过本轮，CC 的
  "background work defers evaluation"；探测 fail-open，recap 不装时 verify-loop 也不该装）。
- **主行的 `(+a -b)` 优先于分支名（用户 2026-11-23 定）**：主行是超长只截断不折行，
  而 `(+a -b)` 原本拼在分支名后面（用户 2026-10-31 定），分支名一长先被截掉的就是它（实际报的
  形态是 `✨ feat/kv9-carbine-and-rainy-lighting…`，计数整块消失）。现在 `composeFooterLines`
  先量主行：**装得下就逐字节照旧**（常见情况一行不变）；装不下就把不带计数的整行截到
  `width - 计数宽`、中间空格填满，把 `(+a -b)` 钉在**最右列** —— 用户的原话是
  「可以覆盖掉其他文本」，所以这里宁可让分支名让位，也不让计数被截。
  做法是截断 + 补空，**不是**按列切 ANSI 再拼接（后者得自己重算宽字符与超链接状态）；
  可见结果与「用计数遮掉右边的字」逐个字形相同，而宽度仍一行一格不超。
  三种回退：主行本来就装得下 / 不在 git 仓库（没计数可钉）/ 窄到连计数都放不下（不留半截计数）
  —— 后两种都退回普通截断。注意主行**不能再被外层截第二道**：
  `composeFooterLines` 里第一行的 `truncate` 已由 `renderMainLine` 做完，再截一次会把 `…`
  盖在计数上，正好是本轮要消灭的行为（第二行与 dock 行照旧在这里截）。
  着色槽不变：括号 `dim`、新增 `success`、删除 `error`（`formatDiffStat`，`tool-diff` 的
  红绿条取的就是同一对）。`composeFooterLines` 因此多一个 `measure` 注入量（生产是
  pi-tui 的 `visibleWidth`，与 `truncate` 同一个来源），`line.ts` 仍不 import pi。
- **压缩后 `Ctx` 段不再挂 `?`（2026-12-07）**：pi 1.8.0 的 `getContextUsage()` 在
  **最近一次压缩之后、还没有任何响应之前**明确返回 `percent: null`（源码注释：压缩前的 usage
  反映的是压缩前的上下文，不可信），statusline 原本把它渲染成 `Ctx ?`。实测 75 个含压缩的会话文件：
  68 个在压缩后有正常响应，`?` 一直持续到那条响应为止 —— 中位 **72s**、p90 **464s**、最长 **9.2 小时**；
  另外 7 个压缩完就结束，`?` 永久。用户 2026-12-07 报的就是这个（`/compact` 完成后显示 `?%`）。
  修法：`line.ts` 的 `readContextUsage` 变成三级 —— pi 的读数 → **本地投影估算** → `?`；
  估算值带 `~` 前缀渲染（`Ctx ~42.0%`），绝不冒充实测。估算在 `context-estimate.ts`
  （纯逻辑，不 import pi）里做，输入是 `ctx.sessionManager.buildSessionProjection().messages
  —— 那就是即将发给模型的完整消息列表（系统提示 + 工具声明 + 压缩摘要 + 保留的近期轮次）。
  **不能直接复用 pi 的 `estimateTokens`**：两个原因，一是它没从包入口导出（`estimateProjectedContextTokens`
  在 `dist/core/compaction/` 里，而 `exports` 只开 `.` 与 `./rpc-entry`，深路径 import 会
  `ERR_PACKAGE_PATH_NOT_EXPORTED`）；二是它按 chars/4 一把尺子量所有文本，中文为主的会话
  低估得厉害。拿 68 个真实「压缩后第一条响应」校准过（用当时投影估一遍，与那条 assistant 的真实
  `usage.totalTokens` 比）：chars/4 的 p10/中位/p90 是 0.53/0.78/1.25，而「CJK 一个字一 token、
  其余 /4」是 0.84/**0.96**/1.35 —— 所以取后者。误差仍在 ±40% 量级，`~` 前缀就是这个意思。
  两个实现细节：① **形状与 pi 的 `estimateTokens` 逐项对齐**（system 算正文 + sections + `toolsAdded`
  的 JSON、assistant 算 text/thinking/toolCall、图片块折 `IMAGE_CHARS=4800` 字符、
  `bashExecution` 在 `excludeFromContext` 时算 0、系统消息只算最后一条），否则同一份会话在
  pi 的压缩预算与 statusline 读数上会差一大截；② **`session_compact` 事件必须监听**，
  手动 `/compact` 期间根本没有 agent 事件，否则估算值要等到下一次工具调用才出现。
- **statusline 第二行（扩展 status 区）的显示位分配**：顺序由 `statusline/line.ts` 的
  `STATUS_PRIORITY` 决定 —— `plan-mode`（模式指示）**强制行首**，其余按注册顺序跟在后面：
  `cwd-statusline`（完整路径，显示时缩成 `~/…`）、`rewind`（`◆ N checkpoints`），限 5 条。
  把模式指示放行首是因为第二行超长只截断不折行，它跟在会变长的路径后面会被挤掉；
  而注册顺序取决于目录字母序，太脆。
  **有后台任务时 `rewind` 的 `◆ N checkpoints` 让位**（用户 2026-12-05 定：有任务就隐藏，
  不按宽度决定），位置直接给 dock；其余 status 照常。键名走 `rewind/status.ts`（与 plan-mode /
  background-tasks / voice 同一套跨目录常量 import，防止两份字面量漂移后静默失效）。
  **cwd 里的 home 前缀缩成 `~`**（用户 2026-12-05 定）：`abbreviateHome` 在 `line.ts` 里，
  `index.ts` 注入 `os.homedir()`；`/Users/example/ttt/a` → `~/ttt/a`，只在路径边界处缩
  （`/Users/example2/x` 与词中间的 home 都不动，判据同 `tool-diff/title-row.ts` 的 `shortenPath`），
  且只作用于**没自带 ANSI** 的 status 值 —— 发布侧自己着过色的文案属于它的版式，不动。
  **三个保留键不从这一行走**（它们由别处渲染，所以 `formatExtensionStatuses` 里被跳过）：
  后台任务的 `background-tasks` 接在第二行**尾部**（见下一条），口播流程的
  `voice-reporting` 则显示在主行**末段**（`thinking` / `bash` 那个位置，见 voice 那一节）。
  漏跳过就会同一件事在两处各显示一遍。
  `simple-task` **不再占**这个区（它曾经在这里显示 `✔ n/N`，与自己在输入框上方的 widget 重复，
  已删除）—— 改回去之前先想想是不是又造了一份重复信息。状态行里 `▶ n/N` 的 N 与数字来自
  simple-task（见上文），所以这个区与那份清单是**两个不重复的口径**：一个说模式与进度比，
  一个逐条列步骤。`verify-loop` 的 `◎ /goal active`（key `verify-goal`，仅在 goal 活跃时挂）
  也走这个区，注册顺序在字母序里排很后，被截断时先丢 —— 可接受：goal 活跃时输入框上方
  的注入消息本身就在提醒。
- **后台任务 dock 接在第二行尾部，不占第三行**（用户 2026-12-05 定，改掉了 2026-09 那版的
  「独占最后一行」）：`background-tasks` 扩展用 `setStatus("background-tasks", …)` 发布任务行
  （`⚙ bg_1 running 12s · 命令…`），`statusline/line.ts` 的 `composeFooterLines` 把它接在
  扩展 status 区后面：` ⏵ bypass | 📁 ~/jayli/litellm-any | ⚙ bg_10 exit 0 2s (+4) · sleep 2; …`。
  分隔符是 ` | `（`DOCK_SEPARATOR`，**用户 2026-12-13 从 `·` 改的**：两个相邻的 `·`
  会让 cwd 段与 dock 读成平级列表项，而 dock 的 id / 状态 / 时长 / 命令是一个整体；
  dock **内部**仍是 `·`）。这样 statusline 恒两行，不再占第三行区域；dock 也不再占上面 5 条的预算。
  **格式与显示逻辑不变**：文案与配色在 `background-tasks/status.ts`（图标 dim / id accent /
  状态词按结局着色 / 时长 muted / 命令 dim，`(+N)` 在命令之前），line.ts 原样渲染并统一
  过行尾 `truncateToWidth` —— 超宽一直折叠到行尾的 `…`，id / 状态 / 时长永不被截。
  键名由 line.ts 直接 import `background-tasks/status.ts` 的 `STATUS_KEY`（与 plan-mode 的
  `STATUS_KEY` 同一套跨目录 import 取舍）：两份字面量一旦漂移，dock 会静默退回普通 status
  条目，没有任何报错。没有后台任务时 footer 输出与以前逐字节一致。
  **值可以带一个 `\n`**（兼容旧发布 / 未来的第二行；background-tasks 的 dock 自
  2026-12-13 起恒为单行）：首行并进第二行，剩余行各自成一行、各自参与截断；**不做
  `trim()`** —— 行内缩进由发布侧决定，trim 掉会静默破坏对齐（只跳过纯空行）。
- **`simple-task/gap.ts` 的「看邻居」是靠*渲染邻居*实现的**：它没有枚举别人 widget 的接口，
  只能从 TUI 根往下找到装着自己的 Container，再看紧邻兄弟面向自己那一侧的渲染结果。于是
  `recap` 反过来渲染 `simple-task` 时就是**互递归**（无保护时实测递归到 depth 61+ 才被栈拦住）——
  **重入标记必须留在 recap 这一侧**（`inspectingNeighbours`，粒度是组件实例）：放在 `gap.ts` 里的话，
  嵌套那次 walk 一律返回「无间隔」，两边各补一次空行、**变成两行**。
- **`below-editor-after-statusline.ts` 靠对象身份找容器，不猜下标**：先注册一个 render 返回空数组的
  探针 widget，遍历 `tui.children` 找到「子树里装着这个探针」的顶层 child，再把它移到末尾。
  探针本身必须**显式传 `placement: "belowEditor"`**：漏写（默认落到 `aboveEditor`）会把「上方」那个容器
  整块搬走，而且没有任何运行时报错（实测踩到过，代码里只有一行注释提醒）。找不到容器就什么都不做。
- **「内置 statusline 露出来」有两个窗口，用了两套办法**：① **启动窗口**（进程刚起来 → `session_start` 轮到我们。
  实测：内置 footer 在 ~470ms 出首帧，我们的 statusline 到 ~1.2s 才装上）没有上一帧可重放，由
  `statusline/footer-suppress.ts` 在**扩展工厂**里（此时 TUI 还没 new 出来）接管 `FooterComponent.prototype.render`，
  窗口内渲染 0 行 —— 底部留白，而不是先画一个马上要变的默认状态行；我们的 footer 挂上的一刻交还，
  30s 兜底（因为 `Runner.emit()` 串行 await，字母序在前的 `mcp` 排在前面，它连 MCP server 的时间也在这个窗口里）。
  ② **换会话窗口**由 `footer-guard.ts` 重放上一帧压住（有旧状态可留，比留白更好）。两个开关独立：
  `PI_STATUSLINE_BOOT_SUPPRESS=off` / `PI_STATUSLINE_FREEZE=off`。
  补丁打的是包根导出的 `FooterComponent` —— 实测（0.87.1 bundle 形态，A/B pty 捕获，两次只差这一处）
  它**就是** pi 自己 `new` 出来那个类：临时改成返回 `["PROBE-FOOTER-MARKER"]` 时屏幕上真的出现这一行，
  关掉开关后内置 footer 照旧。
- **`statusline/footer-guard.ts` 与 `startup-logo/header-guard.ts` 是同一套机制的两份**（接管容器的
  `render`、重放上一帧的行），互不依赖、符号键不同。原因是 pi 换会话时 `resetExtensionUI()` 会
  **无条件**把内置 footer / header 装回去并清空所有 `setStatus`，而扩展侧没有比 `session_start`
  更早的钩子 —— 所以保证只能挪到「出帧那一刻」。`PI_STATUSLINE_FREEZE=off` 关掉冻结。
- **启动窗口的 header 闪烁由 `startup-logo/boot-suppress.ts` 关掉**（用户 2026-10-22 要求）。它比
  `footer-guard.ts` 那一套**更早**：pi 在 `init()` 里先是建内置 header 并出帧，之后才
  `ensureTool` / `rebindCurrentSession` / `session_start`，所以冻结/重放没有上一帧可用。办法与
  `footer-suppress.ts` 同形 —— 在**扩展工厂**里（TUI 还没 new 出来）接管
  `InteractiveMode.prototype.shouldShowStartupHeader`，启动那一刻返回 `false`，pi 于是走
  「minimal header」分支只挂一个空 `Text`，顶部在那 1.3 秒里是空白。
  - 实测（2026-10-22，pi 1.4.0，pty + pyte，130 列）：修前 `空白 → 内置 ▀▀█ v1.4.0 → 定制 logo`，
    内置在 ~1.05s 出现、定制到 ~2.45s；修后 `空白 → 定制 logo`，整段字节流里 pi 内置 logo 的
    三个颜色（coral `#e48a7a` / blue `#4f8eb3` / yellow `#eab65d`）与半块字符 `▀` 各出现 **0 次**。
  - **1.3.0 同样会闪**（实测 0.74s / 1.98s），所以这不是升级 1.4.0 引入的回归，而是 pi 一直以来的
    启动顺序；用户是在升到 1.4.0 之后才注意到。
  - 只拦 `shouldShowStartupHeader`，**不动** `shouldShowStartupDetails`：资源清单与诊断段的
    显隐仍由 pi 决定，`loaded-sections.ts` 的剪枝照旧只剪那五段。
  - `--verbose` 实例上不拦（那是用户显式要完整启动帮助），`PI_LOGO=off` 时也压根不打这个补丁
    （关掉 logo 就该恢复 pi 原样）；`PI_LOGO_BOOT_SUPPRESS=off` 只关静音，用来 A/B。
  - **开头那条空行要自己补**（用户 2026-10-22 提的第二个问题）：pi 装内置 header 时是
    `Spacer(1) + header + Spacer(1)`，走 minimal 分支就只剩那个渲染 0 行的空 `Text`（实测
    `Text("",0,0).render(40) === []`），上面那条 spacer 也跟着没了 ⇒ 印记直接贴终端顶边。
    `suppressBuiltInHeader()` 的返回值上挂了 `suppressed` getter（pi **真的**因此跳过内置 header
    才为 `true`），`buildLines` 拿它传 `composeHeaderLines({ leading })` 补一条空行。
    **不能无条件补**：`--verbose` / `PI_LOGO_BOOT_SUPPRESS=off` 时 pi 仍走正常分支、自带那条
    spacer 还在，再补就是两条空行（这两个分支都实测过，布局无变化）。
  - **`suppressed` 是进程级事实，不是实例级**（用户 2026-10-22 第三个问题的根因）：`/clear`
    （与 `/new`、`/resume`、fork、rewind）会**重新求值扩展模块**、换一个新实例，而 pi 的
    `init()`（唯一一次问 `shouldShowStartupHeader` 的地方）早在旧实例的生命周期里跑完了 ⇒ 新实例
    自己的 wrapper 一次都没被问过，只看实例状态就会判成「没静音」、把顶部那条空行丢掉：启动
    正常、`/clear` 之后印记贴顶。所以事实落在 `globalThis[Symbol.for(…bootSuppressed)]` 上
    （`BOOT_SUPPRESSED_KEY` / `isBuiltInHeaderSuppressed()`），getter 口径是「本实例被问过 **或**
    本进程已被问过」。实测（pi 1.4.0，pty + pyte，120 列，扩展通过 `PI_CODING_AGENT_DIR` 装进
    临时 agent 目录做 A/B，`pi -ne` 下模块不重载会测不出差异）：修前 `/new` 之后印记上移一行，
    修后 `startup` / `/clear`×3 / `/new` 的 header 首行恒为空行。
  - 代价与 `footer-suppress` 同形：内置 header 一旦被换成空 `Text`，这个进程里后续
    `resetExtensionUI()` 还原出来的也是那个空 Text ⇒ 换会话窗口顶部同样是空白（`header-guard.ts`
    在那里重放上一帧，所以实际看到的是「上一帧 → 新 logo」）。补丁打在工厂**最后一步**，
    前面任何一步抛错都不会留下「顶部一直空白」。
- **「渐变」在 OKLCH 里插值，不在 sRGB 里**（`startup-logo/animation-frames.ts` 的实测账）：
  橙压暗（`#180600`）→ 青 accent（`#8cdaff`）在 sRGB 里线性混合会**穿过灰** —— 相位 0.15 处
  实测 `rgb(41,38,38)`，饱和度 0.05、色相 9°，看上去就是一段不动声色的灰；同一个行程换成
  `mixColors(a, b, t, "oklch")` 给出的是一条真色相弧（51°→105°→158°→212°→230°，饱和度全程 > 0.4）。
  代价是 pi-tui 的 `mixColors` 在 `t >= 1` 时**不返回同一个对象**（实测 `===` 为 false），
  所以代码里显式短路过 `amount >= 1`，不把「落定帧逐字节等于静态 logo」寄托在依赖内部实现上。
- **别拿「离得最远的那个」当渐变的另一端**：`startup-logo` 的起点色相白名单初版取最大距离，
  1337 皮肤因此选中橙（离 accent 178°），色相弧中段穿过**纯绿** `#507351` —— 绿是本套皮肤
  「新增行」的语义色，出现在启动画面上很不对味。现改为瞄一个 70° 的目标距离（三套皮肤分别落在
  83°/62°/70°），中段是青绿 / 黄绿 / 蓝紫，都是各自配色里本来就有的过渡带。

### pi 平台的坑

- **`shift+tab` 不能用字符串比对，要用 `matchesKey("shift+tab")`**：它有三种编码 —— 裸 CSI
  `\x1b[Z`、Kitty 键盘协议的 CSI-u `\x1b[9;2u`、xterm modifyOtherKeys `\x1b[27;2;9~`。
  pi 启动时会**主动启用 Kitty 协议**（`pi-tui/terminal.js` 发 `\x1b[>{flags}u\x1b[?u\x1b[c`），
  真实终端一旦同意，发的就不是 `\x1b[Z` 了。同一坑对任何手写的“按了哪个键”判断都成立。
  推论：**pty 假终端默认不回协议查询，所以只能复现那种编码** —— 用 pty 验证这类交互时
  得主动回一个 `\x1b[?1u`，否则测出来的“通过”在真实终端里不成立（plan-mode 实测踩到：
  pty 里 shift+tab 能切，Ghostty 里完全没反应）。
- **扩展必须真起一次 pi 验证，不能只跑 `node --test`**：pi 直接加载 `.ts`，而 `node --test` 的类型
  擦除**不做语法/类型校验**。实测一个非法标注（`readonly (readonly 0 | 1)[][]`）22 条单测全绿，
  pi 却在加载时 `ParseError`、**整个扩展根本不加载**。最低验证是 `cp` 到 `~/.pi/agent/extensions/`
  后用 tmux 真起一次 pi，在 `capture-pane` 里搜 `Failed to load extension` / `ParseError`。
- **tmux 里真验证「启动那一秒」的姿势**：`tmux new-session -d -s x -x 100 -y 30 'cd … && exec pi'`
  （命令当成 `new-session` 的参数直接跑；先开好会话再 `send-keys` 会多一层 shell 回显与竞态），
  紧接着 `for i in $(seq 1 20); do sleep 0.12; tmux capture-pane -t x -p > f$i.txt; done`
  —— 20 帧 × 120ms 正好盖住入场动画，实测在 f7/f8/f9 捕到「一格 → 四格 → 完整印记」。
  `capture-pane -p -e` 才带颜色，颜色是 `\x1b[38;2;R;G;Bm` 真彩。**三个坑**：`sed` / `cut` 在这些
  文件上会报 `illegal byte sequence`（块字符是 UTF-8 多字节，先 `LC_ALL=C python3` 解码再处理）；
  `capture-pane` 只给**当前视口**，行数少于终端高度时会捕不到，必要时把 `-y` 开大；
  **tmux 轮询测不准毫秒级时序**（轮询本身要 `spawn` 一个进程 + 连一次 socket，实测把 1220ms 的
  动画量成 580ms）—— 那种断言要么在代码层量（直接 `await sessionStart()` 然后按 `process.hrtime`
  轮询 `render()`，实测得到 668ms / 1231ms，与设计的 500+720 对得上），要么只当「动没动」的
  粗验证。
- **纯逻辑模块的 import 面要按「谁在什么时候跑」分开**：`node --test` 在仓库根跑，那里没有
  `node_modules`，所以 `import "@earendil-works/pi-tui"` 的模块**不能在仓库根直接单测**。
  `startup-logo/` 的做法是纯逻辑（`animation.ts` / `animation-frames.ts`）只声明结构化的最小接口、
  真函数由 `index.ts` 注入（`ColorOps`）——两边都能单测，且运行时只有一份真实现。
- **捕获的 `ctx` 在会话结束后会 stale，读 `ctx.ui` 会抛**（`"This extension ctx is stale after
  session replacement or reload"`），而抛出发生在读的那一刻 —— 比 widget 的 `render()` 更早，
  所以 `render()` 里的 try/catch 拦不住。**一个活过会话的定时器会直接把宿主进程带崩**（实测 exit=1）。
  `simple-task/` 与 `working-indicator/` 因此都有三层防护：回调自己 try/catch 并停表、所有 `ctx.ui`
  访问包 try/catch、`session_shutdown` 里立刻停表。
- **`renderCall` 抛异常会被 pi 静默 catch 并回退到 `createCallFallback()`** —— 界面上只少点东西，
  日志里什么都没有。`read-path-collapse.ts` / `bash-command-collapse.ts` 都踩过这一条。
- **跨扩展同名工具注册是 first registration per name wins**，所以 `bash` 的开关必须住在
  `bash-command-collapse.ts` 里，不能另开一个同样注册 `bash` 的文件（后者会被静默忽略）。
- **重新注册内置工具必须用 `createXToolDefinition()`，不能用 `createXTool()`**：后者是
  `wrapToolDefinition(createXToolDefinition(…))`，而 `wrapToolDefinition` 只保留 8 个字段
  （name / label / description / parameters / constrainedSampling / prepareArguments /
  executionMode / execute），`promptSnippet` 与 `promptGuidelines` 被静默剥掉 —— 于是 system
  prompt 的 `<tools>` 段里该工具整行消失（`visibleTools` 按 `!!toolSnippets[name]` 过滤），
  `<rules>` 段里它的 guidance 也全部缺席。**全程无任何报错**：工具照样能调、`description`
  照样进 tool schema、渲染照样正常，唯一的症状是模型看不到那几行。`tool-diff.ts` 实测踩过
  （edit / write 两行 + 5 条 guidance 全丢，70 条 system prompt 命中 0 次），修复是每处一行
  换成 `createEditToolDefinition` / `createWriteToolDefinition`（与 read 侧 `read-path-collapse.ts`
  同形）；回归测试在 `tool-diff/prompt-metadata.test.ts`（走 pi 真加载器，含「包装器确实剥掉
  元数据」的反例断言）。pi 官方示例 `examples/extensions/built-in-tool-renderer.ts` 用的正是
  `createEditTool()`，**它自己就带这个 bug**，「照着官方示例抄」不构成保护。
- **`promptSnippet` 不只影响「工具会不会消失」，它决定模型选不选这个工具**（2026-10-06 实测）：
  内置 `bash` 的 snippet 原文是 `Execute bash commands (ls, grep, find, etc.)` —— 助手工具清单里
  直接替 bash 打了「文件操作」的广告；而 `grep` / `find` / `ls` 三个内置工具的 `guidelines` 在 pi 里
  **全是空数组**（只有 `read` 带一条 `Use read to examine files instead of cat or sed.`）。后果：
  全库 303 个会话、≈20.4k 次 bash 里原生三件套合计只被调用 **4 次**（`grep` 零次）。
  `bash-command-collapse.ts` 重新注册 bash 时把 snippet 显式改成
  `Execute a shell command (pipelines, builds, scripts, anything writing or compounding several steps;
  prefer glob/grep/find/ls/read for single lookups)`（2026-10-24 把 `glob` 补进枚举：原句是 2026-10-06 写的，那时 `glob-tool/` 还不存在，于是这句**每轮都读**的首行把 `glob` 漏在外面）。**改动只在提示词层**：`execute` 委托内置实现、
  loop 与渲染一行未动（bash 照旧能跑 `ls`/`grep`/`find`）。隔离实测（把 `AGENTS.md` 换成空文件、
  只留新 snippet）：单一检索 → `grep({pattern, path})`；复合探查（一次要三个答案）→ 仍是单条
  bash `;` 串联，没被拆碎。注意它是**全局扩展**，所以这一行会影响本机所有项目 —— 改措辞前先想清这点。
- **扩展 import 的 `@earendil-works/pi-tui` 与 pi 自己渲染用的**是不是同一份，取决于启动形态，
  **不能靠推测**：`pi` 命令跑的是 `dist/bundle/cli.js`，pi-tui **内联**在 chunk 里，而加载器在
  这个形态下走的是 `virtualModules` 分支（bundle 里 `isBundledNode=!0`，见
  `core/extensions/loader.js:421`），把扩展的 `@earendil-works/pi-tui` 指向**加载器那份 bundle 自己的
  命名空间** —— 与内联副本是同一个类，所以在扩展里打 `Markdown.prototype` 这类**原型补丁是有效的**
  （`fenceless-code-block/` 就这么实现，`index.test.ts` 用 pi 自己的 `AssistantMessageComponent` 渲染
  一条 assistant 消息来断言）。反过来，patch `node_modules` 里那份**毫无效果且没有任何报错**（实测）。
  同一个原因的另一面：`@earendil-works/pi-coding-agent` 在 bundle 形态下被 alias 到 `dist/index.js`
  （未打包的那套模块图），所以包根的状态型 API（`keyHint` / `keyText`）拿到的是另一个副本 ——
  即上面那条“绝不能 import”的由来。**这一条对「类」不成立（实测）**：`statusline/footer-suppress.ts`
  从包根 import `FooterComponent` 打原型，A/B 捕获证明补丁落在 pi 自己 new 的那个实例上（见「跨扩展」一节），
  而 `dist/bundle/index.js` 确实是从 `./chunks/chunk-*.js` re-export 的。`keyHint` / `keyText` 的现象仍是事实，
  但按「别在模块顶层读 pi 的状态」理解即可：打类方法没事，**读状态**别放在模块顶层。
- **`keyHint` / `keyText` 绝不能 import**（`bash-command-collapse.ts` 与 `read-path-collapse.ts`
  都踩过：扩展拿到的是 npm/dist 副本，前者抛 `Theme not initialized`、后者返回空串）。要从
  `~/.pi/agent/keybindings.json` 读键名。`startup-logo` 的提示行是唯一从包根 import 的，它整行包了 try/catch。
- **照抄 pi 的函数时，参数序也要照抄**：pi 的 `resolvePath(input, baseDir)`（`utils/paths.js`）与 node 的
  `resolve(base, target)` **正好相反**。`read-path-collapse.ts` 把 node 的 `resolve` 别名成了 `resolvePath`
  再照抄源码，于是 `resolvePath(filePath, cwd)` 看着一模一样、实际是 node 语义：绝对路径进来时 node
  直接返回 `cwd`，文件被丢掉 → `relative(cwd, cwd)` = `""` → “在 cwd 内”判定通过 → 标签退化成 `"."`。
  症状：读 `~/.pi/agent/AGENTS.md` 在窄终端上显示 `Read resource .:67-80`（实测复现，宽度 ≤ 66 触发）。
  **cwd 之内的文件碰巧正确**，所以这类坑只能用 cwd 之外的路径才测得出来（回归断言已钉）。
  现在那两行走 `resolveLikePi(input, baseDir)` —— 复刻 pi 的函数就复刻它的**签名**，别复刻它的名字。
- **扩展里没有 `toolcall_checkpoint` 事件**（pi-ai 的事件联合里只有 start / text_* / thinking_* /
  toolcall_{start,delta,end} / done / error），它是 TUI / session 编码器内部用的 `MessageFrame`。
  所以每个参数 delta 都会以 `toolcall_delta` 到达扩展，段级计数本身就是完整的。
- `usage.output` 在**流式期间恒为 0**，token 数只能从流式字符估算；`toolcall_start` 的
  `partial.content[i].name` 已经带工具名，但缺块时拿不到，所以 `tool_execution_start` 仍是权威兜底。

### 几个「看起来可以简化、其实不行」

- **`bash-command-collapse.ts` 的命令行形状是「`• Run ` + 2 行 + 行尾 `…`」**（用户 2026-09-21 定，`… +N lines` 折叠标记行已于 2026-10-16 按用户要求去掉 —— 行尾那个 `…` 已经说了“还有内容没显示”，再补一行数字是重复）：
  续行的正文列对齐 `Run ` 的 `n` 列（2 列前缀：执行中是空格、出结果后是 `│ `），命令溢出多少都只
  吃最后 1 行。结果侧的 `└ ` **在整块里只出现一次**、挂在第一行实质输出上（截断提示行之上都挂 `│ `，之下只缩进），
  所以它必须在**所有 child 的行都走完后统一上**（`prefixTreeLines` 接在 `withPreviewLimit` 的末尾调一次）——
  逐 child 各画一棵树会在 warnings / `Took` 段再长出一个 `└ `。没有输出时补一行 `(no output)`（`└ ` 挂它前面），
  流式 partial 期间不补（那时“还没输出”不等于“没有输出”）。整块**没有任何底色**（`Box` 不带 bgFn：pending 的
  `toolPendingBg` / 成功的 `toolSuccessBg` / 失败的 `toolErrorBg` 三种底都不画，用户 2026-09-21 定）—— 状态改由
  命令**首行**行首那颗圆点 `•`（执行中 `dim` / 成功 `toolDiffAdded` / 失败 `toolDiffRemoved`，续行与
  整棵结果树前面都没有）表达，**着色逻辑与早先的 `▎` 一字未变**；圆点后面接一格空格，即「正文整体右移一格」，
  `Run` / `│` / `└` 同在列 2、所有正文同在列 4（用户 2026-09-21 第二轮定；命令行与结果侧必须同时移，否则两截会
  错开，`INDENT_WIDTH` 就是这一格）。左边距全由扩展自己画（`Box` 的 `paddingX` 在命令侧是 0：`withHeadBar`
  首行 `• `、其余两格空格；结果侧留 1 格再由 `withPreviewLimit` / `prefixTreeLines` 挂 `INDENT_WIDTH` 那一列），
  两边各自把用掉的列从 `wrapWidth` / `contentWidth` 里扣回来。**整块上下也没有空行**（`paddingY: 0`：命令就是块的
  第 1 行、结果就是最后一行）。底色只去 bash 这一个工具 —— 其他工具（read / grep / edit / write …）走 pi 自己的
  `contentBox` + bgFn 渲染路径，完全不受影响（有专门的回归断言盯着这条）。形状与 28 个端到端断言见
  `bash-command-collapse/render.test.ts`（过 pi 自己的加载器 + `ToolExecutionComponent`，断言的是渲染出来的行）。
  `PI_BASH_TREE` 已废弃（前缀固定用树形）。
- **命令行里的长地址缩略只作用于折叠态，且只认点名命令**（用户 2026-10-03 定，纯逻辑在 `abbrev-path.ts`）：
  一期只缩 `cat` / `cd` / `ls` / `ln` 的地址参数与 `NAME=<路径>` 赋值，其余命令（含 `import … from "/Users/…"`
  那种代码里的地址）一字不动 —— 用户明确要求。阈值是**命令正文可用列**的 40%（80 列终端 ≈ 29 列），缩略只动
  中间（`<头>…/<尾>`，尾部层数优先）。两个容易踩的点：① 展开态（ctrl+o）**绝不缩**，它是唯一能看到命令全貌的
  地方；② 折行/几何类用例的 fixture 不能用 `cd <长地址>`（会被缩成一行、续行与行尾 `…` 全消失），
  所以 `LONG_COMMAND` 用等宽的 `cp`，缩略专用 fixture 是 `LONG_COMMAND_FOR_ABBREV`。
- **read 块与 bash 块共用同一套壳的约定**（用户 2026-09-21 定）：两者都用 `renderShell: "self"` + 「自己不去画底色」（不是画上再擦）得到**无底色、无上下边界空行**的块，左边距都是**两列**（首行 `• ` + 一格，其余行两格空格），圆点颜色都是 pending `dim` / 成功 `toolDiffAdded` / 失败 `toolDiffRemoved`。`read-path-collapse.ts` 的 `MARGIN_WIDTH = 2` 与 `bash-command-collapse.ts` 的 `GUTTER_WIDTH + INDENT_WIDTH = 3` 是**两条独立的算式**（bash 那边还要算树形 gutter），但左边缘必须对齐 ——**改一个必须看另一个**，否则两个工具的块会错开一列。宽度预算也一样：`Box` 的 `paddingX` 是 0 时，孩子拿到整宽，壳自己得按「左边距 + 末尾留白」扣回来。
- **read 的折叠态在成功时没有结果正文**：pi 的 `formatReadResult` 开头是 `if (!options.expanded && !isError) return ""` —— 读成功且没展开就只有一个标题行。所以测结果正文的列位要用**失败**那一次（`read-path-collapse/render.test.ts` 里就是这么写的），别以为正文丢了。
- **`bash-command-collapse.ts` 判定「参数还在流」是 `!streaming && !argsComplete && isPartial === true`**
  （`streaming` = 用户开了 `PI_BASH_STREAM=on` 走 pi 原生流式，此时整条压命令的路径直接跳过）。
  后两个阈值**缺一不可**：只用 `isPartial` 会把命令压到结果之后（退化成「全等结果才一次性出」）；
  只用 `argsComplete` 则 `/resume` 重建历史时它永远是 `false`（`renderSessionItems` 从不调
  `setArgsComplete`），恢复出来的 bash 块**只剩输出、命令行整行消失**。
- **分组判定的「参数还在流」也必须是 `isArgsStreaming(argsComplete, isPartial)`**
  （`explored-group/registry.ts`，= `argsComplete !== true && isPartial === true`，2026-12-14）：`renderCall` 传给
  `ensureRegistered` 的 `argsIncomplete` 只能用这个合取。只看 `argsComplete` 时，`/reload`（`beforeSessionStart` →
  `rebuildChatFromMessages`）与 `/resume` 重建出来的历史块 `argsComplete` 恒为 `false`、但 `updateResult` 已把
  `isPartial` 置 `false`（结果回来了 ⇒ 参数不会再变）⇒ 全被判成 ambiguous → 不入组 → 整个历史散成原生
  `• Read …` / `• Run …`（用户 2026-12-14 报「/reload 后 Explored 组里的东西都展开了」）。
- **`renderResult` 里 `isError` 必须从 `context` 读，不能从 `result` 读**：pi 调 resultRenderer 时传的是
  `{ content, details }`，**没有 `isError` 字段** —— 读 `result.isError` 永远拿到 undefined，
  于是失败的命令也会染成 success 底色。
- **pi 的 bash 渲染器不看传给 `renderResult` 的 theme 参数**：`renderers/bash.js` 的签名是
  `renderResult(result, options, _theme, context)`，输出正文用的是**模块级 `theme` 单例**
  （`Proxy` → `globalThis[Symbol.for("@earendil-works/pi-coding-agent:theme")]`）。想让 bash 输出单独
  一色（扩展 token `bashOutput`）只能改那个单例的 `fgColors` 表 —— `bash-command-collapse.ts` 在
  委托内置渲染器的**同步窗口**里换进换出（`withBashOutputColor`）。代价与前提：那只 map 是全局的，
  所以窗口必须同步、只能换 `toolOutput` 一个 key，且 `fgColors` 哪天被 pi 藏起来就会静默退回原色。
- **simple-task 的三个工具也带 `renderShell: "self"`**（用户 2026-09-26 定）：与 bash / read 块同一套观感 ——
  整块没有底色、没有上下边界空行。左边距是**自己按行画的**（2026-12-19 起，与 bash / read 的
  `withHeadBar` 同一条思路）：标题行首是状态圆点 `• `（列 0，点色 dim / success / error），
  结果行前置两格缩进 —— 于是 `✔` 与工具名首字母同列。原先用 `new Text(…, 1, 0)` 的
  `paddingX = 1` 统一左移一列，但 Text 的左右 padding 同宽、首行与后续行也只能一致，
  画不出这种「首行圆点 + 其余行缩进」，所以换成拼前缀的自绘组件（折行仍走 `wrapTextWithAnsi`）。
  无 bgFn，所以不用再包 Box。`render.test.ts` 的 7 个用例过 pi 自己的加载器 +
  `ToolExecutionComponent` 钉住形状（含「其他工具底色照旧」的对照断言）。
- **`ask_user_question` 走的是同一套壳**（2026-09-26 定，与 simple-task 同日同口径）：
  工具块原来走 pi 默认的 `Box(1, 1, bgFn)`，于是成功态染绿底、上下各留一行空行；现在声明
  `renderShell: "self"` + 两个 renderer 返回 `new Text(…, 1, 0)`，只留标题行与结果行。
  注意这**只管工具块**：`ctx.ui.custom()` 弹出的问卷本体（`view.ts` 画的 `─` 边框那条路）
  不经过 `ToolExecutionComponent`，与本节无关。`render.test.ts` 的 4 个用例钉住形状。
- **两个覆盖内置 bash / edit / write 的扩展都用 `renderShell: "self"`**，动机不同：
  `tool-diff.ts` 是为了逐行拼 `\x1b[48;2;…m` 画整行 diff 底色（走 `selfRenderContainer` 就绕开了
  `tool-execution.js` 里按状态整块染色的 `bgFn`，否则逐行底色会被整块绿底盖掉；它**不用 Box**）；
  `bash-command-collapse.ts` 是为了让「流式接命令字符时屏幕上一行都不出」成为可能 —— 它把这个副作用
  **当成需求用**：pi 不再套 bgFn，而扩展自己也**故意不套**，于是 bash 块没有任何底色（别的工具照旧）。
  **`paddingY` 必须置 0**（否则两个 Box 的 padding 会叠出**三个空行**；上下外边界也一并不留）。
  命令侧 `paddingX: 0` —— 左边距（首行 `• `、其余两格空格）由 `withHeadBar` 自己画；结果侧留 1 格，
  再由 `withPreviewLimit` / `prefixTreeLines` 挂共用的 `INDENT_WIDTH`，命令行与结果树因此始终同列。
- **`prompt-editor.ts` 的空输入框占位符只改渲染层，且形状照抄 pi-tui 的 `Input` 组件**
  （`components/input.js` 的 placeholder 分支）：`CURSOR_MARKER` + `renderFakeCursor(首字素)` +
  其余文字上色 + 末尾补空格到满宽，所以硬件光标 / IME 候选窗仍停在正文第 0 列，关掉硬件光标时
  首字素反显 —— 与 pi 自己的输入框行为一致，编辑器那边不需要任何坐标换算（本机开了
  `showHardwareCursor`，所以那一格不画反显、落点交给终端光标，见 settings 一节）。判据是**严格空串**
  （敲一个空格就算有内容），排版在 `prompt-editor/placeholder.ts`（注入量宽 / 截断 / 着色，可单测）。
  色槽 `dim`，与回合结束行同档（用户 2026-10-19 定）。取皮肤走 `ctx.ui.theme`（读 `globalThis`
  的活 Proxy，`/theme` 换肤下一帧即跟随），**读取必须包 try/catch**：会话被替换 / reload 后旧 ctx
  一点就抛，而渲染 tick 里的异常没人接得住，会打死整个 pi（`user-message-bar` 2026-09-20 实测）。
  `PI_EDITOR_PLACEHOLDER` 可换文案或设 `off` 关闭。
- **`prompt-editor.ts` 还带「回合结束后的下一步建议」（Claude Code ghost suggestion 的同构物，
  用户 2026-10-20 定）**：**结论那条 `turn_end` 后就发起**（用户 2026-10-20 追加要求：不要等
  watchdog）—— 判定是 `isConcludingReply`（`stopReason === "stop"` + 有可见文本 + 无 toolCall），
  那时消息已落盘（pi 在 `message_end` 就 append 进 session），pi-subagents 的 watchdog 审查甚至
  还没起跑，于是两件事**并行**而不是串行。若输入框为空，就异步向模型要一句「用户接下来最可能
  输入的指令」，回来后在正文首行显示灰字；按 **Tab** 整句填进输入框（**只填入、不发送**，光标
  落尾），一旦开始打字就隐藏 —— **隐藏不等于清掉**（用户 2026-10-21 定）：只要还没进入下一轮、
  没压缩、没换会话，光标把输入框删空、那一行重新轮到显示占位符时，露出来的就是这句建议，
  而不是 `Type your message or @file`。形态是单条建议、样式只有灰字（不铺底色）、
  生成模型跟随会话模型 —— 三个选择都是用户当天定的（2026-10-20）。
  为什么以前慢：`agent_settled` 要等**所有 `agent_end` 处理器 settle**，而 watchdog 审查正好挂在
  `agent_end` 里（实测 7~17s），挂 settled 上就是「watchdog 全程 + 请求全程」两段串行。现在
  `agent_settled` 降为兜底（`length` 截断 / 工具 `terminate` 收尾那类 `turn_end` 门槛盖不住的
  形态），`requestedThisRun` 保证两个触发点总共只花一次请求。
  发请求前先让一小段缓冲（`SUGGESTION_DELAY_MS`，默认 300ms，`PI_EDITOR_SUGGEST_DELAY_MS` 可覆盖）：
  结论刚上屏、TUI 还在画最后几帧，先让「上屏」这件事办完 —— 这段远小于 watchdog，仍是并行。
  生成逻辑（提示词组装 / 回复清洗 / 摘要拼装）与排版都在 `prompt-editor/suggestion.ts`（纯逻辑，
  可单测）；触发处理侧只负责取上下文、排缓冲、发请求、三重护栏（abort 过的 / 序号换了的 /
  编辑器换了的迟到结果一律丢弃）。**建议真正的清除点只有四个**（删除归事件层，隐藏归渲染层的
  `isSuggestionVisible`）：①Tab 接受、回车提交（后者还额外盖住一个抖动窗口：`submitValue()`
  在 `onSubmit` 之前就清空正文，而 `agent_start` 要等下一个事件循环，不清就会在上一条刚发出去
  的回合里把旧建议闪回来一帧）；②下次 `agent_start` / `turn_start`；③`session_compact`
  （上下文换了）；④`session_start`（`/clear`、`/new`、`/resume`）。打字只让它不可见，所以删空输入框
  会重新露出同一句（用户 2026-10-21 报的就是这个：旧实现在 `handleInput` 里一打字就把文本
  置空，于是删空之后只剩默认占位符）。不请求的闸：`aborted === true`（用户按了 ESC，猜下一步
  没意义）、编辑器已有内容（用户已经在写）、摘要为空（没上下文，不白花一次请求）。
  缓冲期里用户开写 / 新回合开跑也会作废本次请求（编辑器 `handleInput` 发现正文非空就回调
  `setUserInputHandler` 那个口，递增序号并取消定时器 / abort 在飞的请求）。
  **Tab 拦截在 `handleInput` 里，走 pi 自己的 `keybindings.matches(data, "tui.input.tab")`**，
  不硬编码 `\t`（Kitty 键盘协议下发的是别的编码），并且必须 `!isShowingAutocomplete()` —— 否则
  会抢掉 pi 的文件补全；命中时吃掉这个按键（不调 `super`）。渲染建议的排布与占位符同形
  （`marker + renderFakeCursor(首字素) + theme.fg("dim", 其余) + 补满宽`），首字素就是光标格且
  **不染色**（反显套在 dim 上会把灰当底色，2026-10-19 定的规矩），**行首缩进两格**（用户
  2026-10-20 定：与占位符同宽）；超宽补 `…` 截断
  （占位符刻意不补省略号，建议相反）。**Tab 填入的正文也带行首那两格缩进**
  （`suggestionFillText`，用户 2026-10-20 定）：建议画在缩进之后，只填原文会让整句在按下 Tab 的
  那一瞬往左跳两列。缩进仍只属于显示侧（模型回复 / 清洗结果都不带它），渲染与填入共用
  `SUGGESTION_INDENT` 一个常量。
  `PI_EDITOR_SUGGEST=off` 整体关闭，`PI_EDITOR_SUGGEST_MODEL=provider/modelId` 换生成用的模型；
  请求 25s 硬超时、`maxTokens` 1024（thinking 会吃掉大半额度），刻意不传 `temperature: 0`。
- **`prompt-editor.ts` 的 `!` bash 模式只改渲染层，正文一个字符都不动**：判定照抄 pi 的
  `interactive-mode.js`（`text.trimStart().startsWith("!")` —— 边框颜色 `updateEditorBorderColor`
  用的就是同一个标志），所以 gutter 和输入框颜色永远一致；正文里那个 `!` 只是「摘掉第一个可见字符
  + 行尾补一列空格」，Enter 提交（`text.startsWith("!")`）、↑ 历史、Esc 清空全都不用配合。
  代价是隐藏列会变成可落点，所以 `handleInput` / `handleMouse` 之后都要把光标从 (0,0) 挡回 (0,1)
  （调 Editor private 的 `setCursorCol`，没有公开 setter），点选坐标也要多算 1 列 —— 正文在视觉上
  整体左移了一列。放进那一列的话，反显光标会落在空列上（看起来光标消失），而且在那儿打字会把
  `x!ls` 写进正文、pi 当场判定退出 bash 模式。
- **`theme-command.ts` 的预览/落盘/取消三条路径全靠 `ctx.ui.setTheme()` 的两条路径语义区分**：
  传 **Theme 对象** → `setThemeInstance()`（只换色、不写 `settings.json`）；传**名字** →
  `setThemeName()`（应用**且立刻写盘**）。所以预览必须走对象路径，只有回车才走名字路径。
- **`prompt-editor.ts` 给补全菜单的选中行补上底色（用户 2026-10-28 定）**：输入 `/` 弹出的命令
  列表里，选中行改成 **`accent` 前景 + prompt message 的底色**。主题里没有叫 `prompt message`
  的 token，对得上的是 **`userMessageBg`**（“User message background”，prompt / 用户消息那条
  消息的底色；`customMessageBg` 是 hook 注入消息的，本仓几个皮肤里两者本来就同值，
  `background-tasks` 的表头也拿它当「皮肤 surface」）。刻意**不用** `selectedBg`。
  这是补 pi 的缺口，不是皮肤配错 —— `getSelectListTheme()` 把选中行写成 `selectedText: (t) => theme.fg("accent", t)`，整个
  select-list 路径上一次 `theme.bg(…)` 都没有，所以换任何皮肤都只有字色差一点、满屏命令里
  看不出光标停在哪一行。改在**渲染输出层**（`PromptEditor.render()` 返回前对整帧跑一遍）：
  `Editor` 的 `autocompleteList` / `autocompletePrefix` 都是 private 字段，而 render 本来就在
  整行改写编辑器输出（gutter / 列表左移 / 下方空行都是这么来的），不引入任何私有依赖。
  判据只是选中行的**可见前缀 `→ `**（`SelectList.renderItem` 里写死的字面量，命令名不可能以
  `→` 开头）。**次序不能反：先剥掉行内 SGR 再整行上一次色** —— ANSI 是状态机，在
  `fg(…)` 已经开着的行里再追加 `bg(…)`，描述段自带的 `muted` 尾巴 `\x1b[39m` 会把后半行
  洗回默认前景，看着像「半行高亮」。代价是描述丢掉自己的 `muted` 灰，整行统一 `accent`（用户
  要的就是这个）。**整行从头到尾都铺满**（用户 2026-10-28 又补一句）：行首 gutter 的空白列、
  描述之后的补白全部上色，并且**先补到终端宽再上色** —— pi 自己只把补全行铺到
  `gutter - shift + contentWidth`（默认 39 列，比终端窄一列），不补齐的话右边缘会缺一格白底。
  补白必须在 SGR **里面**（先补后染），否则行尾那几格就是白底。重绘只换 SGR、不动任何可见字符，
  所以已有内容的列位不变（不需要重新量 CJK 宽度）；未选中行一字不动、也不替它补宽。
  退化路径：拿不到皮肤（旧 ctx 作废 / 非 TUI）→ 原样；皮肤缺 `userMessageBg` 槽（`getBgAnsi` 抛）
  → 退回 pi 原来的纯 `accent` 前景，不留「前景 + 默认底色」的半成品。
  `PI_EDITOR_SLASH_MENU=off` 关闭（回到 pi 自带观感）。纯逻辑在 `prompt-editor/slash-menu.ts`
  （判行 / 剥色 / 整行重绘与 `padTo` 补宽，9 个纯逻辑用例），端到端 4 例在 `render.test.ts`
  （真 `Editor` + 真 `SelectList`，含「从头到尾：行首第一格就开底色、末尾才关」「未选中行一字未动」
  「整行只有一种前景色」「底色**不是** selectedBg（假皮肤特意把那个槽给了另一个值）」「两种退化」）。
  选择器里主题列表与色卡区之间有一个 `Spacer(1)`：两者都是多行块，紧贴在一起分不清边界。
- **`rewind/` 的 esc esc 第二次按键必须吃掉**（`{ consume: true }`）：`/rewind` 派发后选择器是
  **同步**获得焦点的，而 pi 的输入管线是「先跑扩展 input listener、再交给聚焦组件」—— 不吃掉的话
  这次 esc 会直接落到刚打开的选择器上（`tui.select.cancel`），菜单刚弹出就被自己取消（实测就这么失败的）。
  吃掉它还顺带保证：即使 `doubleEscapeAction` 写回 `tree`，pi 内置逻辑也看不到第二次按压。
  第一次 esc **原样放行**，所以单个 esc 仍能中断流式回复。

### 存储与副作用边界

- `rewind/` 的快照存在**影子 git 仓库**里（`~/.pi/agent/rewind/<项目哈希>/git`，`GIT_DIR` 指过去、
  `GIT_WORK_TREE` 指向项目），**从不碰用户仓库的 HEAD / index / refs / status**，目录不是 git 仓库时也能用；
  根外与 `.gitignore` 挡掉的文件靠 `tool_call` 事件里的**惰性预镜像**兜底（blob 按内容寻址）。
  已知限制：只跟踪 `edit` / `write` 两个工具（`bash` 写到根外无法解析），大于 8MB 的文件不拷。
- `simple-task/` 的状态用 `pi.appendEntry` 骑在 session 日志里（**不往工作仓库写**），重建时必须读
  `ctx.sessionManager.getBranch()` 而不是 `getEntries()`，否则分支导航会把已丢弃分支上的状态复活。
- `verify-loop/` 分两种存储，别混：**goal 本身**（条件 / 状态 / 已评估轮数 / 最近裁决）用
  `pi.appendEntry("verify-loop-goal")` 骑 session 日志，`session_start` 从 `getBranch()` 重建 ——
  所以 resume 自然恢复、新会话自然清除；而**计数器**（闸拦了几次、/goal 续跑几次、连续几轮无进展）
  **不落盘也不进内存**，全部从模型可见投影（`event.context.contextMessages`）里数已注入的
  `verify-loop` 消息得出 —— 理由见上面扩展表里那一行（`agent_start` 在每次边界续跑都会重发，
  内存计数器会被清零）。注入消息本身是 `display:true` 的 `custom_message`，**会进模型上下文**
  （这正是闸的作用机制），与 recap 的「不落盘不进上下文」是两种刻意不同的选择。
- `recap/` **刻意不落盘、不进上下文**：不调 `appendEntry`，摘要只活在内存里，`/new` 或 `/resume`
  后不恢复（**刻意的，不是 bug**）。它探测子代理是否在跑走的是 pi-subagents 的进程内事件总线 RPC
  （`subagents:rpc:v1:request`），**不 import 它的任何文件** —— 独立安装的 npm 包，换台机器可能根本没装，
  探测失败一律当「没有子代理」。
  **`/recap` 是幂等的**：同一轮对话（最后一对 user+assistant 与模型都相同）已经生成过摘要、且它还挂在
  屏幕上时，再执行直接返回 —— 不重跑模型、不清 widget、也不发通知（一次失败的重复生成会用「没能生成
  recap」的提示把刚生成的摘要顶掉，这正是要避免的）。指纹只在一个地方算：`latestExchange()`，`generate()`
  的去重与命令的闸门共用它；有新对话（指纹变化）时闸门自动放开。
  **新发消息立即清掉屏幕上那条摘要**（用户 2026-10-27 定；2026-10-26 曾改成保留，用户实测后
  改回）：交互来源的 `input` 取消待执行的计时器与进行中的生成，同时清 `currentRecap` /
  `completedKey` 与 widget —— 新对话开始后旧摘要不再保留，下一轮结束、静止 10s 后生成新的
  一条。代价：`buildPrompt` 的「渐进式摘要」上一条随 `currentRecap` 一起被清，每轮摘要从零
  开始（与「不再保留」一致，是接受过的取舍）；非交互来源（rpc / extension）不算"用户继续
  对话"，不清。
  **输出预算必须容得下「思考 + 正文」，也别给这些路由传 `temperature: 0`**：claude 路由在
  `gateway/config.yaml` 里钉了 `thinking: {type: enabled}` + `reasoning_effort: max`，摘要请求不传
  thinking 也照样会思考，而 Anthropic 的 `max_tokens` 是两者共享的（本机实测 96 时 17 次里 6 次被
  切成半句、其中 4 次正文 0 字符，512 时 8/8 完整）。另外 0 温度会让 deepseek-flash 退化成停不下来的
  长思考（2048 额度也被吃光且零正文，默认温度 3s 正常返回）—— 所以 `MAX_TOKENS` 取 1024、
  `temperature` 一律不传。真被 `max_tokens` 切断时（`stop_reason=length`）摘要补一个省略号，
  这个判断同样别删。
- `auto-default-model/` 会写 `~/.pi/agent/settings.json` 的 `defaultProvider` / `defaultModel`
  （pi 的 `/model` 只改当前会话，本机把那次 Ctrl+S 自动化掉了）。
- 删除边界的持久白名单 `~/.pi/agent/sandbox-allowlist.json` 是**机器本地状态**（见下表）：
  它记的是「哪个目录被用户确认过安全」的授权决定，不是配置，不进快照；`PI_SANDBOX_ALLOWLIST`
  可改位置（测试靠它隔离）。写入是原子的（临时文件 + rename），损坏 / 版本不认识降级为空不抛；
  危险范围（`/`、`$HOME`、含 `.git` 的路径）与**永不删除路径**（`~/.ssh`、`~/.gnupg`、`~/.zshrc` 等）
  在写入前与加载时**两道过滤**，手改的 JSON 也塞不进去。
  会话级豁免（危险目录的 `Allow for this session`）与单次豁免（`Allow once`）不落盘，只活在进程内存里（globalThis 单例，
  bash 侧与 apply_patch 侧共享）。

## 刻意不入库的机器本地文件

| 文件 | 为什么不入库 |
| --- | --- |
| `~/.pi/agent/auth.json` | 凭证 |
| `~/.pi/agent/trust.json` | 各机器自己的项目信任决定（按绝对路径记录） |
| `~/.pi/agent/models-store.json` | pi 内置模型目录的缓存 |
| `~/.pi/agent/settings.json.bak*` | 手工备份 |
| `~/.pi/agent/sessions/` | 会话记录 |
| `~/.pi/agent/missions/`、`run-history.jsonl` | `pi-subagents` 的 mission / 运行历史，换机器没有迁移价值 |
| `~/.pi/agent/rewind/` | `rewind/` 的影子快照仓库 |
| `~/.pi/agent/sandbox-allowlist.json` | 删除边界的持久白名单（哪个目录被用户确认过安全），是授权决定不是配置，换机器不该跟着走 |
| `~/.pi/agent/plans/` | 机器本地的计划与一次性脚本 |
| `~/.pi/agent/npm/`、`bin/` | pnpm 装的包（靠 `pi install` 重拉）与 pi 自带的 `fd` / `rg` |
| `~/.pi/agent/git/` | `pi install git:…` 拉下来的 git 包（靠 `settings.json` 的 `packages` 重拉；里面自带 `.gitignore` 把内容全忽略，只留 `.gitignore`） |
| `~/.pi/agent/web-search-cache/`、`~/.pi/folder-history/*.jsonl` | 运行时缓存 / 历史数据 |
| `~/.pi/agent/extensions/` | 本机自装扩展目录，靠目录自动发现加载，机器本地状态，无迁移价值 |

另外，`settings.json` 的 `extensions` 字段有几个**机器专属的绝对路径条目**，模板里原样保留（换机器要按需改）：

- `-builtin:codemode` / `-builtin:tool-search`：这两个内置扩展被自写的 `codemode-tree` / `tool-search-tree` 顶掉。
- `-/Users/bachi/.pi/agent/extensions/<vendor-hook>.js`：**排除厂商 hook 自动写的那个扩展**（2026-12-01 加）。该文件由该厂商的 hook 生成，挂在 `session_start` / `before_agent_start` / `agent_settled` / `session_shutdown` 四个事件上**同步 await** 一个子进程去发 HTTPS 请求，每次 0.6–1.1s、超时上限 30s ⇒ 启动被拖到 2.2s（关掉后 1.1s）、每轮发对话再多等 0.6–1.1s。排除只按**路径**匹配，文件留在原地也照样不加载；那个 hook 只写 Claude / Qoder / Codex 三家的 settings，**不碰 pi 的 `settings.json`**，所以这行不会被自更新覆盖。

（另有**格式性**差异：`~/.pi/agent/settings.json` 被 pi 自己重写时会把数组展开成多行、末尾也不留换行，
快照保留手写的紧凑数组与那个换行。这不是语义差异，`diff` 时会成套出现缩进变化与
`\ No newline at end of file`，别当成漏镜；核对语义值用逐字段比对，别按行 diff。）

## 快照维护约定

没有安装脚本，所以同步是**双向手动**的：

- **改了本机全局配置 / 扩展** → 手动把 `~/.pi/agent/` 下的 `AGENTS.md` / `settings.json` / `models.json` /
  `mcp.json` / `pi-statusline.json` / `web-search.json` / `extensions/*` / `themes/*.json` 拷回本目录，
  保持模板与实际环境一致 —— 只有上文列的几处是刻意差异（`settings.json` 的 `extensions` 字段），其余应当逐字节相同。
  （`mcp.json` 里是**本机 MCP 可执行文件的绝对路径**，与 `models.json` 的 `baseUrl` 同类：入库作模板，
  换机器照着改 `command`。）
- **换机器 / 重装** → 按前面的 `cp` 装回去，再 `pi install npm:pi-web-access`、
  `pi install npm:pi-subagents` 与 `pi install git:github.com/jayli/superpowers`。
- **外部包升级** → `pi update --extension npm:<pkg>` 在 `~/.pi/agent/npm` 里跑的是
  `pnpm install <pkg>@latest`。pnpm 11 的**发布年龄策略**（`minimumReleaseAge`；实测把发布约 50 分钟
  的版本判为「未成熟」而跳过）会让它静默不升级：锁文件里仍留旧版，输出只有
  `pi-web-access 0.33.0 (0.34.0 is available)` 和一句 `Updated …`——**看起来成功，其实没动**。
  旁证是本机 `pnpm-workspace.yaml` 里的 `minimumReleaseAgeExclude` 清单：每落后一次就多一条手工补的
  `pkg@version`（`pi-subagents@0.73.1` / `0.74.0` / `0.75.0` / `0.76.0`，`pi-web-access@0.33.0` /
  `0.34.0` / `0.35.0`）。
  当时的记录是「把目标版本加进该清单，再指定版本安装」：
  `pnpm install pi-web-access@0.36.0 --prefix ~/.pi/agent/npm --config.node-linker=hoisted --config.auto-install-peers=false`
  （`--prefix` 与各 `--config.*` 是 pi 自己用的同一组参数；它会把版本写进 `package.json` 与锁文件。
  只给 `@latest` 不行：旧 range 仍满足时 pnpm 会原地不动）。
  **2026-10-01 补一条实测坑**：exclude 清单漏了 `package.json` 里声明的某个新版本（当时漏了
  `pi-subagents@0.74.0`）会让下一次 `pnpm install --frozen-lockfile` 直接
  `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`：pnpm 11 的锁文件校验会拿**锁文件里已有的每一版**
  去撞 24h 发布年龄，而校验阶段**不认** `minimumReleaseAgeExclude`。
  **2026-10-05 把这条查清楚了（上段「当时的记录」里的前提是错的，如上）**：拿临时工程 + 同一份
  workspace.yaml 实测 —— ① 用**一份没含 0.76.0 的** exclude 清单、显式
  `pnpm install pi-subagents@0.76.0`，**能装上**，且 pnpm 11 自己往清单里补了一条
  （`Added 1 entry to minimumReleaseAgeExclude in pnpm-workspace.yaml`）；② 同一份清单下
  `@latest` 在 0.76.0 已发布（2.4 小时，仍在策略窗口内）的情况下依旧只解析到 0.75.0，**exclude 也救不了**；
  ③ 所以「静默不升」的成因是 `@latest` 这个请求本身（exclude 里没有目标版本号，pnpm 也就无从豁免），
  **升级成功靠的是「给出确切版本号」**，而不是先手工往清单里加一条。
  与 `pi update --extension` 的关系：pi 走 `getNpmCommand()`（本机 `pnpm --config.node-linker=hoisted`）
  自己拼 `install <pkg>@latest`，升级路径上**既没有** `@<确切版本>` **也没有**
  `--config.minimumReleaseAge=0`，所以它必然撞上②（`@latest` 静默不升；① 只说明「加不加 exclude
  都不影响能否升级」）。真正的手工升级姿势因此是**给出确切版本号**（**外加 `--config.node-linker=hoisted`，见本节末 2026-10-10 那条**）：
  `pnpm install pi-subagents@0.76.0 --config.node-linker=hoisted --config.auto-install-peers=false`
  （`--config.minimumReleaseAge=0` 可以带但不是成功的前提 —— 它只影响同一次命令里的 `@latest` 解析；
  带上就等于对策略免疫）。exclude 清单此后只影响**锁文件校验**：
  `pnpm install --frozen-lockfile` 不认它、只认 `--config.minimumReleaseAge=0`（2026-10-05 实测两种
  都会 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`，报的就是锁文件里那个新版本）；
  `pi update --extension` 不带 `--frozen-lockfile`，所以漏补清单只卡手工那条命令，不卡 pi 的升级。
  升级失败时 pnpm 会把旧目录挪进 `node_modules/.ignored/`（约 29MB 死数据，之后再没被引用），
  重跑一次成功的 install 不会删它。**此处早先写的「该目录受内核 deny 保护、只能走 dangerous 模式或
  `PI_SANDBOX=off` 清理」是错的**（2026-10-10 实测：在 `.ignored` 里建文件再删，`rm` 直接成功）：
  `~/.pi/agent` 本身已在 `~/.pi/agent/sandbox-allowlist.json` 里（2026-09-25 那条 remember 记录），
  整棵子树都在可删边界内，清理它就是一条普通 `rm -rf`（仍受 `## Destructive actions` 的确认约束）。
  **2026-10-10 补一条升级姿势的坑**：手工 `pnpm install` 必须带上 pi 自己用的
  `--config.node-linker=hoisted`（`settings.json` 的 `npmCommand` = `pnpm --config.node-linker=hoisted`）。
  漏掉它，pnpm 按默认的 **isolated** 布局把 `node_modules` 整个重建（`pi-*` 变成 `.pnpm` 里的符号链接），
  与 pi 自己升级出来的形态（以及 `node_modules.bak-20260926` 那份）不一致，下次 pi 升级又会反向重建一遍。
  补上后布局回到 hoisted，且 `linkedom` 从 `pi-web-access/node_modules/` 解析到 overrides 钉的 **0.16.11**
  （实测三个版本只有 0.16.0 的 `esm/` 真坏：`ERR_MODULE_NOT_FOUND`；0.16.11 与 0.18.13 都能正常 import）。
  验证：`node -p "require('$HOME/.pi/agent/npm/node_modules/pi-web-access/package.json').version"`，
  然后**新起一个 pi 进程**才算数——当前会话里扩展不会热重载。对 **pi-subagents 来说这一步是硬性的**
  （自 0.76.1 起，`index.js` 入口有版本守卫：`readInstalledPackageVersion() !== loadedPackageVersion`
  就直接 `throw` `… Restart Pi to load the update; /reload cannot replace extension modules that Node has
  already loaded.` —— 0.77.0 仍在）。所以升完 pi-subagents 后：`/reload` 无用，**必须新起进程**；
  并且在那之前不要在旧会话里用 pi-subagents 派活（每次 `subagent` 调用都会撞上这个 throw）。

  **2026-10-17 升级 0.41.0 → 0.42.0**：同一条命令一次通过（发布 48 分钟，仍在 24h 窗口内），
  **不需要**往 `minimumReleaseAgeExclude` 加行（实测清单里没多出 `pi-web-access@0.42.0`），
  `node_modules/.ignored/` 也没进新垃圾（还是 2026-10-10 那两份）。这次升级顺手定下一个比 `-p` 冒烟
  更早、也更准的判据：拿**真 pi** 的 `DefaultResourceLoader` + `createAgentSession` 加载一次，断言
  `pi_web_search` / `fetch_content` / `get_search_content` 三个定义的 `renderShell` 仍是 `self`
  （即 `web-search-tree` 的接管还接得上）、`warnings` / `errors` 都为空。包若改了工具名或不再导出
  `registerTool` 捕获路径，这里立刻可见；而 `-p` 冒烟只能证明「包自己能跑」，看不出接管是否还成立。
  （加载脚本的入口要从 `~/Library/pnpm/bin/pi` shim 的 `# cmd-shim-target=` 取真 pi 再 `realpathSync`，
  不是 `~/.pi/agent/npm` 下那份旧残留。）

  **2026-10-17 升级 pi-subagents 0.78.0 → 0.79.0**：同样的确切版本号命令一次通过（0.79.0 于 08:19 UTC
  发布，install 于 10:21 UTC 跑完，即发布约 2 小时后，仍在 24h 窗口内），输出
  `✓ Lockfile passes supply-chain policies` + `Packages: +1`；`minimumReleaseAgeExclude`
  没多行，`package.json` 的 range 被 pnpm 从 `^0.78.0` 抬到 `^0.79.0`，锁文件只剩 pi-subagents 那两条。
  值得注意的是**下载慢**：tarball 走本机 registry（npmmirror）重试两次共 4 分 15 秒才下完，不是失败。
  验证：同上的真 pi 加载（`DefaultResourceLoader` + `createAgentSession`）—— `subagent` / `bg_wait` /
  `contact_supervisor` / `subagents_enable` 都在、`warnings` / `errors` 皆空；`subagent_supervisor` 不在
  **静态加载结果里**是正常的 —— 它在 `session_start` 回调里由 `supervisorChannel.start()` →
  `registerParentTools()` 注册（顶层会话拿到的那个 `contact_supervisor` 则只是个拒绝执行的占位，
  目的是让 fork 的工具表与父会话一致以复用 prompt cache）；验证它存在要么真跑一轮对话，
  要么照下面用 `pi -p` 让模型调一次。
  另外 0.78.0 的那条入口版本守卫仍在（`index.js` 比对 `readInstalledPackageVersion()` 与
  `loadedPackageVersion`），所以升完仍**必须新起 pi 进程**，`/reload` 无效。

  **2026-10-20 两个包一起升（`pi-web-access` 0.42.0 → 0.43.0、`pi-subagents` 0.79.1 → 0.79.2）**：
  两个都还在 24h 窗口内，所以是**一条命令装两个确切版本**：
  `pnpm install pi-web-access@0.43.0 pi-subagents@0.79.2 --config.node-linker=hoisted --config.auto-install-peers=false --config.minimumReleaseAge=0`，
  10 秒完成（`✓ Lockfile passes supply-chain policies (212 entries)` + `Packages: +2`），
  `package.json` 的 range 抬到 `^0.43.0` / `^0.79.2`，`minimumReleaseAgeExclude` 没多行，布局仍是 `nodeLinker: hoisted`。
  验证走的就是上面那套真 pi 加载：三个 `web-search-tree` 工具仍 `renderShell: self`、`subagent` / `bg_wait` /
  `contact_supervisor` / `subagents_enable` 都在、`warnings` / `errors` 皆空；`pi -p` 冒烟里
  `pi_web_search` 返回 5 条结果、`subagent_supervisor({action:"list"})` 回 `No pending supervisor requests.`；
  `node --test clients/pi/extensions/web-search-tree/*.test.ts` 44 例（27 pass / 17 skip）。

  **2026-10-23 升级 pi-subagents 0.80.0 → 0.81.0**（`pi update --extensions` 报的「可更新」）：
  还是那条确切版本号命令，4.9 秒完成（`✓ Lockfile passes supply-chain policies` + `Packages: +4`），
  range 抬到 `^0.81.0`，`minimumReleaseAgeExclude` 没多行，布局仍 `nodeLinker: hoisted`。
  0.81.0 的实体变化：npm 包改成 bundle 形态（启动加载的文件数 ~240 → ~30，macOS 快约 8%，解包体积
  6.9MB → 10.8MB）、子代理通知给模型的那份内容包进 `<pi_subagents_notice>` 标签（只改模型请求，
  存档与聊天区不变）、带 `outputSchema` 的子代理漏调 `structured_output` 时多得一轮补调机会。
  验证：真 pi 加载里三个 `web-search-tree` 工具 `renderShell: self` 仍在、`subagent` / `bg_wait` /
  `contact_supervisor` / `subagents_enable` 都在、`warnings` / `errors` 皆空；`pi -p` 冒烟派了一次
  `weather-probe`（子代理链路 + 联网工具装配正常，1m24s），另跑一次 `subagent_supervisor({action:"list"})`
  回 `No pending supervisor requests.`；`node --test` 的 recap / working-indicator 164 例、
  background-tasks 172 例、simple-task + verify-loop 133 例、web-search-tree 44 例（27 pass / 17 skip）全绿。
  入口版本守卫仍在（`index.js` 比对 `readInstalledPackageVersion()` 与 `loadedPackageVersion`）⇒ 升级后
  **必须新起 pi 进程**，`/reload` 无效，重启前不要在旧会话里派活。

  **2026-11-14 升级 pi-subagents 0.88.0 → 0.88.1**：同上命令一次通过，4.9 秒（`✓ Lockfile passes
  supply-chain policies (verified 3d ago)` + `Packages: +4`），range 抬到 `^0.88.1`，`minimumReleaseAgeExclude`
  没多行，布局仍 `nodeLinker: hoisted`，`node_modules/.ignored/` 还是 10-21 那两份。一并带上的一行
  `[WARN] Issues with peer dependencies found` 是既存噪音（`pnpm peers check` 报 `missing peer typebox`），
  不是本次引入的。0.88.x 的变化集中在 fleet inspector 与对话框的层级、后台子代理的 MCP 工具装配、
  截断回复判失败、以及把 fork 子代理的父会话副本按 `artifactConfig.cleanupDays` 清理 —— 覆盖的都不是
  **本仓扩展接管的渲染层**。验证：真 pi 加载里 `subagent` / `bg_wait` / `contact_supervisor` /
  `subagents_enable` 都在（这版扩展还多注册一个 `subagent_launch`）、`warnings` / `errors` 皆空；
  `pi -p` 冒烟回 `No pending supervisor requests.`；`node --test` 的 background-tasks + subagent-log-guard
  + unknown-tool-tree + recap 共 246 例全绿。

  > **加载脚本的 `import` 写法随 pi 版本变**：`exports` 只导出 `.` 与 `./rpc-entry`，而 Node 的 ESM 解析
  > **不接受目录 import**（`ERR_UNSUPPORTED_DIR_IMPORT`）—— 按包根 `import()` 会失败，要显式拼
  > `<pkgRoot>/dist/index.js` 再 `pathToFileURL`。

  **2026-10-05 升级 0.36.0 时发现并修掉的第二个坑（与升级本身无关，0.35.0 起就坏）**：
  `fetch_content` 全坏，报 `Cannot find module '…/.pnpm/linkedom@0.16.0/…/esm/interface/cdata-section'`；
  同时 `pi_web_search` / `get_search_content` 正常，所以很容易被当成「更新引入的回归」。
  根因在上游依赖而非升级：`pi-web-access` 声明 `linkedom: ^0.16.0`，而 pnpm 在**本机 registry
  （npmmirror）**下把该 range 解析成 **0.16.0**，从**官方 registry** 却解析成 0.16.11；
  0.16.0 的 `esm/` 里有 extensionless import（`import … from '../interface/cdata-section'`，0.16.1
  起才带 `.js`），Node ESM 因此 `ERR_MODULE_NOT_FOUND`，而 `import('linkedom')` 在
  pnpm 的 `.pnpm` 布局下按包自己的 realpath 解析 → 命中那份坏的 0.16.0。
  实测排除：干净目录用 pi 同款参数（`--config.node-linker=hoisted`）装 0.36.0 同样复现；
  `node_modules/linkedom`（hoisted 根，0.18.13）与 `defuddle` 那条 0.18.13 都正常。
  修法：`~/.pi/agent/npm/pnpm-workspace.yaml` 加 `overrides: { linkedom@0.16.0: 0.16.11 }`
  （overrides 在 pnpm 11 是**读 workspace.yaml**，写在 `package.json` 的 `pnpm` 字段会被忽略并告警），
  然后 `pnpm install pi-web-access@0.36.0 --config.node-linker=hoisted --config.auto-install-peers=false --config.minimumReleaseAge=0`。
  验证：`fetch_content` 拉 `https://nodejs.org/en/blog` 真拿到 12KB 正文（修前是 linkedom 那条报错）。
  注意修好后 `pnpm install --frozen-lockfile` 仍需 `--config.minimumReleaseAge=0`，否则
  0.76.0 / 0.36.0 两条较新的锁文件条目会被 supply-chain 校验拦下。

- **pi 自身升级** → `pi update --self`，它跑的是
  `pnpm install -g --ignore-scripts --config.minimumReleaseAge=0 @earendil-works/pi-coding-agent@<ver>`
  （自带 `minimumReleaseAge=0`，所以不受上面那条坑影响）。**该命令在 pi 会话里会被沙箱拦死**：
  pnpm 写全局 bin 目录要用 `_tmp_*` + rename，而 `~/Library/pnpm/bin` 在可删边界之外，
  报 `[ERROR] The CLI has no write access to the global bin directory`（文案误导，实际是 EPERM）。
  `~/Library` 属**危险档**，`/sandbox-boundary allow` 会拒，所以本地升级只能由用户自己
  切 shift+tab dangerous 模式（或直接在裸终端跑）。装完 `pi --version` 在沙箱内即可验证。
- **改完扩展的最低验证**是真起一次 pi（见上文「pi 平台的坑」——`node --test` 不校验语法）。
- **面向本机 pi 的写法约定**：纯逻辑模块刻意**不 import pi / pi-tui**（鸭子类型 + 结构化最小接口），
  这样 `node --test` 能直接跑；`tool-diff/`、`statusline/`、`recap/`、`rewind/`、`simple-task/`、
  `working-indicator/`、`startup-logo/`、`thinking-collapse/`、`fenceless-code-block/`、`prompt-editor/`、`user-message-bar/`、`codemode-tree/`、`tool-search-tree/`
  都按这个约定拆出了可单测的伴生模块
  （`thinking-collapse/window.ts` 只注入一个 `widthOf`，摘要的 `thought.ts` 与 `/thinkflow` 配置的 `thinkflow.ts` 也只注入 / 只需要它：`PI_TEST_PI_ENTRY=<pi 安装根>/dist/index.js node --test clients/pi/extensions/thinking-collapse/{window,thought,thinkflow,light,light-render}.test.ts`（后两个是灯光扫过的纯逻辑与渲染层接线，纯注入式、不需要 `PI_TEST_PI_ENTRY`）；端到端那条（真加载扩展 + 真 pi-tui 渲染，两种模式各恰好一行 / 右侧留白 / markdown 转义 / `/thinkflow` / 灯光扫过）在 `thinking-collapse.e2e.test.ts` —— **必须显式给 `PI_TEST_PI_ENTRY`**：它虽然会按 `PATH` 上的 `pi` shim 找，但本机那份 shim 是 **shell 脚本**（既不是符号链接、也没有 `# cmd-shim-target=` 标记），那个发现路径拓不到；找不到就整份带信息 skip（不假装通过）。也**不能用 `~/.pi/agent/npm/` 下那份**，那是旧版残留，它的 pi-tui 可能与运行时那份对不上，测出来会像「渲染静默失效」而实际是环境不对。)
  同一个坑还有一层：**pi-tui 要从真实包根解析**。本机 pi 是 pnpm 全局装的，shim 的 `cmd-shim-target` 指向
  `~/Library/pnpm/global/<ver>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`，而那个包目录只是
  指向 pnpm store 的**符号链接**、`dist/bundle` 旁边也没有 `node_modules`（pi 是 bundle 安装，pi-tui 被内嵌进 chunk）。
  所以按 `piEntry/../node_modules/...` 拼路径必然不存在，`loadTui` 会静默退到 `~/.pi/agent/npm/` 那份旧残留上——
  2026-10-12 实测就是这个原因让真 Markdown 的回归用例整个报错找不到 pi-tui（`ERR_MODULE_NOT_FOUND`）。
  正确做法：先截出 `.../node_modules/@earendil-works/pi-coding-agent` 这段包根、`realpathSync` 解开符号链接，
  再从那儿的 `package.json` 起 `require.resolve("@earendil-works/pi-tui")`（pnpm 会解析到 store 里的真身），
  解析不出来则退到 realpath 后的同级目录 `@earendil-works/pi-tui/dist/index.js`。两者拿到的都是与运行时 pi 同版本的 pi-tui。
  `simple-task/viewport.ts` 同理（不 import pi / pi-tui，只管滚动代数）；要断言**真实渲染行**
  则走 pi 真加载器的 `widget.test.ts` —— 那里面 import 了 `widget.ts`，而 `widget.ts` 又 import
  `@earendil-works/pi-tui`，在仓库根目录（无 node_modules）直接 `node --test` 会 `ERR_MODULE_NOT_FOUND`，
  必须由 `findPiLibraryEntry()` 找到本机 pi 的库入口后再让 jiti 解析。
  `mcp/` 更进一步：`protocol.ts` / `config.ts` / `client.ts` / `tools.ts` / `headers-command.ts` **全部不 import pi**，
  只有 `index.ts` 接线 —— 所以整条 MCP 链路（含真实 spawn 子进程）都能 `node --test` 覆盖。
- **`AGENTS.md` 自设 19000 字符预算**（当前 **28017 字符** ≈ 7004 tokens，**已超预算 9017 字符**）：
  pi 本身没有上限 —— 0.87.1 的 `system-prompt.js` 是原样拼接 context files、无截断，实测把标记放在
  9500 字符处仍被模型逐字读回；这条上限是自设的每请求固定开销预算，一路放宽：7400 → 8000（skill 优先级
  与 shell 卫生）→ 9600（issue #8 的 `## Uncertainty` 节）→ 18000（2026-09-23 删除安全 / 爆炸半径重写）
  → **19000（2026-09-23 审议式/门控式升级，issue #10）**。最后一档把执行风格从「直接式/精益式」改成
  「CC 式审议/门控」：`## Uncertainty` 的 plan 触发从「会分叉才进」改为**默认准入**（多文件、任何设计/
  结构/接口/数据形状取舍、文档重写或重构、方案未定都先进 plan，仅极简单单文件小改豁免），并新增
  「实质取舍先问」一条；新增 `## Delegation` 节（subagent 仅用户明确点名才调、调查默认内联、被授权的
  委派仍守全部纪律）；`## Verification` 加两条（写文档前逐条对权威来源核事实、报告须写明跑了哪些验证）。
  同一次改动里压缩了现有节腾空间（Git↔Shell 的交互式禁令去重、secrets/staging 三条合并、Destructive
  actions 措辞瘦身），所以抬上限是买新规则而非灌水。下次再加规则前仍须先压缩或再抬上限。
  **2026-09-30 修掉一条自相矛盾的等待规则**（mc-heavy 会话 `01a0f113` 归因）：`## Shell commands`
  原写「Do not block on `sleep` or any wait longer than 60 seconds — **poll**, or split the work」——
  全文唯一提到等待的地方，说的却是「轮询」，而该文件与 `AGENTS.core.md` **一处都没提**
  `run_in_background` 的通知唤醒机制，于是模型照着写下的规则一遍遍 `sleep` 轮询后台任务日志
  （那次会话实测：崩坏窗口 08:52:37→08:59:00 内零通知到达，只有 `sleep 150 / 120 / 90`；全会话 38 次
  sleep 共 56.6 分钟，直到用户插话才停）。工具描述里明写「never sleep or poll」但拗不过全局规则。
  现改为「Never wait by blocking: no `sleep`-poll loops, nothing over 60s in one call. For a long
  command, `run_in_background` is the answer — start it, end the turn; its terminal notification wakes
  you」，`AGENTS.core.md` 同步加一条（否则会被 `core-rules` 中途重注入压过）。字符账：+162。
  同一次归因还定下 `settings.json` 的 `followUpMode: "all"`（见上文 settings 一节）。
  **2026-09-24 把 plan 门控回摆了一档**（上面那档「默认准入」的修正，不改写历史记录）：实测本机
  23 个 session / 97 条用户指令里模型主动进了 **15 次** plan（15.5% 的指令、61% 的 session），且误报
  集中在两类——纯调研/写报告（CC 明列 “Pure research/exploration tasks” 不进 plan）和用户已给具体
  详细指令的小改（CC 的 BAD 清单正是这一条）。照 CC 的做法改了两处：① **判据搬进 `enter_plan_mode`
  的工具描述**（7 条正面 + 4 条豁免 + GOOD/BAD 示例），`AGENTS.md` 的 `## Uncertainty` 只留一条指针
  ——CC 的系统提示词里同样一句 plan 规则都没有，判据在模型决定要不要调工具那一刻才被读到；
  ② **模型主动进入前加用户同意弹框**（见上文 plan mode 一节）——CC 的 `EnterPlanMode` 是
  `shouldDefer: true` + “must consent”，正因为每次进入都要用户点头，它才敢把判据写松并保留
  “err on the side of planning”。本次「拿不准就调」也保留了，误判代价从「被迫绕一圈」降为「按一次键」。
  字符账：工具描述 +761、`AGENTS.md` 那条 −87，**每请求净增 ~674 字符**（tools 数组同样每轮发送，
  所以搬过去不省开销）——买的是去重（两处不再漂移）与判据的读取时机，不是体积。
  **2026-09-25 又做了一次同向去重（+63 字符）**：「何时必须停下来问」原先在 `## Uncertainty` /
  `## Authorization` / `## Destructive actions` 三处各写了一遍且条件互不相同（改一处忘两处就漂移），
  现在规范定义收敛到 `## Blast radius` 的 **Ask-triggers** 一条（(a) 表格的两个 confirm 类；(b) 不属于
  模型的判断：请求有实质歧义 / 要求互斥 / 超出请求范围 / 删除目标不清），其余三节只留指针；同一次改动
  把「授权跨轮持续」与「批准不外溢」的字面矛盾显式调和为**持续的是作用域、不是逐次批准**（两侧各加一句
  互指），并合并 `## Authorization` 里因此重复的两条。蒸馏版 `AGENTS.core.md` 同步（Ask-triggers 进 Blast
  radius 节、Authorization 节改成 scope-vs-approval 那句），字符数 2909 → 3327。
  它是每个会话、每一轮请求都带的固定开销，改完要重开会话才生效（context files 只在 pi 启动时读一次）。
  它装的是行为规则与安全闸（Authorization / Delegation / Destructive actions / Blast radius /
  Shell commands / Git 六节是硬闸，项目级 AGENTS.md/CLAUDE.md 只能赢过其余的工作流/风格规则，
  赢不过这六节 —— 文件开头就是这么声明的），并刻意剔除全部
  Codex 机制耦合内容（`apply_patch` / `update_plan` / `multi_tool_use` 等十个词一个都不能出现），
  工具名一律用 pi 的真实工具（`read` / `bash` / `edit` / `write`，任务清单写作 `task_set` / `task_update`）。
  本机另有一份 4 断言 gate 脚本 `~/.pi/agent/plans/verify-global-agents.mjs`（机器本地，不入库）。
