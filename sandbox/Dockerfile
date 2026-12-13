FROM python:3.12-slim
RUN python -m pip install --no-cache-dir pytest==8.4.2 pytest-asyncio==1.2.0
ENV PYTHONDONTWRITEBYTECODE=1 HOME=/tmp
USER 65534:65534
WORKDIR /tmp
