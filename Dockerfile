FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production PORT=8080

# deps first so the layer caches across code-only changes
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev 2>/dev/null || npm install --omit=dev

COPY server.js ./
COPY index.html ./
COPY css/ ./css/
COPY js/  ./js/

# the stock `node` user, so we are not serving as root
USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8080/health || exit 1

CMD ["node", "server.js"]
