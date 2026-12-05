# Security Policy

## Supported Versions

We support the latest release of `@jwcarman/a2ui-surface-schema` and ship security fixes in a new release.

| Version | Supported |
| ------- | --------- |
| Latest  | Yes       |
| Older   | No        |

## What Counts

This library reads surfaces that an agent wrote, and a host relies on the schemas it derives to check the data model
going out and the actions coming back. So its security issues include more than crashes. For example:
- A surface that derives a schema looser than the surface, so that data the renderer would show wrongly, or an action
  the surface can't send, passes the check
- A schema that disagrees with how the renderer reads the surface (a path, a template, a check or an expression)
- A surface, catalog or sidecar that hangs or crashes the host (ReDoS, deep nesting, exponential templates)
- A key in a surface or catalog that pollutes a prototype or reaches an inherited property

The [problems guide](https://jwcarman.github.io/a2ui-surface-schema/guides/problems/) says what the library reports
instead of throwing, and the [end-to-end guide](https://jwcarman.github.io/a2ui-surface-schema/guides/end-to-end/)
what it leaves to the host.

## Reporting a Vulnerability

**Please DO NOT report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Instead, please report via:
- **GitHub Security Advisories**: https://github.com/jwcarman/a2ui-surface-schema/security/advisories/new (preferred)
- **Direct contact**: @jwcarman on GitHub

Include the following information:
- Detailed description of the vulnerability
- Steps to reproduce it (a catalog and surface are ideal)
- Potential impact
- Any known workarounds or mitigations
- Whether the vulnerability is publicly known
- Affected versions (if known)

## Our Response Process

1. **Acknowledgment**: We will acknowledge receipt of your report within **3 business days**
2. **Investigation**: We will investigate and validate the issue
3. **Fix Development**: We aim to release a fix within **7-14 business days** for critical issues
4. **Disclosure**: We will work with you to determine an appropriate disclosure timeline
5. **Credit**: We will publicly acknowledge reporters (if desired) in security advisories

## Security Commitments

- Handle all reports confidentially
- Keep you informed throughout the process
- Publish security advisories with CVSS scoring when appropriate
- Issue patches or provide mitigation guidance
- Credit researchers in advisories (upon request)
