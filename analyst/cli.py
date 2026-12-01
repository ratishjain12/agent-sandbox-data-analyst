import argparse
import asyncio
import logging
import os
import time
import uuid

from .agent import build_agent
from .logs import setup_logging
from .memory import build_session_manager
from .sandbox import AgentCoreSandbox
from .storage import list_datasets

MODEL_ID = os.getenv("ANALYST_MODEL_ID", "zai.glm-5")
REGION = os.getenv("AWS_REGION", "ap-south-1")
# From `terraform -chdir=infra output`.
BUCKET = os.environ["ANALYST_BUCKET"]
CODE_INTERPRETER_ID = os.environ["ANALYST_CODE_INTERPRETER_ID"]
MEMORY_ID = os.environ["ANALYST_MEMORY_ID"]
# Local dev acts as a fixed user; in production the user id comes from the verified JWT.
USER_ID = os.getenv("ANALYST_USER_ID", "local-dev")

logger = logging.getLogger("analyst.cli")


async def chat(agent, prompt: str) -> None:
    logger.info("Prompt: %s", prompt)
    started = time.perf_counter()
    current_tool_id = None
    async for event in agent.stream_async(prompt):
        if "result" in event:
            usage = event["result"].metrics.latest_agent_invocation.usage
            logger.info("Turn finished in %.1fs: %d input + %d output tokens", time.perf_counter() - started,
                        usage["inputTokens"], usage["outputTokens"])
        elif "data" in event:
            print(event["data"], end="", flush=True)
        elif "current_tool_use" in event:
            tool = event["current_tool_use"]
            # This event fires repeatedly while tool input streams in; print each call once.
            if tool.get("toolUseId") != current_tool_id:
                current_tool_id = tool.get("toolUseId")
                print(f"\n[tool: {tool.get('name')}]", flush=True)
    print()


def main() -> None:
    parser = argparse.ArgumentParser(description="Chat with the data analyst agent.")
    parser.add_argument("--session", help="Resume a previous conversation by its session id.")
    args = parser.parse_args()
    setup_logging()

    session_id = args.session or str(uuid.uuid4())
    session_manager = build_session_manager(REGION, MEMORY_ID, USER_ID, session_id)
    sandbox = AgentCoreSandbox(REGION, CODE_INTERPRETER_ID, BUCKET, files=list_datasets(REGION, BUCKET, USER_ID))
    agent = build_agent(MODEL_ID, REGION, sandbox, session_manager)
    resumed = f", resumed with {len(agent.messages)} messages" if agent.messages else ""
    print(f"Data analyst ({MODEL_ID}, {REGION}). Session {session_id}{resumed}. Type 'exit' to quit.")
    # One event loop for the whole chat: the sandbox's lock and session live across turns.
    with asyncio.Runner() as runner:
        try:
            while True:
                try:
                    prompt = input("\n> ").strip()
                except EOFError:
                    break
                if prompt.lower() in {"exit", "quit"}:
                    break
                if prompt:
                    runner.run(chat(agent, prompt))
        except KeyboardInterrupt:
            pass
        finally:
            # Messages are batched per turn; flush anything a Ctrl+C interrupted mid-turn.
            session_manager.close()
            if sandbox.active:
                print("Stopping sandbox session...")
            runner.run(sandbox.stop())
            print(f"Resume with: python -m analyst.cli --session {session_id}")


if __name__ == "__main__":
    main()
