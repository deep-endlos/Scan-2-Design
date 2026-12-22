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

# Local qualification only. The default worker never includes LibreDWG.
FROM sd-dwg:0.15 AS dwg-worker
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
COPY --from=sd-dwg-qualification:0.15 /opt/sd-dwg/bin/dxf2dwg /opt/sd-dwg/bin/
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
