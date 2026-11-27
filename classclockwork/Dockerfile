FROM node:22-alpine
WORKDIR /app
COPY . .
ENV PORT=3000 HOST=0.0.0.0 DB_FILE=/data/classclockwork.db
VOLUME /data
EXPOSE 3000
CMD ["npm", "start"]
