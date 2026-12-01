import logging
import os
import sys
from typing import Any

from strands.hooks import AfterToolCallEvent, BeforeToolCallEvent, HookProvider, HookRegistry

logger = logging.getLogger("analyst.tools")

PREVIEW_CHARS = 500


def setup_logging() -> None:
    # stderr only: keeps stdout for the chat, and AgentCore Runtime ships stderr to CloudWatch when deployed.
    level = os.getenv("LOG_LEVEL", "WARNING").upper()
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)-7s %(name)s | %(message)s", "%H:%M:%S"))
    logging.basicConfig(level=level, handlers=[handler], force=True)
    # Library loggers stay at WARNING even when ours are verbose; the AgentCore SDK duplicates our session logs.
    for noisy in ("botocore", "urllib3", "bedrock_agentcore", "strands"):
        logging.getLogger(noisy).setLevel(max(logging.getLevelName(level), logging.WARNING))
    # Its "Retrieved N customer context items" line is useful, but it also warns on every start that
    # async_mode needs the async path (we only use stream_async), so drop just that message.
    memory_logger = logging.getLogger("bedrock_agentcore.memory.integrations.strands.session_manager")
    memory_logger.setLevel(level)
    memory_logger.addFilter(lambda record: "async_mode=True" not in record.getMessage())


class ToolCallLogger(HookProvider):
    """Logs every tool call's input, and its status, duration and output preview."""

    def register_hooks(self, registry: HookRegistry, **kwargs: Any) -> None:
        registry.add_callback(BeforeToolCallEvent, self._before)
        registry.add_callback(AfterToolCallEvent, self._after)

    def _before(self, event: BeforeToolCallEvent) -> None:
        tool_input = event.tool_use["input"]
        if isinstance(tool_input, dict) and "code" in tool_input:
            logger.info("%s called with code:\n%s", event.tool_use["name"], tool_input["code"])
        else:
            logger.info("%s called with %s", event.tool_use["name"], tool_input)

    def _after(self, event: AfterToolCallEvent) -> None:
        name, result = event.tool_use["name"], event.result
        duration = f"{event.duration:.2f}s" if event.duration is not None else "n/a"
        if event.exception is not None:
            logger.error("%s raised after %s: %r", name, duration, event.exception)
            return
        output = " ".join(str(item.get("text", item.get("json", ""))) for item in result.get("content", []))
        level = logging.WARNING if result["status"] == "error" else logging.INFO
        logger.log(level, "%s %s in %s: %s", name, result["status"], duration, _preview(output))


def _preview(text: str) -> str:
    return text if len(text) <= PREVIEW_CHARS else f"{text[:PREVIEW_CHARS]}... [{len(text)} chars]"
