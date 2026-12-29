#!/bin/sh
# An `ssh` that reaches no site: every repo of theirs is the folder `up.git`.
for last in "$@"; do :; done
echo "ssh $last" >> "$(dirname "$0")/../host"
case "$last" in
  git-receive-pack*) exec git receive-pack "$(dirname "$0")/../up.git" ;;
  git-upload-pack*) exec git upload-pack "$(dirname "$0")/../up.git" ;;
esac
exit 1
