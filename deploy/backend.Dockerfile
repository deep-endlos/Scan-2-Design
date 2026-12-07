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
