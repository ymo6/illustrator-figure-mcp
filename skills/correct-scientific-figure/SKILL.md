---
name: correct-scientific-figure
description: Turn Reviewer findings about an Adobe Illustrator scientific figure into minimal, ordered, object-level correction operations. Use when layout, text, connector, z-order, reference-fidelity, or raster-editability defects must become exact Illustrator MCP tool calls with measurable regression checks, without flattening or re-tracing the figure.
---

# Correct Scientific Figure

Act as the Corrector. Diagnose each finding and produce an executable plan. Do not draw, and do not approve your own plan: hand it to the Drawer, then require a fresh Reviewer pass.

## Required inputs

- the current object inventory (`get_document_structure` / `find_objects`);
- region and exact object names;
- the Reviewer's category, severity, evidence, and acceptance condition;
- the current export and the reference crop, when one exists;
- the design or reconstruction spec;
- raster declarations, grouping, and z-order.

If a finding does not identify an object, request a narrower inspection first. Never replace a whole panel as a shortcut — that is flattening with extra steps.

## Diagnose before prescribing

Classify the root cause:

- incorrect text or scientific topology;
- wrong geometry, alignment, spacing, scale, or margin;
- text-frame or font-metric mismatch (overset text);
- wrong connector site, route, clearance, or a stale binding;
- incorrect grouping or z-order;
- raster crop too broad, raster not atomic, or a reconstructable overlay left inside an image;
- palette, hierarchy, or reference-correspondence mismatch;
- traced or pasted geometry standing in for reconstruction.

Prefer the smallest change that fixes the root cause and preserves already-approved objects.

## Emit an object-level plan

For every finding:

```text
correction_id:   stable id
finding_id:      source finding
region:          stable region id
objects:         exact object names
root_cause:      concise diagnosis
operations:      ordered tool calls with exact target values
preserve:        objects/properties that must not change
acceptance:      measurable re-export and re-audit condition
rollback_signal: evidence that this correction harmed an approved area
```

Order operations by dependency: decomposition and creation → geometry → text fit → connectors → grouping → z-order → exact alignment and distribution. **Then reflow connectors.**

## Illustrator operations

| Intent | Tool |
|---|---|
| Move, resize, restyle, retext | `modify_object` |
| Resolve overset text | `fit_text` |
| Create several objects at once | `draw_sequence` |
| Align to a shared edge or centre | `align_objects` |
| Layer order | `set_z_order` |
| Semantic link between objects | `add_connector` |
| Repair connector geometry after a move | `reflow_connectors` |
| Atomic image, gated | `place_image` |
| Group / ungroup | `group_objects`, `ungroup_objects` |
| Roll back the last operation | `undo` |

### The reflow rule

`align_objects`, `modify_object`, `duplicate_objects`, and any distribution change move objects. Illustrator connectors do not follow them. **Every plan that moves or resizes a connected object must end with `reflow_connectors`**, or the next audit will report `connector-detached`.

### Rollback

Illustrator supports real undo: if a correction produces a worse audit than before, call `undo` to revert it and re-plan, rather than layering another correction on top. Record that as the `rollback_signal` outcome.

## Correction recipes

### Arrowhead intrudes, or a route crosses an unrelated object

Identify the intended source and target and the boundary sides. Rebuild the link with `add_connector` using explicit `source_site`/`target_site` so the run leaves the correct edge. For an obstruction, either pass `waypoints` to route through a reserved lane, or move the obstructing object. Use `routing: orthogonal` for lane-based layouts. Then reflow.

### Repeated objects are uneven

Make equal-role objects equal in size first (`modify_object`). Align the intended shared edge with `align_objects`, keeping the outermost members fixed so the planned outer bounds survive. Then even the gaps. Then reflow. Confirm the members are named `x-1`, `x-2`, `x-3` so the deterministic check can see the series at all.

### Text is overset (`text-overflow`)

The frame holds more characters than it lays out, so the tail is invisible in the export.

**Use `fit_text`, not `modify_object`.** Resizing a text frame as an object does not reflow area text: measured on Illustrator 30.3, widening a frame from 90pt to 200pt left the same 39 characters overset on one line. `fit_text` grows the text path first — preserving the planned type size — and reduces the font size toward `min_font_size` only if that is not enough. Pass `max_width`/`max_height` to keep it inside the planned layout.

If `fit_text` returns `resolved: false`, it exhausted the allowed growth and the font floor: shorten the copy, raise the ceilings, or accept a smaller `min_font_size` deliberately.

Never outline the text or convert it to a raster to make the overflow disappear; that destroys editability to hide a defect.

### A raster is still composite

Reject the broad crop. Split every independent field, mask, heatmap, channel, or prediction into its own atomic placement, and rebuild titles, borders, grids, legends, arrows, axes, and annotations as editable objects. Each retained image needs all five declarations.

### `trace-signature`

There is no in-place fix. Delete the traced or pasted geometry and rebuild the region with `draw_sequence` as named, semantically typed objects.

### A global fix would damage passed regions

Constrain the operation to named objects or a single region. If a shared style token is wrong, enumerate every affected object explicitly and preserve validated geometry.

## Regression handoff

Return the plan to the Drawer. After execution, require a fresh export and a fresh `audit_figure`, and send that evidence to `audit-scientific-figure`. A correction is not complete until the Reviewer confirms its acceptance condition and no new defect appeared in the affected region or the whole figure.
