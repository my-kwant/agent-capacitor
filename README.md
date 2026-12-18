# Agent Capacitor

An OpenAI compatible harness that provides agents with a computing environment while letting users control what agents see, for what purpose, for general computing tasks. Regardless of if you're working with a local model or a cloud provider, I believe what you share should be opt-in, while the reasoning capabilities you pay for should remain available. Something became increasingly clear to me as I created and refined this project is that **agents don't HAVE to see your data to be useful with it, and it comes down to a few things:**

### Write capabilities with just a few lines of code to give your agent a way off your computer.

```ts
// caps/nas/shares.ts
import { z } from "zod";
import { request } from "@ajit/core/define";

export default request({
	description: "Shared folders on the NAS and how full each is",
	sensitive: true, // an agent must be allowed before it reads this
	output: z.object({
		shares: z.array(
			z.object({
				name: z.string(),
				usedGB: z.number(),
				quotaGB: z.number(),
			}),
		),
	}),
	run: async () => ({ shares: await readShares() }),
});
```

A plugin gives an agent access. A capability is a typed function that also says what
its data is: private or not, and whether it leaves your machine. You write it once, and
any agent you give it to can combine it with the others, under the same rules.

### Decide what your agents can do with it.

Private data doesn't reach the model until you allow it. Once an agent has read
some, every call that leaves your network asks you first. Once it has read outside
text, such as a web page, every change asks. The runtime enforces this, not the prompt.

### Get software, not a chain of tool calls

The agent writes real TypeScript and React, typechecked before it runs. Data passes
from one capability to the next without going through the model.

### Run it on a small, local model

The [numbers below](#evals) are from a 3B-active model on the same machine. Hosted
models work too; they see what you type and whatever you let the agent read.

## What you can ask for

| You ask                         | The agent writes               | The model sees                           |
| ------------------------------- | ------------------------------ | ---------------------------------------- |
| "Show me the front door camera" | a live view over the camera    | that the view opened                     |
| "How full is the NAS?"          | a total over every share       | the total, if you allow it               |
| "Chart AAPL and NVDA live"      | one live view over two symbols | that the view opened                     |
| "Restart the NAS"               | a call to one capability       | the result, once you approve the restart |

The NAS and market examples run on the demo data that ships with a-jit. The camera is
one you add: none is included yet, and live video has only been tried with a generated
feed.

The guarantees rest on labels, so a capability marked wrongly can leak. See
[Security](#security) for what a-jit does and doesn't protect.

## Primitives

**Capability.** A typed function you write that reaches the world: read a
NAS, quote a stock, restart a service. It is the only way anything in a-jit
touches anything outside it. One contract covers them all: a `run` function,
zod input and output, and three labels the runtime enforces: `effect` (none, mutating, destructive),
`sensitive` (the output is private) and `external` (the input leaves the
machine).

**Agent.** A model with a name, a few groups of capabilities, a policy, and
its own conversation. It can reach only the groups it was given. Agents are
isolated from each other, and a router sends a message without `@name` to the
one that fits.

**Program.** TypeScript an agent writes to compose capabilities: a loop over
a stream, a fan-out, arithmetic across several calls. It imports capabilities
as plain functions, is typechecked against their real zod types before it
runs, and runs in a QuickJS sandbox whose only way out is a capability call.
Programs live in the agent's home (`/home/<agent>`).

**Policy and taint.** Every run records whether it touched sensitive data
(its taint). The agent's policy decides two things separately: whether a call
may _run_, and whether its result may be _read_ by the agent. An agent can be
allowed to run something and still not see what it returns: it gets the
output's schema and can pass the output on to a program or a view. Where
policy says _ask_, the runtime asks you before the result reaches the agent;
answering _always_ covers the capabilities that prompt named, never others.
A rule can also be set for one capability, before the agent's own:
`/deny @finance read caps/secret/salary`. Output from several capabilities
takes the strictest of their rules, and anything mixed with private data
counts as private. Changes ask before they run unless policy
allows them; destructive ones, and any marked `approval: "always"`, always
ask.

**Conversations remember.** What an agent reads, its conversation keeps:
once it has read private data, any call that leaves your network asks
first, in a later run too and even with no input. It can be denied instead,
for one capability (`/deny @finance send caps/brave/web-search`) or for the
agent, but never allowed without asking. Once it has read outside
text (mail, news, web pages: capabilities marked `untrusted`, by default
every `external` one), any change asks, whatever policy allows. A run
withheld from the agent adds nothing. `/fresh @<agent>` starts the
conversation over and forgets both, though programs it wrote keep what it
held when it wrote them, and a view still open keeps what it started with. If the model runs off this machine, the
prompt to read private data says so; set `AJIT_MODEL_LOCATION=local` when it
doesn't. Only the runtime raises these prompts, so an agent can't
word a question that passes for one. A capability can offer _projections_,
narrower views of its output such as a total, and mark one as not sensitive,
so an agent that may not read the capability can still read the total.

**View.** A Preact component an agent writes, typechecked against the real
type of the program or capability that feeds it, and fed live. It runs in an
iframe that can't make requests, and nothing in it flows back to the agent.
So it can show you data the agent itself is not allowed to read.

The direction is a runtime where what you say becomes software you keep:
programs that persist, get reused for the next similar request, and run on
their own when a trigger fires. Today the pieces that make a single request
work are built and measured; persistence and triggers are next (see
[Status](#status-and-whats-next)).

## Why it is built this way

- **Programs, not tool-call chains.** A program is ordinary TypeScript against
  the capabilities' real zod types, checked by `tsc` (about 130 ms) and run in
  QuickJS. Loops, branches and fan-out come for free, and intermediate data
  never passes through the model's context. On the authoring eval, 96% of
  programs and views pass the typechecker on the first try.
- **The agent doesn't decide what it reads; policy does.** Without read
  access an agent knows only the output's schema, and can still compose that
  output in a program or show it to you in a view it wrote. So an agent could
  chart your account balances, say, without ever seeing them.
- **Familiar APIs over bespoke ones.** Capabilities are plain functions in a
  program, views are React, schemas are zod. Each time a-jit's own API was
  replaced by something models already know, retries dropped (see
  [Evals](#evals)).
- **Generated interfaces, not a component catalog.** When the answer is
  better shown than said, the agent writes the view itself, typechecked
  against the real type of the data that feeds it, instead of picking from a
  fixed set of widgets.
- **Local-first.** Your model, your machine, your capabilities. With a local
  model and a local Whisper server for speech, nothing leaves the machine
  unless a capability marked `external` sends it, and sensitive data flowing
  into one always asks first.

The full design, the decisions behind it and what is still open are in
[design.md](design.md). What is built and how it was measured is in
[ARCHITECTURE.md](ARCHITECTURE.md).

## Running it

Needs a recent Node (developed on Node 26).

```bash
npm install
npm start
```

Then open the address it prints. Type `help` for the commands.

- **Without a model**, a scripted stand-in answers a few requests (it lists
  them on start), so you can see the page, views and approvals working.
- **With a model**, point it at any OpenAI-compatible endpoint, local or not.
  Put these in a `.env` file (it is git-ignored):

    ```bash
    AJIT_MODEL=<model name>
    AJIT_BASE_URL=http://localhost:8080/v1
    AJIT_API_KEY=<only if your server needs one>
    AJIT_MODEL_LOCATION=local          # if the model runs on this machine or your network
    AJIT_TIME_ZONE=America/New_York   # if the machine's zone isn't yours
    AJIT_STORE=.proto-home/kept.sqlite # to keep agents, rules, conversations and programs across restarts
    ```

- **With a harness of your own**, such as Claude Desktop, no model is set
  here at all. Make an agent for it on the page, `/new @claude host,nas open`,
  and give the harness the block the page prints. Its model then runs your
  capabilities, writes programs and shows views here, and every question
  comes to this page. See [packages/mcp](packages/mcp/README.md).
- **Capabilities.** With no `caps/` folder of your own, the app uses the
  evals' demo set (`evals/caps`): a NAS, a host, market data, news search and
  weather, all on fixed data, so nothing leaves your machine. Write your own
  in `caps/<group>/<name>.ts` (git-ignored), or set `AJIT_CAPS` to another
  folder.
- **Voice.** Ctrl+Space turns on the microphone; a pause sends. It needs a
  local Whisper server (`AJIT_STT_URL`, default whisper.cpp at
  `http://127.0.0.1:8178/inference`). Audio goes nowhere else.

## Writing a capability

```ts
// caps/nas/shares.ts
import { z } from "zod";
import { request } from "@ajit/core/define";

export default request({
	description: "Shared folders on the NAS and how full each is",
	sensitive: true, // an agent must be allowed before it reads this
	output: z.object({
		shares: z.array(
			z.object({
				name: z.string(),
				usedGB: z.number(),
				quotaGB: z.number(),
			}),
		),
	}),
	run: async () => ({ shares: await readShares() }),
});
```

- `request` gives one value: `run` is an `async` function. `stream` gives
  many: `run` is an `async function*`, or returns an async iterable.
- `action` gives nothing, for something done rather than read (a restart, a
  notification): `run` is an `async` function that returns nothing, and
  there is no `output`. It asks before it runs unless you say
  `effect: 'none'`.
- `run(input, { signal })`: when `signal` aborts, the run is over. Pass it to
  what you wait on (`fetch`, `setTimeout` from `node:timers/promises`) and
  clean up in `finally`. An event emitter or `EventTarget` is
  `for await (const [e] of on(emitter, 'name', { signal })) yield e`.
- A string literal in the output needs `as const` (`type: 'trade' as const`):
  TypeScript types `run` before it knows the schema.
- Readers of the same capability with the same input share one run, unless it
  has an `effect`: three agents and a view watching telemetry cause one poll.
- `effect: 'mutating' | 'destructive'` makes a call ask before it runs (a
  mutating one can be allowed by policy; a destructive one always asks).
- `external: true` marks input that leaves the machine. Sensitive data flowing
  into it always asks.
- `projections` are other views of the output, by name, run on the host over
  the same run. One marked `sensitive: false` is readable by an agent that
  may not read the capability itself; one that doesn't say is as sensitive as
  its capability. See [Projections](#projections).
- Agents see the zod as written, `.describe()` included, so the schema is the
  documentation.
- `npm run cap -- nas/shares` runs one capability on its own.

Then `/new @sysadmin nas` and ask it something.

### Projections

```ts
export default request({
	description: "Shared folders on the NAS and how full each is",
	sensitive: true,
	output: z.object({
		shares: z.array(z.object({ name: z.string(), usedGB: z.number() })),
	}),
	run: async () => ({ shares: await readShares() }),
	projections: {
		total: {
			description: "Space used across all shares",
			output: z.object({ usedGB: z.number() }),
			sensitive: false, // reveals no share's name or size
			transform: ({ shares }) => ({
				usedGB: shares.reduce((sum, s) => sum + s.usedGB, 0),
			}),
		},
	},
});
```

- A program imports a projection by name, `import { total } from
'caps/nas/shares'`, typed from its own `output`. It takes the capability's
  input and gives one value or many, as the capability does.
- `transform` runs on the host, so a program never sees the values it was
  made from. Its result is checked against the projection's `output`.
- Writing a projection is the opt-in: it opens the data to the agent's
  interpretation, not only to your eyes. Marking it `sensitive: false` decides
  for every input the capability takes, since the agent picks the input: a
  count over a mail search it words tells whether anything mentions "biopsy".
  Declassify only a view harmless for any input, or put the projection on a
  capability with no input.
- `sensitive: false` is your claim that the projection reveals nothing
  private, and the runtime trusts it: the run is tainted by the projection,
  not by the capability. An error from such a projection reaches only you,
  since it could carry the private values.
- A program over a sensitive capability still runs under `readSensitive:
deny`, and its output is withheld from the agent as any other. The withheld
  result names the projections of what it imports that the agent may read.
- Where no projection fits, an agent can write its own program to reduce the
  data and ask you to let it read the result. You see the result, the schema
  every result has to match, and the program, then allow that one value or
  that version from then on. `/reset @<agent> caps/<group>/<name>#~<program>`
  undoes it.

## Evals

The evals ship with their own fixed capabilities (`evals/caps`), so anyone can
rerun them against their own model:

```bash
npm run eval:authoring   # can an agent write a program or view that works?
npm run eval:selection   # does it pick the right capabilities as the catalog grows?
npm run eval:routing     # does a message without @ reach the right agent?
```

Scenarios check the guarantees with no model: the whole app is driven by a
script, as a user and an agent would drive it, and each known issue from the
review is reproduced until a fix flips it to a guard. A risk that is by
design, a decision left to you, is shown as "accepted". They run in `npm test`,
and in words with:

```bash
npm run scenarios
```

The evals take `--base`, `--key` and `--model` for any OpenAI-compatible endpoint
(default `http://localhost:8080/v1`) and writes its results to
`evals/results/`. `--model scripted` runs the authoring harness with no model.

Results so far, on **Qwen4 35B A3B** (a 3B-active mixture of experts) at an
IQ3_XXS quant, temperature 1.0:

| Eval      | What                                                                                                                                                 | Result                                                                                                                          |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Authoring | 25 tasks × 5 trials: views, live combined views, fan-outs, loops over streams, withheld data shown through a view, follow-ups, multi-step arithmetic | **120/125 passed**; 96% of programs and views accepted by the typechecker on the first try, 99% by the second, all by the third |
| Selection | 20 questions, agent holding 5, 15 or 40 capabilities with look-alike distractors                                                                     | 90 to 95% right with full schemas; 80 to 90% with one-line listings, at half the tokens                                         |
| Routing   | 37 messages across six agents: follow-ups, topic changes, look-alikes, requests no agent can do                                                      | **37/37**, about 0.9 s each with reasoning off                                                                                  |

What moved the authoring numbers, one change at a time
([ARCHITECTURE.md](ARCHITECTURE.md#evals) has the runs). The first four were
measured on a smaller, noisier quant (18 tasks × 3); the last on the IQ3_XXS
quant above (25 × 5):

| Change                                                     | First try accepted |
| ---------------------------------------------------------- | ------------------ |
| Baseline                                                   | 39%                |
| Standard `strict` tsconfig                                 | 44%                |
| Capabilities and programs as plain functions               | 66%                |
| Views in React (`preact/compat`), not a custom API         | 86%                |
| Prompt examples that destructure their parameter (IQ3_XXS) | 82% → 96%          |

The pattern: every refusal that named a-jit's own API went away when the API
was replaced by something models already know.

## Security

- The server listens on 127.0.0.1 and accepts requests only from its own page:
  `Host` and `Origin` are checked, and POSTs need their own content type, so
  another web page can't send commands or answer approvals.
- Programs run in QuickJS with 128 MiB of memory and a 2 s CPU slice. They
  reach the world only through host functions that go through policy.
- Views run in a `srcdoc` iframe with `default-src 'none'`. Values arrive by
  `postMessage`, and nothing in a view reaches the agent.
- Approvals are raised only by the runtime and look different from an agent's
  questions, so an agent can't word one that passes for an approval. Spoken
  answers can't approve changes.

- The runtime trusts your labels. A private capability not marked `sensitive`, or a
  projection wrongly marked `sensitive: false`, reaches the agent without asking.
- With a hosted model, the provider sees what you type or say, and whatever you let the
  agent read.

This is a prototype: run it on a machine you trust, with capabilities you
wrote.

## Status and what's next

Working: agents, routing, programs, views, policy and taint, approvals, voice
input, and the three evals. By default everything lives in memory and is gone
on restart. Set `AJIT_STORE` to a file and agents, their rules, their
conversations and their programs are there at the next start: what a-jit
remembers sits behind one `Store` interface, and that file is its SQLite
implementation. It holds whatever agents were allowed to read, so it is
created readable by you only; keep it out of backups you share.

Next, roughly in order (see [design.md](design.md)):

1. **Persistence** of programs, agents and policy, and **reuse**: matching a
   new request to a program an agent already wrote.
2. **Triggers**: a program that gives many (an interval, a match on a stream), where
   each value starts a run of the program attached to it. Agents write both and attach
   and detach them, and attaching asks you once. Built, with the
   questions they raise waiting for you beside the log; next is keeping them across
   restarts.
3. **Approving many changes at once**: a dry run records a program's changes,
   and you approve the list.
4. **Capabilities over MCP**, both ways.

## Layout

| Path                 | What it is                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `packages/core`      | The kernel: the capability contract, registry, agents, programs, QuickJS sandbox, the gate, sinks, policy and taint |
| `packages/runtime`   | What an agent may ask, whatever asks it: the operations behind its tools, their wording, view compilation           |
| `packages/mcp`       | The same operations over MCP, for a harness such as Claude Desktop ([README](packages/mcp/README.md))               |
| `packages/agents`    | A model's loop over the runtime, the router, an OpenAI-compatible client                                            |
| `packages/protocol`  | What the page and server exchange, as zod schemas                                                                   |
| `apps/server`        | The app's server: shell, conversations, terminal, HTTP (Hono), scripted model ([apps/README.md](apps/README.md))    |
| `apps/web`           | The page: Preact components, markdown replies, live views, voice (Silero VAD)                                       |
| `evals/`             | The three evals and their fixed capabilities                                                                        |
| `scripts/run-cap.ts` | Runs one capability on its own                                                                                      |

```bash
npm test
npm run typecheck
```

## Contributing

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache License 2.0](LICENSE). Copyright 2026 Kwanic.
