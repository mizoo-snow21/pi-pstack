import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { StringEnum } from "@earendil-works/pi-ai";
import type { Message } from "@earendil-works/pi-ai";
import { getAgentDir, SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { bundledAgentsDirectory, discoverAgents, projectAgentsDirectory, type AgentConfig, type AgentScope } from "./agents.ts";
import { ROLE_NAMES, canonicalRole, configPath, resolveModels, retiredRoles, readConfig, writeConfig } from "./config.ts";
import { modelId, observedModel } from "./effort.ts";
import { registerMode } from "./mode.ts";
import { registerJobs, type Worker } from "./jobs.ts";
import { connectWorker, type RpcEvent } from "./rpc.ts";

const MAX_PARALLEL_TASKS = 8;
const MAX_CONCURRENCY = 4;
const MAX_MODEL_OUTPUT_BYTES = 50 * 1024;
const isChild = process.env.PI_PSTACK_CHILD === "1";

const Task = Type.Object({
  agent: Type.String({ description: "Agent name. Use poteto-agent for pstack implementation delegates." }),
  task: Type.String({ description: "Self-contained delegated task. Point to files instead of inlining large payloads." }),
  model: Type.Optional(Type.String({ description: "Pi model selector (provider/model). Overrides the role configuration." })),
  role: Type.Optional(Type.String({ description: "pstack model role configured by /setup-pstack." })),
  cwd: Type.Optional(Type.String({ description: "Working directory for this child Pi process." })),
});

const SubagentParams = Type.Object({
  agent: Type.Optional(Type.String()),
  task: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()),
  role: Type.Optional(Type.String({ description: "Role for a single task, or default for tasks/chain. Unconfigured roles inherit the parent model." })),
  background: Type.Optional(Type.Boolean({ description: "Start single or parallel jobs in TUI/RPC and return ids for pstack_jobs." })),
  cwd: Type.Optional(Type.String()),
  tasks: Type.Optional(Type.Array(Task)),
  chain: Type.Optional(Type.Array(Task)),
  agentScope: Type.Optional(
    StringEnum(["bundled", "user", "project", "both"] as const, {
      description: "Agent locations. bundled is the safe default. Project agents require explicit opt-in.",
      default: "bundled",
    }),
  ),
  confirmProjectAgents: Type.Optional(Type.Boolean({ default: true })),
});

type TaskInput = {
  agent: string;
  task: string;
  model?: string;
  role?: string;
  cwd?: string;
};

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; turns: number };
type ChildResult = {
  agent: string;
  source: string;
  task: string;
  model?: string;
  actualModel?: string;
  thinkingLevel?: string;
  providerThinkingLevel?: string;
  reason?: string;
  elapsedMs?: number;
  exitCode: number;
  messages: Message[];
  stderr: string;
  usage: Usage;
  stopReason?: string;
  errorMessage?: string;
};

function packageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
}

function resultText(result: ChildResult): string {
  const final = [...result.messages].reverse().find((message) => message.role === "assistant");
  if (final?.role === "assistant") {
    const text = final.content.find((part) => part.type === "text");
    if (text?.type === "text") return text.text;
  }
  return result.errorMessage || result.stderr || "(no output)";
}

function failure(result: ChildResult): boolean {
  return result.exitCode !== 0 || !result.actualModel || result.stopReason === "error" || result.stopReason === "aborted";
}

function report(result: ChildResult): string {
  const requested = result.model ?? "Pi default";
  const actual = observedModel(result);
  const duration = ((result.elapsedMs ?? 0) / 1000).toFixed(1);
  return `${result.agent} · ${result.reason} · requested ${requested} → ${actual} · ${duration}s · ${result.stopReason === "aborted" ? "cancelled" : failure(result) ? "failed" : "completed"}\n${truncate(resultText(result))}`;
}

function truncate(text: string): string {
  if (Buffer.byteLength(text) <= MAX_MODEL_OUTPUT_BYTES) return text;
  let output = text.slice(0, MAX_MODEL_OUTPUT_BYTES);
  while (Buffer.byteLength(output) > MAX_MODEL_OUTPUT_BYTES) output = output.slice(0, -1);
  return `${output}\n\n[Output truncated. Full transcript is retained in the tool details.]`;
}

function piInvocation(args: string[]): { command: string; args: string[] } {
  const script = process.argv[1];
  if (script && fs.existsSync(script) && !script.startsWith("/$bunfs/root/")) {
    return { command: process.execPath, args: [script, ...args] };
  }
  const executable = path.basename(process.execPath).toLowerCase();
  return /^(node|bun)(\.exe)?$/.test(executable)
    ? { command: "pi", args }
    : { command: process.execPath, args };
}

async function temporaryPrompt(agent: AgentConfig): Promise<{ directory: string; file: string }> {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "pi-pstack-agent-"));
  const file = path.join(directory, `${agent.name.replace(/[^a-z0-9_.-]/gi, "_")}.md`);
  let prompt = agent.systemPrompt.trim();
  if (agent.name === "poteto-agent") {
    prompt += `\n\nBefore any work, use the read tool to load ${path.join(packageRoot(), "skills/poteto-mode/SKILL.md")} in full, then ${path.join(packageRoot(), "skills/poteto-mode/worker.md")}. They are the canonical Pi pstack mode and its delegate rules.`;
  }
  await fsp.writeFile(file, prompt, { encoding: "utf8", mode: 0o600 });
  return { directory, file };
}

async function runChild(
  parentCwd: string,
  task: TaskInput,
  agents: AgentConfig[],
  selection: ReturnType<typeof resolveModels>[number],
  signal: AbortSignal | undefined,
  onUpdate?: (result: ChildResult) => void,
  worker?: Worker,
): Promise<ChildResult> {
  signal?.throwIfAborted();
  const started = Date.now();
  const { model, reason } = selection;
  const agent = agents.find((candidate) => candidate.name === task.agent);
  if (!agent) {
    return {
      agent: task.agent,
      source: "unknown",
      task: task.task,
      model, reason,
      exitCode: 1,
      messages: [],
      stderr: `Unknown agent ${JSON.stringify(task.agent)}. Available agents: ${agents.map((item) => item.name).join(", ") || "none"}.`,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
    };
  }

  const result: ChildResult = {
    agent: agent.name,
    source: agent.source,
    task: task.task,
    model, reason,
    exitCode: 0,
    messages: [],
    stderr: "",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
  };
  const temp = await temporaryPrompt(agent);
  try {
    const args = ["--mode", worker ? "rpc" : "json", "--no-session", "--extension", fileURLToPath(import.meta.url), "--append-system-prompt", temp.file];
    signal?.throwIfAborted();
    if (model) args.push("--model", model);
    if (agent.tools?.length) args.push("--tools", agent.tools.join(","));
    const prompt = `Delegated task:\n${task.task}`;
    if (!worker) args.push("--print", prompt);

    await new Promise<void>((resolve) => {
      const invocation = piInvocation(args);
      const child = spawn(invocation.command, invocation.args, {
        cwd: task.cwd ?? parentCwd,
        env: { ...process.env, PI_PSTACK_CHILD: "1" },
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
      });
      let killTimer: NodeJS.Timeout | undefined;
      const terminate = () => {
        if (killTimer) return;
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), 5000);
      };
      const rpc = worker && connectWorker(child.stdin, worker, prompt, error => {
        result.errorMessage = error;
        terminate();
      });
      if (!worker) child.stdin.end();
      let buffer = "";
      let aborted = false;
      const update = () => onUpdate?.(result);
      const parse = (line: string) => {
        if (!line.trim()) return;
        try {
          const event = JSON.parse(line) as RpcEvent & { message?: Message };
          rpc?.receive(event);
          if (event.type === "agent_settled" && event.aborted) aborted = true;
          if ((event.type === "message_end" || event.type === "tool_result_end") && event.message) {
            result.messages.push(event.message);
            if (event.message.role === "assistant") {
              result.usage.turns += 1;
              const usage = event.message.usage;
              if (usage) {
                result.usage.input += usage.input ?? 0;
                result.usage.output += usage.output ?? 0;
                result.usage.cacheRead += usage.cacheRead ?? 0;
                result.usage.cacheWrite += usage.cacheWrite ?? 0;
                result.usage.cost += usage.cost?.total ?? 0;
              }
              result.stopReason = event.message.stopReason;
              result.errorMessage = event.message.errorMessage;
              result.actualModel = `${event.message.provider}/${event.message.model}`;
              result.thinkingLevel = event.message.thinkingLevel;
              result.providerThinkingLevel = event.message.providerThinkingLevel;
              if (worker) worker.actual = observedModel(result);
            }
            update();
          }
        } catch {
          // JSON mode can include diagnostics from third-party extensions. Ignore non-events.
        }
      };
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        lines.forEach(parse);
      });
      child.stderr.on("data", chunk => { result.stderr += chunk.toString(); });
      child.on("error", error => { result.errorMessage = error.message; });
      const kill = () => { aborted = true; terminate(); };
      child.on("close", (code) => {
        if (buffer.trim()) parse(buffer);
        signal?.removeEventListener("abort", kill);
        clearTimeout(killTimer);
        rpc?.close();
        result.elapsedMs = Date.now() - started;
        result.exitCode = result.errorMessage ? 1 : code ?? 1;
        if (aborted) result.stopReason = "aborted";
        resolve();
      });
      if (signal?.aborted) kill();
      else signal?.addEventListener("abort", kill, { once: true });
    });
  } finally {
    await fsp.rm(temp.directory, { recursive: true, force: true });
  }
  return result;
}

async function runLimited<T>(items: T[], callback: (item: T, index: number) => Promise<ChildResult>): Promise<ChildResult[]> {
  const results = new Array<ChildResult>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENCY, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await callback(items[index], index);
      }
    }),
  );
  return results;
}

function knownExternalWrite(command: string): string | undefined {
  const patterns: Array<[RegExp, string]> = [
    [/\bgit\s+push\b/, "git push"],
    [/\bgh\s+pr\s+(create|edit|merge|close)\b/, "GitHub pull-request mutation"],
    [/\bgt\s+(submit|merge|create)\b/, "Graphite mutation"],
    [/\b(terraform|tofu)\s+(apply|destroy)\b/, "infrastructure mutation"],
    [/\bkubectl\s+(apply|delete|rollout)\b/, "Kubernetes mutation"],
    [/\b(vercel|flyctl|railway)\s+(deploy|promote)\b/, "deployment"],
    [/\brm\s+(-[A-Za-z]*r|--recursive)/, "recursive deletion"],
  ];
  return patterns.find(([pattern]) => pattern.test(command))?.[1];
}

export default function (pi: ExtensionAPI) {
  registerMode(pi);
  let todos: string[] = [];
  // 「このセッションでは常に許可」を選んだ操作の種類。session_start で空に戻す
  let alwaysAllowed = new Set<string>();

  pi.on("session_start", (_event, ctx) => {
    todos = [];
    alwaysAllowed = new Set<string>();
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "custom" && entry.customType === "pstack-todo") {
        const items = (entry.data as { items?: unknown }).items;
        if (Array.isArray(items) && items.every((item) => typeof item === "string")) todos = items;
      }
    }
  });

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return;
    const input = event.input as { command?: string };
    const operation = input.command ? knownExternalWrite(input.command) : undefined;
    if (!operation) return;
    if (isChild) return { block: true, reason: "Only the parent may approve external operations." };
    if (!ctx.hasUI) return { block: true, reason: `${operation} requires explicit user confirmation; non-interactive Pi cannot request it.` };
    if (alwaysAllowed.has(operation)) return;
    const allowOnce = "Allow once";
    const allowAlways = `Always allow ${operation} in this session`;
    const choice = await ctx.ui.select(`Allow ${operation}?\n\n${input.command}`, [allowOnce, allowAlways, "Deny"]);
    if (choice === allowAlways) alwaysAllowed.add(operation);
    if (choice !== allowOnce && choice !== allowAlways) return { block: true, reason: `User declined ${operation}.` };
  });


  pi.registerCommand("setup-pstack", {
    description: "Interactively map pstack delegation roles to models available in Pi.",
    handler: async (_args, ctx) => {
      if (isChild) throw new Error("Only the parent can change model settings.");
      const config = await readConfig();
      const available = (ctx.scopedModels.length ? ctx.scopedModels.map((entry) => entry.model) : ctx.modelRegistry.getAvailable())
        .map((model) => `${model.provider}/${model.id}`);
      const choices = ["inherit-parent", ...new Set(available)];
      if (!ctx.hasUI) return;
      const retired = retiredRoles(config);
      if (retired.length && await ctx.ui.confirm("Remove retired pstack role settings?", retired.join("\n"))) {
        for (const role of retired) delete config.roles[role];
      }
      for (const role of ROLE_NAMES) {
        const current = config.roles[role];
        const keep = `Keep: ${Array.isArray(current) ? current.join(", ") : current}`;
        const selected = await ctx.ui.select(`Model for ${role}`, [keep, ...choices]);
        if (!selected) return;
        if (selected !== keep) config.roles[role] = selected;
      }
      await writeConfig(config);
      ctx.ui.notify(`Saved pstack model settings to ${configPath()}. Set a panel list with pstack_config (models). Next, if the project lacks them: /skill:create-verification-skill, /skill:create-formal-verification-skill.`, "info");
    },
  });

  pi.registerTool({
    name: "pstack_todo",
    label: "Pstack Todo",
    description: "Maintain pstack's current task checklist. Use at the start of non-trivial multi-step work, then update it as work advances.",
    parameters: Type.Object({
      action: StringEnum(["get", "set", "add", "complete"] as const),
      items: Type.Optional(Type.Array(Type.String())),
      item: Type.Optional(Type.String()),
    }),
    async execute(_id, params) {
      if (params.action === "set") todos = params.items ?? [];
      if (params.action === "add" && params.item) todos = [...todos, params.item];
      if (params.action === "complete" && params.item) todos = todos.map((item) => item === params.item ? `[done] ${item}` : item);
      pi.appendEntry("pstack-todo", { items: todos });
      return { content: [{ type: "text", text: todos.length ? todos.map((item, index) => `${index + 1}. ${item}`).join("\n") : "No pstack todo items." }], details: { items: todos } };
    },
  });

  pi.registerTool({
    name: "pstack_sessions",
    label: "Pstack Sessions",
    description: "List Pi session files for the current working directory. Use before reading prior Pi transcripts; never glob other project session directories.",
    parameters: Type.Object({ action: StringEnum(["list"] as const) }),
    async execute(_id, _params, _signal, _update, ctx) {
      const sessions = await SessionManager.list(ctx.cwd);
      const files = sessions.map((session) => session.path);
      return { content: [{ type: "text", text: files.join("\n") || "No saved sessions for this working directory." }], details: { files } };
    },
  });

  pi.registerTool({
    name: "pstack_config",
    label: "Pstack Config",
    description: "Read or update pstack's role-to-model configuration. Use list-models before setting a model. inherit-parent makes a subagent use the parent session model.",
    parameters: Type.Object({
      action: StringEnum(["get", "list-models", "set"] as const),
      role: Type.Optional(Type.String()),
      model: Type.Optional(Type.String()),
      models: Type.Optional(Type.Array(Type.String(), { description: "Optional ordered model pool for a parallel review role." })),
    }),
    async execute(_id, params, _signal, _update, ctx) {
      if (params.action === "list-models") {
        const models = (ctx.scopedModels.length ? ctx.scopedModels.map((entry) => entry.model) : ctx.modelRegistry.getAvailable())
          .map((model) => `${model.provider}/${model.id}`);
        return { content: [{ type: "text", text: ["inherit-parent", ...models].join("\n") }], details: { models } };
      }
      const config = await readConfig();
      if (params.action === "set") {
        if (isChild) throw new Error("Only the parent can change model settings.");
        if (!params.role || (!params.model && !params.models?.length)) throw new Error("pstack_config set requires role plus model or models.");
        const selectors = params.models?.length ? params.models : [params.model!];
        const available = new Set(ctx.modelRegistry.getAvailable().map(m => `${m.provider}/${m.id}`));
        for (const selector of selectors) {
          if (!["inherit-parent", "auto"].includes(selector) && !available.has(modelId(selector))) {
            throw new Error(`Unavailable model ${selector}. Check pstack_config list-models.`);
          }
        }
        const role = canonicalRole(config, params.role);
        if (!role || role === "__proto__") throw new Error("Invalid role.");
        config.roles[role] = params.models?.length ? params.models : params.model!;
        await writeConfig(config);
      }
      const info = { ...config, retired: retiredRoles(config) };
      return { content: [{ type: "text", text: JSON.stringify(info, null, 2) }], details: info };
    },
  });

  if (isChild) return;
  const launch = registerJobs(pi, MAX_CONCURRENCY);

  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description: `Delegate isolated work to Pi subagents. Supports exactly one of single agent/task, parallel tasks (maximum ${MAX_PARALLEL_TASKS}), or sequential chain. Bundled pstack agents live in ${bundledAgentsDirectory()}.`,
    parameters: SubagentParams,
    async execute(_id, params, signal, onUpdate, ctx) {
      const scope = (params.agentScope ?? "bundled") as AgentScope;
      const agents = discoverAgents(ctx.cwd, scope);
      const requested = params.agent ? [{ agent: params.agent, task: params.task ?? "", model: params.model, role: params.role, cwd: params.cwd }] : undefined;
      const modes = Number(Boolean(requested && params.task)) + Number(Boolean(params.tasks?.length)) + Number(Boolean(params.chain?.length));
      if (modes !== 1) throw new Error("Provide exactly one mode: agent + task, tasks, or chain.");
      if ((scope === "project" || scope === "both") && params.confirmProjectAgents !== false) {
        const names = [...(requested ?? []), ...(params.tasks ?? []), ...(params.chain ?? [])].map((task) => task.agent);
        const project = agents.filter((agent) => agent.source === "project" && names.includes(agent.name));
        if (project.length) {
          if (!ctx.hasUI) throw new Error("Project agents require interactive approval.");
          const approved = await ctx.ui.confirm("Run project-local Pi agents?", `Agents: ${project.map((agent) => agent.name).join(", ")}\nSource: ${projectAgentsDirectory(ctx.cwd)}`);
          if (!approved) throw new Error("Project-local agents were not approved.");
        }
      }
      const inputs = params.tasks?.length ? params.tasks : params.chain?.length ? params.chain : requested!;
      if (params.tasks && params.tasks.length > MAX_PARALLEL_TASKS) throw new Error(`At most ${MAX_PARALLEL_TASKS} parallel tasks are allowed.`);
      const parent = ctx.model && `${ctx.model.provider}/${ctx.model.id}`;
      const inherited = parent && `${parent}:${pi.getThinkingLevel()}`;
      const selections = resolveModels(await readConfig(), inputs, inherited, params.role);
      const available = new Set(ctx.modelRegistry.getAvailable().map(m => `${m.provider}/${m.id}`));
      for (const { model, reason } of selections) {
        if (!model) throw new Error("No parent model available to inherit.");
        const id = modelId(model);
        if (id !== parent && !available.has(id)) throw new Error(`Unavailable model ${model} (${reason}). Check pstack_config list-models or explicitly inherit the parent.`);
      }
      if (params.background) {
        if (params.chain?.length) throw new Error("Chains must run synchronously.");
        signal?.throwIfAborted();
        const cwd = ctx.cwd;
        const launched = launch(ctx, inputs.map((task, index) => ({
          label: `${task.agent} · ${selections[index].reason} · ${selections[index].model}`,
          async start(jobSignal, worker) {
            const result = await runChild(cwd, task, agents, selections[index], jobSignal, undefined, worker);
            return { failed: failure(result), output: report(result) };
          },
        })));
        return { content: [{ type: "text", text: launched }], details: { mode: "background" } };
      }
      const makeUpdate = (results: ChildResult[]) => onUpdate?.({
        content: [{ type: "text", text: results.map((result) => `${result.agent} · ${result.reason ?? "queued"} · ${result.actualModel ? observedModel(result) : result.model ?? "pending"}: ${resultText(result)}`).join("\n\n") }],
        details: { results },
      });
      const start = (task: TaskInput, index = 0, update?: (result: ChildResult) => void) => runChild(ctx.cwd, task, agents, selections[index], signal, update);

      if (params.chain?.length) {
        const results: ChildResult[] = [];
        let previous = "";
        for (const [index, task] of params.chain.entries()) {
          const result = await start({ ...task, task: task.task.replaceAll("{previous}", previous) }, index, (current) => makeUpdate([...results, current]));
          results.push(result);
          if (failure(result)) throw new Error(`Chain step ${index + 1} (${result.agent}) failed: ${report(result)}`);
          previous = resultText(result);
        }
        return { content: [{ type: "text", text: results.map(report).join("\n\n") }], details: { mode: "chain", results } };
      }

      if (params.tasks?.length) {
        const updates: ChildResult[] = params.tasks.map((task) => ({ agent: task.agent, source: "pending", task: task.task, exitCode: -1, messages: [], stderr: "", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 } }));
        const results = await runLimited(params.tasks, async (task, index) => {
          const result = await start(task, index, (current) => { updates[index] = current; makeUpdate(updates); });
          updates[index] = result;
          makeUpdate(updates);
          return result;
        });
        return { content: [{ type: "text", text: results.map(report).join("\n\n---\n\n") }], details: { mode: "parallel", results } };
      }

      const task = requested![0];
      const result = await start(task, 0, (current) => makeUpdate([current]));
      if (failure(result)) throw new Error(report(result));
      return { content: [{ type: "text", text: report(result) }], details: { mode: "single", results: [result] } };
    },
  });
}
