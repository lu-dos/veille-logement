// Agent PC du bouton « Tout chercher ».
//
// Lance par une tache planifiee toutes les minutes, sans fenetre. Il demande au
// VPS s'il y a un job en attente ; s'il n'y en a pas, il sort en moins d'une
// seconde. S'il y en a un, il collecte les deux sources qui exigent la session
// Brave du PC (LeBonCoin et Jinka) et renvoie les annonces au VPS, qui publie.
//
// Aucune fenetre CMD : voir pc-agent.vbs (wscript, fenetre cachee).
import { readFile, writeFile, mkdir, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { openTab, cdpAlive } from './lib/cdp.mjs';
import { collect } from './lib/leboncoin.mjs';
import { collectJinka } from './lib/jinka.mjs';

const ROOT = import.meta.dirname;
const CFG = JSON.parse(await readFile(path.join(ROOT, 'config.json'), 'utf8'));
const BASE = String(CFG.scan?.pcBase || '').replace(/\/$/, '');
const URL = BASE;
const STATE = path.join(ROOT, '.cache');
const LOG = path.join(STATE, 'pc-agent.log');
const LOCK = path.join(STATE, 'pc-agent.lock');

if (!BASE) process.exit(0);

async function log(...args) {
  const line = `${new Date().toISOString()} ${args.join(' ')}`;
  try {
    await mkdir(STATE, { recursive: true });
    // le journal ne doit pas grossir sans fin (une ligne par minute au pire)
    try {
      const st = await stat(LOG);
      if (st.size > 400 * 1024) {
        const txt = await readFile(LOG, 'utf8');
        await writeFile(LOG, txt.slice(-60 * 1024));
      }
    } catch {}
    await writeFile(LOG, line + '\n', { flag: 'a' });
  } catch {}
  if (process.env.PC_AGENT_VERBOSE) console.log(line);
}

async function get(url, timeoutMs = 8000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
  if (r.status === 204) return null;
  if (!r.ok) throw new Error(`GET ${url} -> ${r.status}`);
  return r.json();
}

async function post(url, body, timeoutMs = 30000) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`POST ${url} -> ${r.status}`);
  return r.json();
}

async function main() {
  // un seul agent a la fois
  if (existsSync(LOCK)) {
    const age = Date.now() - Number(await readFile(LOCK, 'utf8').catch(() => 0));
    if (age < 10 * 60 * 1000) return;
  }
  await mkdir(STATE, { recursive: true });
  await writeFile(LOCK, String(Date.now()));
  try {
    // marqueur de vie : le rapport sait ainsi si le PC est joignable
    get(URL + '/pc-alive', 4000).catch(() => {});

    const job = await get(URL + '/pc-next');
    if (!job) return;
    await log('job', job.id, 'recu');

    if (!(await cdpAlive())) {
      await log('Brave sans CDP, lancement');
      try {
        // chemin absolu : la tache planifiee n'a pas ~/.local/bin dans son PATH
        const cli = path.join(process.env.USERPROFILE || 'C:/Users/Ludo', '.local', 'bin', 'brave-cli.cmd');
        execFileSync(cli, ['open', 'about:blank'], { stdio: 'ignore', shell: true, timeout: 90000 });
      } catch (e) {
        await log('brave-cli:', e.message.slice(0, 200));
      }
      await new Promise((r) => setTimeout(r, 4000));
      if (!(await cdpAlive())) throw new Error('Brave CDP injoignable sur 9222');
    }

    const ads = [];
    const sources = [];

    // LeBonCoin : la seule source que le VPS ne peut pas voir (DataDome sur son IP).
    try {
      const tab = await openTab('about:blank', { background: true });
      try {
        const l = await collect(tab, CFG.zones, (...a) => log('[lbc]', ...a));
        ads.push(...l);
        sources.push('leboncoin');
        await log('leboncoin', l.length, 'annonces');
      } finally {
        await tab.close();
      }
    } catch (e) {
      await log('leboncoin echec:', e.message);
    }

    // Jinka : l'alerte « coloc la fame » et ses agences.
    try {
      const j = await collectJinka(CFG, (...a) => log('[jinka]', ...a));
      ads.push(...j);
      sources.push('jinka');
      await log('jinka', j.length, 'annonces');
    } catch (e) {
      await log('jinka echec:', e.message);
    }

    if (!ads.length) throw new Error('aucune annonce collectee');
    await post(URL + '/pc-result', { id: job.id, sources, ads, stats: { leboncoin: ads.filter((a) => a.source === 'leboncoin').length, jinka: ads.filter((a) => a.source === 'jinka').length } });
    await log('envoye', ads.length, 'annonces', sources.join('+'));
  } catch (e) {
    await log('echec:', e.message);
    try { await post(URL + '/pc-status', { ok: false, error: e.message }); } catch {}
  } finally {
    await rm(LOCK, { force: true });
  }
}

main().catch((e) => {
  log('fatal:', e.message).finally(() => process.exit(1));
});
