import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

// config.ts imports Pi, which is absent in this repo, so run it with the imports dropped.
function loadModelsForRole() {
	const source = readFileSync(new URL("../extensions/pstack/config.ts", import.meta.url), "utf8");
	const body = stripTypeScriptTypes(source).replace(/^import .*$/gm, "").replace(/^export /gm, "");
	return vm.runInNewContext(`${body}; modelsForRole`);
}

test("a parent-model alias keeps its seat in a panel list", () => {
	const modelsForRole = loadModelsForRole();
	const config = { roles: { panel: ["inherit-parent", "x/b", "auto"], alias: "inherit-parent", one: "x/a" } };
	const seats = (role) => Array.from(modelsForRole(config, role));

	assert.deepEqual(seats("panel"), [undefined, "x/b", undefined]);
	assert.deepEqual(seats("alias"), [undefined]);
	assert.deepEqual(seats("one"), ["x/a"]);
	assert.deepEqual(seats("unknown"), []);
	assert.deepEqual(seats(undefined), []);
});
