# ---- Stage 1: install dependencies and build ----
FROM node:24-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# Copy manifests first: this layer stays cached until dependencies change.
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- Stage 2: runtime image ----
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# The standalone output leaves out static files, so copy them next to server.js.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public

# Listen on all interfaces, otherwise the ALB cannot reach the container.
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
# Keep idle connections open longer than the ALB does (60s). Next.js closes them
# after 5s by default, and the ALB then returns random 502s.
ENV KEEP_ALIVE_TIMEOUT=65000

# Read at runtime by the footer and /healthz. Declared last so that a new
# version does not invalidate the layers above.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

# Non-root user that ships with the official Node image.
USER node
EXPOSE 3000

# Exec form: node is PID 1 and receives SIGTERM directly. "npm start" or a shell
# in between can swallow the signal and break graceful shutdown.
CMD ["node", "server.js"]
