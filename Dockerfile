FROM node:24-bookworm-slim

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/var/lib/team-drop

RUN install -d -m 0700 -o node -g node /var/lib/team-drop /var/lib/team-drop/photos

COPY package.json server.js ./
COPY public/ ./public/

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/lottery').then(response => process.exit(response.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "server.js"]
