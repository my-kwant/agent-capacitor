# Capability

What a developer writes to give agents access to something, and how it is loaded
and run.

This group depends on nothing else in `core`.

| File | Job |
|---|---|
| `define.ts` | `request`, `stream` and `action`, and the types programs see |
| `catalogue.ts` | Loads `caps/<group>/<name>.ts` into `CatalogueEntry`s |
| `invoke.ts` | Runs a capability, checking its input and every value |
| `zod-source.ts` | Prints a zod schema as zod source |
| `target.ts` | Reads and writes names |
| `built-ins.ts` | Lists the capabilities that come with a-jit, one file each in `built-in/` |

## Kinds

| Written with | Gives | `run` returns | Has an `output` |
|---|---|---|---|
| `request` | `one` | a promise | yes |
| `stream` | `many` | an async iterable | yes |
| `action` | `none` | a promise of nothing | no |

A stream that ends without a value still gives `many`.

## Built in

The group `a-jit` comes with every agent: it isn't given with `/new`, and a folder of
that name in `caps/` isn't loaded. It has one capability so far.

| | |
|---|---|
| `a-jit/notify` | Shows the user a notification. The same `key` updates one instead of adding another |

The gate runs it, since only the gate knows who is calling ([runs](../runs/README.md#notifications)).

## Labels

Forgetting `external` fails safe. Forgetting `sensitive` doesn't: private output has to
be marked.

| Label | Says | Default |
|---|---|---|
| `effect` | it changes something: `none`, `mutating` or `destructive` | `none`; `mutating` for `action` |
| `sensitive` | its output is private | `false` |
| `external` | its input leaves the local network | `true` |
| `untrusted` | its output is outside text | same as `external`; `false` for `action` |
| `approval` | `always`: ask before every run | `policy` |

What they lead to is in [policy](../policy/README.md).

## Projections

A projection is a narrower view of a capability's output, with its own schema and
its own `sensitive`. Marking one `sensitive: false` lets an agent read it without
being allowed the capability. The agent picks the input, so do this only where the
view is harmless for any input, or on a capability that takes none.

## Names

| Form | Means |
|---|---|
| `<group>/<name>` | a capability |
| `<group>/<name>#<projection>` | one projection of it |
| `caps/…` | either of those, where a program's name could also appear |
| anything else | a program |

## Schemas as text

`zodSource` prints each schema once. The agent reads that text and its programs run
it, so the two can't differ. `.describe()` reaches the agent; code comments don't.
`.refine` and `.transform` aren't printed, but the host still enforces them, because
it parses with the real schema.

## Known gaps

- `external` implies `untrusted`, so reading even a forecast makes later changes ask.

Open issues across the project are in [ARCHITECTURE.md](../../../../ARCHITECTURE.md#open-issues).
