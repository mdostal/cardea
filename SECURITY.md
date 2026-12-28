# Security policy

## Report a vulnerability

If you find a security fault in Cardea, please report it privately and do not open a public issue, pull request or discussion about it.

1. On the repository's GitHub page, open the **Security** tab and choose **Report a vulnerability**. Only the maintainers can read what you send there.
2. Say what is affected, how to reproduce it, and what someone could do with it. Leave out any real secrets, keys, phone numbers or personal data; invented examples are enough.

If the **Report a vulnerability** button is missing, open a public issue that says only that you have a security report and how to reach you, with no details of the fault. A maintainer will set up a private channel.

You should hear back within a week. Once a fix is released, the release notes credit you unless you ask not to be named.

## Supported versions

Fixes go into the newest release. Update by pasting the install line again (see [`README.md`](README.md#install-in-five-minutes)); older releases do not get fixes.

## What counts

Anything that lets someone outside reach what they should not: the operator API or MCP on the public listener, a caller changing the receptionist's rules, one receptionist reading another's memory or knowledge, a saved key being read back, or an approval being skipped. [`README.md`](README.md#security-notes) lists the protections Cardea is meant to give.
