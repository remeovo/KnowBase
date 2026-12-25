import hashlib
import json
import re
from pathlib import Path

import clause_witness
from clause_witness import Proposition
from fixture import FIXTURE, digest


TYPED_FIXTURE = FIXTURE.parents[1] / "graph-typed-grounding-v1/corpus.json"
MAX_CASES = 9
RELATIONS = {relation for relation, _ in clause_witness.RULES}
MODALS = {"stated", "can", "may", "must", "will"}


def parse_proposition(data, span):
    if not isinstance(data, dict) or set(data) != set(Proposition.__dataclass_fields__):
        raise ValueError("Unexpected proposition fields")
    for key in ("actor", "theme", "peer", "guard"):
        value = data[key]
        if key in {"peer", "guard"} and value is None:
            continue
        if not isinstance(value, str) or not value or value != value.strip():
            raise ValueError(f"Malformed proposition field: {key}")
        if not re.search(rf"(?<!\w){re.escape(value)}(?!\w)", span):
            raise ValueError(f"Unanchored proposition field: {key}")
    if (
        data["relation"] not in sorted(RELATIONS)
        or data["modal"] not in sorted(MODALS)
        or (data["peer"] and data["actor"].casefold() == data["peer"].casefold())
        or (data["relation"] in {"pulls", "receives"} and data["peer"] is None)
        or (data["relation"] in {"initiates", "classifies"} and data["peer"] is not None)
    ):
        raise ValueError("Invalid typed role or modality")
    return Proposition(**data)


def load_cases(directory, fixture_path=TYPED_FIXTURE):
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
    if fixture["schema"] != "graph-typed-grounding-v1":
        raise ValueError("Unknown typed fixture schema")
    if fixture["witnessSha256"] != digest(Path(clause_witness.__file__)):
        raise ValueError("Frozen clause witness changed")
    prior_files = {source["sha256"] for source in json.loads(FIXTURE.read_text())["sources"].values()}
    source_lines = {}
    for source_id, source in fixture["sources"].items():
        if not re.fullmatch(r"[a-z][a-z-]+", source_id):
            raise ValueError(f"Invalid source id: {source_id}")
        filename = directory / (source_id + Path(source["path"]).suffix)
        raw = filename.read_bytes()
        if hashlib.sha256(raw).hexdigest() != source["sha256"] or source["sha256"] in prior_files:
            raise ValueError(f"Unexpected source bytes: {source_id}")
        source_lines[source_id] = raw.decode("utf-8").split("\n")

    if not 1 <= len(fixture["cases"]) <= MAX_CASES:
        raise ValueError("Typed case count is out of bounds")
    cases = []
    seen = set()
    for case in fixture["cases"]:
        lines = source_lines[case["source"]]
        start, end = case["lines"]
        span = case["span"]
        if (
            case["id"] in seen
            or not 1 <= start <= end <= len(lines)
            or not 2 <= len(span) <= 420
            or not span.endswith(".")
        ):
            raise ValueError(f"Invalid typed case: {case['id']}")
        excerpt = re.sub(r"<[^>]+>", "", " ".join(lines[start - 1 : end]))
        if span not in " ".join(excerpt.split()):
            raise ValueError(f"Typed span not in source: {case['id']}")
        gold = case["gold"]
        if gold is not None:
            gold = parse_proposition({"peer": None, "modal": "stated", "guard": None, **gold}, span)
        cases.append({**case, "gold": gold})
        seen.add(case["id"])
    return cases
