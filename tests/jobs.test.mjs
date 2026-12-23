import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import vm from "node:vm";
import { connectWorker } from "../extensions/pstack/rpc.ts";

function setup() {
	const source = readFileSync(new URL("../extensions/pstack/jobs.ts", import.meta.url), "utf8");
	const body = stripTypeScriptTypes(source).replace(/^import .*$/gm, "").replace(/^export /gm, "");
	const register = vm.runInNewContext(body + "; registerJobs", {
		randomUUID, AbortController, StringEnum: () => {}, Type: new Proxy({}, { get: () => () => {} }),
	});
	const hooks = {}, notifications = [];
	let tool;
	const launch = register({
		on: (event, handler) => { hooks[event] = handler; },
		registerTool: definition => { tool = definition; },
		sendMessage: msg => notifications.push(msg.content),
	}, 1);
	const start = (...callbacks) => launch({mode: "rpc"}, callbacks.map(start => ({label: "test", start})))
		.split("\n").map(line => line.split(" ")[0]);
	const call = async (action, id, signal) => (await tool.execute("", {action, id}, signal)).content[0].text;
	return {hooks, notifications, start, call};
}

test("queued cancellation never starts the job and wait consumes its notification", async () => {
	const { start, call, notifications } = setup();
	const gate = Promise.withResolvers();
	let launched = false;
	const [a, b] = start(() => gate.promise, () => { launched = true; });
	assert.match(await call("status", b), /queued/);
	assert.match(await call("cancel", b), /cancelled/);
	const wait = call("wait", a);
	gate.resolve({failed:false, output:"first answer"});
	assert.match(await wait, /completed.*\nfirst answer/);
	assert.match(await call("result", a), /first answer/);
	assert.equal(launched, false);
	assert.deepEqual(notifications, []);
});

test("failed jobs notify once; shutdown aborts running jobs and drains the queue", async () => {
	const { start, call, notifications, hooks } = setup();
	let aborted = false, launched = false;
	const [a] = start(async () => { throw new Error("crash"); },
		signal => new Promise(resolve => signal.addEventListener("abort", () => { aborted = true; resolve({failed:true}); })),
		() => { launched = true; });
	await new Promise(resolve => setImmediate(resolve));
	assert.match(await call("result", a), /failed.*\nError: crash/);
	assert.equal(notifications.length, 1);
	await hooks.session_shutdown();
	assert.ok(aborted);
	assert.equal(launched, false);
	assert.equal(await call("status"), "No jobs.");
});

test("RPC sends are acknowledged or interruptible, and only settled closes input", async () => {
	const input = new PassThrough(), worker = {}, commands = [];
	input.on("data", chunk => commands.push(JSON.parse(chunk)));
	const rpc = connectWorker(input, worker, "test", assert.fail);
	rpc.receive({type:"response", id:commands[0].id, success:true, data:{disposition:"started"}});
	const send = worker.send("one");
	assert.equal(commands[1].type, "steer");
	rpc.receive({type:"response", id:commands[1].id, success:true, data:{disposition:"queued"}});
	await send;
	const controller = new AbortController();
	const pending = worker.send("two", controller.signal);
	controller.abort();
	await assert.rejects(pending, /interrupted/);
	rpc.receive({type:"agent_end"});
	assert.equal(input.writableEnded, false);
	rpc.receive({type:"agent_settled"});
	assert.equal(input.writableEnded, true);
	assert.equal(worker.send, undefined);
	rpc.close();
});
