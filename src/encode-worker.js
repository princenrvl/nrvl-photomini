// Compresses here because canvas.toBlob on the page waits for idle time, which can take seconds in a covered window.
onmessage = async ({ data: { bitmap, options } }) => {
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();
    postMessage({ result: await canvas.convertToBlob(options) });
  } catch (error) {
    postMessage({ error: error.message });
  }
};
