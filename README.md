<p align="center">
  <img src="build/icon.svg" width="128" alt="PhotoMini icon">
</p>

<h1 align="center">PhotoMini</h1>

<p align="center">
  <b>Point at something in a photo and it is masked.</b><br>
  Then change its light and colour, swap the background, or put text behind it.<br>
  A free, open source desktop app for Mac and Windows. Everything runs on your computer.
</p>

<p align="center">
  <a href="https://github.com/princenrvl/nrvl-photomini/releases/latest"><img alt="Download" src="https://img.shields.io/github/v/release/princenrvl/nrvl-photomini?label=download&color=e8483a"></a>
  <img alt="macOS 15 or newer" src="https://img.shields.io/badge/macOS-15%2B-111111">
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
| **Filters for each kind of photo** | **Text behind the subject** |
| ![Landscape filters with live previews, Lightbox theme](docs/filters.jpg) | ![Large letters standing behind a cat, Silver theme](docs/behind.jpg) |
| **Bokeh behind the subject** | **Erase** |
| ![Lights behind a rocket turned into soft discs](docs/bokeh.jpg) | ![Two buffalo after the egret was erased](docs/erase.jpg) |
| **A light you can drag** | **Match a photo** |
| ![A light held over the left buffalo](docs/lamp.jpg) | ![Buffalo with the colours of a night photo](docs/match.jpg) |

## Sample work

One photo, eleven kinds of mask, all made in PhotoMini. The masked area shows in red while you work.

| The mask in PhotoMini | The finished picture |
| --- | --- |
| ![PhotoMini with the word WILD masked behind two buffalo and an egret](docs/samples/text-mask.jpg) | ![The word WILD standing behind two buffalo and an egret](docs/samples/text.jpg) |

Click any picture below to see its mask in the app.

<table>
  <tr>
    <td width="33%" valign="top"><img src="docs/samples/original.jpg" width="100%" alt="The original photo of two buffalo and an egret"><br><b>Original</b><br><sub>The photo before any mask.</sub></td>
    <td width="33%" valign="top"><a href="docs/samples/text-mask.jpg"><img src="docs/samples/text.jpg" width="100%" alt="Text mask: type a word, then Alt-click the animals so it stands behind them"></a><br><b>Text</b><br><sub>Type a word, then Alt-click the animals so it stands behind them.</sub></td>
    <td width="33%" valign="top"><a href="docs/samples/smart-mask.jpg"><img src="docs/samples/smart.jpg" width="100%" alt="Smart mask: click the bird, invert, and take the colour out of the rest"></a><br><b>Smart</b><br><sub>Click the bird, invert, and take the colour out of the rest.</sub></td>
  </tr>
  <tr>
    <td width="33%" valign="top"><a href="docs/samples/linear-mask.jpg"><img src="docs/samples/linear.jpg" width="100%" alt="Linear mask: drag from the top down to the horns and add an orange film"></a><br><b>Linear</b><br><sub>Drag from the top down to the horns and add an orange film.</sub></td>
    <td width="33%" valign="top"><a href="docs/samples/radial-mask.jpg"><img src="docs/samples/radial.jpg" width="100%" alt="Radial mask: drag out from the face, invert, and darken"></a><br><b>Radial</b><br><sub>Drag out from the face, invert, and darken.</sub></td>
    <td width="33%" valign="top"><a href="docs/samples/ray-mask.jpg"><img src="docs/samples/ray.jpg" width="100%" alt="Ray mask: drag three beams from the corner, then keep them off the animals"></a><br><b>Ray</b><br><sub>Drag three beams from the corner, then keep them off the animals.</sub></td>
  </tr>
  <tr>
    <td width="33%" valign="top"><a href="docs/samples/colour-mask.jpg"><img src="docs/samples/colour.jpg" width="100%" alt="Colour mask: click the dry grass and turn its hue to green"></a><br><b>Colour</b><br><sub>Click the dry grass and turn its hue to green.</sub></td>
    <td width="33%" valign="top"><a href="docs/samples/distance-mask.jpg"><img src="docs/samples/distance.jpg" width="100%" alt="Distance mask: pick everything far away, then add mist and blur"></a><br><b>Distance</b><br><sub>Pick everything far away, then add mist and blur.</sub></td>
    <td width="33%" valign="top"><a href="docs/samples/light-mask.jpg"><img src="docs/samples/light.jpg" width="100%" alt="Light mask: pick the shadows and add a blue film"></a><br><b>Light</b><br><sub>Pick the shadows and add a blue film.</sub></td>
  </tr>
  <tr>
    <td width="33%" valign="top"><a href="docs/samples/brush-mask.jpg"><img src="docs/samples/brush.jpg" width="100%" alt="Brush mask: paint along the horns and add a gold film"></a><br><b>Brush</b><br><sub>Paint along the horns and add a gold film.</sub></td>
    <td width="33%" valign="top"><a href="docs/samples/lasso-mask.jpg"><img src="docs/samples/lasso.jpg" width="100%" alt="Lasso mask: draw around the bird and add a pink film"></a><br><b>Lasso</b><br><sub>Draw around the bird and add a pink film.</sub></td>
    <td width="33%" valign="top"><a href="docs/samples/shape-mask.jpg"><img src="docs/samples/shape.jpg" width="100%" alt="Shape mask: draw a frame, invert, then blur and grey the outside"></a><br><b>Shape</b><br><sub>Draw a frame, invert, then blur and grey the outside.</sub></td>
  </tr>
</table>

<details>
<summary><b>See all eleven masks in the app</b></summary>

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/samples/text-mask.jpg" width="100%" alt="Text mask shown in red in PhotoMini"><br><b>Text</b></td>
    <td width="50%" valign="top"><img src="docs/samples/smart-mask.jpg" width="100%" alt="Smart mask shown in red in PhotoMini"><br><b>Smart</b></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/samples/linear-mask.jpg" width="100%" alt="Linear mask shown in red in PhotoMini"><br><b>Linear</b></td>
    <td width="50%" valign="top"><img src="docs/samples/radial-mask.jpg" width="100%" alt="Radial mask shown in red in PhotoMini"><br><b>Radial</b></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/samples/ray-mask.jpg" width="100%" alt="Ray mask shown in red in PhotoMini"><br><b>Ray</b></td>
    <td width="50%" valign="top"><img src="docs/samples/colour-mask.jpg" width="100%" alt="Colour mask shown in red in PhotoMini"><br><b>Colour</b></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/samples/distance-mask.jpg" width="100%" alt="Distance mask shown in red in PhotoMini"><br><b>Distance</b></td>
    <td width="50%" valign="top"><img src="docs/samples/light-mask.jpg" width="100%" alt="Light mask shown in red in PhotoMini"><br><b>Light</b></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/samples/brush-mask.jpg" width="100%" alt="Brush mask shown in red in PhotoMini"><br><b>Brush</b></td>
    <td width="50%" valign="top"><img src="docs/samples/lasso-mask.jpg" width="100%" alt="Lasso mask shown in red in PhotoMini"><br><b>Lasso</b></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/samples/shape-mask.jpg" width="100%" alt="Shape mask shown in red in PhotoMini"><br><b>Shape</b></td>
  </tr>
</table>

</details>

## Masking

| Tool | Key | What it does |
| --- | --- | --- |
| Move | M | Look around. Drag to move, scroll to zoom. Nothing gets masked. |
| Smart | V | Hover to preview, click to mask, drag a box around tricky things. Right-click switches between part, object, background and by name. |
| Brush | B | Paint a mask. `[` and `]` change the size. |
| Lasso | L | Draw around an area. |
| Shape | R | Rectangle or ellipse. Shift keeps it even. |
| Colour | C | Hover to preview matching colour, click to mask it. Also masks by light (dark, middle, bright) and by distance. |
| Linear | G | Drag from full effect to none, for skies and foregrounds. |
| Radial | O | Drag outwards from the centre, for spotlights and faces. |
| Ray | Y | Drag from a light source along its beam. |
| Light | I | Press to switch on a light, then drag it. Near things brighten more than far ones. |
| Text | T | Drag a box, then type. The letters become the mask. |
| Hair | H | Brush over hair, fur or soft edges, and it finds the strands. |
| Heal | J | Click or brush a spot to remove it. |
| Erase | X | Click a thing, or draw around it, and it disappears. |

- **By name:** hover to see hair, face, skin, clothes or sky named, or choose one from Find.
- **Mask ideas:** ready-made masks for your photo, such as subjects, sky, shadows and far away. Point at one to see it.
- **Combine masks:** add one mask to another, take it away, or keep only where they overlap.
- **Behind subject:** keeps the subjects in front of whatever the mask adds, such as text.

Shapes, gradients, rays and text keep handles, so you can move them later. Hold Alt to remove instead of add. Pinch, use the mouse wheel or the − and + buttons to zoom, hold Space to pan, and press Fit to see the whole photo.

**New to masking?** Open More, then Teach me. Six short lessons cover linear, radial, smart, light and other masks on your own photo.

## Light, colour and blending

Every mask carries its own edits, and you can stack as many masks as you like. Choose Whole photo to edit everything at once.

- **Light and colour:** exposure, brightness, contrast, highlights, shadows, dehaze, saturation, vibrance, hue, warmth, tint, texture, sharpness, grain, blur, bokeh, and a film or solid of any colour. Double-click a slider to reset it, or reset them all at once.
- **Make it best:** one click straightens a crooked photo and mends its light, haze and colour casts. Every fix has a switch. On a Mac it also turns sideways photos upright.
- **Choose the best photos:** groups the shots of each scene, suggests the sharpest and best lit one, and copies what you keep to a folder. Your photos are never changed or deleted. On a Mac it also notices closed eyes.
- **Light helpers:** Auto for a quick start, Pick white against colour casts, a graph that warns about lost detail, and Copy look to use one mask's look on another.
- **Curves and colour mixer:** curves for all colours or red, green and blue alone. The mixer changes hue, saturation and lightness of eight colours.
- **Filters:** 56 built in, grouped for portraits, landscapes, city and night, film, and black and white, with a strength slider. Add any 3D `.cube` LUT by button or by dropping it on the window.
- **Match a photo:** copies the colours and mood of another picture.
- **Second photo:** blend another picture into a mask, for double exposures or a new sky.
- **Quick styles:** twelve, such as Double exposure, text behind the subject, bokeh, background blur by distance, and fog. Each builds ordinary masks that you can keep changing. Save your own and share them as small files.
- **Background:** transparent, one colour, a gradient, your own photo or blur, with a soft shadow.

Hold Compare, or the `\` key, to see the original. Before / after gives you a slider between the two. History lists every step, and a click takes you back to it.

## Crop and ready sizes

Straighten, tilt, turn and flip. Ready sizes keep the subject in the frame:

- **Social:** Instagram, Stories, YouTube and others.
- **Indian documents:** passport (630 × 810), OCI card, visa and e-Visa. PhotoMini places the head, sets the exact pixels and stays under the KB limit. Each size names its official source, read in December 2026. Rules change, so check them before you apply. They do not allow retouched photos.
- **Print:** 35 × 45 mm and 51 × 51 mm at 300 dpi. Print sheet puts several on 4 × 6 inch or A4 paper, with lines to cut along.

## Everyday use

- **Projects:** save a `.photomini` file and carry on later with every mask still editable. After a crash, PhotoMini offers your unsaved work back.
- **Many photos:** copy the current edits onto a whole set. Masks found by the app are found again in each photo.
- **Moving photo:** saves a 4 to 10 second video in which the subject and the background shift gently.
- **Copy and paste:** paste a photo in, and copy the result out.
- **Camera RAW:** opens CR2, CR3, NEF, ARW, DNG, RAF, ORF, RW2, PEF and SRW. Tested with files from Canon (CR3), Nikon (NEF) and Sony (ARW).

## Speed

Measured on an Apple silicon laptop with a 7680 × 4320 photo: it opens in about 0.3 s, is ready to mask about 3 s after a cold start, and exports in about 0.7 s.

PhotoMini finds your GPU and NPU at startup. Click the chip name at the bottom left to choose one yourself.

- **Mac:** masking starts on the GPU. On Apple silicon with macOS 27 or newer it then moves to the NPU, which takes a minute or two to get ready the first time. The GPU takes over if the NPU fails. On older systems you can choose the NPU yourself.
- **Windows:** the GPU comes first, then the NPU where the system supports WebNN, then the CPU.

## Install

Installers are on the [releases page](https://github.com/princenrvl/nrvl-photomini/releases). The Mac download works on Apple silicon and Intel and needs macOS 15 or newer. For macOS 13 and 14, use [version 0.1.6](https://github.com/princenrvl/nrvl-photomini/releases/tag/v0.1.6).

PhotoMini is not signed with a paid Apple or Microsoft certificate yet, so your system asks once:

- **Mac:** open the app, then go to System Settings, Privacy & Security, and choose Open Anyway.
- **Windows:** choose More info, then Run anyway.

When a new version is out, the app shows what changed and updates itself if you agree. That check is the only time PhotoMini uses the internet.

## Build it yourself

The Mac app is written in Swift and lives in [mac](mac/README.md). The Windows app uses Electron and needs Node.js 22 or newer:

```bash
npm install
npm run models   # downloads the 124 MB of models, checked by SHA-256
npm start
```

`npm test` runs the unit tests, `npm run smoke`, `npm run features` and `npm run tools` drive the real app, and `npm run dist` builds the Windows installers.

To release: raise the last number of `version` in `package.json` (0.1.1, 0.1.2, 0.1.3), add notes to `CHANGELOG.md`, and push a matching `v` tag. GitHub Actions tests both apps and prepares a draft release with those notes. Publish it when you are happy with it.

## Limits

- Photos larger than 8192 px on the longest side are scaled down to that size.
- RAW photos open with the camera's white balance in 8 bits. There are no RAW-only controls.
- Find sky means the far area joined to the top of the photo, so a distant wall can count as sky.
- All subjects can miss a small thing or include a bush close by. Click to add, Alt-click to take away.
- Erase copies what is around the gap. Small things and plain backgrounds work best; a large thing on a busy background leaves traces.
- Moving photo shows some stretching around the subject at full strength.
- Text and shapes are flat. The passport tools cannot judge glasses, expression or lighting.
- Added `.cube` filters stay until you close the app. Files that are 1D or use a range other than 0 to 1 are not supported.
- Exported files use sRGB and carry no camera or location data.

## Ideas for later

- Photo critique: a small vision model that says what works in a photo and suggests edits. It would be an optional download, so the app stays light.

## Licence

[MIT](LICENSE). Other people's work used here is listed in [THIRD_PARTY.md](THIRD_PARTY.md).
