FROM node:20-alpine
WORKDIR /app
COPY server.js fireline-online.html ./
ENV PORT=8080
ENV DATA_DIR=/data
RUN mkdir -p /data
EXPOSE 8080
CMD ["node", "server.js"]
