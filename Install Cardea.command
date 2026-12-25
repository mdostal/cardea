#!/usr/bin/env bash
# Launch the installer from the unpacked download, even when opened from another folder.
set -eu
cd -- "$(dirname -- "$0")"
export CARDEA_INSTALL_SOURCE="$PWD"
exec bash scripts/install --browser
