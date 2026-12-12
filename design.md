# a-jit design

Status: agreed direction, 2026-12-11, revised 2026-12-12. A working slice is
built in `packages/` and `src/`; [ARCHITECTURE.md](ARCHITECTURE.md) says what,
and how it measured. Where the two differ, [Decisions since](#decisions-since)
and [Decisions, 2026-12-12](#decisions-2026-12-12) record which way it went.
Items marked **proposed** were suggested in discussion and not yet confirmed.
[Where this came from](#where-this-came-from) says what the earlier system was
and why it was left, so the same ground isn't covered twice.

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

Commands: `create agent`, `ls`, `cat` (root only), `ps` for live views, and
something to change a policy. The exact set is open.

## Primitives

### Invokable

The one unit of execution: an input schema, an output schema, and code that
runs. Capabilities and programs are both invokables, written the same way.

```ts
type Invokable<I extends z.ZodType, O extends z.ZodType> = {
  description: string;
  input: I;
  output: O;
  effect: 'none' | 'mutating' | 'destructive';
  sensitive: boolean;
  external: boolean;
  run(input: z.output<I>, opts: { signal: AbortSignal }): AsyncIterable<z.input<O>>;
};
```

- Written with `request`, `stream` or `event`. These differ only in how values
  are produced; all three return an invokable.
- Everything is a stream. A request yields one value.
- The runtime parses input before `run` and parses each yielded value after
  it, so `run` receives `z.output<I>` and yields `z.input<O>`.
- `sensitive`: its output is private to the user.
- `external`: its input leaves the local network. Defaults to `true`, so a
  forgotten flag fails safe.

### Capability

An invokable in `/caps`. Its `run` is ordinary Node code.

### Program

An invokable in an agent's home, written with the same `request`, `stream` or
`event` as a capability. Its `run` calls other invokables. The differences are
where it lives and where it runs:

- Typechecked against the real zod types by a language service that stays
  running. A type error tells the agent what is wrong without showing data.
- Transpiled, then run in the QuickJS sandbox.
- Its `effect`, `sensitive` and `external` are not trusted from the source.
  The runtime takes the most severe values among the invokables it calls.

Because the contract is the same, one loader, one zod extractor and one
typecheck serve both, and a good program can later move into `/caps`.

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

Plus one fixed rule: sensitive data flowing into an `external` input always
asks.

- Only the user changes a policy. The agent never asks for access; the runtime
  asks when policy says `ask`.
- Every runtime prompt offers a scope: this once, from now on for this agent,
  or no. "From now on" changes the policy, so the same question isn't asked
  twice.
- When the user gives the same answer to the same kind of prompt a few times,
  the runtime suggests the policy change instead of asking again.
- Prompts name the consequence ("sysadmin wants to restart the NAS"), not the
  mechanism.
- Destructive calls can't become policy, so that prompt stays rare and keeps
  its meaning.

### Pipe

`a | b` is an invokable: `a`'s input, `b`'s output, the worse effect of the
two.

**`|` is the only combinator.** Loops, branches, fan-out and "first five" go
in a program. The JSON plan language grew `pipe`, `all`, `each` and `take` one
reasonable step at a time; a second operator here is the sign to stop.

A pipe is typechecked by generating `b(a(x))` and giving it to the same
language service. Zod parsing at each boundary covers the rest at run time.

### View

A component the agent writes, rendered in a sandboxed iframe with no network.

- It is fed by programs, not by capabilities directly. `useData(key)` stays,
  but each key names a program.
- It can call named actions, each an invokable. Mutating actions ask `Y/n`.
- **As built,** a view has exactly one feed, chosen by `show_view`, and calls
  nothing: neither `useData` over several keys nor actions exist yet. See open
  question 5.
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
reads outside content, that content can try to steer it. `create agent` should
say so when a set of groups mixes the two.

**Errors must not carry values.** An error shown to an agent that can't read
the data gives a path and an expected type.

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
   its context?
2. How is a program that makes many mutating calls approved: one prompt per
   call, one per burst, or a recorded list approved before anything runs?
3. Does the MCP host stay?
4. The command set and its syntax.
5. How a view reads more than one source and calls actions, through the same
   gate as programs.
6. Who owns a program's lifecycle. Today the program does (`call`, `values`,
   `sleep` loops) and the runtime only stops it. Declaring sources, with hooks
   in the shape of `useQuery`, was considered on 2026-12-12 and not adopted:
   it would bring back a vocabulary of access patterns to maintain.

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
  the run's output, under the same `mayRead` rule. Print-debugging is the most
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
  through policy; whether its result reaches the agent is `mayRead`. The same
  move gives forms: a zod input schema becomes a host-drawn form, so an agent
  can ask for typed input instead of asking in prose. This is open question 5.
- **Triggers and wakes.** A predicate is a program: a stream that yields only
  when its condition holds, and each value wakes the agent with it as its
  message. Needs a cooldown or rate limit (an agent's action can fire its own
  trigger), a model-call budget per trigger, and a rule for withheld values
  (the agent wakes knowing only that it fired). Out-of-band messages are a
  notify capability. Needs open question 6 settled first.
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

## Later

- Persistence.
- Agents sharing data. Until then only the user's own words pass between them.
- `@` autocomplete of agent names; splitting a question across agents.
- Matching requests to saved programs, once programs persist.
- A user-facing editor for programs.
