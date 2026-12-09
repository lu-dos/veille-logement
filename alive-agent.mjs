// Agent PC « annonces disparues » : Leboncoin, Jinka et PAP ne se verifient que
// depuis le Brave du PC. Il demande au VPS la liste des annonces affichees (toutes,
// aimees / vues / postulees / ecartees comprises), ouvre chacune, et signale celles
// qui n'existent plus. Le VPS les retire au tour suivant.
//
// Prudence : une page illisible (captcha, reseau) ne compte jamais ; il faut
// STRIKES constats « disparue » consecutifs (lib/alive.mjs).
// Aucune fenetre : voir alive-agent.vbs (wscript, fenetre cachee).
import { readFile, writeFile, appendFile, mkdir, rm } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { openTab, cdpAlive } from './lib/cdp.mjs';
import { probeBrowser, combine, record, loadLedger, saveLedger } from './lib/alive.mjs';

const ROOT = import.meta.dirname;
const CFG = JSON.parse(await readFile(path.join(ROOT, 'config.json'), 'utf8'));
const BASE = String(process.env.ALIVE_BASE || CFG.scan?.pcBase || '').replace(/\/$/, '');
const CACHE = path.join(ROOT, '.cache');
const LOG = path.join(CACHE, 'alive-agent.log');
const LOCK = path.join(CACHE, 'alive-agent.lock');
const PER_RUN = Number(process.env.ALIVE_PER_RUN || 40);

if (!BASE) process.exit(0);

async function log(...args) {
  const line = `${new Date().toISOString()} ${args.join(' ')}`;
  try {
    await mkdir(CACHE, { recursive: true });
    try { if (statSync(LOG).size > 300 * 1024) await writeFile(LOG, (await readFile(LOG, 'utf8')).slice(-40 * 1024)); } catch {}
    await appendFile(LOG, line + '\n');
  } catch {}
  if (process.env.ALIVE_VERBOSE) console.log(line);
}

async function main() {
  if (existsSync(LOCK) && Date.now() - Number(await readFile(LOCK, 'utf8').catch(() => 0)) < 15 * 60 * 1000) return;
  await mkdir(CACHE, { recursive: true });
  await writeFile(LOCK, String(Date.now()));
  let tab;
  try {
    const r = await fetch(BASE + '/alive-list', { signal: AbortSignal.timeout(10000), cache: 'no-store' });
    if (!r.ok) throw new Error(`GET /alive-list -> ${r.status}`);
    const list = await r.json();
    if (!list.length) return;

    if (!(await cdpAlive())) {
      await log('Brave sans CDP, lancement');
      try {
        const cli = path.join(process.env.USERPROFILE || 'C:/Users/Ludo', '.local', 'bin', 'brave-cli.cmd');
        execFileSync(cli, ['open', 'about:blank'], { stdio: 'ignore', shell: true, timeout: 90000 });
      } catch {}
      await new Promise((r) => setTimeout(r, 4000));
      if (!(await cdpAlive())) throw new Error('Brave CDP injoignable sur 9222');
    }

    const ledger = await loadLedger(CACHE, 'alive-pc-ledger.json');
    const ids = new Set(list.map((a) => a.id));
    for (const id of Object.keys(ledger)) if (!ids.has(id)) delete ledger[id];
    const batch = [...list].sort((x, y) => (ledger[x.id]?.checkedAt || 0) - (ledger[y.id]?.checkedAt || 0)).slice(0, PER_RUN);

    tab = await openTab('about:blank', { background: true });
    const gone = [];
    const doubtful = [];
    let alive = 0, unknown = 0;
    for (const a of batch) {
      const v = combine(await (async () => {
        const out = [];
        for (const url of a.urls) out.push(await probeBrowser(tab, url));
        return out;
      })());
      if (v === 'alive') alive++;
      else if (v === 'unknown') unknown++;
      else doubtful.push(a);
      record(ledger, a.id, v === 'gone' ? 'unknown' : v);
    }
    // « disparue » exige deux constats espaces : on revoit chaque suspecte apres
    // la fin du lot, et une seule page vivante ou illisible suffit a la garder.
    if (doubtful.length) {
      await new Promise((r) => setTimeout(r, 20000));
      for (const a of doubtful) {
        const again = [];
        for (const url of a.urls) again.push(await probeBrowser(tab, url));
        if (combine(again) === 'gone') gone.push(a.id);
        else unknown++;
      }
    }
    await saveLedger(CACHE, ledger, 'alive-pc-ledger.json');
    await log(`${batch.length}/${list.length} sondees : ${alive} en ligne, ${unknown} illisibles, ${gone.length} disparues`);

    if (gone.length) {
      const p = await fetch(BASE + '/alive-result', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gone }),
        signal: AbortSignal.timeout(30000),
      });
      if (!p.ok) throw new Error(`POST /alive-result -> ${p.status}`);
      await log('signalees au VPS :', gone.join(','));
    }
  } catch (e) {
    await log('echec:', e.message);
  } finally {
    try { await tab?.close(); } catch {}
    await rm(LOCK, { force: true });
  }
}

main().catch((e) => { log('fatal:', e.message).finally(() => process.exit(1)); });
