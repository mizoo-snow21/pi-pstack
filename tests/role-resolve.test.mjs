import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import vm from "node:vm";

// config.ts imports Pi, which is absent in this repo, so run it with the imports stubbed.
async function load() {
	const dir = await fs.mkdtemp(path.join(tmpdir(), "pstack-config-"));
	const source = readFileSync(new URL("../extensions/pstack/config.ts", import.meta.url), "utf8");
	const body = stripTypeScriptTypes(source).replace(/^import .*$/gm, "").replace(/^export /gm, "");
	const api = vm.runInNewContext(`${body}; ({ resolveModels, retiredRoles, readConfig })`, { fs, path, getAgentDir: () => dir });
	const file = path.join(dir, "pstack", "models.json");
	await fs.mkdir(path.dirname(file));
	return { ...api, file };
}

const config = {
	version: 1,
	roles: {
		"feature, refactoring": "x/feat",
		"bug-fix": "x/bug",
		"swarm workers": "inherit-parent",
		"arena runners": ["x/a", "auto", "x/c"],
		"my custom": "x/custom",
		"how critics": "x/old",
	},
};

test("resolveModels maps each task to a model and says why", async () => {
	const { resolveModels } = await load();
	const resolve = (tasks, parent = "p/parent", defaultRole) => structuredClone(resolveModels(config, tasks, parent, defaultRole));
	const models = (...args) => resolve(...args).map((entry) => entry.model);

	assert.deepEqual(models([{ role: "feature" }, { role: "Refactoring" }, { role: "bugfix" }, { role: "bug fix" }, { role: " My-Custom " }]), ["x/feat", "x/feat", "x/bug", "x/bug", "x/custom"]);
	assert.deepEqual(resolve([{ role: "nope" }, {}, { role: "perf" }, { role: "swarm" }, { role: "constructor" }]).map((entry) => [entry.model, /parent model/.test(entry.reason)]), Array(5).fill(["p/parent", true]));
	assert.equal(resolveModels(config, [{ role: "nope" }], undefined)[0].model, undefined);

	assert.deepEqual(resolve([{ role: "bug-fix", model: "y/override" }]), [{ model: "y/override", role: "bug-fix", reason: "explicit model override" }]);

	assert.deepEqual(models([{ model: "inherit-parent" }, { model: "auto" }]), ["p/parent", "p/parent"]);

	// Seats cycle per role, whatever sits between them, and an explicit model takes no seat.
	assert.deepEqual(models([{ role: "arena" }, { role: "bugfix" }, { role: "arena", model: "y/z" }, { role: "arena" }, { role: "arena" }, { role: "arena" }]), ["x/a", "x/bug", "y/z", "p/parent", "x/c", "x/a"]);

	assert.deepEqual(models([{}, { role: "feature" }, {}], "p/parent", "arena runners"), ["x/a", "x/feat", "p/parent"]);
});

test("inherited seats keep parent effort without rewriting explicit selectors", async () => {
	const { resolveModels } = await load();
	const parent = "p/parent:xhigh";
	const options = { roles: { panel: ["auto", "inherit-parent", "p/other:low"] } };
	const tasks = [{}, { role: "unknown" }, { model: "auto" }, { model: "inherit-parent" },
		{ role: "panel" }, { role: "panel" }, { role: "panel" }, { model: "p/parent:off" }, { model: "p/other" }];
	assert.deepEqual(Array.from(resolveModels(options, tasks, parent), item => item.model),
		[parent, parent, parent, parent, parent, parent, "p/other:low", "p/parent:off", "p/other"]);
});

test("retiredRoles lists retired entries and leaves the config alone", async () => {
	const { retiredRoles } = await load();
	const before = structuredClone(config);
	assert.deepEqual(Array.from(retiredRoles(config)), ["how critics"]);
	assert.deepEqual(config, before);
});

test("readConfig defaults on a missing file and reports a broken one", async () => {
	const { readConfig, file } = await load();
	assert.equal((await readConfig()).roles["bug-fix"], "inherit-parent");

	await fs.writeFile(file, JSON.stringify({ version: 1, roles: { "my custom": "x/custom", "how critics": ["x/old"] } }));
	const roles = structuredClone((await readConfig()).roles);
	assert.equal(roles["my custom"], "x/custom");
	assert.deepEqual(roles["how critics"], ["x/old"]);

	await fs.writeFile(file, "{ nope");
	await assert.rejects(readConfig(), /models\.json is not valid JSON/);
	await fs.writeFile(file, JSON.stringify({ roles: {} }));
	await assert.rejects(readConfig(), /malformed/);
	await fs.writeFile(file, JSON.stringify({ version: 1, roles: { "bug-fix": 3 } }));
	await assert.rejects(readConfig(), /role "bug-fix" must be/);
	await fs.rm(file);
	await fs.mkdir(file);
	await assert.rejects(readConfig(), /Cannot read pstack config/);
});
