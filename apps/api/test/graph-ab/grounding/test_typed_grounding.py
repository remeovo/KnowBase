import json
import tempfile
import unittest
from dataclasses import asdict, replace
from pathlib import Path

import clause_witness
from clause_witness import Proposition, check_proposition, read_clause
from fixture import digest
from propose import MODELS
from typed_fixture import load_cases, parse_proposition
from typed_run import MODEL, evaluate, inspect


SEND_SPAN = "When replication is active, the primary can send changes to the standby."
SEND = Proposition("sends", "the primary", "changes", "the standby", "can", "When replication is active")
PULL_SPAN = "Kafka followers pull messages from the leader."
PULL = Proposition("pulls", "Kafka followers", "messages", "the leader")


def reply(fact):
    return {
        "model": MODEL,
        "done": True,
        "done_reason": "stop",
        "message": {"content": json.dumps({"fact": fact})},
    }


class ClauseWitnessTest(unittest.TestCase):
    def test_direction_type_modality_and_condition_are_separate(self):
        self.assertEqual(read_clause(SEND_SPAN), SEND)
        self.assertEqual(read_clause(PULL_SPAN), PULL)
        self.assertEqual(
            read_clause("The watcher may initiate failover if the primary is unavailable."),
            Proposition("initiates", "The watcher", "failover", modal="may", guard="if the primary is unavailable"),
        )
        self.assertEqual(
            read_clause("The record is considered committed when all replicas confirm."),
            Proposition("classifies", "The record", "committed", guard="when all replicas confirm"),
        )

    def test_rejects_anchored_but_changed_roles_type_or_scope(self):
        for fact in (
            replace(SEND, actor=SEND.peer, peer=SEND.actor),
            replace(SEND, relation="receives"),
            replace(SEND, guard=None),
            replace(SEND, guard="When replication"),
            replace(SEND, modal="will"),
        ):
            with self.subTest(fact=fact):
                self.assertEqual(check_proposition(SEND_SPAN, fact), "proposition-mismatch")
        reversed_pull = replace(PULL, actor=PULL.peer, peer=PULL.actor)
        self.assertEqual(check_proposition(PULL_SPAN, reversed_pull), "proposition-mismatch")

    def test_cannot_project_assertions_out_of_complex_or_negated_syntax(self):
        for span in (
            "The application will not receive uncommitted messages from the broker.",
            "The application can receive no uncommitted messages from the broker.",
            "The application does not claim it can receive messages from the broker.",
            "Only the application can receive messages from the broker.",
            "A producer claims the broker sends messages to the consumer.",
            "If connected, the primary sends a batch to the standby unless paused.",
            "The primary sends not only batches to the standby.",
            "The primary sends messages to the standby, then starts failover.",
            "Replication runs. The primary sends messages to the standby.",
            "They pull data from publications.",
        ):
            with self.subTest(span=span):
                self.assertIsNone(read_clause(span))

    def test_does_not_weaken_exception_or_only_if(self):
        for guard in ("unless the primary is down", "only if the primary is ready"):
            span = f"The standby can pull records from the primary {guard}."
            fact = read_clause(span)
            self.assertEqual(fact.guard, guard)
            self.assertEqual(check_proposition(span, replace(fact, guard=None)), "proposition-mismatch")


class TypedGroundingTest(unittest.TestCase):
    def test_fixture_rejects_tampered_source_witness_and_embedded_span(self):
        with tempfile.TemporaryDirectory() as path:
            directory = Path(path)
            source = directory / "test-source.sgml"
            source.write_text(f"\n<p>{SEND_SPAN}</p>\n", encoding="utf-8")
            fixture_path = directory / "corpus.json"
            fixture = {
                "schema": "graph-typed-grounding-v1",
                "witnessSha256": digest(Path(clause_witness.__file__)),
                "sources": {"test-source": {"path": "upstream.sgml", "sha256": digest(source)}},
                "cases": [{"id": "one", "source": "test-source", "lines": [2, 2], "span": SEND_SPAN, "gold": asdict(SEND)}],
            }
            fixture_path.write_text(json.dumps(fixture), encoding="utf-8")
            self.assertEqual(load_cases(directory, fixture_path)[0]["gold"], SEND)
            fixture["cases"][0]["span"] = "Fabricated evidence."
            fixture_path.write_text(json.dumps(fixture), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "not in source"):
                load_cases(directory, fixture_path)
            fixture["witnessSha256"] = "other"
            fixture_path.write_text(json.dumps(fixture), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "witness changed"):
                load_cases(directory, fixture_path)
            fixture["witnessSha256"] = digest(Path(clause_witness.__file__))
            fixture_path.write_text(json.dumps(fixture), encoding="utf-8")
            source.write_text(SEND_SPAN, encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "source bytes"):
                load_cases(directory, fixture_path)

    def test_roles_cannot_use_partial_words_or_missing_peer(self):
        with self.assertRaisesRegex(ValueError, "Unanchored"):
            parse_proposition({**asdict(SEND), "theme": "change"}, SEND_SPAN)
        with self.assertRaisesRegex(ValueError, "typed role"):
            parse_proposition({**asdict(PULL), "peer": None}, PULL_SPAN)

    def test_candidate_response_rejects_invalid_and_incomplete_structures(self):
        self.assertEqual(inspect(reply(None), SEND_SPAN), ("abstained", None))
        self.assertEqual(inspect(reply(asdict(SEND)), SEND_SPAN), ("anchored", SEND))
        self.assertEqual(inspect({**reply(asdict(SEND)), "done_reason": "length"}, SEND_SPAN), ("unfinished", None))
        self.assertEqual(inspect(reply({**asdict(SEND), "extra": True}), SEND_SPAN), ("invalid", None))
        with self.assertRaisesRegex(ValueError, "incomplete"):
            inspect({**reply(asdict(SEND)), "done": False}, SEND_SPAN)

    def test_candidate_transport_only_gets_span_and_requires_independent_match(self):
        calls = []
        rows = []

        def request(endpoint, payload=None):
            calls.append(endpoint)
            if endpoint == "tags":
                return {"models": [{"name": MODEL, "digest": MODELS[MODEL][1]}]}
            self.assertEqual(payload["messages"][1], {"role": "user", "content": SEND_SPAN})
            self.assertNotIn("secret-label", json.dumps(payload))
            if calls.count("chat") == 2:
                raise TimeoutError
            return reply(asdict(replace(SEND, guard=None)))

        case = {"id": "secret-label", "source": "source", "span": SEND_SPAN, "gold": SEND}
        with self.assertRaises(TimeoutError):
            evaluate([case, case, case], rows.append, request)
        self.assertEqual(calls, ["tags", "chat", "chat"])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["witness"], "exact")
        self.assertEqual(rows[0]["unverified"], "nonmatching")
        self.assertEqual(rows[0]["gate"], "proposition-mismatch")
        self.assertEqual(rows[0]["verified"], "miss")


if __name__ == "__main__":
    unittest.main()
