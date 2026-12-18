FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY db ./db
COPY web ./web
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
ARG GIT_SHA=local
ENV NODE_ENV=production
ENV SCAMDRILL_GIT_SHA=${GIT_SHA}
ENV PORT=8080 HOST=0.0.0.0 DB_PATH=/data/scamdrill.db WEB_DIR=/app/dist/web
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
EXPOSE 8080
CMD ["node", "dist/src/main.js"]
