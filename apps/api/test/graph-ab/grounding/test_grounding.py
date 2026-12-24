import json
import tempfile
import unittest
from pathlib import Path

from fixture import digest, load_passages
from propose import MODELS, generate, inspect_response, validate_candidate
from verify import score_contrasts, summarize


MODEL = "qwen2.5:0.5b"
PREMISE = "When connected, the master sends a stream to the replica."
FACT = {
    "subject": "the master",
    "action": "sends a stream to",
    "object": "the replica",
    "scope": "When connected",
    "quote": PREMISE,
}


def response(content, reason="stop"):
    return {
        "model": MODEL,
        "done": True,
        "done_reason": reason,
        "message": {"content": content},
    }


class GroundingTest(unittest.TestCase):
    def test_source_range_is_read_only_after_digest_verification(self):
        with tempfile.TemporaryDirectory() as tempdir:
            directory = Path(tempdir)
            source = directory / "source.html"
            source.write_text(f"hidden\n<p>{PREMISE} &amp; more</p>\nignored", encoding="utf-8")
            fixture = directory / "fixture.json"
            fixture.write_text(json.dumps({
                "schema": "graph-grounding-dev-v1",
                "sources": {"source": {"path": source.name, "sha256": digest(source)}},
                "passages": [{
                    "id": "passage",
                    "source": "source",
                    "lines": [2, 2],
                    "claims": [["supported", "The master sends a stream."]],
                }],
            }), encoding="utf-8")
            self.assertEqual(load_passages(directory, fixture)[0]["premise"], f"{PREMISE} & more")
            source.write_text("other", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "digest mismatch"):
                load_passages(directory, fixture)

    def test_anchoring_is_not_direction_or_scope_validation(self):
        self.assertEqual(validate_candidate(FACT, PREMISE), "anchored")
        reversed_fact = {**FACT, "subject": FACT["object"], "object": FACT["subject"], "scope": ""}
        self.assertEqual(validate_candidate(reversed_fact, PREMISE), "anchored")
        self.assertEqual(validate_candidate({**FACT, "quote": "private"}, PREMISE), "quote-not-in-source")
        self.assertEqual(validate_candidate({**FACT, "scope": "always"}, PREMISE), "field-not-in-quote")
        self.assertEqual(validate_candidate({**FACT, "scope": None}, PREMISE), "invalid-fields")
        duplicate = {**FACT, "object": FACT["subject"]}
        self.assertEqual(validate_candidate(duplicate, PREMISE), "identical-endpoints")

    def test_malformed_truncated_and_excess_output_never_proposes_facts(self):
        valid = json.dumps({"facts": [FACT]})
        for content, reason, state in (
            ("{", "stop", "invalid-output"),
            (valid, "length", "unfinished"),
            (json.dumps({"facts": [FACT] * 3}), "stop", "invalid-output"),
        ):
            result = inspect_response(response(content, reason), MODEL, PREMISE)
            self.assertEqual(result, {"state": state, "candidates": []})
        with self.assertRaisesRegex(ValueError, "Unexpected Ollama model"):
            inspect_response(response(valid), "qwen3:1.7b", PREMISE)

    def test_source_span_uses_the_fixture_passage_not_a_model_quote(self):
        span_fact = {key: value for key, value in FACT.items() if key != "quote"}
        valid = json.dumps({"facts": [span_fact, FACT]})
        result = inspect_response(response(valid), MODEL, PREMISE, source_span=True)
        self.assertEqual(result["candidates"], [
            {"fact": span_fact, "state": "anchored"},
            {"fact": FACT, "state": "invalid-fields"},
        ])
        self.assertEqual(validate_candidate(span_fact, "unrelated", True), "field-not-in-quote")

    def test_candidate_budgets_fail_before_any_request(self):
        for passages in ([], [{"premise": PREMISE}] * 7, [{"premise": "我" * 700}]):
            with self.assertRaisesRegex(ValueError, "out of bounds"):
                generate(MODEL, passages, self.fail, self.fail)

    def test_generation_hides_labels_and_does_not_retry_a_failed_request(self):
        calls = []
        rows = []

        def request(endpoint, payload=None):
            calls.append(endpoint)
            if endpoint == "tags":
                return {"models": [{"name": MODEL, "digest": MODELS[MODEL][1]}]}
            self.assertEqual(payload["messages"][1]["content"], PREMISE)
            self.assertNotIn("frozen-gold", json.dumps(payload))
            if calls.count("chat") == 2:
                raise TimeoutError
            return response(json.dumps({"facts": [FACT]}))

        passages = [
            {"id": f"passage-{index}", "premise": PREMISE, "claims": "frozen-gold"}
            for index in range(3)
        ]
        with self.assertRaises(TimeoutError):
            generate(MODEL, passages, rows.append, request)
        self.assertEqual(calls, ["tags", "chat", "chat"])
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[1]["candidates"][0]["state"], "anchored")

    def test_pin_mismatch_prevents_generation(self):
        calls = []

        def request(endpoint):
            calls.append(endpoint)
            return {"models": [{"name": MODEL, "digest": "other"}]}

        with self.assertRaisesRegex(ValueError, "model digest mismatch"):
            generate(MODEL, [{"id": "one", "premise": PREMISE}], self.fail, request)
        self.assertEqual(calls, ["tags"])

    def test_threshold_summary_keeps_false_accepts_and_inseparability_visible(self):
        claims = [["supported", "forward"], ["reverse", "backward"], ["scope", "wider"]]
        probabilities = {"forward": 0.95, "backward": 0.96, "wider": 0.1}
        rows = score_contrasts(
            [{"id": "case", "premise": PREMISE, "claims": claims}],
            lambda _, claim: {"entailment": probabilities[claim]},
        )
        summary = summarize(rows)
        self.assertFalse(summary["separable"])
        self.assertEqual(summary["supported"], 1)
        self.assertEqual(summary["unsupported"], 2)
        self.assertEqual(summary["thresholds"][2], {
            "threshold": 0.95, "trueAccepts": 1, "falseAccepts": 1
        })
        rows[0]["scores"]["entailment"] = float("nan")
        with self.assertRaisesRegex(ValueError, "Invalid contrast scores"):
            summarize(rows)


if __name__ == "__main__":
    unittest.main()
