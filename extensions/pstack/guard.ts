import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PULL_REQUEST = "GitHub pull-request mutation";
const DELETION = "recursive deletion";

const PATTERNS: Array<[RegExp, string]> = [
  [/\bgit\s+push\b/, "git push"],
  [/\bgh\s+pr\s+(create|edit|merge|close)\b/, PULL_REQUEST],
  [/\bgt\s+(submit|merge|create)\b/, "Graphite mutation"],
  [/\b(terraform|tofu)\s+(apply|destroy)\b/, "infrastructure mutation"],
  [/\bkubectl\s+(apply|delete|rollout)\b/, "Kubernetes mutation"],
  [/\b(vercel|flyctl|railway)\s+(deploy|promote)\b/, "deployment"],
  [/\brm\s+(-[A-Za-z]*r|--recursive)/, DELETION],
];

const knownExternalWrites = (command: string) => PATTERNS.filter(([pattern]) => pattern.test(command)).map(([, operation]) => operation);

// Who is at the keyboard. In an Orca worker or bot chat nobody is, so a prompt would wait for hours.
export type Seat = "person" | "worker" | "bot" | "github-bot";

const BOTS = path.join(os.homedir(), ".orca", "bots");

export function seatOf(cwd: string, env: NodeJS.ProcessEnv = process.env): Seat {
  if (env.ORCA_TERMINAL_HANDLE?.startsWith("structworker_")) return "worker";
  const [folder] = path.relative(BOTS, cwd).split(path.sep);
  if (!folder || folder === ".." || path.isAbsolute(folder)) return "person";
  return folder === "issue-notice" ? "github-bot" : "bot";
}

// Why an unattended seat may not run this command; undefined lets it run without asking.
export function refusal(command: string, seat: Exclude<Seat, "person">): string | undefined {
  for (const operation of knownExternalWrites(command)) {
    if (operation === "git push") continue;
    if (operation === PULL_REQUEST) {
      // The GitHub bot's merges and closes are judged by its own send-guard extension.
      if (seat === "github-bot" || !/\bgh\s+pr\s+(merge|close)\b/.test(command)) continue;
      return "Only the GitHub bot merges or closes pull requests. Report the pull request URL and leave it to the GitHub bot.";
    }
    if (operation === DELETION) {
      return "Recursive deletion is not available here. Use rm -f with file names, find <dir> -delete, or rmdir. If the text is only content for a file, write it with the write or edit tool instead of bash.";
    }
    return `${operation} is not available to an Orca bot or worker, and nobody is here to confirm it. Report what is needed instead.`;
  }
  return undefined;
}

export function registerGuard(pi: ExtensionAPI, isChild: boolean) {
  // 「このセッションでは常に許可」を選んだ操作の種類。session_start で空に戻す
  let alwaysAllowed = new Set<string>();

  pi.on("session_start", () => {
    alwaysAllowed = new Set<string>();
  });

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return;
    const input = event.input as { command?: string };
    const operation = input.command ? knownExternalWrites(input.command)[0] : undefined;
    if (!input.command || !operation) return;
    if (isChild) return { block: true, reason: "Only the parent may approve external operations." };
    const seat = seatOf(ctx.cwd);
    if (seat !== "person") {
      const reason = refusal(input.command, seat);
      return reason ? { block: true, reason } : undefined;
    }
    if (!ctx.hasUI) return { block: true, reason: `${operation} requires explicit user confirmation; non-interactive Pi cannot request it.` };
    if (alwaysAllowed.has(operation)) return;
    const allowOnce = "Allow once";
    const allowAlways = `Always allow ${operation} in this session`;
    const choice = await ctx.ui.select(`Allow ${operation}?\n\n${input.command}`, [allowOnce, allowAlways, "Deny"]);
    if (choice === allowAlways) alwaysAllowed.add(operation);
    if (choice !== allowOnce && choice !== allowAlways) return { block: true, reason: `User declined ${operation}.` };
  });
}
