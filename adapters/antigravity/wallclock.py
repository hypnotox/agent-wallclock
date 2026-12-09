"""Antigravity CLI (agy) adapter for the annotation contract (docs/topics/annotations.md).

Runs as a command hook for PreInvocation and Stop with `python3 -I`, so it imports
nothing outside the standard library and nothing from its own folder. It runs before
every model call, so it keeps to cheap imports (no dataclasses, enum, or pathlib).
docs/topics/adapters/antigravity.md records the hook choices and their evidence.
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
from collections.abc import Iterator
from typing import Any, Literal, NamedTuple

# --- Annotation text -------------------------------------------------------


def format_duration(ms: float) -> str:
    """Formats a duration, truncating, never rounding up; a negative duration counts as 0."""
    total = max(0, int(ms))
    if total < 10_000:
        return f"{total // 1000}.{total // 100 % 10}s"
    s = total // 1000
    if s < 60:
        return f"{s}s"
    if s < 3600:
        return f"{s // 60}m{s % 60:02d}s"
    if s < 86_400:
        return f"{s // 3600}h{s // 60 % 60:02d}m"
    return f"{s // 86_400}d{s // 3600 % 24:02d}h"


def turn_entry(turn_ms: float, reply_ms: float | None = None) -> str:
    turn = f"previous turn: {format_duration(turn_ms)}"
    return turn if reply_ms is None else f"{turn}; user replied after {format_duration(reply_ms)}"


_OPEN = '<inserted-context source="agent-wallclock">'
_CLOSE = "</inserted-context>"


def note(entries: list[str]) -> str:
    """Wraps entries in the tag that marks them as agent-wallclock's: one line for one entry."""
    if len(entries) == 1:
        return f"{_OPEN}{entries[0]}{_CLOSE}"
    return "\n".join([_OPEN, *entries, _CLOSE])


# --- Turn state ------------------------------------------------------------


class LastTurn(NamedTuple):
    duration_ms: int
    ended_at: int


class TurnState(NamedTuple):
    """One conversation's turns. `started_at` is set while a turn runs.

    `history_used_until` is the send time of the newest entry in agy's prompt history that
    started a turn, so that each entry starts at most one turn.
    """

    started_at: int | None = None
    last_turn: LastTurn | None = None
    history_used_until: int | None = None

    def to_json(self) -> dict[str, Any]:
        last = self.last_turn
        return {
            "startedAt": self.started_at,
            "lastTurn": None if last is None else {"durationMs": last.duration_ms, "endedAt": last.ended_at},
            "historyUsedUntil": self.history_used_until,
        }

    @staticmethod
    def from_json(data: object) -> TurnState:
        """Parses stored state; anything malformed counts as no state."""
        if not isinstance(data, dict):
            return TurnState()
        started = data.get("startedAt")
        last = data.get("lastTurn")
        used = data.get("historyUsedUntil")
        last_turn = None
        if isinstance(last, dict) and isinstance(last.get("durationMs"), int) and isinstance(last.get("endedAt"), int):
            last_turn = LastTurn(last["durationMs"], last["endedAt"])
        return TurnState(
            started if isinstance(started, int) else None,
            last_turn,
            used if isinstance(used, int) else None,
        )


PromptKind = Literal["person", "automatic"]


class Prompt(NamedTuple):
    """The prompt that starts a turn.

    Where agy's prompt history records it, `sent_at` is when the person sent it, and
    `history_used_until` the send time of its newest history entry. A prompt the TUI
    merged from several queued messages has one entry per message.
    """

    kind: PromptKind
    sent_at: int | None = None
    history_used_until: int | None = None


def start_turn(state: TurnState, now: int, prompt: Prompt) -> tuple[TurnState, str | None]:
    """A turn starts: returns the new state and the note for the turn before it, if any."""
    used = state.history_used_until if prompt.history_used_until is None else prompt.history_used_until
    started = TurnState(started_at=now, last_turn=state.last_turn, history_used_until=used)
    # A turn that never stopped (agy quit mid-turn) has no known end, so there is no
    # report; a stored last turn is older than the turn immediately before this one.
    if state.started_at is not None or state.last_turn is None:
        return started, None
    last = state.last_turn
    # A prompt sent before the last turn ended was queued: the person wrote it without
    # waiting for that end, so there is no reply delay.
    queued = prompt.sent_at is not None and prompt.sent_at < last.ended_at
    reply_ms = now - last.ended_at if prompt.kind == "person" and not queued else None
    return started, note([turn_entry(last.duration_ms, reply_ms)])


def stop_turn(state: TurnState, now: int) -> TurnState:
    """agy stopped and waits: the running turn ends."""
    if state.started_at is None:
        return state
    return state._replace(started_at=None, last_turn=LastTurn(now - state.started_at, now))


# --- Prompt origin ---------------------------------------------------------


def person_prompt(steps_newest_first: Iterator[dict[str, Any]]) -> str | None:
    """The content of the prompt a person sent, among the steps added since the model last spoke.

    Typed, `-p`, stream-json, and ACP prompts all become a USER_INPUT step with source
    USER_EXPLICIT before the turn's first model call. Background task and subagent
    messages become SYSTEM steps only after that call's hooks have run, and steps that
    hooks inject are SYSTEM_SDK; neither stops the search. None means an automatic prompt.
    """
    for step in steps_newest_first:
        if step.get("source") == "MODEL":
            break
        if step.get("type") == "USER_INPUT" and step.get("source") == "USER_EXPLICIT":
            content = step.get("content")
            return content if isinstance(content, str) else ""
    return None


_USER_REQUEST = re.compile(r"<USER_REQUEST>\n(.*?)\n</USER_REQUEST>", re.DOTALL)


def request_text(content: str) -> str | None:
    """The text the person sent, which agy wraps in USER_REQUEST in the prompt's step."""
    match = _USER_REQUEST.match(content)
    return None if match is None else match.group(1)


def read_lines_backwards(path: str, block: int = 65_536) -> Iterator[bytes]:
    """Yields a file's lines from the last to the first, reading only as far back as consumed."""
    with open(path, "rb") as f:
        pos = f.seek(0, os.SEEK_END)
        rest = b""
        while pos > 0:
            size = min(block, pos)
            pos -= size
            f.seek(pos)
            parts = (f.read(size) + rest).split(b"\n")
            rest = parts[0]
            for line in reversed(parts[1:]):
                if line.strip():
                    yield line
        if rest.strip():
            yield rest


_MAX_STEPS_SCANNED = 50


def transcript_steps(path: str) -> Iterator[dict[str, Any]]:
    """The transcript's steps, newest first, at most _MAX_STEPS_SCANNED of them."""
    for count, line in enumerate(read_lines_backwards(path)):
        if count >= _MAX_STEPS_SCANNED:
            return
        step = json.loads(line)
        if isinstance(step, dict):
            yield step


_MAX_HISTORY_SCANNED = 200


class HistoryEntry(NamedTuple):
    sent_at: int
    text: str


def history_entries(history_path: str, conversation_id: str, after: int | None) -> list[HistoryEntry]:
    """The conversation's entries in agy's prompt history sent after `after`, oldest first.

    The TUI appends `{display, timestamp, conversationId}` when the person presses Enter,
    also for a message it queues until the running turn ends; stream-json prompts get no
    entry. Reads at most _MAX_HISTORY_SCANNED lines back from the end.
    """
    entries: list[HistoryEntry] = []
    for count, line in enumerate(read_lines_backwards(history_path)):
        if count >= _MAX_HISTORY_SCANNED:
            break
        try:
            entry = json.loads(line)
        except ValueError:
            continue  # a half-written or foreign line costs only itself
        if not isinstance(entry, dict) or entry.get("conversationId") != conversation_id:
            continue
        sent, text = entry.get("timestamp"), entry.get("display")
        if not isinstance(sent, int) or not isinstance(text, str):
            continue
        if after is not None and sent <= after:
            break
        entries.append(HistoryEntry(sent, text))
    entries.reverse()
    return entries


def match_history(entries: list[HistoryEntry], request: str) -> tuple[int, int] | None:
    """The first and last send times of the newest run of entries that make up `request`.

    The TUI joins messages queued during a turn with newlines into one prompt, so a
    prompt is one entry or several consecutive ones.
    """
    for last in reversed(range(len(entries))):
        first, text = last, entries[last].text
        while True:
            if text == request:
                return entries[first].sent_at, entries[last].sent_at
            if first == 0 or not request.endswith(text):
                break
            first -= 1
            text = f"{entries[first].text}\n{text}"
    return None


def read_prompt(payload: dict[str, Any], history_path: str, after: int | None) -> Prompt:
    """Reads how the prompt that starts this turn arrived, and when the person sent it."""
    conversation_id = payload.get("conversationId")
    root = payload.get("rootConversationId")
    if root and root != conversation_id:
        return Prompt("automatic")  # A subagent's prompts come from its parent.
    path = payload.get("transcriptPath")
    if not isinstance(path, str) or not isinstance(conversation_id, str):
        return Prompt("automatic")  # Without the transcript, omit the reply delay.
    try:
        content = person_prompt(transcript_steps(path))
    except (OSError, ValueError):
        return Prompt("automatic")
    if content is None:
        return Prompt("automatic")
    request = request_text(content)
    if request is None:
        return Prompt("person")
    try:
        entries = history_entries(history_path, conversation_id, after)
    except (OSError, ValueError):
        entries = []
    sent = match_history(entries, request)
    if sent is None:
        return Prompt("person")  # Not sent from the TUI, or no history: keep the reply delay.
    first_sent, last_sent = sent
    return Prompt("person", sent_at=first_sent, history_used_until=last_sent)


# --- Hook entry ------------------------------------------------------------

_CONVERSATION_ID = re.compile(r"^[A-Za-z0-9-]{1,128}$")


class StateStore:
    """One JSON file per conversation in the plugin's data directory."""

    def __init__(self, data_dir: str) -> None:
        self._dir = os.path.join(data_dir, "conversations")

    def _path(self, conversation_id: str) -> str:
        return os.path.join(self._dir, f"{conversation_id}.json")

    def load(self, conversation_id: str) -> TurnState:
        try:
            with open(self._path(conversation_id)) as f:
                return TurnState.from_json(json.load(f))
        except (OSError, ValueError):
            return TurnState()

    def save(self, conversation_id: str, state: TurnState) -> None:
        os.makedirs(self._dir, exist_ok=True)
        path = self._path(conversation_id)
        with open(f"{path}.tmp", "w") as f:
            json.dump(state.to_json(), f)
        os.replace(f"{path}.tmp", path)


def handle(payload: dict[str, Any], store: StateStore, now: int, history_path: str) -> dict[str, Any]:
    """Runs one hook event and returns the hook's output. `history_path` is agy's prompt history."""
    event = payload.get("hookEventName")
    conversation_id = payload.get("conversationId")
    if not isinstance(conversation_id, str) or not _CONVERSATION_ID.match(conversation_id):
        return {}
    # PreInvocation fires before every model call; only the turn's first call starts it.
    if event == "PreInvocation" and payload.get("invocationNum", 0) == 0:
        state = store.load(conversation_id)
        prompt = read_prompt(payload, history_path, state.history_used_until)
        state, text = start_turn(state, now, prompt)
        store.save(conversation_id, state)
        if text is None:
            return {}
        return {"injectSteps": [{"systemMessage": {"systemMessage": text}}]}
    if event == "Stop":
        store.save(conversation_id, stop_turn(store.load(conversation_id), now))
    return {}


def agy_history_path(plugin_data: str) -> str:
    """agy's prompt history, two levels above the plugin's data directory.

    PLUGIN_DATA is ~/.gemini/antigravity-cli/plugin_data/<plugin>, and the TUI keeps its
    history in ~/.gemini/antigravity-cli/history.jsonl.
    """
    return os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(plugin_data))), "history.jsonl")


def main() -> None:
    payload = json.load(sys.stdin)
    data_dir = os.environ.get("PLUGIN_DATA")
    output: dict[str, Any] = {}
    if isinstance(payload, dict) and data_dir:
        output = handle(payload, StateStore(data_dir), int(time.time() * 1000), agy_history_path(data_dir))
    print(json.dumps(output))


if __name__ == "__main__":
    main()
