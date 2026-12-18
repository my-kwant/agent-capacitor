# apps

The running slice of [design.md](../design.md). [ARCHITECTURE.md](../ARCHITECTURE.md) explains how it fits together, how it measured, and what is open.

```bash
npm start              # http://127.0.0.1:4321 (AJIT_PROTO_PORT changes it)
npm run eval:selection # does an agent pick the right capabilities? (5, 15, 40 of them)
npm run eval:routing   # does a message without @ reach the right agent?
```

Without `AJIT_MODEL` it uses a scripted stand-in model that knows a few requests (shown on start). To use a real model, set `AJIT_MODEL`, plus `AJIT_BASE_URL` and `AJIT_API_KEY` for any OpenAI-compatible endpoint (the app defaults to port 1234, the evals to 8080). Capabilities come from `caps/` if you have one, else the evals' demo set in `evals/caps` (fixed data); `AJIT_CAPS` names another folder.

Type a message and the right agent picks it up, or address one with `@name`. `help` lists the commands. Ctrl+Space turns on the microphone: pause to send. It needs a local Whisper server at `AJIT_STT_URL` (default `http://127.0.0.1:8178/inference`, whisper.cpp).

The kernel is [`packages/core`](../packages/core) (`@ajit/core`), the runtime [`packages/runtime`](../packages/runtime) (`@ajit/runtime`), the agents' loop [`packages/agents`](../packages/agents) (`@ajit/agents`), and what the page and server exchange [`packages/protocol`](../packages/protocol). This folder is the app around them: `server/` and `web/`. Your capabilities go in `caps/` (git-ignored); the evals bring their own in [`evals/caps`](../evals/caps).

| Path | What it is |
|---|---|
| `packages/core/src/` | The kernel, in five groups: `capability/`, `policy/`, `programs/`, `agents/` and `runs/`. Each has a README. Capabilities import `@ajit/core/define`. |
| `packages/runtime/src/agent-api.ts` | What an agent may ask: run, write a program, show a view, declassify, attach, detach |
| `packages/runtime/src/tools.ts` | Those as tools (`run_program`, `write_program`, `show_view`, …), and how each result is worded |
| `packages/runtime/src/listing.ts` | What an agent is told of each capability |
| `packages/runtime/src/guide.ts` | What every agent is told about programs and views |
| `packages/runtime/src/view-compile.ts` | Compiles a view to a sandboxed iframe |
| `packages/mcp/` | The operations over MCP, for a harness such as Claude Desktop, and the program it starts |
| `packages/agents/src/agent.ts` | The model's loop, and its own tool, `ask`. Reaches the user through `Surface`. |
| `packages/agents/src/prompt.ts` | What an agent is told |
| `packages/agents/src/router.ts` | Picks the agent for a message without `@` |
| `packages/agents/src/openai.ts` | Any OpenAI-compatible model |
| `packages/protocol/src/index.ts` | `PageEvent` and the request bodies |
| `caps/<group>/<name>.ts` | Your capabilities (git-ignored); `evals/caps` holds a fixed-data set |
| `server/src/main.ts` | Wires everything together |
| `server/src/harnesses.ts` | Lets a harness in to an open agent, and says what to give it |
| `server/src/terminal.ts` | The event log, prompts and live views; implements `Surface` and `RuntimeUi` |
| `server/src/conversations.ts` | Routing and one queue per agent |
| `server/src/commands.ts` | The shell's commands |
| `server/src/http.ts` | Hono: the page's files, its event stream, input, answers and speech |
| `server/src/demo/scripted.ts` | The scripted stand-in model |
| `web/src/build.ts` | Bundles the page (Preact, via `preact/compat`) when it is first served |
| `web/src/components/` | The log, prompts, views, notifications, markdown replies and the command line |
| `web/src/log.ts` | Server events folded into log entries |
| `web/src/voice/` | Silero VAD, the pause rules, spoken answers, WAV encoding |

Agent homes are written to `.proto-home/<port>/` and wiped when that port's server starts.

```bash
npm test          # every workspace's tests
npm run typecheck # protocol, core, runtime, agents, server, web and evals
```
