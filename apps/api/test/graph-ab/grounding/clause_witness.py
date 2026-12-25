import re
from dataclasses import dataclass


GUARD = r"(?:only if|as long as|if|when|unless)\b"
PREFIX = re.compile(rf"^(?P<guard>{GUARD}[^,]+), (?P<body>.+)$", re.IGNORECASE)
SUFFIX = re.compile(rf"^(?P<body>.+?) (?P<guard>{GUARD}.+)$", re.IGNORECASE)
WORD = r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*"
PHRASE = rf"{WORD}(?: {WORD}){{0,5}}"
ACTOR = rf"(?P<actor>{PHRASE}?)"
MODAL = r"(?:(?P<modal>can|may|must|will) )?"
FORBIDDEN = re.compile(
    r"\b(?:not|never|always|no|none|neither|only|except|without|and|or|"
    r"then|than|either|also|just|merely|possibly|probably|sometimes|usually|"
    r"typically|simply|generally|example|imagine|suppose|assuming|"
    r"says?|said|means?|believes?|expects?|claims?|requires?|wants?|"
    r"seems?|suggests?|might|could|would|should|if|when|unless|"
    r"before|after|until|while|because|since|where|who|which|that|whether|"
    r"against|instead|using|to|from|with|by|in|for|of|as|at|on|into|"
    r"send[s]?|pull[s]?|fetch(?:es)?|receives?|starts?|initiates?|"
    r"is|are|was|were|has|have|does|do|did|can|may|must|will)\b",
    re.IGNORECASE,
)
PRONOUN = re.compile(r"^(?:it|they|them|we|you|this|these|that|those|there|he|she|someone|something)\b", re.IGNORECASE)
RULES = tuple(
    (relation, re.compile(pattern, re.IGNORECASE))
    for relation, pattern in (
        ("sends", rf"{ACTOR} {MODAL}sends? (?P<theme>{PHRASE}?) to (?P<peer>{PHRASE})"),
        ("pulls", rf"{ACTOR} {MODAL}(?:pulls?|fetch(?:es)?) (?P<theme>{PHRASE}?) from (?P<peer>{PHRASE})"),
        ("receives", rf"{ACTOR} {MODAL}receives? (?P<theme>{PHRASE}?) from (?P<peer>{PHRASE})"),
        ("initiates", rf"{ACTOR} {MODAL}(?:starts?|initiates?) (?P<theme>{PHRASE})"),
        ("classifies", rf"{ACTOR} (?:is|are) considered (?P<theme>{PHRASE})"),
    )
)


@dataclass(frozen=True)
class Proposition:
    relation: str
    actor: str
    theme: str
    peer: str | None = None
    modal: str = "stated"
    guard: str | None = None


def split_guard(clause):
    prefix = PREFIX.fullmatch(clause)
    if prefix:
        body, guard = prefix["body"], prefix["guard"]
        if SUFFIX.fullmatch(body):
            return None
        return body, guard
    suffix = SUFFIX.fullmatch(clause)
    if suffix:
        return suffix["body"], suffix["guard"]
    return clause, None


def read_clause(sentence):
    if not 2 <= len(sentence) <= 420 or not sentence.endswith("."):
        return None
    clause = sentence[:-1]
    if re.search(r"[^a-zA-Z0-9 ,'-]", clause):
        return None
    split = split_guard(clause)
    if split is None:
        return None
    body, guard = split
    if guard:
        remainder = re.sub(rf"^{GUARD} ", "", guard, flags=re.IGNORECASE)
        if remainder == guard or len(remainder) < 3 or re.search(GUARD, remainder, re.IGNORECASE):
            return None
    for relation, rule in RULES:
        match = rule.fullmatch(body)
        if not match:
            continue
        groups = match.groupdict()
        actor, theme, peer = groups["actor"], groups["theme"], groups.get("peer")
        if any(FORBIDDEN.search(part) or PRONOUN.search(part) for part in (actor, theme, peer) if part):
            return None
        if peer and actor.casefold() == peer.casefold():
            return None
        return Proposition(relation, actor, theme, peer, groups.get("modal") or "stated", guard)
    return None


def check_proposition(sentence, proposed):
    witness = read_clause(sentence)
    if witness is None:
        return "unsupported-syntax"
    return "witnessed" if witness == proposed else "proposition-mismatch"
