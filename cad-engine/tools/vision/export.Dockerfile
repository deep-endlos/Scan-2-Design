# CPU image for export_onnx.py (build-time tool, not part of the product image).
#   docker build -f cad-engine/tools/vision/export.Dockerfile -t sd-vision-export cad-engine/tools/vision
FROM python:3.12-slim-bookworm
RUN pip install --no-cache-dir torch==2.5.1 torchvision==0.20.1 --index-url https://download.pytorch.org/whl/cpu
RUN pip install --no-cache-dir pillow==11.0.0 pyyaml==6.0.2 safetensors==0.4.5 scipy==1.14.1 tensorboard==2.18.0 \
    numpy==2.1.3 onnx==1.17.0 onnxruntime==1.20.1 loguru==0.7.3 psutil==6.1.1 matplotlib==3.9.2 \
    transformers==4.47.1 "faster-coco-eval>=1.6.6,<1.7" \
 && pip install --no-cache-dir --no-deps calflops==0.3.2 accelerate==1.2.1
WORKDIR /work
