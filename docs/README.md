# Documentation guide

## For customers and drafters

- [Preparing a CAD floor plan for upload](CAD_UPLOAD_GUIDE.md)

## Architecture

- [Phase 3A processing and compatibility path](architecture/CAD_PROCESSING.md)
- [CAD V2 architecture](architecture/cad-v2/CAD_ARCHITECTURE.md)
- [Frozen CAD V2 contracts](architecture/cad-v2/CAD_CONTRACTS.md)
- [CAD V2 implementation plan](architecture/cad-v2/CAD_IMPLEMENTATION_PLAN.md)
- [Architectural decisions](architecture/decisions/CAD_TECHNOLOGY_DECISION.md)
- [DWG adapter evaluation](architecture/decisions/DWG_ADAPTER_EVALUATION.md)

## Development and deployment

- [Agent workflow and frozen shared contracts](contracts/README.md)
- [Local services and Compose configuration](deployment/INFRASTRUCTURE.md)
- [Environment variable reference](sd/ENV.md)
- [Implementation assumptions](sd/ASSUMPTIONS.md)

## Testing and benchmarks

- [Fixture and private dataset guidance](testing/CAD_DATASET_GUIDE.md)
- [CAD V2 benchmark report](benchmarks/CAD_BENCHMARK_REPORT.md)

## Historical release evidence

The Phase 3A Agent 0–6 handoff notes remain at `docs/agent-0.md` through `docs/agent-6.md`; the root agent prompts use these paths for durable assumptions and evidence.

- [CAD V2 acceptance checklist](reports/cad-v2/CAD_ACCEPTANCE_REPORT.md)
- [CAD V2 integration report](reports/cad-v2/CAD_INTEGRATION_REPORT.md)
- [CAD V2 release gates](reports/cad-v2/CAD_RELEASE_GATES.md)
- [Phase 3A integration reports](reports/phase-3a/FINAL_INTEGRATION_REPORT.md)

Historical reports preserve the evidence and limitations recorded at each milestone. The current implementation and approved contracts take precedence for current behavior.
