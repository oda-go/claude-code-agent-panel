FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY lib ./lib
COPY server ./server
COPY public ./public
ENV PANEL_DB=/data/panel.db PANEL_PORT=4317 NODE_ENV=production
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 4317
USER node
CMD ["node", "--no-warnings", "server/server.mjs"]
