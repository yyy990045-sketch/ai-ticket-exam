# Node official image. node:sqlite is built into Node 22+; no native dependencies.
FROM node:24-bookworm-slim AS frontend
WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci --ignore-scripts || npm install --ignore-scripts
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/src ./src
RUN npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production PORT=4318 DB_PATH=/app/data/ai-ticket.sqlite
WORKDIR /app
COPY package.json ./
COPY backend ./backend
COPY --from=frontend --chown=node:node /build/frontend/dist ./public
RUN mkdir -p /app/data && chown -R node:node /app && chmod 700 /app/data
USER node
EXPOSE 4318
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:4318/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "backend/src/server.mjs"]
