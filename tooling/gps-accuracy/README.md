# GPS detection accuracy

Measures how well the GPS import finds take-offs, landings, touch-and-goes, flights, airports and night time, and fails when a change makes it worse. It runs the real code (`lib/track-processing.ts`, `lib/civil-twilight.ts`, `lib/airport-catalog.ts`) without a database or network.

**Rule: measure first, change second.** The baseline describes the detector as it is, including its faults.

## Run it

```bash
npm run test:gps-accuracy    # measure, then compare with the baseline; about 2 minutes
```

The exit code is 0 when nothing got worse, 1 on a regression and 2 when the two measurements are not comparable. It is not part of `npm test`.

Results go to `results/` (ignored by git): `current.summary.txt` has the tables, `current.rows.json` every single run. The baseline tables are in [baseline.summary.txt](baseline.summary.txt).

For anything else, call the scripts directly:

```bash
run() { node --experimental-strip-types tooling/gps-accuracy/run.mjs "$@"; }

run --only=glider --seeds=3                    # some scenarios, tables on screen
run --quiet --detector=./my-detector.mjs       # another detector; see detectors/production.mjs for the shape
node tooling/gps-accuracy/gate.mjs a.summary.json b.summary.json
```

### Held-out check

A detector can be tuned to fit the default flights. Before accepting a change, also compare it on flights with other airframe speeds and 50 % more noise. Run this once before the change and once after it, with different `--out` names, and give both summaries to `gate.mjs`:

```bash
run --quiet --perturb --seeds=8 --noise-position=6 --noise-altitude=12 --out=tooling/gps-accuracy/results/heldout-before
```

## What is measured

- 55 labelled scenarios (`scenarios.mjs`) × 12 ways of recording them (`sampling.mjs`) × seeds 1 to 12 = 7,920 runs. The seeds are fixed, so the same code always gives the same result.
- The simulator (`sim.mjs`) knows the true lift-off and touchdown times. An intermediate landing (touch-and-go, stop-and-go, taxi-back) counts as found when a detected one lies within 60 s or three sampling intervals, whichever is longer. Go-arounds and low passes are not landings.
- Ten of the scenarios (`REAL_PATTERNS`) rebuild what goes wrong in real ADS-B exports: a coverage gap around the touchdown, altitude 0 used as an "on the ground" flag, height changes and low approaches far from any airfield, a full stop hidden in a gap, and a log that starts or ends in flight. They are generated, not traced.
- A *possible* landing, which the review only asks the pilot about, counts neither as found nor as false. It is reported as "asked", and "shown" is the recall including such questions.
- "Complete aeroplane logs" are the 43 scenarios of powered aeroplanes flying between airfields. Gliders, helicopters, a balloon, truncated logs and a log that continues in a car are only in "all scenarios".
- 12 short tracks from the repository's unit tests (`repository-tracks.mjs`). One is a known miss.

`gate.mjs` compares each sampling, for both groups, and each of the `REAL_PATTERNS` scenarios:

| Metric | May get worse by |
|---|---|
| touch-and-go precision, recall and "shown", exact landing count, number of flights, departure and arrival airport | 0.02 |
| 95th percentile error of take-off and landing time | 5 s |
| 95th percentile error of air time | 0.5 min |
| invented take-offs and landings (a time for something that is not in the log) | 0 |

It also fails when the detector throws or gets a repository track wrong that it used to get right. When a time or precision becomes unknown for a whole sampling, it only prints a note, because not guessing can be the right answer. It does not check the other single scenarios, block time, night time or wrongly chosen airports. Compare those in the tables.

## Change the baseline

Only do this for an intended change: an improvement that should become the new minimum, or a changed scenario, seed count or noise model.

1. Run `npm run test:gps-accuracy` and read every `WORSE` and `note` line.
2. Run `node tooling/gps-accuracy/gate.mjs --accept`. It copies the last result over the baseline.
3. Commit the baseline together with the change and explain in the message what got better or worse.

Never change the simulator and the detector in the same commit. Nobody could tell which one moved the numbers.

## Limits

- **This is not a real-world accuracy figure.** Flight paths, noise and ADS-B coverage are simulated from assumptions. Never quote these numbers to users.
- It is good for comparing two detectors and for proving mechanisms, for example that detection depends on the number of points instead of on time.
- True night time comes from the same solar formula as the product, so an error in that formula would not show.
- The scenarios say nothing about how often each case happens in practice.

Real tracks with known landing counts are still needed. They are private pilot data: never commit one unless its position and time are shifted and everything that identifies the pilot, aircraft, device or file is removed. Until then, keep them outside the repository. To add a cleaned one, append it to `TRACKS` in `repository-tracks.mjs`.
