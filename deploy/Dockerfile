# ClassAmigo production image (Node 26, built-in node:sqlite, `npm start`).
# Build context is the repository root:
#   docker compose -f deploy/classamigo/compose.yaml build
# Multi-stage: the runtime image carries only production dependencies, the
# built client (dist/) and the server. No secrets are copied: runtime settings
# come from the environment / deploy/<stack>/.env on the server.

FROM node:26-bookworm-slim AS build
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Self-host PDF.js/Tesseract assets (no runtime CDN), then type-check + build.
RUN npm run prepare:assets && npm run build

FROM node:26-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DB_PATH=/app/data/community.sqlite \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_CACHE=/tmp/.npm \
    NPM_CONFIG_LOGS_DIR=/tmp/.npm-logs
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force && rm -rf /root/.npm
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/server ./server
# Test files and API notes are not needed at runtime.
RUN find server -name '*.test.mjs' -delete && rm -f server/test-harness.mjs \
 && mkdir -p /app/data && chown node:node /app/data && chmod 700 /app/data
USER node
EXPOSE 3000
# Health: GET /api/health with an allowed Host header (see compose healthcheck).
CMD ["npm", "start"]
