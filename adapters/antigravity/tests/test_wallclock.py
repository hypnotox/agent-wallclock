"""Tests for the Antigravity adapter. Run from adapters/antigravity: python3 -m unittest

Fixtures are hook payloads and transcript snapshots recorded from agy 1.5.27 sessions
(docs/topics/adapters/antigravity.md); each transcript is what the hook saw when it ran.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

import wallclock
from wallclock import LastTurn, StateStore, TurnState

FIXTURES = Path(__file__).parent / "fixtures"
SCRIPT = Path(__file__).parent.parent / "wallclock.py"
OPEN = '<inserted-context source="agent-wallclock">'


class FormatDurationTest(unittest.TestCase):
    def test_contract_vectors(self) -> None:
        vectors = {
            0: "0.0s",
            1999: "1.9s",
            2000: "2.0s",
            9999: "9.9s",
            10000: "10s",
            59999: "59s",
            60000: "1m00s",
            3599999: "59m59s",
            3600000: "1h00m",
            86399999: "23h59m",
            86400000: "1d00h",
        }
        for ms, text in vectors.items():
            with self.subTest(ms=ms):
                self.assertEqual(wallclock.format_duration(ms), text)

    def test_negative_counts_as_zero(self) -> None:
        self.assertEqual(wallclock.format_duration(-5000), "0.0s")


class NoteTest(unittest.TestCase):
    def test_one_entry_is_one_line(self) -> None:
        self.assertEqual(
            wallclock.note([wallclock.turn_entry(724_000, 11_400_000)]),
            f"{OPEN}previous turn: 12m04s; user replied after 3h10m</inserted-context>",
        )

    def test_several_entries_put_tags_and_entries_on_own_lines(self) -> None:
        self.assertEqual(
            wallclock.note(["previous turn: 1.9s", "background job bb64nu1lx: 6.0s"]),
            f"{OPEN}\nprevious turn: 1.9s\nbackground job bb64nu1lx: 6.0s\n</inserted-context>",
        )

    def test_automatic_turn_has_no_reply_delay(self) -> None:
        self.assertEqual(wallclock.turn_entry(602_000), "previous turn: 10m02s")


class TurnLogicTest(unittest.TestCase):
    def test_first_turn_gets_no_report(self) -> None:
        state, text = wallclock.start_turn(TurnState(), 1000, "person")
        self.assertIsNone(text)
        self.assertEqual(state, TurnState(started_at=1000))

    def test_person_gets_turn_and_reply_delay(self) -> None:
        stopped = wallclock.stop_turn(TurnState(started_at=1000), 4500)
        _, text = wallclock.start_turn(stopped, 16_500, "person")
        self.assertEqual(text, f"{OPEN}previous turn: 3.5s; user replied after 12s</inserted-context>")

    def test_automatic_prompt_gets_turn_only(self) -> None:
        stopped = wallclock.stop_turn(TurnState(started_at=1000), 4500)
        _, text = wallclock.start_turn(stopped, 16_500, "automatic")
        self.assertEqual(text, f"{OPEN}previous turn: 3.5s</inserted-context>")

    def test_turn_that_never_stopped_gives_no_report(self) -> None:
        # agy quit mid-turn: the stored last turn is not the turn immediately before.
        state = TurnState(started_at=9000, last_turn=LastTurn(2000, 5000))
        new_state, text = wallclock.start_turn(state, 20_000, "person")
        self.assertIsNone(text)
        self.assertEqual(new_state.started_at, 20_000)

    def test_stop_without_running_turn_changes_nothing(self) -> None:
        state = TurnState(last_turn=LastTurn(2000, 5000))
        self.assertEqual(wallclock.stop_turn(state, 9000), state)


class TranscriptTest(unittest.TestCase):
    def test_reads_lines_longer_than_a_block(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "t.jsonl"
            long = json.dumps({"source": "USER_EXPLICIT", "type": "USER_INPUT", "content": "x" * 300})
            path.write_text(f'{{"source": "MODEL"}}\n{long}\n')
            lines = list(wallclock.read_lines_backwards(str(path), block=16))
        self.assertEqual([json.loads(line)["source"] for line in lines], ["USER_EXPLICIT", "MODEL"])


def recorded(name: str) -> dict[str, Any]:
    payload: dict[str, Any] = json.loads((FIXTURES / f"{name}.payload.json").read_text())
    transcript = FIXTURES / f"{name}.transcript.jsonl"
    payload["transcriptPath"] = str(transcript) if transcript.exists() else str(FIXTURES / "missing.jsonl")
    return payload


class RecordedPromptKindTest(unittest.TestCase):
    def test_typed_prompt_is_a_person(self) -> None:
        self.assertEqual(wallclock.prompt_kind(recorded("typed")), "person")

    def test_prompt_after_resume_is_a_person(self) -> None:
        self.assertEqual(wallclock.prompt_kind(recorded("resumed")), "person")

    def test_background_completion_is_automatic(self) -> None:
        self.assertEqual(wallclock.prompt_kind(recorded("background-completion")), "automatic")

    def test_subagent_message_to_parent_is_automatic(self) -> None:
        self.assertEqual(wallclock.prompt_kind(recorded("subagent-message")), "automatic")

    def test_subagent_prompt_is_automatic(self) -> None:
        payload = recorded("subagent-start")
        payload["transcriptPath"] = str(FIXTURES / "typed.transcript.jsonl")  # even beside a typed prompt
        self.assertEqual(wallclock.prompt_kind(payload), "automatic")

    def test_step_injected_by_another_hook_does_not_hide_the_prompt(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "t.jsonl"
            injected = {"step_index": "10", "source": "SYSTEM_SDK", "type": "SYSTEM_MESSAGE", "status": "DONE"}
            path.write_text((FIXTURES / "typed.transcript.jsonl").read_text() + json.dumps(injected) + "\n")
            payload = recorded("typed")
            payload["transcriptPath"] = str(path)
            self.assertEqual(wallclock.prompt_kind(payload), "person")

    def test_missing_transcript_omits_reply_delay(self) -> None:
        payload = recorded("typed")
        payload["transcriptPath"] = str(FIXTURES / "missing.jsonl")
        self.assertEqual(wallclock.prompt_kind(payload), "automatic")


class RecordedSessionTest(unittest.TestCase):
    """Replays the recorded session's hook events through handle() with a chosen clock."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.store = StateStore(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def run_hook(self, name: str, now: int) -> dict[str, Any]:
        return wallclock.handle(recorded(name), self.store, now)

    @staticmethod
    def injected(output: dict[str, Any]) -> str | None:
        steps = output.get("injectSteps")
        return None if not steps else steps[0]["systemMessage"]["systemMessage"]

    def test_session(self) -> None:
        self.assertEqual(self.run_hook("first-prompt", 0), {})
        self.assertEqual(self.run_hook("follow-up-call", 6_000), {})
        self.assertEqual(self.run_hook("stop-waiting", 11_900), {})
        # The background job's completion starts an automatic turn.
        output = self.run_hook("background-completion", 15_000)
        self.assertEqual(self.injected(output), f"{OPEN}previous turn: 11s</inserted-context>")
        self.assertEqual(self.run_hook("follow-up-call", 16_000), {})
        self.assertEqual(self.run_hook("stop-idle", 17_200), {})
        output = self.run_hook("typed", 29_400)
        self.assertEqual(
            self.injected(output), f"{OPEN}previous turn: 2.2s; user replied after 12s</inserted-context>"
        )

    def test_output_is_the_documented_shape(self) -> None:
        self.run_hook("first-prompt", 0)
        self.run_hook("stop-idle", 2_000)
        self.assertEqual(
            self.run_hook("typed", 5_000),
            {"injectSteps": [{"systemMessage": {"systemMessage": f"{OPEN}previous turn: 2.0s; user replied after 3.0s</inserted-context>"}}]},
        )

    def test_follow_up_call_neither_reports_nor_restarts_the_turn(self) -> None:
        self.run_hook("first-prompt", 0)
        self.run_hook("stop-idle", 2_000)
        self.run_hook("typed", 5_000)
        self.assertEqual(self.run_hook("follow-up-call", 8_000), {})
        self.run_hook("stop-idle", 10_000)
        output = self.run_hook("typed", 11_000)
        self.assertEqual(self.injected(output), f"{OPEN}previous turn: 5.0s; user replied after 1.0s</inserted-context>")

    def test_state_survives_a_new_process_and_is_omitted_when_deleted(self) -> None:
        self.run_hook("first-prompt", 0)
        self.run_hook("stop-idle", 14_000)
        resumed_store = StateStore(self._tmp.name)
        output = wallclock.handle(recorded("resumed"), resumed_store, 27_600)
        self.assertEqual(self.injected(output), f"{OPEN}previous turn: 14s; user replied after 13s</inserted-context>")
        shutil.rmtree(Path(self._tmp.name) / "conversations")
        self.assertEqual(self.run_hook("resumed", 40_000), {})


class HookProcessTest(unittest.TestCase):
    """Runs the script the way agy does: python3 -I, payload on stdin, PLUGIN_DATA set."""

    def run_script(self, name: str, data_dir: str | None) -> dict[str, Any]:
        env = {k: v for k, v in os.environ.items() if k != "PLUGIN_DATA"}
        if data_dir is not None:
            env["PLUGIN_DATA"] = data_dir
        result = subprocess.run(
            [sys.executable, "-I", str(SCRIPT)],
            input=json.dumps(recorded(name)),
            capture_output=True,
            text=True,
            env=env,
            cwd=SCRIPT.parent,
            check=True,
        )
        output: dict[str, Any] = json.loads(result.stdout)
        return output

    def test_reports_across_processes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(self.run_script("first-prompt", tmp), {})
            self.assertEqual(self.run_script("stop-idle", tmp), {})
            output = self.run_script("typed", tmp)
        text = output["injectSteps"][0]["systemMessage"]["systemMessage"]
        self.assertRegex(text, r"^<inserted-context source=\"agent-wallclock\">previous turn: \d\.\ds; user replied after \d\.\ds</inserted-context>$")

    def test_without_plugin_data_does_nothing(self) -> None:
        self.assertEqual(self.run_script("typed", None), {})


if __name__ == "__main__":
    unittest.main()
