# Runs

Runs a capability or a program for someone, and decides what reaches them.

What is allowed is decided in [policy](../policy/README.md). How a program is
checked and executed is in [programs](../programs/README.md). This folder asks the
user, starts the run, and hands over the result.

| File | Job |
|---|---|
| `gate.ts` | `Gate`: turns a name into something to open, and checks every capability call |
| `run.ts` | `Run`: what one run started with, and what it has read |
| `approve.ts` | The questions asked before a call starts |
| `shared.ts` | One run for everyone reading the same capability and input |
| `streams.ts` | Makes runs into Observables, and applies projections |
| `collect.ts` | Sink: gathers a run's values, for a caller allowed to see them all |
| `deliver.ts` | Sink: gives an agent's conversation what it may read |
| `read.ts` | Whether an agent may read an output, asking if needed |
| `instead.ts` | What an agent could read instead, when a run is withheld |
| `deadline.ts` | A time limit that pauses while the user is asked |
| `notifier.ts` | Passes notifications to the user, up to a limit |
| `ui.ts` | `GateUi`: how all of this reaches the user |

## Words

- **Invokable**: a capability or a program, resolved for one principal. Sinks open either the same way.
- **Sink**: what opens an invokable and reads its values. There are three: `collect`, `deliver`, and a view, which lives in the app.
- **Ending**: how a run ended: `complete`, `timed-out` or `failed`.
- **Delivery**: what an agent's conversation received from a run.
- **Hold**: wraps a wait on the user, so the time limit stops meanwhile.

## A run

1. A sink calls `gate.resolve(who, owner, name)` and opens the result with a `Run`, which keeps what `who` held at that moment. Nothing starts until the sink subscribes to the values.
2. A program is bundled and run in the sandbox, and each capability it calls comes back to the gate. A capability goes there directly.
3. For each call, the gate checks that `who` reaches the capability, asks where a rule says to, starts or joins the run, and adds the read's labels to what the run holds.
4. Unsubscribing aborts the run. Nobody waits for it to stop, so a capability that ignores its signal can't hold things up.

Only runs that change nothing are shared. Each call is still checked for whoever makes it.

## What an agent receives

| The run | It may read the sources | Asks, or may not |
|---|---|---|
| gave values | `output` | the user is asked, if the rule says so; a "no" is `withheld` |
| gives nothing, and finished | `done` | `withheld` |
| failed | `failed`, with the error | `withheld`; the user sees the error |
| ran out of time with no values | `nothing-arrived` | `withheld`; the user is told |

`withheld` is the same however the run ended, and is built from what was known
before it ran: its schemas, and the projections of what it imports. Otherwise a
program could signal a secret through how it ends. The schemas are left out if the
program was written from data the conversation doesn't hold.

## Time limits

A run waits `one` for its first value. A run that gives many is then sampled for
`many` more. A stream reduced to one value (take 5, then average) gives it late, so
it is waited for like any single value.

## Notifications

`caps/a-jit/notify` goes to the user, who may read anything, so it never asks. It adds
nothing to the run, which has read nothing more.

- **It names the agent.** A view's are from its agent, and a program's from the agent that wrote it, even when the user runs it.
- **20 a minute for each agent.** The rest aren't shown, and the user is told once.
- **The sender isn't told.** An agent's programs share its limit, so one could use it up to signal a secret to another.

## Known gaps

- A notification over the limit is lost, even one that would have updated an older one.
- Withheld runs can still differ in timing: how long one takes, and whether the user was asked.

Open issues across the project are in [ARCHITECTURE.md](../../../../ARCHITECTURE.md#open-issues).
