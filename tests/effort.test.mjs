import assert from "node:assert/strict";
import { test } from "node:test";
import { modelId, observedModel } from "../extensions/pstack/effort.ts";

const base = { model: "p/model:xhigh", actualModel: "p/model" };

test("provider effort wins over Pi and exposes a mismatch", () => {
	const label = observedModel({ ...base, thinkingLevel: "xhigh", providerThinkingLevel: "low" });
	assert.match(label, /provider: low; effort mismatch: requested xhigh/);
});

test("Pi levels are labeled, unknown effort isn't inferred from the request", () => {
	assert.equal(observedModel({ ...base, thinkingLevel: "xhigh" }), "p/model (Pi: xhigh)");
	assert.match(observedModel({ ...base, thinkingLevel: "off" }), /effort mismatch/);
	assert.equal(observedModel(base), "p/model (effort unknown)");
	assert.equal(observedModel({ model: base.model }), "no model response");
});

test("bare selectors do not imply effort and model mismatch is independent", () => {
	assert.equal(modelId("p/model:variant:high"), "p/model:variant");
	assert.equal(observedModel({ ...base, model: "p/other", providerThinkingLevel: "low" }),
		"p/model (provider: low; model mismatch)");
});
