# Office 704 architectural extraction correction

## Reproduction

The private source is an ASCII R14 / AC1014 DXF of 5,706,041 bytes. The uploaded bytes, signed source and Python input match SHA-256 `ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759`. Authored dimensions support inches, so the extractor uses exactly 25.4 mm per drawing unit. The audited 369-unit separation is 9,372.6 mm and exceeds the wall thickness limit.

With CAD V2 enabled, the baseline app opened the independent source viewer and the processing job completed with `review_required` and `AMBIGUOUS_REGION`. The automatically suggested bounds selected only the western part of the plan. Submitting that region completed a second job with `INCOMPLETE_TOPOLOGY` and `AMBIGUOUS_OPENING`. These were typed extraction-review outcomes. The second job produced no floorplan version, so the project remained in source review and the editor route had no document to open.

The rejected region contained ten wall features, five window features and six column features, plus door evidence. The wall solver inferred six runs in double-line mode and produced seven split wall axes. The aperture stage attached zero openings. The room polygonizer saw zero faces, zero cut edges, seven dangling components and zero invalid rings. A baseline probe widened to the main plan still produced zero rooms, with one attached window and 22 dangling axes. This isolates a second failure beyond the undersized region selection. The worker returned review before invoking canonical document validation or publication.

The baseline ranked wall clusters by their drawn support length. It could link a gap using an aperture hint when both ends met nearby walls. It had no equivalent connection through structural footprints or glazing boundaries, so distinct stretches of the same office plan competed. Room extraction ran on the edited wall graph alone. Glazing and column outlines never reached polygonization. Door attachment required resolvable wall hosts, and column footprints were evaluated only as structural suggestions after room extraction.

## Candidate geometry

The corrected extraction admits connected wall, glazing and bounded column or concrete boundary evidence for region detection. It uses room text anchors and spatial linear-dimension evidence to rank plausible wall groups. Decoration and paper-space geometry remain excluded. Regions with competing credible floor evidence still require confirmation.

The editable wall graph continues to supply canonical wall geometry. When it cannot reconstruct the rooms, GEOS nodes a separate, metric source boundary graph. Noding dissolves coincident and overlapping strokes and handles crossings. This graph uses 0.01 mm precision and extends a stroke by up to 10 mm only toward a unique drawn intersection. Candidate faces need usable interior width, area and meaningful wall support. Nearby room labels help classify them. Closed structural solids are excluded as room interiors. A door swing can supply a hosted opening when its span matches a drawn threshold with supported jambs and an adjacent wall axis. Structural footprints and unsupported glazing spans retain their source semantics.

| Observation | Office 704 candidate |
| --- | --- |
| Unit and working area | Dimension-supported inches. Automatic single-floor selection. |
| Editable geometry | 21 walls, two doors and one supported window. |
| Structural review | Eight distinct suggested columns. Coincident outline/hatch witnesses are consolidated. Remote structural footprints and known sheet geometry are excluded. |
| Enclosures | An OFFICE enclosure of about 245.7 m² and an annotated TOILET enclosure of about 2.09 m². The independent raw-linework experiment recovered about 245.76 m² for the office. |
| Validation | The source-supported office enclosure is provisional. The saved review after dimension confirmation reports four `OPEN_ROOM_LOOP` errors and 19 `DANGLING_WALL` warnings. |

The independent experiment provides a diagnostic area and landmark check. The author's dimension annotation provides a scale and envelope check. CAD-author sign-off still requires approved region bounds and independently annotated wall runs, junctions, apertures, rooms and structure. Long stretches of continuous glazing need host and segmentation decisions before they can become canonical window openings. Review the remaining disconnected junctions, competing wall/opening evidence, ceiling height, provisional aperture heights and sills, and column dimensions and elevations. Some structural linework supports the boundary without enough semantic evidence for a canonical column or beam suggestion.

## Evidence

The private `office-before.png` and `office-after.png` screenshots, geometry and Playwright evidence are under the ignored local `cad-benchmark-results/office-correction/` directory. The baseline screenshot shows the second extraction review with the source viewer. In the registered views, the long parallel sides, regularly spaced columns and upper return align visually. The lower glazing line is visible in the source and has no editable wall host in Konva. The office room fill reaches that boundary, and the open wall endpoints remain visible for repair.

Rectangle and house retain the independent source identity and architectural reference checks. Separate controls exercise a column or concrete footprint closing an interrupted wall, coincident and overlapping strokes, glazing as a boundary, the 10 mm extension limit, and opening an editable partial layout with zero rooms. The browser repair control closes the missing wall in Konva, reruns room detection and passes the newly saved version through layout and final validation.

The Linux Python suite passed all 46 tests with exact ingestion, extraction and cross-language envelope checks enabled. Shared passed 58 unit and two property tests. Backend passed 28 unit and three CAD benchmark contract tests. The Konva unit suite passed ten tests. TypeScript checks, ESLint and the production image builds passed. Vite reported the existing large-bundle warnings for the CAD frame and Babylon.

Four CAD product cases passed through the isolated gateway in Chrome. Rectangle reached Design Studio, house reached Babylon review, Office opened automatically and failed server layout validation after dimension confirmation, and the open-plan repair reached Design Studio. The Office case also verified that a direct API request to advance to 3D was rejected.

Assisted PDF page selection and tracing and PNG underlay renewal and tracing passed. The PNG renewal control uses the smoke configuration's 25-second expiry and passed on rerun with that setting. The CAD fault suite passed duplicate intake, signed GET CORS and renewal, source replacement during inspection and extraction, and restart after a hard worker stop, with recovery on attempt two.

In the baseline browser sample, the first review appeared about 10.9 seconds after upload started and the submitted region took another 5.8 seconds to return its review. In the candidate sample, Konva opened about 11.2 seconds after upload started. Each time is a single observation from the loopback stack.
