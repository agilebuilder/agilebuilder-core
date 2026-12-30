# Core1 Current CLI Reference

Last updated: 2026-12-30

This document describes the current implemented behavior of `core1`.
It is intentionally scoped to shipped CLI behavior, not future PRD items.

## Before running a command

- Use `agilebuilder` if another program owns the `ag` alias. Local Git generation needs no account.
- To restore this device after it was revoked, run `agilebuilder login --reauthorize-device`. Sign in again as the original account. An API key or ordinary session refresh cannot restore the device. Online revocation does not erase already issued offline licenses.
- `agilebuilder logout` clears the local login and requests revocation of the current OAuth session. API keys and other devices stay active. Logout contacts only your original sign-in region. After switching regions or upgrading from an older login that has no saved region, sign in again before using cloud features. If the original region is unknown, logout clears local data and reports that remote revocation was skipped.
- For Cloud select `agilebuilder config set backend.profile china` or `agilebuilder config set backend.profile global`, then `agilebuilder login`. OAuth uses a temporary loopback port selected by the OS. Cloud writes require appropriate plan and space permissions.
- CLI generation requires a Git source. Check `agilebuilder config get template.allowHooksDefault` before generating. Review shell scripts at every stage. Workspace config can run `before_fetch`; repository config becomes available only after cloning. Other stages are `after_fetch`, `after_form`, `after_compile` and `after_write`.
- MCP access is per cloud resource. Read permission alone cannot run a template. Review which content can reach a third-party client before enabling it. MCP generation defaults to `allowHooks: false`.

## Resource Scope

Local workspace:

- `res list`
- `res search`
- `res get`
- `res add template`
- `res add doc`
- `res edit`
- `res remove`
- `create <local-template-resource-id>`

Cloud workspace:

- `res list`
- `res search`
- `res get`
- `res add template`
- `res add doc`
- `res edit`
- `res remove`
- `create <cloud-template-resource-id>`

Resource write commands use the current workspace by default. Pass `--space-id <id>` to target another workspace.

## Add Local Template

```powershell
ag space use local
ag res add template `
  --name node-cli `
  --git-url https://github.com/agilebuilder/template-node-typescript-cli.git `
  --branch main `
  --description "Node CLI" `
  --tags "case,basic" `
  --json
```

Options:

```text
--name <name>          required
--git-url <url>        required
--branch <branch>      optional, defaults to main
--subdir <path>        optional
--parent-id <id>       optional, cloud only
--space-id <id>        optional, defaults to current workspace
--description <text>   optional
--tags <tags>          optional, comma-separated
--json                 optional
```

## Add Local Doc

```powershell
ag space use local
ag res add doc `
  --name local-guide `
  --file .\README.md `
  --format markdown `
  --description "Local guide" `
  --tags "docs,local" `
  --json
```

Options:

```text
--name <name>          required
--file <path>          optional
--content <text>       optional
--uri <uri>            optional, defaults to local-doc://<name>
--format <format>      optional, markdown or text; defaults to markdown
--parent-id <id>       optional, cloud only
--space-id <id>        optional, defaults to current workspace
--description <text>   optional
--tags <tags>          optional, comma-separated
--json                 optional
```

`--file` or `--content` is required.

## Edit Local Resource

```powershell
ag space use local
ag res edit <resource-id> --name new-name --description "Updated" --json
ag res edit <resource-id> --space-id <space-id> --parent-id <folder-node-id> --json
```

Template resource fields:

```text
--name
--description
--tags
--git-url
--branch
--subdir
```

Doc resource fields:

```text
--name
--description
--tags
--uri
--file
--content
--format
```

Validation:

- At least one field is required.
- `--file` and `--content` cannot be used together.
- Template fields cannot be used on doc resources.
- Doc fields cannot be used on template resources.
- `--parent-id` is cloud-only.

## Remove Resource

```powershell
ag res remove <resource-id> --yes --json
ag res remove <resource-id> --space-id <space-id> --yes --json
```

## Create Project

Direct Git URL:

```powershell
ag create --git-url https://github.com/org/template.git --target .\app --json
```

Local template resource:

```powershell
ag space use local
ag create <local-template-resource-id> --target .\app --json
```

Cloud template resource:

```powershell
ag space use <space-id>
ag create <cloud-template-resource-id> --target .\app --json
```

Useful create options:

```text
--git-url <url>
--branch <branch>
--subdir <path>
--target <dir>
--var <key=value>
--vars <path>
--interactive
--overwrite
--keep-git
--allow-hooks
--json
```

If no AgileBuilder config file is found in the template root, `create` returns a warning and continues with the default config.
For cloud template resources, `template.definition.configSource=workspace` uses the workspace Variables/Hooks definition returned by the backend; `template_files` reads Variables/Hooks from the template root config file.

## Known Limits

- `--parent-id` is cloud-only because local resources do not have a directory tree.
- Cloud resource writes require the matching client write APIs on the backend.
- Resource add/edit uses flags only; JSON input files are not supported.
- Use `res list`, `res search`, and `res get` to browse resources.
