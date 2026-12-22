# Azure CLI installation

Sprocket checks each official archive's pinned size and SHA256 before extracting it into its data directory. Removing the integration leaves the user's Azure configuration and other Azure CLI installations alone.

| Platform                  | Managed CLI support                                                 |
| ------------------------- | ------------------------------------------------------------------- |
| Windows x64               | Official ZIP package, currently an upstream preview.                |
| Windows ARM64             | No native ZIP is published. Sprocket does not assume x64 emulation. |
| Linux x64/ARM64           | Official tarball with a private, uv-managed Python 3.14 runtime.    |
| macOS Intel/Apple silicon | Official tarball with a private, uv-managed Python 3.14 runtime.    |

The private runtime stays in `tools/azure-python` across CLI updates and removals. It does not change Sprocket's default Python 3.12 or the user's Python. The CLI installer does not use MSI, Homebrew, `sudo`, or global Python packages. The Unix tarballs contain native extensions, so they still need a compatible OS and system libraries.

Update the pin with `bun integrations/azure/update-release.mjs [version]`. Verify it without changing files with `bun integrations/azure/update-release.mjs --check`.

Sign-in passes `--allow-no-subscriptions`, since `az login` otherwise fails for accounts without an Azure subscription. Those accounts can still run tenant-level commands such as `az ad`, and `az account list --refresh` picks up a subscription added later.

Sources:

- [Azure CLI releases](https://github.com/Azure/azure-cli/releases), including the Linux and macOS tarball launchers at `libexec/bin/az`.
- [Microsoft's Windows ZIP installation instructions](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli-windows#zip-package).
- [Homebrew's Azure CLI cask and its Python dependency](https://github.com/Homebrew/homebrew-cask/blob/master/Casks/a/azure-cli.rb).
