"""Tests for the Codex adapter against the annotation contract (docs/topics/annotations.md).

Fixtures in fixtures/ are rollouts recorded in real Codex 0.174.0 sessions, cut at the moment the
hook ran and scrubbed of account data and long texts, with the hook input Codex sent.
"""
from __future__ import annotations

import json
import shutil
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "hooks"))

import wallclock  # noqa: E402

FIXTURES = HERE / "fixtures"
SCRATCH: tempfile.TemporaryDirectory[str]


def setUpModule() -> None:
    global SCRATCH
    SCRATCH = tempfile.TemporaryDirectory(prefix="wallclock-test-")


def tearDownModule() -> None:
    SCRATCH.cleanup()


def load(name: str) -> tuple[dict, Path]:
    """The hook input of a fixture, pointed at a private copy of its rollout."""
    hook_input = json.loads((FIXTURES / f"{name}.input.json").read_text())
    tmp = Path(tempfile.mkdtemp(dir=SCRATCH.name))
    rollout = tmp / "rollout.jsonl"
    shutil.copy(FIXTURES / f"{name}.rollout.jsonl", rollout)
    hook_input["transcript_path"] = str(rollout)
    return hook_input, rollout


def context_of(output: dict | None) -> str | None:
    return None if output is None else output["hookSpecificOutput"]["additionalContext"]


class FormatTest(unittest.TestCase):
    def test_durations_match_the_contract_vectors(self) -> None:
        vectors = [
            (0, "0.0s"), (1999, "1.9s"), (2000, "2.0s"), (9999, "9.9s"), (10000, "10s"), (59999, "59s"),
            (60000, "1m00s"), (3599999, "59m59s"), (3600000, "1h00m"), (86399999, "23h59m"), (86400000, "1d00h"),
        ]
        for ms, text in vectors:
            with self.subTest(ms=ms):
                self.assertEqual(wallclock.format_duration(ms), text)

    def test_a_negative_duration_counts_as_zero(self) -> None:
        self.assertEqual(wallclock.format_duration(-5), "0.0s")

    def test_entries(self) -> None:
        self.assertEqual(wallclock.job_entry("bx7k2", 680000), "background job bx7k2: 11m20s")
        self.assertEqual(wallclock.turn_entry(724000, 11400000), "previous turn: 12m04s; user replied after 3h10m")
        self.assertEqual(wallclock.turn_entry(602000), "previous turn: 10m02s")

    def test_a_note_is_one_line_for_one_entry_and_one_line_per_entry_for_several(self) -> None:
        self.assertEqual(wallclock.note(["3.2s"]), '<inserted-context source="agent-wallclock">3.2s</inserted-context>')
        self.assertEqual(
            wallclock.note(["previous turn: 1.9s", "background job b1: 6.0s"]),
            '<inserted-context source="agent-wallclock">\nprevious turn: 1.9s\nbackground job b1: 6.0s\n</inserted-context>',
        )


class TurnReportTest(unittest.TestCase):
    def test_the_first_prompt_of_a_session_gets_no_report(self) -> None:
        hook_input, _ = load("first-prompt")
        self.assertIsNone(wallclock.handle(hook_input))

    def test_a_typed_prompt_gets_the_previous_turn_and_the_reply_delay(self) -> None:
        # Recorded: task_complete duration_ms 2361 at 00:26:05.631, next task_started at 00:26:08.638.
        hook_input, _ = load("typed-after-turn")
        output = wallclock.handle(hook_input)
        self.assertEqual(
            output,
            {
                "hookSpecificOutput": {
                    "hookEventName": "UserPromptSubmit",
                    "additionalContext": '<inserted-context source="agent-wallclock">'
                    "previous turn: 2.3s; user replied after 3.0s</inserted-context>",
                }
            },
        )

    def test_a_prompt_to_a_subagent_is_automatic_and_gets_no_reply_delay(self) -> None:
        hook_input, _ = load("typed-after-turn")
        hook_input["agent_id"] = "01a25831-0000-7000-8000-000000000000"
        hook_input["agent_type"] = "default"
        self.assertEqual(
            context_of(wallclock.handle(hook_input)),
            '<inserted-context source="agent-wallclock">previous turn: 2.3s</inserted-context>',
        )

    def test_a_prompt_queued_while_idle_keeps_the_reply_delay(self) -> None:
        # Recorded: a prompt added with thread/queue/add 6 s after the previous turn ended starts at
        # once: task_complete duration_ms 5210 at 01:58:04.854, task_started at 01:58:10.860. Its
        # turn_trigger is "queue", the same as the turn before it, whose prompt waited behind a
        # running turn, so the trigger cannot mark a prompt that Codex held.
        hook_input, _ = load("queued-while-idle")
        self.assertEqual(
            context_of(wallclock.handle(hook_input)),
            '<inserted-context source="agent-wallclock">previous turn: 5.2s; user replied after 6.0s</inserted-context>',
        )

    def test_a_prompt_steered_into_a_running_turn_gets_no_report(self) -> None:
        hook_input, _ = load("steer")
        self.assertIsNone(wallclock.handle(hook_input))

    def test_an_interrupted_previous_turn_is_reported_from_its_abort_record(self) -> None:
        # Recorded: turn_aborted duration_ms 7006 at 00:37:38.901, next task_started at 00:37:41.907.
        hook_input, _ = load("typed-after-interrupt")
        self.assertEqual(
            context_of(wallclock.handle(hook_input)),
            '<inserted-context source="agent-wallclock">previous turn: 7.0s; user replied after 3.0s</inserted-context>',
        )

    def test_a_previous_turn_without_an_end_record_gets_no_report(self) -> None:
        # Two finished turns, then a third starting; the second's task_complete is lost, as after a
        # crash. Reporting the first turn instead would state a false fact.
        _, rollout = load("job-done-while-idle")
        lines = rollout.read_text().splitlines(keepends=True)[:37]
        third_turn = json.loads(lines[36])["payload"]
        self.assertEqual(third_turn["type"], "task_started")
        self.assertEqual(json.loads(lines[34])["payload"]["type"], "task_complete")
        hook_input = {
            "hook_event_name": "UserPromptSubmit",
            "turn_id": third_turn["turn_id"],
            "transcript_path": str(rollout),
        }
        rollout.write_text("".join(lines))
        self.assertIn("previous turn: 12s", context_of(wallclock.handle(hook_input)))
        del lines[34]
        rollout.write_text("".join(lines))
        self.assertIsNone(wallclock.handle(hook_input))

    def test_a_missing_rollout_gives_no_report(self) -> None:
        hook_input, rollout = load("typed-after-turn")
        rollout.unlink()
        self.assertIsNone(wallclock.handle(hook_input))
        hook_input["transcript_path"] = None
        self.assertIsNone(wallclock.handle(hook_input))


class BackgroundJobTest(unittest.TestCase):
    def test_a_job_that_finished_while_idle_gets_its_full_duration_when_collected(self) -> None:
        # Recorded: `sleep 20` as session 82009, item_completed duration 19.868 s, collected a turn later.
        hook_input, _ = load("job-done-while-idle")
        self.assertEqual(
            wallclock.handle(hook_input),
            {
                "hookSpecificOutput": {
                    "hookEventName": "PostToolUse",
                    "additionalContext": '<inserted-context source="agent-wallclock">'
                    "background job 82009: 19s</inserted-context>",
                }
            },
        )

    def test_a_job_that_finished_during_a_poll_gets_its_full_duration(self) -> None:
        # Recorded: `sleep 14` as session 81886; the poll that saw the exit took 2.3 s.
        hook_input, _ = load("job-done-in-turn")
        self.assertEqual(
            context_of(wallclock.handle(hook_input)),
            '<inserted-context source="agent-wallclock">background job 81886: 13s</inserted-context>',
        )

    def test_a_job_that_finished_during_another_call_gets_its_full_duration(self) -> None:
        # Recorded: `sleep 12` as session 12573 ended during a foreground `sleep 15`, then was polled.
        hook_input, _ = load("job-done-during-other-call")
        self.assertEqual(
            context_of(wallclock.handle(hook_input)),
            '<inserted-context source="agent-wallclock">background job 12573: 11s</inserted-context>',
        )

    def test_a_foreground_command_is_not_annotated(self) -> None:
        # Recorded: `sleep 8` with yield_time_ms 20000; it never went to the background.
        hook_input, _ = load("foreground-exec")
        self.assertIsNone(wallclock.handle(hook_input))

    def test_a_job_under_two_seconds_is_not_annotated(self) -> None:
        hook_input, rollout = load("job-done-while-idle")
        text = rollout.read_text().replace('"duration":{"secs":19,"nanos":868183619}', '"duration":{"secs":1,"nanos":999000000}')
        rollout.write_text(text)
        self.assertIsNone(wallclock.handle(hook_input))

    def test_a_completion_recorded_just_after_the_hook_starts_is_still_found(self) -> None:
        # Codex records the end of a command after the poll that saw it returns, so the record
        # can land while the hook already runs.
        hook_input, rollout = load("job-done-in-turn")
        lines = rollout.read_text().splitlines(keepends=True)
        rollout.write_text("".join(lines[:-1]))

        def append_later() -> None:
            time.sleep(0.1)
            with rollout.open("a") as f:
                f.write(lines[-1])

        writer = threading.Thread(target=append_later)
        writer.start()
        try:
            self.assertEqual(
                context_of(wallclock.handle(hook_input)),
                '<inserted-context source="agent-wallclock">background job 81886: 13s</inserted-context>',
            )
        finally:
            writer.join()

    def test_a_job_whose_output_names_command_sessions_is_still_found(self) -> None:
        hook_input, rollout = load("job-done-while-idle")
        text = rollout.read_text().replace('"aggregated_output":"bg\\n"', '"aggregated_output":"command_sessions\\n"')
        self.assertIn('"aggregated_output":"command_sessions\\n"', text)
        rollout.write_text(text)
        self.assertEqual(
            context_of(wallclock.handle(hook_input)),
            '<inserted-context source="agent-wallclock">background job 82009: 19s</inserted-context>',
        )

    def test_a_partly_written_last_line_is_ignored(self) -> None:
        hook_input, rollout = load("job-done-while-idle")
        with rollout.open("a") as f:
            f.write('{"timestamp":"2026-12-09T00:26:37.1')
        self.assertEqual(
            context_of(wallclock.handle(hook_input)),
            '<inserted-context source="agent-wallclock">background job 82009: 19s</inserted-context>',
        )


class EntryPointTest(unittest.TestCase):
    def test_other_events_and_tools_produce_no_output(self) -> None:
        hook_input, _ = load("job-done-while-idle")
        self.assertIsNone(wallclock.handle({**hook_input, "tool_name": "apply_patch"}))
        self.assertIsNone(wallclock.handle({**hook_input, "hook_event_name": "Stop"}))


if __name__ == "__main__":
    unittest.main()
