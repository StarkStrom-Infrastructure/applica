# Base image
FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS base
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
