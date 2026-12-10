#!/bin/bash
# Offline test of scripts/update-prod.sh --from local. Builds throwaway repos in
# a temp dir, never touches ~/Code/overwatch-prod. Run: bash scripts/update-prod.test.sh
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/updprod.XXXXXX")"
trap 'rm -rf "$T"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export OVERWATCH_TEST=1 OVERWATCH_PROD_DIR="$T/prod" OVERWATCH_LOCAL_REPO="$T/local" OVERWATCH_PROD_LOCK="$T/lock" OVERWATCH_RESTART_CMD=true
FAIL=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: want '$3' got '$2'"; FAIL=1; fi; }
commit() { # $1 message, $2 build exit code
  mkdir -p scripts
  printf '#!/bin/bash\nexit %s\n' "$2" > scripts/build-client.sh; chmod +x scripts/build-client.sh
  echo "$1" >> f.txt; git add -A; git commit -q -m "$1"
}
git init -q --bare "$T/origin.git"
git init -q -b main "$T/local"; ( cd "$T/local" && git remote add origin "$T/origin.git" && commit c1 0 && git push -q origin main )
git clone -q "$T/origin.git" "$T/prod"
head_of() { git -C "$1" rev-parse HEAD; }
run() { bash "$HERE/update-prod.sh" "$@" > "$T/out.txt" 2>&1; echo $?; }
local_head() { git -C "$T/local" rev-parse HEAD; }

( cd "$T/local" && commit c2 0 )
check "local deploy exit" "$(run --from local "$(local_head)")" 0
check "prod moved to local HEAD" "$(head_of "$T/prod")" "$(head_of "$T/local")"
C2=$(head_of "$T/local")

check "push-mode run while origin is behind: exit" "$(run)" 0
check "push-mode run does not step back" "$(head_of "$T/prod")" "$C2"
check "push-mode run says already contains" "$(grep -c 'already contains' "$T/out.txt")" 1

( cd "$T/local" && git push -q origin main )
check "run after the push: exit" "$(run)" 0
check "run after the push: prod unchanged" "$(head_of "$T/prod")" "$C2"
check "run after the push says already at" "$(grep -c 'already at' "$T/out.txt")" 1

mkdir -p "$T/prod/server/data"; echo '{"edited":"on prod"}' > "$T/prod/server/data/seasons.json"; echo 'orig' > "$T/prod/server/data/roster.json"
( cd "$T/prod" && git add -f server/data && git -c user.name=t -c user.email=t@t commit -q -m "track data" && git push -q origin HEAD:refs/heads/side )
echo '{"confirmed":"2026 S6"}' > "$T/prod/server/data/seasons.json"; echo 'new hero' > "$T/prod/server/data/roster.json"
( cd "$T/local" && git fetch -q "$T/prod" main && git merge -q --ff-only FETCH_HEAD && git push -q origin main ) 2>/dev/null
C2=$(head_of "$T/prod")
( cd "$T/local" && commit c3-bad-build 1 )
check "failing client build: exit" "$(run --from local "$(local_head)")" 1
check "failing client build rolls back" "$(head_of "$T/prod")" "$C2"
check "rollback keeps uncommitted seasons.json" "$(cat "$T/prod/server/data/seasons.json")" '{"confirmed":"2026 S6"}'
check "rollback keeps uncommitted roster.json" "$(cat "$T/prod/server/data/roster.json")" "new hero"
check "rollback logged" "$(grep -c 'rolling back' "$T/out.txt")" 1

check "bad flag refused" "$(run --from nowhere)" 2
check "missing sha refused" "$(run --from local)" 2
check "non-hex sha refused" "$(run --from local main)" 2
check "lock released" "$([ -d "$T/lock" ] && echo held || echo free)" free

# S1: local main moves past the SHA. The script refuses and prod stays.
( cd "$T/local" && commit c4 0 )
C3=$(local_head)
git -C "$T/local" reset -q --hard HEAD
( cd "$T/local" && commit c5 0 )
check "main moved past the sha: exit" "$(run --from local "$C3")" 1
check "main moved past the sha: prod stays" "$(head_of "$T/prod")" "$C2"
check "main moved past the sha: logged" "$(grep -c 'refusing' "$T/out.txt")" 1
check "unknown sha refused" "$(run --from local deadbeefdeadbeef)" 1
check "exact tip deploys" "$(run --from local "$(local_head)")" 0
check "exact tip: prod at tip" "$(head_of "$T/prod")" "$(local_head)"
C5=$(local_head)

# S2: the overrides count only when OVERWATCH_TEST=1. Without it the script
# uses the fixed prod path (absent here), so it must not touch the temp prod.
( cd "$T/local" && commit c6 0 )
out=$(env -u OVERWATCH_TEST HOME="$T/nohome" bash "$HERE/update-prod.sh" --from local "$(local_head)" 2>&1); rc=$?
check "overrides ignored without OVERWATCH_TEST: refuses" "$rc" 1
check "overrides ignored: temp prod untouched" "$(head_of "$T/prod")" "$C5"
check "overrides ignored: names the fixed path" "$(echo "$out" | grep -c 'prod checkout missing')" 1

# S2: the restart command runs as one quoted word, never split.
mkdir -p "$T/bin dir"
printf '#!/bin/bash\necho ran > "%s/restart-ran"\n' "$T" > "$T/bin dir/restart"; chmod +x "$T/bin dir/restart"
( cd "$T/local" && commit c7 0 )
OVERWATCH_RESTART_CMD="$T/bin dir/restart" run --from local "$(local_head)" > "$T/rc.txt"
check "restart command with a space runs as one word" "$(cat "$T/restart-ran" 2>/dev/null)" ran
# QA cf0d94a197: a data file with no local edit goes back with the code.
# Prod data files are clean here. The new commit changes roster.json and its build fails.
git -C "$T/prod" checkout -q -- server/data
OLD_ROSTER=$(cat "$T/prod/server/data/roster.json")
C7=$(head_of "$T/prod")
( cd "$T/local" && echo 'hero from bad commit' > server/data/roster.json && commit c8-data-bad-build 1 )
check "clean data file, failing build: exit" "$(run --from local "$(local_head)")" 1
check "clean data file, failing build: code rolled back" "$(head_of "$T/prod")" "$C7"
check "clean data file goes back with the code" "$(cat "$T/prod/server/data/roster.json")" "$OLD_ROSTER"
check "clean data file: prod tree is clean" "$(git -C "$T/prod" status --porcelain --untracked-files=no | wc -l | tr -d ' ')" 0
( cd "$T/local" && commit c9-good 0 )
check "deploy after the failed one: exit" "$(run --from local "$(local_head)")" 0
check "deploy after the failed one: prod at tip" "$(head_of "$T/prod")" "$(local_head)"
check "deploy after the failed one: no fast-forward error" "$(grep -c 'not a fast-forward' "$T/out.txt")" 0
exit $FAIL
