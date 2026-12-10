# Development preview; build locally or in synthetic CI. No credentials at build time.
FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json ./
RUN npm install --ignore-scripts --omit=dev && npm cache clean --force
COPY src/ ./src/
RUN install -d -m 0700 -o node -g node /home/node/.expense-mcp
USER node
ENV NODE_ENV=production
ENV EXPENSE_MCP_DB=/home/node/.expense-mcp/operations.db
CMD ["node","--experimental-strip-types","src/server.ts"]
