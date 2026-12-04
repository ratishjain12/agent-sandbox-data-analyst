output "data_bucket" {
  value = aws_s3_bucket.data.bucket
}

output "runtime_arn" {
  value = aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn
}

output "cognito_user_pool_id" {
  value = aws_cognito_user_pool.users.id
}

output "cognito_client_id" {
  value = aws_cognito_user_pool_client.web.id
}

output "web_access_key_id" {
  value = aws_iam_access_key.web.id
}

output "web_secret_access_key" {
  value     = aws_iam_access_key.web.secret
  sensitive = true
}

output "memory_id" {
  value = aws_bedrockagentcore_memory.agent.id
}

output "code_interpreter_id" {
  value = aws_bedrockagentcore_code_interpreter.sandbox.code_interpreter_id
}

output "cognito_domain" {
  value = "${aws_cognito_user_pool_domain.users.domain}.auth.${var.region}.amazoncognito.com"
}

output "region" {
  value = var.region
}

output "demo_user_sub" {
  value = local.demo_sub
}
