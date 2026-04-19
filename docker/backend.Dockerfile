# Backend — Debian bookworm-slim
FROM rust:1-bookworm AS builder
WORKDIR /app
COPY Cargo.toml Cargo.lock* ./
COPY crates crates
RUN cargo build --release -p importly-server

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libssl3 curl \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/target/release/importly-server /usr/local/bin/importly-server

ENV HOST=0.0.0.0 PORT=3000
EXPOSE 3000
ENTRYPOINT ["importly-server"]
