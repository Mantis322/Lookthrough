#!/usr/bin/env bash
# Saves payout evidence on the orphan branch `evidence`. Run from the repository root, with core and cli built.
set -euo pipefail

export GIT_AUTHOR_NAME='github-actions[bot]' GIT_COMMITTER_NAME='github-actions[bot]'
export GIT_AUTHOR_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

dir="$(mktemp -d)/evidence"
trap 'git worktree remove --force "$dir" 2>/dev/null || true' EXIT

# exit 2 means the branch does not exist; any other failure must not start a new history
found=0
git ls-remote --exit-code origin refs/heads/evidence >/dev/null || found=$?
case $found in
  0) git fetch --depth=1 origin refs/heads/evidence
     git worktree add --detach "$dir" FETCH_HEAD ;;
  2) git worktree add --orphan -b evidence "$dir" ;;
  *) exit "$found" ;;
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

git -C "$dir" add -- '*.json' README.md
if ! git -C "$dir" diff --cached --quiet; then
  git -C "$dir" commit --quiet -m "Archive payout evidence"
  git -C "$dir" push origin HEAD:refs/heads/evidence
fi
exit "$status"
