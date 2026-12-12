# Security policy

## Reporting a vulnerability

Please do not report a security problem in a public issue, pull request or discussion.
Report it privately with GitHub's private vulnerability reporting:
[open a report](https://github.com/ratel-ai/ratel/security/advisories/new). Only the maintainers
see it. Put the package and version, what the problem is, and how to reproduce it; a proof of
concept helps.

What to expect:

- an acknowledgement within 3 business days;
- a first assessment, and where a fix will land, within 10 business days;
- a fix released as a patch of every supported version line below, with credit in the advisory
  unless you ask otherwise.

Please give us a reasonable time to ship the fix before you talk about the problem publicly.

## Supported versions

| Package | Supported |
|---|---|
| Ratel Platform (`web`, the `ratelai/ratel` image) | The newest minor release (`X.Y`), and `main` |

Fixes, security fixes included, ship as a patch of the newest minor release (for example `0.14.1`
when `0.14` is the newest). An older minor gets no patch: upgrade to the newest release to get the
fix. Migrations only add to the schema, so the upgrade keeps your data ("On a server" in
[docs/self-hosting/install.md](docs/self-hosting/install.md#on-a-server)).
A release is supported from the day it ships until the next minor release ships. This promise
stays the same until 1.0.0; 1.0.0 will state its own.

A self-hosted install sends nothing to Ratel: no usage ping, no install count and no error reports.

The SDK packages (`ratel-ai-core`, `@ratel-ai/sdk`, `ratel-ai`, the telemetry packages, the
framework adapters and the rankers plugin) live in
[ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk). Report a vulnerability in them
there; its `SECURITY.md` lists the supported versions.

## Scope

In scope: the platform at `web`, the packages in this repository, and the repository's
build tooling. A self-hosted platform is operated by whoever deploys it: putting the console behind
authentication or binding it to localhost is the operator's job (see "On a server" in
[docs/self-hosting/install.md](docs/self-hosting/install.md#on-a-server)).

Out of scope: the hosted Ratel service and its private modules, which have their own
reporting channel.
