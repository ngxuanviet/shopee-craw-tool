FROM mcr.microsoft.com/playwright:v1.60.0-jammy

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src/ ./src/

RUN mkdir -p config

VOLUME ["/app/config"]

EXPOSE 3211

ENV HOST=0.0.0.0
ENV PORT=3211

CMD ["node", "src/server.js"]
