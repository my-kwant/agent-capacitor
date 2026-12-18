# Starting from here

Written on 2026-12-18, at the end of a cloud session, for whoever continues on a local
machine. It says where things stand and what to do first. Delete it once the new
directory has notes of its own.

## Read first

1. [Companion mode](design.md#companion-mode-direction-2026-12-18) in `design.md`: what was decided, the layers, the layout, the types, the order of work, and what is still to decide.
2. [`packages/runtime/README.md`](packages/runtime/README.md): what was built, and its known gaps.
3. [`MODEL.md`](packages/core/src/policy/MODEL.md): the rules everything else rests on. They don't change.

## Where the work is

On the branch `claude/peaceful-heisenberg-u4s5g6`. It isn't merged into `main`, and there is no pull request.

```bash
git fetch origin claude/peaceful-heisenberg-u4s5g6
git checkout claude/peaceful-heisenberg-u4s5g6
npm install          # links the new workspace package, @ajit/runtime
npm run typecheck
npm test             # 375 tests
npm run scenarios
```

Needs a recent Node (developed on 26). The view tests need a Chrome; `AJIT_CHROME` names one.

| Commit | What |
|---|---|
| `b03578c` | Companion mode written into `design.md` |
| `5d64cc8` | `packages/runtime`: what an agent may ask, taken out of the model's loop |
| the one after | The layout and the rest of the types in `design.md`, and this file |

## Starting in a new directory

Whether to start a new repository wasn't decided. If you do, keep the history of
`packages/core`: its tests and the scenarios say what the guarantees are.

The simple way is to clone this branch into the new directory and delete what goes:

```bash
git clone --branch claude/peaceful-heisenberg-u4s5g6 <this repository> <new directory>
```

Every file keeps its history, and nothing has to be copied by hand. A history with only
the kept folders is possible with `git filter-repo --path packages/core --path packages/runtime …`;
that wasn't tried here.

What comes across, and what goes, is the table under
[What is kept, and what goes](design.md#what-is-kept-and-what-goes). In short:

- **Comes across as it is**: `packages/core`, `packages/runtime`, `packages/protocol`, `evals/caps`, `evals/authoring`, `apps/server/test/scenarios`.
- **Comes across in part**: `apps/web` (views, the JSON view, questions, notifications, the log), `apps/server` (`terminal.ts`, `http.ts`, and the commands in `commands.ts`).
- **Stays behind, or is cut down to test tooling**: `packages/agents` (keep a small loop for the authoring eval), chat and speech on the page, `apps/server/src/demo`, `conversations.ts`, the selection and routing evals.

## What is built, and what isn't

Built: `createRuntime`, `AgentApi` (`run`, `writeProgram`, `showView`, `declassify`, `attach`, `detach`), the tools and their wording in one place, and the view compiler, all in `packages/runtime`. `converse` in `packages/agents` is now only the loop and `ask`.

Not built, from step 1: `RootApi`, and a record for each run. Nothing else in Companion mode is built.

## What to do next

In this order. The first two are the quickest way to learn how well a frontier model
works from tool descriptions alone, which is the largest unknown.

1. **An operation that lists capabilities.** Move `describeCapability`, `usage` and `describeProjections` from `packages/agents/src/prompt.ts` to `packages/runtime/src/listing.ts`, and give `AgentApi` a `capabilities()`. The system prompt's text must not change by a character: compare `systemPrompt` before and after.
2. **The MCP binding, as a trial.** A new `packages/mcp` that offers `TOOLS` and `extraTools(…)` and passes each call to `callTool`. Points that matter:
   - The agent is chosen when the server starts, from a flag or its credential. Never from anything a tool call carries.
   - Approvals and views stay on a-jit's page. Nothing is asked through MCP.
   - The binding has to reach the process that holds the page, or views and questions have nowhere to go. For the trial, the simplest is an MCP endpoint inside the server; a stdio program that forwards to it comes after.
   - What the loop's system prompt says (`INSTRUCTIONS` in `prompt.ts`) has to reach the harness through the server's instructions and the tool descriptions.
   - The agent is `open`: it holds outside text from the start, so every change asks.
   - Check the MCP SDK and Claude Desktop's documentation for how a local server is added. Neither was looked up in this session.
3. **Run the authoring tasks through it**, by hand at first, and note every refusal.
4. Then the rest of step 1 (`RootApi`, run records), and on down [Order](design.md#order).

## Still to decide

All are listed under [To decide](design.md#to-decide-1), each with a suggestion:

- A new repository, or this one.
- What a restart drops: the hash of the last value, or an id a stream declares.
- Files or SQLite, for what only the daemon writes.
- Where a view or a question appears while you are in the harness.
- Whether `Containment` says what else a harness reaches.
- Whether `/fresh` means anything for an external agent.
- Whether the page keeps a command line.

Two more came up while building:

- **How `/fresh` learns that a local agent is busy**, once commands are the runtime's and the queue of messages is not.
- **What a run's record means when one run opens several things**: a view's run opens its feed, then each of its calls.

## To check

- **How Claude Desktop is paid for.** It is believed to run on a claude.ai subscription, not on API credit. API credit would pay for the eval loop.
- **Whether Claude Desktop's extension format brings its own Node.**
- **How far along Pydantic's Monty is**, only if Python programs come up again.

## Things learned the hard way

- **Tool names, descriptions and parameters were tuned by the evals.** After touching them, or anything the agent reads, run `npx tsx evals/authoring/run.ts --model scripted --trials 1` before and after and compare the two reports. They should differ only in timings.
- **Run `npm install` after adding a workspace package**, or nothing can import it.
- **`view-compile.ts` finds React, Preact, recharts and Tailwind from its own package's folder.** Whatever package holds it must list them.
- **In the core fixtures, `act/chime` asks before it runs**, so with `HEADLESS` it is refused. `act/note` changes nothing and runs.
- **A harness with a shell, running as you, is outside every guarantee.** It is an accepted risk for now, and should be written as a scenario.
