# GPS detection and ADS-B import: starting points

Notes from 2026-12-25. Check them against the code and the providers' current terms before relying on them.

## Touch-and-go detection (`lib/track-processing.ts`)

Read from the code, not yet proven with real tracks:

- Several windows count points, not seconds (`index-10` to `index+10`, the 5-point speed median, merging candidates less than 8 points apart). A 1 s GPS log and a 5-30 s ADS-B track therefore get very different treatment. `ROADMAP.md` already lists time-normalised evidence as research.
- `TOUCH_AND_GO_MAX_SPEED_KMH` is 145 (about 78 kt) for every aircraft, so faster types can be missed.
- An altitude-based candidate needs a 30 m descent and a 30 m climb, but nothing checks for a runway. A low pass or a go-around may look the same. `data/airports.csv` has airport positions and elevations but no runway geometry.
- `localParts()` always uses Europe/Prague. Find out where that reaches stored values.

Tests to keep green: `tests/track-processing.test.ts`, `tests/v351-gps-tg-reliability.test.ts` and `tests/v1381-gps-detection.test.ts`. The second holds real false positives that were fixed before.

Measure before tuning. Build a labelled set (full-stop landings, touch-and-goes, go-arounds, low passes, circuits, sparse ADS-B, helicopters, gliders), record misses and false detections for the current code, and accept a change only if it improves both or the trade-off is explained. Ask the owner for real tracks with known landing counts. Synthetic tracks alone prove little. Real tracks are private pilot data, so commit only versions with shifted position and time and no identity.

Results stay suggestions that the pilot confirms. They never become certified evidence on their own (`ARCHITECTURE.md`, `docs/REGULATORY.md`).

## ADS-B import by registration

Goal: the pilot types a registration, picks one of the aircraft's recent flights, reviews it and saves it. It must feed the existing GPS review flow and `normalizeFlightDraft()`, not a parallel one.

Provider research, documentation only. No API was called and coverage of small aircraft is unknown:

| Provider | Fit | Main limits |
|---|---|---|
| Flightradar24 API | Registration lookup, flight list, timed track with altitude | From $9 a month (30 days of history). Raw data must be deleted after 30 days |
| FlightAware AeroAPI Standard | The same, with history back to 2011 | $100 a month minimum. Consumer apps only. Raw data for at most 30 days |
| OpenSky | Needs the ICAO24 hex address. Track endpoint is experimental | Commercial use appears to need a written licence |
| adsb.lol | Open data (ODbL), whole-day archives by hex | No flight list. Share-alike terms need review. Heavy processing |
| ADS-B Exchange, airplanes.live, adsb.fi | Poor | Free access is non-commercial, or history is missing |

Official pages: `fr24api.flightradar24.com/docs`, `flightaware.com/commercial/aeroapi`, `openskynetwork.github.io/opensky-api`, `api.adsb.lol/api/openapi.json`.

Settle with the owner before building:

1. Provider and budget, and whether its terms allow showing the track to users and **permanently keeping** the flight and track in a logbook. A 30-day limit conflicts with storing tracks as the app does now.
2. Coverage. Try 5-10 registrations the owner chooses. Low-level circuits at small airfields are often not received, so touch-and-goes may be missing. File import stays.
3. Privacy. Any user could look up any aircraft. Decide whether to limit lookups, for example to aircraft in the pilot's own list.

Design constraints: one small provider interface, calls only from the server, key in an environment variable, authenticated and rate-limited per user, strict input validation, timeouts and size limits, clear states for "not found", "no coverage" and "provider down". Gaps and missing values stay missing. The pilot's name or account never goes to the provider.
