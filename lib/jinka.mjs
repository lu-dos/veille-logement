// Source Jinka : les annonces de l'alerte « coloc la famé ».
//
// Jinka n'est pas un site d'annonces a proprement parler : il agrege les portails
// (Foncia, PAP, Citya, Laforet, Nestenn, Orpi, ERA...). Deux interets :
//   - il voit des agences qu'on ne scrape pas nous-memes ;
//   - la page d'alerte est deja filtree sur nos criteres (loyer, communes, rayon).
//
// Tout se fait dans le Brave de l'utilisateur (session + cookies) : la page
// d'alerte est ouverte une fois, puis chaque fiche est lue par `fetch` dans le
// contexte de la page (meme origine, HTML deja rendu cote serveur). Pas de 24
// onglets, pas de navigation visible.
import { openTab } from './cdp.mjs';

// Leve les entites HTML des URL d'images et des textes.
const unesc = (s) =>
  String(s || '')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&#x2F;|&#47;/g, '/')
    .replace(/&amp;|&#38;/g, '&')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

const norm = (s) => unesc(s).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

// La page d'alerte liste les annonces ; chaque fiche porte le detail complet.
// Le script tourne dans la page (meme origine) et renvoie un JSON.
const SCRAPE = `(async () => {
  const unesc = (s) => String(s == null ? '' : s)
    .replace(/&#x27;|&#39;|&apos;/g, "'").replace(/&quot;|&#34;/g, '"')
    .replace(/&#x2F;|&#47;/g, '/').replace(/&amp;|&#38;/g, '&')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const norm = (s) => unesc(s).replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();

  const cards = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href*="/ad/"]')) {
    const href = a.getAttribute('href') || '';
    const uuid = (href.match(/\\/ad\\/([0-9a-f-]{36})/) || [])[1];
    if (!uuid || seen.has(uuid)) continue;
    seen.add(uuid);
    const alt = (a.querySelector('img[alt*="m²"]') || {}).alt || '';
    const q = (sel) => { const el = a.querySelector(sel); return el ? norm(el.textContent) : ''; };
    // textContent (pas innerText) : un onglet en arriere-plan n'a pas de rendu.
    // La date et le type sont relus dans le texte complet : selon que la page est
    // hydratee ou non, ils ne sont pas dans le meme element.
    const full = norm(a.textContent);
    const source = q('span.text-ellipsis.uppercase') || q('span.uppercase');
    const date = (full.match(/Aujourd'hui à \\d{1,2}:\\d{2}|Hier à \\d{1,2}:\\d{2}|Le \\d{1,2}\\/\\d{1,2}/) || [''])[0];
    const priceTxt = q('span.text-2xl') || (full.match(/[\\d\\s\\u00a0]+€/) || [''])[0];
    const typeTxt = (full.match(/Non meublé|Meublé/) || [''])[0] + ' - ' + (full.match(/Agence|Particulier/) || [''])[0];
    const city = q('span.text-base.text-light') || '';
    cards.push({ uuid, alt, priceTxt, source, date, typeTxt, city });
  }

  const extract = (html) => {
    const meta = (p) => {
      const m = html.match(new RegExp('<meta[^>]+(?:property|name)="' + p + '"[^>]+content="([^"]*)"'));
      return m ? unesc(m[1]) : '';
    };
    const d = html.match(/<h2 class="sr-only">Description<\\/h2><p[^>]*>([\\s\\S]*?)<\\/p>/);
    const desc = d ? norm(d[1].replace(/<[^>]+>/g, ' ')) : '';
    const dateTxt = (norm(html.replace(/<[^>]+>/g, ' ')).match(/\\d{1,2}\\s+[a-zéû]{3,5}\\.?\\s+à\\s+\\d{1,2}:\\d{2}/i) || [''])[0];
    const imgs = [];
    for (const m of html.matchAll(/<img[^>]+alt="[^"]*photo \\d+"[^>]+src="([^"]+)"/g)) {
      const u = unesc(m[1]);
      if (u && !imgs.includes(u)) imgs.push(u);
    }
    const skip = /jinka\\.fr|iubenda|welcometothejungle|linkedin|instagram|apps\\.apple|play\\.google|georisques|facebook|twitter|youtube|cloudinary|googleapis|plausible|sentry/;
    const links = [...html.matchAll(/<a[^>]+href="(https?:\\/\\/[^"]+)"/g)]
      .map((m) => unesc(m[1]))
      .filter((u) => !skip.test(u));
    return { title: meta('og:title'), desc, dateTxt, img: meta('og:image'), imgs, out: links[0] || '' };
  };

  const out = [];
  let i = 0;
  const worker = async () => {
    while (i < cards.length) {
      const c = cards[i++];
      try {
        const r = await fetch('/ad/' + c.uuid, { credentials: 'include' });
        const html = await r.text();
        out.push({ ...c, ok: r.ok, ...extract(html) });
      } catch (e) {
        out.push({ ...c, ok: false, err: String(e && e.message) });
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
  return JSON.stringify(out);
})()`;

// L'alerte est paginee (24 cartes par page). La page 1 ne suffit pas : Jinka
// place des annonces nouvelles ou peu pertinentes sur les pages suivantes, et
// elles n'apparaissaient jamais dans coloc-hunter. On lit le numero de la
// derniere page dans les liens de pagination, puis on parcourt toutes les pages.
const LAST_PAGE = `(() => {
  const nums = [...document.querySelectorAll('a[href*="page="]')]
    .map((a) => {
      try { return Number(new URL(a.getAttribute('href'), location.href).searchParams.get('page')); } catch { return 0; }
    })
    .filter((n) => n > 0 && n < 50);
  return String(nums.length ? Math.max(...nums) : 1);
})()`;

const MOIS = { janv: 0, fevr: 1, fev: 1, mars: 2, avr: 3, mai: 4, juin: 5, juil: 6, aout: 7, sept: 8, oct: 9, nov: 10, dec: 11 };

// "Hier à 13:30", "Aujourd'hui à 09:12", "Le 02/12", "03 déc. à 12:30" -> ISO.
function cardDate(txt) {
  const s = norm(txt).toLowerCase();
  const now = new Date();
  const at = (d) => {
    const h = s.match(/à\s*(\d{1,2}):(\d{2})/);
    if (h) d.setHours(Number(h[1]), Number(h[2]), 0, 0);
    else d.setHours(12, 0, 0, 0);
    return d.toISOString();
  };
  if (/aujourd/.test(s)) return at(new Date());
  if (/hier/.test(s)) return at(new Date(now.getTime() - 86400000));
  const jm = s.match(/(\d{1,2})\/(\d{1,2})/);
  if (jm) {
    const d = new Date(now.getFullYear(), Number(jm[2]) - 1, Number(jm[1]));
    if (d.getTime() - now.getTime() > 36 * 3600 * 1000) d.setFullYear(d.getFullYear() - 1);
    return at(d);
  }
  const dm = s.match(/(\d{1,2})\s+([a-zéèûô]+)/);
  if (dm) {
    const key = dm[2].normalize('NFD').replace(/[\u0300-\u036f]/g, '').slice(0, 4);
    if (MOIS[key] != null) {
      const d = new Date(now.getFullYear(), MOIS[key], Number(dm[1]));
      if (d.getTime() - now.getTime() > 36 * 3600 * 1000) d.setFullYear(d.getFullYear() - 1);
      return at(d);
    }
  }
  return null;
}

// "Massy - 56m² - 3p. - 2ch." -> ville + chiffres. "N.C." quand Jinka ne sait pas.
function fromAlt(alt) {
  const a = norm(alt);
  const surface = Number((a.match(/(\d+(?:[.,]\d+)?)\s*m²/) || [])[1]?.replace(',', '.')) || null;
  const rooms = Number((a.match(/(\d+)\s*p\./) || [])[1]) || null;
  const bedrooms = Number((a.match(/(\d+)\s*ch\./) || [])[1]) || null;
  const city = norm(a.split(' - ')[0]) || null;
  return { city, surface, rooms, bedrooms };
}

function fromTitle(title) {
  const t = norm(title);
  const zip = (t.match(/\((\d{5})\)/) || [])[1] || null;
  const city = norm((t.match(/ - ([^()]+)\(\d{5}\)/) || [])[1] || '');
  const kind = /maison|villa/i.test(t) ? 'maison' : 'appartement';
  return { zip, city, kind };
}

const zoneDe = (cfg, zip) => {
  for (const g of cfg.zones || []) {
    for (const loc of g.locations || []) if (String(loc).endsWith('_' + zip)) return g.name;
  }
  return 'Alerte Jinka';
};

export async function collectJinka(cfg, log = () => {}) {
  const alertUrl = cfg.sources?.jinka?.alertUrl;
  if (!alertUrl) return [];
  log(`  → Jinka (${cfg.sources.jinka.name || 'alerte'})`);
  const waitMs = Number(cfg.sources.jinka.waitMs) || 4500;
  let maxPages = Math.min(10, Math.max(1, Number(cfg.sources.jinka.maxPages) || 10));
  const tab = await openTab('about:blank', { background: true });
  try {
    const rows = [];
    const seen = new Set();
    let pagesRead = 0;
    for (let p = 1; p <= maxPages; p++) {
      const url = new URL(alertUrl);
      if (p > 1) url.searchParams.set('page', String(p));
      await tab.goto(url.toString(), { waitMs: p === 1 ? waitMs : Math.max(2500, waitMs - 500) });
      let raw = await tab.page.evaluate(SCRAPE, 120000);
      let pageRows = JSON.parse(raw || '[]');
      if (!pageRows.length && p === 1) {
        // Deja vu : la premiere lecture tombe sur une page encore vide (hydratation
        // ou onglet d'arriere-plan bride) et la collecte rendait 0 annonce sans
        // que rien ne soit casse. Une seule seconde chance, plus lente.
        log('    0 carte lue, rechargement');
        await tab.goto(url.toString(), { waitMs: 6000 });
        raw = await tab.page.evaluate(SCRAPE, 120000);
        pageRows = JSON.parse(raw || '[]');
      }
      if (!pageRows.length) break;
      pagesRead++;
      let fresh = 0;
      for (const r of pageRows) {
        if (!r || !r.uuid || seen.has(r.uuid)) continue;
        seen.add(r.uuid);
        rows.push(r);
        fresh++;
      }
      log(`    page ${p} : ${pageRows.length} carte(s), ${fresh} nouvelle(s)`);
      if (p === 1) {
        const last = Number(await tab.page.evaluate(LAST_PAGE)) || 1;
        if (last > 1) maxPages = Math.min(maxPages, last);
      }
      // Une page entierement deja vue signale la fin de la pagination (Jinka
      // peut renvoyer la meme page quand on depasse la derniere).
      if (!fresh) break;
    }
    if (process.env.JINKA_DEBUG) log(JSON.stringify(rows.slice(0, 2)));
    const ads = [];
    for (const r of rows) {
      if (!r || !r.uuid) continue;
      const alt = fromAlt(r.alt);
      const ti = fromTitle(r.title || '');
      const price = Number(norm(r.priceTxt).replace(/[^\d]/g, '')) || null;
      const subject =
        norm((r.title || '').replace(/\s*-\s*[^()]*\(\d{5}\)\s*$/, '').replace(/\s*à louer\s*$/i, '')) ||
        `Annonce Jinka ${alt.city || ''}`;
      const meuble = /meublé/i.test(r.typeTxt);
      const agence = /agence/i.test(r.typeTxt);
      const images = (r.imgs && r.imgs.length ? r.imgs : r.img ? [r.img] : []).filter(Boolean);
      ads.push({
        id: 'jinka-' + r.uuid,
        source: 'jinka',
        url: 'https://www.jinka.fr/ad/' + r.uuid,
        originalUrl: r.out || null,
        subject,
        city: ti.city || r.city || alt.city,
        zip: ti.zip,
        price,
        rooms: alt.rooms,
        bedrooms: alt.bedrooms,
        surface: alt.surface,
        realEstateType: ti.kind,
        owner: agence ? 'pro' : 'particulier',
        kind: 'appartement',
        totalRent: price,
        publishedAt: cardDate(r.dateTxt || r.date),
        body: r.desc || '',
        description: r.desc || '',
        image: images[0] || null,
        imageLarge: images[0] || null,
        images: images.slice(0, 10),
        nbImages: images.length,
        zone: zoneDe(cfg, ti.zip),
        jinkaSource: r.source || null,
        meuble,
      });
    }
    log(`    ${rows.length} annonce(s) lue(s) sur ${pagesRead} page(s), ${ads.filter((a) => a.price && a.zip).length} exploitable(s)`);
    return ads;
  } finally {
    await tab.close();
  }
}
