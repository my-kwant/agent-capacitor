# src

The running slice of [design.md](../design.md). [ARCHITECTURE.md](../ARCHITECTURE.md) explains how it fits together, how it measured, and what is open.

```bash
npm start              # http://127.0.0.1:4321 (AJIT_PROTO_PORT changes it)
npm run eval:selection # does an agent pick the right capabilities? (5, 15, 40 of them)
npm run eval:routing   # does a message without @ reach the right agent?
```

Without `AJIT_MODEL` it uses a scripted stand-in model that knows a few requests (shown on start). To use a real model, set `AJIT_MODEL`, plus `AJIT_BASE_URL` and `AJIT_API_KEY` for any OpenAI-compatible endpoint (the app defaults to port 1234, the evals to 8080). Capabilities come from `caps/` if you have one, else the evals' demo set in `evals/caps` (fixed data); `AJIT_CAPS` names another folder.

Type a message and the right agent picks it up, or address one with `@name`. `help` lists the commands. Ctrl+Space turns on the microphone: pause to send. It needs a local Whisper server at `AJIT_STT_URL` (default `http://127.0.0.1:8178/inference`, whisper.cpp).

The kernel is [`packages/core`](../packages/core) (`@ajit/core`), the agents [`packages/agents`](../packages/agents) (`@ajit/agents`), and what the page and server exchange [`packages/protocol`](../packages/protocol). This folder is the app around them. Your capabilities go in `caps/` (git-ignored); the evals bring their own in [`evals/caps`](../evals/caps).

| Path | What it is |
|---|---|
| `packages/core/src/define.ts` | `request` / `stream` / `event`: one contract for capabilities and programs. Capabilities import it as `@ajit/core/define`. |
| `packages/core/src/registry.ts` | Loads `caps/`, and slices out the zod source agents read |
| `packages/core/src/programs.ts` | Saves, typechecks and bundles programs and views. `configure({ caps, homes })` says where both live. |
| `packages/core/src/sandbox/` | Runs a program in QuickJS; capabilities are reached through a host object |
| `packages/core/src/runtime.ts` | `Runtime`: agents, policy, taint and runs. Reaches the user through `RuntimeUi`. |
| `packages/agents/src/agent.ts` | The agent's prompt and its four tools: `run_program`, `write_program`, `show_view`, `ask`. Reaches the user through `Surface`. |
| `packages/agents/src/router.ts` | Picks the agent for a message without `@` |
| `packages/agents/src/openai.ts` | Any OpenAI-compatible model |
| `packages/agents/src/views.ts` | Compiles a view to a sandboxed iframe |
| `packages/protocol/src/index.ts` | `PageEvent` and the request bodies |
| `caps/<group>/<name>.ts` | Your capabilities (git-ignored); `evals/caps` holds a fixed-data set |
| `main.ts` | Wires everything together |
| `terminal.ts` | The event log, prompts and live views; implements `Surface` and `RuntimeUi` |
| `conversations.ts` | Routing and one queue per agent |
| `commands.ts` | The shell's commands |
| `http.ts`, `page.html`, `voice.js` | The page, its event stream, and speech |
| `scripted.ts` | The scripted stand-in model |

Agent homes are written to `.proto-home/<port>/` and wiped when that port's server starts.

```bash
npm test          # the kernel's tests, then the app's
npm run typecheck # core, agents, app and evals
```
