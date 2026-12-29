// Ready-made sizes. The Indian document rules were read on government websites on 28 December 2026.
// PAN, SSC, UPSC and driving licence are left out on purpose: no government page could be read to confirm them.
const social = (id, name, w, h) => ({ id, name, w, h });
export const SIZES = [
  { group: 'Social', sizes: [
    social('ig-post', 'Instagram post, 4:5', 1080, 1350), social('ig-square', 'Instagram square', 1080, 1080), social('ig-story', 'Story, Reel or Short', 1080, 1920),
    social('yt-thumb', 'YouTube thumbnail', 1280, 720), social('yt-banner', 'YouTube banner', 2560, 1440), social('x-post', 'X post', 1600, 900), social('li-post', 'LinkedIn post', 1200, 627), social('wa-dp', 'WhatsApp picture', 640, 640),
  ] },
  { group: 'Indian documents', sizes: [
    { id: 'in-passport', name: 'Passport, online form', mm: [35, 45], w: 630, h: 810, head: 0.82, light: 'white', source: 'passportindia.gov.in',
      rules: 'The face must fill 80 to 85% of the photo, on a white background, looking straight ahead with a closed mouth and no glasses.', strict: true },
    { id: 'in-oci', name: 'OCI card', mm: [51, 51], w: 900, h: 900, max: 200, head: 0.68, light: 'pale', source: 'ociservices.gov.in',
      rules: 'Plain light background, but not white. No border. 200 to 900 px square, up to 200 KB.', strict: true },
    { id: 'in-visa', name: 'Visa, regular', mm: [51, 51], w: 1000, h: 1000, min: 10, max: 300, head: 0.62, light: 'pale', source: 'indianvisaonline.gov.in',
      rules: 'Plain light background. Head 25 to 35 mm high in a 51 mm photo. 350 to 1000 px square, 10 to 300 KB.', strict: true },
    { id: 'in-evisa', name: 'e-Visa', mm: [51, 51], w: 1000, h: 1000, min: 10, max: 1000, head: 0.62, light: 'pale', source: 'indianvisaonline.gov.in',
      rules: 'Plain light or white background, no glasses, no border. Square, 10 KB to 1 MB.', strict: true },
  ] },
  { group: 'Printed photos, 300 dpi', sizes: [
    { id: 'print-35x45', name: 'Passport print, 35 × 45 mm', mm: [35, 45], w: 413, h: 531, head: 0.75, dpi: 300, rules: 'A common passport print size. Ask your passport office for its exact rules.', strict: true },
    { id: 'print-2x2', name: 'Visa print, 51 × 51 mm', mm: [51, 51], w: 600, h: 600, head: 0.6, dpi: 300, rules: 'OCI and visa prints: head 25 to 35 mm high, plain light background.', source: 'ociservices.gov.in', strict: true },
  ] },
];
export const sizeById = id => SIZES.flatMap(g => g.sizes).find(s => s.id === id);

// Places a crop so the head, from the top of the hair to the chin, fills `share` of its height.
// `head` is a box in pixels. `fits` is false when the photo has too little room around the head.
export function frameHead(head, share, ratio, w, h) {
  let ch = head.h / share, cw = ch * ratio;
  const k = Math.min(1, w / cw, h / ch), fits = k > 0.995;
  cw *= k; ch *= k;
  const x = Math.min(w - cw, Math.max(0, head.x + head.w / 2 - cw / 2)), y = Math.min(h - ch, Math.max(0, head.y - (ch - head.h) * 0.42));
  return { crop: { x: Math.round(x), y: Math.round(y), w: Math.max(1, Math.round(cw)), h: Math.max(1, Math.round(ch)) }, fits };
}

// Largest crop of this shape, as close to `centre` as the photo allows.
export function cropAround(centre, ratio, w, h) {
  const cw = Math.min(w, h * ratio), ch = cw / ratio;
  return { x: Math.round(Math.min(w - cw, Math.max(0, centre.x - cw / 2))), y: Math.round(Math.min(h - ch, Math.max(0, centre.y - ch / 2))), w: Math.round(cw), h: Math.round(ch) };
}

export const PAPERS = [{ id: '4x6', name: '4 × 6 in photo paper', mm: [101.6, 152.4] }, { id: '5x7', name: '5 × 7 in photo paper', mm: [127, 177.8] }, { id: 'a4', name: 'A4', mm: [210, 297] }, { id: 'letter', name: 'US Letter', mm: [215.9, 279.4] }];
// Places as many photos as fit on a sheet, turning the sheet when that holds more. Everything is in millimetres.
export function sheetLayout([pw, ph], [sw, sh], gap = 2, margin = 3) {
  const tries = [[sw, sh], [sh, sw]].map(([w, h]) => {
    const across = Math.max(0, Math.floor((w - 2 * margin + gap) / (pw + gap))), down = Math.max(0, Math.floor((h - 2 * margin + gap) / (ph + gap)));
    const left = (w - across * (pw + gap) + gap) / 2, top = (h - down * (ph + gap) + gap) / 2;
    return { w, h, spots: Array.from({ length: across * down }, (_, i) => ({ x: left + i % across * (pw + gap), y: top + Math.floor(i / across) * (ph + gap) })) };
  });
  return tries[1].spots.length > tries[0].spots.length ? tries[1] : tries[0];
}
