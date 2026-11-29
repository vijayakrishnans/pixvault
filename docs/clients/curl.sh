#!/bin/sh
# Upload one file to a Pixvault library with a library API key. Prints the file's link.
#   PIXVAULT_KEY=pvk_… ./curl.sh photo.png [folder]
set -eu
: "${PIXVAULT_KEY:?set PIXVAULT_KEY to a library API key}"
API="${PIXVAULT_API:-https://API_HOST}"
curl -fsS -H "Authorization: Bearer $PIXVAULT_KEY" -F "file=@$1" \
  "$API/upload?uploadFolder=${2:-}&responseFormat=object" | sed -n 's/.*"src":"\([^"]*\)".*/\1/p'
