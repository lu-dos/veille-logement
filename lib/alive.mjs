// Annonces disparues : une annonce qui n'existe plus chez la source est retiree de
// coloc-hunter, qu'elle soit aimee, vue, postulee, ecartee ou sans interet.
//
// Trois pieces :
//   - sonde par source (cette lib) : 'alive' | 'gone' | 'unknown'. Dans le doute
//     (captcha, erreur reseau, page inattendue) on repond 'unknown', jamais 'gone' ;
//   - registre de sondes (ledger) : une annonce n'est declaree disparue qu'apres
//     STRIKES constats consecutifs, pour qu'un hoquet du site ne supprime rien ;
//   - pierre tombale (gone.json) : id -> date. Une annonce disparue ne revient pas,
//     meme si un vieux paquet PC la contient encore ; seule une collecte fraiche
//     qui la revoit (alerte Jinka, paquet PC de moins d'une heure) la ressuscite.
//
// Bien'ici et Citya se sondent depuis le VPS (API JSON / sitemap). Leboncoin, Jinka
// et PAP exigent le Brave du PC : voir alive-agent.mjs.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const STRIKES = 2;

const readJson = async (file, fallback) => {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
};

export const loadGone = (dir) => readJson(path.join(dir, 'gone.json'), {});
export const loadLedger = (dir, name = 'alive-ledger.json') => readJson(path.join(dir, name), {});
export const saveLedger = (dir, ledger, name = 'alive-ledger.json') =>
  writeFile(path.join(dir, name), JSON.stringify(ledger));

export async function markGone(dir, ids, via) {
  if (!ids.length) return;
  const gone = await loadGone(dir);
  const at = new Date().toISOString();
  for (const id of ids) if (!gone[id]) gone[id] = { at, via };
  await writeFile(path.join(dir, 'gone.json'), JSON.stringify(gone));
}

// Enregistre un resultat de sonde et dit si l'annonce est desormais confirmee disparue.
export function record(ledger, id, verdict) {
  const e = ledger[id] || { strikes: 0, checkedAt: 0 };
  e.checkedAt = Date.now();
  if (verdict === 'gone') e.strikes += 1;
  else if (verdict === 'alive') e.strikes = 0;
  ledger[id] = e;
  return e.strikes >= STRIKES;
}

// ---- Bien'ici : l'API par identifiant repond 404 pour une annonce retiree.
export async function probeBienici(id) {
  const ref = String(id).replace(/^bc-/, '');
  try {
    const r = await fetch('https://www.bienici.com/realEstateAd.json?id=' + encodeURIComponent(ref), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (r.status === 404) return 'gone';
    if (r.ok) return 'alive';
  } catch {}
  return 'unknown';
}

// ---- Navigateur (Brave) : classe la page ouverte d'apres son titre et son URL finale.
export function classifyPage(url, { href = '', title = '' }) {
  const t = String(title);
  if (/leboncoin\.fr/.test(url)) {
    if (/annonce introuvable/i.test(t)) return 'gone';
    if (/\/ad\/locations\/\d+/.test(href) && t && !/un instant|just a moment|datadome/i.test(t)) return 'alive';
    return 'unknown';
  }
  if (/jinka\.fr/.test(url)) {
    if (/^annonce expir/i.test(t)) return 'gone';
    if (/jinka/i.test(t) && /\/ad\//.test(href)) return 'alive';
    return 'unknown';
  }
  if (/pap\.fr/.test(url)) {
    if (/un instant|just a moment/i.test(t)) return 'unknown';
    const id = (/-r(\d+)$/.exec(url) || [])[1];
    if (id && new RegExp('-r' + id + '(?:$|[?#/])').test(href)) return 'alive';
    // PAP renvoie vers la liste des locations de la commune quand la fiche est retiree
    if (/\/annonce\/locations-/.test(href)) return 'gone';
    return 'unknown';
  }
  return 'unknown';
}

export async function probeBrowser(tab, url) {
  for (let essai = 0; essai < 2; essai++) {
    try {
      await tab.goto(url, { waitMs: essai ? 6500 : 3500 });
      const r = JSON.parse(await tab.page.evaluate('JSON.stringify({href:location.href,title:document.title})'));
      const v = classifyPage(url, r);
      if (v !== 'unknown') return v;
    } catch {}
  }
  return 'unknown';
}

// Une annonce a une ou deux URL (fusion Leboncoin + Jinka). Disparue seulement si
// toutes ses pages le disent ; une seule page vivante suffit a la garder.
export function combine(verdicts) {
  if (verdicts.includes('alive')) return 'alive';
  if (verdicts.length && verdicts.every((v) => v === 'gone')) return 'gone';
  return 'unknown';
}
