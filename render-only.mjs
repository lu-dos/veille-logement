// Re-genere rapport.html depuis le store deja collecte (pas de reseau, pas de Brave).
// Utile pour iterer sur le template sans attendre une collecte complete.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renderReport } from './lib/report.mjs';
import { buildLive } from './lib/live.mjs';
import { hardFilter } from './lib/score.mjs';

const ROOT = import.meta.dirname;
const CFG = JSON.parse(await readFile(path.join(ROOT, 'config.json'), 'utf8'));
const store = JSON.parse(await readFile(path.join(ROOT, '.cache', 'store.json'), 'utf8'));
let last = {};
try { last = JSON.parse(await readFile(path.join(ROOT, '.cache', 'last-run.json'), 'utf8')); } catch {}

const all = Object.values(store).filter((a) => a && a.scored);
// Meme filtre dur que run.mjs : le rendu seul ne doit pas réafficher une annonce
// qui ne passe plus (surface, DPE/GES, budget...).
const affichables = all.filter((a) => hardFilter(a, CFG).length === 0);
const matches = affichables.filter((a) => a.bucket === 'match').sort((x, y) => y.score - x.score);
const maybes = affichables.filter((a) => a.bucket === 'maybe').sort((x, y) => y.score - x.score);
const softRejected = affichables
  .filter((a) => a.bucket !== 'match' && a.bucket !== 'maybe')
  .sort((x, y) => String(y.publishedAt || '').localeCompare(String(x.publishedAt || '')) || y.score - x.score);
const rejected = last.rejected || [];

await writeFile(
  path.join(ROOT, 'rapport.html'),
  renderReport({
    cfg: CFG,
    matches,
    maybes,
    rejected,
    softRejected,
    ranAt: new Date(),
    live: buildLive({ cfg: CFG, ads: all }),
  }),
);
console.log(`${matches.length} retenus | ${maybes.length} en hesitation | ${rejected.length} ecartes`);
