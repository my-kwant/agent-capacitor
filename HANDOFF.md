# Starting from here

Written on 2026-12-18, at the end of a cloud session, for whoever continues on a local
machine. It says where things stand, how to try it with Claude Desktop, and what to do
next. Delete it once those notes live somewhere better.

The work continues in this repository, on this branch. A new directory was considered
and dropped: everything so far was done by moving files with their history, and the
kernel and its tests are the same files as before.

## Read first

1. [Companion mode](design.md#companion-mode-direction-2026-12-18) in `design.md`: what was decided, the layers, the layout, the types, the order of work, and what is still to decide.
2. [`packages/mcp/README.md`](packages/mcp/README.md): how a harness reaches a-jit, and what isn't known yet.
3. [An open agent](packages/core/src/policy/README.md#an-open-agent): which rules hold for an agent a harness drives, and which only advise.
4. [`packages/runtime/README.md`](packages/runtime/README.md): the operations both bindings share.
5. [`MODEL.md`](packages/core/src/policy/MODEL.md): the rules everything else rests on. They don't change.

## Where the work is

On the branch `claude/peaceful-heisenberg-u4s5g6`. It isn't merged into `main`, and there is no pull request.

```bash
git fetch origin claude/peaceful-heisenberg-u4s5g6
git checkout claude/peaceful-heisenberg-u4s5g6
npm install          # links the workspace packages, and brings the MCP SDK
npm run typecheck
npm test
npm run scenarios
```

Needs a recent Node (developed on 22 and 26). The view tests need a Chrome; `AJIT_CHROME` names one.

| Commit | What |
|---|---|
| `b03578c` | Companion mode written into `design.md` |
| `5d64cc8` | `packages/runtime`: what an agent may ask, taken out of the model's loop |
| `c38567d` | The layout and the rest of the types in `design.md`, and this file |
| `a97e6a9` | `capabilities()`: the listing as an operation |
| `809eff8` | An open agent in the kernel |
| the one after | `packages/mcp`, the socket and the bridge, `/new … open` and `/connect` |

## Try it with Claude Desktop

This is the first thing to do, and the reason for everything built so far.

```bash
npm start            # http://127.0.0.1:4321, on the demo capabilities unless you have caps/
```

On the page:

```
/new @claude host,nas open
```

The page prints a block for `claude_desktop_config.json`. In Claude Desktop: Settings,
Developer, Edit Config; merge the block in; quit and reopen. Keep a-jit's page open
beside it, then ask Claude something the capabilities can answer, such as "how is my NAS
doing?", then "show me that as a live view", then "restart the NAS".

Those steps for Claude Desktop are from memory. Its documentation couldn't be reached
from the cloud session, so check them if one doesn't match.

What to watch for, and write down:

- **Does it call `list_capabilities` first?** If not, the server's instructions didn't reach the model, and the tool descriptions have to carry more.
- **Does it write a program when a direct run would do, or the reverse?** The local prompt's "How to answer" was tuned for this; the harness's opening (`packages/mcp/src/guide.ts`) wasn't.
- **Do its programs and views typecheck the first time?**
- **What happens when a question waits on the page for more than a minute?** The harness may give up on the call.
- **What does it do with a withheld result?** It should show a view or say it can't read it, not look for another way.
- **Claude Desktop's own "allow this tool?" prompt**, on top of a-jit's questions: how often, and whether it gets in the way.

If the bridge fails to start, Claude Desktop's MCP log has the bridge's stderr, which
says why: a-jit isn't running, the agent doesn't exist, or it isn't open.

## What is built, and what isn't

Built:

- `packages/runtime`: `createRuntime`, `AgentApi` (`capabilities`, `run`, `writeProgram`, `showView`, `declassify`, `attach`, `detach`), the tools and their wording, the listing, the guides to programs and views, and the view compiler.
- `packages/core`: `Containment`. An open agent holds outside text from the start, so every change asks.
- `packages/mcp`: the operations as an MCP server, the socket a harness comes in at, and the bridge it starts.
- `apps/server`: `/new … open`, `/connect`, and the socket at `.proto-home/<port>.sock`.
- `packages/agents` is now only the loop, `ask`, the opening of the system prompt and the router.

Not built: `RootApi` and a record for each run (the rest of step 1), and steps 3 to 7 of [Order](design.md#order).

## What to do next

1. **The trial above**, and note every refusal and every wrong turn.
2. **Tune what a harness is told** from those notes: the opening in `packages/mcp/src/guide.ts`, and the instructions. The runtime's guides are shared with the local prompt, so a change there needs the authoring eval run before and after.
3. **Run the authoring tasks through the binding.** `evals/authoring` drives `converse`; a driver that speaks MCP to `mcpServer` would run the same 25 tasks against a frontier model.
4. **A call that waits.** Decide what `run` answers when a question outlasts the harness: the design suggests `{ kind: 'waiting'; run }` and a way to come back. This needs run records.
5. Then the rest of step 1, and on down [Order](design.md#order).

## The rename

The project is to be renamed, to `armature` or `foundry`; which wasn't settled. It is a
change of its own, since the name is in text agents read:

- the module programs and views import from (`'a-jit'`), and the built-in group (`caps/a-jit/notify`);
- the system prompt, the guides and the harness's opening;
- the packages (`@ajit/*`), the settings (`AJIT_*`), the bridge (`ajit-mcp`) and the MCP server's name.

Do it in one commit, with the scripted authoring eval run before and after, and expect
its report to change only where the name appears.

## Still to decide

All are listed under [To decide](design.md#to-decide-1), each with a suggestion:

- What a restart drops: the hash of the last value, or an id a stream declares.
- Files or SQLite, for what only the daemon writes.
- Where a view or a question appears while you are in the harness.
- Whether `Containment` says what else a harness reaches.
- Whether the page keeps a command line.

Came up while building:

- **How `/fresh` learns that a local agent is busy**, once commands are the runtime's and the queue of messages is not.
- **What a run's record means when one run opens several things**: a view's run opens its feed, then each of its calls.
- **Whether an open agent's groups can change after it is made.** Today no agent's can.
- **Whether a harness should be told when its tools change.** MCP has a notification for it; nothing sends it.

## To check

- **How Claude Desktop is paid for.** It is believed to run on a claude.ai subscription, not on API credit. API credit would pay for the eval loop.
- **Whether Claude Desktop passes a server's instructions to its model**, and how long it waits for a tool call.
- **Whether Claude Desktop's extension format brings its own Node**, which would save the full path to Node in the config.
- **The named pipe on Windows.** Written, not run.

## Things learned the hard way

- **Tool names, descriptions and parameters were tuned by the evals.** After touching them, or anything the agent reads, run `npx tsx evals/authoring/run.ts --model scripted --trials 1` before and after and compare the two reports. They should differ only in timings.
- **The system prompt must not change by a character** when code behind it moves. Hash `systemPrompt` for every agent, listing style, view setup and set of extras before and after; a few lines of script do it.
- **Run `npm install` after adding a workspace package**, or nothing can import it.
- **`view-compile.ts` finds React, Preact, recharts and Tailwind from its own package's folder.** Whatever package holds it must list them.
- **In the core fixtures, `act/chime` asks before it runs**, so with `HEADLESS` it is refused. `act/note` changes nothing and runs.
- **A stream that was paused doesn't start again when a listener is added.** The socket is paused to read its first line, and has to be resumed by hand before MCP is read from it.
- **In anything a harness starts, stdout is MCP's alone.** One stray line there breaks the connection; say things on stderr.
- **A harness with a shell, running as you, is outside every guarantee.** It is an accepted risk for now, and should be written as a scenario.
