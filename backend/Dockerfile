# Builds the backend, and the frontend into it, so one container serves everything.
# Build context is the project root:  docker build -f backend/Dockerfile -t cc2-control .

FROM node:22-alpine AS frontend
WORKDIR /build/frontend
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM node:22-alpine AS deps
WORKDIR /app
COPY backend/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=8484 \
    DATA_DIR=/data \
    FRONTEND_DIR=/app/public
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY backend/package.json ./package.json
COPY backend/src ./src
COPY --from=frontend /build/frontend/dist ./public
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME ["/data"]
EXPOSE 8484
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8484/api/v1/system/health || exit 1
CMD ["node", "src/index.js"]
