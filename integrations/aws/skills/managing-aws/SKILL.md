---
name: managing-aws
description: Use when deploying, configuring, or troubleshooting AWS resources, including account, IAM, logs, and costs.
---

Use the AWS CLI and the project's existing deployment and infrastructure configuration. Consult `aws <service> <command> help` or the current AWS documentation for unfamiliar commands.

1. Run `aws sts get-caller-identity` and check the region with `aws configure get region`. Confirm the account and region with the user if the target is unclear. Use explicit `--profile` and `--region` where appropriate; environment variables can override profile settings.
2. If credentials are unavailable or expired, guide the user through their organization's sign-in, such as `aws configure sso` and `aws sso login --profile <profile>`. See https://docs.aws.amazon.com/cli/latest/userguide/getting-started-quickstart.html. Do not request credential values in chat.
3. Inspect the existing resources and deployment configuration before changes. Prefer the project's infrastructure-as-code workflow over ad hoc changes. Check likely charges and explain material costs before creating resources.
4. Ask before destructive actions or production changes the user has not explicitly requested. Apply the requested change, then verify resource state and relevant logs. Report the account, region, and outcome.
