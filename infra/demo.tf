# Optional public demo account, posted in the README. The Worker restricts it (no uploads or deletes,
# a small shared message budget) and this nightly job wipes what visitors leave behind.

resource "aws_cognito_user" "demo" {
  count        = var.demo_email == null ? 0 : 1
  user_pool_id = aws_cognito_user_pool.users.id
  username     = var.demo_email
  password     = var.demo_password
  attributes = {
    email          = var.demo_email
    email_verified = "true"
  }
}

locals {
  demo_sub = var.demo_email == null ? "" : aws_cognito_user.demo[0].sub
}

data "archive_file" "demo_reset" {
  count       = var.demo_email == null ? 0 : 1
  type        = "zip"
  source_file = "${path.module}/demo_reset/handler.py"
  output_path = "${path.module}/../build/demo_reset.zip"
}

resource "aws_iam_role" "demo_reset" {
  count = var.demo_email == null ? 0 : 1
  name  = "${var.project}-demo-reset"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "demo_reset" {
  count = var.demo_email == null ? 0 : 1
  name  = "demo-user-only"
  role  = aws_iam_role.demo_reset[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Action    = "s3:ListBucket"
        Resource  = aws_s3_bucket.data.arn
        Condition = { StringLike = { "s3:prefix" = ["users/${local.demo_sub}/sessions/*"] } }
      },
      {
        Effect   = "Allow"
        Action   = "s3:DeleteObject"
        Resource = "${aws_s3_bucket.data.arn}/users/${local.demo_sub}/sessions/*"
      },
      {
        Effect   = "Allow"
        Action   = ["bedrock-agentcore:ListMemoryRecords", "bedrock-agentcore:DeleteMemoryRecord"]
        Resource = aws_bedrockagentcore_memory.agent.arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.demo_reset[0].arn}:*"
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "demo_reset" {
  count             = var.demo_email == null ? 0 : 1
  name              = "/aws/lambda/${var.project}-demo-reset"
  retention_in_days = 7
}

resource "aws_lambda_function" "demo_reset" {
  count            = var.demo_email == null ? 0 : 1
  function_name    = "${var.project}-demo-reset"
  role             = aws_iam_role.demo_reset[0].arn
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.demo_reset[0].output_path
  source_code_hash = data.archive_file.demo_reset[0].output_base64sha256
  timeout          = 60
  environment {
    variables = {
      BUCKET    = aws_s3_bucket.data.bucket
      MEMORY_ID = aws_bedrockagentcore_memory.agent.id
      DEMO_SUB  = local.demo_sub
    }
  }
  depends_on = [aws_cloudwatch_log_group.demo_reset]
}

resource "aws_cloudwatch_event_rule" "demo_reset" {
  count               = var.demo_email == null ? 0 : 1
  name                = "${var.project}-demo-reset"
  schedule_expression = "cron(0 0 * * ? *)" # daily at 00:00 UTC
}

resource "aws_cloudwatch_event_target" "demo_reset" {
  count = var.demo_email == null ? 0 : 1
  rule  = aws_cloudwatch_event_rule.demo_reset[0].name
  arn   = aws_lambda_function.demo_reset[0].arn
}

resource "aws_lambda_permission" "demo_reset" {
  count         = var.demo_email == null ? 0 : 1
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.demo_reset[0].function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.demo_reset[0].arn
}
