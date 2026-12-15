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
| a capability | the run that called it | `recordRead` | yes |
| a run | a capability | checked in `Gate.admit` | yes, but see **stored data** |
| a run | your screen | nothing to carry | yes |
| a run | the conversation | `absorb`, in `deliver` and `mayRead` | yes |
| the conversation | a run it starts | `startedWith`, in `Gate` | yes, since leak 1 was fixed |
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
back with only the labels its developer chose.

## What would change

| Today | After |
|---|---|
| A call is judged by what the run started with, what it read, and what its agent holds now | Only the first two. This drops a prompt in one case: see decision 2 |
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
2. **Should stored data be a destination with its own rule?** Suggested: not yet. Leave it to the capability's developer until there is a real one to design against, since asking every time would prompt a lot. Until then, keep judging a run by what its agent holds now as well: the agent could save private data where an open view reads it.
3. **May a fresh conversation learn small facts about an older program?** Today it can learn that one exists, has type errors, and some of the capabilities it imports. Suggested: accept it, and say so here.

Suggested order: the two leaks first (done), then the larger change, then fold this page
into the [README](README.md).
