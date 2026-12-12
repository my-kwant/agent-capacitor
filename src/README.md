# src

The running slice of [design.md](../design.md). [ARCHITECTURE.md](../ARCHITECTURE.md) explains how it fits together, how it measured, and what is open.

```bash
npm start              # http://127.0.0.1:4321
npm run eval:selection # does an agent pick the right capabilities? (5, 15, 40 of them)
npm run eval:routing   # does a message without @ reach the right agent?
```

Without `AJIT_MODEL` it uses a scripted stand-in model that knows a few requests (shown on start). To use a real model, set `AJIT_MODEL`, plus `AJIT_BASE_URL` and `AJIT_API_KEY` for any OpenAI-compatible endpoint (the app defaults to port 1234, the evals to 8080). Set `BRAVE_SEARCH_API_KEY` for news; without it `brave/news` fails.

Type a message and the right agent picks it up, or address one with `@name`. `help` lists the commands. Ctrl+Space turns on the microphone: pause to send. It needs a local Whisper server at `AJIT_STT_URL` (default `http://127.0.0.1:8178/inference`, whisper.cpp).

The kernel lives in [`packages/core`](../packages/core) (`@ajit/core`); this folder is the app around it. Capabilities are in [`caps/`](../caps).

| Path | What it is |
|---|---|
| `packages/core/src/define.ts` | `request` / `stream` / `event`: one contract for capabilities and programs. Capabilities import it as `@ajit/core/define`. |
| `packages/core/src/registry.ts` | Loads `caps/`, and slices out the zod source agents read |
| `packages/core/src/programs.ts` | Saves a program to the agent's home, typechecks programs and views with tsc, bundles programs with zod. `configure({ caps, homes })` says where both live. |
| `packages/core/src/sandbox/` | Runs a program in QuickJS; capabilities are reached through a host object |
| `packages/core/src/session.ts` | Agents, policy, taint, prompts, and where output may go |
| `packages/core/test/` | The kernel's guarantees: approvals, taint, imports, time limits |
| `caps/<group>/<name>.ts` | The developer's capabilities |
| `agent.ts` | The agent's prompt and its four tools: `run_program`, `write_program`, `show_view`, `ask` |
| `router.ts` | Picks the agent for a message without `@` |
| `views.ts` | Compiles a view to a sandboxed iframe |
| `voice.js` | The pause rules and spoken answers |
| `server.ts`, `page.html` | The terminal page, its commands, and one queue per agent |
| `models.ts` | The OpenAI-compatible model and the scripted one |

Agent homes are written to `.proto-home/<port>/` and wiped when that port's server starts.

```bash
npm test          # the kernel's tests, then the app's
npm run typecheck # core, app, caps and evals
```
