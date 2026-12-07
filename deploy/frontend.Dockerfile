# syntax=docker/dockerfile:1.10.0
FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build
WORKDIR /app
COPY shared/package*.json ./shared/
RUN --mount=type=cache,target=/root/.npm npm --prefix shared ci --no-audit --no-fund
COPY shared/ ./shared/
RUN npm --prefix shared run build
COPY frontend/package*.json ./frontend/
RUN --mount=type=cache,target=/root/.npm npm --prefix frontend ci --no-audit --no-fund
COPY frontend/ ./frontend/
ARG MAX_UPLOAD_BYTES=52428800
ENV VITE_SD_MAX_UPLOAD_BYTES=$MAX_UPLOAD_BYTES
RUN npm --prefix frontend run build

FROM nginx:1.28.3-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236
RUN rm /etc/nginx/conf.d/default.conf
COPY deploy/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/frontend/dist /usr/share/nginx/html
