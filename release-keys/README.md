# Release keys

`cardea update` installs only a release signed by one of the Ed25519 public keys in this folder
(`*.pem`, SPKI). With no key here, every release is refused. See [docs/updates.md](../docs/updates.md).

Make a key pair with `node scripts/release-sign.mjs --new-key <private.pem> release-keys/<name>.pem`,
keep the private key out of the repository, and commit only the public key. A release that adds a new
public key lets the release after it be signed with that key.
