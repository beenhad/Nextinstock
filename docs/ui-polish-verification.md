# UI polish verification

Verified locally on 2026-10-22, on `codex/agent-readiness`. Next.js / React with the incumbent plain CSS and visual identity. Test data and an isolated SQLite/image folder were used throughout. The eBay fixture blocked external writes; its call log contains only GetItem, GetUser, and GetUserPreferences.

## Changes

| Severity | Area | Before | After |
| --- | --- | --- | --- |
| High | Operating state | Settings claimed checks were on while the watcher was stopped; credential presence implied a verified connection | Shared listing states reflect watcher health, account verification is explicit, and setup/worker blockers have a recovery path |
| High | Queue integrity | Adding inside a line required a second reorder request; rapid edits could arrive out of order | Anchored insertion is atomic and replayable; task writes are serialized and polling protects pending edits |
| High | Editing | Invalid prices silently reset; Escape could commit the draft; uploads silently ignored or truncated files | Explicit price/precision errors, Escape discards the draft, visible save feedback, and photo validation/removal |
| High | Narrow-screen controls | Add lost its accessible name; timing labels disappeared; a zero-stock tile could still say Live | Named controls, visible timing and Add labels, and explicit sold-out state |
| Medium | Flow and hierarchy | Icon-only task actions, oversized mobile photos and builder whitespace, unhelpful empty searches | Named actions, compact mobile editors, complete search recovery, and multiline condition notes |
| Medium | Activity and settings | Activity lacked task context/filtering and hid dates on phones; setup details dominated Settings | Linked task context, severity filters and timestamps, clearer settings summaries with setup details in a disclosure |
| Medium | Recovery and motion | OAuth outcomes were ignored and interrupted view transitions could log an error | OAuth returns open Settings with an actionable result; skipped animation promises are handled; layout-property transitions and idle pulsing were removed from the release line |

## Evidence

- `npm test`: 46 passed, zero failed. New regression coverage includes insertion/replay/stale anchors, watcher labels, listing URLs, holds, and price precision.
- `npm run check`, the final production build, and `git diff --check` passed.
- Desktop/tablet/phone review at 1440, 960, 390, and 320px; no horizontal document overflow at either phone width.
- Browser flows: no-results search and recovery; pasted listing URL lookup and creation; photo upload/removal and copy creation; invalid price rejection, Escape, and saved price readback; stack growth; manual test check; pause/resume; activity filters; navigation; expired OAuth recovery.
- Local HTTP readback confirmed the saved price, paused task, six-copy queue, uploaded JPEG dimensions/content type, schema endpoint, and incomplete-OAuth setup redirect.
- Fresh navigation on the final build produced no console errors or warnings. Public landing and setup guide were also inspected; the hero keeps its visual-only behavior.
- One mechanical design scan was run. The release-line layout animations were fixed. Incumbent typography, the small copy illustrations, and warnings in older unused tool styles were preserved to avoid a concealed redesign.

## Boundary

Local UI and fixture/API validation passed. Fresh seller OAuth consent, real Discord delivery, and an independently verified live eBay handoff remain separate operational proof. No production listing was revised, and this branch has not been pushed or deployed.
