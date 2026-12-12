# src

The running slice of [design.md](../design.md). [ARCHITECTURE.md](../ARCHITECTURE.md) explains how it fits together, how it measured, and what is open.

```bash
npm start              # http://127.0.0.1:4321
npm run eval:selection # does an agent pick the right capabilities? (5, 15, 40 of them)
npm run eval:routing   # does a message without @ reach the right agent?
```

Without `AJIT_MODEL` it uses a scripted stand-in model that knows a few requests (shown on start). To use a real model, set `AJIT_MODEL`, plus `AJIT_BASE_URL` and `AJIT_API_KEY` for any OpenAI-compatible endpoint (the app defaults to port 1234, the evals to 8080). Set `BRAVE_SEARCH_API_KEY` for real news; otherwise headlines are made up.

Type a message and the right agent picks it up, or address one with `@name`. `help` lists the commands. Ctrl+Space turns on the microphone: pause to send. It needs a local Whisper server at `AJIT_STT_URL` (default `http://127.0.0.1:8178/inference`, whisper.cpp).

| File | What it is |
|---|---|
| `define.ts` | `request` / `stream` / `event`: one contract for capabilities and programs |
| `caps/<group>/<name>.ts` | The developer's capabilities |
| `registry.ts` | Loads `caps/`, and slices out the zod source agents read |
| `programs.ts` | Saves a program to the agent's home, typechecks programs and views with tsc, bundles programs with zod |
| `sandbox/quickjs.ts`, `sandbox/runtime.ts` | Runs a program in QuickJS; capabilities are reached through a host object |
| `session.ts` | Agents, policy, prompts, and where output may go |
| `agent.ts` | The agent's prompt and its four tools: `run_program`, `write_program`, `show_view`, `ask` |
| `router.ts` | Picks the agent for a message without `@` |
| `views.ts` | Compiles a view to a sandboxed iframe |
| `voice.js` | The pause rules and spoken answers |
| `server.ts`, `page.html` | The terminal page, its commands, and one queue per agent |
| `models.ts` | The OpenAI-compatible model and the scripted one |

Agent homes are written to `.proto-home/` and wiped on every start.
