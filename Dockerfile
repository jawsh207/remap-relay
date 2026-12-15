# ReMap short-link relay for a VPS. Put it behind a reverse proxy with HTTPS (see README.md).
FROM node:22-alpine
WORKDIR /relay
COPY package.json ./
COPY src ./src
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0
USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
