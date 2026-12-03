import asyncio
import logging
import shlex
import threading
import time
from collections.abc import AsyncGenerator, Callable
from typing import Any

from bedrock_agentcore.tools.code_interpreter_client import CodeInterpreter
from botocore.exceptions import ClientError
from strands.sandbox import ExecutionResult, FileInfo, Sandbox, StreamChunk
from strands.sandbox.errors import SandboxAbortError, SandboxTimeoutError
from strands.sandbox.posix_shell import validate_env_keys
from strands.types.tools import AgentTool
from strands.vended_tools.python_repl import make_python_repl
from strands.vended_tools.shell import make_shell

from .storage import presigned_get

logger = logging.getLogger(__name__)

RESET_NOTICE = ("[sandbox] This is a fresh sandbox, not the one used earlier in this conversation. All variables "
                "and imports were lost; data files were downloaded again. Reload anything you need.\n")


class AgentCoreSandbox(Sandbox):
    """Strands Sandbox backed by an AgentCore Code Interpreter session.

    The session starts lazily on first use, pulls `files` (sandbox file name -> S3 key) from `bucket`
    via presigned URLs, and is replaced transparently if its TTL expires. Call `stop()` when the
    conversation ends.
    """

    def __init__(self, region: str, identifier: str, bucket: str, files: dict[str, str] | None = None,
                 session_timeout_seconds: int = 900) -> None:
        self._region = region
        self._client = CodeInterpreter(region)
        self._bucket = bucket
        self.files = files or {}
        self._ttl = session_timeout_seconds
        self._identifier = identifier
        self._lock = asyncio.Lock()
        self._notices: list[str] = []  # told to the model with its next code/command output

    @property
    def active(self) -> bool:
        return self._client.session_id is not None

    @property
    def session_id(self) -> str | None:
        return self._client.session_id

    def mark_state_lost(self) -> None:
        """Warn the model on its next run that earlier kernel state is gone (e.g. a restored conversation)."""
        self._notify(RESET_NOTICE)

    async def add_files(self, files: dict[str, str]) -> None:
        """Make new or re-uploaded files (name -> S3 key) available, including in a session already running."""
        async with self._lock:
            self.files.update(files)
            if not self.active:
                return  # downloaded with everything else when the session starts
            try:
                for name, key in files.items():
                    await self._download(name, key)
            except (ClientError, OSError) as e:
                # E.g. the session just expired: the next call replaces it and downloads all of self.files.
                logger.warning("Couldn't pull %s into the running session: %s", ", ".join(files), e)
                return
        self._notify(f"[sandbox] New or updated data files are now in the working directory: {', '.join(sorted(files))}. "
                     "Reload any of them you had already loaded.\n")

    async def remove_files(self, names: list[str]) -> None:
        async with self._lock:
            for name in names:
                self.files.pop(name, None)
            if self.active:
                try:
                    await asyncio.to_thread(self._invoke_sync, "executeCommand",
                                            {"command": "rm -f -- " + " ".join(shlex.quote(n) for n in names)})
                except ClientError as e:
                    logger.warning("Couldn't remove %s from the running session: %s", ", ".join(names), e)
        self._notify(f"[sandbox] The user deleted these data files; don't use them anymore: {', '.join(sorted(names))}.\n")

    def _notify(self, notice: str) -> None:
        if notice not in self._notices:
            self._notices.append(notice)

    async def stop(self) -> None:
        async with self._lock:
            if not self.active:
                return
            session_id = self._client.session_id
            try:
                await asyncio.to_thread(self._client.stop)
                logger.info("Stopped session %s", session_id)
            except ClientError as e:
                # Already-expired sessions can't be stopped; anything else is worth surfacing.
                logger.warning("Failed to stop session %s: %s", session_id, e)
                self._client.session_id = self._client.identifier = None

    async def _start(self, *, replacing: bool) -> None:
        self._client.session_id = self._client.identifier = None
        started = time.perf_counter()
        await asyncio.to_thread(self._client.start, identifier=self._identifier,
                                session_timeout_seconds=self._ttl)
        logger.info("Started session %s (ttl=%ss) in %.2fs", self._client.session_id, self._ttl,
                    time.perf_counter() - started)
        for name, key in self.files.items():
            await self._download(name, key)
        if replacing:
            self._notify(RESET_NOTICE)

    async def _download(self, name: str, key: str) -> None:
        # Our code runs the download, not the model, so the URL never enters the conversation.
        url = presigned_get(self._region, self._bucket, key)
        started = time.perf_counter()
        result = await asyncio.to_thread(self._invoke_sync, "executeCommand", {
            "command": f"curl -fsS --retry 2 -o {shlex.quote(name)} {shlex.quote(url)}"})
        out = result.get("structuredContent") or {}
        if out.get("exitCode", 1) != 0:
            raise OSError(f"Downloading {name} into the sandbox failed: {out.get('stderr', '').strip()}")
        logger.info("Pulled %s into sandbox in %.2fs", name, time.perf_counter() - started)

    def _invoke_sync(self, method: str, params: dict) -> dict:
        started = time.perf_counter()
        response = self._client.invoke(method, params)
        for event in response["stream"]:
            if "result" in event:
                result = event["result"]
                logger.debug("%s on session %s took %.2fs (isError=%s)", method, self._client.session_id,
                             time.perf_counter() - started, result.get("isError", False))
                return result
        raise RuntimeError(f"{method} returned no result")

    async def _invoke(self, method: str, params: dict, *, timeout: float | None = None,
                      cancel_signal: threading.Event | None = None) -> dict:
        if cancel_signal is not None and cancel_signal.is_set():
            raise SandboxAbortError()
        async with self._lock:
            if not self.active:
                await self._start(replacing=False)
            session_id = self._client.session_id
        try:
            return await _wait(lambda: self._invoke_sync(method, params), timeout, cancel_signal)
        except ClientError as e:
            if "is not active" not in str(e):
                raise
        async with self._lock:
            # Concurrent tool calls can all hit the expired session; only the first one replaces it.
            if self._client.session_id == session_id:
                logger.warning("Session %s expired (ttl=%ss); replacing it, kernel state is lost",
                               session_id, self._ttl)
                await self._start(replacing=True)
        return await _wait(lambda: self._invoke_sync(method, params), timeout, cancel_signal)

    def _take_notices(self) -> str:
        notices, self._notices = "".join(self._notices), []
        return notices

    async def execute_code_streaming(self, code: str, language: str, *, timeout: float | None = None,
                                     cwd: str | None = None, env: dict[str, str] | None = None,
                                     cancel_signal: threading.Event | None = None,
                                     **kwargs: Any) -> AsyncGenerator[StreamChunk | ExecutionResult, None]:
        if cwd or env:
            # Code runs in a persistent kernel: a chdir or env change would leak into every later call.
            raise ValueError("cwd and env are not supported for code execution in AgentCore")
        result = await self._invoke("executeCode", {"code": code, "language": language},
                                    timeout=timeout, cancel_signal=cancel_signal)
        async for chunk in self._emit(result):
            yield chunk

    async def execute_streaming(self, command: str, *, timeout: float | None = None, cwd: str | None = None,
                                env: dict[str, str] | None = None, cancel_signal: threading.Event | None = None,
                                **kwargs: Any) -> AsyncGenerator[StreamChunk | ExecutionResult, None]:
        prefix = ""
        if env:
            validate_env_keys(env)
            prefix += "".join(f"export {k}={shlex.quote(v)}; " for k, v in env.items())
        if cwd:
            prefix += f"cd {shlex.quote(cwd)} && "
        result = await self._invoke("executeCommand", {"command": prefix + command},
                                    timeout=timeout, cancel_signal=cancel_signal)
        async for chunk in self._emit(result):
            yield chunk

    async def _emit(self, result: dict) -> AsyncGenerator[StreamChunk | ExecutionResult, None]:
        out = result.get("structuredContent") or {}
        # Commands run under a PTY, so output arrives with \r\n line endings.
        stdout = out.get("stdout", "").replace("\r\n", "\n")
        stderr = self._take_notices() + out.get("stderr", "").replace("\r\n", "\n")
        exit_code = out.get("exitCode", 1 if result.get("isError") else 0)
        if not out and result.get("isError"):
            stderr += _text(result)
        if stdout:
            yield StreamChunk(stdout)
        if stderr:
            yield StreamChunk(stderr, "stderr")
        yield ExecutionResult(exit_code=exit_code, stdout=stdout, stderr=stderr)

    async def read_file(self, path: str, **kwargs: Any) -> bytes:
        result = await self._invoke("readFiles", {"paths": [path]})
        _raise_file_error(result, path)
        for item in result.get("content", []):
            resource = item.get("resource", {}) if item.get("type") == "resource" else {}
            if "blob" in resource:
                return resource["blob"]
            if "text" in resource:
                return resource["text"].encode()
        raise FileNotFoundError(path)

    async def write_file(self, path: str, content: bytes, **kwargs: Any) -> None:
        result = await self._invoke("writeFiles", {"content": [{"path": path, "blob": content}]})
        if result.get("isError"):
            raise OSError(f"Writing {path} failed: {_text(result)}")

    async def remove_file(self, path: str, **kwargs: Any) -> None:
        _raise_file_error(await self._invoke("removeFiles", {"paths": [path]}), path)

    async def list_files(self, path: str, **kwargs: Any) -> list[FileInfo]:
        # The parameter is `directoryPath`; the AWS docs example's `path` is silently ignored (lists root).
        result = await self._invoke("listFiles", {"directoryPath": path or ""})
        _raise_file_error(result, path)
        return [FileInfo(name=item["name"], is_dir=item.get("description") == "Directory")
                for item in result.get("content", []) if item.get("type") == "resource_link"]

    def get_tools(self) -> list[AgentTool]:
        # Tool descriptions are fixed at agent creation, so the (changing) file list lives in the system prompt.
        return [
            make_python_repl(sandbox=self, language="python", description=(
                "Run Python in an isolated AWS sandbox (Jupyter kernel). Variables, imports and loaded "
                "DataFrames PERSIST between calls, so load data once and reuse it. Installed: pandas, numpy, "
                "pyarrow, polars, duckdb, scipy, statsmodels, scikit-learn, matplotlib, seaborn, plotly. No "
                "internet access. The user's data files are in the working directory. Use print() to see results.")),
            make_shell(sandbox=self, description=(
                "Run a shell command in the same isolated AWS sandbox as python_repl, e.g. ls, head, du. "
                "Each call is a fresh shell. stdout and stderr are combined. There is no internet access, "
                "so pip install will not work.")),
        ]


async def _wait(call: Callable[[], dict], timeout: float | None, cancel_signal: threading.Event | None) -> dict:
    # boto3 calls block and can't be interrupted, so run in a thread and poll for timeout/cancel.
    # On either, the remote execution may keep running until it finishes or the session ends.
    task = asyncio.ensure_future(asyncio.to_thread(call))
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout if timeout else None
    while True:
        done, _ = await asyncio.wait({task}, timeout=0.25)
        if done:
            return task.result()
        if cancel_signal is not None and cancel_signal.is_set():
            raise SandboxAbortError()
        if deadline is not None and loop.time() >= deadline:
            raise SandboxTimeoutError(timeout)


def _text(result: dict) -> str:
    return "".join(i.get("text", "") for i in result.get("content", []) if i.get("type") == "text")


def _raise_file_error(result: dict, path: str) -> None:
    if not result.get("isError"):
        return
    message = _text(result)
    if "not found" in message:
        raise FileNotFoundError(path)
    raise OSError(message)
