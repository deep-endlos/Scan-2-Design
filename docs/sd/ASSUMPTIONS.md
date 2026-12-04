# Phase 3A backend assumptions

- The current source and version pointers identify work in progress. Reset clears those pointers and keeps project history. Version numbers increase across replacement sources.
- The deployed MongoDB endpoint supports transactions. The supplied authenticated replica set is local development infrastructure.
- Raster calibration establishes scale and uses the image's top-left corner as the plan origin. The saved underlay remains tied to the selected raster and its calibration.
- Backend integration tests use fixture processors until the processing and geometry worktrees are integrated. [Agent 1 handoff](../agent-1.md)
