#!/bin/sh
# A `gh` or a `glab`, by its name: the request is in a file, and the repos of the site are the folder `up.git`.
root=$(dirname "$0")/..
file=$root/request
if [ "$(basename "$0")" = gh ]; then
  site=github.com at=https://github.com/me/app/pull/7
else
  site=gitlab.com at=https://gitlab.com/me/app/-/merge_requests/7
fi
echo "$(basename "$0") $*" >> "$root/host"
case "$1 $2" in
  auth*) ;;
  'repo create')
    [ -e "$root/refuse" ] && { echo 'name already exists' >&2; exit 1; }
    git init -q --bare -b main "$root/up.git"
    git remote add origin "git@$site:me/$3.git" ;;
  *' create') echo open > "$file"; echo "$at" ;;
  *' view')
    [ -e "$file" ] || exit 1
    case "$site $(cat "$file")" in
      'github.com open') echo "{\"url\":\"$at\",\"state\":\"OPEN\"}" ;;
      'github.com merged') echo "{\"url\":\"$at\",\"state\":\"MERGED\"}" ;;
      'gitlab.com open') echo "{\"web_url\":\"$at\",\"state\":\"opened\"}" ;;
      *' closed') echo "{\"url\":\"$at\",\"web_url\":\"$at\",\"state\":\"closed\"}" ;;
      *) echo "{\"web_url\":\"$at\",\"state\":\"merged\"}" ;;
    esac ;;
  *' merge')
    branch=$(git -C "$root/up.git" for-each-ref '--format=%(refname:short)' refs/heads/feat)
    git -C "$root/up.git" update-ref refs/heads/main "$branch"
    echo merged > "$file" ;;
esac
