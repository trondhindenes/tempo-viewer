# syntax=docker/dockerfile:1
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts index.html ./
COPY src src
COPY server server
# Typechecks the frontend and the server, then builds the frontend into dist/
RUN npm run build

# The backend has no npm dependencies (Node runs its TypeScript directly), so the runtime
# image is just Node, the server source and the built frontend.
FROM node:26-alpine
WORKDIR /app
ARG VERSION=dev
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    TEMPO_URL=http://tempo:3200 \
    APP_VERSION=${VERSION} \
    AUTH_EMAIL_HEADER=x-forwarded-email
COPY package.json ./
COPY server server
COPY --from=build /app/dist dist
# One port: the web UI and the /api/* Tempo proxy. /healthz is unauthenticated.
EXPOSE 8080
# Numeric, so a Deployment's runAsNonRoot can verify it: the base image's node user.
USER 1000:1000
CMD ["node", "server/index.ts"]
