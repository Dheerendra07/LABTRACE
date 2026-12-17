FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json ./
RUN npm install --include=optional
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --include=optional && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY public ./public
COPY database ./database
RUN mkdir -p /app/storage/uploads && chown -R node:node /app/storage
USER node
EXPOSE 4000
CMD ["/bin/sh", "-c", "node dist/scripts/migrate.js && node dist/server.js"]
