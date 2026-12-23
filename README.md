# pi-pstack

A Pi-native port of [pstack](https://github.com/cursor/plugins/tree/main/pstack). It tracks upstream pstack 0.15.51 (`cursor/plugins@48669ee`): 59 skills with their references, playbooks, and scripts, plus Pi implementations of `poteto-agent` and `comment-sicko`. `make-bot-ui` is not ported because it depends on Cursor Automations.

## Install

Install the published package:

```bash
pi install git:github.com/mizoo-snow21/pi-pstack
```

Then restart Pi. Use `pi config` to enable or disable package resources.

## Start

```text
/setup-pstack
/poteto-mode investigate and fix the retry regression, then verify it
/poteto-mode off
```

`/setup-pstack` is an extension command. It interactively maps pstack roles to models that Pi has configured and saves the result in `~/.pi/agent/pstack/models.json`.

Fresh root TUI sessions start with Poteto Mode enabled. Existing conversations, children, unmarked Orca workers, print and RPC sessions do not opt in automatically. `/poteto-mode` enables sticky Poteto Mode for the current Pi session and expands the bundled `poteto-mode` skill. `/poteto-mode off` disables it. An Orca worker enters the mode when its task's first line is `Read <path>/poteto-mode/SKILL.md and follow it.` Individual skills use Pi's standard form, for example `/skill:how` and `/skill:no-comments`.

## Skills

The package ships 57 skills. `/skill:poteto-help` maps a question to the skill, playbook, or principle that answers it.

- 34 skills are visible to the model, so they load from your words or from `/skill:<name>`: `architect`, `arena`, `automate-me`, `benchmark-checklist`, `blast-radius`, `bro`, `correct`, `create-formal-verification-skill`, `create-verification-skill`, `figure-it-out`, `how`, `in-your-own-words`, `interrogate`, `ketchup`, `ketchup-video`, `maintain-formal-verification-skill`, `maintain-verification-skill`, `no-comments`, `no-prose`, `poteto-help`, `poteto-mode`, `recall`, `reflect`, `reframe`, `sharpen`, `show-me-your-work`, `statechart`, `swarm`, `pstack-tdd`, `pstack-teach`, `technical-writing`, `typescript-best-practices`, `unslop`, and `why`.
- 25 skills load only by name: the 24 `principle-*` skills, which `/poteto-mode` reads by path when it applies one, and `setup-pstack`.

`/poteto-mode` also carries 22 playbooks under `skills/poteto-mode/playbooks/`. The root schedules workers and handles external writes. Children do not receive delegation tools.

## Pi subagents

The extension registers a `subagent` tool using Pi's official isolated-process pattern. A synchronous child runs as a separate `pi --mode json --print --no-session` process. Reports show the requested model and effort, the last response’s model and effort, selection reason, elapsed time and final output. Provider-reported effort takes precedence; `Pi` marks a level recorded only by Pi. Missing telemetry is reported as unknown. Children have separate conversation contexts, not separate working trees.

In TUI or RPC sessions, set `background: true` on a single or parallel request to start RPC workers and get a job ID per task. Chains remain synchronous. Use `pstack_jobs` with `action: "status"` to list jobs, or pass an `id` with `wait`, `result`, `cancel`, or `send` (include `message` while running). The parent receives a completion notice unless already waiting. Leaving the session, reloading or changing conversation branches stops jobs. Retrieve results before leaving; completed workers cannot resume.

Bundled agents:

- `poteto-agent` for pstack implementation and investigation delegates. It must read the full `poteto-mode` skill and its `worker.md` before working.
- `comment-sicko` for comment-only review.

The tool supports a single task, `tasks` for parallel work, and `chain` for sequential work with `{previous}` interpolation. It accepts `role` for the model configuration and `model` for a one-off `provider/model` override. An outer role supplies the default for parallel tasks or chain steps. Missing, unknown, `auto` and `inherit-parent` roles inherit the parent model and its current thinking level. Explicit model selectors take precedence; a selector without a level uses the child’s Pi default. Panel seats rotate independently per role within each call. An unavailable selector fails before launch rather than silently changing providers. Up to eight parallel tasks may be submitted at once. Four run concurrently per synchronous batch or across all background jobs.

It also honors Pi's subagent definition locations:

- `~/.pi/agent/agents/*.md` for user agents.
- `.pi/agents/*.md` for project agents, only with `agentScope: "project"` or `"both"`.

Bundled agents are the default. Project agents require interactive approval unless `confirmProjectAgents: false` is explicit.

## Safety and compatibility

This port deliberately removes Cursor-only setup and behavior:

| Cursor pstack behavior | Pi equivalent |
|---|---|
| `Task` and `subagent_type` | `subagent` tool and Markdown agent definitions |
| Cursor model slugs and rules | `/setup-pstack`, `pstack_config`, and Pi `provider/model` selectors |
| sticky `mode: true` | session-persisted `/poteto-mode` extension command |
| Cursor todo list | `pstack_todo` tool |
| Cursor transcript directories | `$PI_SESSION_FILE` and `pstack_sessions` |
| `/loop`, cloud-agent resume | explicit project watchers; child Pi processes are local and fresh |
| Cursor Team Kit skills | capability detection and project-native verification tooling |

The extension requests confirmation for recognizable shell commands that push, alter pull requests, merge, deploy, mutate infrastructure, or recursively delete files. In non-interactive mode it blocks these commands. Orca workers and bot chats never see the prompt: pushes and pull-request creation or edits run, and everything else on the list is refused at once with a way forward (the GitHub bot's merges and closes go to its send-guard). This is a guardrail, not a complete shell-security sandbox. Prompts also require explicit approval for all external or irreversible actions.

The upstream `watch-pr` helper scripts are retained. Their runtime requirements remain project-specific. In particular, the script package uses Bun and GitHub workflows require `gh` authentication. `/skill:statechart` runs TLC, so its first run installs Java and `tla2tools` with `mise` and needs the network.

`/setup-pstack` covers nine roles. The picker can keep existing thinking levels and lists. It offers to remove retired entries only with confirmation; cancelling the picker saves nothing. To give a panel role (`arena runners`, `arena cross-judge pool`, `interrogate reviewers`) a list, use the `pstack_config` tool with `models`. Upstream's reasoning budget is not ported. Set a thinking level per role by ending its selector with a level, such as `provider/model:high`.

Run `node --test tests/*.test.mjs` for offline checks. Set `PSTACK_CHECK_UPSTREAM=1` to also check the pinned release against Cursor’s current plugin manifest. With this checkout installed in Pi, set `PSTACK_PI_SDK` to the absolute path of Pi’s `dist/index.js` and run the tests from the workspace where you want to check skill discovery and collisions.

## License and provenance

Derived from Cursor's pstack, licensed under MIT. See [LICENSE](LICENSE).
