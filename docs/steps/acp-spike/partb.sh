#!/bin/bash
# The ACP trial's Part B in one command per agent (#843). docs/steps/acp-spike.md says what to do first and what it costs.
#
#   bash docs/steps/acp-spike/partb.sh vibe    needs a Mistral API key, or VIBE_SIGNED_IN_HOME: a home folder where Vibe
#                                              is signed in (its token files are never opened; one step at a time)
#   bash docs/steps/acp-spike/partb.sh agy     needs a Gemini API key and your yes to Antigravity's terms
#                                              AGY_MODEL names the model (default gemini-4-hydrogen, which has a free quota)
#
# It asks for the key without showing it, unless MISTRAL_API_KEY or GEMINI_API_KEY is set, and never saves or prints it.
# The agent goes into <repo>/.test/acp-trial at the version named here, checked by its hash, and runs with home folders
# of its own in there. Delete that folder to remove everything. Mac with an Apple chip only.
# Without an account: "vibe --fake" (all of Part A) and "agy --stand-in" (tries this script and the runner, not Antigravity).
# For Ledung's own settings and hook with the sandbox (#931): TRIAL_CASES="Ledung's settings" TRIAL_WAYS=cat-in,script bash partb.sh agy reads
# After those words, step names run only those steps: start plan asks tight restart hooks reads tools rest extras.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
at=${TRIAL_DIR:-$root/.test/acp-trial}

VIBE_VERSION=3.2.9
VIBE_COMMIT=41cad90b
VIBE_SHA256=eadf638234d3847a4bde00099c92802cbd8bbb2541e32c1f2fffb5932e944c7a
AGY_VERSION=1.6.4
AGY_URL=https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/darwin-arm/cli_mac_arm64.tar.gz
AGY_SHA512=e250fdfbb7203499e66f1516668378a42695ce4500808cfc2bed571579c0f567d66fd7918c60782021685642cf4ac1ccb371f8785e5b3c69b6ea97b6b43c31e9

die() { echo "$*" >&2; exit 2; }
need() { command -v "$1" >/dev/null || die "Not found: $1. $2"; }

key() { # variable, where to get one
  if [ -z "${!1:-}" ]; then
    [ -t 0 ] || die "$1 is not set. $2 Then run this again."
    read -rsp "$2 Paste it here (it stays hidden): " value; echo
    [ -n "$value" ] || die "No key given."
    export "$1=$value"
  fi
}

install_vibe() {
  export VIBE_BIN=$at/vibe/venv/bin/vibe-acp
  [ -x "$VIBE_BIN" ] && return
  need uv "Install it from https://docs.astral.sh/uv/."
  need git "Install Apple's command line tools."
  mkdir -p "$at/vibe"
  export UV_CACHE_DIR=$at/vibe/uv-cache UV_PYTHON_INSTALL_DIR=$at/vibe/uv-python
  rm -rf "$at/vibe/src" "$at/vibe/venv"
  git -c advice.detachedHead=false clone -q --depth 1 -b "v$VIBE_VERSION" https://github.com/mistralai/mistral-vibe "$at/vibe/src"
  case $(git -C "$at/vibe/src" rev-parse HEAD) in "$VIBE_COMMIT"*) ;; *) die "Vibe's v$VIBE_VERSION tag has moved; stop and look." ;; esac
  # The versions and hashes Vibe's own lock file pins, then Vibe's published wheel by its hash.
  (cd "$at/vibe/src" && uv export -q --frozen --no-dev --no-emit-project -o "$at/vibe/requirements.txt" >/dev/null)
  echo "mistral-vibe==$VIBE_VERSION --hash=sha256:$VIBE_SHA256" > "$at/vibe/vibe.txt"
  uv venv -q --python 3.12 "$at/vibe/venv"
  uv pip install -q --python "$at/vibe/venv/bin/python" --require-hashes -r "$at/vibe/requirements.txt"
  uv pip install -q --python "$at/vibe/venv/bin/python" --require-hashes --no-deps -r "$at/vibe/vibe.txt"
}

install_agy() {
  export AGY_BIN=$at/agy/antigravity
  # Downloading it already accepts its terms, so that is asked first, and only a person can answer.
  if [ ! -f "$at/agy/terms-accepted" ]; then
    [ -t 0 ] || die "Antigravity's terms (https://antigravity.google/terms/) are accepted by downloading it. Run this in a terminal to say yes yourself."
    read -rp "Downloading Antigravity accepts its terms: https://antigravity.google/terms/ . Have you read them, and do you accept them? Type yes: " answer
    [ "$answer" = yes ] || die "Stopped; nothing was downloaded."
    mkdir -p "$at/agy"
    date > "$at/agy/terms-accepted"
  fi
  [ -x "$AGY_BIN" ] && return
  # Not Google's installer: that takes the newest version and edits the shell's profile.
  curl -fsSL -o "$at/agy/agy.tar.gz" "$AGY_URL"
  echo "$AGY_SHA512  $at/agy/agy.tar.gz" | shasum -a 512 -c - >/dev/null || die "Antigravity $AGY_VERSION doesn't have the expected hash; stop and look."
  tar -xzf "$at/agy/agy.tar.gz" -C "$at/agy"
}

[ "$(uname -sm)" = "Darwin arm64" ] || die "This is for a Mac with an Apple chip."
need node "Ledung needs it too: version 24 or newer."
agent=${1:-}; shift || true
export SPIKE_DIR=$at/runs
case "$agent ${1:-}" in
  "vibe --fake") install_vibe ;;
  vibe\ *) if [ -n "${VIBE_SIGNED_IN_HOME:-}" ]; then
      install_vibe
      [ -d "$VIBE_SIGNED_IN_HOME/.vibe" ] || die "No .vibe folder in $VIBE_SIGNED_IN_HOME. Sign in there first; acp-spike.md says how."
    else key MISTRAL_API_KEY "Make a key at https://console.mistral.ai (API Keys)."; install_vibe
    fi ;;
  "agy --stand-in") shift; mkdir -p "$at/stand-in"
    printf '#!/bin/sh\nexec "%s" "%s"\n' "$(command -v node)" "$here/stand-in-agent.mjs" > "$at/stand-in/agent"; chmod +x "$at/stand-in/agent"
    export AGY_BIN=$at/stand-in/agent GEMINI_API_KEY=none SPIKE_DIR=$at/stand-in ;;
  agy\ *) install_agy; key GEMINI_API_KEY "Make a key at https://aistudio.google.com/apikey." ;;
  *) die "Usage: bash partb.sh <vibe|agy> [step ...]" ;;
esac
exec node "$here/spike.mjs" "$agent" "$@"
