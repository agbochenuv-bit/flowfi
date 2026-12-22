FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/

FROM dependencies AS build
RUN npm ci --workspace=backend --include=optional
COPY backend backend
WORKDIR /app/backend
RUN npm run build -- --project tsconfig.build.json

FROM dependencies AS production
RUN npm ci --workspace=backend --omit=dev --ignore-scripts

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runtime
WORKDIR /app/backend
ENV NODE_ENV=production
COPY --from=production /app/node_modules /app/node_modules
COPY --from=production /app/backend /app/backend
COPY --from=build /app/backend/dist ./dist
USER node
EXPOSE 3001
HEALTHCHECK CMD node -e 'fetch("http://127.0.0.1:" + (process.env.PORT || 3001) + "/health").then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))'
CMD ["node", "dist/index.js"]
