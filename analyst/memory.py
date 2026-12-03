import json

import boto3
from bedrock_agentcore.memory.integrations.strands.config import AgentCoreMemoryConfig, RetrievalConfig
from bedrock_agentcore.memory.integrations.strands.session_manager import AgentCoreMemorySessionManager

MAX_PREFERENCES = 20


def load_preferences(region: str, memory_id: str, actor_id: str) -> list[str]:
    response = boto3.client("bedrock-agentcore", region_name=region).list_memory_records(
        memoryId=memory_id, namespace=f"/users/{actor_id}/preferences/", maxResults=MAX_PREFERENCES)
    preferences = []
    for record in response.get("memoryRecordSummaries", []):
        text = record.get("content", {}).get("text", "")
        try:
            # The user-preference strategy stores {"context", "preference", "categories"} as JSON text.
            preferences.append(json.loads(text)["preference"])
        except (json.JSONDecodeError, KeyError, TypeError):
            preferences.append(text)
    return [p for p in preferences if p]


def build_session_manager(region: str, memory_id: str, actor_id: str, session_id: str) -> AgentCoreMemorySessionManager:
    """Short-term history for this conversation plus long-term memory for this user.

    `actor_id` must come from a verified identity (the JWT `sub` in production): it scopes both the
    stored events and every long-term namespace searched.
    """
    config = AgentCoreMemoryConfig(
        memory_id=memory_id,
        actor_id=actor_id,
        session_id=session_id,
        # Prefix search over /users/{actorId}/ covers preferences/ and facts/ in ONE billed call per turn.
        # Relevant records score only ~0.35-0.6, hence the low threshold; it limits prompt size, not cost.
        retrieval_config={"/users/{actorId}/": RetrievalConfig(top_k=5, relevance_score=0.3)},
        # One create_event per turn instead of one per message (events bill at a 12 KB minimum each).
        batch_size=100,
        # After a restore the old sandbox is gone, so old tool calls/outputs only waste tokens.
        filter_restored_tool_context=True,
        async_mode=True,
    )
    return AgentCoreMemorySessionManager(config, region_name=region)
