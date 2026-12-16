# The movement model

Status: **proposed**, 2026-12-15. The tables say what the code does today, with both
leaks this page found now fixed. "What would change" isn't built. Edit anything that doesn't match how you think about it.

## The idea

> Data moves from a holder to a destination. The labels move with it, and the
> destination decides which rule applies.

[Policy](README.md) picks the rule, the gate enforces it, and the sandbox makes sure a
program can't move data any other way.

- **Holder**: whatever has the data: a run, an agent's conversation, a saved program or a view. You are one too, and what you type has no labels.
- **Labels**: `sensitive` (private) and `untrusted` (outside text), with the sources they came from.

## Four laws

1. **Judge the holder, not the message.** A call with no input can still give something away by being made.
2. **Labels are fixed when the data moves.** Forgetting later doesn't reach what has already left.
3. **Labels come off only on purpose.** There are three ways: a projection marked not sensitive, `/fresh` (for the conversation only), and writing a program again from a clean start. Saying yes to a prompt lets one movement through; it takes no labels off.
4. **Unknown counts as both labels.**

## Who is judged by what

Taint belongs to an agent's reasoning. Once an agent has read something, anything it
decides afterward could depend on it. A task that was already defined can't.

> A task is judged by what its agent held when it was written or started, plus what it
> reads itself.

| | Judged by |
|---|---|
| An agent deciding something: starting a run, writing a program or a view | what it holds at that moment |
| A task already running | what it was made with, plus what it reads itself |

- **Made before the taint**: nothing the agent reads later affects it.
- **Made after**: it carries what the agent held. `/fresh` doesn't remove that; writing it again from a clean conversation does.
- **It wakes the agent** (not built yet): the agent is reasoning again, so what it holds now counts.

`/fresh` works because it clears an agent's memory and its taint together. An agent that
remembers nothing has nothing to give away or be steered by.

## Destinations

| Destination | Rule | Afterward |
|---|---|---|
| Your screen | always allowed | |
| A capability outside your network | holding private data, asks at least | what comes back has that capability's labels |
| A capability that changes something | the agent's change rule; holding outside text, asks at least | the same |
| An agent's conversation, and so its model | the agent's read rule | the conversation holds the labels |
| A saved program or a view | always allowed | it keeps the labels |

A capability can be both outside and a change. Then both rules apply.

## Every movement today

| From | To | Labels carried by | Holds? |
|---|---|---|---|
| a capability | the run that called it | `Taint.ofRead`, `Run.add` | yes |
| a run | a capability | checked in `Gate.admit` | yes, but see **stored data** |
| a run | your screen | nothing to carry | yes |
| a run | the conversation | `Conversation.receive`, in `deliver` and `mayRead` | yes |
| the conversation | a run it starts | `Run.startedWith` | yes, since leak 1 was fixed |
| the conversation | a program it writes | `Programs.save` | yes |
| the conversation | a view it writes | `viewPrincipal` | yes |
| a program | its run, or its build error | `Programs.bundle` | yes, since leak 2 was fixed |
| a program | the conversation, through type errors | `Programs.buildOn` | yes |
| you | the conversation | no labels, by design | yes |

**Leak 1, fixed: a running view forgot when its agent did.** A view's program asked what
its agent held at each call. After `/fresh` the answer was "nothing", so a view still
open could send out private data the agent wrote into its program, or make an allowed
change after outside text, with no prompt. It broke law 2. Now a run keeps what its agent
held when it started.

**Leak 2, fixed: a build error had no labels.** An older program can import one that was
rewritten with private data and a syntax error. After `/fresh`, running the older one
gave the agent esbuild's message, which could quote the data: `Expected ";" but found
"184000"`. It broke law 4. Now the error carries the labels of every program that was
read to build it.

Each has a scenario that fails on the old code.

**Stored data** is the known gap: a local capability that saves private data gives it
back with only the labels its developer chose. An agent can save something private there
while a view is open, and the view can read it and send it out without asking.

## What would change

| Today | After |
|---|---|
| A result is handed over in one step and its labels in another, in six places | A value and its labels go into a conversation together, through one function |
| A new kind of destination works whether or not it has a rule | It doesn't compile until it names one |

A run already keeps what it started with apart from what it read since. Otherwise you
would be asked again about data the agent already has.

The rules, the prompts, the commands and the capability files stay as they are.

## Trying it on what comes next

- **Camera**: a capability, to a run, to your screen. The agent's conversation isn't on the path, so it gets no picture.
- **Triggers**: one that notifies you is a run moving to a capability. One that wakes an agent is a run moving to a conversation. Neither needs a new rule.

If a feature doesn't fit a row in "Destinations", stop and decide its rule first.

## To decide

1. **What should `/fresh` do to a view that is still open?** Decided 2026-12-15: it stays open and keeps its labels.
2. **Should stored data be a destination with its own rule?** Suggested: not yet. Leave it to the capability's developer until there is a real one to design against, since asking every time would prompt a lot. If it is, the label belongs on the stored data, not on whatever reads it.
3. **May a fresh conversation learn small facts about an older program?** Today it can learn that one exists, has type errors, and some of the capabilities it imports. Suggested: accept it, and say so here.

Suggested order: the two leaks first (done), then the larger change, then fold this page
into the [README](README.md).
