"""Codex adapter of agent-wallclock: the annotation contract in docs/topics/annotations.md.

Runs as a `command` hook (`python3 -I wallclock.py`) for UserPromptSubmit and PostToolUse. It
reads the hook input from stdin and the session's rollout at `transcript_path`, which Codex
appends to as the session runs, and prints a note as `additionalContext`, which Codex stores in
the rollout. docs/topics/adapters/codex.md records the hook choices and their evidence.

Standard library only; keep it that way, since it runs with whatever python3 the user has.
"""
from __future__ import annotations

import json
import sys
import time
from collections.abc import Iterator
from datetime import datetime, timezone

# Annotations are never evaluated (see the __future__ import), so they use `X | None` without
# importing typing; dataclasses and typing are left out because each hook run pays their import.

THRESHOLD_MS = 2000

OPEN = '<inserted-context source="agent-wallclock">'
CLOSE = "</inserted-context>"


# --- Annotation text -------------------------------------------------------------------------


def format_duration(ms: float) -> str:
    """Formats a duration, truncating, never rounding up."""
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


def job_entry(job_id: str, ms: float) -> str:
    return f"background job {job_id}: {format_duration(ms)}"


def turn_entry(turn_ms: float, reply_ms: float | None = None) -> str:
    turn = f"previous turn: {format_duration(turn_ms)}"
    return turn if reply_ms is None else f"{turn}; user replied after {format_duration(reply_ms)}"


def note(entries: list[str]) -> str:
    """Wraps entries in the tag that marks them as agent-wallclock's: one line for one entry."""
    if len(entries) == 1:
        return f"{OPEN}{entries[0]}{CLOSE}"
    return "\n".join([OPEN, *entries, CLOSE])


# --- Rollout reading -------------------------------------------------------------------------

CHUNK_BYTES = 64 * 1024
# How far back a hook looks for the records it needs. A rollout grows by a few kilobytes per
# model step, so this spans hours of work; older history is never read.
SCAN_LIMIT_BYTES = 8 * 1024 * 1024


class Record:
    """One rollout line: its timestamp, its `type` (event_msg, world_state, ...), and payload."""

    __slots__ = ("at_ms", "kind", "payload")

    def __init__(self, at_ms: int, kind: str, payload: dict) -> None:
        self.at_ms = at_ms
        self.kind = kind
        self.payload = payload


def parse_timestamp_ms(text: str) -> int:
    """Rollout timestamps are UTC with milliseconds, such as 2026-12-09T00:26:05.631Z."""
    if len(text) < 20 or text[4] != "-" or text[10] != "T" or not text.endswith("Z"):
        raise ValueError(f"unexpected timestamp {text!r}")
    whole = datetime(
        int(text[0:4]), int(text[5:7]), int(text[8:10]),
        int(text[11:13]), int(text[14:16]), int(text[17:19]), tzinfo=timezone.utc,
    )
    fraction = text[20:-1] if text[19] == "." else ""
    return int(whole.timestamp()) * 1000 + int((fraction + "000")[:3])


def parse_line(line: bytes) -> Record | None:
    try:
        raw = json.loads(line)
        return Record(parse_timestamp_ms(raw["timestamp"]), raw["type"], raw["payload"])
    except (ValueError, KeyError, TypeError):
        return None  # a line still being written, or one this adapter does not know


def line_timestamp_ms(line: bytes) -> int:
    """A raw line's timestamp without parsing the whole record, which may be large."""
    key = b'"timestamp":"'
    start = line.find(key, 0, 64)
    if start >= 0:
        start += len(key)
        try:
            return parse_timestamp_ms(line[start : line.find(b'"', start)].decode())
        except ValueError:
            pass
    record = parse_line(line)
    return record.at_ms if record is not None else sys.maxsize


def lines_backward(path: str, limit: int = SCAN_LIMIT_BYTES) -> Iterator[bytes]:
    """Yields the rollout's lines newest first, reading from the end in chunks."""
    with open(path, "rb") as f:
        pos = f.seek(0, 2)
        stop = max(0, pos - limit)
        rest = b""
        while pos > stop:
            size = min(CHUNK_BYTES, pos - stop)
            pos -= size
            f.seek(pos)
            lines = (f.read(size) + rest).split(b"\n")
            rest = lines.pop(0) if pos > 0 else b""
            yield from reversed(lines)


def records_backward(path: str, needles: tuple[bytes, ...]) -> Iterator[Record]:
    """Parsed records newest first, only from lines containing one of `needles`.

    The substring check skips large records (instructions, tool output) without parsing them.
    """
    for line in lines_backward(path):
        if any(n in line for n in needles):
            record = parse_line(line)
            if record is not None:
                yield record


# --- Turn report -----------------------------------------------------------------------------

TURN_END = ("task_complete", "turn_aborted")


def turn_report(path: str, turn_id: str, person: bool) -> str | None:
    """The report on the turn before `turn_id`, or None when the prompt starts no new turn.

    UserPromptSubmit runs after Codex records the turn's `task_started` and before it records
    the prompt. A prompt steered into a running turn carries that turn's id, and the turn has
    already recorded items (the first prompt, model output) or sampled the model.
    """
    started_ms: int | None = None
    for record in records_backward(path, (b"event_msg", b"token_usage_record")):
        payload = record.payload
        kind = payload.get("type") if record.kind == "event_msg" else record.kind
        own = payload.get("turn_id") == turn_id
        if started_ms is None:
            if own and kind in ("item_completed", "token_usage_record"):
                return None  # steering: this turn is already under way
            if own and kind == "task_started":
                started_ms = record.at_ms
                continue
            if kind in TURN_END or kind == "task_started":
                return None  # this turn's start is not recorded yet
            continue
        if kind == "task_started":
            return None  # the turn before has no end record
        if kind in TURN_END:
            duration = payload.get("duration_ms")
            if not isinstance(duration, int):
                return None
            return turn_entry(duration, started_ms - record.at_ms if person else None)
    return None  # the first turn of the session


# --- Background jobs -------------------------------------------------------------------------


class Job:
    """A finished background job: the session ID Codex showed the agent, and its run time."""

    __slots__ = ("job_id", "duration_ms")

    def __init__(self, job_id: str, duration_ms: int) -> None:
        self.job_id = job_id
        self.duration_ms = duration_ms


def listed_sessions(record: Record) -> set[str]:
    """Command session IDs that a `command_sessions` world-state record shows the model."""
    sessions = record.payload.get("state", {}).get("command_sessions", {}).get("sessions") or {}
    return {sid for sid, entry in sessions.items() if entry is not None}


def background_job(path: str, tool_use_id: str) -> tuple[Job | None, bool]:
    """The background job that `tool_use_id` launched, if it ended and went to the background.

    Returns (job, found): `found` says whether the command's completion record exists yet.
    A command went to the background if Codex listed its session to the model as running or
    exited-but-uncollected; a command that ends within its yield window is never listed, and
    its result already shows its `Wall time`. The job ID is that session ID.
    """
    needle = tool_use_id.encode()
    item: dict | None = None
    started_ms = 0
    listed: set[str] = set()
    for line in lines_backward(path):
        if item is not None and line_timestamp_ms(line) < started_ms:
            break  # before the launch: nothing older can be about this job
        if item is None and needle in line:
            record = parse_line(line)
            payload = record.payload if record is not None else {}
            candidate = payload.get("item") or {}
            if payload.get("type") == "item_completed" and candidate.get("id") == tool_use_id:
                if candidate.get("type") != "CommandExecution":
                    return None, True
                item = candidate
                started_ms = int(payload.get("started_at_ms") or 0)
                continue
        if b"command_sessions" in line:
            record = parse_line(line)
            if record is not None and record.kind == "world_state":
                listed |= listed_sessions(record)
    if item is None:
        return None, False
    session = item.get("process_id")
    duration = item.get("duration") or {}
    if not session or str(session) not in listed:
        return None, True
    ms = int(duration.get("secs", 0)) * 1000 + int(duration.get("nanos", 0)) // 1_000_000
    return Job(str(session), ms), True


# How long PostToolUse waits for a command's completion record. Codex writes it when the poll
# that saw the exit releases the process, which races with starting this hook.
COMPLETION_WAIT_S = 0.5
COMPLETION_POLL_S = 0.025


def wait_for_background_job(path: str, tool_use_id: str) -> Job | None:
    deadline = time.monotonic() + COMPLETION_WAIT_S
    while True:
        job, found = background_job(path, tool_use_id)
        if found or time.monotonic() >= deadline:
            return job
        time.sleep(COMPLETION_POLL_S)


# --- Hook entry point ------------------------------------------------------------------------


def output(event: str, text: str) -> dict:
    return {"hookSpecificOutput": {"hookEventName": event, "additionalContext": text}}


def handle(hook_input: dict) -> dict | None:
    """The hook's JSON output for one hook input, or None to add nothing."""
    event = hook_input.get("hook_event_name")
    path = hook_input.get("transcript_path")
    if not path:
        return None
    try:
        if event == "UserPromptSubmit":
            # Every prompt that fires this hook came from a person (terminal, `codex exec`, or an
            # app-server client such as Paseo) unless a parent agent sent it to its subagent.
            entry = turn_report(path, hook_input["turn_id"], person="agent_id" not in hook_input)
            return output(event, note([entry])) if entry else None
        if event == "PostToolUse" and hook_input.get("tool_name") == "Bash":
            job = wait_for_background_job(path, hook_input["tool_use_id"])
            if job and job.duration_ms >= THRESHOLD_MS:
                return output(event, note([job_entry(job.job_id, job.duration_ms)]))
    except OSError:
        return None  # no readable rollout, so nothing to report
    return None


def main() -> None:
    result = handle(json.load(sys.stdin))
    if result is not None:
        json.dump(result, sys.stdout)


if __name__ == "__main__":
    main()
