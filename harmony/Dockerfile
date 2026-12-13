# HARMONY staging image (Railway). Secrets come from service variables; PRIVATE_DIR is a mounted volume.
FROM node:22.23-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip fonts-liberation \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt ./
RUN pip3 install --break-system-packages --no-cache-dir -r requirements.txt
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY . .
ENV HOST=0.0.0.0 PRIVATE_DIR=/data PYTHON_BIN=python3
CMD ["sh", "scripts/railway-start.sh"]
