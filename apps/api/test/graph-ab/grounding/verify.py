import argparse
import json
import math
from pathlib import Path
from time import perf_counter

from fixture import FIXTURE, digest, load_passages


MODELS = {
    "minilm": {
        "model": "cross-encoder/nli-MiniLM2-L6-H768",
        "revision": "b95119ce93d3e065de6214e38cd4a97b0f2f2c6d",
        "labels": {"contradiction", "entailment", "neutral"},
        "files": {
            "config.json": "8b0e41caff7567c0f53e6983f35591c3dec59507c9173ab125c5823394fb57f3",
            "model.safetensors": "ec9c5b6a08b60d7a01b465c7ed44b496244dfd1bed3274c95875a74cea89ab35",
            "special_tokens_map.json": "378eb3bf733eb16e65792d7e3fda5b8a4631387ca04d2015199c4d4f22ae554d",
            "tokenizer.json": "82139106e603ee4e1d5bc99d056ccbed5a92bc24848b1b5a7137c26e00d0dbf6",
            "tokenizer_config.json": "e06f5c3c435fc0255b08b5574cd574eec685390f60c85b27f83d785eb8ecaaa1",
        },
    },
    "deberta": {
        "model": "MoritzLaurer/deberta-v3-base-zeroshot-v1.1-all-33",
        "revision": "613e8c52c33e2bc0677ada4ad760f693e5e0f581",
        "labels": {"entailment", "not_entailment"},
        "files": {
            "added_tokens.json": "dc046d04c9b0ada7ae6f1dc89c465801799acdf0c9a6aab8c15a1b2d5ca4e91f",
            "config.json": "742abfc12ff3b70bc87e9e66e511247903656e0e6481e1d315ed2ba2e87b2dd2",
            "model.safetensors": "931a5ebdd83b51e917047911b75ce3b6fe4af3ec2be0feab56d6515c5177f3c5",
            "special_tokens_map.json": "9463f61e1b109a8eb4688b829260d7c6b1e6dff04c98ff7269bb89e2b92369b9",
            "tokenizer.json": "05402ffae6dd382a8491b1d29bfc139bec5d332662e86a026f433ce54c25c202",
            "tokenizer_config.json": "557b3d33d3f41b81ad769244e506549e98a1857d41dd58160aacd4d98d710b5a",
        },
    },
}
TOKEN_LIMIT = 512
THRESHOLDS = (0.5, 0.9, 0.95, 0.99)


def score_contrasts(passages, scorer):
    return [
        {
            "passage": passage["id"],
            "kind": kind,
            "claim": claim,
            "scores": scorer(passage["premise"], claim),
        }
        for passage in passages
        for kind, claim in passage["claims"]
    ]


def summarize(rows):
    positives = [row["scores"]["entailment"] for row in rows if row["kind"] == "supported"]
    negatives = [row["scores"]["entailment"] for row in rows if row["kind"] != "supported"]
    if not positives or not negatives or not all(
        math.isfinite(score) and 0 <= score <= 1 for score in positives + negatives
    ):
        raise ValueError("Invalid contrast scores")
    return {
        "supported": len(positives),
        "unsupported": len(negatives),
        "thresholds": [
            {
                "threshold": threshold,
                "trueAccepts": sum(score >= threshold for score in positives),
                "falseAccepts": sum(score >= threshold for score in negatives),
            }
            for threshold in THRESHOLDS
        ],
        "separable": min(positives) > max(negatives),
    }


def load_scorer(directory, spec):
    for filename, expected in spec["files"].items():
        if digest(directory / filename) != expected:
            raise ValueError(f"Model artifact digest mismatch: {filename}")

    import torch
    import transformers

    torch.set_num_threads(2)
    tokenizer = transformers.AutoTokenizer.from_pretrained(directory, local_files_only=True)
    model = transformers.AutoModelForSequenceClassification.from_pretrained(
        directory, local_files_only=True, use_safetensors=True
    ).eval()
    if set(model.config.id2label.values()) != spec["labels"]:
        raise ValueError("Unexpected inference labels")

    def score(premise, claim):
        encoded = tokenizer(premise, claim, truncation=False, return_tensors="pt")
        if encoded.input_ids.shape[-1] > TOKEN_LIMIT:
            raise ValueError("Inference input exceeds token limit")
        with torch.inference_mode():
            probabilities = model(**encoded).logits[0].softmax(dim=-1).tolist()
        return {label: probabilities[index] for index, label in model.config.id2label.items()}

    return score, {"torch": str(torch.__version__), "transformers": transformers.__version__}


def main():
    parser = argparse.ArgumentParser(description="Offline development contrast test; never writes to the graph.")
    parser.add_argument("sources", type=Path)
    parser.add_argument("model_dir", type=Path)
    parser.add_argument("--model", choices=MODELS, required=True)
    args = parser.parse_args()
    started = perf_counter()
    passages = load_passages(args.sources)
    spec = MODELS[args.model]
    scorer, runtime = load_scorer(args.model_dir, spec)
    inference = perf_counter()
    rows = score_contrasts(passages, scorer)
    print(json.dumps({
        "fixtureSha256": digest(FIXTURE),
        "model": spec["model"],
        "revision": spec["revision"],
        "runtime": runtime,
        "loadSeconds": inference - started,
        "inferenceSeconds": perf_counter() - inference,
        "summary": summarize(rows),
        "rows": rows,
    }, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
