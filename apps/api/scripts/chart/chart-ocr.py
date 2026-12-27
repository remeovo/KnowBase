import argparse
import hashlib
import json
import os
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("image", type=Path)
    arguments = parser.parse_args()
    if not 33 <= arguments.image.stat().st_size <= 2 * 1024 * 1024:
        parser.error("expected a bounded PNG")
    image = arguments.image.read_bytes()
    if (
        image[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
        or not 160 <= int.from_bytes(image[16:20], "big") <= 1600
        or not 120 <= int.from_bytes(image[20:24], "big") <= 1200
    ):
        parser.error("expected a bounded PNG")

    os.environ.update(
        MINERU_MODEL_SOURCE="local", HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1"
    )
    from mineru.model.ocr.pp_ocr_v6_onnx import PPOCRv6ONNX
    from mineru.model.registry import MINERU_4_MODELS_ONNX

    ocr = PPOCRv6ONNX(
        det_model_path=str(MINERU_4_MODELS_ONNX.ocr_det.ensure()),
        rec_model_path=str(MINERU_4_MODELS_ONNX.ocr_rec.ensure()),
        device="cpu",
        enable_merge_det_boxes=False,
        intra_op_num_threads=2,
    )
    print(
        json.dumps(
            {
                "imageSha256": hashlib.sha256(image).hexdigest(),
                "boxes": [
                    {"box": box, "text": text, "confidence": float(confidence)}
                    for box, (text, confidence) in (ocr.ocr(image)[0] or [])
                ],
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
