/**
 * bash-group / summary —— 离线摘要纯逻辑用例。
 *
 * Run with:  node --test clients/pi/extensions/bash-group/summary.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import { summarizeBashCommand } from "./summary.ts";

test("空命令 / 纯空白返回 undefined", () => {
	assert.equal(summarizeBashCommand(""), undefined);
	assert.equal(summarizeBashCommand("   \n\t "), undefined);
});

test("git：常见子命令", () => {
	assert.equal(summarizeBashCommand("git status"), "Show git status");
	assert.equal(summarizeBashCommand("git add -A"), "Stage changes");
	assert.equal(summarizeBashCommand("git commit -m 'feat: x'"), "Commit changes");
	assert.equal(summarizeBashCommand("git push origin main"), "Push commits");
	assert.equal(summarizeBashCommand("git checkout -b feat/login"), "Create branch feat/login");
	assert.equal(summarizeBashCommand("git switch main"), "Switch to branch main");
	assert.equal(summarizeBashCommand("git stash pop"), "Restore stashed changes");
	assert.equal(summarizeBashCommand("git -C /tmp status"), "Show git status");
	assert.equal(summarizeBashCommand("git rebase -i HEAD~3"), "Rebase branch");
});

test("多段命令：按顺序拼接，最多三条", () => {
	assert.equal(
		summarizeBashCommand("git add -A && git commit -m x && git push"),
		"Stage changes, then commit changes, then push commits",
	);
	assert.equal(
		summarizeBashCommand("npm test && npm run build && git push"),
		"Run tests, then build project, then push commits",
	);
});

test("包管理器：test / run / install 与脚本名", () => {
	assert.equal(summarizeBashCommand("npm test"), "Run tests");
	assert.equal(summarizeBashCommand("npm run build"), "Build project");
	assert.equal(summarizeBashCommand("pnpm run lint"), "Lint code");
	assert.equal(summarizeBashCommand("yarn install"), "Install dependencies");
	assert.equal(summarizeBashCommand("npm run test:unit"), "Run test:unit script");
	assert.equal(summarizeBashCommand("yarn build"), "Build project");
	assert.equal(summarizeBashCommand("npm --version"), "Show npm version");
});

test("cd / export / echo 作为 aux：有真实动作时让位", () => {
	assert.equal(summarizeBashCommand("cd /tmp && npm run lint"), "Lint code");
	assert.equal(summarizeBashCommand("export FOO=1 && npm test"), "Run tests");
	assert.equal(summarizeBashCommand("cd /tmp"), "Change directory to /tmp");
	assert.equal(summarizeBashCommand("echo hello"), "Print output");
	assert.equal(summarizeBashCommand("export FOO=1"), "Set environment variables");
});

test("node / python / pip", () => {
	assert.equal(summarizeBashCommand("node --test adapter/tests/*.test.js"), "Run tests");
	assert.equal(summarizeBashCommand("node --version"), "Show Node version");
	assert.equal(summarizeBashCommand("node -e 'console.log(1)'"), "Run inline Node code");
	assert.equal(summarizeBashCommand("node scripts/run.js"), "Run Node script scripts/run.js");
	assert.equal(summarizeBashCommand("python3 -m unittest gateway/tests/test_x.py"), "Run Python unit tests");
	assert.equal(summarizeBashCommand("python3 -m pytest -q"), "Run pytest tests");
	assert.equal(summarizeBashCommand("python3 scripts/run.py --flag"), "Run Python script scripts/run.py");
	assert.equal(summarizeBashCommand("python3 -c 'print(1)'"), "Run inline Python code");
	assert.equal(summarizeBashCommand("python3 - <<'PY'\nprint(1)\nPY"), "Run Python script from stdin");
	assert.equal(summarizeBashCommand("pip3 install requests"), "Install Python packages");
});

test("写重定向：heredoc / echo > / tee", () => {
	assert.equal(
		summarizeBashCommand("cat > /tmp/notes.txt <<'EOF'\nhello\nEOF"),
		"Write to /tmp/notes.txt",
	);
	assert.equal(summarizeBashCommand("echo ok >> log.txt"), "Append to log.txt");
	assert.equal(summarizeBashCommand("cat f > out.txt"), "Write to out.txt");
	assert.equal(summarizeBashCommand("tee -a log.txt"), "Append to log.txt");
	// 非写动词带重定向：主谓并进去，或退化成写文件本身
	assert.equal(summarizeBashCommand("npm test > log.txt"), "Run tests and write to log.txt");
	assert.equal(summarizeBashCommand("grep foo f > out.txt"), "Write to out.txt");
	// 静默丢弃 /dev/null 不算写文件
	assert.equal(summarizeBashCommand("ls -la dir 2>/dev/null"), "List files");
});

test("文件操作", () => {
	assert.equal(summarizeBashCommand("rm -rf /tmp/build"), "Delete /tmp/build");
	assert.equal(summarizeBashCommand("mkdir -p out/foo"), "Create directory out/foo");
	assert.equal(summarizeBashCommand("mv a.ts b.ts"), "Move a.ts to b.ts");
	assert.equal(summarizeBashCommand("cp a b"), "Copy a to b");
	assert.equal(summarizeBashCommand("touch foo.txt"), "Create file foo.txt");
	assert.equal(summarizeBashCommand("chmod +x run.sh"), "Change file permissions");
	assert.equal(summarizeBashCommand("sed -i 's/a/b/' f.ts"), "Edit f.ts in place");
});

test("网络 / 进程 / 服务", () => {
	assert.equal(
		summarizeBashCommand("curl -s https://example.com/api | jq ."),
		"Fetch https://example.com/api",
	);
	assert.equal(
		summarizeBashCommand("curl -X POST -d '{}' https://api.example.com/x"),
		"Send POST request to https://api.example.com/x",
	);
	assert.equal(summarizeBashCommand("wget https://example.com/a.tgz"), "Download https://example.com/a.tgz");
	assert.equal(summarizeBashCommand("ssh user@host"), "Connect to user@host");
	assert.equal(summarizeBashCommand("rsync -av src/ host:/dst/"), "Sync files to host:/dst/");
	assert.equal(summarizeBashCommand("pm2 restart litellm-adapter"), "Restart pm2 app litellm-adapter");
	assert.equal(summarizeBashCommand("systemctl restart nginx"), "Restart service nginx");
});

test("构建 / 测试 / 容器", () => {
	assert.equal(summarizeBashCommand("pytest -q"), "Run pytest tests");
	assert.equal(summarizeBashCommand("tsc --noEmit"), "Type-check TypeScript");
	assert.equal(summarizeBashCommand("eslint src"), "Lint code");
	assert.equal(summarizeBashCommand("make -C sub build"), "Run make build");
	assert.equal(summarizeBashCommand("docker compose up -d"), "Start Docker services");
	assert.equal(summarizeBashCommand("docker build -t x ."), "Build Docker image");
	assert.equal(summarizeBashCommand("bash scripts/setup.sh"), "Run script scripts/setup.sh");
	assert.equal(summarizeBashCommand("bash -c 'echo hi'"), "Run inline shell command");
});

test("timeout 包装：剥掉时长后摘要真正的命令", () => {
	assert.equal(summarizeBashCommand("timeout 30 npm test"), "Run tests");
	assert.equal(summarizeBashCommand("FOO=1 timeout 30 git push"), "Push commits");
});

test("shell 控制流与其它常见命令", () => {
	assert.equal(summarizeBashCommand("cd /tmp && for f in *; do echo $f; done"), "Run shell loop");
	assert.equal(summarizeBashCommand("npx --yes ali-skills runtime start"), "Run ali-skills");
	assert.equal(summarizeBashCommand("date +%Y-%m-%d"), "Show date");
});

test("兜底：未知命令 / 无有效动词", () => {
	assert.equal(summarizeBashCommand("./scripts/deploy.sh --prod"), "Run deploy.sh");
	assert.equal(summarizeBashCommand("true"), "Run true");
	assert.equal(summarizeBashCommand("npm test 2>&1 | grep -E '^ℹ'"), "Run tests");
});
