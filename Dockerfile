# velvet rot — single image: FastAPI backend that also serves the frontend
FROM python:3.12-slim

WORKDIR /app

# deps first (better layer caching)
COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

# app code
COPY backend/ backend/
COPY frontend/ frontend/

# data lives on a volume, outside the image (survives rebuilds)
ENV VR_DB=/data/velvet_rot.db \
    PYTHONUNBUFFERED=1
RUN mkdir -p /data

EXPOSE 8139
WORKDIR /app/backend

# simple healthcheck hitting the API
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8139/api/health',timeout=3).status==200 else 1)"

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8139"]
