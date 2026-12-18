# Runs

Runs a capability or a program for someone, and decides what reaches them.

What is allowed is decided in [policy](../policy/README.md). How a program is
checked and executed is in [programs](../programs/README.md). This folder asks the
user, starts the run, and hands over the result.

| File | Job |
|---|---|
| `gate.ts` | `Gate`: turns a name into something to open, and checks every capability call |
| `invoker.ts` | `Invoker`: what can start a run, what it holds, and who settles its questions |
| `run.ts` | `Run`: one run, as the invoker of what it calls |
| `signal.ts` | `Signal`: a value, or how a run ended, with its labels |
| `receiver.ts` | `Receiver`, and `handOver`: the one function that gives something to what may refuse it |
| `capability-receiver.ts` | A capability's input as a receiver: the checks and questions before a call starts |
| `shared.ts` | One run for everyone reading the same capability and input |
| `streams.ts` | Makes runs into Observables, and applies projections |
| `collect.ts` | Sink: gathers a run's values, for a caller allowed to see them all |
| `deliver.ts` | Sink: gives an agent's conversation what it may read |
| `declassify.ts` | Sink: has an agent's program reduce private data, and gives the agent the result if the user allows it |
| `declassifier-receiver.ts` | Where a source's "private" comes off, as a receiver: the question, and the labels afterward |
| `conversation-receiver.ts` | An agent's conversation as a receiver: whether it may read something, asking if needed |
| `instead.ts` | What an agent could read instead, when a run is withheld |
| `deadline.ts` | A time limit that pauses while the user is asked |
| `notifier.ts` | Passes notifications to the user, up to a limit |
| `ui.ts` | `GateUi`: how all of this reaches the user |

## Words

- **Invoker**: what starts a run: a conversation, a view, the user, or a run whose program calls something. It acts under its principal's reach and rules, and `escalate` settles the questions they raise.
- **Invokable**: a capability or a program, resolved by name. Sinks open either the same way.
- **Signal**: what a sink gets from a run: a value, `done` or `failed`, each with everything the run held by then. One that is stopped, by a time limit or by unsubscribing, sends no last signal.
- **Receiver**: what can be handed something and may refuse it. It lists its checks, so a new one can't be written without saying what it accepts.
- **Sink**: what opens an invokable and reads its signals. There are four: `collect`, `deliver`, `declassify`, and a view, which lives in the app.
- **Ending**: how a run ended: `complete`, `timed-out` or `failed`.
- **Delivery**: what an agent's conversation received from a run.
- **Hold**: wraps a wait on the user, so the time limit stops meanwhile.

## A run

1. A sink calls `gate.resolve(who, owner, name)` and opens the result with a `Run`, which keeps what its invoker held at that moment. Nothing starts until the sink subscribes to the signals.
2. A program is bundled and run in the sandbox, and each capability it calls comes back to the gate. A capability goes there directly.
3. For each call, the gate checks that the run reaches the capability, asks where a rule says to, starts or joins the run, and adds the read's labels to what the run holds.
4. Unsubscribing aborts the run. Nobody waits for it to stop, so a capability that ignores its signal can't hold things up.

Only runs that change nothing are shared. Each call is still checked for whoever makes it.

## Handing over

`handOver(item, labels, receiver, asker)` makes each of the receiver's checks in order,
asks where one says to, and only then gives it the item and its labels together.

| Receiver | Checks | Asker |
|---|---|---|
| a capability's input | send, then change | the invoker, with the time limit paused |
| a declassifier's result | whether the user lets "private" come off it | the conversation, which asks the user |
| a conversation, given output | the agent's read rule | the conversation, which asks the user |
| a conversation, given how a run ended, or a typecheck's result | the same | `NOBODY`: the question itself would tell the agent something |

What accepts anything has no check to make, so it doesn't go through here: a run
(`Run.add`), a saved program (`Programs.save`), a view, and the user's screen.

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
