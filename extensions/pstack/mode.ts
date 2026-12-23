import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";

const MODE_ENTRY = "pstack-mode";
const STATUS_KEY = "pstack-mode";
const SKILL = fileURLToPath(new URL("../../skills/poteto-mode/SKILL.md", import.meta.url));
// Orca puts its own preamble before a worker's task, so the task's first line stands in for /skill:poteto-mode.
const ENTERS_MODE = /^\/skill:poteto-mode(?:\s|$)|\n=== TASK ===\nRead \S*\/poteto-mode\/SKILL\.md and follow it\./;
const RUN_START_TIMEOUT_MS = 30_000;

type SendOptions = { deliverAs?: "steer" | "followUp"; expandPromptTemplates?: boolean };
type AwaitedSend = (content: string, options?: SendOptions) => Promise<void>;

const STICKY_PROMPT = `Pstack Poteto Mode is enabled for this session and stays enabled until /poteto-mode off.

Before acting on a task, read ${SKILL} in full unless you already read it in this session, and follow it.

- Match the task to a playbook, read playbooks/<title>.md next to that file, and copy its steps into pstack_todo before the first step.
- You lead the playbook: plan, review, and verify. Where the playbook delegates implementation or investigation, call the subagent tool with agent "poteto-agent" and the playbook's role. Do not write that code yourself.
- A role that resolves to inherit-parent, auto, or no entry still delegates: the child runs on this session's model. It never means the parent session does the work.
- If the subagent tool rejects a model, follow the skill's fallback (pstack_config list-models, or drop role and model) and delegate again.
- Verify real behavior before reporting, and name only the principles that changed a decision.`;

export function registerMode(pi: ExtensionAPI): void {
  let enabled = false;
  // What the current branch records. undefined means no entry, so `enabled` is only the default.
  let persisted: boolean | undefined;
  let runStarted: (() => void) | undefined;

  const showStatus = (ctx: ExtensionContext) => {
    if (ctx.hasUI) ctx.ui.setStatus(STATUS_KEY, enabled ? "pstack: poteto mode" : undefined);
  };

  const setMode = (value: boolean, ctx: ExtensionContext) => {
    enabled = value;
    if (persisted !== value) {
      persisted = value;
      pi.appendEntry(MODE_ENTRY, { enabled: value });
    }
    showStatus(ctx);
  };

  const restore = (ctx: ExtensionContext) => {
    persisted = undefined;
    let fresh = true;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "message") fresh = false;
      if (entry.type === "custom" && entry.customType === MODE_ENTRY) {
        persisted = Boolean((entry.data as { enabled?: boolean } | undefined)?.enabled);
      }
    }
    // Only a person starting a new top-level TUI session gets the mode without asking for it.
    const byDefault = fresh
      && ctx.mode === "tui"
      && process.env.PI_PSTACK_CHILD !== "1"
      && !ctx.sessionManager.getHeader()?.parentSession;
    enabled = persisted ?? byDefault;
    showStatus(ctx);
  };

  pi.on("session_start", (_event, ctx) => restore(ctx));
  pi.on("session_tree", (_event, ctx) => restore(ctx));
  pi.on("session_compact", (_event, ctx) => restore(ctx));

  pi.on("input", (event, ctx) => {
    if (ENTERS_MODE.test(event.text)) setMode(true, ctx);
    else if (enabled && persisted === undefined && event.text.includes("\n=== TASK ===\n")) setMode(false, ctx);
    return { action: "continue" } as const;
  });

  pi.on("before_agent_start", (event, ctx) => {
    runStarted?.();
    if (!enabled) return;
    // Records a default-on session at its first run, so resuming it in print mode keeps the mode.
    setMode(true, ctx);
    return { systemPrompt: `${event.systemPrompt}\n\n${STICKY_PROMPT}` };
  });

  pi.registerCommand("poteto-mode", {
    description: "Enable or disable sticky pstack Poteto Mode for this Pi session. Usage: /poteto-mode [task] | /poteto-mode off",
    handler: async (args, ctx: ExtensionCommandContext) => {
      const task = args.trim();
      if (/^(off|disable|stop)$/i.test(task)) {
        setMode(false, ctx);
        if (ctx.hasUI) ctx.ui.notify("Poteto Mode disabled for this session.", "info");
        return;
      }
      setMode(true, ctx);
      const message = `/skill:poteto-mode${task ? ` ${task}` : ""}`;
      const options: SendOptions = { deliverAs: "followUp", expandPromptTemplates: true };

      const awaitedSend = (ctx as { sendUserMessage?: AwaitedSend }).sendUserMessage;
      if (awaitedSend) return void await awaitedSend.call(ctx, message, options);

      if (ctx.hasUI || !ctx.isIdle()) return pi.sendUserMessage(message, options);

      // Print and JSON modes exit once this handler returns, and pi.sendUserMessage does not wait for its run.
      const started = new Promise<boolean>((resolve) => {
        runStarted = () => resolve(true);
        // shortcut: a send that fails before its run starts (no model, no auth) is only seen as this timeout; drop it once ctx.sendUserMessage exists on command contexts.
        setTimeout(() => resolve(false), RUN_START_TIMEOUT_MS).unref();
      });
      pi.sendUserMessage(message, options);
      if (await started) await ctx.waitForIdle();
      runStarted = undefined;
    },
  });
}
