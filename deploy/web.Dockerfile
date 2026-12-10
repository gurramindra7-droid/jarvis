# Builds the React app, then serves it with Caddy (automatic HTTPS + reverse proxy to the API).
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM caddy:2-alpine
COPY --from=build /app/dist /srv
