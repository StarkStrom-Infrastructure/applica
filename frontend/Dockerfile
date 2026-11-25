# Base image
FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS base
WORKDIR /usr/src/app
ENV NODE_ENV=production

# Stage 1
FROM base AS build
# Install dependencies
COPY bun.lock package.json ./
RUN bun install --frozen-lockfile
# Build app
COPY . .
RUN bun run build

# Stage 2
FROM base AS release
# Security updates of the Debian base image - Trivy (.github/workflows/trivy.yml)
# flags every high/critical finding that already has a fix
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
# Copy artifacts
WORKDIR /app
COPY --from=build /usr/src/app/.output .
# Set by CI: the release tag (e.g. v1.2.0) or branch name, and the commit
ARG VERSION=dev
ARG COMMIT=
ENV NUXT_PUBLIC_APP_VERSION=$VERSION
ENV NUXT_PUBLIC_APP_COMMIT=$COMMIT
# Run app with bun
USER bun
EXPOSE 3000/tcp
ENV NUXT_HOST=0.0.0.0
# Nitro reads NUXT_HOST itself (exec form would not expand "$NUXT_HOST")
ENTRYPOINT ["bun", "run", "./server/index.mjs"]
