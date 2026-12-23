import assert from "node:assert/strict";
import { test } from "node:test";
import { load, userMessage } from "./poteto-harness.mjs";

const OPTIONS = { deliverAs: "followUp", expandPromptTemplates: true };
const ON = { customType: "pstack-mode", data: { enabled: true } };
const OFF = { customType: "pstack-mode", data: { enabled: false } };

test("bare /poteto-mode sends the skill command as a follow-up user message", async () => {
	const pi = load({ branch: [userMessage] });
	pi.emit("session_start");

	await pi.command("");

	assert.deepEqual(pi.calls.sent, [["pi", "/skill:poteto-mode", OPTIONS]]);
	assert.deepEqual(pi.calls.entries, [ON]);
	assert.deepEqual(pi.calls.status.at(-1), { key: "pstack-mode", value: "pstack: poteto mode" });
	assert.equal(pi.calls.waited, 0, "an interactive session is not held until the run ends");
});

test("a task argument is trimmed and appended to the skill command", async () => {
	const pi = load();
	pi.emit("session_start");

	await pi.command("  fix the parser  ");

	assert.deepEqual(pi.calls.sent, [["pi", "/skill:poteto-mode fix the parser", OPTIONS]]);
});

test("repeating the command, then the skill input it sends, records the mode once", async () => {
	const pi = load({ branch: [userMessage] });
	pi.emit("session_start");

	await pi.command("one");
	pi.emit("input", { text: "/skill:poteto-mode one" });
	pi.prompt();
	await pi.command("two");

	assert.deepEqual(pi.calls.entries, [ON]);
	assert.equal(pi.calls.sent.length, 2);
});

test("off disables the mode without sending a message, and on again records the change", async () => {
	const pi = load({ branch: [userMessage] });
	pi.emit("session_start");

	await pi.command("");
	await pi.command(" OFF ");
	await pi.command("off");

	assert.equal(pi.calls.sent.length, 1);
	assert.deepEqual(pi.calls.entries, [ON, OFF]);
	assert.deepEqual(pi.calls.status.at(-1), { key: "pstack-mode", value: undefined });
	assert.equal(pi.calls.notify.length, 2);
	assert.equal(pi.prompt(), undefined);

	await pi.command("");
	assert.deepEqual(pi.calls.entries, [ON, OFF, ON]);
});

test("print mode holds the command until the run it queued has started and settled", async () => {
	const pi = load({ mode: "print" });
	pi.emit("session_start");

	let returned = false;
	const running = pi.command("fix the parser").then(() => { returned = true; });
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(pi.calls.sent, [["pi", "/skill:poteto-mode fix the parser", OPTIONS]]);
	assert.equal(returned, false, "returning here lets pi --print exit before the run");

	assert.ok(pi.prompt(), "the run the command queued gets the sticky prompt");
	await running;
	assert.equal(pi.calls.waited, 1);
});

test("an awaited ctx.sendUserMessage is used when the command context has one", async () => {
	const pi = load({ mode: "print", awaitedSend: true });
	pi.emit("session_start");

	await pi.command("fix the parser");

	assert.deepEqual(pi.calls.sent, [["ctx", "/skill:poteto-mode fix the parser", OPTIONS]]);
	assert.equal(pi.calls.waited, 0);
});
