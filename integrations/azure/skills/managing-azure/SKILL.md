---
name: managing-azure
description: Use when deploying, configuring, or troubleshooting Microsoft Azure resources, including subscriptions, access, logs, and costs.
---

Use the Azure CLI and the project's existing deployment and infrastructure configuration. Consult `az <command> --help` or the current Microsoft documentation for unfamiliar commands.

1. Run `az account show` to check the active tenant and subscription. Confirm the target and region with the user if unclear. Use `--subscription` on resource commands where supported rather than changing the machine's default subscription.
2. If sign-in is needed, guide the user through `az login` or `az login --use-device-code`. See https://learn.microsoft.com/en-us/cli/azure/authenticate-azure-cli-interactively. Do not request credential values in chat.
3. Inspect existing resources and deployment configuration before changes. Prefer the project's infrastructure-as-code workflow over ad hoc changes. Check likely charges and explain material costs before creating resources.
4. Ask before destructive actions or production changes the user has not explicitly requested. Apply the requested change, then verify resource state and relevant logs. Report the subscription, region, and outcome.
