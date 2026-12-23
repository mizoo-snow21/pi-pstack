import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { registerGuard, seatOf } from "../extensions/pstack/guard.ts";

const BOTS = join(homedir(), ".orca", "bots");
const SEATS = {
	person: { cwd: join(homedir(), "work") },
	worker: { cwd: join(homedir(), "work"), handle: "structworker_1" },
	bot: { cwd: join(BOTS, "secretary") },
	"github-bot": { cwd: join(BOTS, "issue-notice") },
};
const REAL_HANDLE = process.env.ORCA_TERMINAL_HANDLE;

function setHandle(handle) {
	if (handle === undefined) delete process.env.ORCA_TERMINAL_HANDLE;
	else process.env.ORCA_TERMINAL_HANDLE = handle;
}
afterEach(() => setHandle(REAL_HANDLE));

// Runs one bash command as the given seat: "ran", "blocked", or the prompts it raised.
function load(seat, { answer = "Allow once", hasUI = true, isChild = false } = {}) {
	const { cwd, handle } = SEATS[seat];
	setHandle(handle);
	const handlers = {};
	const prompts = [];
	registerGuard({ on: (name, fn) => { handlers[name] = fn; } }, isChild);
	handlers.session_start();
	const ctx = { cwd, hasUI, ui: { select: async (title, options) => { prompts.push({ title, options }); return answer === "always" ? options[1] : answer; } } };
	const run = async (command, toolName = "bash") => await handlers.tool_call({ toolName, input: { command } }, ctx);
	return { run, prompts };
}

test("the seat comes from the worker handle, then the bot folder", () => {
	assert.equal(seatOf("/tmp", { ORCA_TERMINAL_HANDLE: "structworker_1" }), "worker");
	assert.equal(seatOf(join(BOTS, "issue-notice"), { ORCA_TERMINAL_HANDLE: "structworker_1" }), "worker");
	assert.equal(seatOf("/tmp", { ORCA_TERMINAL_HANDLE: "term_1" }), "person");
	assert.equal(seatOf(join(BOTS, "issue-notice"), {}), "github-bot");
	assert.equal(seatOf(join(BOTS, "manager", "memory"), {}), "bot");
	for (const cwd of [BOTS, homedir(), "/", join(homedir(), ".orca", "bots-old", "x")]) assert.equal(seatOf(cwd, {}), "person");
});

const RUNS = ["git push origin main", "gh pr create --fill", "gh pr edit 3 --title x", "git push && gh pr create --fill", "ls -la"];
const CLOSES = ["gh pr merge 3", "gh pr close 3", "git push && gh pr merge 3", "gh pr edit 3 --title x; gh pr merge 3"];
const REFUSED = ["rm -rf build", "rm --recursive build", "terraform apply", "kubectl delete pod x", "vercel deploy", "gt submit", "git push && rm -r build"];

for (const seat of ["worker", "bot", "github-bot"]) {
	test(`${seat}: never asks`, async () => {
		const pi = load(seat);
		for (const command of RUNS) assert.equal(await pi.run(command), undefined, command);
		for (const command of CLOSES) {
			const result = await pi.run(command);
			if (seat === "github-bot") assert.equal(result, undefined, command);
			else assert.match(result.reason, /GitHub bot/, command);
		}
		for (const command of REFUSED) assert.equal((await pi.run(command)).block, true, command);
		assert.match((await pi.run("rm -rf build")).reason, /find <dir> -delete/);
		assert.deepEqual(pi.prompts, []);
	});
}

test("an unattended seat keeps the same rules without a UI", async () => {
	const pi = load("worker", { hasUI: false });
	assert.equal(await pi.run("git push"), undefined);
	assert.equal((await pi.run("rm -r build")).block, true);
});

test("person: every known operation asks as before", async () => {
	const pi = load("person");
	const known = [...RUNS.slice(0, -1), ...CLOSES, ...REFUSED];
	for (const command of known) assert.equal(await pi.run(command), undefined, command);
	assert.equal(pi.prompts.length, known.length);
	assert.equal(pi.prompts[0].title, "Allow git push?\n\ngit push origin main");
	assert.deepEqual(pi.prompts[0].options, ["Allow once", "Always allow git push in this session", "Deny"]);
	assert.equal(await pi.run("ls -la"), undefined);
	assert.equal(await pi.run("git push", "read"), undefined);
	assert.equal(pi.prompts.length, known.length);
});

test("person: deny blocks, always allow asks once, no UI blocks", async () => {
	assert.deepEqual(await load("person", { answer: "Deny" }).run("git push"), { block: true, reason: "User declined git push." });
	// Closing the prompt without choosing counts as a refusal.
	assert.equal((await load("person", { answer: null }).run("git push")).block, true);
	const always = load("person", { answer: "always" });
	await always.run("gh pr create --fill");
	await always.run("gh pr merge 3");
	assert.equal(always.prompts.length, 1);
	assert.match((await load("person", { hasUI: false }).run("git push")).reason, /requires explicit user confirmation/);
});

test("a subagent is refused in every seat", async () => {
	for (const seat of Object.keys(SEATS)) assert.match((await load(seat, { isChild: true }).run("git push")).reason, /Only the parent/);
});
