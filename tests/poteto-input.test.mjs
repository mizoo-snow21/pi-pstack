import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

const source = readFileSync(new URL("../extensions/pstack/index.ts", import.meta.url), "utf8");
const start = source.indexOf('pi.on("input"');
const end = source.indexOf('pi.on("before_agent_start"', start);
assert.ok(start > 0 && end > start, "input handler block must be present");

function entersMode(text) {
	const entries = [];
	let handler;
	const pi = { on: (_name, fn) => { handler = fn; }, appendEntry: (type, data) => entries.push({ type, enabled: data.enabled }) };
	const context = { pi, MODE_ENTRY: "pstack-mode", potetoMode: false };
	vm.runInNewContext(stripTypeScriptTypes(source.slice(start, end)), context);
	assert.equal(handler({ text }).action, "continue");
	assert.equal(entries.length > 0, context.potetoMode);
	return context.potetoMode;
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
