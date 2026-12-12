# a-jit design

Status: agreed direction, 2026-12-11. A working slice is built in `src/`;
[ARCHITECTURE.md](ARCHITECTURE.md) says what, and how it measured. Where the
two differ, [Decisions since](#decisions-since) records which way it went.
Items marked **proposed** were suggested in discussion and not yet confirmed.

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

## Code map

Stays:

| Path | Notes |
|---|---|
| `src/programs/sandbox.ts` | The QuickJS runner. |
| `src/sandbox/{sandbox,server,bridge,compile}.ts` | The page and its components. |
| `src/sandbox/approvals.ts` | Asked as `Y/n` in the terminal. |
| `src/page/*` | Restyled as a terminal; gains the prompt. |
| `src/hosts/chat/openai.ts` | The model client. |

Changes:

| Path | Becomes |
|---|---|
| `src/capabilities/define.ts` | `Invokable` and the three factories. |
| `src/capabilities/catalog.ts` | Loads `/caps/<group>/<name>.ts`. |
| `src/capabilities/dispatch.ts` | Checks the agent's policy and where data came from. |
| `src/sandbox/contract.ts` | Keys name programs and actions. |
| `src/programs/program.ts` | Invokables in agent homes, loaded like capabilities. |
| `src/agent/{prompt,tools,programs}.ts` | Rewritten for the new model. |
| `examples/bindings/` | Moved under `caps/<group>/`. |

Goes:

| Path | Why |
|---|---|
| `src/invokables/` | Plans, `fits.ts`, and the old invokable. The name survives. |
| `src/agent/plans.ts`, `evals/plans/` | No plans. |
| `src/capabilities/view.ts` | JSON Schema views. |
| `src/hosts/chat/terminal.ts` | The conversation moves into the page. |

New: the in-memory tree, agents and policies, the command parser, tracking which
outputs are sensitive, the `run`, `render` and `ask` tools, the JSON view, zod source extraction, the language service, capability calls
from inside the sandbox, pipes.

Undecided: `src/hosts/mcp.ts`. Keep it only if other MCP clients should drive
a-jit.

## Risks to test first

1. **Calling capabilities from QuickJS.** The runner today reaches nothing on
   the host, and uses the synchronous build. Programs need async calls and
   streams across that boundary.
2. **Zod extraction.** Schemas that use helpers declared elsewhere in the file
   or imported.
3. **Typecheck speed.** A check should be fast enough to run on every program
   and pipe.

## Open questions

1. When a policy is tightened, are values the agent already read dropped from
   its context?
2. How is a program that makes many mutating calls approved: one prompt per
   call, one per burst, or a recorded list approved before anything runs?
3. Does the MCP host stay?
4. The command set and its syntax.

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

## Later

- Persistence.
- Agents sharing data. Until then only the user's own words pass between them.
- `@` autocomplete of agent names; splitting a question across agents.
- Matching requests to saved programs, once programs persist.
- A user-facing editor for programs.
