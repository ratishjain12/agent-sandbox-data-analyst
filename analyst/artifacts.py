"""Picks up charts and tables the agent saves to outputs/ in the sandbox and turns them into client events.

    {"type": "artifact", "kind": "chart", "name": ..., "content": <Plotly figure JSON>}
    {"type": "artifact", "kind": "table", "name": ..., "content": <CSV text>}
"""
import json
import logging
import shlex
from pathlib import PurePosixPath

from .sandbox import AgentCoreSandbox

OUTPUT_DIR = "outputs"
MAX_ARTIFACT_BYTES = 2_000_000

logger = logging.getLogger(__name__)


class ArtifactCollector:
    def __init__(self, sandbox: AgentCoreSandbox) -> None:
        self._sandbox = sandbox
        self._session_id: str | None = None
        self._seen: dict[str, str] = {}  # file name -> "size:mtime" already sent

    async def collect(self) -> list[dict]:
        """Events for files in outputs/ that are new or changed since the last call."""
        if not self._sandbox.active:
            return []
        if self._sandbox.session_id != self._session_id:
            # A replaced sandbox starts with an empty outputs/, so forget what the old one had.
            self._session_id, self._seen = self._sandbox.session_id, {}

        listing = await self._sandbox.execute(
            f"find {shlex.quote(OUTPUT_DIR)} -maxdepth 1 -type f -printf '%f\\t%s\\t%T@\\n' 2>/dev/null")
        events = []
        for line in (listing.stdout + listing.stderr).splitlines():
            parts = line.split("\t")
            if len(parts) != 3 or not parts[1].isdigit():
                continue
            name, size, mtime = parts[0], int(parts[1]), parts[2]
            if self._seen.get(name) == f"{size}:{mtime}":
                continue
            self._seen[name] = f"{size}:{mtime}"
            event = await self._to_event(name, size)
            if event:
                events.append(event)
        return events

    async def _to_event(self, name: str, size: int) -> dict | None:
        path = PurePosixPath(name)
        kind = {".json": "chart", ".csv": "table"}.get(path.suffix.lower())
        if kind is None:
            return None
        if size > MAX_ARTIFACT_BYTES:
            logger.warning("Skipping %s: %d bytes exceeds the %d byte limit", name, size, MAX_ARTIFACT_BYTES)
            return {"type": "artifact", "kind": "too_large", "name": path.stem, "content": None}

        raw = (await self._sandbox.read_file(f"{OUTPUT_DIR}/{name}")).decode("utf-8", errors="replace")
        if kind == "table":
            return {"type": "artifact", "kind": "table", "name": path.stem, "content": raw}
        try:
            figure = json.loads(raw)
        except json.JSONDecodeError:
            logger.warning("Skipping %s: not valid JSON", name)
            return None
        if not isinstance(figure, dict) or "data" not in figure:
            return None  # JSON that isn't a Plotly figure
        return {"type": "artifact", "kind": "chart", "name": path.stem, "content": figure}
