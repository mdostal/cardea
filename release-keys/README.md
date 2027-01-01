# Release keys

**This folder holds public keys only.** A public key can check a signature and cannot make one; nothing in
this folder is a secret, and no private key is ever committed here. `test/scripts/release-keys.test.ts` fails
the checks if a file here is anything other than an Ed25519 public key.

`cardea update` installs only a release signed by one of the Ed25519 public keys in this folder
(`*.pem`, SPKI). With no key here, every release is refused. See [docs/updates.md](../docs/updates.md).

Make a key pair with `node scripts/release-sign.mjs --new-key <private.pem> release-keys/<name>.pem`,
keep the private key out of the repository, and commit only the public key. A release that adds a new
public key lets the release after it be signed with that key.
