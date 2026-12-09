#!/usr/bin/env node
// coloc-hunter — surveille les annonces de location dans les zones utiles
// (Pasteur 75015 + Orsay 91400) et pousse les bonnes sur le telephone.
// Trois seaux : retenus / hesitation / ecartes. Aucune colocation.

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { openTab, cdpAlive } from './lib/cdp.mjs';
import { openPlaywrightTab } from './lib/pw.mjs';
import { collect } from './lib/leboncoin.mjs';
import { collectPap } from './lib/pap.mjs';
import { collectCitya, sitemapUrls } from './lib/agences.mjs';
import { loadGone, markGone, loadLedger, saveLedger, record, probeBienici } from './lib/alive.mjs';
import { collectBienici } from './lib/bienici.mjs';
import { loadCache, saveCache, geocode } from './lib/geo.mjs';
import { hardFilter, scoreAd } from './lib/score.mjs';
import { notify } from './lib/notify.mjs';
import { serverBaseInfo, adActions, openUrl } from './lib/lan.mjs';
import { renderReport } from './lib/report.mjs';
import { taillesChambres, resumeChambres } from './lib/chambres.mjs';
import { withEnergy } from './lib/dpe.mjs';
import { buildLive } from './lib/live.mjs';
import { publish, publishLocal, PAGES_URL } from './publish.mjs';

const ROOT = import.meta.dirname;
const CFG = JSON.parse(await readFile(path.join(ROOT, 'config.json'), 'utf8'));
// Le topic ntfy vit dans un secret GitHub cote runner : il ne doit pas etre public.
if (process.env.NTFY_TOPIC) CFG.notify.topic = process.env.NTFY_TOPIC;
const STATE_DIR = path.join(ROOT, process.env.STATE_DIR || '.cache');
const STORE_FILE = path.join(STATE_DIR, 'store.json');
const OUT_FILE = path.join(STATE_DIR, 'last-run.json');

const args = new Set(process.argv.slice(2));
const NO_NOTIFY = args.has('--no-notify');
const DRY = args.has('--dry');
// Sans navigateur : on ne touche pas a Brave (ni Leboncoin ni PAP), seule la source
// JSON Bien'ici tourne. C'est le mode utilise sur un runner GitHub, PC eteint.
const NO_BROWSER = args.has('--no-browser') || process.env.NO_BROWSER === '1';
const NO_PUBLISH = args.has('--no-publish');
// VPS : Chromium local (Playwright) au lieu du Brave du PC. PAP y repond, Leboncoin non.
const PW = process.env.PW === '1';
const NO_LEBONCOIN = process.env.NO_LEBONCOIN === '1';
// Pas de serveur local joignable (VPS, runner) : les boutons des notifications
// renvoient vers la page publiee au lieu d'une adresse du reseau local.
const NO_SERVER = NO_BROWSER || process.env.NO_SERVER === '1';

const strip = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const log = (...a) => console.log(...a.map(strip));

async function loadJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx], idx);
      }
    }),
  );
  return out;
}

const fmtTravel = (t) =>
  `Pasteur ${t.pasteur == null ? '?' : t.pasteur + ' min'} / Orsay ${t.orsay == null ? '?' : t.orsay + ' min'}` +
  (t.carEtrechy == null ? '' : ` / Etrechy ${t.carEtrechy} min`);

function buildMessage(a, prefix) {
  const eurM2 = a.surface ? (a.price / a.surface).toFixed(1) : '?';
  const nomSite = { leboncoin: 'Leboncoin', pap: 'PAP', bienici: "Bien'ici", citya: 'Citya' };
  const principal = a.primarySource || (a.source === 'les deux' ? 'leboncoin' : a.source) || 'leboncoin';
  const sites = [nomSite[principal] || principal];
  if (a.otherSource && a.otherSource !== principal) sites.push(nomSite[a.otherSource] || a.otherSource);
  const lines = [
    `${prefix}${a.subject}`,
    '',
    `Logement entier : ${a.price} EUR/mois (${a.surface ?? '?'} m2, ${eurM2} EUR/m2)`,
    `${a.rooms ?? '?'} pieces, ${a.bedrooms ?? '?'} chambres`,
    ...(resumeChambres(taillesChambres(a.description || a.body), a.bedrooms)
      ? [`chambres : ${resumeChambres(taillesChambres(a.description || a.body), a.bedrooms)}`]
      : []),
    ...(a.dpe || a.ges ? [`DPE ${a.dpe || '?'} / GES ${a.ges || '?'}`] : []),
    fmtTravel(a.travel),
    `zone: ${a.zone}`,
    `site: ${sites.join(' + ')}`,
  ];
  if (a.flags?.length) {
    lines.push('', 'A verifier :');
    for (const f of a.flags) lines.push(`- ${f}`);
  }
  // lien direct garde dans le texte : secours si le tunnel est indisponible
  lines.push('', `ouvrir : ${a.url}`);
  return lines.join('\n');
}

async function main() {
  await mkdir(STATE_DIR, { recursive: true });
  const lockFile = path.join(STATE_DIR, 'run.lock');
  if (existsSync(lockFile)) {
    const age = Date.now() - Number(await readFile(lockFile, 'utf8').catch(() => 0));
    if (age < 15 * 60 * 1000) {
      log('run deja en cours, on saute ce tour');
      return;
    }
  }
  await writeFile(lockFile, String(Date.now()));
  try {
    await run();
  } finally {
    await rm(lockFile, { force: true });
  }
}

async function run() {
  await loadCache();
  const store = await loadJson(STORE_FILE, {});

  // Sur le PC, la memoire publiee (VPS ou runner) complete la notre : une annonce
  // deja notifiee ailleurs ne repart pas sur le telephone. On ne reprend que les
  // drapeaux, jamais les annonces inconnues.
  if (!process.env.STATE_DIR) {
    const partage = path.join(ROOT, '.cache', 'pages', '.state', 'store.json');
    if (existsSync(partage)) {
      try {
        const autre = JSON.parse(await readFile(partage, 'utf8'));
        let n = 0;
        for (const [id, a] of Object.entries(autre)) {
          const mine = store[id];
          if (!mine) continue;
          if (a.notified && !mine.notified) { mine.notified = true; n++; }
          if (a.asked && !mine.asked) { mine.asked = true; n++; }
        }
        if (n) log(`  ${n} drapeau(x) de notification repris de la memoire publiee`);
      } catch {}
    }
  }

  if (!NO_BROWSER && !PW && !(await cdpAlive())) {
    log('Brave sans CDP - relance avec restauration de session...');
    try {
      execFileSync('brave-cli', ['open', 'about:blank'], { stdio: 'ignore', shell: true, timeout: 90000 });
    } catch {}
    await new Promise((r) => setTimeout(r, 3000));
    if (!(await cdpAlive())) {
      // Exception plutot que process.exit : le finally de main() doit liberer
      // run.lock, sinon les tours suivants sautent pendant 15 minutes.
      throw new Error('Brave CDP injoignable sur 9222 - lance: brave-cli open about:blank');
    }
  }

  log(`coloc-hunter ${new Date().toLocaleString('fr-FR')}${NO_BROWSER ? ' (sans navigateur)' : PW ? ' (Chromium local)' : ''}`);
  let ads = [];

  // Source 1 : Bien'ici, API JSON. Aucun navigateur, marche depuis n'importe quelle IP.
  if (CFG.sources?.bienici?.enabled !== false) {
    try {
      ads = await collectBienici(CFG, log);
    } catch (e) {
      log(`  bien'ici indisponible ce tour : ${e.message}`);
    }
  }

  // Sources 2 et 3 : Leboncoin et PAP, qui exigent un vrai navigateur.
  // Sur le PC c'est Brave (session reelle). Sur le VPS c'est Chromium + Playwright :
  // PAP y repond, Leboncoin bloque l'IP (DataDome) donc on l'ignore la-bas.
  if (!NO_BROWSER) {
    const tab = PW ? await openPlaywrightTab() : await openTab();
    try {
      if (!NO_LEBONCOIN) ads = ads.concat(await collect(tab, CFG.zones, log));
      else log('  Leboncoin ignore (IP datacenter refusee par le site)');
      // deuxieme source : PAP. Une source qui casse ne doit jamais tuer le tour.
      if (CFG.sources?.pap?.enabled !== false) {
        try {
          // PAP ne rend qu'une page par tour : on fait tourner les communes par
          // groupes, sinon les memes 15 annonces reviennent et le reste est invisible.
          const groupes = Math.max(1, CFG.sources?.pap?.groups ?? 4);
          const turnFile = path.join(STATE_DIR, 'pap-group.txt');
          const precedent = Number((await readFile(turnFile, 'utf8').catch(() => '0')).trim()) || 0;
          const groupe = ((precedent % groupes) + groupes) % groupes;
          await writeFile(turnFile, String((groupe + 1) % groupes));
          const pap = await collectPap(
            tab,
            {
              zones: CFG.zones,
              maxPrice: CFG.budget.max_total_eur,
              maxPages: CFG.sources?.pap?.maxPages ?? 2,
              group: groupe,
              groups: groupes,
            },
            log,
          );
          ads = ads.concat(pap);
        } catch (e) {
          log(`  PAP indisponible ce tour : ${e.message}`);
        }
      }
      // troisieme source : les reseaux d'agences (Citya). Le sitemap donne les
      // annonces, la fiche donne prix / surface / photos. Une source qui casse
      // ne doit jamais tuer le tour.
      if (CFG.sources?.citya?.enabled !== false) {
        try {
          const citya = await collectCitya(
            tab,
            {
              zones: CFG.zones,
              maxNew: CFG.sources?.citya?.maxNew ?? 6,
              cacheFile: path.join(STATE_DIR, 'citya-cache.json'),
            },
            log,
          );
          ads = ads.concat(citya);
        } catch (e) {
          log(`  Citya indisponible ce tour : ${e.message}`);
        }
      }
    } finally {
      await tab.close();
    }
  } else if (ads.length) {
    log('  Leboncoin et PAP ignores (mode sans navigateur)');
  }

  // Source 4 : annonces rapportees par le PC a la demande (LeBonCoin + Jinka).
  // Le PC les depose sur le VPS, qui les garde quelques heures : les tours
  // suivants les affichent encore sans relancer Brave.
  const pcPack = await loadJson(path.join(STATE_DIR, 'pc-ads.json'), null);
  // Annonces vues par les collecteurs du VPS a ce tour : elles sont fraiches par
  // definition. Le paquet PC, lui, peut avoir jusqu'a pcMaxAgeMin : au-dela
  // d'une heure, il ne prouve plus qu'une annonce est encore en ligne.
  const vpsSightings = new Set(ads.map((a) => a?.id).filter(Boolean));
  let pcPackFresh = false;
  if (pcPack?.ads?.length) {
    const ageMin = Math.round((Date.now() - new Date(pcPack.at).getTime()) / 60000);
    if (ageMin < (CFG.scan?.pcMaxAgeMin ?? 720)) {
      ads = ads.concat(pcPack.ads);
      pcPackFresh = ageMin <= 60;
      log(`  ${pcPack.ads.length} annonces PC a la demande (${(pcPack.sources || []).join('+')}, il y a ${ageMin} min)`);
    } else {
      log(`  annonces PC ignorees (${Math.round(ageMin / 60)} h : trop vieilles)`);
    }
  }

  // Annonces disparues : retirees de coloc-hunter, quel que soit leur etat
  // (aimee, vue, postulee, ecartee ou sans interet). Le PC signale Leboncoin,
  // Jinka et PAP (alive-agent.mjs) ; ici on sonde Bien'ici (API par id) et Citya
  // (sitemap). Deux constats consecutifs avant de supprimer (voir lib/alive.mjs).
  const gone = await loadGone(STATE_DIR);
  {
    const collectedIds = new Set(ads.map((a) => a?.id));
    const ledger = await loadLedger(STATE_DIR);
    const newlyGone = [];
    // Bien'ici : au plus 25 sondes par tour, les moins recemment verifiees d'abord.
    const bi = Object.values(store)
      .filter((a) => a && a.source === 'bienici' && !gone[a.id] && !collectedIds.has(a.id))
      .sort((x, y) => (ledger[x.id]?.checkedAt || 0) - (ledger[y.id]?.checkedAt || 0))
      .slice(0, 25);
    await pool(bi, 5, async (a) => {
      const v = await probeBienici(a.id);
      if (record(ledger, a.id, v)) newlyGone.push(a.id);
    });
    // Citya : une annonce absente d'un sitemap complet n'est plus en ligne.
    const cityaAds = Object.values(store).filter((a) => a && a.source === 'citya' && !gone[a.id] && !collectedIds.has(a.id));
    if (cityaAds.length) {
      try {
        const live = new Set(sitemapUrls());
        if (live.size > 500) {
          for (const a of cityaAds) if (record(ledger, a.id, live.has(a.url) ? 'alive' : 'gone')) newlyGone.push(a.id);
        }
      } catch (e) {
        log(`  sitemap Citya indisponible, pas de verification ce tour : ${e.message}`);
      }
    }
    // annonces revues dans la collecte : vivantes, on efface leurs constats
    for (const id of collectedIds) if (ledger[id]) ledger[id].strikes = 0;
    await saveLedger(STATE_DIR, ledger);
    if (newlyGone.length) {
      await markGone(STATE_DIR, newlyGone, 'vps');
      for (const id of newlyGone) gone[id] = { at: new Date().toISOString(), via: 'vps' };
    }
  }
  // Une annonce revue par sa source n'est pas disparue : l'alive-agent peut se
  // tromper (page illisible un jour de hoquet) et une agence peut retirer puis
  // relister la meme annonce. La collecte fraiche est une observation directe :
  // elle leve la pierre tombale, sinon l'annonce resterait invisible pour
  // toujours, meme apres « Tout chercher ».
  const freshSightings = new Set(vpsSightings);
  if (pcPackFresh) for (const a of pcPack.ads) if (a?.id) freshSightings.add(a.id);
  const ressuscitees = [];
  for (const id of freshSightings) if (gone[id]) { delete gone[id]; ressuscitees.push(id); }
  if (ressuscitees.length) {
    await writeFile(path.join(STATE_DIR, 'gone.json'), JSON.stringify(gone));
    log(`  ${ressuscitees.length} annonce(s) de retour (revue(s) en collecte), pierre tombale levee`);
  }
  // Une annonce disparue ne revient pas : on la retire de la collecte, de la
  // memoire et du suivi (le rapport ne l'affiche plus nulle part).
  const goneIds = Object.keys(gone);
  if (goneIds.length) {
    const avant = ads.length;
    ads = ads.filter((a) => a?.id && !gone[a.id]);
    let purge = 0;
    for (const id of goneIds) if (store[id]) { delete store[id]; purge++; }
    if (avant !== ads.length || purge) log(`  ${purge} annonce(s) disparue(s) retiree(s) de la memoire, ${avant - ads.length} ecartee(s) de la collecte`);
  }

  const byId = new Map();
  for (const raw of ads) {
    if (!raw?.id) continue;
    // classes DPE/GES : donnees structurees du site, sinon texte de l'annonce
    const a = withEnergy(raw);
    byId.set(a.id, { ...(byId.get(a.id) || {}), ...a });
  }
  const collected = [...byId.values()];

  // PAP ne fournit pas de coordonnees. L'API d'adresses de l'Etat tombe souvent
  // (503) : on apprend donc les coordonnees des communes sur Bien'ici, qui les
  // donne toujours, et on garde cette table d'un tour a l'autre. L'API ne sert
  // plus que pour une commune encore inconnue.
  const CITY_GEO = path.join(STATE_DIR, 'city-geo.json');
  let cityGeo = await loadJson(CITY_GEO, {});
  let appris = 0;
  for (const a of collected) {
    if (a.lat == null || a.lon == null || !a.zip) continue;
    const connu = cityGeo[a.zip];
    if (connu && connu.lat === a.lat && connu.lon === a.lon) continue;
    cityGeo[a.zip] = { lat: a.lat, lon: a.lon, city: a.city || connu?.city || '' };
    appris++;
  }
  if (appris) await writeFile(CITY_GEO, JSON.stringify(cityGeo));

  const noGeo = collected.filter((a) => (a.lat == null || a.lon == null) && a.zip);
  if (noGeo.length) {
    const spots = await pool(noGeo, 3, async (a) => {
      const local = cityGeo[a.zip];
      if (local) {
        a.lat = local.lat;
        a.lon = local.lon;
        return a;
      }
      try {
        const g = await geocode(a.city || a.zip, a.zip);
        if (g) {
          a.lat = g.lat;
          a.lon = g.lon;
          cityGeo[a.zip] = { lat: g.lat, lon: g.lon, city: a.city || '' };
        }
      } catch {}
      return a;
    });
    const ok = spots.filter((a) => a.lat != null).length;
    log(`  ${ok}/${noGeo.length} annonces geocodees (${Object.keys(cityGeo).length} communes connues)`);
  }

  // meme logement sur deux sites : on fusionne (prix + code postal + surface).
  // La premiere source garde l'identite de l'annonce, la seconde ne comble que les trous.
  const merged = new Map();
  for (const a of collected) {
    const key = `${a.zip}|${a.price}|${a.surface ?? '-'}`;
    const prev = merged.get(key);
    if (!prev) { merged.set(key, a); continue; }
    const patch = {};
    for (const [k, v] of Object.entries(a)) if (v != null && v !== '') patch[k] = v;
    const memeSite = String(prev.source) === String(a.source);
    merged.set(key, {
      ...prev,
      ...patch,
      id: prev.id,
      url: prev.url,
      source: memeSite ? a.source : 'les deux',
      // deux sites pour le meme logement : on garde lequel porte l'annonce et
      // lequel la complete, pour afficher les deux badges cote a cote.
      primarySource: prev.primarySource || prev.source || 'leboncoin',
      otherSource: prev.otherSource || (memeSite ? null : a.source),
      otherUrl: prev.otherUrl || (memeSite ? null : a.url),
    });
  }
  const deduped = [...merged.values()];
  if (deduped.length !== collected.length) log(`${collected.length - deduped.length} doublon(s) entre sites fusionnes`);
  const all = deduped;
  log(`\n${all.length} annonces uniques`);

  const kept = [];
  const rejected = [];
  for (const a of all) {
    const why = hardFilter(a, CFG);
    if (why.length) rejected.push({ ...a, rejectedBecause: why });
    else kept.push(a);
  }
  const nColoc = rejected.filter((r) => r.rejectedBecause.some((w) => w.includes('colocation') || w.includes('suspect'))).length;
  log(`${kept.length} candidates | ${nColoc} coloc/prix suspects ecartes | ${rejected.length - nColoc} autres ecartes`);

  // rafraichit la fiche (photo, prix, titre) sans perdre la note deja calculee
  for (const a of kept) {
    const prev = store[a.id];
    if (prev && prev.scored) store[a.id] = { ...prev, ...a };
  }

  // horodatage de presence : une annonce vue dans cette collecte est marquee.
  // Si une source tombe (PAP muet un tour), ses annonces restent affichees
  // quelques heures au lieu de disparaitre du rapport.
  const nowIso = new Date().toISOString();
  for (const a of all) if (store[a.id]) store[a.id].lastPresentAt = nowIso;

  // Version du bareme : a incrementer des qu'un critere de notation change.
  // Sans elle, les annonces deja notees gardent leurs anciens doutes et leur
  // ancien seau, et le nouveau critere ne s'applique qu'aux nouvelles.
  // 5 : temps de trajet recalculés sans OUIGO/TGV et avec 5 min de marge par
  // correspondance (le 4 laissait passer un billet Juvisy -> Massy à 18 min).
  // 6 : bonus meublé (+4), pour renoter les annonces déjà en mémoire.
  const SCORE_VERSION = 6;
  const keptIds = new Set(kept.map((a) => a.id));
  // Les annonces deja en memoire mais notees avec un ancien bareme repassent
  // aussi : sinon un tour de collecte qui ne ramene qu'une source laisse les
  // anciennes cartes avec les doutes du bareme precedent, a l'ecran.
  const stale = Object.values(store).filter(
    (a) => a && a.scored && a.scoreV !== SCORE_VERSION && a.lat != null && a.lon != null && !keptIds.has(a.id),
  );
  const toScore = [...kept, ...stale];
  const fresh = toScore.filter((a) => !store[a.id]?.scored || store[a.id].scoreV !== SCORE_VERSION);
  log(`${fresh.length} a (re)evaluer (${stale.length} de memoire), ${toScore.length - fresh.length} deja a jour`);

  const evaluated = await pool(fresh, 4, async (a) => {
    try {
      const r = await scoreAd(a, CFG);
      return { ...a, ...r, scored: true, scoreV: SCORE_VERSION, seenAt: new Date().toISOString() };
    } catch (e) {
      log(`  ! score ${a.id}: ${e.message}`);
      return null;
    }
  });
  await saveCache();

  for (const e of evaluated) {
    if (!e) continue;
    const prev = store[e.id] || {};
    store[e.id] = {
      ...e,
      notified: prev.notified ?? false,
      asked: prev.asked ?? false,
      lastPresentAt: e.lastPresentAt ?? prev.lastPresentAt,
    };
  }

  // Une source muette ne doit pas faire disparaitre ses annonces : on garde celles
  // dont la derniere presence date de moins de 36 h. Les annonces vues ce tour-ci
  // sont exclues : si elles sont absentes de `kept`, c'est qu'un filtre dur les a
  // ecartees, pas que la source est muette.
  const presentIds = new Set(all.map((a) => a.id));
  const horizon = Date.now() - 36 * 3600 * 1000;
  // Le VPS ne peut joindre ni LeBonCoin (DataDome) ni Jinka (session Brave) :
  // ces deux sources ne sont rafraichies que par le PC, quand il collecte. Avec
  // la meme fenetre de 36 h, leurs annonces disparaissaient de la page des que
  // le PC restait eteint deux jours, alors qu'elles etaient toujours en ligne.
  const PC_GRACE_H = 96;
  const pcHorizon = Date.now() - PC_GRACE_H * 3600 * 1000;
  const pcOnly = (a) => a.source === 'leboncoin' || a.source === 'jinka' || a.source === 'les deux';
  const survivors = Object.values(store).filter(
    (a) =>
      a &&
      a.scored &&
      !presentIds.has(a.id) &&
      a.lastPresentAt &&
      new Date(a.lastPresentAt).getTime() > (pcOnly(a) ? pcHorizon : horizon),
  );
  if (survivors.length) log(`  ${survivors.length} annonce(s) gardee(s) d'un tour precedent (source muette)`);

  const resultsAll = [...kept.map((a) => store[a.id]), ...survivors]
    .filter((a) => a && a.scored)
    .sort((x, y) => y.score - x.score);

  // Les annonces gardees d'un tour precedent n'ont pas repasse le filtre dur :
  // on le rejoue (sans reseau) pour qu'un critere durci s'applique aussi a elles.
  const lateRejected = [];
  const results = [];
  for (const a of resultsAll) {
    const why = hardFilter(a, CFG);
    if (why.length) lateRejected.push({ ...a, rejectedBecause: why });
    else results.push(a);
  }
  if (lateRejected.length) {
    rejected.push(...lateRejected);
    log(`  ${lateRejected.length} annonce(s) ecartee(s) a la relecture`);
  }

  // Une annonce sur laquelle l'utilisateur a agi (j'aime, postule, visite, ecartee)
  // doit rester dans la page meme quand la source ne la publie plus : sinon un like
  // fait sur le PC devient invisible sur le telephone quelques heures plus tard.
  // On ne ressuscite pas une annonce qui ne passe plus un filtre dur (DPE, surface).
  let userState = {};
  try {
    userState = JSON.parse(await readFile(path.join(STATE_DIR, 'user-state.json'), 'utf8'));
  } catch {}
  // VPS / runner : pas d'etat local, mais le state.json publie (suivi en git)
  // contient les memes drapeaux. Sans ce repli, un like fait sur le PC
  // disparaissait de la page des que le PC s'eteignait.
  if (!Object.keys(userState).length) {
    try {
      userState = JSON.parse(await readFile(path.join(ROOT, 'state.json'), 'utf8'));
    } catch {}
  }
  const followed = new Set(
    Object.entries(userState)
      .filter(([, v]) => v && (v.like || v.applied || v.stage || v.skip))
      .map(([id]) => id),
  );
  const rejectedIds = new Set(rejected.map((a) => a.id));
  const shownIds = new Set(results.map((a) => a.id));
  const archived = [];
  for (const id of followed) {
    if (shownIds.has(id)) continue;
    const a = store[id];
    if (!a || !a.scored) continue;
    // Une annonce likee/postulee reste visible meme si un critere dur a ete durci
    // depuis (DPE, surface) : c'est la decision de l'utilisateur qui prime, et la
    // carte porte la raison pour laquelle elle sort des criteres.
    const why = hardFilter(a, CFG);
    archived.push({
      ...a,
      archived: true,
      flags: [...(a.flags || []), ...(why.length ? [`Hors critères : ${why.join(', ')}`] : [])],
    });
    shownIds.add(id);
  }
  if (archived.length) {
    for (let i = rejected.length - 1; i >= 0; i--) if (shownIds.has(rejected[i].id)) rejected.splice(i, 1);
    log(`  ${archived.length} annonce(s) suivie(s) gardee(s) malgre la source muette`);
  }

  const visible = archived.length ? results.concat(archived) : results;
  const matches = visible.filter((a) => a.bucket === 'match');
  const maybes = visible.filter((a) => a.bucket === 'maybe');
  // Une annonce qui passe les filtres durs mais reste sous la note n'apparaissait
  // nulle part : ni carte, ni liste des ecartees (reservee aux filtres durs).
  // Une annonce vue sur Jinka pouvait donc etre introuvable dans la page. On les
  // expose separement, avec leurs doutes, sans les melanger aux cartes.
  const softRejected = results
    .filter((a) => a.bucket !== 'match' && a.bucket !== 'maybe')
    // Les plus recentes d'abord : c'est l'annonce vue aujourd'hui que l'on
    // cherche dans cette liste, pas la mieux notee.
    .sort((x, y) => String(y.publishedAt || '').localeCompare(String(x.publishedAt || '')) || y.score - x.score);

  // Signature du contenu publie : elle ne bouge que si une annonce apparait,
  // disparait ou change. Sans elle, l'horodatage du rapport suffirait a republier
  // la meme page tous les quarts d'heure et a saturer GitHub Pages.
  const signature = createHash('sha1')
    .update(
      JSON.stringify(
        visible.map((a) => [
          a.id, a.price, a.surface, a.bucket, a.score, a.source,
          a.primarySource || '', a.otherSource || '', a.subject,
          (a.images || []).length, a.image || '', a.publishedAt,
          a.dpe || '', a.ges || '', a.dpeValue || '', a.gesValue || '',
        ]),
      ) + '|' + rejected.length,
    )
    .digest('hex')
    .slice(0, 16);
  const sigFile = path.join(STATE_DIR, 'signature.txt');
  const signaturePrecedente = (await readFile(sigFile, 'utf8').catch(() => '')).trim();
  const changed = signaturePrecedente !== signature;
  log(changed ? '  contenu : nouveau par rapport a la derniere publication' : '  contenu : identique, rien a republier');

  const toAlert = matches.filter((a) => !a.archived && !store[a.id].notified).slice(0, CFG.scoring.max_alerts_per_run);
  const toAsk = CFG.scoring.notify_maybe
    ? maybes.filter((a) => !a.archived && !store[a.id].asked).slice(0, CFG.scoring.max_maybe_alerts_per_run)
    : [];

  if (!NO_NOTIFY && !DRY) {
    // Base des boutons : tunnel public si dispo (marche en 4G), sinon IP du LAN.
    // En mode sans navigateur (runner GitHub), il n'y a ni serveur ni tunnel :
    // le tap ouvre directement l'annonce, et un bouton ramene au rapport publie.
    const { base, via } = NO_SERVER ? { base: '', via: 'aucun (pas de serveur local)' } : serverBaseInfo(CFG);
    // Sans serveur local (VPS, runner), taper la notification n'ouvre plus le site
    // source mais LA CARTE du rapport : carrousel, prix au m2, trajets, vu/postule.
    // C'est la meme fiche que sur le site, ouverte en un tap depuis le telephone.
    const carteDe = (a) => PAGES_URL + '#a-' + encodeURIComponent(a.id);
    const click = (a) => (NO_SERVER ? carteDe(a) : openUrl(base, a));
    const actions = (a) =>
      NO_SERVER
        ? [
            { type: 'view', label: "Voir l'annonce", url: a.url },
            { type: 'view', label: 'Rapport', url: PAGES_URL },
          ]
        : adActions(base, a);
    log(`  boutons d'action via ${via}${base ? ' : ' + base : ''}`);
    for (const a of toAlert) {
      const title = `${a.score}/100 - ${a.price} EUR - ${a.city}`;
      try {
        await notify({ ...CFG.notify, clickUrl: click(a) }, title, buildMessage(a, ''), a.url, a.imageLarge || a.image, actions(a));
        store[a.id].notified = true;
        log(`  OK  ${a.city} ${a.price}EUR (${a.score}/100)`);
      } catch (e) {
        log(`  ! notif echouee: ${e.message}`);
      }
    }
    for (const a of toAsk) {
      const title = `? ${a.score}/100 - ${a.price} EUR - ${a.city}`;
      try {
        await notify({ ...CFG.notify, priority: 2, clickUrl: click(a) }, title, buildMessage(a, '[a verifier] '), a.url, a.imageLarge || a.image, actions(a));
        store[a.id].asked = true;
        log(`  ?   ${a.city} ${a.price}EUR (${a.score}/100) - ${a.flags[0] || 'a verifier'}`);
      } catch (e) {
        log(`  ! notif hesitante echouee: ${e.message}`);
      }
    }
    if (!toAlert.length && !toAsk.length) log('  rien de nouveau a notifier');
  } else {
    log(`  [dry] ${toAlert.length} notif(s) sure(s) + ${toAsk.length} hesitation(s)`);
  }

  await writeFile(STORE_FILE, JSON.stringify(store));
  await writeFile(
    OUT_FILE,
    JSON.stringify(
      { ranAt: new Date().toISOString(), total: all.length, kept: kept.length, matches: matches.length, maybes: maybes.length, rejected },
      null,
      2,
    ),
  );
  await writeFile(
    path.join(ROOT, 'rapport.html'),
    renderReport({
      cfg: CFG,
      matches,
      maybes,
      rejected,
      softRejected,
      archived,
      ranAt: new Date(),
      // donnees embarquees : le telephone interroge Bien'ici lui-meme
      live: buildLive({ cfg: CFG, ads: results }),
    }),
  );

  log(`\n${matches.length} retenus | ${maybes.length} en hesitation | ${rejected.length} ecartes -> rapport.html`);
  for (const a of matches.slice(0, 8)) {
    log(`  OK  ${String(a.score).padStart(3)} | ${String(a.price).padStart(4)} EUR | ${a.city.padEnd(15)} | ${fmtTravel(a.travel)}`);
  }
  for (const a of maybes.slice(0, 8)) {
    log(`  ?   ${String(a.score).padStart(3)} | ${String(a.price).padStart(4)} EUR | ${a.city.padEnd(15)} | ${a.flags[0] || ''}`);
  }
  if (!matches.length && !maybes.length) log('  (rien) - elargis les zones ou monte le budget dans config.json');

  // adresse fixe (GitHub Pages) : publiee apres chaque tour, jamais bloquante.
  // Un echec reseau ici ne doit pas faire echouer la collecte.
  if (!NO_PUBLISH) {
    try {
      if (process.env.PUBLISH_LOCAL === '1') {
        // runner GitHub : le workflow commite lui-meme
        const r = publishLocal({ log, changed, signature });
        if (!r.skipped) await writeFile(sigFile, signature);
      } else {
        const pub = await publish({ log, changed, signature });
        if (!pub.skipped) await writeFile(sigFile, signature);
        if (pub.pushed) log(`  adresse fixe a jour : ${PAGES_URL}`);
      }
    } catch (e) {
      log(`  publication Pages impossible ce tour : ${e.message}`);
    }
  }
}

main().catch((e) => {
  console.error('ERREUR:', e.message);
  process.exit(1);
});
