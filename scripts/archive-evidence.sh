#!/usr/bin/env bash
# Saves payout evidence on the orphan branch `evidence`, from cron on a clone with push access.
# Needs core and cli already built; it never pulls or installs anything.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
echo "== $(date -u +%Y-%m-%dT%H:%M:%SZ) archive-evidence"

die() { echo "Error: $*" >&2; exit 1; }
command -v node >/dev/null || die "node is not on PATH (cron has a short PATH; set it in the crontab)"
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=12)?0:1)' ||
  die "node 22.12 or newer is needed, found $(node -v)"
[ -f packages/core/dist/index.js ] && [ -f packages/cli/dist/index.js ] ||
  die "not built: run npm ci && npm run build -w @lookthrough/core && npm run build -w @lookthrough/cli"

gitdir="$(git rev-parse --absolute-git-dir)"
if command -v flock >/dev/null; then
  exec 9>"$gitdir/archive-evidence.lock"
  flock -n 9 || die "another run is still working"
fi

export GIT_TERMINAL_PROMPT=0 # fail instead of waiting for a password nobody will type
export GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-Lookthrough archive}"
export GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-archive@lookthrough.invalid}"
export GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-$GIT_AUTHOR_NAME}"
export GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-$GIT_AUTHOR_EMAIL}"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
dir="$tmp/evidence"
mkdir "$dir"
# This clone's config holds the push credentials, so use it, but with a separate index and work tree:
# the checkout and local branches stay untouched, and a failed push leaves nothing behind.
evgit() { GIT_INDEX_FILE="$tmp/index" git -C "$dir" --git-dir="$gitdir" --work-tree="$dir" "$@"; }

# exit 2 means the branch does not exist; any other failure must not start a new history
found=0
git ls-remote --exit-code origin refs/heads/evidence >/dev/null || found=$?
parent=
case $found in
  0) git fetch --quiet origin refs/heads/evidence
     parent="$(git rev-parse FETCH_HEAD)"
     evgit read-tree "$parent"
     evgit checkout-index --all ;;
  2) ;;
  *) die "cannot reach origin (git exit $found)" ;;
esac

cat > "$dir/README.md" <<'TEXT'
Evidence files for Lookthrough payouts, one `<id>.json` per distribution, saved automatically from Stellar testnet because RPC keeps events for only about 7 days. To check a payout, download its file and run `npm run verify -- <id> --evidence <file>` on the main branch.
TEXT
echo '{"git":{"deploymentEnabled":false}}' > "$dir/vercel.json"

for file in deployments/evidence/*.json; do
  name="${file##*/}"
  [[ $name =~ ^[0-9]+\.json$ ]] || continue
  [ -e "$dir/$name" ] || cp "$file" "$dir/$name"
done

# keep what was saved even when some payout failed, then report the failure
status=0
node packages/cli/dist/index.js archive "$dir" || status=$?

evgit add --force -- '*.json' README.md
tree="$(evgit write-tree)"
if [ -z "$parent" ] || [ "$tree" != "$(git rev-parse "$parent^{tree}")" ]; then
  commit="$(git commit-tree "$tree" ${parent:+-p "$parent"} -m "Archive payout evidence")"
  git push origin "$commit:refs/heads/evidence"
fi
exit "$status"
