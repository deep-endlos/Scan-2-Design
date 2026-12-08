# Agent 6 application handoff

The application uses persisted project state to resume at upload, source review, layout, model review, validation, or Design Studio. Use the regular project URL to resume. The Design Studio URL is selected only when the API confirms readiness and the current immutable version has a passing final report. Startup and acceptance commands are in the [frontend README](../frontend/README.md).

Version publications are serialized with the last acknowledged base version. The editor receives the exact emitted draft with its canonical acknowledgement. Later edits remain visible during earlier acknowledgements. A conflict stops saves and offers a JSON download and explicit replacement with the latest server state. Use the backup as a reference when reapplying changes. Dashboard and browser navigation warn when an edit is still pending.

The dashboard draws a thumbnail from a project's current saved wall geometry. Projects awaiting their first published walls show a generic plan icon. Project-level 2D, validation, and 3D selections use canonical element IDs. Validation stays bound to the version submitted to the worker, and geometry is rederived on the existing save path.

After an upload PUT completes, the browser stores only the pending source ID in session storage so a refresh can retry submission. An upload interrupted during the PUT can be retried from the selected file. Once processing is queued, the job record supports retry and the guarded source reset. PDF page changes and source replacement recreate source review forms. Raster underlays are renewed using the source endpoint before the current signed link expires.

Use [the Agent 6 report](reports/phase-3a/AGENT_6_REPORT.md) for test evidence, remaining acceptance gates, and merge guidance.
