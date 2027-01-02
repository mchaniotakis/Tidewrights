# For hosts that run containers (Fly.io, Railway, a server of your own).
# Render does not need this: it uses render.yaml.
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server.js ./
COPY game ./game
COPY public ./public
RUN mkdir -p /data && chown node:node /data
ENV NODE_ENV=production PORT=8787 TIDEWRIGHTS_DATA=/data
EXPOSE 8787
USER node
CMD ["node", "server.js"]
