FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=optional
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --include=optional && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY public ./public
COPY database ./database
USER node
EXPOSE 4000
# The server applies pending migrations itself before it starts listening.
CMD ["node", "dist/server.js"]
