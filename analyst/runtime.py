"""AgentCore Runtime entrypoint.

One runtime session = one microVM = one conversation, so module-level state holds that single
conversation. Clients receive a small, stable event schema (not raw Strands events):

    {"type": "text", "text": ...}
    {"type": "tool_start", "id": ..., "name": ..., "input": {...}}
    {"type": "tool_end", "id": ..., "status": "success"|"error", "output": ...}
    {"type": "artifact", "kind": "chart"|"table"|"too_large", "name": ..., "content": ...}
    {"type": "done", "usage": {"input_tokens": ..., "output_tokens": ...}}
    {"type": "error", "message": ...}
"""
import asyncio
import base64
import json
import logging
import os
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field

from bedrock_agentcore.runtime import BedrockAgentCoreApp, RequestContext
from strands import Agent

from .agent import build_agent, system_prompt
from .artifacts import ArtifactCollector
from .logs import setup_logging
from .memory import build_session_manager, load_preferences
from .sandbox import AgentCoreSandbox
from .storage import list_dataset_objects
from .transcript import Transcript

REGION = os.getenv("AWS_REGION", "ap-south-1")
MODEL_ID = os.getenv("ANALYST_MODEL_ID", "zai.glm-5")
BUCKET = os.environ["ANALYST_BUCKET"]
CODE_INTERPRETER_ID = os.environ["ANALYST_CODE_INTERPRETER_ID"]
MEMORY_ID = os.environ["ANALYST_MEMORY_ID"]
MAX_PROMPT_CHARS = 8000
MAX_TOOL_OUTPUT_CHARS = 4000

setup_logging()
logger = logging.getLogger("analyst.runtime")


@dataclass
class Conversation:
    user_id: str
    session_id: str
    agent: Agent
    sandbox: AgentCoreSandbox
    session_manager: object
    artifacts: ArtifactCollector
    transcript: Transcript
    dataset_etags: dict[str, str]  # what the sandbox has; a changed ETag means the file was re-uploaded
    preferences: list[str]
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    async def sync_datasets(self) -> None:
        current = await asyncio.to_thread(list_dataset_objects, REGION, BUCKET, self.user_id)
        changed = {name: key for name, (key, etag) in current.items() if self.dataset_etags.get(name) != etag}
        removed = [name for name in self.dataset_etags if name not in current]
        if not changed and not removed:
            return
        if changed:
            await self.sandbox.add_files(changed)
            self.dataset_etags.update({name: current[name][1] for name in changed})
        if removed:
            await self.sandbox.remove_files(removed)
            for name in removed:
                del self.dataset_etags[name]
        self.agent.system_prompt = system_prompt(self.sandbox.files, self.preferences)
        logger.info("Datasets changed in conversation %s: +%s -%s", self.session_id, sorted(changed), removed)


_conversation: Conversation | None = None


@asynccontextmanager
async def lifespan(app):
    yield
    # The microVM is shutting down (idle timeout, max lifetime or stop): save and clean up.
    if _conversation is not None:
        logger.info("Shutting down session %s", _conversation.session_id)
        _conversation.session_manager.close()
        await _conversation.sandbox.stop()


app = BedrockAgentCoreApp(lifespan=lifespan)


def _user_id(context: RequestContext) -> str:
    # The Runtime's JWT authorizer has already verified signature, issuer, expiry and client before
    # this code runs, so the claims can be read without re-verifying.
    token = (context.request_headers or {}).get("Authorization", "").removeprefix("Bearer ").strip()
    payload = token.split(".")[1] if token.count(".") == 2 else ""
    claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)) or b"{}")
    if not claims.get("sub"):
        raise PermissionError("Missing user identity")
    return claims["sub"]


def _conversation_for(user_id: str, session_id: str) -> Conversation:
    global _conversation
    if _conversation is None:
        session_manager = build_session_manager(REGION, MEMORY_ID, user_id, session_id)
        datasets = list_dataset_objects(REGION, BUCKET, user_id)
        sandbox = AgentCoreSandbox(REGION, CODE_INTERPRETER_ID, BUCKET,
                                   files={name: key for name, (key, _) in datasets.items()})
        try:
            preferences = load_preferences(REGION, MEMORY_ID, user_id)
        except Exception:
            logger.exception("Loading saved preferences failed; starting without them")
            preferences = []
        agent = build_agent(MODEL_ID, REGION, sandbox, session_manager, preferences)
        _conversation = Conversation(user_id, session_id, agent, sandbox, session_manager, ArtifactCollector(sandbox),
                                     Transcript(REGION, BUCKET, user_id, session_id),
                                     {name: etag for name, (_, etag) in datasets.items()}, preferences)
        logger.info("Started conversation %s (%d restored messages)", session_id, len(agent.messages))
    # Defense in depth: this microVM's agent, sandbox and memory belong to the first caller only.
    if (_conversation.user_id, _conversation.session_id) != (user_id, session_id):
        raise PermissionError("Session belongs to a different user")
    return _conversation


@app.entrypoint
async def invoke(payload: dict, context: RequestContext) -> AsyncGenerator[dict, None]:
    prompt = payload.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT_CHARS:
        yield {"type": "error", "message": f"'prompt' must be a non-empty string of at most {MAX_PROMPT_CHARS} chars"}
        return
    try:
        conversation = _conversation_for(_user_id(context), context.session_id)
    except PermissionError as e:
        yield {"type": "error", "message": str(e)}
        return
    if conversation.lock.locked():
        yield {"type": "error", "message": "A previous message in this conversation is still being processed"}
        return

    async with conversation.lock:
        transcript = conversation.transcript
        transcript.start_turn(prompt)
        try:
            try:
                await conversation.sync_datasets()
            except Exception:
                logger.exception("Dataset sync failed; continuing with the files already in the sandbox")
            async for event in conversation.agent.stream_async(prompt):
                for client_event in _to_client_events(event):
                    transcript.apply(client_event)
                    yield client_event
                    if client_event["type"] == "tool_end":
                        # Code just ran: forward any chart/table it saved before the agent continues.
                        for artifact in await conversation.artifacts.collect():
                            transcript.apply(artifact)
                            yield artifact
        except Exception:
            logger.exception("Agent invocation failed")
            error = {"type": "error", "message": "The agent failed to complete this request"}
            transcript.apply(error)
            yield error
        finally:
            # Also runs when the client disconnects mid-turn, so the history keeps what was produced.
            try:
                await asyncio.to_thread(transcript.save)
            except Exception:
                logger.exception("Saving transcript failed")


def _to_client_events(event: dict) -> list[dict]:
    if "data" in event:
        return [{"type": "text", "text": event["data"]}] if event["data"] else []
    if "result" in event:
        usage = event["result"].metrics.latest_agent_invocation.usage
        return [{"type": "done", "usage": {"input_tokens": usage["inputTokens"],
                                           "output_tokens": usage["outputTokens"]}}]
    if "message" not in event:
        return []
    out = []
    for block in event["message"].get("content", []):
        if "toolUse" in block:
            use = block["toolUse"]
            out.append({"type": "tool_start", "id": use["toolUseId"], "name": use["name"], "input": use["input"]})
        elif "toolResult" in block:
            result = block["toolResult"]
            text = " ".join(str(c.get("text", c.get("json", ""))) for c in result.get("content", []))
            out.append({"type": "tool_end", "id": result["toolUseId"], "status": result["status"],
                        "output": text[:MAX_TOOL_OUTPUT_CHARS]})
    return out
