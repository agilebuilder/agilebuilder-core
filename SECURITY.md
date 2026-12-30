# Security Policy

## Supported Scope

Security issues affecting the published `agilebuilder` npm package and this repository's source code are in scope, especially:

- authentication and token handling
- local data storage
- CLI command execution
- MCP server exposure
- dependency vulnerabilities
- template generation behavior

## Reporting

Please avoid posting secrets, exploit details, or private environment data in public issues.

For non-sensitive bugs, use GitHub Issues:

- `https://github.com/agilebuilder/agilebuilder-core/issues`

For potential security issues:

1. Use GitHub private vulnerability reporting if the repository offers it.
2. Otherwise use the [support email](mailto:agilebuilder@proton.me) to request a private follow-up. Send only a way to reach you and the product name. Wait for a confirmed private channel before sharing details.

请勿把敏感问题发到公开 Issue。仓库如已启用私密报告，请使用该入口。否则请通过[支持邮箱](mailto:agilebuilder@proton.me)请求私下跟进，首次只提供产品名和联系方式，确认私密渠道后再分享脱敏细节。

## What To Include In A Confirmed Private Channel

- affected version
- impact summary
- reproduction steps
- proof of concept only if it can be shared safely
- any suggested remediation

## Sensitive Data Handling

Do not include:

- access tokens, refresh tokens, or API keys
- local auth or license cache contents
- private backend URLs or credentials
- device IDs, workspace IDs, or resource IDs unless redacted
- generated project contents that contain private business data
