#!/bin/sh
# A `claude` that does what the folder `moves` says for each turn of its role, and keeps in `asked` what it was asked.
case "$1" in mcp | --version) exit 0 ;; esac
root=$(dirname "$0")/..
system= session=s-$$ last=
for a in "$@"; do
  case "$last" in
    --system-prompt) system=$a ;;
    --resume) session=$a ;;
  esac
  last=$a
done
result() { printf '{"session_id":"%s","type":"result","subtype":"success","is_error":false,"result":""}\n' "$session"; }
# what is said is ready in the files of the move
say() { sed "s|@SESSION@|$session|; s|@CWD@|$PWD|" "$1"; }
while read -r line; do
  case "$line" in *control_request*) result; exit 0 ;; esac
  # the reviewers work together: each ends after the one before
  pause=0
  case "$system" in
    *'what was agreed: with all'*) role=whole-spec ;;
    *'how the parts fit'*) role=whole-code pause=0.1 ;;
    *'what was agreed: does'*) role=review-spec ;;
    *'is the code:'*) role=review-code pause=0.1 ;;
    ?*) role=review-tests pause=0.2 ;;
    *) case "$line" in
      *'Write the acceptance tests of this work unit'* | *'The test you wrote pass'* | *'The tests you wrote pass'*) role=tests ;;
      *) role=code ;;
    esac ;;
  esac
  n=$(($(cat "$root/asked/$role" 2>/dev/null || echo 0) + 1))
  printf '%s\n' "$line" > "$root/asked/$role-$n.text"
  for a in "$@"; do printf '%s\0' "$a"; done > "$root/asked/$role-$n.args"
  printf '%s' "$PWD" > "$root/asked/$role-$n.cwd"
  echo "$n" > "$root/asked/$role"
  echo "$role" >> "$root/asked/roles"
  while [ "$n" -gt 0 ] && [ ! -d "$root/moves/$role/$n" ]; do n=$((n - 1)); done
  move=$root/moves/$role/$n
  sleep "$pause"
  say "$move/begin"
  if [ -e "$move/wait" ]; then
    read -r line && result
    exit 0
  fi
  [ -d "$move/files" ] && cp -R "$move/files/." .
  say "$move/end"
done
