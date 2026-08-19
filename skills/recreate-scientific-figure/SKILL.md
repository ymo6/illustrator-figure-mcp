---
name: recreate-scientific-figure
description: Rebuild a supplied scientific figure, graphical abstract, workflow, mechanism diagram, or multi-panel schematic as fully editable Adobe Illustrator artwork. Use when a PNG/JPEG/PDF/SVG reference must be reconstructed object by object through a Designer-Drawer-Reviewer-Corrector loop with region gates, atomic raster decomposition, and a deterministic structure audit. Requires the Illustrator figure MCP server on macOS.
---

# Recreate Scientific Figure in Illustrator

Coordinate the four-role protocol: Designer, Drawer, Reviewer, Corrector. Keep the roles logically separate even though you perform all four. Use `design-scientific-figure` for the spec, `audit-scientific-figure` as the Reviewer, and `correct-scientific-figure` as the Corrector.

**Reconstruct structure; never trace.** Tracing preserves appearance and destroys semantics, which is the entire point of the exercise. Image Trace, "place the reference and draw on top", and pasting vector art are all failures, and `audit_figure` reports them as `trace-signature`.

A successful tool call is not evidence of anything. Only two channels are evidence:

- **geometry** — `audit_figure`, which proves internal correctness deterministically;
- **appearance** — an exported PNG compared against the matching reference crop, judged visually.

A passing audit does not mean the figure resembles the reference. A good-looking render does not mean the structure is sound. Require both.

## Before drawing

1. Call `get_document_info` to confirm Illustrator is reachable and see what is already open. If the user has documents open, do not touch them — create your own with `create_document`.
2. Inspect the reference at full resolution, then region by region at readable resolution.
3. Produce a `reconstruction_spec` with `design-scientific-figure`: region ids, object names, geometry, styles, connector routes, grouping, raster decisions, and per-region acceptance conditions.
4. Create the document with `create_document` at the reference's aspect ratio. Work in `artboard-web` coordinates: **(0,0) is the artboard's top-left and Y increases downward.**

Record unreadable text and obscured boundaries as explicit ambiguities. Never invent content.

## Naming is not cosmetic

Every object's `name` is its semantic identity — the auditor reports findings by name, connectors bind by name, and corrections address objects by name.

- Give every object a stable, unique semantic name. Duplicates are a hard failure (`duplicate-semantic-name`).
- Name repeated series `panel-1`, `panel-2`, `panel-3`. The auditor infers the series axis from the names and checks cross-axis alignment and equal spacing. A series named `left`, `middle`, `right` is invisible to that check.
- Set `semantic_type` to the object's role (`box`, `panel`, `label`, `axis`, `connector`, `container`, `background`). Objects typed `panel`/`container`/`background` are exempted from connector-intrusion checks, so a connector may legitimately cross them.

## Drawer: build a region per round trip

Use `draw_sequence` with one operation per object, back to front, and set `audit_after: true`. One round trip per region, not one per object — the round trip dominates the cost. Pass `audit_options: {declared_object_count: N}` so the bulk trace check has an inventory to compare against.

Return a `draw_log` of created object names, types, and every raster declaration.

### Connectors do not follow their objects

This is Illustrator's central trap. An arrow is a PathItem; it has no relationship to the box it points at. Moving, resizing, aligning, or distributing a bound object leaves its arrows behind, silently wrong.

- Create links with `add_connector` (or the `connector` op) so the binding is recorded — never as a bare line.
- **After any operation that moves or resizes a connected object, call `reflow_connectors`.** This includes `align_objects`, `modify_object`, and `duplicate_objects`.
- `audit_figure` reports `connector-detached` when a drawn path disagrees with its declared binding. Treat it as a missing reflow, not as a geometry problem to solve by hand.

Illustrator exposes no arrowhead property to scripting, so arrowheads are drawn as filled triangles named `<connector>-arrow-end`. Do not delete or move them by hand; `reflow_connectors` regenerates them.

### The raster gate

`place_image` refuses any placement that is not provably irreducible. Every retained image must declare `raster_reason`, `source_is_tightly_cropped=true`, `atomic_raster_unit=true`, `contains_reconstructable_content=false`, and a `decomposition_note`.

Before placing anything, decompose. A grid of micrographs is not one image: it is N atomic fields plus an editable grid, headings, borders, legend, and axes. Split image stacks, mask rows, prediction comparisons, and multi-panel figures into one placement per irreducible field. Crop away every border, label, arrow, legend, and neighbouring panel first.

If the gate refuses a placement, the answer is almost always to reconstruct the content, not to reword the declaration.

## Mandatory region loop

For each region, repeat until clean:

1. Drawer builds or updates named objects (`draw_sequence`, `audit_after: true`).
2. Export the whole artboard with `export` (`format: png`, `scale: 2`).
3. Reviewer (`audit-scientific-figure`) reads the audit findings and compares the render against the reference crop.
4. If any finding remains, Corrector (`correct-scientific-figure`) emits ordered, object-level operations.
5. Drawer executes them, then `reflow_connectors` if anything moved.
6. Re-export and re-audit from fresh evidence.

Do not start the next region while the current one has an unresolved finding, except a documented source ambiguity. Never reuse a stale export.

## Whole-figure loop

Once every region passes locally, run the same loop on the complete figure: cross-region alignment, consistent scale and palette, font hierarchy, whitespace balance, connector lanes, and overall reference correspondence.

## Completion gate

Finish only when all of the following hold, each justified by current evidence:

- `audit_figure` reports `hard_failure_count: 0` and `findings_truncated: false`;
- readable text and scientific topology match the reference exactly;
- every reconstructable element is an editable object — `untagged_paths` is 0 and no `trace-signature` finding exists;
- nothing is clipped and nothing unintentionally overlaps;
- every retained raster carries all five declarations and is atomic;
- the render matches the reference crop region by region;
- no warning remains unless it is an unavoidable, explicitly reported source ambiguity.

## Delivery

Save with `save_document` and produce the requested exports. Report: region gates, the whole-figure gate, object counts (editable vs raster), every raster reason and decomposition note, the final audit findings, and any remaining source ambiguities.

Credit: the validation-loop design is ported from [scientific-illustrator](https://github.com/icebird1998/scientific-illustrator); the Illustrator tool layer is a fork of [ie3jp/illustrator-mcp-server](https://github.com/ie3jp/illustrator-mcp-server).
