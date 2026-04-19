# Backend — Alpine
FROM rust:1-alpine AS builder
RUN apk add --no-cache musl-dev openssl-dev openssl-libs-static pkgconf
WORKDIR /app
COPY Cargo.toml Cargo.lock* ./
COPY crates crates
ENV OPENSSL_STATIC=1
RUN cargo build --release -p importly-server

FROM alpine:3.20
RUN apk add --no-cache ca-certificates curl
COPY --from=builder /app/target/release/importly-server /usr/local/bin/importly-server

ENV HOST=0.0.0.0 PORT=3000
EXPOSE 3000
ENTRYPOINT ["importly-server"]
