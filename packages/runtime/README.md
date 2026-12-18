# Runtime

What an agent may ask of a-jit, whatever asks it: a model's loop here, or a harness
somewhere else.

The [kernel](../core) decides and runs. This package stands between it and whatever
calls: it holds the operations behind an agent's tools, words their results, and
compiles views. It knows no model, no page and no transport.

It is the first step of [Companion mode](../../design.md#companion-mode-direction-2026-12-18),
which says what comes next.

| File | Job |
|---|---|
| `runtime.ts` | `createRuntime`: the gate, the agents and the triggers, wired once, and the operations for each agent |
| `agent-api.ts` | `AgentApi`: the operations, for one agent |
| `tools.ts` | The operations as tools: their names, what they take, and how each result is worded |
| `listing.ts` | What an agent is told of its capabilities: how to call each, and what your rules stop it doing |
| `guide.ts` | What every agent is told about writing programs and views |
| `view-compile.ts` | Builds an agent's TSX into a sandboxed frame |

## Words

- **Operation**: one thing an agent may ask: list its capabilities, run, write a program, show a view, declassify, attach, detach.
- **Listing**: one capability as an agent reads it: its kind and labels, its zod source, a usage line ready to copy, and notes on what you deny. Worked out from the agent's own rules each time it is asked for, so it never disagrees with what happens.
- **Binding**: what carries operations to an agent. There are two: the loop in [`@ajit/agents`](../agents), for a model a-jit runs itself, and [`@ajit/mcp`](../mcp), for a harness somewhere else.
- **Guide**: the text on writing programs and views that both bindings give their agents. Each adds its own opening.
- **Refused**: an operation that wasn't tried, or went wrong before it gave anything. The agent is told why.
- **Extra**: a tool offered only where it can be used: `declassify` where the agent has something private it must ask about, `attach` and `detach` where there are triggers.

## An operation

1. `runtime.agent(name)` gives the operations for one agent. Whoever calls them can't name another: a binding picks the agent from who is connected, never from what it is sent.
2. The operation checks what it was given, then asks the kernel: `deliver`, `Programs.save`, `declassify`, `Triggers.attach`.
3. It notes what it did beside the agent's lines, through `GateUi.log`. The agent never sees those.
4. `callTool` words the result. What the agent may receive was decided in step 2; this only chooses the words.

A run the agent may not read has one wording, whatever happened ([runs](../core/src/runs/README.md#what-an-agent-receives)).
It is here, not in a binding, so that every binding says the same.

## Tools

| Tool | Operation | Offered |
|---|---|---|
| `write_program` | `writeProgram` | always |
| `run_program` | `run` | always |
| `show_view` | `showView` | always |
| `declassify` | `declassify` | where the agent has a private capability that gives one value and asks |
| `attach`, `detach` | `attach`, `detach` | where there are triggers |

The names, descriptions and parameters are what the authoring eval tuned. Changing one
changes what a model is told: run the eval before and after.

`ask` isn't here. It is the loop's own tool, since a harness has its own way to ask the user.

## Views

A view's calls are made as its agent, holding what the agent held when it wrote the view
(`viewInvoker`). Where the view shows up is the app's: `ViewPort.startView`.

## Known gaps

- **A listing's usage names `run_program`.** It is written for the tools above. A binding that names its tools differently would have to reword it.
- **`AgentOperations` hands out the `Agent`**, which the loop needs for its prompt and its messages. The MCP binding reads its name and nothing else.
- **A run can't be cancelled.** No operation takes a signal, so a harness that gives up on a call leaves it going.
- **`viewInvoker` and the trigger's invoker are the same shape**, built twice (`triggers.ts` in core).
- **What you may ask isn't here yet**: commands, answers and the event log are still the server's (`Shell`, `Terminal`).
- **A run has no record.** Nothing gives it an id, or says what started it.

Open issues across the project are in [ARCHITECTURE.md](../../ARCHITECTURE.md#open-issues).
