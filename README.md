<p align="center">
  <img src="build/icon.svg" width="128" alt="PhotoMini icon">
</p>

<h1 align="center">PhotoMini</h1>

<p align="center">
  <b>Point at something in a photo and it is masked.</b><br>
  Then change its light and colour, blend in a second photo, or cut it out.<br>
  A free, open source desktop app for Mac and Windows. Everything runs on your computer.
</p>

<p align="center">
  <a href="https://github.com/princenrvl/nrvl-photomini/releases/latest"><img alt="Download" src="https://img.shields.io/github/v/release/princenrvl/nrvl-photomini?label=download&color=e8483a"></a>
  <img alt="macOS 13 or newer" src="https://img.shields.io/badge/macOS-13%2B-111111">
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%2F%2011-111111">
  <img alt="Apple silicon and Intel" src="https://img.shields.io/badge/Mac-Apple%20silicon%20%2B%20Intel-111111">
  <img alt="Windows x64 and ARM" src="https://img.shields.io/badge/PC-x64%20%2B%20ARM-111111">
</p>
<p align="center">
  <a href="https://github.com/princenrvl/nrvl-photomini/actions/workflows/build.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/princenrvl/nrvl-photomini/build.yml?branch=main&label=build"></a>
  <img alt="Photos up to 8K" src="https://img.shields.io/badge/photos-up%20to%208K-111111">
  <img alt="Photos stay on your computer" src="https://img.shields.io/badge/privacy-photos%20stay%20local-111111">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-e8483a"></a>
</p>

<p align="center"><sub>An NRVL Product. Created by NRVL at NRVL Labs.</sub></p>

<p align="center">
  <img src="docs/mask.jpg" alt="A cat masked in the Darkroom theme">
</p>

| Double exposure | Light rays |
| --- | --- |
| ![A galaxy photo blended into a cat, Cyanotype theme](docs/double.jpg) | ![Warm beams over a rocket at night, Darkroom theme](docs/light.jpg) |
| **Linear masks with a film of colour** | **Poster letters** |
| ![Two linear masks with their handles, Silver theme](docs/linear.jpg) | ![A photo inside stacked letters, Amberlith theme](docs/poster.jpg) |
| **Filters** | **Start screen** |
| ![Thirteen filters with live previews, Lightbox theme](docs/filters.jpg) | ![Start screen, Darkroom theme](docs/welcome.jpg) |

## Masking

| Tool | Key | What it does |
| --- | --- | --- |
| Smart | V | Hover to preview, click to mask, drag a box around tricky things. Right-click switches between part, object and background. |
| Brush | B | Paint a mask. `[` and `]` change the size. |
| Lasso | L | Draw around an area. |
| Shape | R | Rectangle or ellipse. Shift keeps it even. |
| Colour | C | Hover to preview matching colour, click to mask it. |
| Linear | G | Drag from full effect to none, for skies and foregrounds. |
| Radial | O | Drag outwards from the centre, for spotlights and faces. |
| Ray | Y | Drag from a light source along its beam. |
| Text | T | Drag a box, then type. The letters become the mask. |

Shapes, gradients, rays and text keep handles, so you can move them later. Hold Alt to remove instead of add. Pinch or use the mouse wheel to zoom, hold Space to pan.

## Light, colour and blending

Every mask carries its own edits, and you can stack as many masks as you like. Choose Whole photo to edit everything at once.

- **Light and colour:** brightness, contrast, highlights, shadows, saturation, vibrance, warmth, tint, sharpness (or blur), and a film of any colour. Double-click a slider to reset it.
- **Filters:** 13 built in, written for PhotoMini as formulas, with a strength slider. Add any 3D `.cube` LUT by button or by dropping it on the window.
- **Second photo:** blend another picture into a mask, for double exposures or a new sky.
- **Quick styles:** Colour fade, Light rays, Subject pop, Double exposure and Poster letters. Each builds ordinary masks that you can keep changing.

Hold Compare, or the `\` key, to see the original.

## Speed

Measured on a laptop GPU with a 7680 × 4320 photo: it opens in about 0.2 s, is ready to mask within a second, and exports in about 0.4 s.

PhotoMini finds your GPU and NPU at startup and uses the GPU first. If that is missing or slow it tries the NPU, then the CPU. Click the chip name at the bottom left to choose yourself. The NPU works on Apple silicon Macs, and on Windows where the system supports WebNN. Its first start can take around 20 seconds.

## Install

Installers are on the [releases page](https://github.com/princenrvl/nrvl-photomini/releases).

PhotoMini is not signed with a paid Apple or Microsoft certificate yet, so your system asks once:

- **Mac:** open the app, then go to System Settings, Privacy & Security, and choose Open Anyway.
- **Windows:** choose More info, then Run anyway.

When a new version is out, the app shows what changed and updates itself if you agree. That check is the only time PhotoMini uses the internet.

## Build it yourself

You need Node.js 22 or newer.

```bash
npm install
npm run models   # downloads the 88 MB masking model, checked by SHA-256
npm start
```

`npm test` runs the unit tests, `npm run smoke` drives the real app, and `npm run dist` builds installers.

To release: raise the last number of `version` in `package.json` (0.1.1, 0.1.2, 0.1.3), add notes to `CHANGELOG.md`, and push a matching `v` tag. GitHub Actions tests both systems and prepares a draft release with those notes. Publish it when you are happy with it.

## Limits

- Photos larger than 8192 px on the longest side are scaled down to that size.
- Camera RAW files are not supported. Export them as TIFF or JPEG first.
- Added `.cube` filters stay until you close the app. Files that are 1D or use a range other than 0 to 1 are not supported.
- Exported files use sRGB and carry no camera or location data.

## Ideas for later

- Photo critique: a small vision model that says what works in a photo and suggests edits. It would be an optional download, so the app stays light.

## Licence

[MIT](LICENSE). Other people's work used here is listed in [THIRD_PARTY.md](THIRD_PARTY.md).
