# Policy

Decides what an agent may read, change and send, and when the user is asked.

Nothing here runs a capability or talks to the user. [Runs](../runs/README.md) asks
these functions, then acts on the answer.

| File | Holds |
|---|---|
| `decide.ts` | Every decision, as pure functions |
| `rule.ts` | The words: a rule, an action, and the strictest of several rules |
| `labels.ts` | `Labels`: the sources something is derived from, what each is labelled, and how two combine |
| `grants.ts` | `Grant`: what the user allowed ahead, and which calls it covers |
| `declassify.ts` | `Declassification`: what an agent's own program may make readable, and how its label comes off |
| `principal.ts` | `Principal`: whose reach and rules apply, an agent's or the user's |
| `containment.ts` | `Containment`: whether a capability is an agent's only way out |

## The three rules

Everything here is a pipe: something goes in, something comes out, and labels say
what went in. Check every new feature against these.

1. **Private data in: calls outside ask.** Even a call with no input, since whether it is made can give something away.
2. **Outside text in: changes ask.** Even where the agent may change things unasked, since the text could have asked for it.
3. **What is written carries what its writer held.** Otherwise storing something and picking it up again would wash the labels off.

The agent is a way out too, since its model may run off this machine. What reaches it
has a rule of its own, `read`.

## Words

- **Label**: `sensitive` (private data) or `untrusted` (outside text that could carry instructions).
- **Labels** (in code, `Labels`): every source something is derived from, with the labels of each. They never change. A conversation, a run and a saved program each hold their own, and a move passes a copy. Elsewhere this is called taint.
- **Subject**: a capability, or one projection of it, as far as policy cares.
- **Rule**: `allow`, `ask` or `deny`. Where several apply, the strictest wins.
- **Grant**: an answer given ahead, for calls made with nobody there. It names one capability, one action and the sources it covers.
- **Declassification**: your yes to what an agent's own program makes of one private source. The result's source is `<group>/<name>#~<program>`.
- **Action**: `read` a run's output, start a `change`, or `send` (call outside while holding private data).
- **Contained**, **open**: a contained agent is driven by a loop of a-jit's own, so it reaches nothing but capabilities. An open one is driven by a harness somewhere else, which may have a shell, a browser or other servers.

## Where labels travel

| From | To | Kept by |
|---|---|---|
| a capability | the run that called it | `Labels.ofRead`, `Run.add` |
| a run | the conversation that received its result | `Conversation.receive` |
| a conversation | the runs it starts, which keep the labels if it starts over | `Run.startedWith` |
| a conversation | a view the agent writes | `viewInvoker`, in `@ajit/runtime` |
| a conversation | a program the agent writes | `Programs.save` |
| a program | its runs, programs that import it, and its build errors | `Programs.bundle` |

A program with no record, such as one saved before these were kept, counts as holding
both labels. Reading it follows the agent's rule for private data, and saving it again
gives it a record.

## An open agent

The three rules assume a capability is the only way out. For an agent a harness drives,
it isn't, so each rule holds as far as a-jit can see:

| | For an open agent |
|---|---|
| The read rule, reach, and every question | Hold in full. What it is never given can't leave. |
| Rule 2, outside text in | It holds outside text from the start, as the source `its own harness`: the harness may have read anything. So every change it starts asks, whatever you allowed, and no "always" is offered. |
| Rule 1, private data in | Holds for its programs, views and triggers, which run here. For what the agent itself has read, it is advice: the harness can send that anywhere. The question about reading says so. |
| Starting fresh | Forgets what it read here. `its own harness` stays, since nothing here can see that a harness forgot. |

Reading `its own harness` is allowed to the open agent, which holds it already, and denied
to any other. A grant ahead can name it, as it names any source of outside text.

## Decision tree: may this call start?

"Holding" means what the run started with and what it has read, together.

```mermaid
flowchart TD
    call([A capability is called]) --> reach{Does the caller reach it?}
    reach -- no --> refuse([Refused])
    reach -- yes --> sends{"Is it external, while<br/>holding private data?"}
    sends -- no --> changes{"Does it change something,<br/>or always need approval?"}
    sends -- yes --> sendRule{Rule for send}
    sendRule -- deny --> refuse
    sendRule -- ask --> sendGrant{Granted ahead?}
    sendGrant -- yes --> changes
    sendGrant -- no --> askSend[/Ask the user/]
    askSend -- no --> refuse
    askSend -- once --> changes
    changes -- no --> run([It runs, and the run holds its labels])
    changes -- yes --> changeRule{Rule for change}
    changeRule -- deny --> refuse
    changeRule -- ask --> changeGrant{"Granted ahead, and not<br/>destructive or always approved?"}
    changeGrant -- yes --> run
    changeGrant -- no --> askChange[/Ask the user/]
    changeRule -- allow --> floor{"Is it destructive, always approved,<br/>or after outside text?"}
    floor -- yes --> changeGrant
    floor -- no --> run
    askChange -- no --> refuse
    askChange -- yes --> run
```

## Decision tree: what does the agent get?

```mermaid
flowchart TD
    ended([A run ends]) --> rule{"Strictest read rule<br/>across its sources"}
    rule -- deny --> withheld([Withheld: the user sees how it ended])
    rule -- allow --> given([The agent gets it,<br/>and its conversation holds the labels])
    rule -- ask --> output{Did it give a value?}
    output -- no --> withheld
    output -- yes --> ask[/Ask the user/]
    ask -- no --> withheld
    ask -- yes --> given
```

## Taking "private" off

Two things can: a projection its developer marked not sensitive, and you, for what an
agent's own program made of one source. Nothing an agent writes does it alone.

```mermaid
flowchart TD
    asked([An agent asks with its own program]) --> ready{"Private source, program that calls<br/>nothing, declares its output, and wasn't<br/>written from private data?"}
    ready -- no --> refused([Refused, and told why])
    ready -- yes --> denied{Is reading it denied?}
    denied -- yes --> refused
    denied -- no --> runs{"It ran, and the result<br/>matches what it declared?"}
    runs -- no --> withheld([Withheld: only the user sees why])
    runs -- yes --> always{"Allowed before: this version<br/>and this input?"}
    always -- no --> ask[/Ask the user/]
    ask -- no --> withheld
    ask -- yes --> cleared([No longer private.<br/>Outside text stays outside text])
    always -- yes --> cleared
    cleared --> read([Then the agent's read rule, as for any output])
```

## The rules in code

| Action | When it applies | Rule | Function |
|---|---|---|---|
| read | an agent would receive a run's output | strictest across every source; mixed with private data, all count as private | `Agent.readRules` |
| send | the capability is `external`, and private data is held | asks at least; can be denied, never allowed | `ruleToSend` |
| change | it has an `effect`, or is marked `approval: "always"` | the agent's rule; after outside text, asks at least | `ruleToChange` |

For one capability and one action, `decide` looks in this order:

1. The user's rule for that one capability: an "always" answer, or `/allow`, `/ask`, `/deny`.
2. Otherwise, the agent's own policy.
3. Either way, a destructive change or one marked `approval: "always"` asks at least.

"Always" is offered only where it can be kept and would be followed.

Where the rule comes out as `ask`, `isGranted` says whether the user answered ahead. Only an
attached program has grants, see [triggers](../triggers/README.md#allowing-calls-ahead). A
grant never changes a rule, so it can't turn a `deny` into anything else.

## Order of a call

1. The gate checks that the run reaches the capability, which is what its principal reaches.
2. `ruleToSend`, then `ruleToChange`, each judged on what the run started with and what it has read. What its agent reads later doesn't count.
3. What it read is added to what the run holds.
4. When the run ends, `deliver` applies the read rule. Output the agent receives is added to its conversation; a withheld run adds nothing.

## Known gaps

- **Containment is all or nothing.** A chat app with no shell is far nearer to contained than a coding agent, and both are `open`.
- **Where an agent's model runs is still one setting for all contained agents** (`Agents.model`). An open agent's always counts as off the machine.
- **An allowed declassifier is a narrow channel.** "Always" lets later results through without asking, though you see each on your screen, and the agent also learns whether there was one. The schema says how much each can carry, and the question warns where it can be free text.
- **Capabilities that store data.** a-jit can't see inside one, so private data saved to a local capability comes back with only the labels its developer gave it. A view already open can read it there and send it out without asking. Mark such a capability `sensitive`, and `untrusted` if it can hold outside text.

Open issues across the project are in [ARCHITECTURE.md](../../../../ARCHITECTURE.md#open-issues).
