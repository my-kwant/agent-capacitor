# MCP

How does an agent in someone else's harness reach a-jit?

The [runtime](../runtime) holds an agent's operations and knows no transport. This
package offers them over [MCP](https://modelcontextprotocol.io), to a harness such as
Claude Desktop, and carries nothing else: it decides nothing, and every answer is the
runtime's. It is step 2 of [Companion mode](../../design.md#companion-mode-direction-2026-12-18).

| File | Job |
|---|---|
| `server.ts` | `mcpServer(operations)`: one agent's tools as an MCP server |
| `guide.ts` | What an agent in a harness is told, since it has no prompt of a-jit's |
| `socket.ts` | `listenForHarnesses`: the socket a harness on this machine comes in at, and who is let in |
| `bin/ajit-mcp.mjs` | What a harness starts: it carries its own stdin and stdout to that socket |

## Words

- **Harness**: whatever runs the model and its chat: Claude Desktop, a coding agent, another app. a-jit sees only its tool calls.
- **Open agent**: an agent a harness drives ([policy](../core/src/policy/README.md#an-open-agent)). Only these are reached here.
- **Bridge**: `ajit-mcp.mjs`. A harness starts local MCP servers as child processes and talks to them over stdin and stdout, but the agent's operations live in the process that holds the page. The bridge is that child, and it only carries bytes.
- **The page**: a-jit's own, in your browser. What an agent runs, every question and every view appear there, never in the harness.

## A connection

1. You make an open agent on the page: `/new @claude host,nas open`. The page says what to give the harness.
2. The harness starts `ajit-mcp.mjs <socket> <agent>`. The bridge connects to the socket and sends one line, `{"agent":"claude"}`.
3. `listenForHarnesses` asks the app whether that agent may be reached (`Admission`). The app says no to an agent that doesn't exist, and to one its own model drives. The answer goes back as one line, and a refusal ends there, with its reason on the bridge's stderr.
4. From then on the socket carries MCP, a message a line. `mcpServer` was made for that agent: nothing the harness sends can name another.
5. The harness's model is told to call `list_capabilities` first, by the server's instructions and by that tool's description. Its result is the guide and the listing of every capability.

## Tools

`list_capabilities`, then the runtime's own: `write_program`, `run_program`, `show_view`,
and `declassify`, `attach` and `detach` where they can be used. Their names, descriptions
and results are the runtime's, byte for byte. The list is worked out each time it is
asked for.

A result is one text, the JSON `callTool` gave. `isError` is set where that holds an `error`.

There is no `ask`: a harness has its own chat.

## What a harness is told

A local agent has a system prompt that the authoring eval tuned. An agent in a harness
has only what MCP carries, so:

- **The server's instructions** are four sentences, and end by sending the model to `list_capabilities`. A harness may show them to its model, cut them, or drop them.
- **`list_capabilities`** gives the rest: how a-jit works for an agent outside it, then the runtime's own guides to programs and views (`guide.ts` in the runtime, the same text a local agent reads), then each capability with its schema and a usage line.

The opening is this package's own, and no eval has tuned it.

## Questions

A question never travels this channel: the harness would draw it and could answer it.
It goes to the page, and the tool call stays open until you answer there. While it
waits, the server sends a progress notification every five seconds, if the harness asked
for progress.

## The socket

A Unix socket readable by its owner only (`0600`), at `.proto-home/<port>.sock` unless
`AJIT_SOCKET` names another. Whoever can open it is you, so no key is kept anywhere, and
a web page can't reach it at all. On Windows it is a named pipe, `\\.\pipe\ajit-<port>`.

A socket file left by a server that didn't shut down is taken over at the next start.
One that something still answers at is not.

## Trying it with Claude Desktop

```bash
npm start                      # the page, on http://127.0.0.1:4321
```

On the page:

```
/new @claude host,nas open
```

It prints a block for `claude_desktop_config.json`, with the full paths to Node, the
bridge and the socket. In Claude Desktop: Settings, Developer, Edit Config; merge the
block in; quit Claude Desktop and open it again. `/connect @claude` prints the block
again. Keep the page open beside it.

These steps for Claude Desktop are from memory: its documentation couldn't be reached
from where this was written. Check them against
[modelcontextprotocol.io](https://modelcontextprotocol.io/docs/develop/connect-local-servers)
if a step doesn't match what you see.

Any harness that starts a local MCP server takes the same command and arguments.

## Known gaps

- **Not tried with Claude Desktop yet.** The tests use the MCP SDK's own client, in process and through the bridge. Whether Claude Desktop passes the server's instructions to its model, and how long it waits for a tool call, are not known.
- **A harness may give up on a call that waits for you.** The SDK's client waits 60 seconds unless progress resets its timer. The question stays on the page, and a yes after that still makes the change, with nobody to hear the result.
- **A cancelled call isn't stopped.** The operations take no signal yet.
- **The bridge doesn't wait for a-jit.** If a-jit isn't running within ten seconds, the bridge exits, and the harness has to be restarted once a-jit is up. If a-jit stops, so does the bridge.
- **Nothing tells the harness that the tools changed**, such as `declassify` appearing after a rule is set. It finds out when it next asks for the list.
- **The opening of the guide is untuned.** The authoring tasks haven't been run through this binding.
- **The named pipe on Windows is untested**, and its permissions are the system's defaults.
- **Any program running as you can open the socket**, and can name any open agent. A harness with a shell is outside every guarantee anyway ([design](../../design.md#what-stops-being-true)).
- **The SDK brings a web server with it** (express, hono), which nothing here uses.

Open issues across the project are in [ARCHITECTURE.md](../../ARCHITECTURE.md#open-issues).
