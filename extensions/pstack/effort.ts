const suffix = /:(off|minimal|low|medium|high|xhigh|max)$/;

export function modelId(selector: string) {
  return selector.replace(suffix, "");
}

type Observation = {
  model?: string;
  actualModel?: string;
  thinkingLevel?: string;
  providerThinkingLevel?: string;
};

export function observedModel(result: Observation) {
  if (!result.actualModel) return "no model response";
  const { model, actualModel, thinkingLevel, providerThinkingLevel } = result;
  const requested = model?.match(suffix)?.[1];
  const effort = providerThinkingLevel ?? thinkingLevel;
  const label = providerThinkingLevel ? "provider" : "Pi";
  const notes = [effort ? `${label}: ${effort}` : "effort unknown"];
  if (model && modelId(model) !== actualModel) notes.push("model mismatch");
  if (requested && effort && requested !== effort) notes.push(`effort mismatch: requested ${requested}`);
  return `${actualModel} (${notes.join("; ")})`;
}
