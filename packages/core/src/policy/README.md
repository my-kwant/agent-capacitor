# Policy

Decides what an agent may read, change and send, and when the user is asked.

Nothing here runs a capability or talks to the user. [Runs](../runs/README.md) asks
these functions, then acts on the answer.

| File | Holds |
|---|---|
| `decide.ts` | Every decision, as pure functions |
| `rule.ts` | The words: a rule, an action, and the strictest of several rules |
| `taint.ts` | What data carries: its labels and sources |
| `principal.ts` | Who is asking: the user, an agent, or a view |

## Words

- **Label**: `sensitive` (private data) or `untrusted` (outside text that could carry instructions).
- **Held**: the labels and sources something is derived from. A run gathers its own (`Taint`), and a conversation keeps what the agent has read.
- **Subject**: a capability, or one projection of it, as far as policy cares.
- **Rule**: `allow`, `ask` or `deny`. Where several apply, the strictest wins.
- **Action**: `read` a run's output, start a `change`, or `send` (call outside while holding private data).

## The rules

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

## Order of a call

1. The gate checks that the principal reaches the capability.
2. `ruleToSend`, then `ruleToChange`, each judged on what the run and its principal hold together.
3. The read is recorded on the run's taint.
4. When the run ends, `deliver` applies the read rule. Output the agent receives is added to its conversation; a withheld run adds nothing.

## Known gaps

- A view's calls don't count what its agent held when it wrote the view.
- `/fresh` clears a conversation's labels, but the agent's programs keep any data written into them.

Both are in [ARCHITECTURE.md](../../../../ARCHITECTURE.md#open-issues).
