# ajit architecture

`ajit/` started as a fork of `a-jit/proto` and is now a working slice of
`a-jit/docs/design.md` in its own right. This file records what is built, as of
2026-12-11, and a review of where it diverges from the design.

## The idea in one paragraph

A developer writes **capabilities**: typed functions with zod input and output
that reach the real world. **Agents** never call them directly. An agent writes
a small TypeScript **program** that composes capabilities. The program is
typechecked against the real zod types, then run in a QuickJS sandbox. Each
capability call is checked against the agent's **policy**, and the run records
whether it touched sensitive data (its **taint**). That taint decides whether
the program's output goes back into the agent's context or only to the user's
screen. The screen can show it as a JSON tree or as a Preact **view** the agent
wrote but never sees the contents of.

## Request flow

```
page.html ──POST /input──▶ server.ts (command parser)
    ▲                          │ @agent text
    │ SSE /events              ▼
    │                     agent.ts  converse(): model ⇄ tools, ≤16 steps
    │                          │
    │      write_program ──────┼──▶ programs.ts  save → tsc -p tsconfig.<name>.json
    │      run_program  ───────┼──▶ session.collect ─┐
    │      show_view    ───────┼──▶ views.compileView + session.startView ─┐
    │      ask          ───────┘──▶ session.prompt   │                     │
    │                                                ▼                     ▼
    │                                session.run(who, owner, name)
    │                                  ├─ "caps/x/y" → invoke(cap) directly
    │                                  └─ program   → programs.bundleProgram (esbuild)
    │                                                 → sandbox/quickjs.runInSandbox
    │                                                     __open/__next/__close
    │                                                         ▼
    │                                  open(): capsFor(who) · clear() policy prompts
    │                                          · taint · invoke(cap.invokable)
    │                                                ▼
    │                                session.mayRead(taint, policy) → output | schema
    └──────────── Session.emit(PageEvent) ◀──────────┘
```

## Modules

| File | Role |
|---|---|
| `define.ts` | The one contract: `request` / `stream` / `event` → `Invokable`. It also declares (types only) `call` and `values`, which programs use. |
| `invoke.ts` | Host side: turns any invokable into an `AsyncGenerator`. It parses input before `run` and each value after. |
| `registry.ts` | Loads `caps/<group>/<name>.ts`. A text scan slices out the zod source of `input`/`output`, plus the `const X = z…` declarations they use. `capModule` builds the stub a program imports in the sandbox. |
| `programs.ts` | Writes a program to `.proto-home/<agent>/`. Writes a per-program tsconfig whose `paths` map only granted groups, runs `tsc`, and records broken programs. Bundles with esbuild, redirecting `a-jit` to the sandbox runtime and `caps/*` to stubs. |
| `sandbox/quickjs.ts` | QuickJS runtime: 128 MiB memory, a 2 s CPU slice per entry, no `Date`, no `Math.random`. Three host functions bridge async iterators. Values cross as JSON. |
| `sandbox/runtime.ts` | `a-jit` as seen inside QuickJS: the same factories, `call`/`values`, and `__start`/`__pull`, which the host drives. |
| `session.ts` | All state and policy: agents, the event log, prompts, `run`, `clear` (effect and exfiltration prompts), `mayRead` (read policy), `collect`, `startView`. |
| `agent.ts` | The system prompt (capability listing with copyable usage snippets), the 4 tool schemas, the conversation loop, and tool dispatch. |
| `views.ts` | Bundles agent TSX with Preact into a CSP-locked `srcdoc` iframe (`default-src 'none'`). Values arrive by `postMessage`. |
| `server.ts` | HTTP: `/`, `/events` (SSE), `/input`, `/answer`. Also the shell command parser (`create agent`, `policy`, `ls`, `cat`, `run`, `ps`, `kill`). |
| `models.ts` | An OpenAI-compatible client, and a scripted model that plays 5 canned flows. |
| `page.html` | The terminal UI: log, JSON tree, prompts (digit keys answer them), views. |

## What the framework gives

**To capability authors**
- One factory call per capability: a description, zod I/O, and three flags:
  - `effect`: none, mutating or destructive
  - `sensitive`: the output is private to the user
  - `external`: the input leaves the local network; defaults to true, so a
    forgotten flag fails safe
- Input and output are validated at the host boundary on every call.
- The zod they wrote is shown to agents verbatim. No JSON Schema is involved.

**To agents**
- Typed composition: the zod types flow into `call`/`values`. `x.output` can be
  reused, extended or picked, so a type error teaches without showing data.
- Plain-language hints after common type errors.
- Capabilities can be run or viewed directly, with no wrapper program.
- Views that can show data the agent may not read.

**To the user (root)**
- Per-agent capability groups, and a policy covering three things: reading
  non-sensitive output, reading sensitive output, and mutating calls.
- Every prompt offers once, always for this agent, or no. "Always" is not
  offered for destructive calls.
- Sensitive data flowing into an external input always asks.
- `create agent` warns when an agent can both read outside content and make
  changes.
- Output is always shown to the user, whether or not the agent may read it.
- `ls`, `cat`, `run`, `ps` and `kill` over a virtual `/caps` and `/home`.

**Isolation**
- Programs have no host access except the three bridge functions, no clock and
  no randomness.
- They run under CPU and memory limits.
- Views have no network.

## Review

### Direction

The direction is right, and the fork has simplified the design in good ways.
Keep these choices and write them back into `design.md`:

- **Gate every capability call, and don't infer a program's effect.** The design
  says a program's `effect`/`sensitive`/`external` are taken from what it calls.
  The code doesn't need that: `clear()` checks each call as it happens, and
  taint accumulates per run. That is simpler and more precise.
- **Running a capability directly replaces most pipes.** `run_program("caps/x/y")`
  plus programs for everything else covers what `a | b` was for. I'd drop pipes
  from the design rather than build them.
- **tsc per save, no language service.** One typecheck takes about 150 ms with
  TypeScript 7, which removes design risk #3.
- **Optional `output`/`description` for programs**, plus usage snippets and
  error hints, makes it much easier for a model to get a program to typecheck.
  This is the most valuable recent change.
- **A separate `write_program` tool** (four tools, where the design has three).
  It gives typecheck feedback before anything runs, and that is worth the extra
  tool.

### Bugs found (1–3 reproduced with a probe script; 4–5 from reading the code)

1. **Approvals auto-decline after 4 s.** `collect()` starts its 4 s abort timer
   before the program runs. A mutating or exfiltration prompt raised mid-run is
   tied to that signal, so if the user takes more than 4 s to click, the action
   becomes "The user declined". `@sysadmin restart the NAS` hits this. Fix:
   pause the timer while a prompt is open, or apply the timeout only to
   collecting stream values.
2. **Errors leak withheld data.** A program can
   `throw new Error(JSON.stringify(await call(shares)))`. The message reaches the
   agent through `runTool`'s `{ error }`, whatever `readSensitive` says. This
   breaks the design rule "Errors must not carry values". Fix: when the run's
   taint is sensitive and `mayRead` would refuse, replace the message with a
   generic one, plus a location or type if that's useful.
3. **Programs can import outside their home.** esbuild resolves relative
   imports freely. A program can import `../../src/caps/nas/shares.ts`, an
   ungranted group's file (this was verified bundling and running), or
   `../<other-agent>/x.ts`. Real capabilities usually fail in QuickJS because
   they need `fetch` or `process`. But pure ones run inside the sandbox with no
   policy check and no taint, and cross-agent imports break "agents are
   isolated". Fix: an esbuild `onResolve` that allows only `a-jit`, `zod`,
   `caps/*` and `./` inside the owner's home, and the same restriction in the
   generated tsconfig.
4. **A slow request looks like empty data.** When `collect()` times out on a
   `request` program, `runInSandbox` returns quietly, `values` is `[]`, and the
   agent receives `output: []` as if it were real. Throw or flag `timedOut`
   instead.
5. **Long-running views leak memory.** In `quickjs.ts`, every `__next` adds a
   `QuickJSDeferredPromise` to `deferreds`, and they are disposed only when the
   run ends. Dispose each one, and remove it from the set, once it settles.

Smaller:
- A stream program that calls a mutating or external capability in a loop
  prompts on every iteration. This is open question #2 in the design and is
  worth deciding soon.
- `Session.history` grows without bound. A reloaded page re-mounts every past
  view, including views whose program has ended; they show "loading" forever.
- `schemaParts` takes the first `\n input:` after `export default`. If `output`
  comes first and contains a field named `input`, it slices the wrong thing.
  Cheap guard: at load, evaluate the extracted source with zod and compare it to
  the real schema. If they differ, skip the capability, or fall back.

### Redundancies and simplifications

- **The two ways to turn an invokable into a stream.** `invoke.ts` and
  `sandbox/runtime.ts#local` implement the same request/stream/event
  normalization and the event queue twice. The defaults are also repeated, in
  `define.ts#common` and `runtime.ts#definer`. Fix: move both into one
  dependency-free `contract.ts`, imported by `define.ts`/`invoke.ts` and bundled
  into the runtime.
- **`runtime.ts` `__stop`** is never called. Remove it, or call it on abort
  before disposing.
- **`Capability.schemaSource`** can always be derived from `schemas`; keep one.
- **`describeCap`** calls `await readFile(...)` and ignores the result. Remove
  it, along with the `CAPS_DIR` import.
- **Three names called `ROOT`.** `session.ROOT` is the user;
  `programs.ROOT` and `views.ROOT` are directories. Rename the directory ones
  `PROJECT_DIR`. `PROTO`, `.proto-home` and `AJIT_PROTO_PORT` are leftovers from
  the fork.
- **`TARGET` in `agent.ts`** restates `PROGRAM_NAME`; build it from that.
- **The server makes its own ids** (`r${Date.now()}`); use the session's
  `nextId`.
- **Duplicate tsconfig.** `src/tsconfig.json` is identical to the root one. The
  root one includes `examples/` and `.proto-home/`, so `tsc -p .` fails (the
  examples import `"ajit"`, which doesn't resolve). Its exclude path
  `sandbox/runtime.ts` is also wrong from the root. Keep one, with
  `include: ["src"]`.
- **Duplicate examples.** `examples/host/telemetry.ts` is a near copy of
  `caps/host/telemetry.ts`. `examples/brave/news.ts` is a better real
  implementation (POST, `freshness`, `breaking`) of `caps/brave/news.ts`. Fold
  it into the capability and keep the mock as the no-key fallback. Then delete
  `examples/`, or make it resolve.
- **package.json:**
  - `inquirer`, `dotenv` and `@modelcontextprotocol/server` are unused
    (`loadEnvFile` replaced dotenv).
  - `systeminformation` is used at runtime but listed under `devDependencies`.
  - `main`/`types`/`exports`/`bin` point at a `dist/` that nothing builds.
  - The script named `run` makes the command `npm run run`; call it `dev` or
    `start`.
  - `test` is a stub.
- **README** still says it "shares nothing with `src/`" and links
  `../docs/design.md`, which doesn't exist here.

### Worth adding next

- **A headless test** that drives `Session` with `scriptedModel` and a stub
  that answers prompts. Those two pieces already make an end-to-end harness;
  cover each of the bugs above with it.
- **Split `server.ts`** into the HTTP transport and `commands.ts`, so the
  command set (open question #4) can change without touching transport code.
- **Design features not built yet:**
  - `useData(key)` and named actions in views (each view is fed by one program
    today)
  - the `suggest` ask
  - the "25m" approval scope
  - suggesting a policy change after the same answer is given repeatedly
