# Run by Termux for Sonic: bash -c <this file> sonic-setup PORT, with a one-time key on stdin.
# Makes Node.js, Git and Pi work, and reports each step to Sonic over loopback.
# Whatever already works is left alone, so it is safe to run again.
read -r key
exec 3<>"/dev/tcp/127.0.0.1/$1" || exit 1
trap '' PIPE # Sonic may close. Never let that interrupt a package upgrade.
say() { printf '%s\n' "$*" >&3; } 2>/dev/null
say "$key"
root=$HOME/.sonic log=$HOME/.sonic/setup.log pid=$HOME/.sonic/setup.pid
mkdir -p "$root"
# An earlier run may still be going. Follow it instead of competing for the package lock.
while other=$(cat "$pid" 2>/dev/null) && [ "$other" != $$ ] && grep -qa sonic-setup "/proc/$other/cmdline" 2>/dev/null; do
  say "line $(tail -c 400 "$log" | tr '\r' '\n' | grep . | tail -n 1)"
  sleep 2
done
echo $$ > "$pid"
: > "$log"
# Also a heartbeat: Sonic treats a long silence as a lost connection.
while sleep 1; do say "line $(tail -c 400 "$log" | tr '\r' '\n' | grep . | tail -n 1)"; done &
beat=$!
finish() { kill "$beat" 2>/dev/null; rm -f "$pid"; }
trap finish EXIT
fail() {
  finish
  tail -n 15 "$log" | while IFS= read -r text; do say "log $text"; done
  say "fail $1"
  exit 1
}
step() { local message=$1; shift; "$@" >>"$log" 2>&1 </dev/null || fail "$message"; }

export DEBIAN_FRONTEND=noninteractive
apt() { apt-get -y -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@"; }
refresh() { pkg update -y || apt-get update; }
works() { node -e 0 && npm --version && git --version; } >/dev/null 2>&1
if ! works; then
  say 'stage update'
  dpkg --configure -a --force-confdef --force-confold >>"$log" 2>&1 </dev/null
  step 'Termux could not reach its package servers.' refresh
  # Termux packages only work together at their latest versions. A new Node.js on
  # an old OpenSSL or libc++ does not start, so upgrade everything first.
  say 'stage upgrade'
  step 'Termux could not upgrade its packages.' apt full-upgrade
  say 'stage node'
  missing=
  command -v node >/dev/null && command -v npm >/dev/null || missing=nodejs
  command -v git >/dev/null || missing="$missing git"
  [ -z "$missing" ] || step 'Termux could not install Node.js and Git.' apt install $missing
  hash -r
  works || { node -e 0 >>"$log" 2>&1; npm --version >>"$log" 2>&1; git --version >>"$log" 2>&1; fail 'Node.js or Git does not start.'; }
fi
version=1.11.0
has() { grep -q "\"version\": *\"$version\"" "$root/node_modules/@earendil-works/$1/package.json" 2>/dev/null; }
if ! has pi-coding-agent || ! has pi-durable; then
  say 'stage pi'
  step 'Pi could not be installed.' npm install --prefix "$root" --ignore-scripts --no-fund --no-audit --save-exact \
    "@earendil-works/pi-coding-agent@$version" "@earendil-works/pi-durable@$version"
fi
if ! command -v pi >/dev/null; then
  say 'stage command'
  step 'The pi command could not be installed.' npm install -g --ignore-scripts --no-fund --no-audit "@earendil-works/pi-coding-agent@$version"
fi
finish
say done
