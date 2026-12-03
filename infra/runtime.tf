locals {
  runtime_zip = "${path.module}/../build/runtime.zip"
  model_arn   = "arn:aws:bedrock:${var.region}::foundation-model/${var.model_id}"
}

# Content-addressed key: a new build gets a new key, which makes Terraform roll out a new runtime version.
resource "aws_s3_object" "runtime_code" {
  bucket = aws_s3_bucket.data.id
  key    = "runtime/runtime-${filemd5(local.runtime_zip)}.zip"
  source = local.runtime_zip
}

resource "aws_iam_role" "runtime" {
  name = "${var.project}-runtime"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "bedrock-agentcore.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = {
        StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
        ArnLike      = { "aws:SourceArn" = "arn:aws:bedrock-agentcore:${var.region}:${data.aws_caller_identity.current.account_id}:*" }
      }
    }]
  })
}

resource "aws_iam_role_policy" "runtime" {
  name = "least-privilege"
  role = aws_iam_role.runtime.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "InvokeModel"
        Effect   = "Allow"
        Action   = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
        Resource = local.model_arn
      },
      {
        Sid    = "OwnCodeInterpreterOnly"
        Effect = "Allow"
        Action = [
          "bedrock-agentcore:StartCodeInterpreterSession",
          "bedrock-agentcore:InvokeCodeInterpreter",
          "bedrock-agentcore:StopCodeInterpreterSession",
          "bedrock-agentcore:GetCodeInterpreterSession",
        ]
        Resource = aws_bedrockagentcore_code_interpreter.sandbox.code_interpreter_arn
      },
      {
        Sid    = "OwnMemoryOnly"
        Effect = "Allow"
        Action = [
          "bedrock-agentcore:CreateEvent",
          "bedrock-agentcore:GetEvent",
          "bedrock-agentcore:ListEvents",
          "bedrock-agentcore:ListSessions",
          "bedrock-agentcore:RetrieveMemoryRecords",
          "bedrock-agentcore:ListMemoryRecords",
        ]
        Resource = aws_bedrockagentcore_memory.agent.arn
      },
      {
        # Presigned URLs carry the signer's permissions, so the role itself must be able to read.
        Sid       = "ListUserData"
        Effect    = "Allow"
        Action    = "s3:ListBucket"
        Resource  = aws_s3_bucket.data.arn
        Condition = { StringLike = { "s3:prefix" = ["users/*"] } }
      },
      {
        Sid      = "ReadUserData"
        Effect   = "Allow"
        Action   = "s3:GetObject"
        Resource = "${aws_s3_bucket.data.arn}/users/*"
      },
      {
        Sid      = "WriteConversationTranscripts"
        Effect   = "Allow"
        Action   = "s3:PutObject"
        Resource = "${aws_s3_bucket.data.arn}/users/*/sessions/*"
      },
      {
        Sid    = "WorkloadIdentityTokens"
        Effect = "Allow"
        Action = [
          "bedrock-agentcore:GetWorkloadAccessToken",
          "bedrock-agentcore:GetWorkloadAccessTokenForJWT",
          "bedrock-agentcore:GetWorkloadAccessTokenForUserId",
        ]
        Resource = [
          "arn:aws:bedrock-agentcore:${var.region}:${data.aws_caller_identity.current.account_id}:workload-identity-directory/default",
          "arn:aws:bedrock-agentcore:${var.region}:${data.aws_caller_identity.current.account_id}:workload-identity-directory/default/workload-identity/*",
        ]
      },
      {
        Sid    = "Logs"
        Effect = "Allow"
        Action = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"]
        Resource = [
          "arn:aws:logs:${var.region}:${data.aws_caller_identity.current.account_id}:log-group:/aws/bedrock-agentcore/runtimes/*",
          "arn:aws:logs:${var.region}:${data.aws_caller_identity.current.account_id}:log-group:/aws/bedrock-agentcore/runtimes/*:log-stream:*",
        ]
      },
      {
        Sid      = "DescribeLogGroups"
        Effect   = "Allow"
        Action   = "logs:DescribeLogGroups"
        Resource = "arn:aws:logs:${var.region}:${data.aws_caller_identity.current.account_id}:log-group:*"
      },
    ]
  })
}

resource "aws_bedrockagentcore_agent_runtime" "agent" {
  agent_runtime_name = replace("${var.project}_agent", "-", "_")
  description        = "Data analyst agent (Strands + AgentCore Code Interpreter + Memory)"
  role_arn           = aws_iam_role.runtime.arn

  agent_runtime_artifact {
    code_configuration {
      entry_point = ["main.py"]
      runtime     = "PYTHON_3_12"
      code {
        s3 {
          bucket = aws_s3_object.runtime_code.bucket
          prefix = aws_s3_object.runtime_code.key
        }
      }
    }
  }

  # Public mode: only our own code runs here. Model-written code runs in the VPC-isolated sandbox.
  network_configuration {
    network_mode = "PUBLIC"
  }

  authorizer_configuration {
    custom_jwt_authorizer {
      discovery_url   = "https://cognito-idp.${var.region}.amazonaws.com/${aws_cognito_user_pool.users.id}/.well-known/openid-configuration"
      allowed_clients = [aws_cognito_user_pool_client.web.id]
    }
  }

  request_header_configuration {
    request_header_allowlist = ["Authorization"]
  }

  # Idle microVM memory is billed; stop quickly and let AgentCore Memory restore the conversation.
  lifecycle_configuration = [{
    idle_runtime_session_timeout = var.runtime_idle_timeout_seconds
    max_lifetime                 = 3600
  }]

  environment_variables = {
    ANALYST_BUCKET              = aws_s3_bucket.data.bucket
    ANALYST_CODE_INTERPRETER_ID = aws_bedrockagentcore_code_interpreter.sandbox.code_interpreter_id
    ANALYST_MEMORY_ID           = aws_bedrockagentcore_memory.agent.id
    ANALYST_MODEL_ID            = var.model_id
    LOG_LEVEL                   = "INFO"
  }

  depends_on = [aws_iam_role_policy.runtime]
}

# The service creates this group with infinite retention, possibly during runtime creation itself
# (build-logs-* streams), so a plain aws_cloudwatch_log_group could race it and fail with "already
# exists". Instead: create it if missing, then always enforce retention. Safe in either order.
resource "terraform_data" "runtime_log_retention" {
  triggers_replace = [aws_bedrockagentcore_agent_runtime.agent.agent_runtime_id]

  provisioner "local-exec" {
    command = <<-EOT
      set -e
      group="/aws/bedrock-agentcore/runtimes/${aws_bedrockagentcore_agent_runtime.agent.agent_runtime_id}-DEFAULT"
      aws logs create-log-group --region ${var.region} --log-group-name "$group" 2>/dev/null || true
      aws logs put-retention-policy --region ${var.region} --log-group-name "$group" --retention-in-days 7
    EOT
  }
}
