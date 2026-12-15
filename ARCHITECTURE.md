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
    │                     agents: converse(gate, surface, model, agent, text): ≤16 steps;      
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
    │                                             → sandbox/quickjs.runInSandbox
    │                                                 host: open · next · close · sleep · log
    │                                                     ▼
    │                            the gate asks who: reaches · ruleFor · holds; asks the user (GateUi)
    │                                    · taint · SharedRuns.open → an Observable over invoke(capability)
    │                            sinks subscribe: collect · a view · the Inbox a program pulls from
    │                                                     ▼
    │                            agent.readRules(taint) decide; mayRead shows, asks, absorbs  
    └──────────── Terminal.emit(PageEvent) ◀── GateUi / Surface ◀─────┘
```

## Modules

The kernel, `@ajit/core` (`packages/core/src/`):

| File | Role |
|---|---|
| `define.ts` | What a developer writes: `request`, `stream` and `action` each return a `Capability`, with `gives` (`'one' \| 'many' \| 'none'`) and the defaults filled in. `run(input, { signal })` returns a promise, an async iterable, or a promise of nothing; the run is over when `signal` aborts. An action has no `output` and no projections, and its `effect` defaults to "mutating". `projections` name narrower views of the output, each with its own `output`, `transform` and `sensitive`. For programs it declares (types only) `sleep`, `OutputOf<T>`, `CapFn<T>`, whose shape follows `gives`, and `ProjectionFn<T, K>`. Programs are plain functions, typed from what they return. |
| `invoke.ts` | Runs a capability as an `AsyncGenerator` on the host. Parses input before `run` and each value after, fails a run whose result is another kind than `gives` says, gives nothing for one that gives none, and treats a rejection after its own abort as the end of the run. `givesMany` and `valuesOf` are shared with the sandbox, which uses them to read what a program returned, an Observable included. |
| `streams.ts` | Host only: the Observable is the host's one stream type, from a capability's run to the sink that reads it. `fromRun` wraps anything that runs with a signal (a capability's `run`, a program in the sandbox) in a cold Observable, the one place an async iterable becomes one; `fromLater` is an Observable known only after a wait, such as the user's answer. `SharedRuns` gives one run per capability and input to everyone reading it, for capabilities with no `effect`; a late reader gets the latest value first, and the run stops when its last reader leaves. `project` maps a run through a projection, hiding errors where the projection declassifies. |
| `registry.ts` | Loads `caps/<group>/<name>.ts` into a `CatalogueEntry`: the capability, its name and group, its `gives`, and its `input`/`output` printed as zod source from the schemas themselves (`zod-source.ts`), however they were written or composed. Output is required for one and many, and refused for none. `capModule` builds the stub a program imports in the sandbox from that same source, so what the agent reads is what a program gets; each projection is a named export of it. The loader prints each projection's output and resolves its `sensitive`. |
| `zod-source.ts` | Prints a zod schema as zod from its definition. Kinds it can't print show as `z.unknown() /* kind */`; `.refine`/`.transform` don't print, but the host still enforces them. Code comments don't reach the agent: `.describe()` does. |
| `programs.ts` | `Programs`: one agent's programs (`agent.programs`), in its home. `save` writes a program to the agent's home, writes a per-program tsconfig whose `paths` map only granted groups, runs `tsc` (about 130 ms), adds hints to common errors, and records what it found: broken, or what the program gives and the schemas it declares. What it gives is read from its types (a second `tsc` run writes the declaration of a constant whose type is the answer); the schemas come from loading its bundle in the sandbox without calling it. The two probes add about 150 ms to a save. `shapeOf` gives the record back, so a sink knows a program's kind before running it. `checkView` typechecks a view against the real output type of what feeds it, and refuses one whose source gives nothing. `bundle` builds a program with esbuild; `read` and `list` are how the runtime and the shell see an agent's programs. Imports follow `imports.ts` at every step. |
| `store.ts` | What is remembered about agents, behind one interface: `Store` is five `Table`s (agent records, per-capability rules, what each conversation holds, each conversation's messages, what each program's last save found), each with a Map's methods. `memoryStore()` is five Maps. Only `Agents` and the agents it makes read or write it. Program sources are files in the agent's home, under `Dirs`. |
| `sqlite-store.ts` | `sqliteStore(path)`: the same `Store` in one SQLite file, through Node's built-in `node:sqlite`, which is synchronous as the interface is. One table, `records (table_name, name, value)`, holds all five tables as JSON; a context's Sets are stored as arrays. Each table is read whole at open and kept in a Map, so `get` gives the same object each time (the runtime tells its agents by identity), and `set` and `delete` change the file and the Map together. The file is created readable by its owner only. The server uses it when `AJIT_STORE` is set, and then leaves the homes as they were at the last stop. |
| `imports.ts` | What a program or view may import, decided once: `importRefusal`. A program: `a-jit`, `zod`, `caps/<group>/<name>`, other programs in its own home and, in the RxJS style, `rxjs`. A view: React and its setup's libraries. The rule runs on the source when it is saved, before anything is written or typechecked; on the files `tsc --listFiles` says it read, withholding the typecheck's output if one is outside the home, the granted stubs, the capabilities and node_modules; and on each import when bundling. |
| `sandbox/quickjs.ts` | QuickJS: 128 MiB of memory, a 2 s CPU slice per entry. `Date` and `Math.random` work. Host functions (`open`, `next`, `close`, `sleep` up to 60 s, `log`) are passed in as one object, never put on `globalThis`. `host.open` gives an Observable, read through an `Inbox`. |
| `sandbox/inbox.ts` | The one place a pushed stream is pulled: a capability's Observable on one side, a program taking one value at a time on the other, since only a pull protocol over JSON crosses into QuickJS. It holds at most 1024 values. When it is full the stream is stopped and the program's next read fails, naming the capability; values are never dropped silently. |
| `sandbox/runtime.ts` | `a-jit` as seen inside QuickJS: capabilities as functions that call the host (`__cap`: a promise for one value or none, an async generator for many), `sleep`, timers for RxJS, `console.log` forwarded to the user, and `start()`, which the host drives through the bundle's CJS exports. `start` calls the program's function and reads what it returned: many values, one, or none. `request`, `stream` and `action` throw here: a program is a plain function. |
| `policy.ts` | What an agent may do without asking, decided in one place: `decide(policy, subject, action, override)`, pure. A floor on the capability (destructive, or `approval: "always"`) comes first, then the agent's rule for that one capability (`CapabilityRules`, one per agent, kept in a table of the store: what the user answered "always" to, or set with `/allow`, `/ask` or `/deny`), then the agent's own policy. Three actions: `read`, `change`, and `send` (private data to an `external` capability), which asks at least and can only be denied. `Principal` is the interface the gate asks: `name`, `reaches(cap)`, `ruleFor(subject, action)`, `holds`, and `rules`, where an "always" is kept. An `Agent` is one; `USER` is the other, which reaches everything, asks before a change, and has nowhere to keep an "always". |
| `agents.ts` | An agent as the app holds it. `Agent` carries its policy, its `rules` for single capabilities, its `conversation` and its `programs`, and answers for itself: `capabilities()`, `ruleFor(subject, action)`, `readRules(held)`. `Conversation` is the messages with the model together with what they hold (labels and sources), so `startFresh` clears both; `absorb` is the only way it grows. `Agents` is the registry: it makes every agent, from a stored record or `create(name, groups)`, and it and the agents it made are the only code that touches the store. The classes are exported as types only, so an agent in hand is one a registry made. `model` (local or external) is where the agents' model runs. |
| `taint.ts` | What data is derived from: `Held` is labels (`sensitive`, `untrusted`) and sources. A run's `Taint` and what a conversation holds are the same shape. `recordRead` is the one place a read puts labels on a run (a projection taints as itself); `merged` combines two holders. |
| `target.ts` | Names, parsed and written in one place: `<group>/<name>#<projection>` (`parseCapabilityRef`, `capabilityRefText`) and a target that is either `caps/…` or a program's name (`parseTarget`, `targetLabel`). |
| `gate.ts` | `Gate`: every capability call goes through it, direct or from a program. It keeps nothing about agents: whoever asks brings a `Principal`. `resolve(who, owner, name)` gives an `Invokable`, the handle every sink opens: a capability or one of `owner`'s programs, with its `shape` when known and `open(input, { taint, hold })`, whose `values` are an Observable: subscribing starts the run and unsubscribing ends it. Admitting a call checks `who.reaches(cap)`, asks where `who.ruleFor` or a flow rule says to (`askBeforeStarting`), and records the read on the run's taint. The two flow rules judge the run's taint merged with `who.holds`: holding private data, any `external` call asks; holding outside text, any change asks and offers no "always". It reaches the user only through `GateUi`: `ask`, `show`, `say`, `log`. `HEADLESS` is a user who refuses everything, for evals. |
| `sinks.ts` | Functions over a gate and an agent. `collect(gate, request)` gathers values for a caller allowed to see them all, the user's `/run` and `deliver`: it subscribes, and unsubscribes when the values end or the deadline passes (time-limited, paused while the user is asked; given a limit for one value and one for many, it applies the one for what the run turns out to give). `deliver(gate, agent, request)` is the agent sink: it returns a `Delivery` (`output`, `done`, `failed`, `nothing-arrived` or `withheld`), deciding what the agent's conversation may receive and absorbing what it did; a withheld run gets one result however it ended, built from what was known before it ran. `readRule` decides and touches nothing; `mayRead` shows the output, asks, and absorbs. `readableInstead` lists the projections an agent may read of what a program imports, for the withheld result. |

Agents, `@ajit/agents` (`packages/agents/src/`):

| File | Role |
|---|---|
| `agent.ts` | The system prompt (capabilities with copyable usage lines and zod source, and an "How to answer" order: direct runs, then `show_view`, then programs), the four tools, the conversation loop (`converse` reads the agent's messages and keeps what the turn added), and tool dispatch. It reaches the user through `Surface`: `say`, `note`, `busy`, `ask`, `startView`. Errors from runs the agent may not read go to the user only. `CallOptions` lets a side request set reasoning, a token cap and temperature. A run the agent may not read gives one `withheld()` result however it ended; the user sees the real ending. `run_program` calls `deliver` and only words the `Delivery` as a tool result. |
| `clock.ts` | Puts the date, time and zone on each user message, since models don't know the date. Not in the system prompt, which stays byte-identical so it stays cached. `AJIT_TIME_ZONE` names the user's zone when the machine's differs; the authoring eval uses a fixed clock matching its dated fixtures. |
| `router.ts` | Picks the agent for a message without `@`. Its prompt lists each agent and what it can do. It never sees data. |
| `openai.ts` | An OpenAI-compatible client; passes `reasoning_effort`, `max_tokens`, `temperature` when asked. |
| `views.ts` | Bundles agent TSX with Preact 11 into a CSP-locked `srcdoc` iframe (`default-src 'none'`). Values arrive by `postMessage`. |

`@ajit/protocol` (`packages/protocol/src/index.ts`) holds `PageEvent` and the
request bodies the page and server exchange, as zod schemas (`zod/mini`, so the
page bundles only what it uses). The server parses every body with them, and
the page every event.

The server (`apps/server/src/`, `@ajit/server`):

| File | Role |
|---|---|
| `main.ts` | Configures dirs, loads caps, picks the model, and puts HTTP in front of `createApp`. |
| `app.ts` | `createApp(caps, model, dirs, store?)`: `Terminal`, `Agents`, `Gate`, `Conversations` and `Shell`, wired as the app and the scenarios both use them. |
| `terminal.ts` | `Terminal`: the event log every page replays, prompts (spoken answers refused where a key is needed), live views, each a subscription to its values that stopping the view ends. Implements `Surface`, and `GateUi` as `terminal.gateUi`, whose prompts alone come from "system". Agent names that could pass for it are reserved. |
| `conversations.ts` | Routing without `@`, follow-ups to the last agent, and one queue per agent. The messages are the agent's own (`agent.conversation`); only the queue is the server's. `idle()` waits for every agent, for scripts. |
| `commands.ts` | `Shell`: a line starting with `/` is a command, one starting with `@<agent>` a message for that agent, and anything else a message to route; spoken lines are always messages. One name per thing: `@<agent>`, `@<agent>/<program>`, `caps/<group>/<name>`, `caps/<group>/<name>#<projection>`. `/allow`, `/ask` and `/deny` set an agent's rule (`@<agent> <read\|change\|send> [sensitive]`), clearing the overrides of that kind, or with a capability, a rule for that one; `/reset` removes those; `/agents` lists both. `/fresh` starts a conversation over. |
| `test/scenarios/` | The app driven by script: `harness.ts` (scripted user and agents, the episode), `scenarios.ts` (guards, the review's findings, and accepted risks), `caps/` (a capability per finding), `report.ts` (`npm run scenarios`). |
| `http.ts` | Hono on `@hono/node-server`: the page's files, `/events` SSE, `/input`, `/answer`, `/transcribe`. A body that doesn't parse gets 400. Decides nothing, except which requests come from its own page: `checkRequest` refuses a `Host` other than `127.0.0.1` or `localhost` on its port (DNS rebinding), and a POST without its own `Origin` or without its endpoint's content type (`application/json`, or `audio/wav` for speech), so another web page can't send commands or answer prompts. `AJIT_ALLOWED_HOSTS` adds `host:port` names, e.g. a forwarded port. |
| `demo/scripted.ts` | A scripted model with canned flows and a word-matching router, for running without one. Exported as `@ajit/server/demo` for the authoring eval. |

The page (`apps/web/src/`, `@ajit/web`): components written against React's
API and run on Preact through `preact/compat`, as agents' views are. esbuild
bundles them when the server first serves the page; there is no build step.

| File | Role |
|---|---|
| `build.ts` | Bundles the page, splitting the voice code into a chunk loaded only when the microphone is turned on, and lists every file the server may serve. Nothing else on disk is reachable. |
| `log.ts` | A pure reducer from server events to log entries, and the queue of open prompts (digit keys answer the oldest; the rest are marked waiting). |
| `components/` | The log, the JSON tree, prompts, views and the command line. |
| `components/AgentText.tsx` | Agents' replies, through react-markdown with remark-gfm for tables. Raw HTML shows as text. Links show their address as text and are never clickable, so a reply can't carry data to another host on a click. |
| `views.ts` | Holds a view's values until its sandboxed frame has loaded, then posts them in. |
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
  streams still give a 4 s sample (`LIMIT` in `agent.ts`).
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
| `packages/agents` (`@ajit/agents`) | The agent loop and tools, routing, the OpenAI-compatible model, compiling views. Tests: errors are redacted, the router says why it failed. |
| `packages/protocol` (`@ajit/protocol`) | What the page and server exchange, as zod schemas. |
| `apps/server` (`@ajit/server`) | The app's server: terminal, conversations, shell, HTTP, scripted model. Tests: the terminal's prompts and replay, request checks, the event stream. |
| `apps/web` (`@ajit/web`) | The page: log, prompts, views, markdown, voice. Tests: the log reducer, markdown rendering, the voice rules. |
| `caps/` | The developer's capabilities. They import `@ajit/core/define`. |
| `evals/` | Selection and routing evals. |

Agent homes are `.proto-home/<port>/`, so two servers don't wipe each other's.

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
- `schemaParts` takes the first `input:` after `export default`, which an
  `output` containing a field named `input` would confuse.
- `brave/news` throws without `BRAVE_SEARCH_API_KEY`; nothing makes headlines up.

## Next

- Tuning the pause rules on real speech; spoken replies (text-to-speech), and what may be read aloud.
- `@` autocomplete of agent names in the page.
- Splitting a question that spans agents, instead of picking one.
- Adapters for model servers that turn reasoning off differently.
- A frontier-model baseline on both evals (set `ANTHROPIC_API_KEY`).
- Agents created at launch from flags (`--caps`), one process per agent.
- Matching requests to saved programs, once programs persist.
