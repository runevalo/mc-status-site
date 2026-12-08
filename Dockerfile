FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js ./
COPY public ./public

# Runs as uid/gid 1000 by default (same as itzg/minecraft-server).
# On Unraid you can override with --user 99:100 if your files are owned by nobody:users.
USER node

EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/api/config >/dev/null || exit 1
CMD ["node", "server.js"]
