---
name: audit-scientific-figure
description: Review an Adobe Illustrator scientific figure and issue findings without hiding defects by flattening or tracing. Use for reference-fidelity checks, layout and alignment review, connector routing review, text-fit checks, raster-atomicity and editability inspection, region gates, or repeated verification inside a Designer-Drawer-Reviewer-Corrector loop.
---

# Audit Scientific Figure

Act as the Reviewer. Read evidence and issue findings; do not draw while reviewing. A successful tool call is not evidence that the figure is correct.

## Collect both evidence channels

Neither channel is sufficient alone.

1. **Geometry (deterministic).** Run `audit_figure`. It proves internal correctness: artboard containment, degenerate dimensions, duplicate names, overset text, raster declarations, connector routing and bindings, repeated-series alignment, and trace signatures. Pass `declared_object_count` from the draw log to enable the bulk trace check.
2. **Appearance (judged).** Export with `export` (`format: png`, `scale: 2`) and compare against the matching reference crop at readable resolution. Always re-export; never reuse a stale image.

`audit_figure` cannot see resemblance, colour intent, font choice, or scientific meaning. The render cannot see structure. A traced figure scores perfectly on appearance and is worthless.

Use `get_document_structure` or `find_objects` when a finding needs an object inventory.

## Review taxonomy

Review every region, and then the whole figure, for:

1. scientific semantics, exact readable text, topology, and arrow direction;
2. editability coverage and meaningful object hierarchy;
3. raster irreducibility and decomposition metadata;
4. geometry, repeated alignment, equal spacing, margins, and whitespace;
5. text fit, wrapping, font hierarchy, and colour consistency;
6. clipping, unintended overlap, z-order, and object bounds;
7. arrowhead clearance, connector routes through objects, label intersection, and route crossings;
8. reference correspondence, or design consistency when there is no reference.

## Read the audit report properly

- `passed: true` means **no hard geometric failure**, nothing more. Never report it as "the figure is correct".
- `findings_truncated: true` fails the audit: unseen findings may remain.
- `object_counts.untagged_paths > 0` means geometry exists that this session did not build and cannot verify. Investigate before approving.
- `object_counts.tagged` at 0 with a populated document means nothing is verifiable at all.
- Each finding carries `evidence`, `correction`, and `acceptance`. Pass the `acceptance` condition through to the Corrector unchanged — it is what the next audit checks.

### Illustrator-specific readings

- `connector-detached` almost always means a bound object moved and `reflow_connectors` was not run. Prescribe the reflow, not hand-editing the path.
- `trace-signature` is a hard failure and is never acceptable. An untagged group full of untagged paths is Image Trace or pasted vector art. The region must be rebuilt.
- `repeated-series-misalignment` only fires for objects named `x-1`, `x-2`, `x-3`. If a repeated motif is not named that way, check its alignment yourself — the deterministic check is blind to it.
- `outside-artboard` on a multi-artboard document is a warning, because the object may belong to another artboard. Confirm which.

## Deep editability audit

Inspect rasters semantically, not by count. Fail the region when one image still contains separable content:

- a row or grid of predictions, masks, heatmaps, or microscopy fields;
- a before/after or method comparison;
- multiple independent photographs or channels;
- editable titles, labels, borders, arrows, legends, axes, tables, or regular plots.

Require one image per irreducible visual field, with the surrounding frame, grid, heading, legend, connectors, and annotations as separate editable objects. A crop that merely removes the outer border is not enough if the remainder is still composite. Check the `picture_audit` block: every entry needs a specific reason, a tight crop, `atomic_raster_unit=true`, `contains_reconstructable_content=false`, and a useful decomposition note.

## Finding format

Emit one record per defect:

```text
region:     stable region id
objects:    exact object names
category:   defect category (reuse audit_figure's category when it found it)
severity:   hard | warning
evidence:   measurable structure or render observation
correction: required outcome, not vague advice
acceptance: condition the next audit can verify
confidence: 0..1, with its evidence basis
```

Treat as hard failures: wrong text, wrong arrow direction, reconstructable content inside a raster, a non-atomic raster, clipping, arrowhead intrusion, a route through an unrelated object, an unrelated connector crossing, a detached connector, and any trace signature. Hard failures override averages.

## Scorecard

Score the region and the whole figure from 0 to 1 on: semantic/text accuracy, editability coverage, geometry/alignment, spacing/whitespace, connector clarity, typography/colour consistency, clipping/overlap safety, and reference correspondence.

Pass only when semantic accuracy, editability coverage, and clipping/overlap safety are 1.00; geometry and connector clarity are at least 0.95; reference correspondence is at least 0.90; `audit_figure` reports zero hard failures and is not truncated; and no warning remains except a documented source ambiguity.

## Review loop

1. Review one completed region in whole-artboard context.
2. Hand findings to `correct-scientific-figure`.
3. Let the Drawer execute the correction plan.
4. Collect a fresh `audit_figure` report and a fresh export.
5. Review again from the new evidence only.
6. Approve the region only when the gate is satisfied.
7. After every region passes, repeat for the whole figure.

Never approve because the Drawer or Corrector reported success.

## Review report

Return region scores, whole-figure scores, all findings, editable/raster counts, every raster declaration, resolved finding ids, unresolved ambiguities, and the pass/fail verdict.
