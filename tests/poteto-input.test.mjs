import assert from "node:assert/strict";
import { test } from "node:test";
import { load, modeEntry, userMessage } from "./poteto-harness.mjs";

// Print mode with a used session: nothing turns the mode on except the input itself.
function entersMode(text) {
	const pi = load({ mode: "print", branch: [userMessage] });
	pi.emit("session_start");
	assert.equal(pi.emit("input", { text }).action, "continue");
	const on = pi.prompt() !== undefined;
	assert.deepEqual(pi.calls.entries, on ? [{ customType: "pstack-mode", data: { enabled: true } }] : []);
	return on;
}

const READ = "Read /Users/x/pi-pstack/skills/poteto-mode/SKILL.md and follow it.";
const PREAMBLE = "You are working inside Orca, a multi-agent IDE.\n\n---\n\n";

test("the skill command enters the mode only at the start of the message", () => {
	assert.equal(entersMode("/skill:poteto-mode fix the parser"), true);
	assert.equal(entersMode("explain this:\n/skill:poteto-mode fix the parser"), false);
	assert.equal(entersMode("/skill:poteto-modeling"), false);
});

test("an Orca worker enters the mode when its task starts by reading the skill", () => {
	assert.equal(entersMode(`${PREAMBLE}=== TASK ===\n${READ}\n\nAdd a parser.`), true);
});

test("an Orca worker with another first line, or a mere mention, stays out", () => {
	assert.equal(entersMode(`${PREAMBLE}=== TASK ===\nAdd a parser.\n${READ}`), false);
	assert.equal(entersMode(`Someone wrote: ${READ}`), false);
});

test("an unmarked Orca task is not an interactive lead", () => {
	const pi = load();
	pi.emit("session_start");
	pi.emit("input", { text: `${PREAMBLE}=== TASK ===\nAdd a parser.` });
	assert.equal(pi.prompt(), undefined);
});

test("a fresh interactive root session is in the mode by default and records it once", () => {
	const pi = load();
	pi.emit("session_start");
	assert.deepEqual(pi.calls.entries, [], "starting a session writes nothing");
	assert.ok(pi.prompt());
	pi.emit("input", { text: "/skill:poteto-mode again" });
	assert.ok(pi.prompt());
	assert.deepEqual(pi.calls.entries, [{ customType: "pstack-mode", data: { enabled: true } }]);
	assert.deepEqual(pi.calls.status.at(-1), { key: "pstack-mode", value: "pstack: poteto mode" });
});

test("the default never applies to children, non-interactive runs, or sessions already in use", () => {
	const off = (options) => {
		const pi = load(options);
		pi.emit("session_start");
		return pi.prompt() === undefined && pi.calls.entries.length === 0;
	};
	assert.ok(off({ mode: "print" }));
	assert.ok(off({ mode: "json" }));
	assert.ok(off({ mode: "rpc" }));
	assert.ok(off({ parentSession: "/sessions/parent.jsonl" }));
	assert.ok(off({ branch: [userMessage] }));
	process.env.PI_PSTACK_CHILD = "1";
	try {
		assert.ok(off({}));
	} finally {
		delete process.env.PI_PSTACK_CHILD;
	}
});

test("off is respected over the default, across restarts and compaction", () => {
	const pi = load();
	pi.emit("session_start");
	return pi.command("off").then(() => {
		assert.equal(pi.prompt(), undefined);
		const resumed = load({ branch: pi.branch });
		resumed.emit("session_start");
		assert.equal(resumed.prompt(), undefined);
		resumed.emit("session_compact");
		assert.equal(resumed.prompt(), undefined);
		assert.deepEqual(resumed.calls.entries, []);
	});
});

test("the mode follows the branch the user navigates to", () => {
	const branch = [userMessage, modeEntry(true)];
	const pi = load({ mode: "print", branch });
	pi.emit("session_start");
	assert.ok(pi.prompt());

	branch.splice(0, branch.length, userMessage, modeEntry(true), modeEntry(false));
	pi.emit("session_tree");
	assert.equal(pi.prompt(), undefined);

	branch.splice(0, branch.length, userMessage);
	pi.emit("session_tree");
	assert.equal(pi.prompt(), undefined);
	assert.deepEqual(pi.calls.entries, [], "restoring writes nothing");
});

test("the sticky prompt requires playbook delegation and rules out self-implementation", () => {
	const pi = load();
	pi.emit("session_start");
	const prompt = pi.prompt();
	assert.ok(prompt.startsWith("BASE\n\n"));
	assert.match(prompt, /skills\/poteto-mode\/SKILL\.md/);
	assert.match(prompt, /playbook/);
	assert.match(prompt, /pstack_todo/);
	assert.match(prompt, /subagent tool with agent "poteto-agent"/);
	assert.match(prompt, /Do not write that code yourself/);
	assert.match(prompt, /inherit-parent.*still delegates.*never means the parent session does the work/s);
});
