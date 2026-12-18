# Agents

What an agent is, and what is remembered about it.

An agent answers for itself what it reaches and what it may do. Its conversation holds
what it has read, and is what starts its runs. The gate in [runs](../runs/README.md) asks
them, and keeps no table of agents.

| File | Job |
|---|---|
| `agents.ts` | `Agents`, the registry, and the `Agent` it makes |
| `conversation.ts` | `Conversation`: an agent's messages, and the labels they hold |
| `capability-rules.ts` | One agent's rules for single capabilities |
| `declassifications.ts` | One agent's "always" answers about its own declassifying programs |
| `store.ts` | What is remembered, as an interface, and a store in memory |
| `sqlite-store.ts` | The same store in one SQLite file |

## What an agent carries

| Part | What it is | Changed by |
|---|---|---|
| `groups` | the capability groups it reaches | set when it is created |
| `containment` | whether a loop here drives it, or a harness somewhere else ([policy](../policy/README.md#an-open-agent)) | set when it is created, and never after: what an open agent read can't be taken back |
| `policy` | its rules by kind of capability | `setPolicy` |
| `rules` | its rules for single capabilities, which come first | "always" answers, `/allow`, `/ask`, `/deny`, `/reset` |
| `declassifications` | what its own programs may make of private data for it | "always" answers, `/reset`, and any rule for reading set later, except an `/allow` for one capability |
| `conversation` | its messages, and the labels they hold | `keep`, `receive`, `startFresh` |
| `programs` | the programs in its home | [programs](../programs/README.md) |

An agent holds nothing itself. Each run its conversation starts takes a copy of what that holds, so what
it read earlier still counts. Only `startFresh` clears that, along with the messages. Programs
keep what the agent held when it wrote them.

An open agent has no messages here: its harness keeps them. Its conversation is only what holds
its labels, and always holds `its own harness` besides.

Only `Agents` can make an agent, so any agent in hand has its record in the store.

## The store

Seven tables, each with a Map's methods. Only this group holds the store; it gives
`Programs` the two it needs. Two of them hold labels: `contexts` for conversations, `authored` for programs. Two registries share nothing unless they are given
the same store.

A store may rely on this:

- Every change arrives as a `set` or a `delete`, with a whole new value.
- Values are plain data, apart from labels, which hold a Map.

The server uses the SQLite store when `AJIT_STORE` is set. Conversations carry
private data, so the file is readable by its owner only. Keep it outside every
agent's home. Programs' sources aren't in it: they are files in the homes.

## Known gaps

- Conversations are never trimmed.

Open issues across the project are in [ARCHITECTURE.md](../../../../ARCHITECTURE.md#open-issues).
