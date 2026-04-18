FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
RUN mkdir -p /app/data
# IMPORTANTE: No EasyPanel, configure um Volume Mount:
#   Caminho do container: /app/data
#   Isso persiste o banco de dados, vendas importadas e gastos de ads entre deploys
VOLUME ["/app/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD wget -qO- http://localhost:3000/health || exit 1
CMD ["node", "src/server.js"]
