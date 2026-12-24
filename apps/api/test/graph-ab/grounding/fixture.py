import hashlib
import html
import json
import re
from pathlib import Path


FIXTURE = (
    Path(__file__).resolve().parents[5]
    / "benchmarks/graph-grounding-dev-v1/contrasts.json"
)
LABELS = {"supported", "reverse", "scope", "negation", "cooccurrence"}


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def load_passages(directory, fixture_path=FIXTURE):
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
    if fixture["schema"] != "graph-grounding-dev-v1":
        raise ValueError("Unknown grounding fixture schema")

    source_lines = {}
    for source_id, source in fixture["sources"].items():
        filename = directory / Path(source["path"]).name
        if digest(filename) != source["sha256"]:
            raise ValueError(f"Source digest mismatch: {source_id}")
        source_lines[source_id] = filename.read_text(encoding="utf-8").split("\n")

    passages = []
    seen = set()
    for passage in fixture["passages"]:
        lines = source_lines[passage["source"]]
        start, end = passage["lines"]
        claims = passage["claims"]
        if (
            passage["id"] in seen
            or not 1 <= start <= end <= len(lines)
            or not claims
            or any(label not in LABELS or not claim.strip() for label, claim in claims)
            or sum(label == "supported" for label, _ in claims) != 1
        ):
            raise ValueError(f"Invalid grounding passage: {passage['id']}")
        seen.add(passage["id"])
        premise = "\n".join(lines[start - 1 : end])
        if fixture["sources"][passage["source"]]["path"].endswith(".html"):
            premise = html.unescape(re.sub(r"<[^>]+>", "", premise))
        premise = " ".join(premise.split())
        if not premise:
            raise ValueError(f"Empty grounding passage: {passage['id']}")
        passages.append({**passage, "premise": premise})

    if not passages:
        raise ValueError("No grounding passages")
    return passages
