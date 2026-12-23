import { randomUUID } from "node:crypto";
import type { Writable } from "node:stream";
import type { Worker } from "./jobs.ts";

export type RpcEvent = {
  type?: string;
  aborted?: boolean;
  id?: string;
  method?: string;
  success?: boolean;
  error?: string;
  data?: { disposition?: string };
};

export function connectWorker(input: Writable, worker: Worker, task: string, fail: (reason: string) => void) {
  const pending = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
  const write = (data: object) => input.write(JSON.stringify(data) + "\n");
  const prompt = randomUUID();
  input.on("error", error => fail(error.message));
  write({ type: "prompt", id: prompt, message: task });
  return {
    receive(event: RpcEvent) {
      if (event.type === "extension_ui_request" && ["select", "confirm", "input", "editor"].includes(event.method ?? "")) {
        write({ type: "extension_ui_response", id: event.id, cancelled: true });
      }
      if (event.type === "agent_settled") {
        worker.send = undefined;
        input.end();
      }
      if (event.type !== "response" || !event.id) return;
      if (event.id === prompt) {
        if (!event.success || event.data?.disposition === "handled") return fail(event.error ?? "No worker run started");
        worker.send = async (message, signal) => {
          signal?.throwIfAborted();
          const id = randomUUID();
          const { promise, resolve, reject } = Promise.withResolvers<void>();
          const abort = () => reject(new Error("Instruction acknowledgement interrupted"));
          signal?.addEventListener("abort", abort, { once: true });
          const timeout = setTimeout(abort, 30_000);
          try {
            pending.set(id, { resolve, reject });
            write({ type: "steer", id, message });
            await promise;
          } finally {
            clearTimeout(timeout);
            signal?.removeEventListener("abort", abort);
            pending.delete(id);
          }
        };
      } else {
        const request = pending.get(event.id);
        if (!request) return;
        pending.delete(event.id);
        if (event.success && event.data?.disposition === "queued") request.resolve();
        else request.reject(new Error(event.error ?? "Instruction was not queued"));
      }
    },
    close() {
      worker.send = undefined;
      for (const request of pending.values()) request.reject(new Error("Worker exited before acknowledging instruction"));
      pending.clear();
    },
  };
}
