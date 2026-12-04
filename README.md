# Data Analyst Agent

A data analyst agent that writes and runs its own code. Upload a dataset, ask a question in plain English, and the agent explores the data with Python in an isolated sandbox, fixes its own errors, and returns answers along with interactive charts and tables.

![Demo: asking how taxi demand changes over the day; the agent runs Python in its sandbox, answers, and draws an interactive chart](docs/demo.gif)

▶ [Watch the full demo video (MP4, 27s)](https://github.com/ratishjain12/agent-sandbox-data-analyst/releases/download/v1.0.0/demo.mp4)

## Try it

Open **[agent-sandbox.ratishfolio.com](https://agent-sandbox.ratishfolio.com)** and sign in with the shared demo account:

| Email | Password |
|---|---|
| `demo@ratishfolio.com` | `TryTheAgent2026` |

It comes loaded with NYC yellow taxi trips from January 2024 (about 3 million rows). Some questions to try:

- *How does taxi demand change over the day? Show it as a chart.*
- *What's the average tip percentage by payment type?*
- *Which pickup locations have the longest average trips?*

Everyone signed in to the demo account sees the same chats, so don't type anything private. Uploads are turned off, all visitors share 15 messages a day, and chats reset every night (00:00 UTC).

**Stack:** [Strands Agents](https://strandsagents.com) · Amazon Bedrock AgentCore (Runtime, Code Interpreter, Memory) · Cognito · S3 · Cloudflare Workers + Durable Objects · React · Terraform

| Every step shows its code and output | Light and dark themes | Works on phones |
|---|---|---|
| ![The agent's Python code and printed output, expanded](docs/screenshot-code.png) | ![The app in light mode](docs/screenshot-light.png) | ![The app on a phone, showing the chart](docs/screenshot-mobile.png) |

## Features

- **Natural-language analysis.** The agent inspects the data first, then runs pandas, polars or DuckDB in small steps. When code fails, it reads the traceback and fixes it. Every number in an answer is computed in code, not estimated by the model.
- **Live streaming.** Answers stream token by token. Each code run appears as a collapsible step that shows the exact code and its output.
- **Artifacts.** Plotly charts and CSV tables the agent saves are rendered as interactive charts and downloadable tables in a side panel.
- **Your datasets.** Parquet, CSV and Excel files up to 100 MB upload straight from the browser to S3 with a presigned POST. Click a dataset to ask about it, or delete it. Uploads and deletions reach a conversation that's already running.
- **Conversation history.** Past conversations are stored on the server and can be reopened from any browser, charts included. The agent restores its context through AgentCore Memory.
- **Long-term memory.** Preferences ("always show money in INR") and facts about your data ("`total_amount` is revenue") carry over to new conversations. Saved preferences are loaded at the start of every conversation, so they always apply.

## How it works

![Architecture: React app → Cloudflare Worker → AgentCore Runtime → AgentCore Sandbox → Amazon S3](docs/architecture.png)

1. The user signs in through Cognito's hosted login (authorization code with PKCE). The app never handles passwords.
2. The **React app** calls only the **Cloudflare Worker**, which serves the app and the `/api/*` routes from one origin. The Worker verifies the Cognito access token and streams the chat request to AgentCore Runtime.
3. **AgentCore Runtime** validates the token again with its JWT authorizer and runs the Strands agent. Each conversation gets its own microVM.
4. The agent's code runs in the **AgentCore Code Interpreter** sandbox. At session start, the sandbox downloads the user's datasets from S3 through short-lived presigned URLs that the runtime generates. Before every message the runtime checks S3 again (by ETag), so files uploaded or replaced mid-conversation are pulled into the running sandbox and the agent is told to reload them.
5. Text, tool steps and artifacts stream back as server-sent events. After every turn the runtime saves a transcript to S3 for the history view.

The browser never calls AgentCore directly, and model-written code only ever runs in the sandbox.

### Isolation

| Layer | Mechanism |
|---|---|
| User identity | Cognito JWT, verified by the Worker *and* the AgentCore authorizer. The user ID (`sub`) is only ever read from the verified token, never from the request body. |
| Data | Every S3 path is `users/{sub}/…`, derived from the token. Uploads use a presigned POST whose policy pins the exact key and a size range. |
| Conversations | One AgentCore microVM per session, tied to the user who started it (another user gets a 403). Memory namespaces are per user (`/users/{actorId}/…`). |
| Code execution | The Code Interpreter runs in **VPC mode with no NAT, no internet and no IAM role**. Its only route out is an S3 gateway endpoint whose policy allows `GetObject` on this bucket's `users/*` prefix, signed by our own principals. Uploads to any bucket, including attacker-owned ones reached through presigned URLs, are denied. |
| Browser | Tokens live in sessionStorage. Local storage keeps only the open conversation ID per user and is cleared on sign-out. A strict Content-Security-Policy allows scripts only from the app's own origin and network calls only to the API, Cognito and S3. |
| Sessions | Sign-out revokes the refresh token at Cognito. Access tokens last 15 minutes, because the Worker and AgentCore verify them locally and can't see a revocation. |
| Abuse and cost | Per-user limits in a Durable Object: 10 messages a minute, 50 a day, and 5 uploads a minute, 20 a day. They're set in `web/wrangler.jsonc`. Sign-up is invite-only. |
| Public demo | The shared demo login can't upload or delete (enforced by the Worker) and gets 15 messages a day. Sign-in only works through the hosted login page, so nobody can get tokens that change the account's password or email. A scheduled Lambda, whose role can only touch the demo user's data, wipes its chats and memories nightly. |

### Design decisions

- **A custom Strands `Sandbox` for AgentCore.** Strands' vended `python_repl` and `shell` tools run against [`AgentCoreSandbox`](analyst/sandbox.py), so the agent uses the standard tools while code executes in AgentCore. The sandbox starts lazily, pulls files with presigned URLs, and transparently replaces sessions that hit their TTL, telling the model its variables were reset.
- **Why VPC mode for the sandbox.** The default Code Interpreter "Sandbox" network mode still reaches any S3 bucket in the region. That leaves an exfiltration path through presigned uploads to buckets you don't own. VPC mode with an endpoint policy closes it.
- **Transcripts separate from Memory.** AgentCore Memory is the *agent's* context. The UI's history is a transcript the runtime writes in the exact shape the app renders (text, tool steps, charts).
- **Cost by default.** Lazy sandbox start, a 5-minute runtime idle timeout with sandbox cleanup on shutdown, one memory retrieval per turn (a single prefix covers both strategies), batched memory events, Cognito Lite, Workers free plan, and Plotly loaded only when the first chart appears.

## Project structure

```
analyst/                 Python agent (deployed to AgentCore Runtime)
  runtime.py             Runtime entrypoint: auth, per-session state, SSE event schema
  agent.py               Strands agent, model and system prompt
  sandbox.py             AgentCoreSandbox: Strands Sandbox backed by AgentCore Code Interpreter
  memory.py              AgentCore Memory session manager (short and long term)
  artifacts.py           Collects charts and tables from the sandbox's outputs/
  transcript.py          Conversation transcripts saved to S3
  storage.py             S3 listing and presigning
main.py                  Runtime entry point
scripts/build_runtime.sh Builds the arm64 deployment zip
infra/                   Terraform: S3, VPC + endpoint policy, Code Interpreter, Memory,
                         Cognito, Runtime + IAM, Worker IAM user
web/
  worker/                Cloudflare Worker: JWT verification, chat proxy, uploads, sessions API
  src/                   React app: chat, tool steps, artifacts panel, conversation sidebar
```

## Deploy

### Prerequisites

- An AWS account with Bedrock model access in your region (the defaults are `ap-south-1` and `zai.glm-5`)
- A Cloudflare account
- Terraform ≥ 1.10, [uv](https://docs.astral.sh/uv/), Node.js and pnpm, and the AWS CLI

### 1. Infrastructure and agent

Terraform uses the `default` AWS CLI profile (set `aws_profile` to change it). Its state lives in a versioned, encrypted S3 bucket with S3-native locking. Create that bucket once:

```bash
terraform -chdir=infra/bootstrap init && terraform -chdir=infra/bootstrap apply
printf 'bucket = "%s"\n' "$(terraform -chdir=infra/bootstrap output -raw state_bucket)" > infra/backend.hcl
```

Pick the app's domain (a zone in your Cloudflare account) and set it in two places: the `routes` pattern in `web/wrangler.jsonc`, and `web_origins` in `infra/terraform.tfvars` (copy `infra/terraform.tfvars.example`), alongside `http://localhost:5173`. Cognito's sign-in redirects and S3's upload CORS only allow those origins. Then:

```bash
./scripts/build_runtime.sh          # Terraform uploads build/runtime.zip, so build first
terraform -chdir=infra init -backend-config=backend.hcl
terraform -chdir=infra apply
```

### 2. Web app and Worker

```bash
cd web && pnpm install && cd ..
./scripts/configure_web.sh          # writes web/.env and stores the Worker's config + AWS key as secrets
cd web && pnpm run deploy
```

`configure_web.sh` reads everything from `terraform output`. No account-specific values live in the repo, and the Worker's AWS key is passed through stdin, so it's never written to disk.

### 3. Users

Sign-up is invite-only, because every user runs paid model and AgentCore calls on your account. To add a user:

```bash
aws cognito-idp admin-create-user --user-pool-id <pool-id> --username person@example.com \
  --user-attributes Name=email,Value=person@example.com Name=email_verified,Value=true
```

They set their own password on first sign-in.

### Redeploying

```bash
./scripts/build_runtime.sh && terraform -chdir=infra apply   # agent: a new zip rolls out a new runtime version
cd web && pnpm run deploy                                     # web app and Worker
```

## Local development

Run the web app and Worker locally, against your deployed AWS backend:

```bash
./scripts/configure_web.sh --local   # also writes web/.dev.vars (gitignored, mode 600) with the Worker's key
cd web && pnpm dev                   # http://localhost:5173
```

`--local` is the only option that writes the Worker's AWS key to disk. Delete `web/.dev.vars` when you're done.

## Operations

- **Demo account (optional):** set `demo_email` and `demo_password` in `infra/terraform.tfvars`, apply, rerun `./scripts/configure_web.sh`, and copy a dataset into its `users/<demo sub>/datasets/` folder (`terraform -chdir=infra output demo_user_sub`).
- **Cost alerts:** set up an AWS Budget with email alerts (for example at 85% and 100% of a monthly limit, plus a forecast alert). Every message runs paid model and sandbox time.
- **Rotate the Worker's AWS key:** run `terraform -chdir=infra apply -replace=aws_iam_access_key.web`, then `./scripts/configure_web.sh`.
- **Logs:** CloudWatch `/aws/bedrock-agentcore/runtimes/<runtime-id>-DEFAULT`, kept for 7 days. Terraform sets the retention but doesn't own this log group, so delete it by hand after `terraform destroy`.

## Limitations

- Uploads are capped at 100 MB by the app (`MAX_UPLOAD_BYTES` in `web/worker/index.ts` and the UI), not by S3. The practical ceiling is the sandbox: 2 vCPU, 8 GB of memory and 10 GB of disk per session, so a dataset must fit in memory once loaded.
- Charts use Plotly's cartesian bundle: bar, line, scatter, histogram, box, violin, heatmap and pie. Map and 3D charts aren't supported.

## Roadmap

- Evaluations: a fixed question set with known answers, run on every change
- Tracing and per-turn cost reporting
- CI/CD with GitHub Actions, and Terraform state in S3
- Data sources beyond uploaded files, such as databases and data warehouses

## License

[MIT](LICENSE)
