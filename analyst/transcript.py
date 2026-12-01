"""The UI's record of a conversation, saved to S3 after every turn.

AgentCore Memory is the agent's context; this is what the web app renders: messages in the same shape
as web/src/chat.ts (text, tool steps with code and output, artifacts). Layout per user:

    users/{sub}/sessions/{session_id}/meta.json        {"title", "createdAt", "updatedAt"}
    users/{sub}/sessions/{session_id}/transcript.json  {"messages": [...]}
"""
import json
import time
import uuid

from .storage import get_json, put_json

TITLE_CHARS = 60


def session_prefix(user_id: str, session_id: str) -> str:
    return f"users/{user_id}/sessions/{session_id}/"


class Transcript:
    def __init__(self, region: str, bucket: str, user_id: str, session_id: str) -> None:
        self._region, self._bucket = region, bucket
        self._prefix = session_prefix(user_id, session_id)
        # A new microVM for an existing conversation continues its transcript rather than starting over.
        saved = get_json(region, bucket, f"{self._prefix}transcript.json") or {}
        meta = get_json(region, bucket, f"{self._prefix}meta.json") or {}
        self.messages: list[dict] = saved.get("messages", [])
        self._created_at: int = meta.get("createdAt", _now_ms())

    def start_turn(self, prompt: str) -> None:
        self.messages.append({"id": str(uuid.uuid4()), "role": "user", "parts": [{"kind": "text", "text": prompt}]})
        self.messages.append({"id": str(uuid.uuid4()), "role": "assistant", "parts": []})

    def apply(self, event: dict) -> None:
        """Fold one client event into the assistant message of the current turn."""
        parts = self.messages[-1]["parts"]
        kind = event["type"]
        if kind == "text":
            if parts and parts[-1]["kind"] == "text":
                parts[-1]["text"] += event["text"]
            else:
                parts.append({"kind": "text", "text": event["text"]})
        elif kind == "tool_start":
            tool_input = event["input"] if isinstance(event["input"], dict) else {}
            code = tool_input.get("code") or tool_input.get("command") or json.dumps(event["input"], indent=2)
            parts.append({"kind": "tool", "id": event["id"], "name": event["name"], "code": code,
                          "startedAt": _now_ms()})
        elif kind == "tool_end":
            for part in parts:
                if part["kind"] == "tool" and part["id"] == event["id"]:
                    part.update(status=event["status"], seconds=(_now_ms() - part["startedAt"]) / 1000,
                                result=_parse_tool_output(event["output"]))
        elif kind == "artifact":
            artifact = {"kind": event["kind"], "name": event["name"]}
            if event["kind"] == "chart":
                artifact["figure"] = event["content"]
            elif event["kind"] == "table":
                artifact["csv"] = event["content"]
            parts.append({"kind": "artifact", "artifact": artifact})
        elif kind == "error":
            self.messages[-1]["error"] = event["message"]

    def save(self) -> None:
        first_prompt = next((m["parts"][0]["text"] for m in self.messages if m["role"] == "user"), "New chat")
        title = " ".join(first_prompt.split())
        meta = {"title": title if len(title) <= TITLE_CHARS else title[: TITLE_CHARS - 1] + "…",
                "createdAt": self._created_at, "updatedAt": _now_ms()}
        put_json(self._region, self._bucket, f"{self._prefix}transcript.json", {"messages": self.messages})
        put_json(self._region, self._bucket, f"{self._prefix}meta.json", meta)


def _parse_tool_output(raw: str) -> dict | str:
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict) and "output" in parsed:
            return parsed
    except json.JSONDecodeError:
        pass  # Not the vended tools' {output, error, exit_code} JSON (e.g. truncated); keep it as text.
    return raw


def _now_ms() -> int:
    return int(time.time() * 1000)
