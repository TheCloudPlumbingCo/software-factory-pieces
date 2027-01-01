#!/usr/bin/env bash
# Makes the folder the agent works in, at the root of a client's workspace repo (the current folder):
#   AGENTS.md        the client's guide for the workspace, then remote-rules.md
#   repos/<repo>/    every repo in workspaces/<id>/workspace.json, the only list of repos
#   .agents/skills/  the factory's skills, and the client's when it has a skills-lock.json
#   .claude/skills/  links to all of them and to the skills of each repo; Claude Code reads only this folder at start
#
#   env: WORKSPACE   workspace id from the broker
#        READ_TOKEN  short-lived token from the broker (contents: read on the listed repos)
#        CLONE_BASE  optional; tests point it at local repos
set -euo pipefail
shopt -s nullglob
factory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fail() { echo "::error::$1"; exit 1; }

ws="${WORKSPACE:-}"
[[ "$ws" =~ ^[a-z0-9][a-z0-9-]*$ ]] || fail "That is not a valid workspace id. Use lowercase letters, digits and dashes."
map="workspaces/$ws/workspace.json"
[ -f "$map" ] || fail "There is no workspace '$ws'."
jq -e '(.repos | type == "array" and length > 0) and all(.repos[]; type == "string" and test("^[A-Za-z0-9_-][A-Za-z0-9._-]*/[A-Za-z0-9_-][A-Za-z0-9._-]*$"))' "$map" >/dev/null \
  || fail "$map needs a 'repos' list of owner/name values."
# Two repos with one name would use one folder.
[ "$(jq '.repos | map(split("/")[1] | ascii_downcase) | length == (unique | length)' "$map")" = true ] \
  || fail "$map lists two repos with the same name."
# Say so, because the run would otherwise ignore the client's file.
[ ! -e "workspaces/$ws/flow.yml" ] || fail "workspaces/$ws/flow.yml is not supported yet. Remove it to use the default flow."
[ ! -e repos ] || fail "The workspace repo has a 'repos' folder. The run needs that name."

install_skills() {
  DISABLE_TELEMETRY=1 npx --yes skills@1.13.1 install --frozen-lockfile --agent universal </dev/null
}

# The client's skills first, so a skill with the name of a factory skill is found and refused.
if [ -f skills-lock.json ]; then
  install_skills || fail "Could not install the skills in the client's skills-lock.json."
fi
build=$(mktemp -d)
cp "$factory/skills-lock.json" "$build/"
(cd "$build" && install_skills) || fail "Could not install the factory's skills."
mkdir -p .agents/skills .claude/skills
for dir in "$build"/.agents/skills/*/; do
  name=$(basename "$dir")
  for taken in ".agents/skills/$name" ".claude/skills/$name"; do
    [ ! -e "$taken" ] && [ ! -L "$taken" ] || fail "The skill name '$name' belongs to the factory. Rename or remove $taken."
  done
  cp -R "${dir%/}" ".agents/skills/$name"
done
[ -e .agents/skills/rpi/SKILL.md ] || fail "The factory's skills do not include rpi."

auth=()
if [ -n "${READ_TOKEN:-}" ]; then
  basic=$(printf 'x-access-token:%s' "$READ_TOKEN" | base64 | tr -d '\n')
  echo "::add-mask::$basic"
  auth=(-c "http.https://github.com/.extraheader=AUTHORIZATION: basic $basic")
fi
mkdir repos
while read -r repo; do
  dir="repos/${repo#*/}"
  # `-c` before `clone` is for this command only. The token is not saved in the clone.
  GIT_TERMINAL_PROMPT=0 git ${auth[@]+"${auth[@]}"} clone --quiet --depth 1 "${CLONE_BASE:-https://github.com}/$repo.git" "$dir" \
    || fail "Could not clone $repo. Check that the GitHub App can read it."
  # A detached HEAD holds the commit itself, so the agent can read it without git.
  git -C "$dir" checkout --quiet --detach
  echo "$repo $(git -C "$dir" rev-parse HEAD)"
done < <(jq -r '.repos[]' "$map")

# <repo>--<skill>, so two repos can have a skill with the same name.
link() { [ -e ".claude/skills/$2" ] || ln -s "../../$1" ".claude/skills/$2"; }
for file in .agents/skills/*/SKILL.md; do
  dir="${file%/SKILL.md}"
  link "$dir" "${dir##*/}"
done
for file in repos/*/.claude/skills/*/SKILL.md repos/*/.agents/skills/*/SKILL.md; do
  dir="${file%/SKILL.md}"
  repo="${dir#repos/}"
  link "$dir" "${repo%%/*}--${dir##*/}"
done

# The repo's own AGENTS.md is for people who edit the workspace repo. The run replaces it.
guide="workspaces/$ws/AGENTS.md"
rm -f AGENTS.md
{ [ ! -f "$guide" ] || { cat "$guide"; echo; }; cat "$factory/remote-rules.md"; } > AGENTS.md

for file in .claude/skills/*/SKILL.md; do echo "skill: $(basename "$(dirname "$file")")"; done
