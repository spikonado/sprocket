---
name: azure
description: Manage Microsoft Azure resources, configure tenant or subscription access, deploy Bicep or Azure services, or query Azure MCP service data, pricing, and operational guidance.
---

# Microsoft Azure

Use `az` for deployments, resource management, scripting, and local file operations. Use Azure MCP for service-specific data tools, Kusto queries, pricing, and best-practice guidance. Discover its tools and schemas before choosing one. MCP offers service guidance and data-plane operations beyond a CLI wrapper; the CLI covers deployment and management operations outside MCP's tool catalog.

## Establish the target

1. Check `az version`, `az cloud show --output json`, and `az account show --output json`. If the CLI is missing, confirm installation with the user and follow the [official installation instructions](https://learn.microsoft.com/cli/azure/install-azure-cli) for the machine's OS.
2. Resolve the intended cloud, tenant, subscription ID, resource group, location, and environment from the repository and user. Use `az account list --output json` when selecting among accounts. An active subscription alone is not approval to deploy there.
3. Prefer `--subscription SUBSCRIPTION_ID` on commands and explicit subscription, tenant, and resource identifiers in MCP calls rather than changing shared CLI defaults.

If signed out, have the user complete `az login --tenant TENANT_ID`; use its device-code flow when the machine cannot open the user's browser. Reuse approved managed identity or workload identity for automation rather than creating client secrets. Keep credentials and tokens out of tool output and project files.

### MCP authentication and runtime

The local Azure MCP runs through `npx` and requires Node.js 22+ and the platform's .NET native dependencies, including ICU on Linux. It can use Azure CLI credentials but also supports other credential sources. Confirm that its effective tenant and identity match the intended target, especially when Azure environment credentials are present. Restart the MCP connection after changing its credential environment. See Microsoft's [authentication guide](https://github.com/microsoft/mcp/blob/main/docs/Authentication.md).

The bundled server targets public Azure by default. For a sovereign cloud, configure a separate local MCP connection with the appropriate `--cloud` option and ensure the CLI targets the same cloud. Confirm the target before changing shared cloud configuration.

## Operate and verify

- Inspect existing Terraform, Bicep, ARM templates, Azure Developer CLI configuration, or deployment scripts first. Use that path rather than creating parallel infrastructure.
- Before writes, state the tenant, subscription, resource group, location, and change. Get confirmation for production changes, deletion, role assignments, public exposure, or billable provisioning. Pricing tools provide estimates, not a guarantee of the bill.
- Preview Bicep or ARM changes with the appropriate `az deployment ... what-if` command before deployment. Review replacements, deletions, and role changes. Use `az GROUP COMMAND --help` for unfamiliar flags.
- For incidents, scope Azure Monitor, Log Analytics, and Kusto queries to the affected resources and time window. Bound result sizes and correlate errors with deployment or activity-log events.
- After a write, read back the operation and resource provisioning state until terminal, then verify health and the deployed endpoint. Report resource IDs, subscription, and remaining failures; an accepted request alone is not successful deployment.

Treat authorization failures as a scope or permission issue to investigate. Ask for the narrow role needed at the intended scope rather than granting broad subscription access. Consult the [Azure MCP reference](https://github.com/microsoft/mcp/tree/main/servers/Azure.Mcp.Server) when a service needs a dedicated credential or has tool-specific limitations.
