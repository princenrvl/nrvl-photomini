# Third-party work in PhotoMini

The Mac app contains the three models, converted to Core ML, the typeface and the filters. The other software in this table is only in the Windows app.

| Part | Licence |
| --- | --- |
| [SAM 2.1 Hiera Tiny](https://github.com/facebookresearch/sam2) by Meta, [ONNX conversion](https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX) | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) |
| [Depth Anything V2 Small](https://github.com/DepthAnything/Depth-Anything-V2), [ONNX conversion](https://huggingface.co/onnx-community/depth-anything-v2-small) | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) |
| [MediaPipe selfie multiclass segmentation](https://ai.google.dev/edge/mediapipe/solutions/vision/image_segmenter) by Google, [ONNX conversion](https://huggingface.co/senty-au/selfie_multiclass_256x256-ONNX) | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) | MIT |
| [Electron](https://github.com/electron/electron), electron-updater | MIT |
| [libheif-js](https://github.com/catdad-experiments/libheif-js), used unmodified as a separate file | LGPL-3.0 |
| [LibRaw](https://www.libraw.org) for camera RAW files, used unmodified as a separate file | LGPL-2.1 or CDDL-1.0 |
| [libraw-wasm](https://github.com/ybouane/LibRaw-Wasm), the LibRaw build for JavaScript | ISC |
| [UTIF2](https://github.com/photopea/UTIF.js), pako | MIT |
| [Archivo](https://github.com/Omnibus-Type/Archivo) typeface | OFL-1.1 |
| Coffee photo by Rachel Michetti and cat photo by Stefan van der Walt, from scikit-image | CC0 |
| Falcon 9 photo by SpaceX and Hubble eXtreme Deep Field by NASA, in README pictures, from scikit-image | Public domain |

## Filters

13 filters are original formulas in [src/looks.mjs](src/looks.mjs). The other 43 are free LUTs, resampled to a smaller size and renamed. [scripts/build-luts.py](scripts/build-luts.py) lists which is which.

| Source | Licence |
| --- | --- |
| [Browser color LUT privacy kit](https://github.com/tj-nova-ltd/browser-color-lut-privacy-kit) by TJ NOVA LTD, commit `f9fd1b4` | MIT |
| [M-MODE LUTs](https://github.com/monoproxy/m-mode-luts), the original set by [M-MODE](https://m-mode.cam), commit `29f78a6`. Changed: resampled and renamed. | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [t3mujinpack](https://github.com/t3mujinpack/t3mujinpack) by João Almeida, commit `0b421f3` | MIT |

Filter names describe a look. PhotoMini is not connected to any film or camera maker.

### MIT License

Browser color LUT privacy kit: Copyright (c) 2026 TJ NOVA LTD
t3mujinpack: Copyright (c) 2017 João Almeida

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
