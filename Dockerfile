FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY server.js ./
COPY public ./public

ENV HOST=0.0.0.0
ENV PORT=1234
ENV WT_DB_FILE=/data/db.json
ENV WT_BACKUP_DIR=/data/backups

VOLUME ["/data"]
EXPOSE 1234

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/health || exit 1

CMD ["node", "server.js"]
