// Makes a model's textures smaller: opaque ones become JPEG, ones with see-through
// parts stay PNG, none bigger than the given size. Needs Python 3 with Pillow.
// Run: node tools/shrink-textures.mjs <in.glb> <out.glb> [max pixels, default 1024]
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
const [, , input, output, max = '1024'] = process.argv;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.readBinary(new Uint8Array(fs.readFileSync(input)));
let before = 0, after = 0;
doc.getRoot().listTextures().forEach((t, i) => {
  const img = t.getImage();
  before += img.byteLength;
  fs.writeFileSync('/tmp/_t_in', img);
  const kind = execFileSync('python3', ['-c', `
from PIL import Image
im = Image.open('/tmp/_t_in'); im.load()
if im.mode == 'P': im = im.convert('RGBA')
alpha = im.mode in ('RGBA', 'LA') and im.getchannel('A').getextrema()[0] < 250
m = ${max}
if max(im.size) > m: im = im.resize((m * im.width // max(im.size), m * im.height // max(im.size)), Image.LANCZOS)
if alpha: im.save('/tmp/_t_out', 'PNG', optimize=False); print('png')
else: im.convert('RGB').save('/tmp/_t_out', 'JPEG', quality=85); print('jpeg')
`]).toString().trim();
  const out = fs.readFileSync('/tmp/_t_out');
  after += out.length;
  t.setImage(new Uint8Array(out)).setMimeType(kind === 'png' ? 'image/png' : 'image/jpeg');
});
fs.writeFileSync(output, await io.writeBinary(doc));
console.log(`textures ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(1)} MB; file ${(fs.statSync(output).size / 1e6).toFixed(1)} MB`);
