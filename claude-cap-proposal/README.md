# Proposed capabilities

17 capability definitions for a-jit, in the `caps/<group>/<name>.ts` layout.
Schemas, labels and projections are real; every `run` throws `Not wired yet:`
and names the integration it needs. They typecheck against `@ajit/core/define`
and load with `loadCaps`, so the catalog, the selection eval and program
typechecks work before anything is wired.

To try them: copy `caps/` over your own `caps/` (or set `AJIT_CAPS`), or merge
them into `evals/caps` with fixture `run`s to put them in the selection eval.

## Shared nouns (`_types.ts`)

Capabilities combine when one's output fits another's input. `Place`, `Room`,
`Zone`, `Door`, `Camera`, `TimeRange`, `At` and `SnapshotRef` are shared, so
those joins typecheck without conversion. `Place` uses `latitude`/`longitude`,
like `weather/hourly`, so `weatherHourly({ ...place, hours: 6 })` checks.

## The catalog

| Capability | Kind | Labels | Readable projection |
|---|---|---|---|
| `context/attention` | stream | sensitive | `present` (at the screen or not) |
| `context/focus` | stream | sensitive | `activity` (coding, meeting, …) |
| `context/call` | stream | — | |
| `home/occupancy` | stream | sensitive | `occupiedRooms`, left sensitive on purpose |
| `home/whereami` | stream | sensitive | |
| `home/lights` | request | mutating | |
| `home/lock` | request | mutating | |
| `home/unlock` | request | destructive | |
| `camera/detections` | stream | sensitive | `seen` (label, camera, zone, time) |
| `camera/snapshot` | request | sensitive | for views and notifications |
| `audio/events` | stream | — | |
| `calendar/events` | request | sensitive | `busy`, `areas` (about 10 km) |
| `voice/say` | request | external (heard by the room) | |
| `notify/send` | request | — (LAN ntfy) | |
| `model/classify` | request | — | quarantined model, label-only answers |
| `model/extract` | request | — | quarantined model, typed fields |
| `geo/resolve` | request | — (local geocoder) | |

## Boundaries written into the definitions

- **Answer the question, don't hand over the feed.** `audio/events` gives sound
  labels and has no field that could hold speech. `camera/detections` gives
  events with an opaque snapshot handle, not video. A field that doesn't exist
  can't be leaked by a program, a view or an injected agent.
- **No identities of other people.** Occupancy says a room is occupied, not by
  whom; detections say "person", never who. Sensing about the user
  (`attention`, `focus`, `whereami`) is self-tracking; sensing other people is
  where it becomes surveillance.
- **Readable only if harmless to an attacker.** With an injectable agent, a
  projection is safe to mark `sensitive: false` only if it would be harmless
  sent out. "Nobody is home" isn't, so `occupiedRooms` stays sensitive.
- **Split capabilities where the labels differ.** `lock` and `unlock` are
  separate because only unlocking should always ask.

## Combinations (sketches, not typechecked)

**Interruptibility**: one program that every proactive behaviour goes through.
All of its inputs are readable projections, so it costs nothing to run and the
agent can read its output.

```ts
import { combineLatest, from, map } from 'rxjs';
import { present } from 'caps/context/attention';
import { activity } from 'caps/context/focus';
import contextCall from 'caps/context/call';

export default function () {
  return combineLatest([from(present()), from(activity()), from(contextCall())]).pipe(
    map(([{ atScreen }, { activity }, { inCall }]) => ({
      channel: inCall ? 'hold' : activity === 'meeting' ? 'notify' : atScreen ? 'notify' : 'speak',
    })),
  );
}
```

- **Door**: `camera/detections` (person, front door) + interruptibility →
  `notify/send` with the snapshot, or `voice/say` "someone's at the front door",
  or hold until the call ends.
- **Leaving home**: `home/whereami` turns `away` and `home/occupancy` says
  nobody is home → `home/lights` off and `home/lock`, approved once when the
  trigger is scheduled. Unlocking on arrival stays a key press.
- **Alarm while away**: `audio/events` smoke or CO + `whereami` not home →
  urgent `notify/send` with a snapshot from each camera.
- **Morning brief**: `calendar/events#areas` → `weather/hourly` for each area
  (no prompt, since areas aren't sensitive) + `calendar/events#busy` + news run
  through `model/classify` for relevance → a view.
- **Focus guard**: `focus#activity` is coding and `calendar#busy` is free →
  low-urgency notifications wait and go out together when `attention#present`
  has been false for five minutes.

## Runtime notes found while writing these

- `zod-source.ts` prints `z.string().datetime({ offset: true })` as
  `z.string().datetime()`, so the agent sees a stricter format than the one
  enforced.
- `voice/say` borrows `external` because there's no label for "heard by others".
  An `audible` label, treated like `external` for sensitive data, would say it
  directly.
- `model/classify` and `model/extract` are only a full defence once untrusted
  output (web, news, email) is withheld from the agent by default, so the
  agent works with it through these instead of reading it.
