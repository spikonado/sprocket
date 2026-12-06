---
name: google-cloud
description: Deploy and manage Google Cloud resources, configure gcloud authentication, or investigate Cloud Logging, Monitoring, Trace, and Error Reporting.
---

# Google Cloud

Use `gcloud` for resource management, deployments, IAM, and local file transfers. Use the Google Cloud integration's Observability MCP for time series, alert policies, traces, error groups, and log queries. It adds API coverage beyond the stable CLI. Discover its tools before choosing one. Google's gcloud MCP only wraps CLI commands, so use the CLI directly instead.

## Establish the target

1. Check `gcloud version`, `gcloud auth list --filter=status:ACTIVE --format=json`, and `gcloud config list --format=json`. If the CLI is missing, follow the [official installation instructions](https://cloud.google.com/sdk/docs/install) for the machine's OS after confirming installation with the user.
2. Resolve the intended account, project ID, region, and environment from the project configuration and user. Verify the project with `gcloud projects describe PROJECT_ID --format=json`. An active default alone is not approval to deploy there.
3. Prefer `--account`, `--project`, and service-specific region or zone flags on each command instead of changing shared gcloud configuration. Include the project explicitly in MCP calls too.

If signed out, guide the user through `gcloud auth login`. Use an existing workload identity or approved service-account impersonation for automation rather than downloading service-account keys. Keep credentials and tokens out of tool output and project files.

### MCP authentication is separate

The local Observability server runs through `npx` and requires Node.js 20+ and Application Default Credentials (ADC). CLI login does not set up ADC. If needed, have the user run `gcloud auth application-default login`. ADC can represent a different identity from the active CLI account. Confirm its intended identity before accessing data.

If quota attribution is missing, confirm the billing/quota project before running `gcloud auth application-default set-quota-project PROJECT_ID`. Check which Observability APIs and IAM permissions are needed when a call fails. Obtain approval before enabling APIs or changing IAM; do not fix permission errors by granting broad roles. Restart the MCP connection after changing its credential environment.

## Operate and verify

- Inspect the repository's existing Terraform, deployment scripts, or service configuration first. Use its deployment path rather than creating parallel infrastructure.
- Before writes, state the account, project, location, resources, and intended change. Get confirmation for production changes, deletion, IAM changes, public exposure, billable provisioning, or enabling services. State cost uncertainty when an estimate is unavailable.
- For Cloud Run, Compute Engine, GKE, Storage, and BigQuery, consult `gcloud SERVICE --help` and the current service docs for unsupported or unfamiliar flags. Use structured output and bounded queries rather than dumping entire projects.
- For incidents, scope logs, metrics, error groups, and traces to the affected project, resource, and time window. Correlate errors with deployment revisions. Expand the window only when evidence calls for it.
- After a write, read back the resource or operation until its terminal status is known. For deployments, check the revision's health and endpoint. Report resource IDs, location, and remaining failures; command acceptance alone is not successful deployment.

Read the [Observability MCP authentication guide](https://github.com/googleapis/gcloud-mcp/tree/main/packages/observability-mcp#authentication) for ADC or quota failures. This Google-maintained server is a preview, not a supported Google Cloud product. For service-specific remote MCP beyond observability, consult Google's [supported products](https://docs.cloud.google.com/mcp/supported-products) and configure only the endpoint and permissions the task needs.
