import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const file = (relative) => readFileSync(path.join(root, relative), "utf8");
const skill = (name) => file(`skills/${name}/SKILL.md`);
const skills = readdirSync(path.join(root, "skills")).filter((name) =>
	existsSync(path.join(root, "skills", name, "SKILL.md")),
);
const playbooks = readdirSync(path.join(root, "skills/poteto-mode/playbooks"))
	.filter((name) => name.endsWith(".md"))
	.map((name) => `skills/poteto-mode/playbooks/${name}`);

function configuredRoles() {
	const source = file("extensions/pstack/config.ts");
	const start = source.indexOf("export const ROLE_NAMES");
	const end = source.indexOf("] as const;", start);
	assert.ok(start >= 0 && end > start, "ROLE_NAMES must be present");
	return [...source.slice(start, end).matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

test("upstream version matches the README pin", { skip: !process.env.PSTACK_CHECK_UPSTREAM }, async () => {
	const response = await fetch("https://raw.githubusercontent.com/cursor/plugins/main/pstack/plugin.json", {
		signal: AbortSignal.timeout(10000),
	});
	assert.ok(response.ok, `upstream returned HTTP ${response.status}`);
	const { version } = await response.json();
	assert.equal(file("README.md").match(/tracks upstream pstack ([\d.]+)/)?.[1], version,
		"Review the upstream pstack diff and update the port before changing the pin");
});

test("upstream 0.15.51 skills are ported with Pi invocation", () => {
	for (const name of ["reframe", "no-prose"]) {
		const text = skill(name);
		assert.match(text, new RegExp(`^name: ${name}$`, "m"));
		assert.match(text, /Use for \/skill:/);
		assert.doesNotMatch(text, /^disable-model-invocation:/m);
	}
	assert.match(skill("no-prose"), /\.pi\/agents/);
	assert.match(skill("no-prose"), /\.pi\/skills/);
	assert.doesNotMatch(skill("no-prose"), /\.cursor\//);
});

test("statechart gains Lean 4 while keeping its Pi frontmatter", () => {
	const text = skill("statechart");
	assert.match(text, /Use for \/skill:statechart/);
	assert.doesNotMatch(text, /^disable-model-invocation:/m);
	assert.match(text, /Lean 4 proofs/);
	assert.ok(existsSync(path.join(root, "skills/statechart/scripts/lean/Extract.lean")));
	assert.ok(existsSync(path.join(root, "skills/statechart/scripts/lean/pipeline.ts")));
	assert.match(file("skills/statechart/references/render.md"), /\.doubtPath/);
});

test("upstream poteto-help and eval rewrites retain Pi adaptations", () => {
	const help = skill("poteto-help");
	assert.match(help, /\[`\/skill:reframe`\]\(\.\.\/reframe\/SKILL\.md\)/);
	assert.match(help, /\[`\/skill:no-prose`\]\(\.\.\/no-prose\/SKILL\.md\)/);
	assert.match(help, /TLA\+ model or a Lean 4 proof as Mermaid charts/);
	const recipes = file("skills/poteto-help/references/recipes.md");
	assert.match(recipes, /\/skill:reframe/);
	assert.match(recipes, /\/skill:no-prose/);
	const evaluation = file("skills/poteto-mode/playbooks/eval.md");
	for (const phrase of ["Frame and preregister", "intention-to-treat", "blinded baseline-vs-variant pairs"]) {
		assert.ok(evaluation.includes(phrase), phrase);
	}
	assert.match(evaluation, /pi --mode json --print/);
	assert.match(evaluation, /Never glob Pi's global session directory/);
	assert.doesNotMatch(evaluation, /\.cursor\/|agent-transcripts\/|claude-opus/);
});

test("bundled skill names match their directories and avoid common local names", () => {
	for (const name of skills) assert.equal(skill(name).match(/^name: (.+)$/m)?.[1], name);
	for (const name of ["tdd", "teach"]) {
		assert.ok(skills.includes("pstack-" + name));
		assert.ok(!skills.includes(name));
		assert.ok(skill("poteto-help").includes(`[\`/skill:pstack-${name}\`](../pstack-${name}/SKILL.md)`));
	}
	for (const relative of [...skills.map(name => `skills/${name}/SKILL.md`), ...playbooks,
		"skills/poteto-help/references/prompting.md", "skills/poteto-help/references/recipes.md"]) {
		assert.doesNotMatch(file(relative), /(?:\/skill:|\.\.\/|\*\*)(?:tdd|teach)\b/, relative);
	}
});

test("installed Pi loads this checkout's skills without collisions", { skip: !process.env.PSTACK_PI_SDK }, async () => {
	const { createAgentSession, SessionManager } = await import(process.env.PSTACK_PI_SDK);
	const { session } = await createAgentSession({ sessionManager: SessionManager.inMemory() });
	try {
		const loaded = session.resourceLoader.getSkills();
		const winners = new Map(loaded.skills.map(item => [item.name, item.filePath]));
		for (const name of skills) {
			assert.equal(winners.get(name), path.join(root, "skills", name, "SKILL.md"), name);
		}
		assert.deepEqual(loaded.diagnostics.filter(item => item.path?.startsWith(root)), []);
	} finally {
		session.dispose();
	}
});

test("only principle skills and setup-pstack stay slash-only", () => {
	for (const name of skills) {
		const slashOnly = /^disable-model-invocation:\s*true$/m.test(skill(name));
		if (name.startsWith("principle-") || name === "setup-pstack") assert.ok(slashOnly, name);
		else assert.ok(!slashOnly, name);
	}
});

test("playbooks name the exact configured delegation roles", () => {
	const roles = configuredRoles();
	assert.deepEqual(roles, [
		"feature, refactoring",
		"bug-fix",
		"perf-issue",
		"hillclimb",
		"judgment and prose",
		"arena runners",
		"arena cross-judge pool",
		"swarm workers",
		"interrogate reviewers",
	]);
	const expected = {
		"skills/poteto-mode/playbooks/bug-fix.md": '`role: "bug-fix"`',
		"skills/poteto-mode/playbooks/feature.md": '`role: "feature, refactoring"`',
		"skills/poteto-mode/playbooks/refactoring.md": '`role: "feature, refactoring"`',
		"skills/poteto-mode/playbooks/perf-issue.md": '`role: "perf-issue"`',
		"skills/poteto-mode/playbooks/hillclimb.md": '`role: "hillclimb"`',
		"skills/arena/SKILL.md": '`role: "arena runners"`',
		"skills/swarm/SKILL.md": '`role: "swarm workers"`',
	};
	for (const [relative, needle] of Object.entries(expected)) {
		assert.ok(file(relative).includes(needle), `${relative} must contain ${needle}`);
	}
	const documents = [...skills.map((name) => `skills/${name}/SKILL.md`), ...playbooks];
	for (const relative of documents) {
		for (const match of file(relative).matchAll(/role:\s*"([^"]+)"/g)) {
			assert.ok(roles.includes(match[1]), `${relative}: unknown role ${match[1]}`);
		}
	}
	for (const relative of playbooks) {
		assert.doesNotMatch(
			file(relative),
			/configured (?:feature|refactoring|bug-fix|perf-issue|hillclimb) model/,
			relative,
		);
	}
});

test("a missing role inherits the parent model and how/no-comments may inherit", () => {
	const mode = skill("poteto-mode");
	assert.match(
		mode,
		/A missing `role`, or a role with no entry, or an entry of `inherit-parent` or `auto`, runs on the parent model\./,
	);
	assert.match(mode, /`how` and `no-comments` can omit `role` and inherit the parent model\./);
	for (const name of ["how", "no-comments"]) {
		const text = skill(name);
		assert.match(text, /no `role`[^.]*inherits the parent model/);
		assert.doesNotMatch(text, /role:\s*"/);
	}
});

test("optional background jobs are documented with the synchronous default", () => {
	const mode = skill("poteto-mode");
	for (const phrase of [
		"`background: true`",
		"`pstack_jobs`",
		"`status`",
		"`send`",
		"`wait`",
		"`result`",
		"`cancel`",
		"`id`",
		"`message`",
		"running job",
		"interactive mode",
		"only when useful",
		"external writes",
		"synchronous calls remain supported",
	]) {
		assert.ok(mode.includes(phrase), `poteto-mode must document ${phrase}`);
	}
	const autopilot = file("skills/poteto-mode/playbooks/autopilot-full.md");
	for (const phrase of [
		"background: true",
		"pstack_jobs",
		"status",
		"send",
		"wait",
		"result",
		"cancel",
		"external writes",
		"interactive mode",
		"Use background only when useful",
	]) {
		assert.ok(autopilot.includes(phrase), `autopilot-full must document ${phrase}`);
	}
	assert.match(
		file("skills/poteto-mode/playbooks/pause-safely.md"),
		/pstack_jobs` `action: "cancel"`/,
	);
});
