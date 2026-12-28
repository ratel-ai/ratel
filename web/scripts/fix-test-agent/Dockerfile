FROM python:3.13-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1
RUN pip install --no-cache-dir ratel-ai==0.16.0
COPY agent.py ./
USER nobody
EXPOSE 8080
CMD ["python", "agent.py"]
