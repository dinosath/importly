# Default Dockerfile — fullstack image (backend serves static frontend)
# See docker/ for individual images: backend, backend-alpine, frontend, fullstack

FROM rust:1-bookworm AS backend-builder
WORKDIR /app
COPY Cargo.toml Cargo.lock* ./
COPY crates crates
RUN cargo build --release -p importly-server

FROM node:22-alpine AS frontend-builder
WORKDIR /app
COPY packages/importly-core/package.json ./
RUN npm install --registry https://registry.npmjs.org/
COPY packages/importly-core/ .
RUN npm run build

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libssl3 curl \
    && rm -rf /var/lib/apt/lists/*
COPY --from=backend-builder /app/target/release/importly-server /usr/local/bin/importly-server
COPY --from=frontend-builder /app/dist /srv/static

ENV HOST=0.0.0.0 PORT=3000 STATIC_DIR=/srv/static
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --retries=3 \
    CMD curl -f http://localhost:3000/api/health || exit 1
ENTRYPOINT ["importly-server"]
