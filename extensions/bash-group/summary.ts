/**
 * bash-group / summary —— 把一条 bash 命令压成一句**离线**的英文摘要。
 *
 * 不调模型、不出网：复用 `explored-group/classify.ts` 的 shell 分段 / 取动词 /
 * 剥重定向，逐段认出动词后套模板；认不出的落到 `Run <cmd>` 兜底。
 *
 * 形态（接线见 `render.ts`）：
 *
 *     • Bash (1 tool call • 1 success) ▸ Run tests
 *       └ Run npm test
 *
 * 规则：
 *
 *   - **primary** 段（真的做了事）优先；`cd` / `echo` / `export` / 只读文本处理这类
 *     **aux** 段只在没有 primary 段时才当摘要（`cd X && npm test` → `Run tests`）。
 *   - 多段命令按顺序拼（最多三条），`Stage changes, then commit changes`。
 *   - 写重定向（`cat > f <<EOF` / `echo x >> log`）优先于读动词，报 `Write to f`。
 *   - 未知命令落 `Run <verb> [first arg]`。
 *
 * 纯函数、零 pi 依赖，`node --test` 能直跑。
 */

import { segmentVerb, splitShellSegments, stripRedirects } from "../explored-group/classify.ts";
import { shortenPath } from "../explored-group/phrases.ts";

interface SegmentSummary {
	phrase: string;
	/** primary = 实际动作；aux = 导航 / 环境 / 输出过滤，有 primary 时忽略。 */
	kind: "primary" | "aux";
}

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);

const WRITE_REDIRECT_VERBS = new Set(["cat", "echo", "printf", "tee"]);

/** 写重定向的目标（`>/tmp/x` / `>>log`），排除 `/dev/null` 与 fd 复制。 */
function writeRedirect(segment: string): { target: string; append: boolean } | undefined {
	const cleaned = segment.replace(/\d?>&\d?/g, " ");
	const match = cleaned.match(/(?:^|[^0-9&>])(>>?)\s*([^\s;&|<>]+)/);
	if (!match) return undefined;
	const target = unquote(match[2]!);
	if (!target || target.startsWith("&") || target === "/dev/null") return undefined;
	return { target, append: match[1] === ">>" };
}

function unquote(value: string): string {
	return value.replace(/^(['"])(.*)\1$/s, "$2");
}

/** 位置参数：跳过旗标（以及带值的旗标所吃掉的下一项）；`-` 单独算位置参数（stdin）。 */
function positionals(args: readonly string[], valueFlags: readonly string[] = []): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i += 1) {
		const token = args[i]!;
		if (token === "--") {
			for (const rest of args.slice(i + 1)) {
				const value = unquote(rest);
				if (value) out.push(value);
			}
			break;
		}
		if (valueFlags.includes(token)) {
			i += 1;
			continue;
		}
		if (token.startsWith("-") && token !== "-") continue;
		const value = unquote(token);
		if (value) out.push(value);
	}
	return out;
}

function firstPositional(args: readonly string[], valueFlags: readonly string[] = []): string | undefined {
	return positionals(args, valueFlags)[0];
}

function flagValue(args: readonly string[], flag: string): string | undefined {
	const index = args.indexOf(flag);
	if (index < 0) return undefined;
	const value = args[index + 1];
	return value ? unquote(value) : undefined;
}

function showPath(token: string): string {
	return shortenPath(token, undefined);
}

function primary(phrase: string): SegmentSummary {
	return { phrase, kind: "primary" };
}

function aux(phrase: string): SegmentSummary {
	return { phrase, kind: "aux" };
}

const GIT_GLOBAL_VALUE_FLAGS = ["-C", "-c", "--git-dir", "--work-tree", "--namespace"];

function summarizeGit(args: readonly string[]): string {
	let sub: string | undefined;
	let rest: string[] = [];
	for (let i = 0; i < args.length; i += 1) {
		const token = args[i]!;
		if (GIT_GLOBAL_VALUE_FLAGS.includes(token)) {
			i += 1;
			continue;
		}
		if (token.startsWith("-")) continue;
		sub = unquote(token);
		rest = args.slice(i + 1);
		break;
	}
	if (!sub) return "Run git";
	const branch = firstPositional(rest);
	switch (sub) {
		case "add": return "Stage changes";
		case "commit": return "Commit changes";
		case "push": return "Push commits";
		case "pull": return "Pull remote changes";
		case "fetch": return "Fetch remote updates";
		case "checkout":
			if (rest.includes("-b") || rest.includes("-B")) return branch ? `Create branch ${branch}` : "Create git branch";
			return branch ? `Check out ${branch}` : "Switch git branch";
		case "switch":
			if (rest.includes("-c") || rest.includes("-C")) return branch ? `Create branch ${branch}` : "Create git branch";
			return branch ? `Switch to branch ${branch}` : "Switch git branch";
		case "reset": return "Reset git changes";
		case "restore": return "Restore files";
		case "revert": return "Revert commit";
		case "merge": return "Merge branch";
		case "rebase": return "Rebase branch";
		case "stash":
			if (branch === "pop" || branch === "apply") return "Restore stashed changes";
			if (branch === "list") return "List stashes";
			return "Stash changes";
		case "clean": return "Clean untracked files";
		case "rm": return "Remove tracked files";
		case "mv": return "Move tracked files";
		case "tag": return "Tag commit";
		case "clone": return "Clone repository";
		case "init": return "Initialize git repository";
		case "status": return "Show git status";
		case "log": return "Show git history";
		case "diff": return "Show changes";
		case "show": return "Show commit";
		case "blame": return "Show line history";
		case "branch": return "List git branches";
		case "remote": return "Manage git remotes";
		case "worktree": return "Manage git worktrees";
		case "submodule": return "Manage git submodules";
		case "cherry-pick": return "Cherry-pick commit";
		case "bisect": return "Bisect commits";
		case "config": {
			const read = (rest[0]?.startsWith("--get") ?? false) || rest.includes("-l") || rest.includes("--list");
			return read ? "Show git config" : "Set git config";
		}
		default: return `Run git ${sub}`;
	}
}

function describeScript(name: string | undefined): string {
	if (!name) return "Run script";
	switch (name) {
		case "build": return "Build project";
		case "test": case "tests": return "Run tests";
		case "lint": return "Lint code";
		case "format": case "fmt": return "Format code";
		case "typecheck": case "type-check": case "tsc": return "Type-check TypeScript";
		case "dev": case "start": case "serve": return "Start dev server";
		default: return `Run ${name} script`;
	}
}

function summarizePackageManager(pm: string, args: readonly string[]): string {
	if (args.includes("-v") || args.includes("--version")) return `Show ${pm} version`;
	const sub = firstPositional(args, ["--prefix", "--cwd", "-C", "--filter", "-w", "--workspace"]);
	if (!sub) return pm === "yarn" || pm === "bun" ? "Install dependencies" : `Run ${pm}`;
	const subIndex = args.findIndex((token) => unquote(token) === sub);
	const rest = subIndex >= 0 ? args.slice(subIndex + 1) : [];
	const script = firstPositional(rest);
	switch (sub) {
		case "test": case "t": return "Run tests";
		case "run": case "run-script": return describeScript(script);
		case "install": case "i": case "ci": case "add": case "update": return "Install dependencies";
		case "uninstall": case "remove": case "rm": return "Remove dependencies";
		case "build": return "Build project";
		case "start": return "Start app";
		case "dev": return "Start dev server";
		case "lint": return "Lint code";
		case "publish": return "Publish package";
		case "exec": case "x": case "dlx": return script ? `Run ${script}` : `Run ${pm} ${sub}`;
		case "create": return script ? `Create ${script} project` : "Create project";
		case "audit": return "Audit dependencies";
		case "outdated": return "Check outdated dependencies";
		default:
			// yarn / bun 可以直接 `yarn <script>` / `bun <script>`
			if (pm === "yarn" || pm === "bun") return describeScript(sub);
			return `Run ${pm} ${sub}`;
	}
}

function summarizeNode(args: readonly string[]): string {
	if (args.includes("--test")) return "Run tests";
	if (args.includes("-e") || args.includes("--eval") || args.includes("-p") || args.includes("--print")) {
		return "Run inline Node code";
	}
	if (args.includes("-v") || args.includes("--version")) return "Show Node version";
	const file = firstPositional(args, ["-r", "--require", "--import", "--loader", "--experimental-loader", "--input-type"]);
	if (!file) return "Run Node";
	if (file === "-") return "Run Node script from stdin";
	return `Run Node script ${showPath(file)}`;
}

function summarizePython(args: readonly string[]): string {
	const moduleIndex = args.indexOf("-m");
	if (moduleIndex >= 0) {
		const module = args[moduleIndex + 1] ? unquote(args[moduleIndex + 1]!) : undefined;
		if (!module) return "Run Python module";
		if (module === "unittest") return "Run Python unit tests";
		if (module === "pytest") return "Run pytest tests";
		if (module === "pip") return summarizePip(args.slice(moduleIndex + 2));
		return `Run Python module ${module}`;
	}
	if (args.includes("-c")) return "Run inline Python code";
	const file = firstPositional(args, ["-W", "-X"]);
	if (!file) return "Run Python";
	if (file === "-") return "Run Python script from stdin";
	return `Run Python script ${showPath(file)}`;
}

function summarizePip(args: readonly string[]): string {
	const sub = firstPositional(args);
	switch (sub) {
		case "install": return "Install Python packages";
		case "uninstall": return "Uninstall Python packages";
		case "freeze": case "list": return "List installed Python packages";
		default: return sub ? `Run pip ${sub}` : "Run pip";
	}
}

function summarizeDocker(verb: string, args: readonly string[]): string {
	const sub = firstPositional(args);
	if (!sub) return `Run ${verb}`;
	const subIndex = args.findIndex((token) => unquote(token) === sub);
	const rest = args.slice(subIndex + 1);
	const name = firstPositional(rest);
	switch (sub) {
		case "build": return "Build Docker image";
		case "run": return "Run Docker container";
		case "exec": return "Run command in container";
		case "ps": return "List containers";
		case "logs": return "Show container logs";
		case "pull": return "Pull Docker image";
		case "push": return "Push Docker image";
		case "stop": case "kill": return "Stop container";
		case "rm": return "Remove container";
		case "rmi": return "Remove Docker image";
		case "compose": {
			const action = firstPositional(rest);
			if (action === "up") return "Start Docker services";
			if (action === "down") return "Stop Docker services";
			if (action === "logs") return "Show service logs";
			return action ? `Run docker compose ${action}` : "Run docker compose";
		}
		default: return name ? `Run ${verb} ${sub} ${name}` : `Run ${verb} ${sub}`;
	}
}

function summarizePm2(args: readonly string[]): string {
	const sub = firstPositional(args);
	if (!sub) return "Run pm2";
	const subIndex = args.findIndex((token) => unquote(token) === sub);
	const name = firstPositional(args.slice(subIndex + 1));
	switch (sub) {
		case "restart": return name ? `Restart pm2 app ${name}` : "Restart pm2 app";
		case "start": case "startOrRestart": return name ? `Start pm2 app ${name}` : "Start pm2 app";
		case "stop": return name ? `Stop pm2 app ${name}` : "Stop pm2 app";
		case "delete": return name ? `Delete pm2 app ${name}` : "Delete pm2 app";
		case "logs": return "Show pm2 logs";
		case "list": case "status": case "ls": return "Show pm2 status";
		default: return `Run pm2 ${sub}`;
	}
}

const AUX_PHRASES: Record<string, string> = {
	cat: "Show file content",
	bat: "Show file content",
	less: "Show file content",
	more: "Show file content",
	head: "Show head of file",
	tail: "Show tail of file",
	nl: "Number lines",
	tac: "Reverse file",
	cut: "Extract columns",
	tr: "Translate characters",
	wc: "Count lines",
	diff: "Compare files",
	comm: "Compare sorted files",
	jq: "Query JSON",
	yq: "Query YAML",
	file: "Identify file type",
	sort: "Sort lines",
	uniq: "Deduplicate lines",
	column: "Format columns",
	fold: "Wrap lines",
	md5: "Compute checksum",
	shasum: "Compute checksum",
	sha256sum: "Compute checksum",
	xxd: "Hex dump",
	od: "Hex dump",
	strings: "Extract strings",
	grep: "Search files",
	egrep: "Search files",
	fgrep: "Search files",
	rg: "Search files",
	ag: "Search files",
	ack: "Search files",
	ls: "List files",
	find: "Find files",
	fd: "Find files",
	tree: "List directory tree",
	eza: "List files",
	du: "Show disk usage",
	stat: "Show file info",
	realpath: "Resolve path",
	readlink: "Resolve symlink",
	which: "Locate executable",
	type: "Identify command",
	mdfind: "Search files",
	locate: "Search files",
	dirname: "Show directory name",
	basename: "Show base name",
	sed: "Process text",
	awk: "Process text",
	gawk: "Process text",
	perl: "Process text",
};

/** 包一层 `timeout` 的解析：剥掉时长与旗标，再递归摘要真正的命令。 */
function unwrapTimeout(args: readonly string[]): SegmentSummary | undefined {
	let index = 0;
	// `-k 5` / `-s TERM` 这类带值旗标
	const valueFlags = ["-k", "--kill-after", "-s", "--signal"];
	while (index < args.length) {
		const token = args[index]!;
		if (valueFlags.includes(token)) {
			index += 2;
			continue;
		}
		if (token.startsWith("-")) {
			index += 1;
			continue;
		}
		break;
	}
	// 下一个是时长，再后面才是被包的命令
	index += 1;
	const inner = args.slice(index).map(unquote).join(" ").trim();
	if (!inner) return undefined;
	return summarizeSegment(inner);
}

function writePhrase(write: { target: string; append: boolean }): string {
	return `${write.append ? "Append" : "Write"} to ${showPath(write.target)}`;
}

function summarizeSegment(segment: string): SegmentSummary | undefined {
	const raw = segment.trim();
	if (!raw) return undefined;
	const write = writeRedirect(raw);
	const { verb, args } = segmentVerb(stripRedirects(raw));
	if (!verb) return write ? primary(writePhrase(write)) : undefined;
	// 写重定向就是这个动作本身（`cat > f <<EOF` / `echo x >> log`）。
	if (write && WRITE_REDIRECT_VERBS.has(verb)) return primary(writePhrase(write));
	const summary = summarizeVerb(verb, args, raw);
	if (!write) return summary;
	// 其余命令带写重定向（`npm test > log` / `grep x f > out`）：有主谓的并进去，
	// 没有主谓（或只是辅助段）就报写文件本身。
	const action = write.append ? "append" : "write";
	if (summary?.kind === "primary") return primary(`${summary.phrase} and ${action} to ${showPath(write.target)}`);
	return primary(writePhrase(write));
}

function summarizeVerb(verb: string, args: readonly string[], raw: string): SegmentSummary | undefined {
	if (verb === "timeout") {
		const inner = unwrapTimeout(args);
		if (inner) return inner;
	}

	if (verb === "for" || verb === "while" || verb === "until" || verb === "select") {
		return primary("Run shell loop");
	}
	if (verb === "if") return primary("Run shell conditional");
	if (verb === "do" || verb === "done" || verb === "then" || verb === "else" || verb === "elif" || verb === "fi" ||
		verb === "esac" || verb === "case") return undefined;

	if (verb === "cd" || verb === "pushd" || verb === "popd") {
		const dir = firstPositional(args);
		if (verb === "popd") return aux("Return to previous directory");
		return aux(dir ? `Change directory to ${showPath(dir)}` : "Change directory");
	}
	if (verb === "export" || verb === "set" || verb === "unset" || verb === "source" || verb === ".") {
		return aux("Set environment variables");
	}
	if (verb === "true" || verb === "false" || verb === ":" || verb === "wait") return undefined;
	if (verb === "sleep") return aux("Wait");
	if (verb === "pwd") return aux("Show current directory");
	if (verb === "date") return aux("Show date");
	if (verb === "uname") return aux("Show system info");
	if (verb === "echo" || verb === "printf") return aux("Print output");
	if (verb === "npx" || verb === "bunx") {
		const tool = firstPositional(args, ["-p", "--package", "-c", "--call"]);
		return primary(tool ? `Run ${tool}` : `Run ${verb}`);
	}

	if (verb === "git") return primary(summarizeGit(args));
	if (PACKAGE_MANAGERS.has(verb)) return primary(summarizePackageManager(verb, args));
	if (verb === "node" || verb === "nodejs") return primary(summarizeNode(args));
	if (/^python[\d.]*$/.test(verb)) return primary(summarizePython(args));
	if (/^pip[\d.]*$/.test(verb)) return primary(summarizePip(args));
	if (verb === "docker" || verb === "podman") return primary(summarizeDocker(verb, args));
	if (verb === "pm2") return primary(summarizePm2(args));

	if (verb === "pytest") return primary("Run pytest tests");
	if (verb === "jest" || verb === "vitest" || verb === "mocha" || verb === "ava" || verb === "tap") {
		return primary("Run tests");
	}
	if (verb === "tsc") return primary("Type-check TypeScript");
	if (verb === "eslint" || verb === "ruff" || verb === "oxlint" || verb === "flake8" || verb === "pylint") {
		return primary("Lint code");
	}
	if (verb === "prettier" || verb === "black" || verb === "gofmt") return primary("Format code");
	if (verb === "make") {
		const target = firstPositional(args, ["-C", "-f"]);
		return primary(target ? `Run make ${target}` : "Run make");
	}
	if (verb === "cargo") {
		const sub = firstPositional(args);
		switch (sub) {
			case "build": return primary("Build Rust project");
			case "test": return primary("Run Rust tests");
			case "run": return primary("Run Rust program");
			case "check": return primary("Check Rust code");
			case "fmt": return primary("Format Rust code");
			default: return primary(sub ? `Run cargo ${sub}` : "Run cargo");
		}
	}
	if (verb === "go") {
		const sub = firstPositional(args);
		switch (sub) {
			case "test": return primary("Run Go tests");
			case "build": return primary("Build Go project");
			case "run": return primary("Run Go program");
			case "vet": return primary("Vet Go code");
			case "fmt": return primary("Format Go code");
			default: return primary(sub ? `Run go ${sub}` : "Run go");
		}
	}
	if (verb === "bash" || verb === "sh" || verb === "zsh" || verb === "dash") {
		if (args.includes("-c")) return primary("Run inline shell command");
		const file = firstPositional(args);
		return primary(file ? `Run script ${showPath(file)}` : `Run ${verb}`);
	}

	// ── 文件 / 目录操作 ───────────────────────────────────────────────
	if (verb === "mkdir") {
		const dir = firstPositional(args);
		return primary(dir ? `Create directory ${showPath(dir)}` : "Create directory");
	}
	if (verb === "rm") {
		const targets = positionals(args);
		if (targets.length === 0) return primary("Delete files");
		const shown = targets.slice(0, 2).map((target) => showPath(target)).join(", ");
		return primary(`Delete ${shown}${targets.length > 2 ? " …" : ""}`);
	}
	if (verb === "rmdir") {
		const dir = firstPositional(args);
		return primary(dir ? `Remove directory ${showPath(dir)}` : "Remove directory");
	}
	if (verb === "mv" || verb === "cp") {
		const targets = positionals(args);
		const action = verb === "mv" ? "Move" : "Copy";
		if (targets.length >= 2) {
			return primary(`${action} ${showPath(targets[0]!)} to ${showPath(targets[targets.length - 1]!)}`);
		}
		return primary(verb === "mv" ? "Move files" : "Copy files");
	}
	if (verb === "touch") {
		const file = firstPositional(args);
		return primary(file ? `Create file ${showPath(file)}` : "Create file");
	}
	if (verb === "ln") {
		return primary("Create symlink");
	}
	if (verb === "chmod") return primary("Change file permissions");
	if (verb === "chown") return primary("Change file owner");
	if (verb === "truncate") return primary("Truncate file");
	if (verb === "tee") {
		const append = args.includes("-a") || args.includes("--append");
		const file = firstPositional(args);
		if (!file) return primary("Write output");
		return primary(`${append ? "Append" : "Write"} to ${showPath(file)}`);
	}
	if (verb === "sed" || verb === "perl") {
		if (/\s-[a-zA-Z]*i/.test(raw)) {
			const targets = positionals(args);
			const file = targets[targets.length - 1];
			return primary(file ? `Edit ${showPath(file)} in place` : "Edit file in place");
		}
		return aux(AUX_PHRASES[verb]!);
	}
	if (verb === "awk" || verb === "gawk") return aux(AUX_PHRASES[verb]!);

	// ── 网络 / 进程 ───────────────────────────────────────────────────
	if (verb === "curl") {
		const url = args.map(unquote).find((token) => /^https?:\/\//i.test(token));
		const target = url ?? firstPositional(args, [
			"-X", "--request", "-H", "--header", "-d", "--data", "--data-raw", "-o", "--output", "-u", "-F", "--form", "-A", "-b", "-c",
		]);
		if (!target) return primary("Run curl");
		const method = flagValue(args, "-X") ?? flagValue(args, "--request");
		const hasBody =
			args.includes("-d") || args.includes("--data") || args.includes("--data-raw") || args.includes("--data-binary");
		if ((method && method.toUpperCase() !== "GET") || hasBody) {
			return primary(`Send ${(method ?? "POST").toUpperCase()} request to ${target}`);
		}
		return primary(`Fetch ${target}`);
	}
	if (verb === "wget") {
		const url = args.map(unquote).find((token) => /^https?:\/\//i.test(token))
			?? firstPositional(args, ["-O", "-P", "--output-document", "--directory-prefix"]);
		return primary(url ? `Download ${url}` : "Run wget");
	}
	if (verb === "ssh") {
		const host = firstPositional(args, ["-i", "-p", "-l", "-o", "-F", "-L", "-R", "-D", "-J"]);
		return primary(host ? `Connect to ${host}` : "Run ssh");
	}
	if (verb === "scp") return primary("Copy files over SSH");
	if (verb === "rsync") {
		const targets = positionals(args, ["-e", "--exclude", "--include", "--exclude-from", "--filter"]);
		const dest = targets[targets.length - 1];
		return primary(dest ? `Sync files to ${showPath(dest)}` : "Sync files");
	}
	if (verb === "kill" || verb === "pkill" || verb === "killall") {
		const target = firstPositional(args);
		return primary(target ? `Stop process ${target}` : "Stop process");
	}
	if (verb === "systemctl") {
		const sub = firstPositional(args);
		const unitIndex = sub ? args.indexOf(sub) + 1 : 0;
		const unit = firstPositional(args.slice(unitIndex));
		switch (sub) {
			case "restart": return primary(unit ? `Restart service ${unit}` : "Restart service");
			case "start": return primary(unit ? `Start service ${unit}` : "Start service");
			case "stop": return primary(unit ? `Stop service ${unit}` : "Stop service");
			case "status": return primary(unit ? `Show status of ${unit}` : "Show service status");
			default: return primary(sub ? `Run systemctl ${sub}` : "Run systemctl");
		}
	}

	const auxPhrase = AUX_PHRASES[verb];
	if (auxPhrase) return aux(auxPhrase);

	// ── 兜底 ──────────────────────────────────────────────────────────
	const arg = firstPositional(args);
	const head = showPath(verb) ?? verb;
	return primary(arg ? `Run ${head} ${showPath(arg)}` : `Run ${head}`);
}

/** 把第二条起的首字母小写（`Commit changes` → `commit changes`），全大写缩写保持原样。 */
function lowerFirst(text: string): string {
	if (text.length < 2) return text;
	const first = text[0]!;
	const second = text[1]!;
	if (/[A-Z]/.test(first) && /[a-z]/.test(second)) return first.toLowerCase() + text.slice(1);
	return text;
}

const MAX_PHRASES = 3;

/** 所有段落都被视为 aux / 跳过时的兜底：从首个有效段取 `Run <verb> [arg]`。 */
function fallbackSummary(command: string): string | undefined {
	for (const segment of splitShellSegments(command)) {
		const { verb, args } = segmentVerb(stripRedirects(segment));
		if (!verb) continue;
		const arg = firstPositional(args);
		const head = showPath(verb);
		return arg ? `Run ${head} ${showPath(arg)}` : `Run ${head}`;
	}
	return undefined;
}

/**
 * 一条 bash 命令 → 一句英文摘要（离线，纯函数）。
 *
 * 空命令返回 `undefined`；其余任何非空命令都会有一句（未知命令落 `Run <cmd>` 兜底）。
 */
export function summarizeBashCommand(command: string): string | undefined {
	const trimmed = command.trim();
	if (!trimmed) return undefined;
	const primaryPhrases: string[] = [];
	const auxPhrases: string[] = [];
	for (const segment of splitShellSegments(trimmed)) {
		const summary = summarizeSegment(segment);
		if (!summary) continue;
		const bucket = summary.kind === "primary" ? primaryPhrases : auxPhrases;
		if (!bucket.includes(summary.phrase)) bucket.push(summary.phrase);
	}
	const phrases = primaryPhrases.length > 0 ? primaryPhrases : auxPhrases;
	if (phrases.length === 0) return fallbackSummary(trimmed);
	const shown = phrases.slice(0, MAX_PHRASES);
	const [first, ...rest] = shown;
	let sentence = first!;
	for (const phrase of rest) sentence += `, then ${lowerFirst(phrase)}`;
	return sentence;
}
