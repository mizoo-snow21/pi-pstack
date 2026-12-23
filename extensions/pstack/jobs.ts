import { randomUUID } from "node:crypto";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export type Worker = {
  send?: (message: string, signal?: AbortSignal) => Promise<void>;
  actual?: string;
};
type Outcome = { failed: boolean; output: string };
type Start = (signal: AbortSignal, worker: Worker) => Promise<Outcome>;
type Job = Worker & {
  id: string;
  label: string;
  state: "queued" | "running" | "completed" | "failed" | "cancelled";
  controller: AbortController;
  done: Promise<void>;
  start: Start;
  finish: () => void;
  created: number;
  ended?: number;
  output?: string;
  waiters: number;
};

function summary(job: Job) {
  const seconds = Math.floor(((job.ended ?? Date.now()) - job.created) / 1000);
  return `${job.id} ${job.state} ${job.label} → ${job.actual ?? "pending"} (${seconds}s)`;
}

export function registerJobs(pi: ExtensionAPI, limit: number) {
  const jobs = new Map<string, Job>();
  let closing = false;
  let active = 0;

  function pump() {
    for (const job of jobs.values()) {
      if (closing || active >= limit) return;
      if (job.state !== "queued") continue;
      job.state = "running";
      active++;
      void run(job);
    }
  }

  async function run(job: Job) {
    try {
      const result = await job.start(job.controller.signal, job);
      job.output = result.output;
      job.state = result.failed ? "failed" : "completed";
    } catch (error) {
      job.state = "failed";
      job.output = String(error);
    } finally {
      if (job.controller.signal.aborted) job.state = "cancelled";
      job.ended = Date.now();
      job.send = undefined;
      active--;
      job.finish();
      pump();
    }
    if (!closing && !job.waiters) {
      pi.sendMessage({ customType: "pstack-job", content: summary(job) + " — use pstack_jobs result for output.", display: true },
        { deliverAs: "followUp", triggerTurn: job.state !== "cancelled" });
    }
  }

  function cancel(job: Job) {
    if (job.ended !== undefined) return;
    job.controller.abort();
    if (job.state === "queued") {
      job.state = "cancelled";
      job.ended = Date.now();
      job.finish();
    }
  }

  async function stop() {
    closing = true;
    for (const job of jobs.values()) cancel(job);
    await Promise.all([...jobs.values()].map(job => job.done));
    jobs.clear();
  }

  pi.on("session_shutdown", stop);
  pi.on("session_tree", async () => { await stop(); closing = false; });

  pi.registerTool({
    name: "pstack_jobs",
    label: "Pstack jobs",
    description: "List background jobs (status), send instructions to a running worker, wait for one result, fetch a result, or cancel by id.",
    parameters: Type.Object({
      action: StringEnum(["status", "send", "wait", "result", "cancel"] as const),
      id: Type.Optional(Type.String()),
      message: Type.Optional(Type.String()),
    }),
    async execute(_id, params, signal) {
      const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
      if (params.action === "status" && !params.id) return reply([...jobs.values()].map(summary).join("\n") || "No jobs.");
      const job = params.id && jobs.get(params.id);
      if (!job) throw new Error("Specify a valid job id from status.");
      if (params.action === "send") {
        if (!params.message?.trim() || !job.send) throw new Error("send needs a message and a running worker ready for input.");
        await job.send(params.message, signal);
        return reply("Queued for " + job.id);
      }
      if (params.action === "cancel") cancel(job);
      if (params.action === "wait" || params.action === "cancel") {
        signal?.throwIfAborted();
        const { promise, reject } = Promise.withResolvers<void>();
        const abort = () => reject(new Error("Wait interrupted; check job status."));
        signal?.addEventListener("abort", abort, { once: true });
        job.waiters++;
        try { await Promise.race([job.done, promise]); }
        finally { job.waiters--; signal?.removeEventListener("abort", abort); }
      }
      return reply(summary(job) + (params.action !== "status" && job.output ? "\n" + job.output : ""));
    },
  });

  return (ctx: ExtensionContext, entries: { label: string; start: Start }[]) => {
    if (closing || (ctx.mode !== "tui" && ctx.mode !== "rpc")) throw new Error("Background jobs require a live TUI or RPC session. Retry synchronously.");
    const launched = entries.map(entry => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const job: Job = { ...entry, waiters: 0, id: randomUUID(), state: "queued", created: Date.now(),
        controller: new AbortController(), done: promise, finish: resolve };
      jobs.set(job.id, job);
      return job;
    });
    pump();
    return launched.map(summary).join("\n");
  };
}
