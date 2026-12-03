---
name: managing-google-cloud
description: Use when deploying, configuring, or troubleshooting Google Cloud resources, including projects, IAM, logs, and costs.
---

Use the gcloud CLI and the project's existing deployment and infrastructure configuration. Consult `gcloud <command> --help` or the current Google Cloud documentation for unfamiliar commands.

1. Run `gcloud config list` to check the active account, project, and location. Confirm the target project and region with the user if unclear. Pass `--project` and location flags where supported rather than changing the machine's default configuration.
2. If sign-in is needed, guide the user through `gcloud init` or `gcloud auth login`. See https://docs.cloud.google.com/sdk/docs/initialize. CLI credentials and Application Default Credentials are separate; configure ADC only if the task requires it. Do not request credential values in chat.
3. Inspect existing resources and deployment configuration before changes. Prefer the project's infrastructure-as-code workflow over ad hoc changes. Check likely charges and explain material costs before creating resources.
4. Ask before destructive actions or production changes the user has not explicitly requested. Apply the requested change, then verify resource state and relevant logs. Report the project, region, and outcome.
