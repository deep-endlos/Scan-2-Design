# Phase 3A backend assumptions

- The current source and version pointers identify work in progress. Reset clears those pointers and keeps project history. Version numbers increase across replacement sources.
- The deployed MongoDB endpoint supports transactions. The supplied authenticated replica set is local development infrastructure.
- Raster calibration establishes scale and uses the image's top-left corner as the plan origin. The saved underlay remains tied to the selected raster and its calibration.
- The fixture-processor API suite and the real production process smoke test cover different boundaries. The production smoke uses isolated MongoDB, Redis and RustFS namespaces.
- The wall graph, validation and renderer use the same aligned endpoint coordinates. Edits retain their original node IDs and wall direction. An opening's offset remains measured from its directed wall start after alignment.
- Long open paths with at least two inward corners and room-scale enclosed area block validation. Straight or singly bent free walls and spurs can remain open. Unusual open shapes still require review against the source plan.
- The worker sweeps objects at startup and hourly. A 24-hour grace period starts after the last object write and, for a reservation, after URL expiry. The sweep keeps verified raw bytes, current rasters and underlays referenced by any immutable version. Old page-job keys are provenance and can refer to an expired rendition. A database and object namespace must belong to the same deployment.
- Derived-room version publication from validation is deferred. Normalization and edits derive geometry, while validation remains bound to the exact existing immutable version.
- The full Compose deployment uses the same loopback gateway for browser routes and signed storage URLs. Its RustFS bucket name owns a distinct path prefix. Host processes can use externally managed services and a separately configured browser storage endpoint.

## CAD foundation assumptions

- The private office drawing is a regression input and its dimension evidence establishes the model scale for the audited region. Its intended extraction region and physical topology need independent author review. Synthetic geometry and supplied-file digests are the only checked-in new benchmarks.
- Proposed source manifests, pages and DWG provenance are additive shared contracts. Actual transport, storage, allowed revisions and automatic promotion need coordinator review before changing live behavior. [CAD architecture](../architecture/cad-v2/CAD_ARCHITECTURE.md) · [Implementation plan](../architecture/cad-v2/CAD_IMPLEMENTATION_PLAN.md)
