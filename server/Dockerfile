# RAG 2.O API image (Node 22, Debian slim: onnxruntime for the local embedder needs glibc)
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
RUN chown node:node /app
USER node
COPY --chown=node:node package*.json ./
RUN npm ci --omit=dev
COPY --chown=node:node src ./src
# private upload storage (mounted as a volume in production)
RUN mkdir -p storage
EXPOSE 5000
CMD ["node", "--max-old-space-size=4096", "src/index.js"]
