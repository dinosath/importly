# Frontend — Nginx
FROM node:22-alpine AS builder
WORKDIR /app
COPY packages/importly-core/package.json ./
RUN npm install --registry https://registry.npmjs.org/
COPY packages/importly-core/ .
RUN npm run build

FROM nginx:alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80