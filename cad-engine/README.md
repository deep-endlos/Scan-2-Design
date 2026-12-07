# Scan To Design CAD engine

This package freezes the CAD V2 Python command and record boundaries. The scaffold validates requests, checks artifact identity, writes atomic replies and exposes replaceable reader, inspection and extraction functions. Actual DXF decoding and architectural rules are implementation handoffs. No process is registered with BullMQ by this package.

```text
python -m cad_engine inspect INPUT.dxf --request REQUEST.json --output INSPECTION.json
python -m cad_engine extract INPUT.dxf --request REQUEST.json --output EXTRACTION.json
```

Use a Python 3.12 environment. From the repository root, run the contract tests without third-party dependencies.

```powershell
$env:PYTHONPATH = (Resolve-Path cad-engine/src).Path
python -m unittest discover -s cad-engine/tests -v
```

For a package install, use `python -m pip install -e ./cad-engine`. Agent 10 owns the optional `engine` extra and the Linux transitive lock. Agents can develop against the shared mock records with dependency injection before activating the real adapter. The mock request uses a small artificial DXF byte payload to test identity. Its richer internal records are test doubles for extraction. Use the existing independent fixtures for geometry accuracy.

[CLI and artifact contract](../CAD_CONTRACTS.md) · [Ownership](../CAD_IMPLEMENTATION_PLAN.md)
