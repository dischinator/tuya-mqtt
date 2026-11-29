# Keine Build-Stufe nötig: reines JavaScript, keine nativen Abhängigkeiten.
FROM node:24-slim

ENV NODE_ENV=production \
    HOME=/tmp \
    NODE_OPTIONS=--max-old-space-size=128 \
    DEBUG=tuya-mqtt:info,tuya-mqtt:error

WORKDIR /app

# Abhängigkeiten zuerst (Layer-Cache), strikt aus dem Lockfile, ohne Dev-Abhängigkeiten
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force

# Nur die zur Laufzeit benötigten Quellen
COPY tuya-mqtt.js ./
COPY lib/ ./lib/
COPY devices/ ./devices/

# Unprivilegierter User, kein Login-Shell
RUN useradd -r -u 10003 -s /usr/sbin/nologin app
USER 10003:10003

# config.json und devices.conf werden zur Laufzeit read-only nach /app gemountet.
# Node läuft direkt als PID 1 und behandelt SIGTERM selbst.
CMD ["node", "tuya-mqtt.js"]
