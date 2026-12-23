import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const ROLE_NAMES = [
  "feature, refactoring",
  "bug-fix",
  "perf-issue",
  "hillclimb",
  "judgment and prose",
  "arena runners",
  "arena cross-judge pool",
  "swarm workers",
  "interrogate reviewers",
] as const;

export type RoleName = (typeof ROLE_NAMES)[number];
export type RoleValue = string | string[];

export interface PstackConfig {
  version: 1;
  roles: Record<string, RoleValue>;
}

export function configPath(): string {
  return path.join(getAgentDir(), "pstack", "models.json");
}

export function defaultConfig(): PstackConfig {
  return {
    version: 1,
    roles: Object.fromEntries(ROLE_NAMES.map((role) => [role, "inherit-parent"])),
  };
}

/** A missing file is the default config. A file that exists but cannot be read or parsed throws, so a typo never silently resets every role to the parent model. */
export async function readConfig(): Promise<PstackConfig> {
  const file = configPath();
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return defaultConfig();
    throw new Error(`Cannot read pstack config ${file}: ${(error as Error).message}`);
  }
  let parsed: Partial<PstackConfig> | null;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`pstack config ${file} is not valid JSON: ${(error as Error).message}`);
  }
  if (!parsed || parsed.version !== 1 || !parsed.roles || typeof parsed.roles !== "object" || Array.isArray(parsed.roles)) {
    throw new Error(`pstack config ${file} is malformed: expected { "version": 1, "roles": { ... } }.`);
  }
  const roles: Record<string, RoleValue> = { ...defaultConfig().roles };
  for (const [role, value] of Object.entries(parsed.roles)) {
    const valid = (item: unknown) => typeof item === "string" && !!item.trim();
    if (role === "__proto__" || !(typeof value === "string" ? valid(value) : Array.isArray(value) && value.every(valid))) {
      throw new Error(`pstack config ${file} is malformed: role "${role}" must be a model string or a list of model strings.`);
    }
    roles[role] = value;
  }
  return { version: 1, roles };
}

export async function writeConfig(config: PstackConfig): Promise<void> {
  const target = configPath();
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

/** One entry per panel seat. `undefined` is a seat that runs on the parent model. */
export function modelsForRole(config: PstackConfig, role: string | undefined): Array<string | undefined> {
  if (!role) return [];
  const value = config.roles[role];
  const values = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  return values.map((model) => (model === "inherit-parent" || model === "auto" ? undefined : model));
}

/** Roles earlier pstack versions wrote that no skill passes any more. */
const RETIRED_ROLES = [
  "hardest tasks",
  "how explorer",
  "how explainer",
  "how critics",
  "why investigators",
  "why synthesizer",
  "reflect tooling",
  "reflect judgment, divergent, synthesizer",
  "architect runners",
];

/** Retired role names still present in the config. Reporting only: entries stay in the file and still resolve. */
export function retiredRoles(config: PstackConfig): string[] {
  return RETIRED_ROLES.filter((role) => Object.hasOwn(config.roles, role));
}

const roleKey = (role: string) => role.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const ROLE_ALIASES: Record<string, RoleName> = {
  ...Object.fromEntries(ROLE_NAMES.map((role) => [roleKey(role), role])),
  feature: "feature, refactoring",
  refactoring: "feature, refactoring",
  refactor: "feature, refactoring",
  bugfix: "bug-fix",
  bug: "bug-fix",
  perf: "perf-issue",
  performance: "perf-issue",
  judgment: "judgment and prose",
  prose: "judgment and prose",
  arena: "arena runners",
  "arena runner": "arena runners",
  "arena judges": "arena cross-judge pool",
  swarm: "swarm workers",
  "swarm worker": "swarm workers",
  interrogate: "interrogate reviewers",
  "interrogate reviewer": "interrogate reviewers",
};

export function canonicalRole(config: PstackConfig, role: string | undefined): string | undefined {
  const name = role?.trim();
  if (!name) return undefined;
  if (Object.hasOwn(config.roles, name)) return name;
  const key = roleKey(name);
  if (Object.hasOwn(ROLE_ALIASES, key)) return ROLE_ALIASES[key];
  return Object.keys(config.roles).find((known) => roleKey(known) === key) ?? name;
}

/**
 * One resolution per task, in order. An explicit `model` wins. Otherwise the task's role
 * (or `defaultRole`) picks a seat, cycling per role so a panel fills its seats however the
 * roles are mixed. Anything unresolved runs on `parent`.
 */
export function resolveModels(
  config: PstackConfig,
  tasks: { role?: string; model?: string }[],
  parent: string | undefined,
  defaultRole?: string,
): Array<{ model: string | undefined; role?: string; reason: string }> {
  const used = new Map<string, number>();
  return tasks.map((task) => {
    const role = canonicalRole(config, task.role) ?? canonicalRole(config, defaultRole);
    const explicit = task.model?.trim();
    if (explicit === "inherit-parent" || explicit === "auto") return { model: parent, role, reason: "explicit parent model" };
    if (explicit) return { model: explicit, role, reason: "explicit model override" };
    if (!role) return { model: parent, reason: "no role: parent model" };
    if (!Object.hasOwn(config.roles, role)) return { model: parent, role, reason: `unknown role "${role}": parent model` };
    const seats = modelsForRole(config, role);
    if (!seats.length) return { model: parent, role, reason: `role "${role}" has no model: parent model` };
    const seat = (used.get(role) ?? 0) % seats.length;
    used.set(role, (used.get(role) ?? 0) + 1);
    const model = seats[seat];
    const where = seats.length > 1 ? `role "${role}" seat ${seat + 1}/${seats.length}` : `role "${role}"`;
    return model ? { model, role, reason: where } : { model: parent, role, reason: `${where} inherits: parent model` };
  });
}
