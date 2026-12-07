"""Scores which dictionary entry of an ambiguous word fits the line (ほれた: 惚れる, not 掘る)."""

import json
from typing import Protocol

import httpx
from pydantic import BaseModel, Field

MAX_WORDS = 8
MAX_CANDIDATES = 4


class Candidate(BaseModel):
    id: int
    term: str = Field(max_length=40)
    gloss: str = Field(max_length=200)


class SenseWord(BaseModel):
    surface: str = Field(max_length=40)
    candidates: list[Candidate] = Field(min_length=2, max_length=MAX_CANDIDATES)


class SenseRequest(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    genres: list[str] = Field(default_factory=list, max_length=10)
    before: list[str] = Field(default_factory=list, max_length=4)
    line: str = Field(max_length=300)
    after: list[str] = Field(default_factory=list, max_length=4)
    words: list[SenseWord] = Field(min_length=1, max_length=MAX_WORDS)


# One list per request word: candidate id -> fit in 0..1.
Scores = list[dict[int, float]]


class SenseScorer(Protocol):
    async def score(self, req: SenseRequest) -> Scores | None: ...


PROMPT = """You pick the right dictionary entry for ambiguous words in Japanese anime subtitles.
Show: {title} (genres: {genres})
Earlier lines: {before}
LINE: {line}
Later lines: {after}
For each word, rate from 0 to 1 how well each candidate meaning fits what the speaker means in LINE,
given the lines around it. Candidates that make no sense in this scene get a score near 0.
Words: {words}
Reply with JSON: {{"words": [{{"scores": {{"<candidate id>": <0..1>}}}}]}}, one object per word, in order."""


def clean_scores(req: SenseRequest, raw: object) -> Scores | None:
    """Keeps only known candidate ids with numeric scores, clamped to 0..1; None when unusable."""
    if not isinstance(raw, list) or len(raw) != len(req.words):
        return None
    out: Scores = []
    for word, item in zip(req.words, raw, strict=True):
        scores = item.get("scores") if isinstance(item, dict) else None
        if not isinstance(scores, dict):
            return None
        row: dict[int, float] = {}
        for c in word.candidates:
            v = scores.get(str(c.id))
            if isinstance(v, bool) or not isinstance(v, int | float):
                return None
            row[c.id] = min(1.0, max(0.0, float(v)))
        out.append(row)
    return out


class OllamaSenseScorer:
    def __init__(self, client: httpx.AsyncClient, base_url: str, model: str, timeout_s: float) -> None:
        self.client, self.base_url, self.model, self.timeout_s = client, base_url, model, timeout_s

    async def score(self, req: SenseRequest) -> Scores | None:
        words = [
            {
                "surface": w.surface,
                "candidates": [{"id": c.id, "word": c.term, "meaning": c.gloss} for c in w.candidates],
            }
            for w in req.words
        ]
        prompt = PROMPT.format(
            title=req.title or "unknown",
            genres="、".join(req.genres) or "unknown",
            before=json.dumps(req.before, ensure_ascii=False),
            line=req.line,
            after=json.dumps(req.after, ensure_ascii=False),
            words=json.dumps(words, ensure_ascii=False),
        )
        try:
            res = await self.client.post(
                f"{self.base_url}/api/chat",
                json={
                    "model": self.model,
                    "messages": [{"role": "user", "content": prompt}],
                    "format": "json",
                    "stream": False,
                    "options": {"temperature": 0},
                },
                timeout=self.timeout_s,
            )
            res.raise_for_status()
            raw = json.loads(res.json()["message"]["content"]).get("words")
        except (httpx.HTTPError, KeyError, ValueError, TypeError, AttributeError):
            return None  # Ollama not running or bad output: the extension keeps its own pick
        return clean_scores(req, raw)
