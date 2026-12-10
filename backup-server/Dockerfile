FROM node:24-alpine
WORKDIR /app
RUN mkdir /backup-data && chown node:node /backup-data
COPY server.mjs ./
USER node
CMD ["node", "server.mjs"]
