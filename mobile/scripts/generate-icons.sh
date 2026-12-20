#!/bin/bash
# Regenerates the app icons from the Megaweaving clover (client/public/assets/icon- weave.svg)
# into assets/images. Needs rsvg-convert and ImageMagick (brew install librsvg imagemagick).
# Brand green #3B6232 stays the same in every variant; only the background changes.
# iOS uses assets/megaweaving.icon instead (Icon Composer: light, dark, clear and tinted);
# preview it with ictool, see mobile/README.md.
set -euo pipefail
cd "$(dirname "$0")/../assets/images"
D='M207.261 0C259.304 7.63176e-06 302.227 39.0436 308.339 89.4375C308.479 90.5892 309.394 91.505 310.546 91.6445C360.947 97.7491 399.999 140.676 399.999 192.725V207.258C399.999 259.306 360.948 302.232 310.548 308.338C309.396 308.477 308.48 309.393 308.341 310.545C302.237 360.947 259.31 400 207.261 400H192.728C140.678 400 97.7506 360.947 91.6475 310.544C91.508 309.392 90.5922 308.477 89.4404 308.337C39.045 302.227 0 259.302 0 207.258V192.725C0.000236591 140.68 39.0463 97.7548 89.4424 91.6455C90.5937 91.5057 91.5086 90.5907 91.6484 89.4395C97.7593 39.0449 140.684 0.00012594 192.728 0H207.261Z'
# mark BG CLOVER PLUS SCALE: an SVG on a 1024 canvas. BG "none" is transparent; PLUS "cut"
# punches the plus out of the clover (for single-colour icons); CLOVER "sunset" is the

# MegaNightly (APP_VARIANT=development): a lavender clover and three stars on a night sky,
# the same layers as assets/meganightly.icon. nightly_svg SIZE SKY(true|false)
NIGHT="#1A1340"
nightly_svg() {
  local sky="" glow=""
  if [ "$2" = true ]; then
    sky='<rect width="1024" height="1024" fill="url(#sky)"/>'
    glow='<circle cx="542" cy="492" r="385" fill="url(#glow)"/>'
  fi
  cat <<SVG
<svg width="1024" height="1024" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1024" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#110E2A"/><stop offset="1" stop-color="#411FB0"/></linearGradient>
    <radialGradient id="glow" cx="542" cy="492" r="385" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#8A63D2" stop-opacity="0.75"/><stop offset="1" stop-color="#8A63D2" stop-opacity="0"/></radialGradient>
  </defs>
  $sky $glow
  <g transform="translate(212 267) scale(1.35)"><path fill-rule="evenodd" d="$D" fill="#E6DDF7"/>
    <rect x="168" y="190" width="64" height="20" rx="5" fill="#4B2BA8"/><rect x="190" y="168" width="20" height="64" rx="5" fill="#4B2BA8"/></g>
  <g transform="translate(667 187) scale(1.5)" fill="#E6DDF7"><circle cx="20" cy="14" r="9"/><circle cx="62" cy="62" r="17"/><circle cx="104" cy="144" r="11"/></g>
</svg>
SVG
}
nightly_svg 1024 true | rsvg-convert -w 1024 -h 1024 | magick - -alpha off icon-nightly.png
nightly_svg 1024 false | rsvg-convert -w 1024 -h 1024 | magick - -resize 70% -gravity center -background none -extent 1024x1024 -resize 512x512 android-icon-foreground-nightly.png
nightly_svg 1024 false | rsvg-convert -w 1024 -h 1024 | magick - -trim +repage -resize 512x512 -gravity center -background none -extent 512x512 splash-icon-nightly.png
