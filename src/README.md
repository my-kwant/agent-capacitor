# proto

A thin, runnable slice of [docs/design.md](../docs/design.md). It is separate from `src/` and shares nothing with it.

```bash
npm run run          # http://127.0.0.1:4321
```

Without `AJIT_MODEL` it uses a scripted stand-in model that knows five requests (shown on start). To use a real model, set `AJIT_MODEL`, plus `AJIT_BASE_URL` and `AJIT_API_KEY` for any OpenAI-compatible endpoint (defaults to LM Studio on port 1234). Set `BRAVE_SEARCH_API_KEY` for real news; otherwise headlines are made up.

| File | What it is |
|---|---|
| `define.ts` | `request` / `stream` / `event`: one contract for capabilities and programs |
| `caps/<group>/<name>.ts` | The developer's capabilities |
| `registry.ts` | Loads `caps/`, and slices out the zod source agents read |
| `programs.ts` | Saves a program to the agent's home, typechecks it with tsc, bundles it with zod |
| `sandbox/quickjs.ts`, `sandbox/runtime.ts` | Runs a program in QuickJS; capabilities are reached through three host functions |
| `session.ts` | Agents, policy, prompts, and where output may go |
| `agent.ts` | The agent's prompt and its four tools: `write_program`, `run_program`, `show_view`, `ask` |
| `views.ts` | Compiles a view to a sandboxed iframe |
| `server.ts`, `page.html` | The terminal page and its commands |
| `models.ts` | The OpenAI-compatible model and the scripted one |

Agent homes are written to `.proto-home/` and wiped on every start.
