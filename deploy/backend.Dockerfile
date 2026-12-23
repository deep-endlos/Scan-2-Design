# syntax=docker/dockerfile:1.10.0
FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS base
WORKDIR /app

FROM base AS build
COPY shared/package*.json ./shared/
RUN --mount=type=cache,target=/root/.npm npm --prefix shared ci --no-audit --no-fund
COPY shared/ ./shared/
RUN npm --prefix shared run build
COPY backend/package*.json ./backend/
RUN --mount=type=cache,target=/root/.npm npm --prefix backend ci --no-audit --no-fund
COPY backend/ ./backend/
RUN npm --prefix backend run build
RUN npm --prefix backend prune --omit=dev --no-audit --no-fund \
    && npm --prefix shared prune --omit=dev --no-audit --no-fund

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app/shared/package.json ./shared/
COPY --from=build /app/shared/dist ./shared/dist
COPY --from=build /app/shared/node_modules ./shared/node_modules
COPY --from=build /app/backend/package.json ./backend/
COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/backend/node_modules ./backend/node_modules
# The API keeps its generated sign-in secret here (named volume in Compose).
RUN mkdir /secrets && chown node:node /secrets
WORKDIR /app/backend
USER node
CMD ["node", "dist/index.js"]

FROM python:3.12-slim-bookworm@sha256:935c3c5b12357a7e10caa9c1e6ca5692344d97cf229832ef584be2cec9fc03df AS cad-python
# true adds the optional plan-detector runtime (ONNX Runtime, about 80 MB); the model is mounted.
ARG CAD_VISION=false
COPY cad-engine/pyproject.toml cad-engine/README.md cad-engine/requirements-engine.txt cad-engine/requirements-build.txt cad-engine/requirements-vision.txt /build/cad-engine/
COPY cad-engine/src/ /build/cad-engine/src/
RUN test "$CAD_VISION" = true || test "$CAD_VISION" = false \
    && python -m venv /opt/sd-cad \
    && /opt/sd-cad/bin/python -m pip install --no-cache-dir --require-hashes --only-binary=:all: \
        -r /build/cad-engine/requirements-engine.txt -r /build/cad-engine/requirements-build.txt \
        $(test "$CAD_VISION" = true && echo -r /build/cad-engine/requirements-vision.txt) \
    && /opt/sd-cad/bin/python -m pip install --no-cache-dir --no-deps --no-build-isolation '/build/cad-engine[engine]' \
    && /opt/sd-cad/bin/python -m pip check

FROM python:3.12-slim-bookworm@sha256:935c3c5b12357a7e10caa9c1e6ca5692344d97cf229832ef584be2cec9fc03df AS cad-worker-base
ENV NODE_ENV=production
COPY --from=runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=runtime /app /app
COPY --from=cad-python /opt/sd-cad /opt/sd-cad
RUN test -x /usr/bin/prlimit && /opt/sd-cad/bin/python -I -c 'import cad_engine.cli'
WORKDIR /app/backend
USER 1000:1000
CMD ["node", "dist/worker/main.js"]

# GNU LibreDWG 0.15 (GPL-3.0-or-later), used by the DWG worker. See deploy/cad/README.md.
FROM python:3.12-slim-bookworm@sha256:935c3c5b12357a7e10caa9c1e6ca5692344d97cf229832ef584be2cec9fc03df AS dwg-build
COPY deploy/cad/build-debian.sources /etc/apt/sources.list.d/debian.sources
RUN apt-get update && apt-get install -y --no-install-recommends build-essential pkg-config xz-utils && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:fa24ad4798fcb68ac3432bc6658f037a58d094bde764fa2ca32d86a25266b48d https://github.com/LibreDWG/libredwg/releases/download/0.15/libredwg-0.15.tar.xz /build/libredwg-0.15.tar.xz
WORKDIR /build/libredwg
RUN tar -xJf ../libredwg-0.15.tar.xz --strip-components=1 && ./configure --disable-shared --enable-static --disable-bindings --disable-json CFLAGS="-O2 -g0"
RUN make -j2 -C src libredwg.la && make -j2 -C programs dwg2dxf && install -Dm755 programs/dwg2dxf /payload/bin/dwg2dxf && install -Dm644 COPYING /payload/share/libredwg/COPYING && install -Dm644 AUTHORS /payload/share/libredwg/AUTHORS

FROM dwg-build AS dwg-sandbox
COPY deploy/cad/dwg-sandbox.c /build/dwg-sandbox.c
RUN cc -std=c17 -O2 -Wall -Wextra -Werror /build/dwg-sandbox.c -o /payload/bin/dwg-sandbox

FROM python:3.12-slim-bookworm@sha256:935c3c5b12357a7e10caa9c1e6ca5692344d97cf229832ef584be2cec9fc03df AS dwg-runtime
COPY --from=dwg-sandbox /payload/ /opt/sd-dwg/
COPY deploy/cad/verify-requirements.txt /opt/sd-dwg/verify-requirements.txt
RUN python -m pip install --no-cache-dir --require-hashes --only-binary=:all: -r /opt/sd-dwg/verify-requirements.txt
RUN XDG_CACHE_HOME=/opt/sd-dwg/cache python -c "import ezdxf" && test -s /opt/sd-dwg/cache/ezdxf/font_manager_cache.json
COPY deploy/cad/verify-dxf.py /opt/sd-dwg/verify-dxf.py
USER 65532:65532
ENTRYPOINT ["/opt/sd-dwg/bin/dwg-sandbox"]

FROM dwg-build AS dwg-qualification-tools
COPY deploy/cad/dwg-sandbox.c /build/dwg-sandbox.c
COPY backend/test/cad/dwg/sandbox-probe.c /build/sandbox-probe.c
COPY backend/test/cad/dwg/measure.c /build/measure.c
RUN make -j2 -C programs dxf2dwg && install -Dm755 programs/dxf2dwg /qualification/bin/dxf2dwg
RUN cc -std=c17 -O2 -Wall -Wextra -Werror /build/sandbox-probe.c -o /qualification/bin/sandbox-probe && cc -std=c17 -O2 -Wall -Wextra -Werror '-DCONVERTER="/opt/sd-dwg/bin/sandbox-probe"' /build/dwg-sandbox.c -o /qualification/bin/probe-sandbox
RUN cc -std=c17 -O2 -Wall -Wextra -Werror /build/measure.c -o /qualification/bin/measure
RUN mkdir /qualification/fixtures && cp test/test-data/example* /qualification/fixtures/

FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS dwg-node-runtime
FROM dwg-runtime AS dwg-qualification
ENV XDG_CACHE_HOME=/tmp
COPY --from=dwg-node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=dwg-qualification-tools /qualification/ /opt/sd-dwg/
COPY backend/test/cad/dwg/equivalence.py /opt/sd-dwg/equivalence.py
USER root
RUN echo 'outer container test file' > /outside-secret && chmod 444 /outside-secret
COPY backend/test/cad/dwg/qualification-requirements.txt /opt/sd-dwg/qualification-requirements.txt
RUN python -m pip install --no-cache-dir --require-hashes --only-binary=:all: --no-deps -r /opt/sd-dwg/qualification-requirements.txt
USER 65532:65532

# Default Compose worker: the CAD worker on the LibreDWG runtime.
FROM dwg-runtime AS dwg-worker
ENV NODE_ENV=production
COPY deploy/cad/verify-dxf.py /opt/sd-dwg/verify-dxf.py
COPY --from=cad-worker-base /usr/local/bin/node /usr/local/bin/node
COPY --from=cad-worker-base /app /app
COPY --from=cad-worker-base /opt/sd-cad /opt/sd-cad
WORKDIR /app/backend
USER 1000:1000
ENTRYPOINT []
CMD ["node", "dist/worker/main.js"]

FROM dwg-worker AS dwg-worker-test
COPY --from=dwg-qualification /opt/sd-dwg/bin/dxf2dwg /opt/sd-dwg/bin/
COPY backend/test/cad/dwg/worker.mjs test/cad/dwg/worker.mjs
RUN --network=none node test/cad/dwg/worker.mjs

FROM cad-worker-base AS cad-worker

FROM python:3.11-slim-bookworm@sha256:239247b4474bd06f64928957080b8b3f0e6b889288c1d1c9cbe77ad489628254 AS cycles
RUN apt-get update && apt-get install -y --no-install-recommends libx11-6 libxxf86vm1 libxfixes3 libxi6 libxrender1 libxkbcommon0 libsm6 libgl1 libgomp1 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir bpy==4.5.3 numpy==1.26.4 && python -c "import bpy;print(bpy.app.version)"

FROM build AS exporter
COPY frontend/package*.json ./frontend/
RUN --mount=type=cache,target=/root/.npm npm --prefix frontend ci --omit=dev --no-audit --no-fund
COPY frontend/src/viewer3d/applySceneModel.ts frontend/src/viewer3d/export.mjs ./frontend/src/viewer3d/

FROM cycles AS renderer
COPY --from=runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=runtime /app /app
COPY --from=exporter /app/frontend /app/frontend
COPY deploy/render.py /app/render.py
COPY deploy/garden_nook_2k.hdr /app/garden_nook_2k.hdr
WORKDIR /app/backend
USER 1000:1000
CMD ["node","dist/worker/render.js"]
