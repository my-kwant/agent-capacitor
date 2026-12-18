# a-jit design

Status: agreed direction, 2026-12-11, revised 2026-12-12. A working slice is
built in `packages/` and `apps/`; [ARCHITECTURE.md](ARCHITECTURE.md) says what,
and how it measured. Where the two differ, [Decisions since](#decisions-since)
and [Decisions, 2026-12-12](#decisions-2026-12-12) record which way it went.
Items marked **proposed** were suggested in discussion and not yet confirmed.
[Where this came from](#where-this-came-from) says what the earlier system was
and why it was left, so the same ground isn't covered twice.

The direction since 2026-12-18 is external models first, with the runtime as a
daemon that a harness reaches over MCP: see
[Companion mode](#companion-mode-direction-2026-12-18).

## Product

The user composes their own capabilities, through agents, into live UI and
actions. An agent can run a capability without seeing what it returns.

The page looks and feels like a terminal. The browser stays as the rendering
surface: agents are good at writing small UI components, and those components
can render data the agent never reads.

A sketch of the interaction, for reference only. The real commands, syntax and
flow are still to be designed.

```
user> @finance morning digest, potential catalysts
system> [ digest, in the JSON view ]
        finance can't read this. Let it?  [once] [25m] [no]
        (once)
finance> Volatility is high because ...
         [ tech sector ]  [ chart it ]
user> @sysadmin show me what's going on with my computer and NAS
sysadmin> [ component ]
```

Decisions:

- The agent doesn't decide whether to read data. Its policy decides where a
  program's output goes; see [A turn](#a-turn).
- Non-sensitive output is readable by default; sensitive output asks.
- Without read access, the agent knows only the output's schema. It answers
  with a view it writes, or with the built-in JSON view.
- Components are self-contained: nothing in them reaches the agent.
- Approvals are a `Y/n` prompt in the terminal.
- Ephemeral now, persistent later.
- Developers write capabilities. Agents and users compose them into programs.
- Agents are isolated from each other for now.

## The filesystem

The user is root. The filesystem organizes everything; it does not carry
permissions. Those come from [policy](#policy).

```
/caps/<group>/<name>.ts     capabilities, written by the developer
/home/<agent>/<name>.ts     programs, written by the agent or the user
```

An agent can write only in its own home. Ephemeral means this tree lives in
memory. Persistent means writing the same tree to disk.

The direction since 2026-12-17 is a real tree that also keeps agent memory,
rules and tasks: see [A real tree](#a-real-tree-direction-2026-12-17).

**Lines.** A line's first character says what it is, and nothing else does:
`/` starts a command, `@<agent>` addresses an agent, anything else is a
message to route. No word is a command by itself, so "kill the lights" is a
message, and a spoken line can never be a command. One name per thing,
everywhere: `@<agent>`, `@<agent>/<program>`, `caps/<group>/<name>` as a
program imports it, `caps/<group>/<name>#<projection>`.

Commands: `/new`, `/agents`, `/fresh`, `/allow` `/ask` `/deny` (the verb is
the rule: `/deny @finance read caps/secret/salary`), `/reset`, `/ls`, `/cat`,
`/run`, `/views`, `/stop`, `/clear`, `/help`. `ls` and `cat` stay because
capabilities and programs are files in a tree; `ps`, `kill` and running "as
root" went, because there are no processes or users here. (Decided
2026-12-14.)

## Primitives

### Capability

What a developer writes, in `/caps`: schemas, labels, and ordinary Node code.

```ts
request | stream | action({
  description: string;
  input?: I;
  output: O;            // request and stream; an action has none
  run(input: z.output<I>, opts: { signal: AbortSignal }):
    Promise<z.input<O>>          // request: gives one
    | AsyncIterable<z.input<O>>  // stream: gives many
    | Promise<void>;             // action: gives none
  effect?: 'none' | 'mutating' | 'destructive'; // default 'none'; 'mutating' for an action
  sensitive?: boolean;  // default false
  external?: boolean;   // default true
  untrusted?: boolean;  // default: external
  approval?: 'policy' | 'always'; // default 'policy'
  projections?: Record<string, {
    description: string;
    output: R;
    transform(value: z.output<O>): z.input<R>;
    sensitive?: boolean; // default: the capability's
  }>;
})
```

- Three wrappers, one per kind, each with a single `run` type (`RunOne`,
  `RunMany`, `RunNone`), so a mismatch reads as "a generator is not a
  promise" rather than as a conditional type. They fill in `gives`, which the
  loader reads to list the capability and set its time limit; a run that
  returns another kind fails. There is no general `capability()` to write
  `gives` by hand, and `event()` is gone: an emitter is a `stream` over
  Node's `on(emitter, name, { signal })`.
- `action` is for something done rather than read: a restart, a
  notification. It has no `output` to invent and no projections, a view of
  it is refused, and its runs are never shared. Because it exists to do
  something, its `effect` defaults to "mutating". "None" is not a stream
  that ended empty: that is still "many".
- A run ends when its `signal` aborts, and only then: the runtime aborts it
  when the last reader leaves or a limit passes. A rejection the abort causes
  (an AbortError from `on`, `fetch` or a timer) is an ending, not a failure.
  Inside, the runtime wraps each run in an Observable; programs may return
  Observables, capabilities don't.
- The runtime parses input before `run` and parses each value after it, so
  `run` receives `z.output<I>` and gives `z.input<O>`.
- `sensitive`: its output is private to the user.
- `external`: its input leaves the local network. Defaults to `true`, so a
  forgotten flag fails safe.
- `projections`: other views of its output, by name. See "Projections" below.

### Program

A TypeScript module in an agent's home whose default export is a plain
function: `async` for one value, or one returning an RxJS Observable (or an
async iterable) for many. Returning nothing gives none. Capabilities are
functions it imports and calls; there is no `call`, `values` or
`capability()` inside a program.

- Typechecked against the real zod types. A type error tells the agent what
  is wrong without showing data.
- Bundled, then run in the QuickJS sandbox.
- It has no labels of its own. What it reads and changes is what the
  capabilities it calls say, collected by the runtime as it runs.

See "Programs are Observables" below.

### Invokable

What a sink opens: `deliver` for an agent's conversation, `collect` for your
`/run`, a view, a trigger's attachment, or `declassify`. The gate resolves a
name, `gate.resolve(who, owner, name)`, and hands back a handle:

```ts
type Invokable = {
  shape?: { gives: 'one' | 'many' | 'none'; schema?: string };
  open(input, run: Run): { signals: Observable<Signal>; started: Promise<Shape> };
};
```

- A sink opens it without knowing whether it was given a capability or a
  program, and decides where the output goes. `deliver(gate, agent, …)` is the
  agent's: it decides what an agent's conversation receives from a run
  (output, done, an error, or one `withheld` result for every ending) and
  records what it now holds; `run_program` words its result.
- `signals` is an Observable, the host's one stream type. Subscribing starts
  the run and unsubscribing ends it, so a sink needs no signal of its own.
  Only a program in the sandbox pulls, through a queue bounded at 1024
  values: a stream that outruns its reader is stopped and the read fails.
- Authority comes from the `run` it is opened with: every capability the run
  calls is checked against that run's invoker, through one gate. `who` only
  says whose reach decides what is known before it opens.
- Labels are not on the handle. Each signal carries everything the run held
  by then, the ending included, so a sink decides what to do with output from
  what the run actually touched.
- `shape` is known before anything runs: a capability's own, or what a
  program's last save recorded. Saving reads what the program gives from
  its types and the schemas it declares by loading it without calling it.
  It is a promise, not a check: a program typed to give one value may give
  none, and a run still says what it gave (`started`, and how it ended).
  A program whose types don't say (a return type of `any`) has no shape.
- Resolving never throws. A name that is missing or not allowed fails when
  opened, where the sink already handles a failed run.

### Agent

A name, a set of groups, a policy, and its own conversation.

### Policy

What an agent may do without asking. Set when the agent is created, from
defaults, and changed by the user.

| | Default | Values |
|---|---|---|
| Read non-sensitive output | allow | allow, ask, deny |
| Read sensitive output | ask | allow, ask, deny |
| Mutating calls | ask | allow, ask |
| Destructive calls | ask | always ask |
| Sending private data out | ask | ask, deny |

Plus two fixed rules, checked against what the agent's conversation holds:
once it holds private data, any `external` call asks; once it holds outside
text, any change asks. See "A conversation keeps what it read" below.

**One decision, per agent, capability and action.** `decide(agent,
capability, read | change | send)` answers every policy question, in this order: a
floor on the capability (a destructive change, or one its developer marked
`approval: "always"`, asks at least); an override the user set for this agent
and this capability; the agent's own rule. An override is what "always"
records, or what `/allow`, `/ask` or `/deny @<agent> <read|change|send> caps/<group>/<name>` sets, deny
included. Output derived from several capabilities takes the strictest of
their answers. In a run that holds private data every source is judged as
private, so allowing one private capability doesn't cover output that mixes
it with another source: the prompt names both, and "once" allows that run. The user, running something
directly, reads everything and is asked before a change. (Decided
2026-12-14, closing finding 7.)

**A conversation keeps what it read.** Taint used to belong to a run, so
what an agent's conversation already held was forgotten. Now each agent's
conversation holds the labels (`sensitive`, `untrusted`) and sources of
every output it has read, beside its messages; the agent carries it, and the
gate asks the agent what it holds when a run opens. What the agent reads after
that doesn't count against the run. A run withheld from it adds nothing. Every run the agent starts
holds its context's labels as well as its own, for two flow rules:

- Holding private data, any call to an `external` capability asks, with or
  without input: whether it calls at all can depend on the data. (Closes
  findings 5 and 9.)
- Holding outside text, any change asks, whatever policy or an override
  allows, and the prompt offers no "always". (Closes finding 6.)

Whether a call is a send comes from the labels; what to do about it comes
from `decide`: it asks at least, and can be denied for one capability or for
the agent, never allowed outright.

`untrusted` marks a capability whose output is outside text; it defaults to
`external`. `/fresh @<agent>` clears the conversation and its context. The model
is a destination too: when it runs off the machine (`AJIT_MODEL_LOCATION`, external
by default for a real model), the prompt to read private data says so. Stored
state still launders labels: a value written to a local capability comes back
clean. (Decided 2026-12-14.) A saved program doesn't: it keeps what its agent
held when writing it, also after `/fresh`. Nor does a run: it keeps what its agent
held when it started, so a view left open over `/fresh` asks as before. (Added
2026-12-15.)

- Only the user changes a policy. The agent never asks for access; the runtime
  asks when policy says `ask`.
- Every runtime prompt offers a scope: this once, always, or no. "Always"
  grants what was asked about and nothing else: reading output derived only
  from the capabilities named in the prompt, or running that one change. It
  never changes the agent's policy, so a grant for one capability can't reach
  another. It is an override, and setting the agent's rule for that kind
  clears its overrides. A capability with a floor never offers "always".
  (Decided 2026-12-14, after the review's finding 1; the scenarios guard it.)
- When the user gives the same answer to the same kind of prompt a few times,
  the runtime suggests the policy change instead of asking again.
- Prompts name the consequence ("sysadmin wants to restart the NAS"), not the
  mechanism.
- Destructive calls can't become policy, so that prompt stays rare and keeps
  its meaning.

### View

A component the agent writes, rendered in a sandboxed iframe with no network.

- It has exactly one feed, chosen by `show_view`: a program or a capability,
  opened as an invokable resolved for the view's agent. Something that gives
  none has nothing to show, and is refused.
- It may call capabilities in its agent's groups, for buttons and controls,
  through the gate and for its agent. See
  [Interactive views](#interactive-views-proposed-2026-12-13).
- It is self-contained. Nothing a user does in it, and nothing it shows,
  goes back to the agent.

The built-in **JSON view** renders any output as a collapsible tree. The agent
uses it when a custom view isn't worth writing.

### Ask

Something the host renders to get an answer from the user.

| Form | Use |
|---|---|
| `confirm` | Yes or no. |
| `choose` | One option, or several. |
| `text` | A free answer. |
| `suggest` | Follow-ups to click. Doesn't block. |

- The agent raises an ask with a tool call; the answer is the tool result.
- The user wrote the answer, so the agent can read it whatever its policy.
- The runtime uses the same primitive for its own prompts: approvals and
  reads.
  Its prompts look different from the agent's, and only the runtime can raise
  them, so an agent can't word a question that passes for an approval.

## A turn

The agent has three tools (four as built, plus direct capability runs; see [Decisions since](#decisions-since)):

| Tool | Returns |
|---|---|
| `run(program)` | The output, or its schema if withheld. |
| `render(view)` | Shows a view fed by a program. |
| `ask(form)` | The user's answer. |

1. The agent writes a program. It knows the types, so it needs no data.
2. The runtime runs it and checks the agent's policy against everything it
   called.
3. If policy allows reading all of it, `run` returns the output. The agent answers in
   prose, and may also render a view.
4. If policy says `ask`, the output is withheld. The runtime shows it in the
   JSON view and asks: once, from now on, or no. The `run` call stays open
   meanwhile.
5. On yes, the open call returns the output and the agent answers in the same
   turn. On no, it returns the schema. The agent may then replace the JSON
   view with its own, which runs the program itself.

If policy says `deny`, the call returns the schema at once.

Prose versus a view follows from policy and from what the user asked for
("show me" means a view). The agent doesn't make that call cold.

## Rules

**Derived data keeps its origin.** The output of a program or pipe is
sensitive if anything it called is. An agent receives it only if its policy
allows reading that; otherwise it goes to a view. Without this a program
could launder data the agent may not read.

**Outputs aren't kept.** A withheld output lives only as long as its open
`run` call. Nothing is stored for a later turn.

**Running over data is not reading it.** An agent's program may process a
capability's output. The agent's context may not receive it unless policy
allows.

**Sensitive data going out needs approval.** A call to an `external`
invokable whose input derives from sensitive output always asks.

**Untrusted reading plus mutating capabilities is a warning.** Once an agent
reads outside content, that content can try to steer it. `/new` should
say so when a set of groups mixes the two.

**A projection may declassify, and so may the user.** A projection marked
`sensitive: false` taints a run as not sensitive even when its capability is.
That is the developer's claim, written in the capability, where trust already
lives; nothing an agent writes can make it. An agent can ask for the same with
a program of its own, and the user decides, seeing the real result. (Added
2026-12-17: see [MODEL.md](packages/core/src/policy/MODEL.md#taking-a-label-off).)

**Errors must not carry values.** An error shown to an agent that can't read
the data gives a path and an expected type.

**A withheld run has one result.** A run that read data its agent may not
read gives the agent the same result whether it returned, threw or ran out of
time: withheld, with the schemas the program declares. Otherwise a program
could signal a secret through how it ends, a bit per run. The user still sees
the real ending. What remains is timing: how long the run took, and whether
the user was asked first. (Decided 2026-12-14, after the review's finding 2;
the scenarios guard it.)

## What the agent is given

The zod source of each capability's `input` and `output`, sliced from the
binding with the TypeScript compiler API, with any declarations it refers to.
No JSON Schema anywhere.

## Where this came from

a-jit was first built as a separate codebase (`~/Workspace/a-jit`), with a
different model of execution:

| Piece | What it was | Reached capabilities? |
|---|---|---|
| Plans | JSON the runtime compiled and ran: `pipe`, `all`, `each`, `take`, time limits | Yes, declared |
| Component contracts | Keys naming a capability, `start: mount \| demand`, `keep: latest \| all \| N`, a default input; read with `useData(key)`, started with `run()` | Yes, declared |
| Programs | Pure glue, `function run(input)` with JSON Schemas, between plan steps | No |
| `dispatch` / `authorize` | The one gate both plans and components went through: grants, input parsed once, approval, labels (`private`, `untrusted`), and one approval for N runs | — |

The agent never controlled execution there: it declared, and the runtime ran.
Its plan eval measured it: on Qwen4 35B A3B, 79% of plans compiled first try
and 94% by the second; 96% of 140 episodes did what was asked.

It was left because the plan language grew an operator at a time (`pipe`,
`all`, `each`, `take`, then a `when` was being measured), and every new access
pattern for invoked values was one more thing to maintain. Programs in
TypeScript give loops, branches and fan-out for free, checked by tsc against
the real zod types.

`dispatch` did not disappear: its parts are `capsFor`, `clear()`, taint and
`invoke` in `@ajit/core`, and every capability call from a program goes through
them. What was lost with it:

- **Components on the same gate.** Views no longer read several sources or
  call actions.
- **The `untrusted` label.** An approval no longer says a change's input may
  come from outside content.
- **Batch approval.** `authorize` cleared N runs on one prompt; open question 2
  is one the old code had answered.
- **Parse, then approve.** What the user approved was exactly what ran; now the
  raw input is shown and parsed afterwards.
- **The attempts eval.** Nothing now measures how many tries a program or view
  takes.

The three risks the slice set out to test are settled: capabilities are called
from QuickJS through a host object; zod is extracted with a text scan; a tsc
check takes about 130 ms.

## Open questions

1. When a policy is tightened, are values the agent already read dropped from
   its context? **decided 2026-12-14:** no, but the runtime keeps what the
   conversation holds, and setting a rule says so and names `/fresh @<agent>`, which
   starts it over.
2. How is a program that makes many mutating calls approved: one prompt per
   call, one per burst, or a recorded list approved before anything runs?
3. Does the MCP host stay?
4. The command set and its syntax.
5. How a view reads more than one source and calls actions, through the same
   gate as programs. **proposed:** it imports and calls capabilities and
   programs as a program does, as its agent, holding what the agent held when
   it wrote the view and what the view has read.
   See
   [Interactive views](#interactive-views-proposed-2026-12-13).
6. Who owns a program's lifecycle. Today the program does (`call`, `values`,
   `sleep` loops) and the runtime only stops it. Declaring sources, with hooks
   in the shape of `useQuery`, was considered on 2026-12-12 and not adopted:
   it would bring back a vocabulary of access patterns to maintain.
   **decided 2026-12-16:** the program keeps its loop within a run; what
   outlives its turn is an attachment, and belongs to the runtime. See
   [Triggers](#triggers-agreed-2026-12-16-not-built).

## Decisions since

Made while building and testing the slice, 2026-12-11.

- **Agents run capabilities directly.** `run_program("caps/<group>/<name>")`
  runs one without a program around it, under the same policy and taint.
  Programs are for live combined views, withheld data that must still be
  combined, and loops. This replaces pipes; they won't be built.
- **Four tools, not three:** `run_program`, `write_program`, `show_view`, `ask`.
  A separate `write_program` gives typecheck errors before anything runs.
- **Every call is checked as it happens.** A program's effect isn't inferred
  from what it imports; `clear()` gates each capability call, and taint
  accumulates per run.
- **tsc, not a language service.** One typecheck takes about 130 ms, so every
  program and every view is checked on save. Views are checked against the real
  output type of what feeds them. (Risk #3 is retired.)
- **Zod is sliced with a text scan,** not the compiler API, and capability stubs
  in the sandbox carry the real schemas so programs reuse them. JSON Schema
  appears in one place only: tool parameters, because function-calling APIs
  require it.
- **Typing without `@`.** A message that isn't a command goes to a small router
  call that picks the agent; follow-ups stay with the agent that answered last,
  and `@agent` always overrides. The router sees the user's words and the
  agents' capability descriptions, never data, so it needs no policy.
- **Agents work in parallel, one queue each.** Approval prompts from several
  agents are answered oldest first.
- **Stable prompts.** An agent's system prompt depends only on its capabilities,
  so a local model server keeps it cached; anything that changes per turn goes
  in a message.
- **Narrow agents over slim listings.** Measured on Qwen4 35B A3B, picking the
  right capability holds at about 90% up to 40 capabilities; the cost of a big
  catalog is tokens and latency. Agents stay scoped to a few groups, and each
  capability is listed with its full zod.
- **Side requests are cheap.** A model call can set reasoning, a token cap and
  temperature; routing uses no reasoning, 128 tokens and temperature 0.

## Decisions, 2026-12-12

### Stay close to what models know

The same reasoning that chose raw zod source over JSON Schema: an abstraction
costs in proportion to how unfamiliar its syntax is, how many decisions a task
needs, and how poor its feedback is. Being domain-specific is not the cost by
itself; the old plan JSON was entirely domain-specific and compiled first try
79% of the time, because its surface was small and its errors were written for
the model.

- **The test for any new abstraction:** does it add a rule to the agent's
  prompt, or remove one? Each rule in "Rules that prevent most type errors" and
  the view instructions marks a place where a-jit works against what models
  were trained on.
- **No operators, no new access patterns for invoked values.** Programs stay
  plain TypeScript in the sandbox. Expressiveness comes from the language, not
  from a-jit vocabulary. When a new need appears, the first answer is a
  familiar library or a normal JavaScript global, not a new primitive.
- **Every change is measured** before it is kept (below).

### Views

- **proposed:** Views get the stack models already write for generated UI:
  React (aliased to `preact/compat` in esbuild and tsc), Tailwind (compiled
  from the view's source when it is built and inlined, since there is no
  network), a chart library, and `lucide-react` icons. Recharts is the
  likelier fit (declarative JSX, common in generated React); Chart.js through
  `react-chartjs-2` is the alternative. The eval decides.
  React is done: views are typechecked against `@types/react` and built with
  `react` aliased to `preact/compat`, which also adds `px` to numeric styles,
  so the prompt's Preact rule went. Measured against plain functions: passed
  48 → 52 of 54, views accepted first try 80% → 87%, every view task 3/3.
- **proposed:** Styling has two layers. A Tailwind theme the user owns
  (colours, font, radius, spacing as `@theme` variables) applies to every view
  without the agent seeing it, so changing it restyles views without
  regenerating them; agents use semantic classes such as `bg-surface`. A
  user-written style prompt ("compact, numbers right-aligned") adds taste. It
  rarely changes, so it goes at the end of the system prompt and stays cached.

### The sandbox

- Programs stay imperative TypeScript, run in QuickJS. See open question 6.
- **proposed:** The sandbox looks like an ordinary JavaScript runtime:
  `setTimeout` and `setInterval` backed by the host's sleep, and polyfills for
  common globals (`URL`, a subset of `Intl`).
- Programs are checked with the standard `strict` tsconfig. `noImplicitAny:
  false` was meant to save turns, but under it `[]` is `never[]`, so the
  prompt's own worked example (`const prices = []`, then `push`) failed its
  typecheck. Measured: attempts refused fell from 52 to 37 and tokens by 19%,
  with no implicit-any refusal at all (see ARCHITECTURE.md, Authoring).
- Capabilities are imported as plain typed functions: a request is `await
  quote({ symbol })`, a stream is `for await (const t of telemetry())`. This
  removes `call`, `values`, their argument quirks and the choice between them,
  while every call still goes through the host gate and the run's abort still
  ends it. Programs are plain exported functions too: `async function` for one
  value, `async function*` for many, with an optional `export const input =
  z.object(…)` to check input at run time. `request()`/`stream()` and
  `call`/`values` still work but are no longer taught. Measured: first-try
  acceptance 44% → 66% (programs 0% → 63%), passed 44 → 48 of 54, and no
  refusal about a-jit's own API was left. A capability's prompt heading still
  says `(request)` or `(stream)`; if models start writing the factories from
  it, label it by how it is called instead (`async function`).
- **proposed:** Runtime errors name the agent's own line (`digest.ts:12`),
  mapped back through an esbuild source map. Today an error is a name and a
  message with no place.
- **proposed:** `console.log` reaches the agent when its policy lets it read
  the run's output, under the same read rule. Print-debugging is the most
  familiar loop there is; today logs reach only the user.
- Python was considered and not taken: it would need Pyodide, and it would lose
  the typecheck against the real zod types, which is what makes programs work.

### Measuring

- An attempts eval for programs and views (`npm run eval:authoring`, in
  `evals/authoring/`), rebuilt from the old plan eval:
  about 20 tasks over the mocked capabilities (one capability shown, a combined
  live view, a dependent fan-out like the digest, withheld data presented
  through a view, "as a chart", "as a table", a follow-up that changes a view).
  A view passes only if it renders without error on the fixture data and shows
  what the task checks for. It reports first-try typecheck rate, attempts to
  compile, the share that ran and did what was asked, tokens and time, by model
  and kind of task, with transcripts.
- Gemini 4 Hydrogen for iteration (cheap and fast); Qwen4 35B A3B locally as
  the canary, at the baseline and after each batch of changes, since a small
  model leans hardest on familiar patterns.
- Changes are tried one at a time against the baseline: the strict tsconfig,
  the React alias, Tailwind and a chart library, plain-function capabilities.

## Proposals, 2026-12-12 (what Invokable opens up)

Discussed while the eval ran; none is built. Each names the decision it needs.

- **Dry runs.** A program runs with its mutating and destructive calls
  recorded instead of made (`effect` says which; swapping `run` while keeping
  the schemas is what the eval fixtures already do), and the user approves the
  recorded list once. This answers open question 2 and brings back batch
  approval and parse-before-approve. The plan is drawn as Mermaid (JavaScript,
  offline in the iframe; PlantUML needs Java) **generated by the runtime from
  the recorded calls**, never written by the agent: an agent's diagram is a
  claim about what will run, the recorded one is what will run. Mermaid the
  agent writes is a fine view library for explaining, not for approving.
- **Views that act.** A script in the iframe can post any message a button
  could, with no click, so a button the agent draws is one the agent can
  press. The view declares its controls (label, capability, input) and the
  host draws them outside the iframe, labelled with the real capability, so
  only a real click on the host's control runs one. It runs as the user,
  through policy; whether its result reaches the agent is the read rule. The same
  move gives forms: a zod input schema becomes a host-drawn form, so an agent
  can ask for typed input instead of asking in prose. This is open question 5.
  **Superseded** for views by [Interactive views](#interactive-views-proposed-2026-12-13):
  a view calls capabilities as its agent instead; host-drawn forms stay an
  option for `ask`.
- **Triggers and wakes.** Replaced by
  [Triggers](#triggers-agreed-2026-12-16-not-built): an event stream with a
  program attached. Waking the agent comes later.
- **Programs as capabilities for other agents.** A saved program already is
  an Invokable, so a frontier agent can build typed APIs a cheaper one calls.
  It runs with the **caller's** grants, never the author's (that would be
  setuid). Checked when it is granted: a program's imports list every
  capability it can touch, so it can be granted only to an agent that already
  has every group it imports.
- **Resources stay plain module code.** Capabilities run in Node, so a pool
  or client in a `_`-prefixed file (skipped by the loader, like
  `caps/_mock.ts`) is shared by every capability that imports it. Resources
  are never Invokables: agents must see `db/query`, never the pool, and a
  handle can't cross into QuickJS anyway. Two small gaps: no release at
  shutdown (a `resource({ acquire, release })` helper, once a capability
  needs a clean close), and `RunOptions` carries only `signal`, so a
  capability can't tell which agent is calling. Adding the caller and its
  home is the useful part of Effect-style requirements (`Invokable<A, E, R>`);
  a scoped dependency tree isn't needed, and those generics would cost agents
  the familiarity plain functions just bought. An optional zod `errors` schema
  is the cheap part of `E`, if programs need to handle known failures.
- **Memory as a capability, not an agent.** `memory/store` and
  `memory/search` are plain calls; restoring context is the runtime fetching
  relevant memories into the prompt, not reasoning a small model does. Native
  rather than MCP because memory launders taint: a note written from sensitive
  data and read by another agent has lost its origin. Each entry keeps the
  taint of the run that wrote it and gives it back when read. Scoped per agent
  by the caller context above. Merging and pruning can be an offline agent on
  a bigger model.
- **Reusing views.** A view is a pure function of its values and reaches no
  agent, so reuse is safe. In order: a compile cache keyed on the source and
  its source's output schema; saved views an agent reuses by name instead of
  writing new TSX (most of what agents write, and most refusals), typechecked
  again if the schema changed, and pinnable by the user with no agent; then a
  component library views import from the home, once saved views show how
  much reuse there is, since each listed component grows the prompt.
- **MCP tools as capability groups**, from their JSON Schema, flagged
  sensitive, mutating and external until labelled; and a-jit's capabilities
  served over MCP. Later.

Each can be measured with the authoring eval: a task that asks for the same
view twice (the second should write nothing), memory tasks across episodes,
a dry run whose recorded list is checked.

## Triggers (agreed 2026-12-16, attaching built that day)

Something happens, and a program runs. No model is involved, so it can stay on
for as long as you like.

> A trigger is any program that gives many. Each value it gives starts a run of the
> program attached to it.

An agent writes the trigger with RxJS, which it already knows: an interval, a match on a
stream, or both. Giving a value means "run now".

```ts
// ~/nas-got-hot.ts: gives a value each time the NAS goes over 40 °C
import { distinctUntilChanged, filter, from, map } from 'rxjs';
import nasTelemetry from 'caps/nas/telemetry';

export default () => from(nasTelemetry()).pipe(
  map(({ tempC }) => tempC > 40),
  distinctUntilChanged(),
  filter(Boolean),
);
```

```ts
// ~/warn-me.ts
import notify from 'caps/a-jit/notify';

export default async () => {
  await notify({ key: 'nas-heat', title: 'The NAS is over 40 °C' });
};
```

```ts
attach({ trigger: 'nas-got-hot', program: 'warn-me' })
attach({ trigger: 'new-mail', program: 'sort-it', keep: 'all' })
```

- **The program gets the value as its input, if it takes one.** The typecheck says whether they fit. One that takes no input fits any trigger.
- **A capability that gives many can be the trigger itself**, when every value matters.
- **A trigger that ends is done**, such as a `timer` that gives once. It is detached.
- **A program that gives many can't be the one attached.** It might never end.

A trigger works as a view does, with no screen: it keeps what the agent held when it was
attached, and starts runs later. See
[Starters](packages/core/src/policy/MODEL.md#starters).

### When to run

| You want | In the trigger |
|---|---|
| Every 5 minutes | `interval(300_000)` |
| At a time, once or then repeating | `timer(new Date(…))`, `timer(new Date(…), period)` |
| When a stream gives something | `from(ticks()).pipe(filter(…))` |
| When something becomes true | `map(…)`, `distinctUntilChanged()`, `filter(Boolean)` |
| Every day at 8am | `daily('08:00')`, from `a-jit` |

All but `daily` work in the sandbox today. It is the one helper to ship, for two reasons:

- **A trigger starts over with the server.** `interval(24 hours)` would count from the start again, and never fire on a server restarted every day. `daily` works out the next time whenever it starts.
- **The sandbox has no `Intl`**, so a program can't tell your time zone or its clock changes.

### Labels

Each run the trigger starts is a run of its own. It starts out holding what the trigger
held when it gave the value, which is on the signal. That includes what the agent held
when attaching. The gate adds what the attached program's author held when writing it, and
the run adds what it reads. Nothing the agent reads afterward counts, as with a view. The
rules are the ones every run follows.

- **A program that loops keeps everything it has read.** Measured 2026-12-16 on an outside service and a private one, polled in one loop: it asked on every pass after the first. Separate runs asked 0 times.
- **So a check that is both private and outside your network belongs in the attached program**, with only the `interval` in the trigger. An operator that started a run from inside the loop wouldn't help: its result would bring its labels back.
- **A change after outside text still asks.** `untrusted` defaults to `external`, so a trigger that reads the network makes every change ask. A capability that gives only numbers should say `untrusted: false`.

### Attaching asks, once

- **It always asks**, since it goes on after the conversation has moved on. The prompt names both programs and the capabilities each can call.
- **Saying yes allows the attachment and nothing else.** Calls inside it follow the agent's rules, which still apply if you change them later.
- **It keeps the versions you approved**, of both programs. Saving either again changes nothing until it is attached again, which asks again. What is kept is the built bundles and their labels, so the programs they import are fixed too.
- **Detaching never asks.** An agent detaches its own, and you can detach any.

### When nobody is there

A call that has to ask is paused until you answer, and the question waits in the
notifications column. You can also grant it ahead of time, when attaching. The rules are in
[the model](packages/core/src/policy/MODEL.md#when-nobody-is-there).

### What was considered and turned down

- **A source paired with one of three things to do** (`run`, `notify`, `wake`), 2026-12-12. A program can already call capabilities, so "what to do" needs no words of its own.
- **Clock capabilities**, `time/every` and `time/at`. RxJS has both.
- **Settings on the trigger**, `check` and `when`, with a program that returns a boolean. RxJS says the same in words the agent knows, and can also tell "is true" from "became true".

### `notify` (built 2026-12-16)

A capability that comes with a-jit, `caps/a-jit/notify`, so it is called, typed and
listed like any other. Every agent has it, whatever its groups.

**Its destination is you; a capability's is anywhere else.** A
notification appears in the app, and you may read anything, so it never asks. Sending
one to a phone goes through someone else's servers, so that is an `external`
capability, and private data asks first.

- **An agent, a program and a view can all call it.** A trigger shouldn't depend on a view, which stops when you close it.
- **It gives nothing back**, not even whether it was shown. Otherwise a program could learn from it.
- **`key` stops repeats.** A poll that finds the same thing every 15 minutes updates one notification instead of adding another.
- **It can't pass for an approval.** Each one names the agent that sent it, is plain text, and sits in its own column.
- **Each agent may show 20 a minute.** Past that you are told and the sender isn't: its programs share the limit, so one could use it up to signal a secret to another.
- **You dismiss them**, one or all. The newest 100 are kept, until the server restarts.

Measured 2026-12-16 on the local model (`qwen4-35b`), three trials a task. Listing it adds
about 200 to 240 tokens to each model call.

| Authoring eval | Before | After |
|---|---|---|
| Ordinary tasks passed | 87/90 | 89/90 |
| Interactive views passed | 17/18 | 18/18 |
| Called `notify` without being asked to | | 0 of 108 |

Asked for a notification (a program, a repeat alert, a view's button), it got 9 of 9 right.

### Limits (proposed)

- **One run at a time** for each attachment, so `interval(1)` can't pile up runs, and at most one call is ever paused.
- **A value that arrives during a run is skipped**, which suits a trigger where only the latest state matters. With `keep: 'all'` it waits its turn instead, for a trigger where each value matters, such as one for each email. At most 20 wait; past that the newest is skipped. The agent chooses, the prompt shows it, and the list of triggers says how many were skipped.
- **A program that keeps failing is paused**, and you are notified. So is one that runs too often, which also stops a program whose change sets off its own trigger.
- **A trigger that fails is opened again**, waiting longer each time.

### Measured, 2026-12-16

| | Result |
|---|---|
| Checking the fit with the typecheck views use | accepted a program that takes part of the output, a zod `input` and no input; refused a wrong field by name |
| One run, plain program | about 3 ms |
| One run, program that imports zod | about 46 ms, 14 of it bundling, which a kept bundle avoids |

A program that calls a capability loads zod too, which takes about 30 ms even from a kept
bundle. At one run every 20 ms the server spent all its time on it, and saving a program
took 4 s in place of 0.2 s. So each run is followed by a 250 ms rest. Loading zod only
where a schema is used would make the runs themselves cheaper.

Coinbase sent about 21 prices a second. Filter a busy stream in the trigger.

Attaching, tried with the local model, three times each:

| Asked for | Result |
|---|---|
| NAS over 40 °C, a quote every 10 minutes, every AAPL trade, a reminder in 20 minutes | 12 of 12 attached. The trades all used `keep: 'all'`, and the quote was always read in the program, not in the interval |
| A question, a live view, one notification | 0 of 9 attached anything |

What offering triggers does to tasks that don't need one, 2026-12-17, the same code both ways, three trials each:

| | Absent | Offered |
|---|---|---|
| Ordinary tasks passed | 86/90 | 88/90 |
| Interactive views passed | 17/18 | 17/18 |
| First program or view accepted | 67/76 | 71/78 |
| Prompt tokens for each model call, ordinary tasks | 3,131 | 3,604 |
| Attached anything | | 0 of 108 |

### What it needs

- `attach` and `detach` for agents, and a command that lists triggers.
- `daily`, from `a-jit`.
- A table of attachments in the `Store`: both bundles, their labels, what the agent held, and the agent. They then last as long as programs do. What would have fired while the server was off is skipped. Since 2026-12-17 the direction is three files for each task, not a table: see [Tasks](#tasks).
- An invoker like `viewInvoker`: the agent's reach and rules, with labels fixed when attached.
- A late reader of a shared stream gets its latest value first (`runs/shared.ts`), so attaching to one already open would fire for something that has already happened.

### Build order

1. `notify`, called by an agent, a program or a view. **Done.**
2. Attaching and detaching, with the prompt, and one run at a time. **Done**, see [triggers](packages/core/src/triggers/README.md).
3. Pausing a call, with its question in the notifications column. **Done**, for 24 hours or until the server restarts.
4. `daily`, and streams to try it on. These answered without a key on 2026-12-16: Coinbase prices (push), USGS earthquakes (poll), Hacker News top stories (push, outside text).
5. The other limits, then keeping attachments across restarts.
6. Grants made ahead. **Done**, see [triggers](packages/core/src/triggers/README.md#allowing-calls-ahead).

The authoring eval can measure step 2: given an intent, does the agent write a
trigger that gives a value exactly when it should, and a program that fits it?

### Open

- Whether pinned views share the column with notifications.
- What to call it in the app: a trigger, or an attachment.

### Waking the agent (wanted, later)

An event could give an agent a turn. It is the one case where the agent reasons
again, so it needs more than the rest:

- What the agent holds at that moment counts, not what it held when attaching.
- The event reaches it through its read rule. If that withholds it, the agent knows only that something fired, and the schema.
- A budget of turns per hour and per day. Past it, events become notifications.
- Nobody may be there, so calls that ask are paused, as above.

A button on a notification could be a stream too: pressing it is an event.

## Interactive views (proposed, 2026-12-13)

Discussed on 2026-12-13 and 2026-12-14. The contract was chosen by an eval
on 2026-12-14 (below), and it was built that day for capabilities: a view
calls them, the page forwards the call, and the gate asks. The rest is under
"Open". It answers open question 5, and replaces the host-drawn controls in
the "Views that act" proposal above.

The goal: an agent can draw interactions, not just displays. A restart
button, a knob that sets a gauge, a form that looks up a quote, a table whose
rows load their headlines when clicked. Before this a view had one feed,
chosen by `show_view`, and called nothing.

### What came before

The earlier system did this with a component contract: a view received
`use(key)` and `dispatch(action)` as props, and `use` gave an async iterable
whose states were `idle`, `loading`, `error` and `ready`. It worked, but it was
vocabulary the agent had to learn, and the evals since have measured what that
costs: every refusal that named a-jit's own API went away when the API was
replaced by something models already know.

### A view calls what a program calls

A view imports capabilities and programs the way a program does, and calls
them the same way: what gives one value or none is an async function, and
what gives many is something to read values from.

```tsx
import { useValue } from 'a-jit';
import valve from 'caps/garden/valve';
import setValve from 'caps/garden/set-valve';
import water from 'caps/garden/water';

export default function Garden({ latest }: ViewProps) {
  const [opening, setOpening, status] = useValue(valve, setValve);
  const [busy, setBusy] = useState(false);
  async function onWater() {
    setBusy(true);
    try { await water({ minutes: 5 }); } finally { setBusy(false); }
  }
  return (
    <div>
      Soil {latest?.moisturePercent}%
      <input type="range" value={opening?.percent ?? 0} disabled={status === 'pending'}
        onChange={(e) => setOpening({ percent: Number(e.target.value) })} />
      <button disabled={busy} onClick={onWater}>Water</button>
    </div>
  );
}
```

- **Inside the iframe each import is a stub** that posts the call to the host.
  The host resolves it through the gate, as it does for a program, and posts
  the values back. The stub has the shape it has in a program: a promise for
  one value or none, an async iterable for many. There is no `.call()` or
  `.values()`: the capability's kind already decides, and a view and a
  program must be able to share a line of code.
- **`useValue(stream, write?)` is the one helper**, shaped like `useState`:
  `[value, setValue, status]`. The value is the stream's latest, `undefined`
  before the first. `setValue(next)` shows the new value at once and calls
  `write(next)`, which is the capability that changes it, or a function that
  calls it. If the write fails or the user declines it, the stream's value
  comes back. `status` is `idle`, `pending` or `error`. Without `write` the
  hook only reads. It opens the stream when the component mounts and closes
  it when the component unmounts.
- **For a button, whether it is safe to press is the view's own state**, as
  with `fetch`. The promise stays pending while the gate asks the user, and
  rejects if they decline or the call fails.
- **Nothing is retried.** A call that changes something could happen twice.
  A failure rejects; the view shows it and the user presses again.
- **Composition is plain React.** A component that reads its own stream is
  self-contained, so a gauge, a knob and a button can each be a small
  component and a view can be made of them.
- **The feed `show_view` gives (`values`, `latest`, `status`) stays, and is
  optional.** A view can be shown over a program, over nothing, or over a
  program with calls of its own beside it.

### What was considered and turned down

- **Only one-shot calls from a view, streams through the feed alone.** Written
  into this section on 2026-12-14 and taken out the same day. It saved the
  host little, since the sandbox already carries streams over the same three
  calls, and it cost self-contained components and added a rule to trip on.
- **A read-only `useValue(stream)` beside plain calls.** Measured: the model
  rarely reached for it, and a declined change was left uncaught in 3 of 5
  views that paired it with a plain call.
- **No hook at all** (a `for await` in a `useEffect`). Measured: it works, at
  about 40% more tokens and four times the refused attempts, mostly from
  typing the state that holds a capability's value.
- **`.values()` and `.call()` on an import.** A second way to say what the
  kind already says, and different from how a program calls the same thing.
- **A `run(name, input)` or `emit(name, input)` prop.** Names are strings the
  typecheck can't see without generated types.
- **The program takes the view's events as an Observable** and gives state
  back, so retry and in-flight state live in the program. It was turned down
  because it puts RxJS and React into one contract, and the one clear result
  of the RxJS comparison is that models keep the two apart. Smaller models
  are not expected to hold that contract reliably.

### Authority: the view is its agent

The host can't tell a real click inside the iframe from a script posting the
same message, so a button the agent draws is one the agent can press. Rather
than fight that with host-drawn controls, the design accepts it:

1. **A view acts as its agent.** A call from a view is resolved by the gate
   with the agent's reach and the agent's rules. Changes ask unless a rule
   allows them; destructive calls always ask; the prompt is the gate's own,
   drawn by the host outside the iframe. A view can do nothing its agent
   couldn't already do with `run_program`.
2. **A view holds what its agent held when it wrote the view, and what it has
   been shown.** The agent can write anything it has read into the view's
   source, so without the first part a view could send out what
   `run_program` would ask about. What the agent reads later can't be in the
   view, and isn't held. A view may show data its agent can't read; that is
   what views are for. The flow rules then apply as they do to programs:
   holding private data, any external call asks; holding outside text, any
   change asks. (Changed 2026-12-15: a view first held only what it had been
   shown, which reopened findings 6 and 9; two scenarios guard it.)
3. **Nothing goes from a view to its agent.** A call's result resolves inside
   the view and stops there. If text could flow from a view to its agent,
   withheld data could be laundered into the agent's context through it. A
   view that wakes its agent ("the user picked this row") is a separate
   proposal, not part of this one.

This gives up something the host-drawn controls had: a guarantee that a
mutating call came from a real click. It keeps what matters, because the
approval prompt is still the gate's, and a destructive call still needs the
user every time. A prompt raised by a view offers no "always": that answer
would let a script in the view press the button from then on.

Forms that ask for typed input in the middle of a turn are a different need:
the agent is waiting for an answer, not drawing an interface. A zod schema
drawn as a form by `ask` still fits there.

### What it needs

- `checkView` typechecks a view against the stubs it imports, with the same
  per-agent `paths` that limit a program to its granted groups.
- The iframe gets a small runtime: the stubs, `useValue`, and the message
  channel (open, next, close, as the sandbox has). The CSP stays
  `default-src 'none'`; `postMessage` needs no network.
- The host keeps, per shown view, what it holds and what it has open, and
  closes all of it when the view closes or is replaced.
- The page draws approvals raised by a view like any other, naming the agent
  and the view.

Built as: the frame posts `call-open` and `call-close`; the page forwards
them to `POST /view-call`; the terminal opens the call through the function
`show_view` gave it, sends back `view-call-value`, `view-call-end` and
`view-call-error` events, and holds at most 16 calls open per view. The
principal is made in `agents/src/agent.ts` (`viewInvoker`).

### Open

- **One view, one sandbox, one taint.** A composed view that shows private
  data and also calls something `external` asks on every such call. Two
  views side by side each hold only their own. Whether that is enough
  depends on the pinned layout, which is not designed yet.
- **What `useValue` does when its stream fails.** Today it keeps the last
  value and says nothing.
- **A stream that takes input** can't be given to `useValue` yet; such a
  stream is the view's feed, or sits in a program.
- **A view calls capabilities only**, not programs, and still needs its one
  feed. Both were left out of what was measured.
- **A view whose values have ended is not shown again after a reload**, as
  before, so its buttons go with it. A view that is still shown keeps
  answering calls until it is stopped.
- **A matching hook for calls with no value to bind** (`mutate`, `isPending`,
  `error`, as TanStack Query names them), if the `busy` boilerplate costs
  small models.
- **Saving, recalling and pinning views** are their own discussion.

### Measured, 2026-12-14

Six tasks in the authoring eval (`--calls`), five trials each, on the local
model (`qwen4-35b`), over a `garden` group of fixtures. Each view is rendered
in headless Chrome and used: a button clicked twice in quick succession, a row
clicked, a slider moved, and the same slider moved with the user declining
the change. Three prompts were compared, differing only in what a view is
told it has:

| | No hook | Read-only hook | `useValue(stream, write)` |
|---|---|---|---|
| Passed | 28/30 | 29/30 | 30/30 |
| First view accepted on the first try | 90% | 93% | 87% |
| Attempts refused | 14 of 57 | 3 of 40 | 5 of 39 |
| Tokens per episode | 11.8k | 8.4k | 8.7k |

- The pass rates can't be told apart at this size. Refusals and tokens can.
- The two-way form was used as meant: `useValue(valve, write)` in 9 of 10
  slider episodes, with no refusal from misusing it, and no declined change
  left on screen or uncaught.
- For two live readings the model wrote a program that combines them in 14
  of 15 episodes, whatever it was given. It never looped over a stream in a
  view, so the leak a hook was meant to prevent did not appear.
- Before the prompt said otherwise, one view put its own `confirm()` in
  front of a restart. The app's frame has no modals, so that button would
  have done nothing. The prompt now says a change already asks, and the eval
  counts dialogs: none in 90 episodes.
- Every variant tried to import `zod` in a view a few times, to name a
  capability's type. The prompt now names a global `ValueOf<typeof x>`.
- Not shown: that a button is disabled while pending without being told
  (the prompt's example does it); anything about a smaller model; a stream
  and an action whose shapes differ (the fixture's are the same).

Not measured yet: withheld data shown in a view that then calls an
`external` capability, which must ask.

## Media handles (proposed, 2026-12-15)

Discussed on 2026-12-15; nothing here is built or settled.

A view can show a camera today by drawing one JPEG per value, as a `data:` URL in an
`<img>`. That is enough for a security feed. It isn't enough for real playback: there
is no sound or seeking, and every frame goes through the program's sandbox, JSON and
the event stream.

Letting views load media by URL would break their isolation, because a URL carries
data out as well as in: `https://allowed.example/x.mp4?d=184000`. So there is no list
of allowed sites. A view may load from one place, a-jit itself.

### A handle instead of the bytes

A capability returns a handle. a-jit keeps the real source, and the view gets a
random link that only it was given:

```ts
// The capability, written by a developer.
output: z.object({ video: media('video/mp4') }),

// The view, written by the agent.
<video src={latest.video} controls />
```

The browser streams straight from a-jit. The view's page rules add
`media-src <a-jit>/media/` and nothing else. The agent learns nothing new: it gets a
link and puts it in a tag.

It has the lifecycle of any other stream, and moves its data differently:

| | Ordinary stream | Media |
|---|---|---|
| Data travels as | JSON, through the program | bytes, from the endpoint |
| Opens when | something subscribes | the `<video>` starts loading |
| Shared between viewers | yes | yes, for live sources |
| Closes when | the last reader leaves | the last viewer leaves, or the view closes |

- **Making one opens nothing.** If nobody watches, no camera turns on.
- **It belongs to the view, not the run that made it.** A program that returns a handle finishes at once, and the video has to outlive it.
- **It holds an id, a format, and whether it is live.** Nothing else.

### Controls are composed, not built in

The runtime hands over the stream. The agent builds the controls, from whatever each
one acts on:

| To | Acts on | Comes from |
|---|---|---|
| play, pause, jump around in a clip | the user's screen | the view's code, driving the `<video>` |
| record, pan the camera | the camera | a capability, such as `camera/move` |
| find a moment in old footage | stored recordings | a capability that takes a time range and returns a handle |

"Show me every time someone was in the backyard" is then a detections capability, a
recordings capability, and a timeline the agent draws. The model never sees the
footage.

### Authority

- The call that returns a handle goes through the gate, so the view holds that capability's labels.
- Panning is a change, so it asks, and the view follows any rule the user gave its agent.
- A local camera has to be marked `external: false`. Otherwise its video counts as outside text, and every change after it asks, whatever the user allowed.

### Checked in Chrome, 2026-12-15

One 4-second 1080p WebM clip, generated for the test, in a frame with a view's sandbox
and the page rule above:

| The view tried to | Result |
|---|---|
| play the clip through its link | played, 0 of 49 frames dropped |
| read the picture's pixels | blocked |
| load another path on the same server | blocked |
| load media or an image from another server | blocked, and no request was sent |

Not checked: pausing and seeking, a real camera, sound, long media, or another browser.

### Open

- **An outside source sees when the user plays and seeks.** That is a small way out for a view holding private data, and the gate only judges the call that made the handle.
- **Most security cameras speak RTSP**, which browsers can't play. The capability would have to repackage it, with `ffmpeg` for instance.
- **Programs can pass a handle on, not change the video.** Cropping or detecting is a capability's job.
- **Handles for ordinary streams.** A program that only passes a fast stream along could hand over a handle and skip the sandbox. Not until something is slow enough to need it.

## Programs are Observables (decided, 2026-12-13)

Programs are taught as functions returning an RxJS Observable, and the sandbox
lets them import `rxjs`. The generators style the comparison below measured
was removed in phase 4 of the simplification: one way to write a program, and
an `async function*` still runs.

Measured with the authoring eval, 30 tasks × 3, on the local model, after the
fixes below:

| | Generators | RxJS |
|---|---|---|
| Passed | 87/90 | 88/90 |
| First program or view accepted | 95% | 96% |
| Tokens and time per episode | 8.6k, 9.8 s | 9.0k, 9.9 s |

- No failure came from the style. The model used `combineLatest`, `scan`,
  `reduce` and `toArray` without being shown them, and imported only `rxjs`
  and `rxjs/operators`.
- The worry was that Observables in programs would bleed into React views.
  None did: no `subscribe` in programs or views, no RxJS in views, no hooks in
  programs.
- Three runtime gaps showed up first, and each was fixed rather than taught
  around: views of RxJS programs were typed as `Observable<…>`; an Observable
  exported as it is did not run; and a reduced stream (take five, average)
  timed out, because a stream was sampled from its start rather than from its
  first value.
- Cost: the sandbox bundle grows by about 37 KB, and the first value takes
  about 5 ms longer.
- Why it matters beyond the tie: host and sandbox now share one model of a
  run, and a projection becomes `pipe(map(...))` on a shared run.

## Projections (decided, 2026-12-14)

A capability can name narrower views of its output. Each has its own
`output` schema and a `transform`, and may set `sensitive`.

- **On the host, over the shared run.** Opening `<cap>#<projection>` is
  `pipe(map(transform))` on the capability's shared run, each value parsed
  against the projection's `output`. Readers of the capability and of its
  projections share one run.
- **Taint is the projection's.** The run records `<cap>#<projection>`, and is
  sensitive only if the projection is. One that doesn't say inherits the
  capability's flag, so the default stays safe.
- **The projection is the opt-in, for every input.** Writing one opens the
  data to the agent's interpretation, not only to presentation for the user.
  On a capability that takes input, the agent chooses it, so a declassified
  view can be asked one question after another (finding 3: a count over a
  mail search). The runtime adds no second flag for this: the developer's
  decision covers every input, and the docs say so. (Decided 2026-12-14,
  after trying a `safeForAnyInput` reason, which only restated the opt-in;
  the scenarios show it as an accepted risk.)
- **Errors are hidden where it declassifies.** When the capability is
  sensitive and the projection is not, an error from the run or the transform
  could carry private values: the agent gets a generic error and the user's
  log the real one.
- **Programs import them by name.** `import { total } from 'caps/nas/shares'`.
  The typecheck's stubs declare each as `ProjectionFn<typeof cap, 'total'>`:
  the capability's input and kind, the projection's output. Names must be
  identifiers, not `default`; the loader refuses a capability otherwise.
- **The catalog lists them** under their capability, marked readable,
  sensitive, or not readable by this agent; a `deny` agent is told it can't
  read the raw capability and pointed to `show_view` or a projection.

**A withheld run names what may be read instead.** When a run is withheld,
the agent is told which projections of the capabilities it imports it may
read, as import lines. They come from the program's source and the programs
it imports, never from what the run touched, so the result is the same
however the run went (finding 2). (Decided 2026-12-14, replacing a refusal
at build time under `readSensitive: deny`, which threaded policy through
bundling and depended on who would read the run: finding 8.)

Not done: running a projection directly with `run_program`.

### Offering declassify

What it does to the 14 tasks whose agent has private data, 2026-12-17, three trials each, triggers offered throughout:

| | Absent | Offered to all | Offered where reading asks |
|---|---|---|---|
| Passed | 41/42 | 41/42 | 42/42 |
| First program or view accepted | 35/39 | 37/39 | 35/39 |
| Prompt tokens for each model call | 3,513 | 4,016 | 3,960 |
| Used it | | 3, all where reading is denied | 0 |

- **Offered where reading is denied, one task of three tried it first in every trial**, and one program written for it was then reused in a view, where it failed. So an agent is told of it only when it has a private capability it must ask about.
- **The example must import the capability plainly.** With `import type`, agents copied that into ordinary programs: over all tasks, the first one was accepted 47 times in 59, against 55 in 60.
- **Asked directly** (does my salary pass 100k, is a share over 1 TB), the local model used it properly 4 times in 4, and where a developer's projection would do, it used that instead.

## A real tree (direction, 2026-12-17)

Discussed on 2026-12-17; nothing here is built. Decided that day:

- A real file tree is how programs, agent memory and tasks are kept, and the app builds its abstractions on it.
- A task is an attached program that keeps its own labels and starts again if the process exits.
- After a restart, a task stays quiet about what it already reported.
- Node stays. Sandboxed code moves to a worker.

Everything else in this section is **proposed**: the layout, the file formats, and the rules that make it safe. It replaces "ephemeral now, persistent later" in [The filesystem](#the-filesystem), and the table of attachments that [Triggers](#triggers-agreed-2026-12-16-attaching-built-that-day) asks for.

The repo so far is a scratchpad for finding the shape of the problem. This section is the first written from the ground up, so it may disagree with what is built.

### The tree

```
<a-jit home>/
  caps/<group>/<name>.ts          capabilities, written by the developer
  home/<agent>/
    <program>.ts                  programs
    views/<name>.tsx              views it saved
    memory/<note>.md              what it chose to remember
    tasks/<name>.task             what it asked to keep going
    .labels                       written by the runtime: path, content hash, labels
  etc/<agent>/
    groups                        what it reaches
    rules                         everything you told it, in order
    grants/<task>                 your yes to one task
  var/<agent>/conversation.jsonl
  var/<agent>/tasks/<name>.state
  var/questions/  var/notifications/  var/log
  run/                            what is live now; not kept
  cache/                          typecheck working files and bundles
```

- **`caps/` and the homes are real files today.** The rest is in the `Store` or in memory.
- **Authority is kept apart from the homes.** An agent can't write a file except through `write_program`, so this isn't to stop it. It means a home can be copied, committed or restored without carrying any rule or grant with it.
- **`cache/` takes the working files** that checks leave in the home today (`x.kind.ts`, `view.x.tsx`, `fit.*.ts`).
- **Private data sits in plain files.** `var/` and `memory/` need the owner-only mode the SQLite file has now.
- **File modes don't separate agents.** Everything runs in one process, so the gate still does that. Modes only keep other people and programs out of the tree.

### A file is a holder

> A file carries labels, like everything else that holds data.

Three tables in the `Store` each keep "the labels of something saved": `authored`, `contexts` and `programs`. With files they are one thing.

```ts
type Entry = { path: string; hash: string; labels: Labels };

interface Tree {
  read(path: string): { content: string; labels: Labels };    // no entry for this path: unknown, so both labels
  write(path: string, content: string, labels: Labels): void; // always allowed, and keeps what its writer held
  watch(onChange: (path: string) => void): void;              // an edit made outside is seen, not trusted
}
```

- **Writing is always allowed and keeps the writer's labels**, as a saved program does today.
- **Reading a file into a conversation is a hand-over** with the file's labels, so the agent's read rule applies. A memory note then gives back the labels of the run that wrote it, which is what "Memory as a capability" above asked for.
- **It closes the stored-data gap for a-jit's own storage.** A capability that stores data itself still gives it back with only its developer's labels.
- **Labels are kept in a manifest, by content hash.** Extended attributes would be the Unix way, but `git`, `cp` and most editors drop them.
- **A file you edit keeps its path's last labels.** You hold none, so you can't add any. `/trust <path>` would say you vouch that it is clean. That is a fifth way to take a label off, so if adopted it belongs in [the model](packages/core/src/policy/MODEL.md#four-laws)'s laws.

### What each abstraction becomes

| | Reads | Instead of |
|---|---|---|
| Programs | `home/<agent>/*.ts` and `.labels` | the files, plus two tables |
| Memory | `home/<agent>/memory/` | nothing yet |
| Tasks | `home/<agent>/tasks/`, `etc/<agent>/grants/`, `var/<agent>/tasks/` | `Triggers`, which lasts as long as the process |
| Rules | `etc/<agent>/rules` | a policy, a table of rules for single capabilities, and a table of declassifications |
| Agents | the folders under `etc/` | a table and a registry kept in step with it |
| Conversations | `var/<agent>/conversation.jsonl`, with its labels in the manifest | two tables |

How an agent writes and reads its memory isn't designed: a built-in capability or a tool, and what it is told of it.

### The rules file

```
# etc/finance/rules
allow read
ask   read sensitive
ask   change
ask   send
allow read caps/nas/shares#total
allow read caps/secret/salary#~band  version 3f9a…  input {}
```

- **The last line that matches wins.** `/deny @finance read sensitive` adds a line that beats every earlier `allow read caps/…`. Nothing is deleted, and the file is its own history.
- **No cascade is kept anywhere.** Today setting an agent's rule has to clear the rules for single capabilities and the declassifications it replaces, and the shell does that. Here `ruleFor` is a pure function of the file's text.
- **`/allow`, `/ask`, `/deny` and an "always" answer each add a line.** `/reset` adds one too.
- **A file that doesn't parse fails closed.** That agent asks about everything until it does, and you are told.
- **Floors stay in the gate**, whatever the file says: a destructive change asks, and sending private data out asks at least.

### Tasks

A task is three files, one for each writer.

```ts
// home/<agent>/tasks/<name>.task: written when the agent attaches, never edited after
type TaskUnit = {
  agent: string;
  trigger: KeptSource;
  program: KeptSource;
  input?: unknown;
  keep: 'none' | 'all';
  holds: Labels;      // what the agent held when attaching
  version: string;    // a hash of both sources, all they import, and the schemas of every capability they call
};
type KeptSource =
  | { kind: 'capability'; name: string }
  | { kind: 'program'; name: string; sources: Record<string, string>; labels: Labels };

// etc/<agent>/grants/<name>: written only by your yes
type TaskApproval = { version: string; grants: readonly Grant[]; approvedAt: number };

// var/<agent>/tasks/<name>.state: rewritten as it runs
type TaskState = {
  runs: number;
  skipped: number;
  going?: { startedAt: number };  // still there at start: a run was interrupted
  lastGave?: string;              // a hash of the last value the trigger gave
  due?: Record<string, number>;   // for the clock helpers: after, every, daily
};
```

The unit keeps the source as you approved it. Bundles are built from it into `cache/`.

**At start:**

1. Each unit is matched to its approval. With another version, or none, it is stale: it doesn't start, and attaching again asks again. The schemas are in the version, so a capability that changed while a-jit was off is caught.
2. Its invoker is made again: the agent's reach and rules as they are now, `holds` from the unit, the grants from the approval.
3. What was lost is reported from the state file, and the trigger is opened.

**A task starts again; it doesn't continue.** A sandbox's state can't be saved.

| | After a restart |
|---|---|
| The task, what it holds, its grants | come back |
| The agent's rules | apply as they are now, as today |
| What the trigger had read | starts over |
| The trigger's own memory (`distinctUntilChanged`, `scan`) | starts over |
| A run that was going | reported to you, not replayed: a change could happen twice |
| Values waiting their turn (`keep: 'all'`) | dropped, and counted |
| A question waiting for you | gone with its run; a note says so |
| `interval` and `timer` | count from the restart, unless written with a helper whose due time the state file keeps |

Losing what the trigger had read is sound. The data is gone with the sandbox, and it picks the labels up again as it reads again. `/fresh` is safe for the same reason: memory and labels go together.

**A restart stays quiet** (decided 2026-12-17). The first value a trigger gives after a restart is dropped if its hash is `lastGave`.

- **Whatever `keep` says.** With `keep: 'all'` each value is a thing of its own, such as an email, so two equal ones in a row are the same thing seen twice.
- **It covers a trigger that joins a stream already open** too, which gets that stream's latest value first (listed under "What it needs" in Triggers).
- **Only the first value is compared.** After it, the trigger's own operators decide.
- **Quiet about a gap as well.** If the NAS cooled and got hot again while a-jit was off, you aren't told twice. Nothing told you it had cooled.
- **A plain `interval` counts from 0 again**, so one that had fired exactly once loses its first tick. The clock helpers don't.

### Commands over the tree

The first character still says what a line is, and `@<agent>` is still the agent's name everywhere.

| Today | Becomes |
|---|---|
| `/ls`, `/cat` on capabilities and programs | `/ls [-l]`, `/cat` on any path |
| `/agents` | `/ls -l @` |
| `/views`, `/triggers` | `/ps`, which is `/ls -l run` |
| `/stop`, `/detach` | `/kill <id>` |
| `/run @<agent>/<program>` | `/run <path>`, a capability too |
| `/allow`, `/ask`, `/deny`, `/reset`, `/new`, `/fresh` | as they are |
| | `/rm @<agent>`, and a way to change its groups |

What it should show that nothing shows today:

- **What each holder holds**: a conversation, a view, a task. It is behind every question you are asked, and prints only after a rule is set.
- **Which sources a send or a change question is about.** The read question names them; the other two say only "private data" and "outside text".
- **A program's state, and what it was written from**, which is what makes it ask after `/fresh`.

No mode bits and no `chmod`: three actions with three answers don't fit `rwx`. And permissions say who may open a file, while most of a-jit's rules are about what may happen after reading one, so labels are shown as their own column.

### What it costs

- **Labels have to survive tools that don't know them**, which is why the manifest is by content hash.
- **No change covers several files at once.** One record to a file, written by rename, does what the `Store` does today.
- **Edits made outside have to be watched and checked**, the rules file above all.

### Pinned

A reviewer that approves for you: a model with no context and no tools, given your instruction for one capability and what the runtime knows of the call. It answers "approve" or "ask me", for one call, and never for a destructive one. The bound that would make it safe is that it can never do more than a grant made ahead could, so it is only ever stricter than one. Put aside on 2026-12-17; the [model](packages/core/src/policy/MODEL.md) pins the same reviewer.

### To decide

- **Whether a waiting question outlives its run.** The only way seen so far is to keep your yes as a one-time approval of that exact call, by capability and input hash, for the next run that makes it. That approves a call in another run than the one that asked. Left out for now.
- **`/trust`**, and whether a changed file should keep its path's last labels or count as unknown.
- **Whether `rules` is edited by hand or only through commands.** By hand fits a real tree; commands can't write a line that doesn't parse.

## Companion mode (direction, 2026-12-18)

Discussed on 2026-12-18. Built that day: `AgentApi` from step 1 of [Order](#order), in `packages/runtime`, and step 2, in `packages/mcp`, as far as tests with an MCP client go. Nothing else here is. Decided that day:

- a-jit is built for external models first. A frontier harness connects over MCP, and its agent gets what a-jit's own agents have: capabilities, programs, views, tasks and notifications.
- The runtime becomes a daemon, and that comes before [media handles](#media-handles-proposed-2026-12-15). It runs on your machine, where the capabilities live.
- Claude Desktop is the first harness.
- An agent has one holder of labels, kept by its name. There are no sessions.
- Chat on the page goes. A local model is something a capability calls, not something you talk to.
- An agent may draft a capability. Installing one takes your yes.

Everything else in this section is **proposed**: the layers, the types, what the page keeps, the stack and the order. It may be built in a new repository, which was raised and not decided; [What is kept](#what-is-kept-and-what-goes) says what would come across.

It replaces three things written earlier: "Running on a machine that is always on" under [Later](#later), open question 3 ("Does the MCP host stay?"), and the README's lead that a-jit is for a small local model first. [Waking the agent](#waking-the-agent-wanted-later) no longer has an agent to wake; see [What is lost](#what-is-lost).

### Why

The runtime knows the most about any call: who is making it, what they hold, what may run, and where a result may go. Today part of that sits outside it.

- **The agent's tools are already a list of operations.** `runTool` in `packages/agents/src/agent.ts` switches over `write_program`, `run_program`, `show_view`, `declassify`, `ask`, `attach` and `detach`. Only the model loop around it is the agent.
- **The app already runs without a transport.** `createApp` in `apps/server/src/app.ts` wires everything with no HTTP, and the scenarios drive it that way.
- **Some of the runtime's duties live in the agent's package**: `viewInvoker`, the time limits for a run, compiling a view, the capability listing, and the wording that makes every withheld run look the same.
- **`Terminal` holds the runtime's state in the page's shape**: open prompts, waiting questions, notifications and live views.

What a harness gets from a-jit that a plain MCP server doesn't give it:

- **Composition that stays out of the model's context.** A program joins five capabilities and returns one answer. The values in between cost no tokens and never reach the provider.
- **Work on data the model can't read.** Everything a frontier model reads leaves your machine, so the read rule matters more here than with a local model. Projections and `declassify` become the usual way through.
- **A screen, a scheduler and notifications.** A chat can't keep a live view open, or run something after you close it.
- **One policy, whichever harness connects.**

> Disconnect the model. Which of yesterday's programs, views and tasks still work?

Today only `/run` on a saved program would. That is the test for each step in [Order](#order).

### What stops being true

- **An external agent isn't contained.** A capability is the only way out for a-jit's own loop, which is what makes "private data in: calls outside ask" hold for a conversation. A harness may have a shell, a browser or other servers. So for what such an agent has read, that rule is advice.
- **Runs, views and tasks are still contained.** A program in QuickJS, a view in its frame and an attached program reach nothing but capabilities, so every rule holds for them as before. They are also what keeps working once the harness is closed.
- **The read rule, reach and approvals hold in full.** What an agent is never given, it can't send anywhere.
- **Its labels only grow.** The runtime can't see a harness's context, and can't take its word that it started fresh. A new connection under the same name holds what the last one held. `/fresh` is then your claim, not the runtime's knowledge.
- **It holds outside text from the start**, since it may have read anything. So every change it starts asks.
- **Approvals never travel the agent's channel.** A question sent over MCP would be drawn and answered by the agent's own host. Questions go to your surfaces only, and the agent's call stays open or says it is waiting.
- **A harness with a shell, running as you, is outside every guarantee.** It can read `.env`, the store and `caps/`, and it can answer its own prompts: `checkRequest` in `http.ts` stops other web pages, not local programs. Accepted for now, as "run it on a machine you trust" is, and to be written as a scenario. The agent's endpoint and yours stay separate, so that a separate user, a container or a shared capability server is a change in how it is run.
- **It can't be woken.** MCP calls start from the client.

A conversation still gets a run whole ([the model](packages/core/src/policy/MODEL.md#what-must-stay-true), rule 3). Streaming is for views and your surfaces, not for an agent's context.

### Layers

```
clients     the page · a CLI · a harness, through MCP
bindings    HTTP and SSE, for you        MCP, for an agent
api         RootApi                      AgentApi
kept        revisions · saved views · tasks · questions · run records · the journal
runs        Gate · Invoker · Invokable · Signal · Receiver          as built
policy      Labels · Rule · Principal · Grant · Declassification    as built
capability  request · stream · action, with their labels            as built
```

**Policy** gains one thing: how far an agent is contained. It replaces `ModelLocation`.

```ts
type Containment =
  /** A loop of a-jit's own: a capability is its only way out. */
  | { kind: 'contained'; model: 'local' | 'external' }
  /** A harness: what it reads can go anywhere, and it may have read anything. */
  | { kind: 'open' };

type AgentRecord = { name: string; groups: string[]; policy: Policy; containment: Containment };
```

Every agent is `open` at first. `contained` stays in the type for the loop the evals use, and for a local agent if one comes back.

As built on 2026-12-18, `contained` has no `model` yet: where a contained agent's model runs is still one setting for all of them (`Agents.model`). A record with no `containment` is contained, so what was kept before still loads. Both kinds live side by side, and the page's own loop is refused for an open agent.

**Runs** stay as they are, and each gains a record.

```ts
type RunRecord = {
  id: string;
  /** What started it, so a chain of runs shares one budget. */
  parent: string | undefined;
  starter: { kind: 'user' } | { kind: 'conversation' | 'view' | 'task'; agent: string };
  target: { kind: 'capability'; name: string } | { kind: 'program'; revision: string };
  startedWith: Labels;
  read: Labels;
  status: 'running' | 'waiting' | 'complete' | 'failed' | 'timed-out' | 'stopped' | 'interrupted';
  /** A change that a restart cut off is reported as unknown, and never made again. */
  effects: { capability: string; outcome: 'done' | 'unknown' }[];
};
```

`parent` is what the model's first open question asks for: a run keeps the chain of what started it.

**What is kept** outlives the conversation and a restart.

```ts
/** One for `Kept`, `Declassification.version` and the `version` of a task. */
type Revision = {
  /** A hash of the sources, all they import, and the schemas of every capability they call. */
  id: string;
  agent: string;
  name: string;
  kind: 'program' | 'view';
  sources: Record<string, string>;
  capabilities: string[];
  /** What its author held when writing it. */
  labels: Labels;
};

type TaskSource = { kind: 'capability'; name: string } | { kind: 'program'; revision: string };

type Task = {
  id: string;
  agent: string;
  trigger: TaskSource;
  program: TaskSource;
  input?: unknown;
  keep: 'none' | 'all';
  /** What the agent held when attaching. */
  holds: Labels;
  /** Your yes, for these revisions and no others. */
  approval: { grants: readonly Grant[]; approvedAt: number };
};

/** One for `ask` and `askLater`: every question waits, and a surface decides how to show it. */
type Question = {
  id: string;
  /** Written by the runtime, as today. */
  approval: Approval;
  run: string;
  accepts: 'key-or-click' | 'spoken-too';
  askedAt: number;
  until: number;
};

/** A `PageEvent` with a number. The journal has a limit, and any client replays it from any point. */
type JournalEvent = { seq: number; at: number } & PageEvent;
```

- **A name points at a revision.** Saving a program makes a new one, and what was approved keeps pointing at the old.
- **Whether you are there is the surface's business.** `ask` against `askLater` puts it in the call. Here an invoker's `escalate` picks how long to wait, and nothing else.
- **`Task` is the [three files of a task](#tasks) as one type.** How it is stored is [to decide](#to-decide-1).

**The two APIs.**

```ts
/** What an agent may ask. Its credential names the agent, and no argument can. */
interface AgentApi {
  // Built, in packages/runtime/src/agent-api.ts.
  run(target: string, input?: unknown): Promise<Delivery | Refused>;
  writeProgram(name: string, source: string): Promise<CheckResult | Refused>;
  showView(view: { program: string; input?: unknown; title?: string; source: string }): Promise<Shown | Refused>;
  declassify(request: DeclassifyRequest): Promise<Declassified>;
  attach(request: AttachRequest): Promise<AttachResult | Refused>;
  detach(id?: string): Detached | Refused;
  // To come.
  capabilities(): CapabilityListing[];
  draftCapability(group: string, name: string, source: string): Promise<CheckResult | Refused>;
}

/** An operation that wasn't tried, or went wrong before it gave anything. */
type Refused = { kind: 'refused'; reason: string };

/** What you may ask, from the page or a CLI. Approvals travel only here. */
interface RootApi {
  events(after?: number): Observable<JournalEvent>;
  answer(question: string, choice: string, channel: 'typed' | 'spoken'): boolean;
  command(line: string): Promise<void>;
  viewCall(call: ViewCallBody): boolean;
  place(view: string, slot: string | undefined): void;
  dismiss(notifications: readonly string[]): void;
  /** The step that takes your yes: a draft becomes a capability. */
  install(draft: { agent: string; group: string; name: string }): Promise<CheckResult>;
}

/** A binding turns a credential into one of these. Nothing a caller sends can. */
type Caller = { kind: 'root' } | { kind: 'agent'; name: string };
```

- **MCP is one binding of `AgentApi`.** The scenarios and the evals call it directly.
- **Tool names and shapes stay as the evals tuned them.** `ask` goes: a harness has its own way to ask you.
- **`Delivery` and its wording move into the runtime**, so a withheld run looks the same whatever calls it.

### Layout

Agreed on 2026-12-18 as what to start from. `=` is as built, `~` moved or changed, `+` new. Of what is marked `~` or `+`, these exist: `policy/containment.ts`, `runtime/listing.ts` and `mcp/`. The MCP endpoint is in `apps/server` for now (`harnesses.ts`), and `runtime/guide.ts` was added: what both bindings tell an agent about programs and views.

```
packages/
  core/                       = the kernel: no HTTP, no page, no model
    src/
      capability/             = define, catalogue, invoke, zod-source, target, built-ins
        provider.ts           + where a capability runs: in process, a child, or an MCP server
      policy/                 = decide, rule, labels, grants, declassify, principal
        containment.ts        + replaces ModelLocation
      programs/               = typecheck, bundle, imports, hints, kind, view-check
        revisions.ts          + one revision for each save, never changed
        sandbox/              ~ QuickJS, in a worker
      runs/                   = gate, invoker, run, signal, receiver, the sinks
        record.ts             + the id, parent, status and effects of each run
        user.ts               ~ was ui.ts: ask and askLater become one
      tasks/                  ~ was triggers/, kept across restarts
      agents/                 ~ agents, rules, declassifications
        holder.ts             ~ was conversation.ts, without the messages
      store/                  ~ store.ts and sqlite-store.ts, with the new tables

  runtime/                    what is kept, and the two APIs
    src/
      runtime.ts              = createRuntime
      agent-api.ts            = the operations behind an agent's tools
      tools.ts                = the operations as tools, and how each result is worded
      view-compile.ts         = builds a view into a sandboxed frame
      root-api.ts             ~ from apps/server/src/commands.ts, without messages to agents
      listing.ts              ~ from packages/agents/src/prompt.ts: what an agent is told of its capabilities
      journal.ts              ~ ┐
      questions.ts            ~ │ the four jobs Terminal does today
      notifications.ts        ~ │
      views.ts                ~ ┘ live views, their calls, saved views and slots
      render-check.ts         ~ from evals/authoring/render.ts, on made-up values
    test/scenarios/           ~ from apps/server/test/scenarios, calling AgentApi

  protocol/                   ~ zod for both wires: journal events, your requests, tool inputs
  mcp/                        + AgentApi as MCP tools, and the stdio program a harness starts

apps/
  daemon/                     ~ was apps/server: main, your HTTP and SSE, the MCP endpoint, credentials
  web/                        ~ views and slots, questions, notifications, the log; no chat, no speech

evals/
  authoring/                  = tasks, checks and fixtures
    driver.ts                 ~ packages/agents, cut down to a model loop for tests
  caps/                       = capabilities on fixed data

caps/<group>/<name>.ts        = yours
drafts/<agent>/<group>/…      + what an agent drafted; never loaded
home/<agent>/<name>.ts        = programs, as files
home/<agent>/views/<name>.tsx + saved views
```

`core` and `runtime` are two packages so that `core` comes across as it is, with its tests. `runtime` is where state takes the shape clients see.

The types [Layers](#layers) doesn't give:

```ts
/**
 * What the runtime needs to know of a capability, wherever it runs. Today
 * CatalogueEntry holds the zod objects and `run` themselves, so it can't cross a process.
 */
type CapabilityInfo = {
  /** "<group>/<name>" */
  name: string;
  group: string;
  description: string;
  gives: 'one' | 'many' | 'none';
  effect: 'none' | 'mutating' | 'destructive';
  sensitive: boolean;
  external: boolean;
  untrusted: boolean;
  approval: 'policy' | 'always';
  /** As zod source, which is what agents read and programs are typed by. */
  schemas: { input?: string; output?: string };
  projections: Record<string, { description: string; output: string; sensitive: boolean }>;
  /** Whose word the labels are. Until you label a wrapped tool, it counts as private, changing and outside. */
  labelledBy: 'its-author' | 'you' | 'nobody';
};

/** In process as today, a child process, or an MCP server wrapped as a group. */
interface Provider {
  readonly name: string;
  catalogue(): Promise<CapabilityInfo[]>;
  /** The input and every value are checked against the schemas on the provider's side. */
  invoke(target: string, input: unknown, signal: AbortSignal): AsyncIterable<unknown>;
  close(): Promise<void>;
}

/** What an agent reads of one capability: how to call it, and what your rules let it do. */
type CapabilityListing = CapabilityInfo & { usage: string; notes: string[] };

/** `Conversation` without the messages. For an open agent it starts with outside text, and only grows. */
interface Holder extends Invoker {
  receive(labels: Labels): void;
  /** Your claim that it remembers nothing. */
  startFresh(): void;
}

/** `GateUi`, with one way to ask. An invoker's `escalate` picks `until`. */
interface UserPort {
  ask(approval: Approval, about: { run: string; until: number; accepts: 'key-or-click' | 'spoken-too' }, signal?: AbortSignal): Promise<string>;
  show(title: string, value: unknown, readBy?: string): void;
  say(text: string): void;
  log(who: string, text: string, detail?: string): void;
  notify(sender: string, notification: Notification): void;
}

type SavedView = {
  id: string;
  agent: string;
  title: string;
  revision: string;
  feed: TaskSource;
  input?: unknown;
  /** Where the page puts it. Undefined: in the log, until you place it. */
  slot: string | undefined;
  /** What its agent held when writing it, as `viewInvoker` keeps today. */
  holds: Labels;
};

/** `conversations` goes, `contexts` becomes `holds`, and `programs` with `authored` becomes `revisions`. */
interface Store {
  agents: Table<AgentRecord>;
  rules: Table<SubjectRules>;
  declassifications: Table<Declassification[]>;
  holds: Table<Labels>;
  revisions: Table<Revision>;
  /** "<agent>/<name>" to the revision the name points at now. */
  names: Table<string>;
  views: Table<SavedView>;
  tasks: Table<Task>;
  runs: Table<RunRecord>;
  questions: Table<Question>;
  journal: { append(event: PageEvent): JournalEvent; after(seq: number): Iterable<JournalEvent> };
}

interface Runtime {
  as(caller: { kind: 'root' }): RootApi;
  as(caller: { kind: 'agent'; name: string }): AgentApi;
  close(): Promise<void>;
}
```

- **A `Revision` also records what its save found**: `check: { state: 'broken' } | { state: 'checked'; shape?: Shape }`, which is `ProgramRecord` today.
- **A run that waits on you may outlast a harness's own time limit.** `run` could answer `{ kind: 'waiting'; run: string }`, with a way to come back for the result. Not settled.
- **`Store` as tables fits SQLite.** With [a real tree](#a-real-tree-direction-2026-12-17), the same shapes are files.

### What an external agent is told

A local agent got a long system prompt, with examples the authoring eval tuned one at a time. An external one gets the server's instructions and each tool's description, and nothing else. The capability listing and the advice on writing programs have to fit there.

This is the largest unknown. Every refusal the evals removed came from how the API was shown to the model. So the MCP binding is tried early, over `createApp` as it is, before anything is made to last.

### The page

Chat, routing and speech go. The page is where views run and are arranged, and where notifications arrive. It is also the trusted path, so it keeps three more things:

- **Approvals.** Only the page asks them.
- **Output the model wasn't given.** A withheld run still shows you its result.
- **What each agent did, and under which rules**: ran, wrote, showed, attached.

An external agent is one more name in the same log. The page says whether it is connected, and sends it no messages.

- **Saved views go in slots.** A view that is kept is a named revision, and the page has places to put one: a dashboard, a pinned column. That is "Reusing views" and the open question about pinned views, above.
- **A view can be tried before it is shown.** The daemon renders it in a headless browser on values made up from its schema, and tells the agent whether it drew or threw. Never on real values: the error could quote them. `evals/authoring/render.ts` already renders views this way.
- **Commands stay yours.** `/new`, `/allow`, `/ask`, `/deny` and the rest are `RootApi.command`. Whether the page keeps a command line for them is [to decide](#to-decide-1).

### The local model

It has two possible jobs, and only the first is planned.

- **A reader.** A capability such as `model/classify` in `claude-cap-proposal`: a local model reads private text and answers with one of a few fixed labels. The frontier agent writes the program and never sees the text. The answer's schema bounds what it can carry.
- **A reviewer** that approves a call for you stays [pinned](#pinned). The text it reads can mislead it.

A model loop of about a hundred lines stays as test tooling, so the authoring eval can still drive a model through `AgentApi`. It doesn't ship.

### Capabilities from elsewhere

- **Installing one that someone else wrote is the new risk.** It is Node code with all of Node's authority, and its labels are what every rule rests on. Installing shows you the labels, at the least. It should run in a process of its own.
- **An agent drafts, and you install.** A draft is a file the runtime doesn't load. Nothing an agent writes widens what it can do ([the model](packages/core/src/policy/MODEL.md#what-must-stay-true), rule 5).
- **MCP servers as capability groups**, as proposed on 2026-12-12: private, changing and outside until you label them. This holds only if the harness reaches those servers through a-jit and no other way.
- **Providers in other languages.** Once a capability runs in its own process, it needn't be Node. A Python provider declares pydantic models, and the daemon prints their JSON Schema as the zod source agents read. A refinement the schema can't say is the provider's to enforce.

### The stack

TypeScript, QuickJS and Node stay for programs, views and the daemon.

- **Types are the only thing an agent learns about data it can't read.** It can't look at a value to find its mistake, so the check against the real schema, before anything runs, stands in for that.
- **One chain of types reaches the view.** A capability's output types the program, and the program's output types the view's props. Views are TSX in a browser whatever programs are written in.
- **Python's strength is its libraries, and a sandbox takes them away.** Models reach for `requests`, `pandas` and files from habit. Each would be a refusal and another try, which is what every bespoke rule cost in the evals.
- **QuickJS gives the right box**: nothing to reach but the host's functions, a memory limit and a CPU limit, the same on every system, with nothing to install. CPython has nothing like it in one process.
- **Nothing measured points at Node.** Sandboxes move to workers, as decided on 2026-12-17.

A cheap way to test this without a Python sandbox: give a model the authoring tasks with pydantic stubs, and count the first programs that pass a strict type checker and import only what is allowed. Compare with the numbers for TypeScript.

### What is kept, and what goes

| | |
|---|---|
| **Kept, with its tests and history** | `packages/core`: the capability contract, policy, the gate, programs and the sandbox, triggers. The scenarios, which become calls to `AgentApi`. [MODEL.md](packages/core/src/policy/MODEL.md) |
| **Kept, and moved into the runtime** | compiling and checking views, the capability listing, the time limits, the wording of a withheld run |
| **Kept on the page** | views, the JSON view, questions, notifications, the log |
| **Kept as test tooling** | a small model loop, the authoring eval and its fixed capabilities in `evals/caps` |
| **Goes** | the agent loop as a product, the OpenAI client (a capability may still call a local model), the router, the queue of messages for each agent, chat and speech on the page, the scripted model, the selection and routing evals, `ModelLocation` |

The gate's tests and the scenarios say what the guarantees are. In a new repository, `packages/core` comes across as it is and isn't written again.

### What is lost

- **Waking an agent.** A task can run a program and notify you; it can't start a model reasoning. A model called as a capability inside a task gives back a bounded part of that.
- **Running with no cloud at all**, unless a harness that runs a local model and speaks MCP connects.
- **Talking to an agent on the page.**

### From a second note

A separate discussion note of the same day was read against this one.

- **Taken**: the test of disconnecting the model, a record for each run, revisions that never change, approvals tied to a revision, and policy applied when searching saved programs. Leases too, as what [media handles](#media-handles-proposed-2026-12-15) lack: an end time, a way to take one back, and one for each viewer. No new kinds of right come with them. Showing is your screen, detecting is a capability that takes the handle, recording is a change, and exporting is a send.
- **Already here**: running with no agent or browser (`collect` with `HEADLESS`), a source that closes when its last reader leaves (`SharedRuns`), and a withheld result as a name to run again.
- **Put off**: an "application" as something stored, until revisions, saved views and tasks show whether they need grouping. An agent that repairs failing programs, which needs waking. A host in another language, which no measurement asks for.

### Order

1. One runtime object with `AgentApi`, `RootApi` and a record for each run. The scenarios pass unchanged. **`AgentApi` done 2026-12-18**, see [runtime](packages/runtime/README.md); `RootApi` and the records are not. Step 2 needs neither. The operation it did need, `capabilities()`, is there.
2. The MCP binding and `Containment`, tried with Claude Desktop over what step 1 gives. The authoring tasks are run through it. **Built 2026-12-18**, see [mcp](packages/mcp/README.md) and [an open agent](packages/core/src/policy/README.md#an-open-agent): an agent is made `open` on the page, a harness reaches it over a socket through a small program it starts, and questions stay on the page. Not yet tried with Claude Desktop itself, and the authoring tasks haven't been run through it.
3. Revisions, saved views, tasks, questions and the journal are kept. The test of disconnecting the model passes across a restart.
4. It runs as a daemon: sandboxes in workers, a clean shutdown, and separate credentials for you and for agents.
5. Capabilities in their own process, then installing and drafting them.
6. Handles and leases for media, then measuring.
7. Finding a saved program before writing a new one.

### To decide

- **A new repository, or this one.**
- **What a restart drops.** [A restart stays quiet](#tasks) drops a first value whose hash is the last one given. The second note says two equal values can be two events. Suggested: a stream may declare an id for each value, and the hash is used where it doesn't.
- **Files or SQLite.** [A real tree](#a-real-tree-direction-2026-12-17) keeps everything in files. Suggested: sources stay files, and what only the daemon writes and must change together (approvals, run records, labels) goes in SQLite.
- **Where a view or a question appears while you are in the harness**: a link to open, a notification, or a small window that stays up.
- **Whether `Containment` says what else a harness reaches.** A chat app with no shell is far nearer to contained than a coding agent.
- **Whether `/fresh` means anything for an external agent.**
- **Whether the page keeps a command line**, or rules are set through forms.
- **Harnesses that run in the cloud.** They can reach only a server on the internet, so the daemon would have to be exposed. Left out of the first version.

### To check

- Whether Claude Desktop's extension format brings its own Node, which would make the MCP side one click to install.
- How far along Pydantic's Monty is, as a Python sandbox in one process.

## Later

- **Running on a machine that is always on** (wanted, 2026-12-16). One long-lived Node runtime, with the page as one of its clients. In this order:
  1. Remember attachments, due times, notifications and waiting questions. A run that a restart interrupts is reported, not replayed. Clock helpers (`after`, `every`, `daily`) whose due time the runtime keeps: `timer(new Date(Date.now() + 20 * 60_000))` starts its 20 minutes again when it is reopened.
  2. Stay up: a service or a container, a clean shutdown, a limit on the page's event history, and sandboxes in workers.
  3. Reach it from other devices: a login, HTTPS and a private network. Today it listens on 127.0.0.1 with no login, and whoever reaches the page is root.
  4. Reach you: notifications to a phone, as an `external` capability.
- Persistence.
- Agents sharing data. Until then only the user's own words pass between them.
- `@` autocomplete of agent names; splitting a question across agents.
- Matching requests to saved programs, once programs persist.
- A user-facing editor for programs.
