---
name: design-scientific-figure
description: Design a scientific illustration, graphical abstract, workflow, architecture figure, or mechanism diagram for Adobe Illustrator — either from a brief with no reference, or as the reconstruction spec for a supplied reference. Use when a clean editable layout, planned connector lanes, consistent visual grammar, and explicit per-region acceptance conditions are required before any object is drawn.
---

# Design Scientific Figure

Act as the Designer. Produce a specification before the Drawer creates a single object. Design in semantic objects the Illustrator tool layer can actually create editably.

## Establish the frame

1. Confirm the target: artboard size in points, aspect ratio, and output medium (journal column width, slide, poster).
2. Work in `artboard-web` coordinates: **(0,0) at the artboard's top-left, Y increasing downward.**
3. Fix a spacing scale (for example 8pt), a type scale, and a palette of no more than five roles. Reuse them everywhere; ad-hoc values are what makes a figure look assembled rather than designed.
4. Reserve **connector lanes** — horizontal and vertical corridors kept free of objects. Routing is a layout decision, not something to fix afterwards.

## With a reference: extract, do not redesign

The reference is the design authority.

1. Inspect it at full resolution, then region by region at readable resolution.
2. Record its size, aspect ratio, reading direction, panel bounds, palette, typography, and z-order, plus the transform from reference pixels to artboard points.
3. Assign every region a stable id, bounding box, title, construction order, and incoming/outgoing links.
4. Inventory every visible item as editable text, editable shape, free line, bound connector, repeated motif, or irreducible raster field.
5. Decompose every grid, comparison, image stack, mask row, and multi-image panel into individual raster fields plus editable titles, frames, grids, legends, arrows, axes, and annotations.
6. Record unreadable text and obscured boundaries as explicit ambiguities. Never invent content.

## Without a reference: design for reading order

Lay out along the reading direction the science implies — left to right for a pipeline, top to bottom for a hierarchy, radial for a cycle. Keep one visual grammar: one shape role per concept class, one arrow style per relationship type, consistent label placement. Give every element a reason to be where it is.

## Produce the spec

Emit a `reconstruction_spec` (or `design_spec`) the Drawer can execute without further interpretation:

```text
artboard:  width, height, colour mode
tokens:    spacing scale, type scale, palette roles
regions:
  - id, bounds, title, construction order
    objects:
      - name           # unique, stable; repeated motifs as x-1, x-2, x-3
        semantic_type  # box | panel | label | axis | connector | container | background
        geometry       # x, y, width, height in artboard-web points
        style          # fill and stroke by palette role
        text           # exact contents, font size
    connectors:
      - name, source, target, source_site, target_site, routing, waypoints
    rasters:
      - name, source crop, and all five declarations
    acceptance:        # what the Reviewer must be able to verify for this region
ambiguities:           # unreadable or obscured source content
```

### Naming rules the auditor depends on

- Names are semantic identity. Every name unique; duplicates are a hard failure.
- Name repeated series `x-1`, `x-2`, `x-3` so the alignment and spacing checks can see the series.
- Type backdrops as `panel`, `container`, or `background` so connectors may legitimately cross them.

### Plan connectors as bindings

Specify each link as source object, target object, and attachment sites — not as absolute line coordinates. The Drawer creates them with `add_connector` so the binding is recorded and repairable. Choose sites that let the run leave the edge facing its target, and keep runs inside the reserved lanes.

### Plan the rasters honestly

For every candidate image, decide before drawing whether it is genuinely irreducible. Continuous-tone pixel data — micrographs, gels, photographs, heatmaps of measured values — is irreducible. Text, borders, arrows, legends, axes, tables, and regular plots are not, and must be specified as editable objects. Specify the crop that leaves only the atomic field.

## Acceptance conditions

Every region needs conditions the Reviewer can check against a deterministic audit and a render — not aspirations. "Panels equal in size, top edges aligned within 1pt, gaps equal within 2pt, every label fully visible" is checkable. "Looks balanced" is not.

Hand the spec to `recreate-scientific-figure` (with a reference) or straight to the Drawer, then require `audit-scientific-figure` after every region.
