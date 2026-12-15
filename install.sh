#!/usr/bin/env bash
set -euo pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
units=~/.config/systemd/user

link() {
    if [[ -e $2 && ! -L $2 ]]; then
        echo "Not a link, left alone: $2" >&2
        return 1
    fi
    mkdir -p -- "$(dirname -- "$2")"
    ln -sfn -- "$1" "$2"
    echo "$2 -> $1"
}

link "$repo/hw" ~/.local/bin/hw
for unit in "$repo"/systemd/*; do
    link "$unit" "$units/$(basename -- "$unit")"
done
systemctl --user daemon-reload 2>/dev/null || echo 'Skipped systemd reload: no user manager.'
