# Programs

Checks the TypeScript an agent writes, and runs it where it can reach nothing but
capabilities.

Policy isn't decided here. A program calls out through the host's `open`, which is
the gate in [runs](../runs/README.md).

| File | Job |
|---|---|
| `programs.ts` | `Programs`: one agent's programs. Saves them and records what each save found |
| `workspace.ts` | The agent's home: its tsconfig, and stubs for the groups it was given and the built-ins |
| `imports.ts` | What a program or view may import |
| `typecheck.ts` | Runs `tsc`, and keeps the errors the agent can act on |
| `hints.ts` | Plain-words fixes for errors models often make |
| `kind.ts` | Reads what a program gives from its types |
| `view-check.ts` | Typechecks a view against what feeds it |
| `transform.ts` | Runs a program on one value, with nothing it may call |
| `output-contract.ts` | Rebuilds the output schema a program declares, so the host can enforce it |
| `bundle.ts` | Builds a program and the sandbox runtime into one script |
| `sandbox/quickjs.ts` | Host side: runs the script in QuickJS, under limits |
| `sandbox/runtime.ts` | Program side: what `a-jit` is inside QuickJS |
| `sandbox/inbox.ts` | Holds a stream's values until the program takes them |

## Words

- **Home**: the agent's folder. Its programs are `<name>.ts`; names with a second dot (`x.kind.ts`, `view.x.tsx`) are working files.
- **Stub**: `.caps/<group>/<name>.d.ts`, a capability declared as the function a program calls.
- **Gives**: `one`, `many` or `none`.
- **Shape**: what a run gives, and its schemas. For a program, what the last save recorded.

## Saving

1. `importsRefused` scans the source. A refused import stops here, before anything is written.
2. `typecheck` runs `tsc` in the home, where only granted groups have stubs.
3. If it passes, two probes run together: `kindFromTypes` for what it gives, and `declaredSchemas`, which loads the program without calling it.
4. The record is `checked` or `broken`. A broken program doesn't run.

Errors in a capability's own file don't count, for a program or a view: the agent can't
fix them, and views are checked without Node's types. The folder's own
`caps/tsconfig.json` is what checks it. Any other error counts, and so does a check
that doesn't finish.

What the agent held when it wrote the program is kept beside the record, and added to
each run ([policy](../policy/README.md), rule 3).

A type error can give away a constant in a file it read. So a program or view can be
built on an older program only if the agent may hold what that one was written from.
Otherwise it is told to run the older one first, where the user can decide.

## Running

1. `bundleProgram` builds one script. Capability imports become calls to the host. If it doesn't build, the error can quote any program it read, so it comes back with their labels.
2. `runInSandbox` evaluates it and hands `start` the host's functions: `open`, `next`, `close`, `sleep`, `log`.
3. The host calls `pull` for each value until the program ends or its signal aborts. Only JSON crosses.

Limits: 128 MiB of memory, 2 s of CPU per entry, 60 s per `sleep`, and 1,024 values waiting in an inbox.

## What may be imported

| | May import |
|---|---|
| A program | `a-jit`, `zod`, `rxjs`, `caps/<group>/<name>`, and programs in its own home |
| A view | React, its setup's modules, and capabilities if its setup lets views call them |

Importing a capability isn't permission to call it: the gate decides that at each call.

## What keeps a program in

| Check | When | Stops |
|---|---|---|
| `importsRefused` | save, before any tool runs | naming a file outside the home |
| `outsideFiles` | after `tsc` | errors that describe a file the scan missed |
| `importRefusal` in `bundle.ts` | every import, when bundling | code from outside the home |
| The gate | every capability call | reaching a capability it wasn't given |

The gate is the boundary for capabilities, and the import checks are the boundary for files.

## Known gaps

- If a capability's output schema itself has a type error, its output can become `any`, and a view of it is checked loosely.
- Two views of one source, checked at the same time, share a working file, so one gets the other's verdict (`view-check.ts`).
- "Gives nothing" is decided twice: by `kind.ts` at save, and again by the `.gives.ts` file in `view-check.ts`.

Open issues across the project are in [ARCHITECTURE.md](../../../../ARCHITECTURE.md#open-issues).
