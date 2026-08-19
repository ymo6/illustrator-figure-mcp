# Working in this repository

This is a **fork** of [ie3jp/illustrator-mcp-server](https://github.com/ie3jp/illustrator-mcp-server) (MIT), retargeted from general Illustrator automation to one job: rebuilding scientific figures as editable artwork, with proof that the result is structurally correct.

Upstream gave us hands — 63 Illustrator tools, UUID identity, `note` metadata, PNG export. It had no way to prove a rebuilt figure is *right*. That proof is what this fork adds.

## Do not publish

Upstream's release process (npm publish via CI, MCP Registry, mcpb attachment) does **not** apply here and its `CLAUDE.md` describing it has been replaced by this file. The `npm publish` job has been removed from CI. Do not publish this package, do not tag releases expecting a publish, and do not push to `upstream`.

The `upstream` remote points at ie3jp's repository. Fetch from it to merge improvements; never push to it.

## The two channels

The whole design rests on separating two kinds of evidence:

| Channel | Mechanism | Proves |
|---|---|---|
| Geometry | `audit_figure` — deterministic, read-only | internal correctness: containment, alignment, text fit, connector routing, raster declarations, trace signatures |
| Appearance | `export` to PNG, compared by the model against the reference crop | resemblance |

Neither is sufficient. A traced figure passes every geometric check and is worthless; a good-looking render says nothing about structure. Never let `audit_figure` returning `passed: true` be reported as "the figure is correct" — it means "no hard geometric failure".

## Layout

```
src/jsx/helpers/common.jsx   upstream helpers — keep merges clean, edit sparingly
src/jsx/helpers/sifm.jsx     this fork's helpers (prepended to every tool call)
src/jsx/audit.jsx            the auditor        — loaded on demand
src/jsx/connector.jsx        connector emulation — loaded on demand
src/jsx/sequence.jsx         batched construction — loaded on demand
src/tools/utility/audit-figure.ts
src/tools/modify/{add-connector,reflow-connectors,draw-sequence,raster-gate}.ts
skills/                      the four Claude Code role skills
```

Fork helpers live in `sifm.jsx`, not `common.jsx`, so merging upstream stays a fast-forward. `loadJsxModule(name)` reads `src/jsx/<name>.jsx` on demand, so the big modules are not prepended to all 67 tool calls.

## Rules that are easy to break

**ExtendScript is ES3.** No `let`/`const`, arrow functions, template literals, `Array.prototype.map/filter/forEach/indexOf`, `Object.keys`, `Math.hypot`, `String.prototype.trim`, `JSON`, `Map`/`Set`. Everything is hand-rolled in `sifm.jsx`.

**`ensureUUID()` must run before the first `setNoteMeta()`** on an item. `common.jsx` pins the UUID to `note[0..35]`; metadata written first pushes it off offset 0 and `findItemByUUID` stops resolving. `sifmTag()` does this in the right order — use it.

**Write free text with `sifmSetMeta`, not `setNoteMeta`.** The encoding is `UUID::key=value::key=value`, so a value containing `::` truncates on read — which would silently pass a raster declaration.

**`doc.pageItems` is recursive; `layer.pageItems` and `group.pageItems` are not.** The collector makes one flat pass over `doc.pageItems`; anything walking a group must recurse explicitly.

**Illustrator snapshots `pageItems` within a single script run.** Objects created earlier in the *same* execution are invisible to a later query unless you `app.redraw()` first. `sifmCollect` does this. Without it, `draw_sequence`'s `audit_after` under-reports while still saying `passed: true` — an audit that manufactures confidence is worse than no audit.

**Connectors do not follow their objects.** An arrow is a `PathItem` with no relationship to the box it points at. Bindings live in `note` metadata; `reflow_connectors` re-solves the geometry; the auditor reports `connector-detached` when the drawn path disagrees with the binding. Any tool that moves objects needs a reflow afterwards.

**Illustrator exposes no arrowhead property to scripting.** Arrowheads are drawn as filled triangles tagged `sifmType=arrowhead` and excluded from connector-intrusion candidates.

## Enforce invariants at creation, not in the auditor

Semantic tagging and the raster gate live on the creation path on purpose. An auditor-only check is bypassed by simply not auditing, and an ungated `place_image` makes the whole reconstruction premise optional. This is also why `draw_sequence` has no image op.

## Testing

`npm test` (vitest) runs anywhere: the ported geometry is pure ES3, so `test/unit/sifm-geometry.test.ts` loads the `.jsx` files into a VM and tests the Liang–Barsky and segment-crossing maths without Illustrator. Add new `.jsx` files to that test's `FILES` list so they are at least parse-checked.

Note `test/unit/jsx-syntax.test.ts` skips any `jsxCode` template containing `${...}` interpolation, so tools built from modules are not covered by it — which is the reason the modules are real `.jsx` files with their own parse test.

**Anything touching Illustrator must be tested on macOS with Illustrator running.** Automation permission is under System Settings → Privacy & Security → Automation. When testing:

- create your own document with `create_document` and close it with `save: false`; never touch or save a document the user has open;
- the create tools call `activate`, which brings Illustrator to the front — if a human interacts with it mid-run, results are contaminated. Prefer a quiet machine, and re-run in isolation before believing a surprising failure.
