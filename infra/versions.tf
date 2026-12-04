terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.49"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.8"
    }
  }

  # State lives in a versioned, encrypted S3 bucket created by infra/bootstrap, with S3-native
  # locking (no DynamoDB). The account-specific bucket name comes from backend.hcl (gitignored):
  #   terraform init -backend-config=backend.hcl
  backend "s3" {
    key          = "strands-analyst/terraform.tfstate"
    region       = "ap-south-1"
    profile      = "default"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region  = var.region
  profile = var.aws_profile

  default_tags {
    tags = {
      Project   = var.project
      ManagedBy = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}
