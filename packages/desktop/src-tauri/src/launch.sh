s=${SHELL:-/bin/sh}; exec 3<&0 </dev/null; case ${s##*/} in zsh|bash) exec "$s" -lic 'exec "$0" "$@" <&3 3<&-' "$@";; *) exec "$@" <&3 3<&-;; esac
