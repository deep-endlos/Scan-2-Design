# Native DWG conversion

This worker component pins GNU LibreDWG 0.15 and emits full ASCII DXF R2018 (`AC1032`). The production allowlist ships empty. Local qualification recognizes AC1014, AC1015, AC1018, AC1021, AC1024, AC1027 and AC1032. These revisions still require independent acceptance. Pre-R14 and unknown signatures remain unsupported. The converter stays entirely server-side.

## Local Studio qualification

The optional `compose.dwg.yaml` overlay enables local DWG and binary DXF uploads. Legacy DWGs use an R2000 intermediate to preserve model space. The sandbox uses ezdxf to normalize that intermediate and binary DXF to R2018 text DXF. It rejects external references, drops unused raster definitions and permits only invalid-owner fixes with unchanged block entity inventories. A separate read-only process verifies the result. Build the pinned runtime image below first. Combine the overlay with the usual Compose file and local project name when rebuilding the API, worker and frontend. The overlay enables CAD V3 and `CAD_DWG_QUALIFICATION` in the API and worker and sets `VITE_SD_DWG_QUALIFICATION` at frontend build time. Keep this configuration local. The standard stack leaves uploads disabled.

The API retains the original and the worker stores a verified DXF for the current attempt. The viewer and subsequent extractions use that derivative. Compare the preview against the original before accepting geometry. Check scale, block placement and openings before accepting a layout. A recognized file revision does not guarantee faithful conversion.

After building both pinned images below, run the generated drawing test from the repository root.

```sh
docker build --platform linux/amd64 --target dwg-worker-test --output type=cacheonly -f deploy/backend.Dockerfile .
```

This exercises the real converter, CAD V3 worker and repository against in-memory storage and database substitutes. It does not establish independent export fidelity or test a deployed stack.

## Build and verify

Build these images from the repository root with Docker BuildKit on Linux x86-64. The Dockerfile pins the Python and test Node image manifests, the dated Debian build package indices, the LibreDWG source checksum and the Python wheel hashes. The runtime image contains the unmodified LibreDWG executable and its notices at `/opt/sd-dwg/share/libredwg`. The portable contract remains in the shared TypeScript package.

```sh
docker build --platform linux/amd64 --target runtime -t sd-dwg:0.15 -f deploy/cad/dwg.Dockerfile .
docker build --platform linux/amd64 --target qualification -t sd-dwg-qualification:0.15 -f deploy/cad/dwg.Dockerfile .
npm --prefix shared ci
npm --prefix shared run build
npm --prefix backend ci
npm --prefix backend run build

docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,nosuid,nodev,size=192m -v "$PWD:/repo:ro" \
  --entrypoint sh sd-dwg-qualification:0.15 /repo/backend/test/cad/dwg/run-linux-tests.sh

docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,nosuid,nodev,size=192m --entrypoint python sd-dwg-qualification:0.15 \
  /opt/sd-dwg/equivalence.py

docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,nosuid,nodev,size=256m -v "$PWD/datasets/cad:/datasets:ro" \
  --entrypoint python sd-dwg-qualification:0.15 /opt/sd-dwg/equivalence.py --datasets /datasets
```

The sandbox test deliberately runs on Docker's default network so that socket denial is exercised inside the launcher. PowerShell users can use `--mount "type=bind,source=$((Get-Location).Path),target=/repo,readonly"` in place of the root volume shorthand and put each command on one line. Dataset outputs go in the ignored results directory or ephemeral container scratch. Use `--pair approved.dwg equivalent.dxf` with files mounted read-only for an independently approved source pair. For extraction comparison, mount a combined Agent 10/11 `cad_engine` source tree read-only, set `PYTHONPATH` to its parent for the qualification harness, and pass `--engine`. The qualification image includes Shapely, the LibreDWG writer, upstream public examples and test probes.

## BullMQ handoff

Agent 13 can use the runtime image as a worker-only base and copy the pinned Node binary and the compiled backend and shared artifacts from their existing build stages. Preserve the verifier's Python runtime and launcher paths. Run on Linux x86-64 with Landlock ABI 3 or later, the kernel's seccomp filter enabled and a nonroot UID and GID. The tested launcher uses the worker's effective UID. Run the worker as an unprivileged user, with read-only executable and interpreter paths and a private worker-generated attempt directory.

1. Store the verified immutable upload using the existing source/object path. Pass its staged DWG path, exact six-byte revision, original SHA-256 and size, plus the attempt AbortSignal to `createLibreDwgConverter().convert(...)`. Use distinct absolute paths and a fresh derivative destination inside the worker's private attempt directory.
2. On success, compare the artifact's original provenance with the worker claim. Rehash the finalized file and check its size before staging it for Python or upload. Use the returned, frozen `artifact` in the same `cad_engine inspect` and `extract` requests used for an original ASCII DXF. Record the sanitized conversion diagnostics alongside the job. The input length remains on the original source record.
3. Publish these exact derived bytes under a private project/source/attempt-scoped key. Use the existing current-source, claim/dispatch, and base-version fence before making metadata current. The signed viewer read and the Python operation must both identify the same derivative digest. Retain the original DWG for audit and retry.
4. On source reset, supersession, or shutdown, abort the attempt. Retry transient I/O and timeouts under the existing queue policy. Unsupported revisions and rejected derivatives need changed input or a separately reviewed provider release. Remove the worker-owned attempt directory after use. The converter cleans its own child scratch and never replaces an existing output.

The worker adapter returns only stable error codes and bounded diagnostic counts and timings. The sandbox preallocates a single output inode and can write only to that inode. It denies additional file creation, unlink, sockets, descendants and inherited credentials. It caps the original at 50 MiB and the derivative at 100 MiB. The child has a 768 MiB address-space cap and 20-second soft/21-second hard CPU bounds. The adapter has a 45-second overall wall deadline and a combined 32 KiB stdout/stderr cap per invocation. Conversion and verification execute in distinct restricted processes. Use a filesystem supporting ordinary files, hardlinks and Landlock, and size the worker scratch budget for its own original staging in addition to the converter's private copy. The worker retains its network access for storage and the queue.

## GNU GPL and packaging

GNU LibreDWG 0.15 is GPL-3.0-or-later. The release asset used here is `libredwg-0.15.tar.xz` with SHA-256 `fa24ad4798fcb68ac3432bc6658f037a58d094bde764fa2ca32d86a25266b48d`. Build from that exact file, keep the corresponding source archive and this revision's build instructions together with the image release records, and preserve the upstream copyright, GPL text, and warranty notices. [Upstream release and checksums](https://github.com/LibreDWG/libredwg/releases/tag/0.15) · [LibreDWG license grant](https://github.com/LibreDWG/libredwg/blob/0.15/programs/dwg2dxf.c)

For a centrally operated SaaS service, letting customers send drawings and receive converted results without transferring a copy of LibreDWG does not trigger the GPLv3 source-distribution requirement. Operating through a third-party hosting or build contractor requires checking the Section 2 conditions when transferring covered copies. The license addresses output separately if its content itself constitutes a covered work. [GPLv3 Sections 0 and 2](https://www.gnu.org/licenses/gpl-3.0.html) · [GNU GPL FAQ on server use](https://www.gnu.org/licenses/gpl-faq.html#UnreleasedMods)

Transferring a customer Docker image, executable, or on-prem package containing LibreDWG is conveyance. Keep the notices and GPL terms with the distribution and supply the exact machine-readable Corresponding Source, including any patches and scripts needed to build, install and run the covered work. For a downloadable image, one available method is GPLv3 Section 6(d) equivalent access to the source without a further charge, with clear directions from the image download location. Section 6 installation information applies when its User Product conditions are met. Record the source delivery method and review the complete image's licenses and customer terms before customer distribution. The CLI boundary uses a standard file format without linking LibreDWG into NestLIKE. A shared image still requires checking whether the packaged programs are separate works within the GPL aggregation rule. [GPLv3 Sections 1 and 4–6](https://www.gnu.org/licenses/gpl-3.0.html) · [GNU GPL FAQ on aggregation](https://www.gnu.org/licenses/gpl-faq.html#MereAggregation)
