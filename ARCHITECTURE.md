# ajit architecture

What is built, as of 2026-12-11. The agreed direction is in
[design.md](design.md); this file records where the code has ended up, how
it was measured, and what is still open.

## The idea in one paragraph

A developer writes **capabilities**: typed functions with zod input and output
that reach the real world. The user talks to **agents**, each scoped to a few
capability groups. An agent answers by running capabilities directly, by
writing a small TypeScript **program** that composes them, or by showing a
Preact **view** fed by either. Programs are typechecked against the real zod
types and run in a QuickJS sandbox. Every capability call is checked against
the agent's **policy**, and each run records whether it touched sensitive data
(its **taint**). The taint decides whether the output goes back into the
agent's context or only to the user's screen. An agent can present data it
never reads.

## Request flow

```
page (apps/web) ──POST /input──▶ http.ts ──▶ commands.ts Shell
    ▲                                   ├─ a command (/new, /ls, /run, …)       → handled here
    │ SSE /events                       ├─ @agent text → conversations.send → that agent's queue
    │                                   └─ anything else → conversations.route → router route()
    │                                        (no reasoning, ≤128 tokens, temp 0) → "→ agent" + its queue
    │                                                   ▼
    │                     agents: converse(operations, surface, model, text): ≤16 steps;
    │                             each tool call goes to the runtime's callTool(operations, …)
    │                             the calls in one reply run together
    │      run_program  ─── "caps/x/y" or a program ──▶ deliver(gate, agent) ┐
    │      write_program ───────────▶ agent.programs.save → tsc          │
    │      show_view    ─── checkView (tsc) → compileView                │
    │                        → surface.startView(values = invokable.open) ┤
    │      ask          ───────────▶ surface.ask                        │
    │                                                                    ▼
    │                            gate.resolve(who, owner, name) → Invokable   
    │                              ├─ "caps/x/y" → the gate below, directly
    │                              └─ program   → bundleProgram (esbuild)
    │                                             → programs/sandbox/quickjs.runInSandbox
    │                                                 host: open · next · close · sleep · log
    │                                                     ▼
    │                            the gate asks who: reaches · ruleFor; asks the user (GateUi)
    │                                    · labels · SharedRuns.open → an Observable over invoke(capability)
    │                            sinks subscribe: collect · a view · the Inbox a program pulls from
    │                                                     ▼
    │                            deliver shows the output; handOver checks the read rule, asks, `receive`s
    └──────────── Terminal.emit(PageEvent) ◀── GateUi / Surface ◀─────┘
```

## Modules

The kernel, `@ajit/core` (`packages/core/src/`), is six groups. Each one's README
is the reference for it, and each depends only on the ones above it:

| Group | The question it answers |
|---|---|
| [`capability/`](packages/core/src/capability/README.md) | What can a developer write, and how is it loaded and run? |
| [`policy/`](packages/core/src/policy/README.md) | What may an agent read, change and send, and when is the user asked? |
| [`programs/`](packages/core/src/programs/README.md) | How is the code an agent writes checked, and run where it reaches nothing but capabilities? |
| [`agents/`](packages/core/src/agents/README.md) | What is an agent, and what is remembered about it? |
| [`runs/`](packages/core/src/runs/README.md) | What happens when something runs, and what reaches the agent? |
| [`triggers/`](packages/core/src/triggers/README.md) | What goes on without the conversation, and who answers for it? |

The runtime, `@ajit/runtime` (`packages/runtime/src/`), stands between the kernel and whatever asks things of it. Its [README](packages/runtime/README.md) is the reference:

| File | Role |
|---|---|
| `runtime.ts` | `createRuntime`: the gate, the agents and the triggers, wired once, and `agent(name)`, the operations for one agent. |
| `agent-api.ts` | `AgentApi`: run, write a program, show a view, declassify, attach, detach. Errors from runs the agent may not read go to the user only. `showView` gives the app a `ViewCall`: what the view calls is resolved by the gate for a principal with the agent's reach and rules, holding what the agent held when it wrote the view and what the view has read, and nowhere to keep an "always". |
| `tools.ts` | The operations as tools, and `callTool`, which words each result. A run the agent may not read gives one withheld result however it ended; the user sees the real ending. `run_program` only words the `Delivery` that `deliver` gave; `declassify` does the same for what the agent's own program makes of private data. |
| `listing.ts` | `listCapabilities`: each capability an agent reaches, with a copyable usage line, its zod source, and what the user's rules deny, asked of the agent itself. `describeCapability` words one, `full` or `slim`. |
| `guide.ts` | What both bindings tell an agent about programs and views: `PROGRAMS_GUIDE`, `PROGRAM_RULES`, `viewsGuide`, and the two told only where their tools are offered. |
| `view-compile.ts` | Bundles agent TSX with Preact 11 into a CSP-locked `srcdoc` iframe (`default-src 'none'`). Values arrive by `postMessage`. A view's capability imports become functions that post the call to the page (`call-open`, `call-close`) and resolve with what comes back; `useValue(stream, write)` from "a-jit" binds a stream's value to a setter. `ViewSetup.calls` turns this off. |

MCP, `@ajit/mcp` (`packages/mcp/`), is the binding for a harness somewhere else, such as Claude Desktop. Its [README](packages/mcp/README.md) is the reference:

| File | Role |
|---|---|
| `server.ts` | `mcpServer(operations)`: `list_capabilities` and the runtime's tools, for the one agent it was made for. Results are `callTool`'s, as one text. A call still going sends progress every five seconds. |
| `guide.ts` | The server's instructions, and `harnessGuide`: an opening for an agent outside a-jit, the runtime's guides, and the listing. |
| `socket.ts` | `listenForHarnesses(path, admit)`: a Unix socket only its owner can open (a named pipe on Windows). A connection names its agent on its first line, is admitted or refused with a reason, and then carries MCP. |
| `bin/ajit-mcp.mjs` | What a harness starts. It carries its stdin and stdout to the socket, and retries for ten seconds if a-jit isn't up. Plain JavaScript with no imports but Node's. |

Agents, `@ajit/agents` (`packages/agents/src/`):

| File | Role |
|---|---|
| `agent.ts` | The conversation loop (`converse` reads the agent's messages and keeps what the turn added), and the loop's own tool, `ask`. The other tools are the runtime's: the loop offers them and passes each call to `callTool`. It reaches the user through `Surface`: `say`, `busy`, `ask`. `CallOptions` lets a side request set reasoning, a token cap and temperature. |
| `prompt.ts` | The system prompt: an "How to answer" order (direct runs, then `show_view`, then programs), the runtime's guides to programs and views, then its listing of each capability. |
| `clock.ts` | Puts the date, time and zone on each user message, since models don't know the date. Not in the system prompt, which stays byte-identical so it stays cached. `AJIT_TIME_ZONE` names the user's zone when the machine's differs; the authoring eval uses a fixed clock matching its dated fixtures. |
| `router.ts` | Picks the agent for a message without `@`. Its prompt lists each agent and what it can do, without the built-ins every agent has. It never sees data. |
| `openai.ts` | An OpenAI-compatible client; passes `reasoning_effort`, `max_tokens`, `temperature` when asked. |

`@ajit/protocol` (`packages/protocol/src/index.ts`) holds `PageEvent` and the
request bodies the page and server exchange, as zod schemas (`zod/mini`, so the
page bundles only what it uses). The server parses every body with them, and
the page every event.

The server (`apps/server/src/`, `@ajit/server`):

| File | Role |
|---|---|
| `main.ts` | Configures dirs, loads caps, picks the model, puts HTTP in front of `createApp`, and listens for harnesses at `.proto-home/<port>.sock` (`AJIT_SOCKET`). |
| `harnesses.ts` | `openToHarnesses`: admits a harness to an open agent only, and says on the page that it connected. `harnessesAt`: the block the user gives a harness, with full paths. |
| `app.ts` | `createApp(caps, model, dirs, store?, harnesses?)`: `Terminal`, the runtime, `Conversations` and `Shell`, wired as the app and the scenarios both use them. |
| `terminal.ts` | `Terminal`: the event log every page replays, prompts (spoken answers refused where a key is needed), live views, each a subscription to its values that stopping the view ends, the calls each view has open (`viewCall`), which stopping it closes, the notifications not yet dismissed, and the questions that wait beside the log. Implements `Surface`, and `GateUi` as `terminal.gateUi`, whose prompts alone come from "system". Agent names that could pass for it are reserved. |
| `conversations.ts` | Routing without `@`, follow-ups to the last agent, and one queue per agent. The messages are the agent's own (`agent.conversation`); only the queue is the server's. `idle()` waits for every agent, for scripts. |
| `commands.ts` | `Shell`: a line starting with `/` is a command, one starting with `@<agent>` a message for that agent, and anything else a message to route; spoken lines are always messages. One name per thing: `@<agent>`, `@<agent>/<program>`, `caps/<group>/<name>`, `caps/<group>/<name>#<projection>`. `/allow`, `/ask` and `/deny` set an agent's rule (`@<agent> <read\|change\|send> [sensitive]`), clearing the overrides of that kind, or with a capability, a rule for that one; `/reset` removes those; `/agents` lists both. `/fresh` starts a conversation over. `/new … open` makes an agent for a harness, which gets no messages from here, and `/connect` says how to connect one. |
| `test/scenarios/` | The app driven by script: `harness.ts` (scripted user and agents, the episode), `scenarios.ts` (guards, the review's findings, and accepted risks), `caps/` (a capability per finding), `report.ts` (`npm run scenarios`). |
| `http.ts` | Hono on `@hono/node-server`: the page's files, `/events` SSE, `/input`, `/answer`, `/dismiss`, `/view-call`, `/transcribe`. A body that doesn't parse gets 400. Decides nothing, except which requests come from its own page: `checkRequest` refuses a `Host` other than `127.0.0.1` or `localhost` on its port (DNS rebinding), and a POST without its own `Origin` or without its endpoint's content type (`application/json`, or `audio/wav` for speech), so another web page can't send commands or answer prompts. `AJIT_ALLOWED_HOSTS` adds `host:port` names, e.g. a forwarded port. |
| `demo/scripted.ts` | A scripted model with canned flows and a word-matching router, for running without one. Exported as `@ajit/server/demo` for the authoring eval. |

The page (`apps/web/src/`, `@ajit/web`): components written against React's
API and run on Preact through `preact/compat`, as agents' views are. esbuild
bundles them when the server first serves the page; there is no build step.

| File | Role |
|---|---|
| `build.ts` | Bundles the page, splitting the voice code into a chunk loaded only when the microphone is turned on, and lists every file the server may serve. Nothing else on disk is reachable. |
| `log.ts` | A pure reducer from server events to log entries, notifications and waiting questions, and the queue of open prompts (digit keys answer the oldest; the rest are marked waiting). |
| `components/` | The log, the JSON tree, prompts, views, the notifications column and the command line. |
| `components/AgentText.tsx` | Agents' replies, through react-markdown with remark-gfm for tables. Raw HTML shows as text. Links show their address as text and are never clickable, so a reply can't carry data to another host on a click. |
| `views.ts` | Holds a view's values until its sandboxed frame has loaded, then posts them in, with what the view's own calls gave. The `View` component forwards the frame's calls to `/view-call`. |
| `voice/rules.ts` | Spoken input with no DOM: the pause rules, matching a spoken answer to a prompt, WAV encoding. |
| `voice/microphone.ts` | Silero VAD (`@ricky0123/vad-web`) judges each 32 ms frame; the frames go through the pause rules. |

## How a message is answered

1. **Routing.** A line that isn't a command and has no `@` goes to the router.
   With one agent it is skipped. Otherwise the model makes one small call:
   reasoning off, at most 128 tokens, temperature 0. On the local Qwen4 35B A3B
   (Strata) that takes about 500 ms. The page prints `→ agent`, so a wrong
   pick is visible and `@agent` overrides it.
   - A follow-up goes to the agent that answered last. That name is sent in the
     message, not the system prompt, so the router's prompt never changes and
     stays cached.
   - Messages are routed in the order they were typed.
   - When no agent fits, the reply lists the agents and the groups one could be
     given.
2. **Queues.** Each agent works through its messages in order; different agents
   work at the same time. With Strata, allow one slot per agent plus one for
   the router's side requests, as its batching docs advise.
3. **The agent's turn.** Its system prompt is built from its capabilities only,
   so it is byte-identical every turn and stays cached. Its tools:

   | Tool | Does |
   |---|---|
   | `run_program` | Runs `"caps/<group>/<name>"` directly, or one of its programs. Returns the output, or the schema and a hint if policy withholds it. |
   | `write_program` | Saves and typechecks a program; returns the errors with hints. |
   | `show_view` | Typechecks a TSX view against what feeds it, then shows it live. |
   | `ask` | A question or a choice, answered in the page. |

   The calls in one reply run together. The prompt says to gather everything a
   question needs (several runs are normal), to show a capability directly with
   `show_view`, and to write a program only for a live combined view, for
   withheld data that must still be combined, or for a loop. If none of its
   capabilities fit, it says so in one line.
4. **Approvals.** Reading sensitive output, mutating calls and sensitive data
   going out all prompt as before. Several agents can prompt at once; keys
   answer the oldest first.

## Speaking

Ctrl+Space (or the `○ mic` button) turns listening on and off. Silero VAD
runs in the page (ONNX in WebAssembly) and says how likely each 32 ms frame is
to be speech: above 0.5 starts speech, and it goes on while above 0.35. Audio
is recorded in the page, encoded as 16 kHz WAV, and sent to `/transcribe`, which
forwards it to a local Whisper server: `AJIT_STT_URL`, default whisper.cpp's
`http://127.0.0.1:8178/inference`. Any OpenAI-compatible
`/v1/audio/transcriptions` works too. Audio never goes further.

The pause rules (`apps/web/src/voice/rules.ts` `RULES`):

| Rule | Value |
|---|---|
| Speech shorter than this is dropped (a cough, a click) | 250 ms |
| A pause this long ends a phrase: the words so far are transcribed and shown | 400 ms |
| A pause this long sends the message | 1.2 s |
| ...if the words end mid-thought ("and", "compare NVDA with", a comma) | 2.4 s |
| Speech this long is sent regardless | 30 s |

- **Any key or click during an utterance holds it.** The words stay on the
  command line for editing; Enter sends them as typed, Esc drops them.
- **Spoken lines are never commands.** They always go to the router, so a
  misheard phrase can't change a rule or stop a view. "At finance, …"
  addresses finance.
- **A short spoken reply answers the current prompt.** "Yes" / "once",
  "always", "no", an option's label or "option two". It answers only the
  oldest open prompt, and only if it is four words or fewer; anything longer is
  a message.
- **Changes need a key or a click.** Speech can approve reading data and
  answer an agent's questions. A spoken answer to any mutating or destructive
  action, or to private data leaving the network, is refused by the page and
  by the server (`/answer` returns 409).
- **What Whisper invents in silence** ("Thank you.", `[BLANK_AUDIO]`) is
  dropped.

## Evals

Both run against any OpenAI-compatible endpoint (default `localhost:8080`).
Results are written to `evals/results/`.

### Selection: `npm run eval:selection`

Does an agent pick the right capabilities as its catalog grows? Each of 20
questions is asked of an agent holding exactly 5, 15 or 40 capabilities: the
right ones plus distractors from `evals/selection/catalog.ts` (34, several
deliberate look-alikes such as `weather/daily` next to `weather/hourly`). Only
the first reply is scored; nothing runs.

Qwen4 35B A3B, one run per cell:

| Capabilities | Listing | Correct | Prompt tokens | Latency |
|---|---|---|---|---|
| 5 | full | 95% | 2,450 | 2.1 s |
| 5 | slim | 90% | 1,900 | 1.7 s |
| 15 | full | 90% | 3,700 | 2.5 s |
| 15 | slim | 85% | 2,300 | 1.7 s |
| 40 | full | 90% | 7,000 | 4.3 s |
| 40 | slim | 80% | 3,300 | 2.3 s |

- In 120 replies it never wrote a program, never answered without calling
  anything, and every input it gave parsed.
- Selection holds up at 40; the cost of a large catalog is prompt size and
  latency. So the full listing stays, and agents stay narrow.
- The slim listing (`systemPrompt(…, 'slim')`: one line per capability, no zod)
  saves half the tokens and loses about 10 points, mostly to look-alikes.
- Known scoring faults: "How is my computer doing, and is the NAS OK?" counts
  reasonable extra calls (`nas/disks`) as wrong, and "Display my NAS shares as
  a chart" is scored on its first step only.

### Routing: `npm run eval:routing`

Does a message without `@` reach the right agent? 36 cases across six agents
(three over the real capabilities, three over distractors): the 20 selection
questions, follow-ups, a change of topic right after another agent answered,
questions spanning two agents, look-alikes (indoor vs outdoor temperature), and
requests nobody can do.

| Router settings | Correct | Per call |
|---|---|---|
| default reasoning, first prompt | 103/108 (95%) | 1.3 s |
| default reasoning, prompt says agents can draw views | 108/108 | 1.1 s |
| `reasoning_effort: none`, final prompt (shipped) | 35/36 (97%) | 0.5 s |
| `reasoning_effort: low` | 34/36 (94%) | 0.7 s |

- The remaining miss: "Book me a flight" goes to finance, which in the eval
  holds a web-search distractor. Finance's prompt tells it to say what it
  can't do, so it fails cheaply.
- What Strata honours: `reasoning_effort: "none"` and
  `chat_template_kwargs.enable_thinking: false` both turn reasoning off;
  `reasoning.enabled` and `think` are ignored.
- At temperature 0 a case gives the same answer every run, so `--runs` adds
  nothing for routing.

### Authoring: `npm run eval:authoring`

How many tries does an agent need to write a program or a view that works, and
does the result do what was asked? 25 tasks in seven kinds: one capability in a
view, programs (combined live views, a dependent fan-out, a loop over a
stream), withheld data presented through a view, answers in words, follow-ups
that change a view, actions, and `hard`: several steps at once (state kept
across a stream, arithmetic over several runs, withheld data filtered and
derived, a follow-up that changes a program). The first six kinds were near
their ceiling by the React run; `hard` was added after it, so runs before
`833326c` have only 18 tasks. `--tasks hard` runs just those.

- Each episode runs the real `converse`, tools, typecheck and sandbox over the
  eval's own capabilities in `evals/caps`: the schemas and descriptions of
  the app's, with `run` on fixed data (`evals/caps/_data.ts`). So the
  benchmark doesn't change when your own `caps/` does, and anyone can rerun
  it. `fixtures.ts` records every call for the checks. The selection eval
  uses the same set; with no `caps/` folder, so does the app.
- Views are rendered in headless Chrome (`render.ts`, using the installed
  browser's `--dump-dom`; `AJIT_CHROME` overrides the path), fed three values
  the way the page feeds them. A view passes only if it renders without error
  and shows what the task checks for.
- Changes the agent asks for are approved; its own questions get their first
  choice.
- Reported: per task, passed, first try accepted, attempts, model calls,
  tokens and time; the share of episodes whose first program or view was
  accepted within 1 to 5 attempts, by kind; the most common refusals; and what
  failed checks. Transcripts go to `evals/results/authoring-*.json`, the report
  beside it as `.txt`.
- `--model scripted` runs the harness on the scripted model, with no endpoint.
- `--label` names a run, for comparing a change against the baseline.
- Output the runtime withholds is shown to the user in the JSON view, which the
  design accepts as presenting it; the withheld tasks pass on that too. Runs
  before this was recorded (the two below) scored only views.

Qwen4 35B A3B, 18 tasks × 3, one change at a time. Every run below used the
same quant (Strata's `qwen4-35b-a3b-compact`, built for 12 GB cards, about
89.3% of bf16 fidelity) at the server's sampling defaults (temperature 1.0,
top_p 0.95, top_k 20). The server reports one model name whatever the quant,
so name the quant with `--label`, and pin sampling with `--temperature`.

| Run | Passed | Accepted 1st / 2nd / 3rd try | Attempts refused | Tokens |
|---|---|---|---|---|
| Baseline (`d11092f`) | 43/54 | 39% / 76% / 91% | 52 of 107 | 13.9k |
| Standard `strict` tsconfig | 44/54 | 44% / 88% / 97% | 37 of 87 | 11.2k |
| Plain-function capabilities and programs | 48/54 | 66% / 94% / 97% | 23 of 80 | 9.6k |
| React views (`preact/compat`) | 52/54 | 86% / 97% / 100% | 33 of 103 | 12.0k |
| `ViewProps<T>` accepted | 43/54 | 72% / 91% / 97% | 24 of 77 | 10.5k |

- The baseline's refusals mostly came from a-jit's own surface: the
  `request()` factory's overloads (10), `call`/`values` and their imports (9),
  `ViewProps` (4) and `never[]` (4).
- `strict` removed every `never` refusal and nearly all overload errors (10 to
  1), which followed from them. Passing didn't move: it was a retry problem,
  not a correctness one.
- After `strict`, what remained was led by `Cannot find name 'call'` (8) and
  `'values'` (3). Plain functions removed both. Programs went from 0% to 63%
  accepted on the first try, and no refusal named a-jit's own API; what is
  left is ordinary TypeScript (syntax, a wrong field, `latest` undefined).
  None of the 26 programs written used `request()` or `call`.
- With React, every view task passed 3/3. More attempts in all, mostly on
  three tasks: `ViewProps<T>` (5, React habit; ours took no type argument) and
  reading `latest` as one row when the program gives an array (6).
- Accepting `ViewProps<T>` (ignored; props stay the real type) removed that
  refusal. Passing fell 52 → 43, but mostly in tasks with no view (a rain
  answer at 40.7, −59.73, a digest that searched 3 of 5 movers): the same
  code differs by about 9 passes run to run on this quant at temperature 1.0.
  Three trials can't separate changes smaller than that.

The same code (`107c64c`) on a better quant, Strata's
`qwen4-35b-a3b-gsq-rco-iq3_xxs`, 25 tasks × 5 at temperature 1.0: 118 of 125
passed, 82% accepted first try and every one by the second, 23 of 146 attempts
refused, 8.7k tokens. On the 18 original tasks it passed 84 of 90, and six of
the misses were answers with a markdown table of the right rows instead of a
view; the checks accept those from the next run. The spread between trials
was much smaller than the compact quant's, so this quant is the canary from
here.

- A model request now gives up after 3 minutes (`--timeout`) and is tried
  once more. A request stuck at the front of Strata's queue froze a run for
  up to 30 minutes, with no output, under the client's defaults.
- Results are saved after every episode as `<name>.partial.json`, and
  `--resume <file>` keeps the finished episodes and runs the rest (crashed
  ones again). A render, check or harness error fails its episode, not the
  run.
- The prompt's examples destructure their parameter, since models also named
  it `input` when exporting an `input` schema (6 refusals), and `ViewProps`
  can be imported from `react` as well. On the same quant, 25 × 5: accepted
  first try 82% → 96%, attempts refused 23 → 9, passed 124 → 119 (rescored),
  the difference in two tasks the change doesn't reach (`avg-load` averaged
  the last of 10 instant fixture readings; `rain-answer` stopped at the first
  12 hours).
- Reply tables count for the table tasks, and two checks were loosened that
  failed correct views (a note that AAPL was excluded; "average (3 readings)
  20.0%").
- Fixture streams now keep real time: `nas/telemetry` gives a value a second,
  `host/telemetry` one per `pollIntervalMs` (2 s by default), and a view gets
  6 s to render. With instant readings, "the next 5 readings" was trivial; at
  real pace it showed that every run had 4 s, so a program averaging 5
  readings could never finish. Runs that give one value (a request, or a
  program whose default export is a plain `async function`) now get 60 s;
  streams still give a 4 s sample (`LIMIT` in the runtime's `agent-api.ts`).
  The five stream tasks × 3: 14 of 15 (rescored) with the old limit, all three
  `avg-load` episodes timing out into workarounds; 15 of 15 with the new one,
  every first program accepted, `avg-load` answering 30% from one program.
  Stream episodes are slower now, so earlier full runs aren't comparable.

## Changes on 2026-12-11

In the order they were made:

1. **Real schemas in the sandbox.** Capability stubs carry the developer's zod
   schemas, so programs reuse them (`x.output`, `.pick`, `.shape.field`)
   instead of retyping. Copyable usage lines and group-prefixed import names
   (`nasTelemetry`) in the prompt; hints on common tsc errors; broken programs
   refused at run time.
2. **No `globalThis` plumbing.** The bundle is CJS; the host calls its exported
   `start()` with a host object. Only `console` is installed globally.
3. **A fuller sandbox.** `Date` and `Math.random` enabled, `sleep(ms)` and
   `console.log` added, `noImplicitAny` off. Programs without `output` take
   their type from `run`.
4. **Views typechecked before they show.** `ViewProps` is declared from the real
   output type of the program or capability feeding the view, so a wrong field
   or a missing `latest` check is caught in one step.
5. **Direct runs first.** The prompt puts running capabilities directly ahead of
   programs, and the calls in one reply run together. `/new` refuses an
   agent with no groups.
6. **Evals** for capability selection and routing, and a `slim` listing to
   compare against.
7. **Routing and parallel agents.** Messages without `@` go to the router;
   follow-ups stay with the last agent; one queue per agent; prompts answered
   oldest first. Agents also say when a request isn't theirs.
8. **Cheap side requests.** `CallOptions` on `Model.complete`; the router uses
   no reasoning, 128 tokens, temperature 0.

## Layout

An npm workspace, since 2026-12-12:

| Path | What |
|---|---|
| `packages/core` (`@ajit/core`) | The kernel: the gate, agents, capabilities, programs, the sandbox, and the sinks. No HTTP, no UI, no models. `Agents` is given the two directories, `{ caps, homes }`, and a `Store` for what it remembers; a `Gate` is given the catalogue and a way to reach the user. Its tests check the guarantees: approvals wait for the user, derived data keeps its taint, private data leaving the network asks, imports stay in the home, time limits hold. |
| `packages/runtime` (`@ajit/runtime`) | What an agent may ask, whatever asks it: the operations behind its tools, how each result is worded, and compiling views. No model, no page, no transport. Tests: the operations with nothing around them, and views that build and render. |
| `packages/mcp` (`@ajit/mcp`) | The runtime's operations over MCP, for a harness somewhere else, and the program such a harness starts. Tests: an MCP client in process, and one through the bridge and a socket. |
| `packages/agents` (`@ajit/agents`) | A model's loop over the runtime, routing, and the OpenAI-compatible model. Tests: errors are redacted, a view's calls are judged as its agent, the router says why it failed. |
| `packages/protocol` (`@ajit/protocol`) | What the page and server exchange, as zod schemas. |
| `apps/server` (`@ajit/server`) | The app's server: terminal, conversations, shell, HTTP, scripted model. Tests: the terminal's prompts and replay, request checks, the event stream. |
| `apps/web` (`@ajit/web`) | The page: log, prompts, views, markdown, voice. Tests: the log reducer, markdown rendering, the voice rules. |
| `caps/` | The developer's capabilities. They import `@ajit/core/define`. |
| `evals/` | Selection and routing evals. |

Agent homes are `.proto-home/<port>/`, so two servers don't wipe each other's. The socket for harnesses is beside them, `.proto-home/<port>.sock`.

## Open issues

The five bugs listed here on 2026-12-11 (approvals declining after 4 s, errors
leaking withheld data, imports escaping the home, timeouts reading as empty
data, views leaking memory) were fixed in `763932c`, along with re-mounted dead
views and the scripted digest. Each has a test.

Fixed on 2026-12-12: any web page the user opened could POST commands and
answers to the server (a `no-cors` `text/plain` fetch needs no preflight, and
prompt ids are sequential), and DNS rebinding could read `/events`, withheld
data included. `checkRequest` in `http.ts` now refuses those; tests in
`apps/server/test/http.test.ts`.

Still open:
- A stream that calls a mutating or external capability in a loop prompts every
  time (design open question #2).
- `Terminal`'s history grows without bound.
- **Two views of one source, checked together, share a working file**, so one
  gets the other's verdict (`programs/view-check.ts`). Reproduced
  2026-12-14.
- **Stored data loses its labels.** Private data an agent saves to a local
  capability comes back with only the labels that capability's developer gave it,
  and a view already open can read it there and send it out without asking.
  One option: ask before private data goes into any change, unless its output is
  marked `sensitive`. Not decided; it would prompt more.
- Conversations are never trimmed, and a tool result can be any size.
- `external` implies `untrusted`, so reading even a forecast makes every later
  change ask until `/fresh`.
- The authoring eval's ordinary tasks have not been run with view calls on,
  which is how the app ships.
- `brave/news` throws without `BRAVE_SEARCH_API_KEY`; nothing makes headlines up.

## Next

- Tuning the pause rules on real speech; spoken replies (text-to-speech), and what may be read aloud.
- `@` autocomplete of agent names in the page.
- Splitting a question that spans agents, instead of picking one.
- Adapters for model servers that turn reasoning off differently.
- A frontier-model baseline on both evals (set `ANTHROPIC_API_KEY`).
- Agents created at launch from flags (`--caps`), one process per agent.
- Matching requests to saved programs, once programs persist.
