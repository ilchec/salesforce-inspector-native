# Security policy

## Use at your own risk

This tool is provided as is, with no warranty and no support guarantee (see the [MIT license](LICENSE)). Salesforce Inspector Native runs inside your org with the permissions of the user who opens it. It can change schema, field-level security and permission assignments. Try it in a sandbox or
Developer Edition org first, and review what each tool will do before you save or apply changes in
production.

## Reporting a vulnerability

Please don't open a public issue. Use GitHub's
[private vulnerability reporting](https://github.com/ilchec/salesforce-inspector-native/security/advisories/new)
instead, and include:

- the tool and the steps that show the problem
- what an attacker could do with it (for example, see or change data they shouldn't)
- the org type you tested in

Don't include session IDs, record data or anything else sensitive from a real org.

This is a one-person, spare-time project, so there's no promised response time. Reports are
read and fixed as time allows. Fixes are released as a new version and noted in
[CHANGELOG.md](CHANGELOG.md).

## Supported versions

Only the latest version on `main` gets fixes, when there are any.
