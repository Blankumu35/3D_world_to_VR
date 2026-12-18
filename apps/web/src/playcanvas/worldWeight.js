// How heavy a world is for a headset: how much detail it has (triangles),
// how many separate parts the graphics card draws (draw calls), and how much
// memory its pictures take (textures). The editor shows it as a green /
// amber / red meter (WeightMeter), so a world can be kept light enough to
// run smoothly on a Quest before anyone puts the headset on.
//
// The limits below are PROVISIONAL starting points for a Quest 3 running
// WebXR in its browser. Objective O1 (the Quest performance budget) is to
// measure the real ones on the headset; replace these numbers with those.

import * as pc from 'playcanvas';

export const WORLD_BUDGET = {
  // [up to this is light, up to this is getting heavy]; above is too heavy.
  triangles: [300_000, 750_000],
  drawCalls: [150, 300],
  textureMB: [256, 512]
};

export const LEVELS = ['light', 'heavy', 'tooHeavy'];

const levelOf = (value, [ok, max]) => (value <= ok ? 0 : value <= max ? 1 : 2);

/** Every texture a material uses (diffuseMap, normalMap, ...). */
function texturesOf(material, into) {
  if (!material) return;
  for (const key in material) {
    if (!key.endsWith('Map') && !key.endsWith('map')) continue;
    let value;
    try { value = material[key]; } catch { continue; }
    if (value instanceof pc.Texture) into.add(value);
  }
}

/**
 * Measures one thing: its entity's visible mesh instances.
 * @returns {{ triangles: number, drawCalls: number, textures: Set<pc.Texture> }}
 */
export function measureEntity(entity) {
  let triangles = 0;
  let drawCalls = 0;
  const textures = new Set();
  for (const render of entity.findComponents('render')) {
    if (!render.enabled || !render.entity.enabled) continue;
    for (const mi of render.meshInstances || []) {
      if (!mi.visible) continue;
      const prim = mi.mesh?.primitive?.[0];
      if (prim && prim.type === pc.PRIMITIVE_TRIANGLES) triangles += Math.floor(prim.count / 3);
      else if (prim && (prim.type === pc.PRIMITIVE_TRISTRIP || prim.type === pc.PRIMITIVE_TRIFAN)) triangles += Math.max(0, prim.count - 2);
      drawCalls += 1;
      texturesOf(mi.material, textures);
    }
  }
  return { triangles, drawCalls, textures };
}

const textureBytes = (t) => {
  const size = Number(t.gpuSize);
  return Number.isFinite(size) && size > 0 ? size : (t.width || 0) * (t.height || 0) * 4;
};

/**
 * Adds up a world. `things` is [{ id, name, entity }].
 * @returns {{ level, triangles, drawCalls, textureMB, parts: {triangles, drawCalls, textureMB}, heaviest: [{ id, name, share }] }}
 */
export function measureWorld(things) {
  let triangles = 0;
  let drawCalls = 0;
  const all = new Set();
  const per = [];
  for (const { id, name, entity } of things) {
    if (!entity) continue;
    const m = measureEntity(entity);
    triangles += m.triangles;
    drawCalls += m.drawCalls;
    m.textures.forEach((t) => all.add(t));
    let bytes = 0;
    m.textures.forEach((t) => { bytes += textureBytes(t); });
    per.push({ id, name, triangles: m.triangles, drawCalls: m.drawCalls, textureMB: bytes / 2 ** 20 });
  }
  let bytes = 0;
  all.forEach((t) => { bytes += textureBytes(t); });
  const textureMB = bytes / 2 ** 20;

  const parts = {
    triangles: levelOf(triangles, WORLD_BUDGET.triangles),
    drawCalls: levelOf(drawCalls, WORLD_BUDGET.drawCalls),
    textureMB: levelOf(textureMB, WORLD_BUDGET.textureMB)
  };
  const level = Math.max(parts.triangles, parts.drawCalls, parts.textureMB);

  // How much of the load each thing is: its biggest share of any of the
  // three limits it uses, as a fraction of that limit's "light" value.
  const weight = (p) => Math.max(
    p.triangles / WORLD_BUDGET.triangles[0],
    p.drawCalls / WORLD_BUDGET.drawCalls[0],
    p.textureMB / WORLD_BUDGET.textureMB[0]
  );
  const total = per.reduce((s, p) => s + weight(p), 0) || 1;
  const heaviest = per
    .map((p) => ({ id: p.id, name: p.name, share: weight(p) / total }))
    .sort((a, b) => b.share - a.share)
    .slice(0, 3)
    .filter((p) => p.share > 0.05);

  return { level: LEVELS[level], triangles, drawCalls, textureMB, parts, heaviest };
}
