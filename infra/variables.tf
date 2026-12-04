variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "aws_profile" {
  description = "AWS CLI profile to deploy with; pinned so a stray AWS_PROFILE can't target another account."
  type        = string
  default     = "default"
}

variable "project" {
  type    = string
  default = "strands-analyst"
}

variable "sandbox_az_ids" {
  description = "AZ IDs (not names) for sandbox subnets; must be AgentCore-supported (ap-south-1: aps1-az1/2/3)."
  type        = list(string)
  default     = ["aps1-az1", "aps1-az2"]
}

variable "web_origins" {
  description = "Origins of the web app (your Worker URL and local dev), used for S3 upload CORS and sign-in redirects. Set in terraform.tfvars."
  type        = list(string)
}

variable "demo_email" {
  description = "Login for an optional public demo account (restricted, wiped nightly). null = no demo account."
  type        = string
  default     = null
}

variable "demo_password" {
  description = "The demo account's password. It's published (e.g. in the README), so use one used nowhere else."
  type        = string
  default     = null
}

variable "model_id" {
  type    = string
  default = "zai.glm-5"
}

variable "runtime_idle_timeout_seconds" {
  description = "Stop an idle runtime microVM after this long (idle memory is billed)."
  type        = number
  default     = 300
}

variable "memory_event_expiry_days" {
  description = "How long raw conversation events (short-term memory) are kept."
  type        = number
  default     = 30
}

variable "presign_principal_arns" {
  description = "Extra principals (besides the runtime role) whose presigned URLs the sandbox may download, e.g. your IAM user to run the agent locally."
  type        = list(string)
  default     = []
}
