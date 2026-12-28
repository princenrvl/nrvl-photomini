// Downloads the pinned SAM 2.1 model files into models/.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const base = 'https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX/resolve/b9034919d2d898944252ac8984061e0efa48ed21/onnx/';
const files = JSON.parse(await readFile(new URL('./models.json', import.meta.url)));
const dir = new URL('../models/', import.meta.url);
const sha = b => createHash('sha256').update(b).digest('hex');
await mkdir(dir, { recursive: true });
await Promise.all(Object.entries(files).map(async ([name, want]) => {
  const have = await readFile(new URL(name, dir)).catch(() => null);
  if (have && sha(have) === want) return console.log('ok', name);
  const res = await fetch(base + name);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (sha(data) !== want) throw new Error(`${name}: SHA-256 mismatch, got ${sha(data)}`);
  await writeFile(new URL(name, dir), data);
  console.log('downloaded', name);
}));
