// TRELLIS image-to-3D test run.
//
// Sends every picture in test/trellis-images/ through the running backend
// (POST /api/generate, mode "image", provider "trellis"), one at a time,
// polls each job, downloads the finished .glb and measures it.
//
// Usage (two terminals, from the repo root):
//   npm run server
//   node test/trellis-image-test.mjs            # all pictures
//   node test/trellis-image-test.mjs 05 06      # only files whose names contain "05" or "06"
//
// Results go to test/results/trellis-<timestamp>.md and .json.
// Each picture uses one of your generation turns (GENERATION_LIMIT_PER_SESSION).

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IMAGE_DIR = path.join(HERE, 'trellis-images');
const RESULT_DIR = path.join(HERE, 'results');
const API = process.env.API_BASE || 'http://localhost:3001';
const SESSION = 'trellis-test-' + Date.now().toString(36);
const POLL_MS = 2000;
const JOB_TIMEOUT_MS = 12 * 60 * 1000;

// Rough budget for one object in a Quest scene that already has an environment.
const QUEST_TRIANGLES = 50_000;
const QUEST_TEXTURE = 1024;

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, url, body) {
  const res = await fetch(API + url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Generation-Session': SESSION },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status}: ${data.error || res.statusText}`);
  return data;
}

// ---- .glb measuring ---------------------------------------------------

function imageSize(buf, mimeType) {
  if (mimeType === 'image/png' || buf.subarray(1, 4).toString() === 'PNG') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const kind = buf.toString('ascii', 12, 16);
    if (kind === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    if (kind === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  return null;
}

function measureGlb(glb) {
  if (glb.readUInt32LE(0) !== 0x46546c67) throw new Error('Not a .glb file');
  const jsonLen = glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.toString('utf8', 20, 20 + jsonLen));
  const binStart = 20 + jsonLen + 8;
  const acc = gltf.accessors || [];

  let triangles = 0;
  let vertices = 0;
  let primitives = 0;
  for (const mesh of gltf.meshes || []) {
    for (const p of mesh.primitives || []) {
      primitives++;
      const vcount = acc[p.attributes?.POSITION]?.count || 0;
      vertices += vcount;
      const mode = p.mode ?? 4;
      const n = p.indices != null ? acc[p.indices].count : vcount;
      if (mode === 4) triangles += Math.floor(n / 3);
      else if (mode === 5 || mode === 6) triangles += Math.max(0, n - 2);
    }
  }

  const textures = (gltf.images || []).map((img) => {
    if (img.bufferView == null) return { mimeType: img.mimeType, size: null };
    const bv = gltf.bufferViews[img.bufferView];
    const bytes = glb.subarray(binStart + (bv.byteOffset || 0), binStart + (bv.byteOffset || 0) + bv.byteLength);
    return { mimeType: img.mimeType, bytes: bv.byteLength, ...imageSize(bytes, img.mimeType) };
  });

  // Bounding box from POSITION min/max (for checking scale and orientation).
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const mesh of gltf.meshes || []) {
    for (const p of mesh.primitives || []) {
      const a = acc[p.attributes?.POSITION];
      if (a?.min && a?.max) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], a.min[k]); max[k] = Math.max(max[k], a.max[k]); }
    }
  }
  const size = min[0] === Infinity ? null : max.map((v, k) => +(v - min[k]).toFixed(3));

  return {
    bytes: glb.length,
    meshes: (gltf.meshes || []).length,
    primitives,
    vertices,
    triangles,
    materials: (gltf.materials || []).length,
    textures,
    boundingBox: size,
    extensions: gltf.extensionsUsed || []
  };
}

// ---- run -----------------------------------------------------------------

const mb = (n) => (n / 1024 / 1024).toFixed(2) + ' MB';
const secs = (ms) => (ms / 1000).toFixed(0) + ' s';

async function runOne(file) {
  const name = path.basename(file, path.extname(file));
  const mimeType = MIME[path.extname(file).toLowerCase()];
  const image = `data:${mimeType};base64,${(await fs.readFile(file)).toString('base64')}`;
  const result = { file: path.basename(file), name };
  const t0 = Date.now();
  const stages = [];

  try {
    const { job } = await api('POST', '/api/generate', {
      provider: 'trellis',
      mode: 'image',
      prompt: name.replace(/^\d+_/, '').replace(/_/g, ' '),
      image
    });
    process.stdout.write(`  job ${job.id}\n`);

    let current = job;
    let lastStage = '';
    while (current.status === 'queued' || current.status === 'running') {
      if (Date.now() - t0 > JOB_TIMEOUT_MS) throw new Error('Gave up waiting after 12 minutes');
      await sleep(POLL_MS);
      current = (await api('GET', `/api/generate/jobs/${job.id}`)).job;
      if (current.stage !== lastStage) {
        stages.push({ stage: current.stage, atMs: Date.now() - t0 });
        process.stdout.write(`  ${secs(Date.now() - t0).padStart(5)}  ${current.stage} (${current.progress}%)\n`);
        lastStage = current.stage;
      }
    }

    result.totalMs = Date.now() - t0;
    result.stages = stages;
    if (current.status !== 'done') throw new Error(current.error || `Job ended as ${current.status}`);

    result.assetId = current.assetId;
    result.url = `${API}/api/generated/${current.assetId}.glb`;
    const res = await fetch(result.url);
    if (!res.ok) throw new Error(`Download failed: ${res.status}`);
    result.glb = measureGlb(Buffer.from(await res.arrayBuffer()));

    const maxTex = Math.max(0, ...result.glb.textures.map((t) => Math.max(t.width || 0, t.height || 0)));
    result.questOk = result.glb.triangles <= QUEST_TRIANGLES && maxTex <= QUEST_TEXTURE;
    result.ok = true;
  } catch (err) {
    result.ok = false;
    result.totalMs = Date.now() - t0;
    result.stages = stages;
    result.error = err.message;
  }
  return result;
}

function report(results, startedAt) {
  const lines = [
    `# TRELLIS image-to-3D test`,
    ``,
    `Run ${startedAt} against ${API}. Space and settings come from .env (TRELLIS_SPACE, TRELLIS_TEXTURE_SIZE, TRELLIS_MESH_SIMPLIFY).`,
    `Quest check: at most ${QUEST_TRIANGLES.toLocaleString()} triangles and textures at most ${QUEST_TEXTURE}px.`,
    ``,
    `| Picture | Result | Time | Triangles | Vertices | Textures | File size | Bounding box (x, y, z) | Quest OK |`,
    `|---|---|---|---|---|---|---|---|---|`
  ];
  for (const r of results) {
    if (!r.ok) {
      lines.push(`| ${r.file} | Failed: ${r.error} | ${secs(r.totalMs)} | | | | | | |`);
      continue;
    }
    const tex = r.glb.textures.map((t) => (t.width ? `${t.width}×${t.height}` : '?')).join(', ') || 'none';
    lines.push(
      `| ${r.file} | Done (${r.assetId}) | ${secs(r.totalMs)} | ${r.glb.triangles.toLocaleString()} | ${r.glb.vertices.toLocaleString()} | ${tex} | ${mb(r.glb.bytes)} | ${r.glb.boundingBox?.join(', ') ?? '?'} | ${r.questOk ? 'yes' : 'no'} |`
    );
  }
  const done = results.filter((r) => r.ok);
  if (done.length) {
    const avg = (f) => done.reduce((s, r) => s + f(r), 0) / done.length;
    lines.push(
      ``,
      `**Summary:** ${done.length}/${results.length} succeeded. Mean time ${secs(avg((r) => r.totalMs))}, ` +
        `mean ${Math.round(avg((r) => r.glb.triangles)).toLocaleString()} triangles, mean size ${mb(avg((r) => r.glb.bytes))}.`
    );
  }
  lines.push(``, `## Stage timings`, ``);
  for (const r of results) {
    lines.push(`- **${r.file}**: ` + (r.stages.map((s) => `${s.stage} @ ${secs(s.atMs)}`).join(' → ') || 'none'));
  }
  lines.push(``, `## Look at each model`, ``, `Open the editor, find each one under "You made" in the prompt panel, and note:`, ``);
  lines.push(`- Does it look like the picture from the front? From behind (TRELLIS has to guess the back)?`);
  lines.push(`- Is it upright and a sensible size next to the built-in objects?`);
  lines.push(`- Any holes, floating bits, or white background baked into the model?`);
  return lines.join('\n') + '\n';
}

async function main() {
  const filters = process.argv.slice(2).map((f) => f.toLowerCase());
  const files = (await fs.readdir(IMAGE_DIR))
    .filter((f) => MIME[path.extname(f).toLowerCase()])
    .filter((f) => !filters.length || filters.some((x) => f.toLowerCase().includes(x)))
    .sort()
    .map((f) => path.join(IMAGE_DIR, f));
  if (!files.length) throw new Error(`No pictures found in ${IMAGE_DIR}`);

  const { providers } = await api('GET', '/api/generate/providers').catch((err) => {
    throw new Error(`Backend not reachable at ${API}. Is "npm run server" running?\n${err.message}`);
  });
  const trellis = providers.find((p) => p.id === 'trellis');
  if (!trellis?.available) throw new Error(`TRELLIS is not available: ${trellis?.reason || 'not listed'}`);

  const startedAt = new Date().toISOString();
  const results = [];
  for (const file of files) {
    console.log(`\n▶ ${path.basename(file)}`);
    const r = await runOne(file);
    console.log(r.ok ? `  ✓ ${secs(r.totalMs)}, ${r.glb.triangles.toLocaleString()} triangles, ${mb(r.glb.bytes)}` : `  ✗ ${r.error}`);
    results.push(r);
  }

  await fs.mkdir(RESULT_DIR, { recursive: true });
  const stamp = startedAt.replace(/[:.]/g, '-').slice(0, 19);
  const md = report(results, startedAt);
  await fs.writeFile(path.join(RESULT_DIR, `trellis-${stamp}.md`), md);
  await fs.writeFile(path.join(RESULT_DIR, `trellis-${stamp}.json`), JSON.stringify({ startedAt, api: API, results }, null, 2));
  console.log('\n' + md);
  console.log(`Saved to test/results/trellis-${stamp}.md`);
}

main().catch((err) => {
  console.error('\n' + err.message);
  process.exit(1);
});
