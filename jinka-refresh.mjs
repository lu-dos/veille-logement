// Rafraichissement Jinka periodique depuis le PC.
//
// Le bouton « Tout chercher » ne collecte que sur clic : sans clic, Jinka (et
// LeBonCoin) ne sont plus relus, et la page vieillit. Cette tache relit la seule
// alerte Jinka dans le Brave de l'utilisateur toutes les 30 minutes et pousse le
// paquet au VPS, qui fusionne et republie si le contenu change.
//
// Aucune fenetre : voir jinka-refresh.vbs (wscript, fenetre cachee).
import { readFile, writeFile, appendFile, mkdir, rm } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { cdpAlive } from './lib/cdp.mjs';
import { collectJinka } from './lib/jinka.mjs';

const ROOT = import.meta.dirname;
const CFG = JSON.parse(await readFile(path.join(ROOT, 'config.json'), 'utf8'));
const BASE = String(CFG.scan?.pcBase || '').replace(/\/$/, '');
const CACHE = path.join(ROOT, '.cache');
const LOG = path.join(CACHE, 'jinka-refresh.log');
const LOCK = path.join(CACHE, 'jinka-refresh.lock');

if (!BASE) process.exit(0);

async function log(...args) {
  const line = `${new Date().toISOString()} ${args.join(' ')}`;
  try {
    await mkdir(CACHE, { recursive: true });
    try {
      if (statSync(LOG).size > 300 * 1024) await writeFile(LOG, (await readFile(LOG, 'utf8')).slice(-40 * 1024));
    } catch {}
    await appendFile(LOG, line + '\n');
  } catch {}
  if (process.env.JINKA_REFRESH_VERBOSE) console.log(line);
}

async function main() {
  if (existsSync(LOCK)) {
    const age = Date.now() - Number(await readFile(LOCK, 'utf8').catch(() => 0));
    if (age < 8 * 60 * 1000) return;
  }
  await mkdir(CACHE, { recursive: true });
  await writeFile(LOCK, String(Date.now()));
  try {
    if (!(await cdpAlive())) {
      await log('Brave sans CDP, lancement');
      try {
        execFileSync('brave-cli', ['open', 'about:blank'], { stdio: 'ignore', shell: true, timeout: 90000 });
      } catch {}
      await new Promise((r) => setTimeout(r, 4000));
      if (!(await cdpAlive())) throw new Error('Brave CDP injoignable sur 9222');
    }

    const ads = await collectJinka(CFG, (...a) => log('[jinka]', ...a));
    if (!ads.length) throw new Error('aucune annonce Jinka');

    const r = await fetch(BASE + '/pc-result', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'jinka-' + Date.now().toString(36), sources: ['jinka'], ads, stats: { jinka: ads.length } }),
      signal: AbortSignal.timeout(60000),
    });
    if (!r.ok) throw new Error(`POST /pc-result -> ${r.status}`);
    const out = await r.json();
    await log('envoye', ads.length, 'annonces Jinka, VPS en a', out.ads);
  } catch (e) {
    await log('echec:', e.message);
    try {
      await fetch(BASE + '/pc-status', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: false, error: 'jinka-refresh: ' + e.message }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {}
  } finally {
    await rm(LOCK, { force: true });
  }
}

main().catch((e) => {
  log('fatal:', e.message).finally(() => process.exit(1));
});
