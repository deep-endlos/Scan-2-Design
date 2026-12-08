FROM python:3.12-slim-bookworm@sha256:935c3c5b12357a7e10caa9c1e6ca5692344d97cf229832ef584be2cec9fc03df AS build
COPY deploy/cad/build-debian.sources /etc/apt/sources.list.d/debian.sources
RUN apt-get update && apt-get install -y --no-install-recommends build-essential pkg-config xz-utils && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:fa24ad4798fcb68ac3432bc6658f037a58d094bde764fa2ca32d86a25266b48d https://github.com/LibreDWG/libredwg/releases/download/0.15/libredwg-0.15.tar.xz /build/libredwg-0.15.tar.xz
WORKDIR /build/libredwg
RUN tar -xJf ../libredwg-0.15.tar.xz --strip-components=1 && ./configure --disable-shared --enable-static --disable-bindings --disable-json CFLAGS="-O2 -g0"
RUN make -j2 -C src libredwg.la && make -j2 -C programs dwg2dxf && install -Dm755 programs/dwg2dxf /payload/bin/dwg2dxf && install -Dm644 COPYING /payload/share/libredwg/COPYING && install -Dm644 AUTHORS /payload/share/libredwg/AUTHORS

FROM build AS sandbox
COPY deploy/cad/dwg-sandbox.c /build/dwg-sandbox.c
RUN cc -std=c17 -O2 -Wall -Wextra -Werror /build/dwg-sandbox.c -o /payload/bin/dwg-sandbox

FROM python:3.12-slim-bookworm@sha256:935c3c5b12357a7e10caa9c1e6ca5692344d97cf229832ef584be2cec9fc03df AS runtime-base
COPY --from=sandbox /payload/ /opt/sd-dwg/
COPY deploy/cad/verify-requirements.txt /opt/sd-dwg/verify-requirements.txt
RUN python -m pip install --no-cache-dir --require-hashes --only-binary=:all: -r /opt/sd-dwg/verify-requirements.txt
RUN XDG_CACHE_HOME=/opt/sd-dwg/cache python -c "import ezdxf" && test -s /opt/sd-dwg/cache/ezdxf/font_manager_cache.json
COPY deploy/cad/verify-dxf.py /opt/sd-dwg/verify-dxf.py
USER 65532:65532
ENTRYPOINT ["/opt/sd-dwg/bin/dwg-sandbox"]

FROM build AS qualification-tools
COPY deploy/cad/dwg-sandbox.c /build/dwg-sandbox.c
COPY backend/test/cad/dwg/sandbox-probe.c /build/sandbox-probe.c
COPY backend/test/cad/dwg/measure.c /build/measure.c
RUN make -j2 -C programs dxf2dwg && install -Dm755 programs/dxf2dwg /qualification/bin/dxf2dwg
RUN cc -std=c17 -O2 -Wall -Wextra -Werror /build/sandbox-probe.c -o /qualification/bin/sandbox-probe && cc -std=c17 -O2 -Wall -Wextra -Werror '-DCONVERTER="/opt/sd-dwg/bin/sandbox-probe"' /build/dwg-sandbox.c -o /qualification/bin/probe-sandbox
RUN cc -std=c17 -O2 -Wall -Wextra -Werror /build/measure.c -o /qualification/bin/measure
RUN mkdir /qualification/fixtures && cp test/test-data/example* /qualification/fixtures/

FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS node-runtime
FROM runtime-base AS qualification
ENV XDG_CACHE_HOME=/tmp
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=qualification-tools /qualification/ /opt/sd-dwg/
COPY backend/test/cad/dwg/equivalence.py /opt/sd-dwg/equivalence.py
USER root
RUN echo 'outer container test file' > /outside-secret && chmod 444 /outside-secret
COPY backend/test/cad/dwg/qualification-requirements.txt /opt/sd-dwg/qualification-requirements.txt
RUN python -m pip install --no-cache-dir --require-hashes --only-binary=:all: --no-deps -r /opt/sd-dwg/qualification-requirements.txt
USER 65532:65532

FROM runtime-base AS runtime
