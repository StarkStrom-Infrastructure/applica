# Base image
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /usr/src/app
ENV NODE_ENV=production

# Stage 1
FROM base AS install
# Install dependencies
COPY bun.lock package.json ./
RUN bun install --frozen-lockfile --production

# Stage 2
FROM base AS release
# Security updates of the Debian base image - Trivy (.github/workflows/trivy.yml)
# flags every high/critical finding that already has a fix
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
# Copy artifacts
WORKDIR /app
COPY --from=install /usr/src/app/node_modules node_modules
COPY . .
# Run app with bun, applying any pending DB migrations first
USER bun
EXPOSE 8080/tcp
ENTRYPOINT ["sh", "-c", "bun run db:migrate && exec bun run src/index.ts"]
