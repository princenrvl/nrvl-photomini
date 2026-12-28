// Compresses here because canvas.toBlob on the page waits for idle time, which can take seconds in a covered window.
onmessage = async ({ data: { bitmap, options, limit, dpi } }) => {
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();
    const at = quality => canvas.convertToBlob({ ...options, quality });
    let blob = await at(options.quality);
    if (limit && options.type !== 'image/png') blob = await within(at, options.quality, blob, limit);
    if (dpi && options.type === 'image/jpeg') blob = await tagged(blob, dpi);
    postMessage({ result: blob });
  } catch (error) {
    postMessage({ error: error.message });
  }
};
// Finds the best quality that keeps the file between two sizes in bytes.
async function within(at, quality, first, { min = 0, max = Infinity }) {
  if (first.size >= min && first.size <= max) return first;
  let low = first.size > max ? 0.02 : quality, high = first.size > max ? quality : 1, best = null;
  for (let i = 0; i < 8; i++) {
    const q = (low + high) / 2, blob = await at(q);
    if (blob.size > max) high = q; else { low = q; if (!best || blob.size > best.size) best = blob; }
  }
  if (!best) throw new Error(`This picture cannot fit in ${Math.round(max / 1000)} KB. Choose a smaller size.`);
  return best;
}
// Writes the print resolution into the JPEG header, so 35 mm prints as 35 mm.
async function tagged(blob, dpi) {
  const b = new Uint8Array(await blob.arrayBuffer());
  if (b[2] !== 0xff || b[3] !== 0xe0) return blob;
  b.set([1, dpi >> 8, dpi & 255, dpi >> 8, dpi & 255], 13);
  return new Blob([b], { type: blob.type });
}
