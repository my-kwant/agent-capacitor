# Contributing to a-jit

Thanks for looking. a-jit is a research prototype, so the most useful
contributions are ones that test an idea and say what they found.

## Before you start

For anything bigger than a fix, open an issue first and say what you want to
change and why. [design.md](design.md) records what was decided and what is
still open; [ARCHITECTURE.md](ARCHITECTURE.md) says how the code fits
together. Proposals that answer one of the open questions in design.md are
especially welcome.

## Making a change

```bash
npm install
npm run typecheck
npm test
```

Both must pass. Add a test for a bug you fix, beside the code it covers
(`packages/*/test/`, `apps/*/test/`).

If a change touches what an agent sees (the system prompt, the tools, the
capability contract, how views or programs are checked), run the evals
against a model and put the before and after in the pull request:

```bash
npm run eval:authoring -- --trials 3 --label before
npm run eval:authoring -- --trials 3 --label after
```

Results vary from run to run, so say which model, quant and settings you used,
and treat small differences as noise.

## Capabilities

Your own capabilities live in `caps/`, which is git-ignored. The evals ship
their own fixed-data set in `evals/caps`; change it only on purpose, since
the tasks check answers against its data.

## Style

- Names that say what a thing is; small functions; unions over boolean flags.
- Files are grouped by concern, and each group has one `README.md` that explains
  it: the question it answers, its files, its vocabulary, its rules or flow, and
  its known gaps. [`packages/core/src/policy`](packages/core/src/policy/README.md)
  is the model to follow.
- Inline comments are short, and only where a name or the group's README doesn't
  already say it: usually one line, for a reason or a trap. History belongs in
  commits.
- A group's decisions are pure functions in one file. Code that asks, runs or
  stores calls them.
- A group depends on others in one direction, with no import cycles, types
  included.
- Keep agent-facing APIs close to what models already know (plain functions,
  React, zod). The evals showed every bespoke API costing retries.

## License

By contributing, you agree that your contributions are licensed under the
[Apache License 2.0](LICENSE), as section 5 of the license says.
