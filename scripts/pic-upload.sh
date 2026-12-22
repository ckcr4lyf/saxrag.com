#!/usr/bin/env bash
# Upload images for a post to R2: the original as-is, plus an AVIF next to it.
#
#   scripts/pic-upload.sh <bucket-dir> <file>...
#   scripts/pic-upload.sh hunchun ~/Pictures/trip/*.jpg
#
# Photos (jpg/jpeg/heic) are auto-rotated and capped at 1600px on the long edge;
# screenshots (png) keep full size and 4:4:4 colour so text stays sharp.
# The original is never overwritten; the AVIF is (so re-running re-encodes it).
# Prints the {{ <pic ... /> }} line for each image, to paste into the post;
# fill in its alt (say what's in the picture and where, no double quotes).
set -euo pipefail

REMOTE="r2demo:assets"
MAX_EDGE=1600
QUALITY=60

if [ $# -lt 2 ]; then
  echo "usage: $0 <bucket-dir> <file>..." >&2
  exit 1
fi
dir=${1%/}; shift
prefix=${dir:+$dir/}
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT

lines=()
for f in "$@"; do
  name=$(basename "$f")
  stem=${name%.*}
  avif="$work/$stem.avif"
  photo=false
  case "${name,,}" in
    *.png)
      avifenc -q "$QUALITY" -s 6 -y 444 --ignore-exif "$f" "$avif" >/dev/null ;;
    *.jpg|*.jpeg|*.heic)
      photo=true
      magick "$f" -auto-orient -resize "${MAX_EDGE}x${MAX_EDGE}>" "$work/$stem.png"
      avifenc -q "$QUALITY" -s 6 --ignore-exif "$work/$stem.png" "$avif" >/dev/null ;;
    *) echo "skip $f (not png/jpg/heic)" >&2; continue ;;
  esac

  rclone copyto --ignore-existing "$f" "$REMOTE/$prefix$name"
  before=$(stat -c%s "$f"); after=$(stat -c%s "$avif")
  if [ "$after" -lt "$before" ]; then
    rclone copyto --header-upload "Content-Type: image/avif" "$avif" "$REMOTE/$prefix$stem.avif"
    printf '%-40s %8d -> %8d  %s\n' "$prefix$name" "$before" "$after" "$(magick identify -format '%wx%h' "$avif")" >&2
    extra=""
  else
    printf '%-40s AVIF larger (%d > %d), original only\n' "$prefix$name" "$after" "$before" >&2
    extra=" avif={false}"
  fi
  $photo && extra="$extra full={true}"
  read -r w h < <(magick "$f" -auto-orient -format '%w %h\n' info:)
  lines+=("{{ <pic src=\"$prefix$name\" width={$w} height={$h}$extra alt=\"\" /> }}")
done

printf '%s\n' "${lines[@]}"
