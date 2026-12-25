FROM python:3.12-slim
WORKDIR /app
COPY app.py .
COPY static ./static
ENV PYTHONUNBUFFERED=1 PORT=8000 APPU_DB_PATH=/data/store.db
EXPOSE 8000
CMD ["python", "app.py"]
