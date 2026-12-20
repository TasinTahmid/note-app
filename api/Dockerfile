# One image, three commands:
#   node src/server.js          -> api (default)
#   node src/worker.js          -> worker (Phase 3)
#   npx prisma migrate deploy   -> database migration

# ---- Stage 1: install dependencies and generate the Prisma client ----
FROM node:20-alpine AS build
WORKDIR /app
# Prisma checks the installed OpenSSL version to pick the right engine binary.
RUN apk add --no-cache openssl
# Copy manifests first: this layer stays cached until dependencies change.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY prisma ./prisma
RUN npx prisma generate

# ---- Stage 2: runtime image ----
FROM node:20-alpine
WORKDIR /app
RUN apk add --no-cache openssl
ENV NODE_ENV=production

# Owned by "node" because the Prisma CLI needs write access to its engines folder.
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node src ./src

# Declared last so that a new version does not invalidate the layers above.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

# Non-root user that ships with the official Node image.
USER node
EXPOSE 4000

# Exec form: node is PID 1 and receives SIGTERM directly. "npm start" or a shell
# in between can swallow the signal and break graceful shutdown.
CMD ["node", "src/server.js"]
