# Triggers

Programs that go on without the conversation. A trigger is a program, or a stream
capability, that gives many: each value starts a run of the program attached to it.

| File | What it has |
|---|---|
| `triggers.ts` | `Triggers`: attaching, detaching, listing, and one attached pair listening |
| `trigger-receiver.ts` | the question the user is asked, which every attachment goes through |
| `foresee.ts` | which calls will need approval, told before anything runs |
| `patience.ts` | a question waiting with nobody there: one at a time, for 24 hours |
| `turns.ts` | one run at a time, as pure functions: what happens to a value that arrives during a run |

## Attaching

1. Both are resolved. The trigger has to give many, and the program must not.
2. The typecheck says whether the program can take what the trigger gives (`programs/fit-check.ts`).
3. Both are kept as they are now (`Programs.keep`): the bundle, its labels and its source.
4. The user is asked, and shown that source with everything it imports.

What runs is the kept bundle, so saving either program again changes nothing. A program
can only call the capabilities it imports, which are the ones the question names.

The question also says which calls will pause for approval: every time, or only once
something private or from outside has been read. It is worked out from what the programs
import and your rules as they are then, so it can name a pause that never comes, and a
rule you change later changes what asks.

## Allowing calls ahead

Where some of those calls could be allowed ahead, the question offers a third answer:
attach it, and don't ask about them. It lists each grant in full (`policy/grants.ts`): the
capability, whether it may send or change, and the sources its private data or outside
text may come from.

- **It covers this attachment only**: one agent, and the two programs as they were built. Detaching ends it, and attaching again asks again. `/triggers` shows it; the agent isn't told.
- **Holding anything else asks as before**, if it is private and the call sends, or is outside text and the call changes something.
- **A destructive change is never offered**, nor a capability marked `approval: "always"`, nor anything made from a program with no record. The gate refuses to follow a grant for the first two, even if one were made.
- **A `/deny` set later still holds.** An `/ask` doesn't take a grant back: detach it.

## When a call has to ask

The question goes to `GateUi.askLater`, which the app shows beside the log. It takes a
click, not a key or speech: it can come up while you are answering something else. An
attachment has one waiting at a time, and its run waits with it. After 24 hours it counts
as a no, the runtime notifies you, and the trigger goes on with its next value.

## What a run is judged by

- **The trigger's run** starts out holding what the agent held when it called `attach`.
- **Each run it starts** holds what the trigger held when it gave the value, which comes with the signal. The gate adds what the program's author held.
- **Nothing passes from one run to the next**, so one that reads private data doesn't make the next one ask.

## Limits

One run at a time, then a 250 ms rest: starting a sandbox can block the server for about
30 ms. With `keep: 'all'`, 20 values wait at most, and past that the newest is skipped. A
run has 60 s, not counting waits for the user. An agent can have 20 attached.

They last as long as the process, and so do their questions.
