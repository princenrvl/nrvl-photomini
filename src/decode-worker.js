// Opens the formats Chromium cannot: TIFF, and HEIC/HEIF from iPhones.
// A classic worker, because UTIF and pako register themselves as globals.
importScripts('../node_modules/pako/dist/pako.min.js', '../node_modules/utif2/UTIF.js');

function tiff(buffer) {
  const pages = UTIF.decode(buffer);
  // shortcut: ignores the TIFF orientation tag; honour t274 if sideways scans are reported.
  const page = pages.filter(p => p.t256).sort((a, b) => b.t256[0] * b.t257[0] - a.t256[0] * a.t257[0])[0];
  UTIF.decodeImage(buffer, page, pages);
  return new ImageData(new Uint8ClampedArray(UTIF.toRGBA8(page)), page.width, page.height);
}

async function heic(buffer) {
  const { default: libheif } = await import('../node_modules/libheif-js/libheif-wasm/libheif-bundle.mjs');
  const lib = libheif(), [image] = new lib.HeifDecoder().decode(new Uint8Array(buffer));
  if (!image) throw new Error('No picture inside this HEIC file');
  const out = new ImageData(image.get_width(), image.get_height());
  await new Promise((done, fail) => image.display(out, result => (result ? done() : fail(new Error('HEIC decoding failed')))));
  return out;
}

onmessage = async ({ data: buffer }) => {
  try {
    const magic = new Uint8Array(buffer, 0, 12), isTiff = (magic[0] === 0x49 && magic[1] === 0x49) || (magic[0] === 0x4d && magic[1] === 0x4d);
    const bitmap = await createImageBitmap(isTiff ? tiff(buffer) : await heic(buffer));
    postMessage({ result: bitmap }, [bitmap]);
  } catch (error) {
    postMessage({ error: error.message || 'Unknown format' });
  }
};
