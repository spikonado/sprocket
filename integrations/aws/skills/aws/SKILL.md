---
name: aws
description: Manage AWS infrastructure, configure CLI profiles or SSO, deploy services, investigate CloudWatch failures, or check AWS documentation and regional availability.
---

# AWS

Use the AWS CLI for account operations, deployments, logs, and file transfers. Use the AWS Knowledge MCP for current documentation, API guidance, recommendations, and regional availability. Knowledge MCP is public and does not authenticate to or inspect the user's AWS account. Discover its tools before use. An MCP wrapper around AWS CLI commands adds no service coverage here.

## Establish the target

1. Check `aws --version` and `aws configure list-profiles`. If missing, confirm installation with the user and follow the [official AWS CLI v2 instructions](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) for the machine's OS.
2. Resolve the intended profile, account, region, and environment from the repository and user. Verify the identity with `aws sts get-caller-identity --profile PROFILE --region REGION --output json --no-cli-pager`. Omit `--profile` only when the intended credential source is the default chain, such as an attached role. A default profile alone is not approval to deploy to its account.
3. Use the selected profile and region explicitly on subsequent commands. Keep temporary credential environment changes local to the command. Global services such as IAM still require confirming the account.

For expired IAM Identity Center credentials, have the user complete `aws sso login --profile PROFILE`. For a new SSO profile, use `aws configure sso --profile PROFILE` with the user's organization details. Reuse approved short-lived credentials or roles for automation. Keep access keys, session tokens, and credential files out of tool output and the repository.

## Operate and verify

- Inspect existing CloudFormation, CDK, Terraform, SAM, or deployment scripts first. Use that path rather than creating parallel resources with ad hoc CLI calls.
- Before writes, state the account ID, role, region, affected resources, and change. Get confirmation for production changes, deletion, IAM changes, public exposure, or billable provisioning. State cost uncertainty when an estimate is unavailable.
- Use Knowledge MCP to check current service behavior and regional support. Use `aws SERVICE OPERATION help` to confirm flags. Prefer structured JSON output and bounded queries; retain pagination when completeness matters.
- For incidents, scope CloudWatch logs and metrics to the affected service and time window. Inspect deployment events, resource state, and relevant request IDs before changing configuration.
- Preview infrastructure changes with the repository's plan or change-set workflow. A CloudFormation change set describes changes but does not execute them; applying it needs the same approval as other writes.
- After a write, use service waiters or status reads until the operation finishes, then verify resource health. For deployments, check the new version and endpoint. Report resource IDs or ARNs and region, not merely that the command was accepted.

If Knowledge MCP is unavailable, fetch the relevant official AWS docs directly. A documentation connection says nothing about CLI credentials or account access. Treat access-denied errors as a scope or permission problem to investigate, not a reason to grant administrator access.
