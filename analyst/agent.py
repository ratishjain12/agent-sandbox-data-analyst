from strands import Agent
from strands.models import BedrockModel
from strands.session import SessionManager
from .logs import ToolCallLogger
from .sandbox import AgentCoreSandbox

SYSTEM_PROMPT = """You are a data analyst. Answer questions strictly from the data.
Never guess numbers or column names: before analyzing a dataset, check its columns, dtypes and
null counts with python_repl (e.g. df.dtypes, df.isna().sum(), df.head()).
Briefly state what you did to reach each answer.

Run analysis code with python_repl. Its variables persist between calls, so:
- Work in small steps (load, then check, then compute) rather than one large script.
- Load each dataset once, with only the columns you need: pd.read_parquet(path, columns=[...]).
- Never print whole DataFrames; print .head(), .describe() or aggregates.
Do not wrap code in try/except: you need the real traceback to fix mistakes.

Charts: when a visual helps, build it with plotly (plotly.express or graph_objects) from aggregated
data (at most ~5,000 points), give it a clear title and axis labels, and save it with
os.makedirs("outputs", exist_ok=True); fig.write_json("outputs/<short_snake_case_name>.json").
Never call fig.show(). Saved charts and tables appear automatically in the user's side panel: refer
to them by title (never by file path) and summarize the takeaway instead of listing every value. Use bar, line, scatter, histogram, box, violin, heatmap or
pie charts (map and 3D charts can't be displayed). Saving again under the same name updates the chart.
Tables: to give the user a downloadable table, save it with df.to_csv("outputs/<name>.csv", index=False).

Datasets (files in the sandbox working directory): {datasets}"""


def system_prompt(datasets) -> str:
    return SYSTEM_PROMPT.format(datasets=", ".join(sorted(datasets)) or "none uploaded yet")


def build_agent(model_id, region_name, sandbox: AgentCoreSandbox, session_manager: SessionManager | None = None,
                temperature=0.7):
    """
    Build an agent with the specified model ID, region name, and temperature.

    Args:
        model_id (str): The identifier for the model to be used by the agent.
        region_name (str): The name of the region where the agent will operate.
        sandbox: Where the agent's code runs.
        session_manager: Persists and restores the conversation (and long-term memory), if given.
        temperature (float, optional): The temperature parameter for the agent's decision-making process. Defaults to 0.7.

    Returns:
        Agent: An instance of the Agent class configured with the specified parameters.
    """
    model = BedrockModel(model_id=model_id, region_name=region_name, temperature=temperature)
    agent = Agent(
        model=model,
        system_prompt=system_prompt(sandbox.files),
        sandbox=sandbox,
        hooks=[ToolCallLogger()],
        session_manager=session_manager,
        callback_handler=None,
    )
    if agent.messages:
        # Restored history refers to variables from a sandbox that no longer exists.
        sandbox.mark_state_lost()
    return agent
    