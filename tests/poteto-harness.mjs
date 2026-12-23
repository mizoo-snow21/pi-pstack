import { registerMode } from "../extensions/pstack/mode.ts";

// A fake Pi that records what the mode extension does to it.
export function load({ mode = "tui", branch = [], parentSession, idle = true, awaitedSend = false } = {}) {
	const calls = { sent: [], entries: [], status: [], notify: [], waited: 0 };
	const handlers = {};
	let command;
	const pi = {
		on: (name, fn) => { handlers[name] = fn; },
		registerCommand: (_name, definition) => { command = definition; },
		appendEntry: (customType, data) => {
			calls.entries.push({ customType, data });
			branch.push({ type: "custom", customType, data });
		},
		sendUserMessage: (...args) => { calls.sent.push(["pi", ...args]); },
	};
	const ctx = {
		mode,
		hasUI: mode === "tui" || mode === "rpc",
		isIdle: () => idle,
		waitForIdle: async () => { calls.waited += 1; },
		sessionManager: { getBranch: () => branch, getHeader: () => ({ parentSession }) },
		ui: {
			setStatus: (key, value) => calls.status.push({ key, value }),
			notify: (message, level) => calls.notify.push({ message, level }),
		},
	};
	if (awaitedSend) ctx.sendUserMessage = async (...args) => { calls.sent.push(["ctx", ...args]); };
	registerMode(pi);
	const emit = (name, event = {}) => handlers[name](event, ctx);
	return {
		calls,
		branch,
		emit,
		command: (args) => command.handler(args, ctx),
		// The system prompt the next run would get, or undefined when the mode adds nothing.
		prompt: () => emit("before_agent_start", { systemPrompt: "BASE" })?.systemPrompt,
	};
}

export const modeEntry = (enabled) => ({ type: "custom", customType: "pstack-mode", data: { enabled } });
export const userMessage = { type: "message", message: { role: "user" } };
