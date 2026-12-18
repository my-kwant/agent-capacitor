# The movement model

Status, 2026-12-16: everything up to "Every movement today" says what the code does, with
both leaks this page found now fixed. "The proposed shape" is built up to triggers: see its order of work. Edit anything that
doesn't match how you think about it.

## The idea

> Data moves from a holder to a destination. The labels move with it, and the
> destination decides which rule applies.

[Policy](README.md) picks the rule, the gate enforces it, and the sandbox makes sure a
program can't move data any other way.

- **Holder**: whatever has the data: a run, an agent's conversation, a saved program, a view or a trigger. You are one too, and what you type has no labels.
- **Destination**: where data goes. Most become holders; see [Destinations](#destinations).
- **Starter**: what begins a run; see [Starters](#starters).
- **Labels**: `sensitive` (private) and `untrusted` (outside text), with the sources they came from.

## Four laws

1. **Judge the holder, not the message.** A call with no input can still give something away by being made.
2. **Labels are fixed when the data moves.** Forgetting later doesn't reach what has already left.
3. **Labels come off only on purpose.** There are four ways: a projection marked not sensitive, your yes to what an agent's own program made of private data, `/fresh` (for the conversation only), and writing a program again from a clean start. Saying yes to any other prompt lets one movement through; it takes no labels off.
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

For an [open agent](README.md#an-open-agent) the memory is its harness's, which nothing here
can clear or see. `/fresh` is then your word that the harness started over, and it never
clears the outside text the harness may hold.

## Destinations

| Destination | Rule | Afterward |
|---|---|---|
| Your screen, notifications included | always allowed | |
| A capability outside your network | holding private data, asks at least | what comes back has that capability's labels |
| A capability that changes something | the agent's change rule; holding outside text, asks at least | the same |
| An agent's conversation, and so its model | the agent's read rule | the conversation holds the labels |
| A saved program or a view | always allowed | it keeps the labels |
| A trigger | attaching a program asks, every time | it keeps the labels |

A capability can be both outside and a change. Then both rules apply.

## Starters

A starter begins a run, and the run starts out holding what its starter holds.

| Starter | Begins a run when | Holds |
|---|---|---|
| You | you use `/run` | nothing |
| An agent | it decides to | what its conversation holds now |
| A view | it opens, or something in it calls, such as a button | what its agent held when writing it, plus what it has been shown |
| A trigger | its program gives a value | what its agent held when attaching, plus what the trigger had read by then |

An agent, a view and a trigger are destinations too: they are given something, and start
runs later. A view and a trigger do it without the agent deciding again, so what they hold
is fixed when they are made. A trigger is a view with no screen, and each value it gives is a click.
Both still act as their agent, under its rules as they are now.

**The test for anything new:** if it can be given something now and start a run, or be
run, later, it keeps the labels it was given.

## Every movement today

| From | To | Labels carried by | Holds? |
|---|---|---|---|
| a capability | the run that called it | `Labels.ofRead`, `Run.add` | yes |
| a run | a capability | `capabilityReceiver`, through `handOver` | yes, but see **stored data** |
| a run | your screen | nothing to carry | yes |
| a run | a notification | nothing to carry; the sender is told nothing, not even whether it was shown | yes |
| a run | the conversation | `conversationReceiver`, through `handOver` | yes |
| private data an agent's program reduced | the conversation | `declassifierReceiver`, then `conversationReceiver` | yes: only that source's `sensitive` comes off |
| the conversation | a run it starts | `Run.startedWith` | yes, since leak 1 was fixed |
| the conversation | a program it writes | `Programs.save` | yes |
| the conversation | a view it writes | `viewInvoker` | yes |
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

## The proposed shape

Agreed in outline 2026-12-16. Built, except messages between agents. The aim is that a new kind of invoker or
receiver is one new type, and can't be added without saying what it holds and what it accepts.

```ts
type Source = string; // "mail/search", "mail/search#count", or "agent/<name>"
type Labels = ReadonlyMap<Source, { sensitive: boolean; untrusted: boolean }>;

type Signal<O> =
	| { kind: 'value'; value: O; labels: Labels }
	| { kind: 'done'; labels: Labels }
	| { kind: 'failed'; error: unknown; labels: Labels };

interface Invokable<I, O> {
	/** Unknown until it starts, for a program whose types don't say. */
	gives: 'none' | 'one' | 'many' | undefined;
	/** A run is an invoker too, for what its program calls. */
	open(input: I, run: Invoker): Observable<Signal<O>>;
}

/** Whose reach and rules apply: an agent, or the user. It holds nothing. */
interface Principal {
	name: string;
	reaches(cap: Capability): boolean;
	ruleFor(source: Source, action: 'read' | 'send' | 'change'): 'allow' | 'ask' | 'deny';
	/** Where an "always" is kept, if anywhere. */
	rules: Rules | undefined;
}

/** What acts for one. */
interface Invoker extends Principal {
	/** The agent its notifications are from, or the user. */
	sender: string;
	/** Copied into a run when it starts. */
	holds: Labels;
	/** What the user allowed it ahead. Empty where the user is there to ask. */
	grants: readonly Grant[];
	/** Settles a question a rule raised: who is asked and when, never what. */
	escalate(question: Question, user: User, signal?: AbortSignal): Promise<string>;
}

/** Built for one invoker, so its checks know whose rules apply. */
interface Receiver<Item, Result> {
	checks: readonly ((item: Item, labels: Labels) => Verdict)[];
	receive(item: Item, labels: Labels): Result;
}
```

Capabilities, programs and projections are invokables. A developer still writes a plain
`run` function, and the runtime adds the labels. `done` and `failed` carry them too,
since how a run ends can tell a secret.

| | Invokes | Receives | Accepts | `escalate` |
|---|---|---|---|---|
| You | yes | yes | anything | asks you |
| A conversation | yes | yes | its agent's read rule | asks you, may offer "always" |
| A program's run | yes | yes | anything, and keeps the labels | passes it to whoever started the run |
| A view | yes | yes | anything, and keeps the labels | asks you, never "always" |
| A trigger | yes | yes | attaching asks, then it keeps the labels | waits for you, see [When nobody is there](#when-nobody-is-there) |
| A capability's input | no | yes | its invoker's send and change rules, from `external` and `effect` | |

An **agent** is the name, directory and rules that its conversations, views and triggers
share. It holds no labels itself: `/fresh` is a new conversation.

### What must stay true

1. **Every hand-over that can be refused goes through one function**, `handOver`, which gives the receiver a value and its labels together.
2. **A source is kept even when it has no labels.** A rule can deny one that is neither private nor outside text.
3. **A conversation gets a run whole.** It is judged once, when the run ends, and a withheld run looks the same however it ended. Judging a stream value by value would tell the agent when a value it may not read arrived.
4. **The runtime writes every question.** An invoker chooses who is asked, never the words.
5. **Only you widen what an agent can do.** No invokable changes a directory, a rule or a grant.
6. **What one agent tells another counts as outside text**, from `agent/<name>`, on top of the labels it carries. Otherwise an agent that can't restart the NAS could ask one that may do so unasked.

### Taking a label off

A developer's projection may declassify. An agent's program can't: run the ordinary way,
its output keeps every label. Clearing one takes a yes from you, through `declassify`:

```ts
type Declassification = {   // kept for one agent
	source: Source;      // the one source it clears
	program: string;
	version: string;     // a hash of the program, all it imports, and the schemas on either side
	input: string;       // another input asks again (finding 3)
};
```

- **It clears `sensitive` only.** Outside text stays outside text.
- **The program only transforms that source's value.** It calls nothing, and only you see its errors. The agent gets the same answer for a failure as for a no.
- **What its author held when writing it stays on.** One written while holding private data is refused, since its result would be private anyway.
- **The question shows a real result**, the schema every result has to match, the input if there is one, and the program.
- **The host enforces that schema.** The program declares it, so the host rebuilds it from a few kinds and refuses any part that allows anything. What you read is what is checked.
- **"Let this one through" comes first**, and "always" second. "Always" never overrides a `deny`, and setting the agent's read rule, or a stricter one for that source, ends it.

The result gets a source of its own, `secret/salary#~band`: named like a projection, and
no developer's can start with `~`. It follows the agent's rule for data that isn't private.

### When nobody is there

A trigger's call that needs to ask is paused, not refused. The question waits in the
notifications column.

- **It pauses when** private data is about to leave, or a change follows outside text. Reading alone never pauses it.
- **Attaching says so first**, naming each call that will pause, and whether that is every time or once it has read something private or from outside. It offers the grant there too.
- **A grant made ahead** lets such a call through. It covers one attachment, so one agent and one version of each program, and names one destination and its sources. Anything else held makes it ask. It never covers a destructive change.
- **What is approved is that one call**, with the input it had. At most one waits per trigger, since it has one run at a time. Its age is shown, and it expires.

### Order of work

Behaviour stays the same through step 3. The scenarios must pass unchanged after each.

1. **Done 2026-12-16.** `Labels` per source, in `policy/labels.ts`. Private data still makes everything mixed with it count as private.
2. **Done 2026-12-16.** `Signal` and `Receiver`, in [runs](../runs/README.md#handing-over). A receiver has a list of checks, not one `accepts`, since a call that both sends and changes asks two questions. A run stopped by a time limit sends no last signal, so its labels come from the run. Triggers are the first to act on a signal's own labels.
3. **Done 2026-12-16.** `Invoker`, in `runs/invoker.ts`. An agent is a `Principal` and holds nothing; its conversation, its views and their runs are invokers. A directory is still `reaches`, by group: granting one capability at a time can come later.
4. **Done 2026-12-16.** Triggers, the first new kind, in [triggers](../triggers/README.md). The runtime needed no special case: a trigger is one more `Invoker`, attaching is one more `Receiver`, and the labels on a signal start each run. A call that has to ask waits beside the log.
5. **Done 2026-12-17.** Grants made ahead, in `grants.ts`, offered when attaching.
6. **Declassifiers written by agents done 2026-12-17**, in `declassify.ts`. The runtime needed one more `Receiver`, and the conversation's read rule then applies to the result as to any other. Messages between agents are next.

The prompts, the commands and the capability files stay as they are through step 3.

## Trying it on what comes next

| | Invoker | Receiver | New rule needed |
|---|---|---|---|
| Camera | you, or a view | your screen | none; the agent gets no picture |
| A trigger that notifies | the trigger | your screen | attaching asks |
| A trigger that wakes an agent | the trigger | a conversation | its read rule, and a budget of turns |
| One agent asking another | a conversation | another conversation | the message counts as outside text |
| Stored data | | a capability that also holds labels | not decided, see below |

If a feature doesn't fit, stop and decide its rule first.

## To decide

1. **May a trigger start work that starts more work?** Agents waking agents can loop. Suggested: a run keeps the chain of what started it, with one budget for the whole chain.
2. **Should stored data keep its labels?** Suggested: not yet, until there is a real case to design against. If so, the label belongs on the stored data, not on whatever reads it.
3. **May a fresh conversation learn small facts about an older program?** Today it can learn that one exists, has type errors, and some of the capabilities it imports. Suggested: accept it, and say so here.

Decided:

- 2026-12-15: after `/fresh`, a view that is still open stays open and keeps its labels.
- 2026-12-16: a program runs with its invoker's reach, not its author's. More than that takes a grant from you.
- 2026-12-16: a grant covers one agent, not the program wherever it is used.
- 2026-12-16: with nobody there, a call that asks is paused, and a grant can be made ahead.
- 2026-12-16: a question nobody answers expires after 24 hours, with a notification saying so, and the trigger goes on with its next value. It should last through a restart once attachments do, which isn't built.
- 2026-12-17: a grant never covers a destructive change. Those ask every time.
- 2026-12-17: "always" for a declassifier covers one input. Another asks again, which closes finding 3 for code you didn't write.

Pinned: a reviewer, a model with no context and no tools. It could explain a program when
you are asked for a grant, or turn outside text into one of a few fixed answers. It
wouldn't clear labels on its own judgement, since the text it reads can mislead it.

When triggers are built, fold this page into the [README](README.md).
