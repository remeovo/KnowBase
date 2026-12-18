FROM python:3.12.14-slim-bookworm
WORKDIR /gateway
COPY services/model-gateway/requirements.txt /gateway/requirements.txt
COPY services/model-gateway/requirements.lock.txt /gateway/requirements.lock.txt
RUN pip install --no-cache-dir -c requirements.lock.txt -r requirements.txt
COPY services/model-gateway/config.json services/model-gateway/config.vision.json /gateway/
ENV LITELLM_TELEMETRY=False LITELLM_LOCAL_MODEL_COST_MAP=True
USER 65532:65532
EXPOSE 4000
CMD ["litellm", "--config", "/gateway/config.json", "--host", "0.0.0.0", "--port", "4000", "--num_workers", "1"]
