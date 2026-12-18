import { taillesChambres, resumeChambres } from './chambres.mjs';
import { mergeState } from './merge.mjs';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const eur = (n) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n);
const min = (n) => (n == null ? '?' : `${n} min`);

// Barème trajet /100 : 100 quand Pasteur et Orsay sont tous deux à l'idéal,
// 0 quand les deux dépassent leur maximum. C'est la pénalité de lib/score.mjs
// (30 points Pasteur + 32 points Orsay) ramenée sur 100 : chaque point perdu
// ici coûte 0,62 point sur la note globale.
function travelNote(t, cfg) {
  if (!t || t.pasteur == null || t.orsay == null) return null;
  const rampe = (x, ideal, max) => Math.max(0, Math.min(1, (x - ideal) / Math.max(1, max - ideal)));
  const rp = rampe(t.pasteur, cfg.anchors.pasteur.ideal_min, cfg.anchors.pasteur.max_min);
  const ro = rampe(t.orsay, cfg.anchors.orsay.ideal_min, cfg.anchors.orsay.max_min);
  return Math.round(100 * (1 - (rp * 30 + ro * 32) / 62));
}

// "il y a 3 h" : plus parlant qu'une date brute sur un telephone.
function rel(iso) {
  if (!iso) return null;
  const t = new Date(String(iso).replace(' ', 'T')).getTime();
  if (!Number.isFinite(t)) return null;
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 0) return 'a venir';
  if (m < 60) return m <= 1 ? "a l'instant" : `il y a ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.round(h / 24);
  if (d < 31) return `il y a ${d} j`;
  return new Date(t).toLocaleDateString('fr-FR');
}

const SRC = { leboncoin: 'Leboncoin', pap: 'PAP', bienici: 'Bien’ici', citya: 'Citya', jinka: 'Jinka', 'les deux': 'Plusieurs sites' };

// Le site d'origine, en pastille cliquable : c'est la premiere chose qu'on veut
// savoir sur une annonce (d'ou elle vient), et le clic mene a l'annonce elle-meme.
function badge(key, url) {
  const k = key || 'leboncoin';
  const label = SRC[k] || String(k);
  return `<a class="srcbadge s-${esc(k)}" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}</a>`;
}

function chip(label, value, tone) {
  return `<span class="chip ${tone}"><b>${esc(label)}</b> ${esc(value)}</span>`;
}

// DPE (classe energie) et GES (emissions de gaz a effet de serre) : la lettre
// vient de l'annonce, jamais d'une estimation. La valeur chiffree, quand le
// site la donne, reste en infobulle pour ne pas surcharger la carte.
function energyBadge(label, letter, value) {
  const l = String(letter || '').toUpperCase();
  if (!/^[A-G]$/.test(l)) return '';
  const nom =
    label === 'DPE'
      ? 'Diagnostic de performance énergétique'
      : "Indice d'émission de gaz à effet de serre";
  const unit = label === 'DPE' ? 'kWh/m²/an' : 'kg CO₂/m²/an';
  const n = Number(value);
  const title = `${nom} : classe ${l}${n > 0 ? ` (${n} ${unit})` : ''}`;
  return `<span class="en" title="${esc(title)}"><span class="en-lbl">${label}</span><span class="en-letter dpe-${l}">${l}</span></span>`;
}

// Carrousel : fleches au survol, swipe au doigt, compteur 1/N.
function gallery(a) {
  const imgs = (a.images && a.images.length ? a.images : a.image ? [a.image] : []).filter(Boolean);
  if (!imgs.length) return `<div class="gallery empty"><span>pas de photo</span></div>`;

  const slides = imgs
    .map((src, i) => `<img src="${esc(src)}" alt="" ${i === 0 ? '' : 'loading="lazy"'} draggable="false">`)
    .join('');

  const nav =
    imgs.length > 1
      ? `<button class="nav prev" aria-label="photo precedente">‹</button>
         <button class="nav next" aria-label="photo suivante">›</button>
         <span class="pos">1/${imgs.length}</span>`
      : '';

  return `<div class="gallery" data-gal data-id="${esc(a.id)}" data-url="${esc(a.url)}">${nav}<div class="track">${slides}</div></div>`;
}

// Site d'ou vient une annonce : le champ "source" suffit sauf pour les doublons
// fusionnes (source "les deux"), ou l'URL est la seule information fiable.
function srcOf(url, fallback) {
  const u = String(url || '');
  if (/pap\.fr/.test(u)) return 'pap';
  if (/leboncoin\.fr/.test(u)) return 'leboncoin';
  if (/bienici\.com/.test(u)) return 'bienici';
  if (/citya\.com/.test(u)) return 'citya';
  if (/jinka\.fr/.test(u)) return 'jinka';
  return fallback || 'leboncoin';
}

function card(a, cfg, kind) {
  const t = a.travel || {};
  // Le seau vient de l'annonce elle-meme : la liste melange retenues et
  // hesitations, chaque carte doit donc porter sa propre couleur et son etiquette.
  const bucket = a.bucket || kind;
  const bucketBadge =
    bucket === 'match'
      ? '<span class="bucket b-ret">Retenu</span>'
      : bucket === 'maybe'
        ? '<span class="bucket b-hes">Hésitation</span>'
        : '';
  const suivieBadge = a.archived ? '<span class="bucket b-sui">Suivie</span>' : '';
  const pasteurOk = t.pasteur != null && t.pasteur <= cfg.anchors.pasteur.max_min;
  const orsayOk = t.orsay != null && t.orsay <= cfg.anchors.orsay.max_min;
  const tNote = travelNote(t, cfg);
  const flags = a.flags?.length
    ? `<ul class="flags">${a.flags.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`
    : '';
  // Citya ne donne pas de date de publication : on affiche alors la date a laquelle
  // la veille a vu l'annonce pour la premiere fois, et on trie dessus. Bien'ici
  // renvoie parfois "1970-01-01" quand il ne sait pas : ce n'est pas une date.
  const dateValide = (v) => {
    if (!v) return 0;
    const ms = new Date(String(v).replace(' ', 'T')).getTime();
    return Number.isFinite(ms) && ms > 946684800000 ? ms : 0;
  };
  const pubMs = dateValide(a.publishedAt) || dateValide(a.firstSeenAt);
  const age = pubMs ? rel(new Date(pubMs).toISOString()) : null;
  const pubKind = dateValide(a.publishedAt) ? 'publiée' : pubMs ? 'repérée' : '';
  const fresh = pubMs && Date.now() - pubMs < 24 * 3600 * 1000;
  const pubAt = pubMs;
  const primaryKey =
    a.primarySource || (a.source && a.source !== 'les deux' ? a.source : srcOf(a.url));
  const otherKey = a.otherSource || (a.otherUrl ? srcOf(a.otherUrl) : null);
  const autres = otherKey && a.otherUrl ? ` <span class="also">+</span> ${badge(otherKey, a.otherUrl)}` : '';

  const sites = [primaryKey, otherKey].filter(Boolean).join(' ');
  // texte cherche par le champ "recherche" du telephone : titre, ville, code postal, zone
  const dq = [a.subject, a.city, a.zip, a.zone].filter(Boolean).join(' ').toLowerCase();
  // taille des chambres : seulement si l'annonce l'ecrit noir sur blanc
  const chTxt = resumeChambres(taillesChambres(a.description || a.body), a.bedrooms);
  const enDpe = energyBadge('DPE', a.dpe, a.dpeValue);
  const enGes = energyBadge('GES', a.ges, a.gesValue);
  const energy = enDpe || enGes ? `<div class="energy">${enDpe}${enGes}</div>` : '';

  return `
  <article class="card ${bucket}" data-id="${esc(a.id)}" data-pub="${pubAt}" data-score="${Number(a.score) || 0}"
    data-price="${Number(a.price) || 0}" data-rooms="${a.rooms ?? ''}" data-beds="${a.bedrooms ?? ''}"
    data-surface="${a.surface ?? ''}" data-p="${t.pasteur ?? ''}" data-o="${t.orsay ?? ''}"
    data-zone="${esc(a.zone)}" data-src="${esc(sites)}" data-q="${esc(dq)}">
    <div class="ribbon">Postulé</div>
    ${gallery(a)}
    <div class="body">
      <header>
        <div class="score">${a.score}<small>/100</small></div>
        <div class="head">
          <h3>${suivieBadge}${suivieBadge ? ' ' : ''}${bucketBadge}${bucketBadge ? ' ' : ''}<a href="${esc(a.otherUrl || a.url)}" target="_blank" rel="noopener">${esc(a.subject)}</a></h3>
          <div class="meta">
            <b>${eur(a.price)}</b>/mois · ${esc(a.surface ?? '?')} m² · ${a.surface ? (a.price / a.surface).toFixed(1) : '?'} €/m² ·
            ${esc(a.rooms ?? '?')} pièces · ${esc(a.bedrooms ?? '?')} ch. · ${esc(a.city)} (${esc(a.zip)})
          </div>
          ${energy}
          <div class="when">
            ${fresh ? '<span class="new">nouveau</span> ' : ''}${age ? `${pubKind} ${esc(age)}` : 'date inconnue'}
            ${badge(primaryKey, a.url)}${autres}
          </div>
        </div>
      </header>
      <div class="chips">
        ${chip('Pasteur', min(t.pasteur), pasteurOk ? 'ok' : 'bad')}
        ${chip('Orsay', min(t.orsay), orsayOk ? 'ok' : 'bad')}
        ${chip('Trajet', tNote == null ? '?' : tNote + '/100', tNote == null ? 'neutral' : tNote >= 70 ? 'ok' : tNote >= 40 ? 'neutral' : 'bad')}
        ${a.furnished ? chip('Meublé', '+' + (cfg.scoring?.furnished_bonus ?? 4), 'ok') : ''}
        ${chip('Étréchy (voiture)', min(t.carEtrechy), 'neutral')}
        ${chip('zone', a.zone, 'neutral')}
      </div>
      ${chTxt ? `<div class="chbed">Chambres : <b>${esc(chTxt)}</b></div>` : ''}
      ${flags}
      <div class="actions">
        <button class="act like-btn" data-act="like">♥ J'aime</button>
        <button class="act seen-btn" data-act="seen">Marquer vu</button>
        <button class="act applied-btn" data-act="applied">J'ai postulé</button>
        <button class="act skip-btn" data-act="skip">Ça m'intéresse pas</button>
      </div>
    </div>
  </article>`;
}

function section(title, subtitle, items, cfg, kind) {
  if (!items.length) {
    return `<section class="sec"><h2>${esc(title)} <span class="count">0</span></h2>
      <p class="sub">${esc(subtitle)} — rien pour le moment.</p></section>`;
  }
  return `<section class="sec">
    <h2>${esc(title)} <span class="count">${items.length}</span></h2>
    <p class="sub">${esc(subtitle)}</p>
    ${items.map((a) => card(a, cfg, kind)).join('\n')}
  </section>`;
}

const SCRIPT = `
(function () {
  // une erreur silencieuse sur un telephone est indiagnosticable : on la garde
  // sous la main (visible dans la console et via window.__ERR__).
  window.addEventListener('error', function (e) {
    window.__ERR__ = String((e && e.message) || 'erreur') + ' @' + ((e && e.filename) || '') + ':' + ((e && e.lineno) || 0);
  });

  var KEY = 'coloc-hunter-state';
  // Le serveur du PC injecte window.__COLOC_LIVE__ : la, l'etat vit cote serveur.
  // Sur la page publiee (GitHub Pages), l'etat vit dans le navigateur et se synchronise
  // avec le PC quand il est joignable (adresse du tunnel lue dans tunnel.txt).
  var USE_API = !!window.__COLOC_LIVE__;
  // Donnees pour interroger Bien'ici depuis le telephone (construites par lib/live.mjs).
  // L'API repond avec access-control-allow-origin: *, donc un fetch depuis cette page marche.
  var LIVE = window.__LIVE__ || null;
  var remote = null;
  var state = {};
  var cards = [];
  var filterMode = 'all';
  var sortMode = 'date';

  // Filtres cumulables, memorises sur le telephone : loyer max, pieces, chambres,
  // surface, temps de trajet, site, zone, fraicheur, photo. Un champ vide = pas de
  // contrainte. Une valeur inconnue dans l'annonce ne la fait pas disparaitre.
  var filt = { q: '', price: 0, rooms: 0, beds: 0, surface: 0, p: 0, o: 0, src: '', zone: '', nw: false, photo: false };
  var FILT_KEY = KEY + '-filtres';

  function passe(c) {
    var d = c.dataset;
    var v;
    if (filt.price && Number(d.price || 0) > filt.price) return false;
    v = d.rooms === '' || d.rooms == null ? null : Number(d.rooms);
    if (filt.rooms && v != null && v < filt.rooms) return false;
    v = d.beds === '' || d.beds == null ? null : Number(d.beds);
    if (filt.beds && v != null && v < filt.beds) return false;
    v = d.surface === '' || d.surface == null ? null : Number(d.surface);
    if (filt.surface && v != null && v < filt.surface) return false;
    v = d.p === '' || d.p == null ? null : Number(d.p);
    if (filt.p && v != null && v > filt.p) return false;
    v = d.o === '' || d.o == null ? null : Number(d.o);
    if (filt.o && v != null && v > filt.o) return false;
    if (filt.src && String(d.src || '').indexOf(filt.src) < 0) return false;
    if (filt.zone && d.zone !== filt.zone) return false;
    // recherche libre : plusieurs mots, chacun doit se retrouver dans la fiche
    if (filt.q) {
      var texte = deaccent(String(d.q || ''));
      var mots = deaccent(filt.q).split(/\s+/).filter(Boolean);
      for (var i = 0; i < mots.length; i++) {
        if (texte.indexOf(mots[i]) < 0) return false;
      }
    }
    if (filt.nw) {
      var pub = Number(d.pub || 0);
      if (!pub || Date.now() - pub > 86400000) return false;
    }
    if (filt.photo && !c.querySelector('.gallery:not(.empty)')) return false;
    return true;
  }

  // tri : score (defaut) ou date de publication. Au niveau du script (pas dans
  // boot) parce que les cartes ajoutees par le telephone passent aussi par la.
  function sortCards(mode) {
    var sections = Array.prototype.slice.call(document.querySelectorAll('.sec'));
    var nb = function (c, k) {
      var v = c.dataset[k];
      return v === '' || v == null ? null : Number(v);
    };
    var ou = function (v) { return v == null ? 999 : v; };
    sections.forEach(function (sec) {
      var kids = Array.prototype.slice.call(sec.querySelectorAll('.card[data-id]'));
      kids.sort(function (a, b) {
        if (mode === 'date') {
          var da = Number(a.dataset.pub || 0), db = Number(b.dataset.pub || 0);
          if (da && db && da !== db) return db - da;
          if (da && !db) return -1;
          if (!da && db) return 1;
        } else if (mode === 'price-asc') {
          return (nb(a, 'price') || 0) - (nb(b, 'price') || 0);
        } else if (mode === 'price-desc') {
          return (nb(b, 'price') || 0) - (nb(a, 'price') || 0);
        } else if (mode === 'surface') {
          return (nb(b, 'surface') || 0) - (nb(a, 'surface') || 0);
        } else if (mode === 'pasteur') {
          return ou(nb(a, 'p')) - ou(nb(b, 'p'));
        } else if (mode === 'orsay') {
          return ou(nb(a, 'o')) - ou(nb(b, 'o'));
        }
        return Number(b.dataset.score || 0) - Number(a.dataset.score || 0);
      });
      // on garde chaque carte dans son conteneur (la liste du telephone a le sien)
      var parent = kids.length ? kids[0].parentNode : null;
      if (!parent) return;
      kids.forEach(function (c) { parent.appendChild(c); });
    });
  }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
    var url = USE_API ? '/api/state' : remote ? remote + '/api/state' : null;
    if (url) {
      try {
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state),
        }).catch(function () {});
      } catch (e) {}
    }
  }

  function refreshCards() {
    cards = Array.prototype.slice.call(document.querySelectorAll('.card[data-id]'));
    return cards;
  }

  function get(id) { return state[id] || (state[id] = {}); }

  function paint(c) {
    var id = c.dataset.id;
    var s = state[id] || {};
    c.classList.toggle('seen', !!s.seen);
    c.classList.toggle('applied', !!s.applied);
    c.classList.toggle('skipped', !!s.skip);
    c.classList.toggle('liked', !!s.like);
    var lb = c.querySelector('.like-btn');
    if (lb) {
      lb.textContent = s.like ? '♥ Aimée' : "♥ J'aime";
      lb.classList.toggle('on', !!s.like);
    }
    var ab = c.querySelector('.applied-btn');
    if (ab) {
      ab.textContent = s.applied ? 'Postulé' : "J'ai postulé";
      ab.classList.toggle('on', !!s.applied);
    }
    var sb = c.querySelector('.seen-btn');
    if (sb) {
      sb.textContent = s.seen ? 'Vu' : 'Marquer vu';
      sb.classList.toggle('on', !!s.seen);
    }
    var kb = c.querySelector('.skip-btn');
    if (kb) {
      kb.textContent = s.skip ? 'Remettre dans la liste' : "Ça m'intéresse pas";
      kb.classList.toggle('on', !!s.skip);
    }
    paintSuivi(c, s);
  }

  // ---------------------------------------------------------------------
  // Suivi de candidature : postule -> visite prevue (date + heure) -> visite
  // faite -> reponse. Le bloc n'apparait qu'une fois "J'ai postule" clique.
  // ---------------------------------------------------------------------
  var SUIVI_HTML = '<div class="suivi" hidden>' +
    '<div class="suivi-head"><span class="suivi-txt">Postulé</span><span class="suivi-sub"></span></div>' +
    '<div class="suivi-row">' +
    '<select class="suivi-sel" aria-label="Avancement de la candidature">' +
    '<option value="applied">Postulé</option>' +
    '<option value="visit">Visite prévue</option>' +
    '<option value="done">Visite faite</option>' +
    '<option value="ok">Réponse positive</option>' +
    '<option value="no">Réponse négative</option>' +
    '</select>' +
    '<span class="suivi-form" hidden><input type="datetime-local" class="suivi-date">' +
    '<button type="button" class="act mini suivi-save">OK</button></span>' +
    '</div></div>';

  function two(n) { return (n < 10 ? '0' : '') + n; }

  function visitShort(ms) {
    var d = new Date(ms);
    return two(d.getDate()) + '/' + two(d.getMonth() + 1) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
  }

  function visitLong(ms) {
    var d = new Date(ms);
    return 'le ' + two(d.getDate()) + '/' + two(d.getMonth() + 1) + ' à ' + two(d.getHours()) + 'h' + two(d.getMinutes());
  }

  function dayShort(ms) {
    var d = new Date(ms);
    return 'le ' + two(d.getDate()) + '/' + two(d.getMonth() + 1);
  }

  function dateInput(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + 'T' + two(d.getHours()) + ':' + two(d.getMinutes());
  }

  function ensureSuivi(c) {
    var su = c.querySelector('.suivi');
    if (su) return su;
    var body = c.querySelector('.body');
    if (!body) return null;
    body.insertAdjacentHTML('beforeend', SUIVI_HTML);
    return c.querySelector('.suivi');
  }

  function stageOf(s) {
    if (!s.applied) return '';
    return s.stage || 'applied';
  }

  function paintSuivi(c, s) {
    var su = ensureSuivi(c);
    if (!su) return;
    var stage = stageOf(s);
    su.hidden = !stage;
    var tag = c.querySelector('.visit-tag');
    if (!stage) {
      if (tag) tag.parentNode.removeChild(tag);
      return;
    }
    var sel = su.querySelector('.suivi-sel');
    if (sel && document.activeElement !== sel) sel.value = stage;
    var form = su.querySelector('.suivi-form');
    if (form) form.hidden = stage !== 'visit';
    var inp = su.querySelector('.suivi-date');
    if (inp && document.activeElement !== inp) inp.value = s.visitAt ? dateInput(s.visitAt) : '';

    var txt = su.querySelector('.suivi-txt');
    var sub = su.querySelector('.suivi-sub');
    if (txt) {
      txt.textContent =
        stage === 'visit' ? 'Visite prévue'
        : stage === 'done' ? 'Visite faite'
        : stage === 'ok' ? 'Réponse positive'
        : stage === 'no' ? 'Réponse négative'
        : 'Postulé';
    }
    if (sub) {
      sub.textContent =
        stage === 'applied' ? (typeof s.applied === 'number' ? dayShort(s.applied) : '')
        : stage === 'visit' ? (s.visitAt ? visitLong(s.visitAt) : 'choisis la date et l’heure')
        : stage === 'done' ? (s.visitAt ? visitLong(s.visitAt) : '')
        : '';
    }
    if (stage === 'applied') {
      if (tag) tag.parentNode.removeChild(tag);
      return;
    }
    if (!tag) {
      var when = c.querySelector('.when');
      if (!when) return;
      tag = document.createElement('span');
      tag.className = 'visit-tag';
      when.insertBefore(tag, when.firstChild);
    }
    tag.dataset.k = stage;
    tag.textContent =
      stage === 'visit' ? 'Visite ' + (s.visitAt ? visitShort(s.visitAt) : 'à fixer')
      : stage === 'done' ? 'Visite faite'
      : stage === 'ok' ? 'Réponse +'
      : stage === 'no' ? 'Réponse −'
      : 'Postulé';
  }

  function counters() {
    var seen = 0, applied = 0, skip = 0, like = 0;
    refreshCards().forEach(function (c) {
      var s = state[c.dataset.id] || {};
      if (s.seen) seen++;
      if (s.applied) applied++;
      if (s.skip) skip++;
      if (s.like) like++;
    });
    var a = document.getElementById('stat-seen');
    var b = document.getElementById('stat-applied');
    var t = document.getElementById('stat-total');
    var k = document.getElementById('stat-skip');
    var l = document.getElementById('stat-like');
    if (a) a.textContent = seen;
    if (b) b.textContent = applied;
    if (t) t.textContent = cards.length - skip;
    if (k) k.textContent = skip;
    if (l) l.textContent = like;
  }

  function markSeen(id) {
    if (!id) return;
    var s = get(id);
    if (!s.seen) { s.seen = Date.now(); s.seenAt = s.seen; save(); }
    var c = document.querySelector('.card[data-id="' + id + '"]');
    if (c) { paint(c); counters(); }
  }

  // Carrousel : fleches, glisser au doigt, compteur. Reutilise pour les cartes
  // trouvees par le telephone, qui sont ajoutees apres le chargement.
  function wireGallery(g) {
    var track = g.querySelector('.track');
    if (!track) return;
    var n = track.children.length;
    if (n < 2) {
      g.addEventListener('click', function () {
        window.open(g.dataset.url, '_blank');
        markSeen(g.dataset.id);
      });
      return;
    }
    var pos = g.querySelector('.pos');
    var i = 0, x0 = null, dx = 0, swiped = false;

    function go(k) {
      i = (k + n) % n;
      track.style.transform = 'translateX(' + (-i * 100) + '%)';
      if (pos) pos.textContent = (i + 1) + '/' + n;
      swiped = true;
      setTimeout(function () { swiped = false; }, 60);
    }

    g.querySelector('.prev').addEventListener('click', function (e) { e.stopPropagation(); go(i - 1); });
    g.querySelector('.next').addEventListener('click', function (e) { e.stopPropagation(); go(i + 1); });

    g.addEventListener('pointerdown', function (e) { x0 = e.clientX; dx = 0; });
    g.addEventListener('pointermove', function (e) { if (x0 !== null) dx = e.clientX - x0; });
    g.addEventListener('pointerup', function () {
      if (x0 !== null && Math.abs(dx) > 30) go(i + (dx < 0 ? 1 : -1));
      x0 = null;
    });
    g.addEventListener('pointercancel', function () { x0 = null; });
    g.addEventListener('click', function (e) {
      if (swiped || Math.abs(dx) > 10) { e.preventDefault(); return; }
      window.open(g.dataset.url, '_blank');
      markSeen(g.dataset.id);
    });
  }

  function wireCards() {
    refreshCards().forEach(function (c) {
      if (c.dataset.wired) return;
      c.dataset.wired = '1';
      var id = c.dataset.id;
      c.addEventListener('click', function (e) {
        var btnSave = e.target.closest('.suivi-save');
        if (btnSave) {
          e.stopPropagation();
          var s = get(id);
          var inp = c.querySelector('.suivi-date');
          if (inp && inp.value) {
            var t = new Date(inp.value).getTime();
            if (t) {
              s.visitAt = t;
              s.stage = 'visit';
              s.suiviAt = Date.now();
            }
          }
          save(); paint(c); counters(); applyFilter();
          return;
        }
        var link = e.target.closest('a[href]');
        if (link) markSeen(id);
      });
      c.addEventListener('change', function (e) {
        var sel = e.target.closest('.suivi-sel');
        if (!sel) return;
        e.stopPropagation();
        var s = get(id);
        s.stage = sel.value;
        s.suiviAt = Date.now();
        if (sel.value === 'applied') s.visitAt = 0;
        save(); paint(c); counters(); applyFilter();
      });
      var sb = c.querySelector('.seen-btn');
      var ab = c.querySelector('.applied-btn');
      var lb = c.querySelector('.like-btn');
      if (lb) lb.addEventListener('click', function (e) {
        e.stopPropagation();
        var s = get(id);
        s.like = s.like ? 0 : Date.now();
        s.likeAt = Date.now();
        // aimer une annonce la sort du seau "sans interet" : elle reapparait dans Tout
        if (s.like && s.skip) { s.skip = 0; s.skipAt = Date.now(); }
        save(); paint(c); applyFilter();
      });
      if (sb) sb.addEventListener('click', function (e) {
        e.stopPropagation();
        var s = get(id);
        s.seen = s.seen ? 0 : Date.now();
        s.seenAt = Date.now();
        save(); paint(c); counters();
      });
      if (ab) ab.addEventListener('click', function (e) {
        e.stopPropagation();
        var s = get(id);
        s.applied = s.applied ? 0 : Date.now();
        s.suiviAt = Date.now();
        if (s.applied) {
          s.stage = 'applied';
          if (!s.seen) { s.seen = Date.now(); s.seenAt = s.seen; }
        } else {
          s.stage = '';
          s.visitAt = 0;
        }
        save(); paint(c); counters(); applyFilter();
      });
      var kb = c.querySelector('.skip-btn');
      if (kb) kb.addEventListener('click', function (e) {
        e.stopPropagation();
        var s = get(id);
        var now = Date.now();
        s.skip = s.skip ? 0 : now;
        s.skipAt = now;
        if (!s.skip && !s.seen) { s.seen = now; s.seenAt = now; }
        save(); paint(c); applyFilter();
      });
      var g = c.querySelector('[data-gal]');
      if (g) wireGallery(g);
    });
  }

  function applyFilter() {
    refreshCards().forEach(function (c) {
      var s = state[c.dataset.id] || {};
      var show = filterMode === 'all' ? !s.skip
        : filterMode === 'todo' ? !s.skip && !s.seen
        : filterMode === 'liked' ? !!s.like
        : filterMode === 'applied' ? !!s.applied
        : filterMode === 'skipped' ? !!s.skip
        : !s.skip;
      c.classList.toggle('hide', !(show && passe(c)));
    });
    majCompteurs();
    paintVisits();
  }

  // ---------------------------------------------------------------------
  // Bandeau des visites a venir : la seule chose qui doit sauter aux yeux
  // quand on ouvre la page. Trie par date, disparait 3 h apres la visite.
  // ---------------------------------------------------------------------
  function visitDay(ms) {
    var d = new Date(ms);
    var t0 = new Date(); t0.setHours(0, 0, 0, 0);
    var jour = new Date(ms); jour.setHours(0, 0, 0, 0);
    var diff = Math.round((jour.getTime() - t0.getTime()) / 86400000);
    if (diff === 0) return "aujourd'hui";
    if (diff === 1) return 'demain';
    var noms = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
    return noms[d.getDay()] + ' ' + two(d.getDate()) + '/' + two(d.getMonth() + 1);
  }

  function paintVisits() {
    var box = document.getElementById('visits');
    if (!box) return;
    var now = Date.now();
    var list = [];
    Object.keys(state).forEach(function (id) {
      var s = state[id] || {};
      if (s.stage !== 'visit' || !s.visitAt) return;
      if (s.visitAt < now - 3 * 3600 * 1000) return;
      var c = document.querySelector('.card[data-id="' + id + '"]');
      if (!c) return;
      var a = c.querySelector('h3 a');
      list.push({ id: id, at: s.visitAt, title: a ? a.textContent : id, price: c.dataset.price });
    });
    list.sort(function (x, y) { return x.at - y.at; });
    if (!list.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = list.map(function (v) {
      var d = new Date(v.at);
      return '<button type="button" class="visit-item" data-goto="' + h(v.id) + '">' +
        '<span class="vi-when">' + visitDay(v.at) + ' ' + two(d.getHours()) + 'h' + two(d.getMinutes()) + '</span>' +
        '<span class="vi-title">' + h(v.title) + '</span>' +
        (v.price ? '<span class="vi-price">' + euros(v.price) + '</span>' : '') +
        '</button>';
    }).join('');
    Array.prototype.forEach.call(box.querySelectorAll('[data-goto]'), function (b) {
      b.addEventListener('click', function () {
        var c = document.querySelector('.card[data-id="' + b.dataset.goto + '"]');
        if (!c) return;
        if (c.classList.contains('hide')) {
          var all = document.querySelector('.filters button[data-filter="all"]');
          if (all) all.click();
        }
        c.scrollIntoView({ block: 'start' });
        c.classList.add('flash');
        setTimeout(function () { c.classList.remove('flash'); }, 1600);
      });
    });
  }

  // pastille de chaque section : "3 / 12" quand un filtre cache des cartes
  function majCompteurs() {
    Array.prototype.forEach.call(document.querySelectorAll('.sec'), function (sec) {
      var pill = sec.querySelector('h2 .count');
      if (!pill) return;
      var all = Array.prototype.slice.call(sec.querySelectorAll('.card[data-id]'));
      var vis = all.filter(function (c) { return !c.classList.contains('hide'); }).length;
      // le total suit la liste : les annonces du telephone s'y ajoutent en direct
      pill.dataset.total = String(all.length);
      var total = Number(pill.dataset.total);
      pill.textContent = vis === total ? String(total) : vis + ' / ' + total;
    });
    counters();
  }

  // ---------------------------------------------------------------------
  // Rafraichissement depuis le telephone.
  // Le telephone interroge lui-meme Bien'ici a l'ouverture de la page : les
  // annonces publiees depuis le dernier passage arrivent sans PC et sans
  // runner. Trajets estimes par code postal (voir lib/live.mjs).
  // ---------------------------------------------------------------------
  var LIVE_KEY = KEY + '-live';
  // Version du bareme cote telephone : une annonce memorisee avant un
  // changement de critere doit etre renottee, sinon elle garde a l'ecran les
  // doutes et la note de l'ancien bareme.
  // 4 : bonus meuble, comme le serveur.
  var LIVE_VERSION = 4;
  var liveAds = [];
  var liveAt = 0;
  var liveBusy = false;

  function h(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;';
    });
  }

  function euros(n) { return Math.round(Number(n) || 0).toLocaleString('fr-FR') + ' €'; }

  function deaccent(s) {
    var n = String(s || '').normalize('NFD');
    var out = '';
    for (var i = 0; i < n.length; i++) {
      var c = n.charCodeAt(i);
      if (c < 768 || c > 879) out += n.charAt(i);
    }
    return out;
  }

  function slug(s) {
    return deaccent(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  function sized(u, w, hh) {
    return u + (u.indexOf('?') >= 0 ? '&' : '?') + 'width=' + w + '&height=' + hh + '&fit=cover';
  }

  // Renote une annonce du telephone enregistree avec un ancien bareme. La
  // description n'est pas gardee, mais le prix, la surface, les chambres, les
  // trajets et le resume des tailles suffisent a reappliquer note et doutes.
  function upgradeLive(a) {
    if (!a || a.lv === LIVE_VERSION || !LIVE) return a;
    var price = a.price || 0;
    var surface = a.surface;
    var beds = a.bedrooms;
    var t = a.travel || {};
    function ramp(x, ideal, max) {
      if (x == null) return 1;
      var r = (x - ideal) / Math.max(1, max - ideal);
      return Math.max(0, Math.min(1, r));
    }
    var s = 100;
    var over = (price - LIVE.target) / Math.max(1, LIVE.maxPrice - LIVE.target);
    if (over > 0) s -= Math.min(1, over) * 18;
    s -= ramp(t.pasteur, LIVE.anchors.pasteur.ideal, LIVE.anchors.pasteur.max) * 30;
    s -= ramp(t.orsay, LIVE.anchors.orsay.ideal, LIVE.anchors.orsay.max) * 32;
    if (t.pasteur == null) s -= 12;
    if (t.orsay == null) s -= 12;
    s -= ramp(t.carEtrechy, LIVE.anchors.car.ideal, LIVE.anchors.car.ideal + 40) * LIVE.anchors.car.weight;

    var chs = [];
    var m = String(a.ch || '').match(/(\\d+(?:[.,]\\d+)?)\\s*m²/g) || [];
    for (var i = 0; i < m.length; i++) chs.push(parseFloat(m[i].replace(',', '.')));
    var chMin = chs.length ? Math.min.apply(null, chs) : null;
    var place = beds >= 2 && chs.length >= beds && chMin >= LIVE.minBedroom + 2;
    if (surface) {
      var gain = Math.max(0, Math.min(1, (surface - 40) / 30));
      var malus = (1 - gain) * 18;
      if (place) malus *= 0.25;
      s -= malus;
      if (surface >= 85) s += 2;
    }
    // Meublé : le bonus est memorise avec l'annonce par toLiveAd.
    if (a.furnished) s += LIVE.furnishedBonus;
    s = Math.round(Math.max(0, Math.min(100, s)));

    var flags = (a.flags || []).filter(function (f) {
      return !/m² : (étroit|sous les)|chambre .*m²|probablement petites/.test(f);
    });
    if (chs.length && chMin < LIVE.minBedroom) {
      flags.push('chambre ' + chMin + ' m² : juste pour un lit double + un bureau');
    }
    if (chs.length < 2 && beds >= 2 && surface && surface / beds < LIVE.surfacePerBedroom) {
      flags.push(surface + ' m² pour ' + beds + ' chambres : chambres probablement petites');
    }
    var dur = 0;
    for (var f = 0; f < flags.length; f++) {
      if (flags[f].indexOf('au-dessus du plafond') >= 0 || flags[f].indexOf('(limite') >= 0 ||
          flags[f].indexOf('chambre ') >= 0 || flags[f].indexOf('probablement petites') >= 0) dur++;
    }
    a.score = s;
    a.flags = flags;
    a.bucket = s >= 60 && !dur ? 'match' : 'maybe';
    a.lv = LIVE_VERSION;
    return a;
  }

  function loadLive() {
    try {
      var o = JSON.parse(localStorage.getItem(LIVE_KEY) || '{}');
      liveAds = (o.ads || []).filter(function (a) {
        return a && a.id && a.pubAt && Date.now() - a.pubAt < 21 * 24 * 3600 * 1000;
      }).map(upgradeLive);
      liveAt = o.at || 0;
    } catch (e) { liveAds = []; liveAt = 0; }
  }

  function saveLive() {
    try {
      localStorage.setItem(LIVE_KEY, JSON.stringify({ at: liveAt, ads: liveAds.slice(0, 40) }));
    } catch (e) {}
  }

  function liveStatus(txt) {
    var el = document.getElementById('live-state');
    if (el) el.textContent = txt;
  }

  function ago(ms) {
    var m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return "à l'instant";
    if (m < 60) return 'il y a ' + m + ' min';
    var hh = Math.round(m / 60);
    if (hh < 24) return 'il y a ' + hh + ' h';
    return 'il y a ' + Math.round(hh / 24) + ' j';
  }

  // Meme pastille que la carte rendue par le PC : lettre A-G de l'annonce,
  // valeur chiffree en infobulle. Rien si le site ne publie pas la classe.
  function energyPill(label, letter, value) {
    var l = String(letter || '').toUpperCase();
    if (!/^[A-G]$/.test(l)) return '';
    var unit = label === 'DPE' ? 'kWh/m²/an' : 'kg CO₂/m²/an';
    var n = Number(value);
    var title = (label === 'DPE'
      ? 'Diagnostic de performance énergétique'
      : "Indice d'émission de gaz à effet de serre") +
      ' : classe ' + l + (n > 0 ? ' (' + n + ' ' + unit + ')' : '');
    return '<span class="en" title="' + h(title) + '"><span class="en-lbl">' + label + '</span>' +
      '<span class="en-letter dpe-' + l + '">' + l + '</span></span>';
  }

  // Critere DPE/GES commun a la page : A est la meilleure classe. Une lettre
  // absente (ou inconnue) ne rejette pas, le site ne la publie pas toujours.
  function energyTooLow(letter) {
    if (!letter || !LIVE.minEnergy) return false;
    var l = String(letter).toUpperCase();
    return /^[A-G]$/.test(l) && l > LIVE.minEnergy;
  }

  // Barème trajet /100, identique au calcul serveur : 100 quand Pasteur et Orsay
  // sont tous deux à l'idéal, 0 quand les deux dépassent leur maximum. Chaque
  // point perdu ici coûte 0,62 point sur la note globale (30 + 32 = 62).
  function travelNote(t) {
    if (!LIVE || !t || t.pasteur == null || t.orsay == null) return null;
    function rampe(x, ideal, max) {
      return Math.max(0, Math.min(1, (x - ideal) / Math.max(1, max - ideal)));
    }
    var rp = rampe(t.pasteur, LIVE.anchors.pasteur.ideal, LIVE.anchors.pasteur.max);
    var ro = rampe(t.orsay, LIVE.anchors.orsay.ideal, LIVE.anchors.orsay.max);
    return Math.round(100 * (1 - (rp * 30 + ro * 32) / 62));
  }

  function liveCard(a) {
    var imgs = a.images && a.images.length ? a.images : (a.image ? [a.image] : []);
    var gal;
    if (!imgs.length) {
      gal = '<div class="gallery empty"><span>pas de photo</span></div>';
    } else {
      var slides = '';
      for (var i = 0; i < imgs.length; i++) {
        slides += '<img src="' + h(imgs[i]) + '" alt="" ' + (i ? 'loading="lazy" ' : '') + 'draggable="false">';
      }
      var nav = '';
      if (imgs.length > 1) {
        nav = '<button class="nav prev" aria-label="photo precedente">&#8249;</button>' +
          '<button class="nav next" aria-label="photo suivante">&#8250;</button>' +
          '<span class="pos">1/' + imgs.length + '</span>';
      }
      gal = '<div class="gallery" data-gal data-id="' + h(a.id) + '" data-url="' + h(a.url) + '">' +
        nav + '<div class="track">' + slides + '</div></div>';
    }

    var t = a.travel || {};
    var tNote = travelNote(t);

    function chip(label, value, tone) {
      return '<span class="chip ' + tone + '"><b>' + h(label) + '</b> ' + h(value) + '</span>';
    }

    var flags = '';
    if (a.flags && a.flags.length) {
      flags = '<ul class="flags">';
      for (var j = 0; j < a.flags.length; j++) flags += '<li>' + h(a.flags[j]) + '</li>';
      flags += '</ul>';
    }

    var pubAt = a.pubAt || 0;
    var mins = Math.round((Date.now() - pubAt) / 60000);
    var age = !pubAt ? 'date inconnue'
      : mins < 60 ? 'il y a ' + Math.max(1, mins) + ' min'
      : mins < 1440 ? 'il y a ' + Math.round(mins / 60) + ' h'
      : 'il y a ' + Math.round(mins / 1440) + ' j';
    var eurM2 = a.surface ? (a.price / a.surface).toFixed(1) : '?';
    var bucket = a.bucket === 'match' ? 'match' : 'maybe';
    var badge = bucket === 'match'
      ? '<span class="bucket b-ret">Retenu</span>'
      : '<span class="bucket b-hes">Hésitation</span>';
    var energy = energyPill('DPE', a.dpe, a.dpeValue) + energyPill('GES', a.ges, a.gesValue);

    return '<article class="card live ' + bucket + '" data-id="' + h(a.id) +
      '" data-pub="' + pubAt + '" data-score="' + (a.score || 0) + '"' +
      ' data-price="' + (a.price || 0) + '" data-rooms="' + (a.rooms == null ? '' : a.rooms) + '"' +
      ' data-beds="' + (a.bedrooms == null ? '' : a.bedrooms) + '" data-surface="' + (a.surface == null ? '' : a.surface) + '"' +
      ' data-p="' + (t.pasteur == null ? '' : t.pasteur) + '" data-o="' + (t.orsay == null ? '' : t.orsay) + '"' +
      ' data-zone="' + h(a.zone || '') + '" data-src="bienici"' +
      ' data-q="' + h([a.subject, a.city, a.zip, a.zone].filter(Boolean).join(' ').toLowerCase()) + '">' +
      '<div class="ribbon">Postulé</div>' +
      gal +
      '<div class="body"><header>' +
      '<div class="score">' + (a.score || 0) + '<small>/100</small></div>' +
      '<div class="head">' +
      '<h3>' + badge + ' <span class="bucket b-tel">Téléphone</span> ' +
      '<a href="' + h(a.url) + '" target="_blank" rel="noopener">' + h(a.subject) + '</a></h3>' +
      '<div class="meta"><b>' + euros(a.price) + '</b>/mois · ' + h(a.surface == null ? '?' : a.surface) + ' m² · ' +
      eurM2 + ' €/m² · ' + h(a.rooms == null ? '?' : a.rooms) + ' pièces · ' +
      h(a.bedrooms == null ? '?' : a.bedrooms) + ' ch. · ' + h(a.city) + ' (' + h(a.zip) + ')</div>' +
      (energy ? '<div class="energy">' + energy + '</div>' : '') +
      '<div class="when"><span class="new">nouvelle</span> publiée ' + age + ' ' +
      '<a class="srcbadge s-bienici" href="' + h(a.url) + '" target="_blank" rel="noopener">Bien’ici</a></div>' +
      '</div></header>' +
      '<div class="chips">' +
      chip('Pasteur', t.pasteur == null ? '?' : t.pasteur + ' min', t.pasteur != null && t.pasteur <= LIVE.anchors.pasteur.max ? 'ok' : 'bad') +
      chip('Orsay', t.orsay == null ? '?' : t.orsay + ' min', t.orsay != null && t.orsay <= LIVE.anchors.orsay.max ? 'ok' : 'bad') +
      chip('Trajet', tNote == null ? '?' : tNote + '/100', tNote == null ? 'neutral' : tNote >= 70 ? 'ok' : tNote >= 40 ? 'neutral' : 'bad') +
      (a.furnished ? chip('Meublé', '+' + LIVE.furnishedBonus, 'ok') : '') +
      chip('Étréchy (voiture)', t.carEtrechy == null ? '?' : t.carEtrechy + ' min', 'neutral') +
      chip('zone', a.zone || '', 'neutral') +
      '</div>' +
      (a.ch ? '<div class="chbed">Chambres : <b>' + h(a.ch) + '</b></div>' : '') +
      flags +
      '<div class="actions"><button class="act like-btn" data-act="like">♥ J’aime</button>' +
      '<button class="act seen-btn" data-act="seen">Marquer vu</button>' +
      '<button class="act applied-btn" data-act="applied">J’ai postulé</button>' +
      '<button class="act skip-btn" data-act="skip">Ça m’intéresse pas</button></div>' +
      '</div></article>';
  }

  // Les annonces du telephone ne sont plus une section a part : elles entrent
  // dans la liste unique, a leur place dans le tri par date, avec un liseré bleu
  // et l'etiquette "Telephone". Un nouveau passage remplace les precedentes.
  function paintLive() {
    var main = document.querySelector('section.sec');
    if (!main) return;
    var old = main.querySelectorAll('.card.live');
    for (var k = 0; k < old.length; k++) old[k].parentNode.removeChild(old[k]);
    refreshCards();
    // une annonce deja presente dans le rapport (construit par le PC) n'est pas repetee
    var liste = [];
    for (var i = 0; i < liveAds.length; i++) {
      if (document.querySelector('.card[data-id="' + liveAds[i].id + '"]')) continue;
      // une annonce deja memorisee avant le critere DPE/GES ne doit pas revenir
      if (energyTooLow(liveAds[i].dpe) || energyTooLow(liveAds[i].ges)) continue;
      liste.push(liveAds[i]);
    }
    var html = liste.map(function (a) { return liveCard(a); }).join('');
    if (html) main.insertAdjacentHTML('beforeend', html);
    wireCards();
    sortCards(sortMode);
    refreshCards().forEach(paint);
    applyFilter();
    liveStatus(liste.length
      ? liste.length + ' annonce(s) du téléphone dans la liste'
      : (liveAt ? 'aucune nouveauté du téléphone' : 'pas encore cherché sur cet appareil'));
  }

  // Meublé : même détection que le serveur (drapeau du site ou texte).
  function furnishedAd(a) {
    if (a.isFurnished === true) return true;
    var txt = String((a.title || '') + ' ' + (a.description || ''));
    var cleaned = txt.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/non[\s-]*meublee?s?/g, ' ');
    return /\bmeublee?s?\b|furnished/.test(cleaned);
  }

  function toLiveAd(a) {
    if (!a || !a.id) return null;
    var zip = a.postalCode ? String(a.postalCode) : '';
    var ref = LIVE.zips[zip];
    if (!ref) return null;

    var price = Math.round(Number(a.price) || 0);
    var surface = Math.round(Number(a.surfaceArea)) || null;
    var rooms = a.roomsQuantity == null ? null : Number(a.roomsQuantity);
    var beds = a.bedroomsQuantity == null ? null : Number(a.bedroomsQuantity);
    var desc = String(a.description || '').replace(/<[^>]+>/g, ' ').toLowerCase();
    var furnished = furnishedAd(a);
    var chs = taillesChambres(a.description);

    if (!price || price > LIVE.priceCeil) return null;
    if (rooms != null && rooms < LIVE.minRooms) return null;
    if (beds != null && beds < LIVE.minBedrooms) return null;
    if (surface && surface < LIVE.minSurface) return null;
    if (surface && price / surface < LIVE.minEurPerM2) return null;
    // deux tailles de chambre connues : la plus petite doit passer le plancher
    if (chs.length >= 2 && Math.min.apply(null, chs) < LIVE.minBedroomHard) return null;
    if (desc.indexOf('colocation') >= 0 || desc.indexOf('chambre chez') >= 0) return null;
    // Meme critere DPE/GES que le PC : E, F ou G ecarte. Une classe absente
    // laisse passer l'annonce, le site ne la publie pas toujours.
    if (energyTooLow(a.energyClassification) || energyTooLow(a.greenhouseGazClassification)) return null;

    var t = { pasteur: ref[0], orsay: ref[1], carEtrechy: ref[2] };

    function ramp(x, ideal, max) {
      if (x == null) return 1;
      var r = (x - ideal) / Math.max(1, max - ideal);
      return Math.max(0, Math.min(1, r));
    }

    var s = 100;
    var over = (price - LIVE.target) / Math.max(1, LIVE.maxPrice - LIVE.target);
    if (over > 0) s -= Math.min(1, over) * 18;
    s -= ramp(t.pasteur, LIVE.anchors.pasteur.ideal, LIVE.anchors.pasteur.max) * 30;
    s -= ramp(t.orsay, LIVE.anchors.orsay.ideal, LIVE.anchors.orsay.max) * 32;
    if (t.pasteur == null) s -= 12;
    if (t.orsay == null) s -= 12;
    s -= ramp(t.carEtrechy, LIVE.anchors.car.ideal, LIVE.anchors.car.ideal + 40) * LIVE.anchors.car.weight;
    // Meme logique que le PC : la surface pese sur la note, sauf quand les
    // tailles publiees montrent que la place est dans les chambres.
    var chMin = chs.length ? Math.min.apply(null, chs) : null;
    var placeDansChambres = beds >= 2 && chs.length >= beds && chMin >= LIVE.minBedroom + 2;
    if (surface) {
      var gain = Math.max(0, Math.min(1, (surface - 40) / 30));
      var malus = (1 - gain) * 18;
      if (placeDansChambres) malus *= 0.25;
      s -= malus;
      if (surface >= 85) s += 2;
    }
    // Meublé : le même bonus que le serveur.
    if (furnished) s += LIVE.furnishedBonus;
    s = Math.round(Math.max(0, Math.min(100, s)));

    var flags = [];
    if (beds == null) flags.push("nombre de chambres non précisé dans l'annonce");
    if (surface == null) flags.push('surface non précisée');
    if (price > LIVE.maxPrice) flags.push(price + ' € : ' + Math.round(price - LIVE.maxPrice) + ' € au-dessus du plafond');
    if (chs.length) {
      var petiteCh = Math.min.apply(null, chs);
      if (petiteCh < LIVE.minBedroom) {
        var partiel = beds && beds > chs.length ? ' (' + chs.length + ' sur ' + beds + ')' : '';
        flags.push('chambre ' + petiteCh + ' m²' + partiel + ' : juste pour un lit double + un bureau');
      }
    }
    if (chs.length < 2 && beds >= 2 && surface && surface / beds < LIVE.surfacePerBedroom) {
      flags.push(surface + ' m² pour ' + beds + ' chambres : chambres probablement petites');
    }
    if (t.pasteur != null && t.pasteur > LIVE.anchors.pasteur.max) flags.push('Pasteur ' + t.pasteur + ' min (limite ' + LIVE.anchors.pasteur.max + ')');
    if (t.orsay != null && t.orsay > LIVE.anchors.orsay.max) flags.push('Orsay ' + t.orsay + ' min (limite ' + LIVE.anchors.orsay.max + ')');

    // Un point "dur" interdit le badge Retenu : prix hors plafond, trajet hors
    // limite, ou chambres trop justes pour un lit double + bureau.
    var dur = 0;
    for (var f = 0; f < flags.length; f++) {
      if (flags[f].indexOf('au-dessus du plafond') >= 0 || flags[f].indexOf('(limite') >= 0 ||
          flags[f].indexOf('chambre ') >= 0 || flags[f].indexOf('probablement petites') >= 0) dur++;
    }

    var typeFr = a.propertyType === 'house' ? 'maison' : 'appartement';
    var pieces = rooms || 1;
    var photos = [];
    var src = a.photos || [];
    for (var i = 0; i < src.length; i++) {
      var u = src[i] && src[i].url;
      if (u) photos.push(u);
    }

    return {
      id: 'bc-' + a.id,
      subject: a.title || (typeFr + ' ' + pieces + ' pièces ' + (a.city || '')),
      url: 'https://www.bienici.com/annonce/location/' + slug(a.city || '') + '/' + typeFr + '/' +
        pieces + 'piece' + (pieces > 1 ? 's' : '') + '/' + a.id,
      price: price,
      city: a.city || '',
      zip: zip,
      rooms: rooms,
      bedrooms: beds,
      surface: surface,
      // classes reprises telles quelles de l'API Bien'ici
      dpe: a.energyClassification || null,
      ges: a.greenhouseGazClassification || null,
      dpeValue: Number(a.energyValue) || null,
      gesValue: Number(a.greenhouseGazValue) || null,
      pubAt: a.publicationDate ? new Date(a.publicationDate).getTime() : 0,
      images: photos.slice(0, 10).map(function (p) { return sized(p, 520, 390); }),
      image: photos[0] ? sized(photos[0], 400, 300) : null,
      score: s,
      bucket: s >= 60 && !dur ? 'match' : 'maybe',
      // taille des chambres, si l'annonce l'ecrit (fonctions embarquees plus haut)
      ch: resumeChambres(chs, beds),
      furnished: furnished,
      flags: flags,
      travel: t,
      zone: ref[3] || '',
      lv: LIVE_VERSION,
    };
  }

  function refreshLive(force) {
    if (!LIVE || !LIVE.zones || !LIVE.zones.length || liveBusy) return;
    if (!force && liveAt && Date.now() - liveAt < 2 * 60000) {
      liveStatus('vérifié ' + ago(liveAt));
      return;
    }
    liveBusy = true;
    liveStatus('recherche des annonces publiées depuis…');

    // pastille du bouton, ecrite ici sans passer par scanStep : ce bloc doit rester
    // autonome (il tourne aussi sur les anciennes pages, sans le bouton).
    function telStep(s, txt) {
      var el = document.querySelector('#scan-steps .step[data-k="tel"]');
      if (!el) return;
      el.setAttribute('data-s', s || 'wait');
      if (txt) el.innerHTML = '<i></i>' + txt;
    }

    var ctl = new AbortController();
    var stop = setTimeout(function () { ctl.abort(); }, 15000);

    function page(p) {
      var size = LIVE.pageSize || 60;
      var f = {
        size: size,
        from: (p - 1) * size,
        filterType: 'rent',
        propertyType: ['flat', 'house'],
        onTheMarket: [true],
        maxPrice: LIVE.priceCeil,
        minRooms: LIVE.minRooms,
        page: p,
        sortBy: 'publicationDate',
        sortOrder: 'desc',
        zoneIdsByTypes: { zoneIds: LIVE.zones },
      };
      var u = LIVE.api + '?filters=' + encodeURIComponent(JSON.stringify(f)) + '&extensionType=extended';
      return fetch(u, { signal: ctl.signal, cache: 'no-store' })
        .then(function (r) {
          if (!r.ok) throw new Error('http ' + r.status);
          return r.json();
        })
        .then(function (j) { return (j && j.realEstateAds) || []; });
    }

    function more(prev, p) {
      return prev.then(function (acc) {
        return page(p).then(function (l) { return acc.concat(l); }, function () { return acc; });
      });
    }

    var total = Math.max(1, LIVE.pages || 2);
    var chain = page(1);
    for (var k = 2; k <= total; k++) chain = more(chain, k);

    chain.then(function (list) {
      clearTimeout(stop);
      var connus = {};
      var i;
      for (i = 0; i < liveAds.length; i++) connus[liveAds[i].id] = 1;
      for (i = 0; i < cards.length; i++) connus[cards[i].dataset.id] = 1;

      // Complete les annonces deja affichees avec les classes DPE/GES du jour
      // (les anciennes entrées du telephone n'en avaient pas).
      for (i = 0; i < list.length; i++) {
        var maj = toLiveAd(list[i]);
        if (!maj || (!maj.dpe && !maj.ges)) continue;
        for (var n = 0; n < liveAds.length; n++) {
          if (liveAds[n].id === maj.id) {
            liveAds[n].dpe = maj.dpe;
            liveAds[n].ges = maj.ges;
            liveAds[n].dpeValue = maj.dpeValue;
            liveAds[n].gesValue = maj.gesValue;
          }
        }
      }

      // On ne garde que ce qui est paru depuis la derniere visite sur ce telephone
      // (avec 12 h de marge la premiere fois, 7 jours sans historique). Sinon les
      // annonces anciennes que le rapport n'a jamais affichees passeraient pour neuves.
      var depuis = liveAt ? liveAt - 12 * 3600 * 1000 : Date.now() - 7 * 24 * 3600 * 1000;

      var trouve = [];
      for (i = 0; i < list.length; i++) {
        var ad = toLiveAd(list[i]);
        if (!ad || connus[ad.id]) continue;
        if (!ad.pubAt || ad.pubAt < depuis) continue;
        connus[ad.id] = 1;
        trouve.push(ad);
      }
      trouve.sort(function (x, y) { return (y.pubAt || 0) - (x.pubAt || 0); });

      liveAds = trouve.concat(liveAds).slice(0, 40);
      liveAt = Date.now();
      saveLive();
      paintLive();
      liveStatus(trouve.length
        ? trouve.length + ' nouvelle(s) ajoutée(s) à la liste · vérifié ' + ago(liveAt)
        : 'rien de nouveau · vérifié ' + ago(liveAt));
      liveBusy = false;
      telStep('ok', trouve.length ? 'Téléphone · ' + trouve.length + ' nouvelle(s)' : 'Téléphone · à jour');
    }).catch(function () {
      clearTimeout(stop);
      liveBusy = false;
      liveStatus('hors ligne — ' + (liveAt ? 'dernier essai ' + ago(liveAt) : 'jamais vérifié'));
      telStep('ko', 'Téléphone · hors ligne');
    });
  }

  // ---------------------------------------------------------------------
  // Synchronisation telephone <-> PC.
  // Deux sources, dans cet ordre :
  //   1. state.json, publie avec la page : meme origine, marche PC eteint,
  //      mais il a quelques minutes de retard ;
  //   2. le tunnel du PC, quand il repond : etat a la seconde.
  // L'etat fusionne est garde dans le navigateur, sinon un telephone hors
  // ligne repartirait de ses seules donnees locales.
  // ---------------------------------------------------------------------
  function applyRemote(distant) {
    if (!distant || typeof distant !== 'object') return false;
    var before = JSON.stringify(state);
    state = mergeState(state, distant);
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
    var changed = JSON.stringify(state) !== before;
    if (changed && window.__colocRepaint) window.__colocRepaint();
    return changed;
  }

  function pullStatic() {
    return fetch('state.json?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d) applyRemote(d); })
      .catch(function () {});
  }

  function pullTunnel() {
    return fetch('tunnel.txt?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (t) {
        var base = (t || '').trim();
        // pas de backslash ici : ce code vit dans un gabarit, ils seraient manges
        if (base.indexOf('http') !== 0) { remote = null; return; }
        remote = base.replace(/[/]+$/, '');
        var ctl = new AbortController();
        var timer = setTimeout(function () { ctl.abort(); }, 3000);
        return fetch(remote + '/api/state?t=' + Date.now(), { signal: ctl.signal, cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (distant) {
            clearTimeout(timer);
            applyRemote(distant || {});
            // renvoie l'etat fusionne : un like fait hors ligne remonte au PC
            save();
          })
          .catch(function () {
            clearTimeout(timer);
            remote = null;
          });
      })
      .catch(function () { remote = null; });
  }

  function syncRemote() {
    pullStatic();
    pullTunnel();
  }

  function pullApi() {
    return fetch('/api/state?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (applyRemote(d || {})) save(); })
      .catch(function () {});
  }

  function boot() {

  // 1. cartes du rapport + etat deja memorise
  refreshCards();
  wireCards();

  // 2. filtres rapides (Tout / Pas encore vues / Postulées / Sans intérêt)
  var filters = document.querySelectorAll('.filters button');
  Array.prototype.forEach.call(filters, function (b) {
    b.addEventListener('click', function () {
      Array.prototype.forEach.call(filters, function (x) { x.classList.remove('on'); });
      b.classList.add('on');
      filterMode = b.dataset.filter;
      applyFilter();
    });
  });

  // 2b. panneau de filtres cumulables (loyer, pieces, chambres, surface, trajets,
  // site, zone, fraicheur, photo) : reglages gardes sur cet appareil
  var FILT_IDS = { price: 'f-price', rooms: 'f-rooms', beds: 'f-beds', surface: 'f-surface', p: 'f-p', o: 'f-o', src: 'f-src', zone: 'f-zone' };

  function saveFilt() {
    try { localStorage.setItem(FILT_KEY, JSON.stringify(filt)); } catch (e) {}
  }

  function resumeFilt() {
    var n = 0;
    var q = document.getElementById('f-q');
    if (q) { q.value = filt.q || ''; if (filt.q) n++; }
    Object.keys(FILT_IDS).forEach(function (k) {
      var el = document.getElementById(FILT_IDS[k]);
      if (!el) return;
      el.value = filt[k] ? String(filt[k]) : '';
      if (el.value) n++;
    });
    var cn = document.getElementById('f-new');
    if (cn) { cn.checked = !!filt.nw; if (filt.nw) n++; }
    var cp = document.getElementById('f-photo');
    if (cp) { cp.checked = !!filt.photo; if (filt.photo) n++; }
    var st = document.getElementById('filter-state');
    if (st) st.textContent = n ? n + ' actif(s)' : 'aucun';
    // filtres deja actifs au chargement : on ouvre le panneau pour qu'ils se voient
    var panel = document.getElementById('filterpanel');
    if (panel && n && !panel.dataset.vu) panel.open = true;
    if (panel) panel.dataset.vu = '1';
  }

  try {
    var garde = JSON.parse(localStorage.getItem(FILT_KEY) || '{}');
    if (garde && typeof garde === 'object') {
      filt.q = garde.q ? String(garde.q) : '';
      filt.price = Number(garde.price) || 0;
      filt.rooms = Number(garde.rooms) || 0;
      filt.beds = Number(garde.beds) || 0;
      filt.surface = Number(garde.surface) || 0;
      filt.p = Number(garde.p) || 0;
      filt.o = Number(garde.o) || 0;
      filt.src = garde.src ? String(garde.src) : '';
      filt.zone = garde.zone ? String(garde.zone) : '';
      filt.nw = !!garde.nw;
      filt.photo = !!garde.photo;
    }
  } catch (e) {}

  Object.keys(FILT_IDS).forEach(function (k) {
    var el = document.getElementById(FILT_IDS[k]);
    if (!el) return;
    el.addEventListener('change', function () {
      filt[k] = (k === 'src' || k === 'zone') ? el.value : (Number(el.value) || 0);
      saveFilt();
      resumeFilt();
      applyFilter();
    });
  });

  ['f-new', 'f-photo'].forEach(function (id) {
    var el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', function () {
      if (id === 'f-new') filt.nw = !!el.checked; else filt.photo = !!el.checked;
      saveFilt();
      resumeFilt();
      applyFilter();
    });
  });

  var qField = document.getElementById('f-q');
  if (qField) qField.addEventListener('input', function () {
    filt.q = qField.value.trim();
    saveFilt();
    var st = document.getElementById('filter-state');
    if (st) {
      var n = 0;
      if (filt.q) n++;
      Object.keys(FILT_IDS).forEach(function (k) { if (filt[k]) n++; });
      if (filt.nw) n++;
      if (filt.photo) n++;
      st.textContent = n ? n + ' actif(s)' : 'aucun';
    }
    applyFilter();
  });

  var resetBtn = document.getElementById('f-reset');
  if (resetBtn) resetBtn.addEventListener('click', function () {
    filt = { q: '', price: 0, rooms: 0, beds: 0, surface: 0, p: 0, o: 0, src: '', zone: '', nw: false, photo: false };
    saveFilt();
    resumeFilt();
    applyFilter();
  });
  resumeFilt();

  // 3. tri : score (defaut) ou date de publication
  var SORT_KEY = KEY + '-sort2';
  try { sortMode = localStorage.getItem(SORT_KEY) || 'date'; } catch (e) {}

  var sortBtns = document.querySelectorAll('.sortbar button');
  Array.prototype.forEach.call(sortBtns, function (b) {
    b.classList.toggle('on', b.dataset.sort === sortMode);
    b.addEventListener('click', function () {
      sortMode = b.dataset.sort;
      try { localStorage.setItem(SORT_KEY, sortMode); } catch (e) {}
      Array.prototype.forEach.call(sortBtns, function (x) { x.classList.toggle('on', x === b); });
      sortCards(sortMode);
    });
  });
  sortCards(sortMode);
  // 4. annonces trouvees par le telephone
  //    Recherche UNIQUEMENT a la demande : plus d'appel automatique a l'ouverture,
  //    au retour sur l'onglet, ni toutes les 2 minutes. Le bouton "Verifier les
  //    nouvelles annonces" est le seul declencheur cote telephone.
  loadLive();
  paintLive();

  // Bouton unique : VPS + PC + telephone.
  // La page appelle l'API publique servie par nginx sur le VPS (scan.api), qui
  // relaie au scan-server local. Le topic ntfy reste le canal de secours pour
  // les anciennes pages. Aucune annonce ne passe par la : uniquement l'etat.
  var SCAN = window.__SCAN__ || null;
  var scanBusy = false, scanTimer = 0, scanAt = 0, scanBuild = '', scanSince = 0;
  var scanBtn = document.getElementById('scan-all');

  function scanApiBase() {
    return SCAN && SCAN.api ? String(SCAN.api).replace(/[/]+$/, '') : '';
  }

  function scanStep(k, s, txt) {
    var el = document.querySelector('#scan-steps .step[data-k="' + k + '"]');
    if (!el) return;
    el.setAttribute('data-s', s || 'wait');
    if (txt) el.innerHTML = '<i></i>' + h(txt);
  }
  function scanSay(t) {
    var el = document.getElementById('scan-state');
    if (el) el.textContent = t;
  }
  function scanDone(txt) {
    scanBusy = false;
    if (scanBtn) scanBtn.disabled = false;
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = 0; }
    // la recherche du telephone est plus lente que le VPS : si elle n'a rien dit,
    // on ne laisse pas la pastille tourner indefiniment.
    var tel = document.querySelector('#scan-steps .step[data-k="tel"]');
    if (tel && tel.getAttribute('data-s') === 'run') scanStep('tel', 'ko', 'Téléphone · hors ligne');
    if (txt) scanSay(txt);
  }

  function scanReload() {
    var base = location.href.split('#')[0].split('?')[0];
    location.replace(base + '?t=' + Date.now() + (location.hash || ''));
  }

  function scanPoll() {
    var api = scanApiBase();
    if (api) {
      fetch(api + '/status?t=' + Date.now(), { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw new Error('api ' + r.status); return r.json(); })
        .then(function (s) {
          if (!s || s.type !== 'status') throw new Error('reponse invalide');
          applyScan(s);
        })
        .catch(function () {
          if (Date.now() - scanAt < 5 * 60000) scanTimer = setTimeout(scanPoll, 2500);
          else scanDone('VPS injoignable — réessaie plus tard');
        });
      return;
    }
    fetch(SCAN.ntfy + '/' + SCAN.topic + '/json?poll=1&since=' + scanSince, { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (txt) {
        var latest = null;
        String(txt || '').split('\\n').forEach(function (line) {
          if (!line) return;
          var m;
          try { m = JSON.parse(line); } catch (e) { return; }
          if (m.event !== 'message' || String(m.title || '').toLowerCase() !== 'status') return;
          var s;
          try { s = JSON.parse(m.message); } catch (e) { return; }
          if (s && s.type === 'status') latest = s;
        });
        if (!latest) {
          // rien de neuf : le VPS n'a pas encore repondu, on continue d'attendre
          if (Date.now() - scanAt > 5 * 60000) {
            scanDone('pas de reponse du VPS — recherche du telephone seulement');
            return;
          }
          scanTimer = setTimeout(scanPoll, 2500);
          return;
        }
        applyScan(latest);
      })
      .catch(function () {
        if (Date.now() - scanAt < 5 * 60000) scanTimer = setTimeout(scanPoll, 4000);
        else scanDone('ntfy injoignable — réessaie plus tard');
      });
  }

  function applyScan(s) {
    if (s.vps === 'run') scanStep('vps', 'run', 'VPS · collecte');
    else if (s.vpsDone === 'echec') scanStep('vps', 'ko', 'VPS · échec');
    else if (s.lastRun) scanStep('vps', 'ok', 'VPS · ' + (s.lastRun.kept || 0) + ' retenues');

    var j = s.job;
    var pcFini = true;
    if (!j) {
      scanStep('pc', s.pc && s.pc.alive ? 'ok' : 'ko', s.pc && s.pc.alive ? 'PC · en ligne' : 'PC · éteint');
    } else if (j.pc === 'pending') {
      scanStep('pc', 'run', 'PC · demandé'); pcFini = false;
    } else if (j.pc === 'taken') {
      scanStep('pc', 'run', 'PC · en cours'); pcFini = false;
    } else if (j.pc === 'done') {
      scanStep('pc', 'ok', 'PC · ' + (s.pc && s.pc.ads ? s.pc.ads : 0) + ' annonces');
    } else {
      scanStep('pc', 'ko', 'PC · échec');
    }

    if (s.vps !== 'run' && pcFini) {
      if (s.build && scanBuild && s.build !== scanBuild) {
        scanSay('terminé — mise à jour de la page…');
        scanReload();
        return;
      }
      scanDone('terminé — la page se met à jour dans une minute');
      return;
    }
    if (Date.now() - scanAt > 5 * 60000) {
      scanDone('le PC ne répond pas — résultats VPS seulement');
      return;
    }
    scanTimer = setTimeout(scanPoll, 2500);
  }

  function startScan() {
    if (scanBusy) return;
    scanBusy = true;
    scanAt = Date.now();
    scanSince = Math.floor((scanAt - 5000) / 1000);
    var mb = document.querySelector('meta[name="veille-build"]');
    scanBuild = mb ? mb.getAttribute('content') : '';
    if (scanBtn) scanBtn.disabled = true;
    scanStep('vps', 'run', 'VPS · lancement');
    scanStep('pc', 'wait', 'PC · LeBonCoin + Jinka');
    scanStep('tel', 'run', 'Téléphone · recherche');
    scanSay('lancement de la recherche complète…');

    if (LIVE && LIVE.zones && LIVE.zones.length) { liveBusy = false; refreshLive(true); }
    else scanStep('tel', 'ko', 'Téléphone · indisponible');

    var api = scanApiBase();
    if (!SCAN || (!api && (!SCAN.ntfy || !SCAN.topic))) {
      scanStep('vps', 'ko', 'VPS · non configuré');
      scanStep('pc', 'ko', 'PC · non configuré');
      scanDone('VPS non configuré — recherche du téléphone seulement');
      return;
    }
    if (api) {
      fetch(api + '/scan', {
        method: 'POST',
        cache: 'no-store',
        body: 'scan',
      })
        .then(function (r) {
          return r.json().catch(function () { return null; }).then(function (j) {
            return { r: r, j: j };
          });
        })
        .then(function (out) {
          if (out.r.status === 429) {
            scanSay('recherche déjà lancée — on attend son résultat');
            scanTimer = setTimeout(scanPoll, 2000);
            return;
          }
          if (!out.r.ok) throw new Error('api ' + out.r.status);
          scanSay('collecte lancée — résultats dans 1 à 3 min');
          scanTimer = setTimeout(scanPoll, 1500);
        })
        .catch(function () {
          scanStep('vps', 'ko', 'VPS · injoignable');
          scanStep('pc', 'ko', 'PC · inconnu');
          scanDone('VPS injoignable — recherche du téléphone seulement');
        });
      return;
    }
    fetch(SCAN.ntfy + '/' + SCAN.topic, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'text/plain' },
      body: 'scan',
    })
      .then(function (r) {
        if (!r.ok) throw new Error('ntfy ' + r.status);
        scanSay('collecte lancée — résultats dans 1 à 3 min');
        scanTimer = setTimeout(scanPoll, 1500);
      })
      .catch(function () {
        scanStep('vps', 'ko', 'VPS · injoignable');
        scanStep('pc', 'ko', 'PC · inconnu');
        scanDone('VPS injoignable — recherche du téléphone seulement');
      });
  }

  // Etat des services au chargement : la pastille dit tout de suite si le VPS
  // repond, au lieu d'attendre un clic qui echouerait sans explication.
  function refreshScanStatus() {
    var api = scanApiBase();
    if (!api || scanBusy) return;
    fetch(api + '/status?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('api ' + r.status); return r.json(); })
      .then(function (s) {
        if (scanBusy || !s || s.type !== 'status') return;
        if (s.vps === 'run') scanStep('vps', 'run', 'VPS · collecte');
        else scanStep('vps', 'ok', 'VPS · joignable');
        if (s.pc && s.pc.alive) scanStep('pc', 'ok', 'PC · en ligne' + (s.pc.ads ? ' (' + s.pc.ads + ')' : ''));
        else scanStep('pc', 'ko', 'PC · éteint');
        var tel = document.querySelector('#scan-steps .step[data-k="tel"]');
        if (tel && tel.getAttribute('data-s') !== 'run') scanStep('tel', 'ok', 'Téléphone · prêt');
        if (s.lastRun) {
          var d = new Date(s.lastRun.ranAt);
          scanSay('VPS joignable · PC ' + (s.pc && s.pc.alive ? 'en ligne' : 'éteint') + ' · dernier passage ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }));
        } else {
          scanSay('VPS joignable · un clic : VPS + PC + téléphone');
        }
      })
      .catch(function () {
        if (scanBusy) return;
        scanStep('vps', 'ko', 'VPS · injoignable');
        scanStep('pc', 'ko', 'PC · inconnu');
        scanSay('VPS injoignable — vérifie la connexion');
      });
  }
  if (scanBtn) scanBtn.addEventListener('click', startScan);
  refreshScanStatus();

  var liveBtn = document.getElementById('live-refresh');
  if (liveBtn) liveBtn.addEventListener('click', function () { refreshLive(true); syncRemote(); });
  if (LIVE && LIVE.zones && LIVE.zones.length) {
    liveStatus(liveAt
      ? 'vérifié ' + ago(liveAt) + ' — « Tout chercher » relance la recherche'
      : 'pas encore cherché sur cet appareil — « Tout chercher » lance la recherche');
  } else if (liveBtn) {
    liveBtn.style.display = 'none';
  }

  refreshCards().forEach(paint);
  applyFilter();
  // la synchro avec le PC peut arriver apres l'affichage : on repeint alors
  window.__colocRepaint = function () { refreshCards().forEach(paint); applyFilter(); };

  // Lien profond depuis une notification (#a-<id>) : on ouvre la carte exacte,
  // on la marque vue et on la met en evidence. Le telephone arrive donc sur la
  // meme fiche que s'il avait fait defiler le rapport a la main.
  function focusHash() {
    var m = /#a-(.+)$/.exec(String(location.hash || ''));
    if (!m) return;
    var id = decodeURIComponent(m[1]);
    var c = document.querySelector('.card[data-id="' + id + '"]');
    if (!c) return;
    markSeen(id);
    if (c.classList.contains('hide')) {
      var s = state[id] || {};
      var b = document.querySelector('.filters button[data-filter="' + (s.skip ? 'skipped' : 'all') + '"]');
      if (b) b.click();
    }
    setTimeout(function () { try { c.scrollIntoView({ block: 'center' }); } catch (e) { c.scrollIntoView(); } }, 150);
    c.classList.add('flash');
    setTimeout(function () { c.classList.remove('flash'); }, 3200);
  }
  focusHash();
  window.addEventListener('hashchange', focusHash);

  // Mise a jour toute seule : la page publiee est reconstruite des qu'une annonce
  // parait (le collecteur y met une empreinte de contenu, meta veille-build).
  // Toutes les minutes, le telephone regarde cette empreinte et se recharge quand
  // elle change. Rien a faire a la main, meme sur un telephone pose sur la table.
  var metaBuild = document.querySelector('meta[name="veille-build"]');
  var BUILD = metaBuild ? metaBuild.getAttribute('content') : '';
  if (BUILD) {
    var checkBuild = function () {
      if (document.hidden || scanBusy) return;
      fetch('build.txt?t=' + Date.now(), { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.text() : ''; })
        .then(function (txt) {
          var vu = String(txt || '').trim();
          if (!vu || vu === BUILD) return;
          var base = location.href.split('#')[0].split('?')[0];
          location.replace(base + '?t=' + Date.now() + (location.hash || ''));
        })
        .catch(function () {});
    };
    setInterval(checkBuild, 60000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) checkBuild(); });
  }
  }

  if (USE_API) {
    fetch('/api/state')
      .then(function (r) { return r.json(); })
      .then(function (s) { state = s || {}; })
      .catch(function () { state = {}; })
      .then(boot);
    // le telephone peut modifier l'etat pendant que le PC est ouvert : on
    // reprend celui du serveur toutes les minutes et au retour sur l'onglet
    setInterval(pullApi, 60000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) pullApi(); });
  } else {
    try { state = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { state = {}; }
    boot();          // affichage immediat, meme PC eteint
    syncRemote();    // puis on complete (state.json publie + tunnel si dispo)
    setInterval(syncRemote, 60000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) syncRemote(); });
  }
})();
`;

export function renderReport({ cfg, matches, maybes, rejected, softRejected = [], archived = [], ranAt, live = null }) {
  const floor = cfg.scam?.min_eur_per_m2 ?? 12;
  const threshold = cfg.scoring?.notify_threshold ?? 55;
  const nColoc = rejected.filter((r) =>
    r.rejectedBecause.some((w) => w.includes('colocation') || w.includes('suspect')),
  ).length;
  const nEnergy = rejected.filter((r) =>
    r.rejectedBecause.length && r.rejectedBecause.every((w) => w.startsWith('DPE ') || w.startsWith('GES ')),
  ).length;
  // zones presentes dans les deux seaux : c'est la liste du filtre "zone"
  const zones = [...new Set([...matches, ...maybes].map((a) => a.zone).filter(Boolean))];
  // Suivies hors seaux habituels (bucket "low") : annonces aimees/postulees que
  // l'utilisateur doit retrouver meme si leur note ou un critere a change.
  const extraSuivies = archived.filter((a) => a.bucket !== 'match' && a.bucket !== 'maybe');
  // source des deux fonctions, recopiee telle quelle dans la page : les cartes
  // trouvees par le telephone (Bien'ici) calculent leurs tailles dans le navigateur
  const MESURE = `${taillesChambres.toString()}
${resumeChambres.toString()}
${mergeState.toString()}`;

  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Coloc hunter - ${matches.length} retenus, ${maybes.length} hésitations${extraSuivies.length ? `, ${extraSuivies.length} suivies` : ''}</title>
<style>
  :root{--bg:#0f1115;--card:#171a21;--line:#252a34;--txt:#e8eaef;--mut:#9aa3b2;--ok:#3ecf8e;--bad:#ff6b6b;--acc:#ffd166}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--txt);font:15px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;padding:28px 20px 60px}
  .wrap{max-width:960px;margin:0 auto}
  h1{font-size:22px;margin:0 0 4px}
  h2{font-size:15px;margin:34px 0 2px;letter-spacing:.01em;display:flex;align-items:center;gap:9px}
  h2 .count{font-size:11px;font-weight:600;color:var(--mut);background:#11141a;border:1px solid var(--line);border-radius:999px;padding:2px 8px}
  .sub{color:var(--mut);font-size:13px;margin:0 0 14px}
  .bar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:14px 0 4px}
  .progress{color:var(--mut);font-size:12.5px}
  .progress b{color:var(--txt)}
  .filters{display:flex;flex-wrap:wrap;gap:6px;margin-left:auto}
  .filters button{background:#11141a;border:1px solid var(--line);color:var(--mut);font:inherit;font-size:12px;padding:5px 11px;border-radius:999px;cursor:pointer}
  .filters button.on{background:#232a36;border-color:#39424f;color:var(--txt)}
  /* panneau de filtres : replie par defaut, une ligne par critere, lisible au pouce */
  .filterpanel{margin:12px 0 0;border:1px solid var(--line);border-radius:12px;background:#11141a;padding:0 12px}
  .filterpanel summary{cursor:pointer;font-size:12.5px;color:var(--mut);padding:10px 0;list-style:none}
  .filterpanel summary::-webkit-details-marker{display:none}
  .filterpanel summary::before{content:"\u2699 ";}
  .filterpanel[open] summary{border-bottom:1px solid var(--line);margin-bottom:11px}
  .filterpanel .fstate{color:var(--acc);font-size:11.5px}
  .fgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;padding:0 0 13px}
  .fgrid label{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--mut)}
  .fgrid select{font:inherit;font-size:12.5px;background:#0f1115;color:var(--txt);border:1px solid var(--line);border-radius:8px;padding:7px 8px}
  .fgrid .wide{grid-column:1/-1}
  .fgrid input[type=search]{font:inherit;font-size:12.5px;background:#0f1115;color:var(--txt);border:1px solid var(--line);border-radius:8px;padding:8px 10px;width:100%}
  .fgrid .chk{flex-direction:row;align-items:center;gap:7px;font-size:12.5px;color:var(--txt);padding-top:16px}
  .fgrid .chk input{accent-color:#4dabf7;width:16px;height:16px}
  .fgrid .reset{grid-column:1/-1;font:inherit;font-size:12px;padding:7px 12px;border-radius:999px;background:#171a21;border:1px solid var(--line);color:var(--mut);cursor:pointer}
  .sortbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:10px 0 0;font-size:12px;color:var(--mut)}
  .sortbar .lbl{margin-right:2px}
  .sortbar button{background:#11141a;border:1px solid var(--line);color:var(--mut);font:inherit;font-size:12px;padding:5px 11px;border-radius:999px;cursor:pointer}
  .sortbar button.on{background:#232a36;border-color:#39424f;color:var(--txt)}
  .livebar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:14px 0 0}
  .livebar button{font:inherit;font-size:12.5px;padding:7px 13px;border-radius:999px;border:1px solid rgba(77,171,247,.5);background:rgba(77,171,247,.12);color:#a9d6ff;cursor:pointer}
  .livebar button:active{background:rgba(77,171,247,.26)}
  .livebar .st{color:var(--mut);font-size:12px}
  .bucket.b-tel{background:rgba(77,171,247,.14);color:#a9d6ff;border-color:rgba(77,171,247,.45)}
  /* bouton unique : VPS + PC + telephone en un clic */
  .scanbar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:16px 0 0;padding:12px;border:1px solid var(--line);border-radius:14px;background:linear-gradient(180deg,#1a1f28,#151920)}
  .scanbar #scan-all{font:inherit;font-size:15px;font-weight:700;padding:11px 20px;border-radius:999px;border:1px solid rgba(62,207,142,.55);background:rgba(62,207,142,.14);color:#b7f5d6;cursor:pointer}
  .scanbar #scan-all:active{background:rgba(62,207,142,.28)}
  .scanbar #scan-all:disabled{opacity:.55;cursor:default}
  .scanbar .steps{display:flex;flex-wrap:wrap;gap:8px}
  .scanbar .step{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--mut);padding:5px 10px;border-radius:999px;border:1px solid var(--line);background:#11141a}
  .scanbar .step i{width:7px;height:7px;border-radius:50%;background:#39424f}
  .scanbar .step[data-s="run"]{color:#ffd166;border-color:rgba(255,209,102,.45)}
  .scanbar .step[data-s="run"] i{background:#ffd166;animation:scanpulse 1s infinite}
  .scanbar .step[data-s="ok"]{color:#9ff0c8;border-color:rgba(62,207,142,.45)}
  .scanbar .step[data-s="ok"] i{background:#3ecf8e}
  .scanbar .step[data-s="ko"]{color:#ffb3b3;border-color:rgba(255,107,107,.4)}
  .scanbar .step[data-s="ko"] i{background:#ff6b6b}
  @keyframes scanpulse{0%,100%{opacity:1}50%{opacity:.25}}
  .scanbar .st{color:var(--mut);font-size:12px;flex:1 1 220px}
  .when{color:#67707f;font-size:12px;margin-top:5px;display:flex;flex-wrap:wrap;gap:6px;align-items:center}
  .when .new{background:rgba(62,207,142,.16);color:#8ff0c2;border:1px solid rgba(62,207,142,.45);border-radius:999px;padding:1px 7px;font-size:10.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
  /* etiquette de seau, visible des le premier regard dans la liste melangee */
  .bucket{display:inline-block;background:rgba(255,255,255,.06);border:1px solid var(--line);border-radius:999px;padding:1px 8px;font-size:10.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;vertical-align:2px}
  .bucket.b-ret{background:rgba(62,207,142,.16);color:#8ff0c2;border-color:rgba(62,207,142,.45)}
  .bucket.b-hes{background:rgba(255,209,102,.14);color:#ffd166;border-color:rgba(255,209,102,.4)}
.bucket.b-sui{background:rgba(77,171,247,.14);color:#9ecbff;border-color:rgba(77,171,247,.45)}
  .bucket.b-sui{background:rgba(124,92,255,.16);color:#b9a8ff;border-color:rgba(124,92,255,.45)}
  .when .also{color:#5f6774;font-weight:600}
  /* pastilles de source : le site est l'information la plus demandee, on la rend
     lisible et cliquable (elle ouvre l'annonce sur ce site-la). */
  .srcbadge{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;font-weight:600;line-height:1;text-decoration:none;padding:4px 10px;border-radius:999px;border:1px solid transparent;letter-spacing:.01em}
  .srcbadge::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
  .srcbadge.s-leboncoin{color:#ffbe8c;background:rgba(255,110,20,.15);border-color:rgba(255,110,20,.45)}
  .srcbadge.s-pap{color:#b3caff;background:rgba(30,110,255,.16);border-color:rgba(30,110,255,.5)}
  .srcbadge.s-bienici{color:#8ff0d6;background:rgba(18,165,148,.16);border-color:rgba(18,165,148,.5)}
  .srcbadge.s-citya{color:#ffd08a;background:rgba(240,170,40,.16);border-color:rgba(240,170,40,.5)}
  .srcbadge.s-jinka{color:#d9b8ff;background:rgba(140,80,255,.16);border-color:rgba(140,80,255,.5)}
  .when a{color:#8ab4ff;text-decoration:none}
  .card{position:relative;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin-bottom:12px;border-left:4px solid var(--line);display:flex;gap:16px;align-items:flex-start;transition:opacity .15s}
  .card.match{border-left-color:var(--ok)}
  .card.maybe{border-left-color:var(--acc)}
  /* une annonce arrivee par le telephone garde son liseré bleu, quel que soit son seau */
  .card.live{border-left-color:#4dabf7}
  /* carte visee par une notification (lien #a-<id>) : on la montre du doigt */
  .card.flash{box-shadow:0 0 0 2px var(--acc),0 0 26px rgba(255,209,102,.28)}
  .card.hide{display:none}
  .card.applied{border-left-color:#7c5cff;background:#1a1a2b}
  .card.skipped{opacity:.55;border-left-color:#3a3f4a}
  .card.skipped .gallery{filter:grayscale(1) brightness(.62)}
  .card.skipped .score{color:#67707f}
  /* aimer : un liseré rose qui se voit sans ecraser la couleur du seau */
  .card.liked{box-shadow:inset 0 0 0 1px rgba(255,92,138,.45)}
  .card.seen .gallery{filter:grayscale(.55) brightness(.7)}
  .card.seen .gallery::after{content:"Vu";position:absolute;inset:0;display:grid;place-items:center;font-size:13px;font-weight:700;letter-spacing:.12em;color:#fff;background:rgba(0,0,0,.42);text-transform:uppercase}
  .ribbon{display:none;position:absolute;top:-1px;right:-1px;background:#7c5cff;color:#fff;font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;padding:3px 10px;border-radius:0 13px 0 10px;z-index:3}
  .card.applied .ribbon{display:block}

  .gallery{position:relative;flex:0 0 190px;height:140px;border-radius:10px;overflow:hidden;background:#11141a;touch-action:pan-y;cursor:pointer;user-select:none}
  .gallery.empty{display:flex;align-items:center;justify-content:center;border:1px dashed var(--line);color:#5b6473;font-size:11px;cursor:default}
  .gallery .track{display:flex;height:100%;transition:transform .22s ease;will-change:transform}
  .gallery .track img{flex:0 0 100%;width:100%;height:100%;object-fit:cover;display:block;pointer-events:none}
  .gallery .nav{position:absolute;top:50%;transform:translateY(-50%);width:24px;height:24px;border-radius:50%;border:0;background:rgba(0,0,0,.55);color:#fff;font-size:16px;line-height:1;display:none;place-items:center;cursor:pointer;padding:0;z-index:4}
  .gallery:hover .nav{display:grid}
  .gallery .nav.prev{left:5px}
  .gallery .nav.next{right:5px}
  .gallery .pos{position:absolute;right:6px;bottom:6px;background:rgba(0,0,0,.72);color:#fff;font-size:10px;padding:2px 7px;border-radius:999px;z-index:4;font-variant-numeric:tabular-nums}

  .body{flex:1;min-width:0}
  header{display:flex;gap:16px;align-items:flex-start}
  .score{font-size:26px;font-weight:700;line-height:1;min-width:64px}
  .score small{font-size:11px;color:var(--mut);font-weight:400}
  h3{margin:0 0 6px;font-size:15px;font-weight:600}
  h3 a{color:var(--txt);text-decoration:none}
  h3 a:hover{text-decoration:underline}
  .meta{color:var(--mut);font-size:13px}
  .meta b{color:var(--txt)}
  /* DPE / GES : la lettre de l'annonce, sur la couleur officielle de la classe */
  .energy{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
  .en{display:inline-flex;align-items:center;gap:5px;font-size:10.5px;font-weight:700;letter-spacing:.05em;color:#8b94a3}
  .en-letter{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:4px;font-size:11.5px;font-weight:800;line-height:1;border:1px solid rgba(255,255,255,.18)}
  .dpe-A{background:#2f9e44;color:#fff}
  .dpe-B{background:#51cf66;color:#06210c}
  .dpe-C{background:#c0eb75;color:#1c2a05}
  .dpe-D{background:#ffe066;color:#2b2400}
  .dpe-E{background:#ffb347;color:#2b1800}
  .dpe-F{background:#ff922b;color:#2b1200}
  .dpe-G{background:#e03131;color:#fff}
  .chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}
  .chip{font-size:12px;padding:4px 9px;border-radius:999px;background:#11141a;border:1px solid var(--line);color:var(--mut)}
  .chip b{color:var(--txt);font-weight:600}
  .chip.ok{border-color:rgba(62,207,142,.45)}
  .chip.bad{border-color:rgba(255,107,107,.45)}
  .chbed{margin:10px 0 0;font-size:12.5px;color:var(--mut)}
  .chbed b{color:var(--acc);font-weight:600}
  .flags{margin:12px 0 0;padding:10px 12px 10px 28px;background:rgba(255,209,102,.06);border:1px solid rgba(255,209,102,.22);border-radius:10px;font-size:13px;color:#e6d5a8}
  .flags li{margin:2px 0}
  .actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:13px}
  .act{font:inherit;font-size:12.5px;padding:6px 13px;border-radius:999px;background:#11141a;border:1px solid var(--line);color:var(--mut);cursor:pointer}
  .act:hover{border-color:#39424f;color:var(--txt)}
  .act.on{background:#1e2b24;border-color:rgba(62,207,142,.5);color:#9ff0c8}
  .applied-btn.on{background:#241f45;border-color:#7c5cff;color:#cfc2ff}
  .skip-btn.on{background:#2a1c1c;border-color:rgba(255,107,107,.45);color:#ffb3b3}
  .like-btn.on{background:#2a1620;border-color:rgba(255,92,138,.55);color:#ff9dbb}
  /* suivi de candidature : n'apparait qu'apres "J'ai postule" */
  .suivi{margin-top:12px;padding-top:10px;border-top:1px dashed rgba(255,255,255,.1);display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between}
  .suivi-head{display:flex;align-items:baseline;gap:7px;font-size:12.5px}
  .suivi-txt{color:#ffc266;font-weight:600}
  .suivi-sub{color:var(--mut);font-size:11.5px}
  .suivi-row{display:flex;flex-wrap:wrap;gap:7px;align-items:center}
  .suivi-sel{font:inherit;font-size:12px;background:#11141a;color:var(--txt);border:1px solid var(--line);border-radius:999px;padding:5px 9px;max-width:200px}
  .suivi-form{display:inline-flex;gap:6px;align-items:center}
  .suivi-date{font:inherit;font-size:12px;background:#0f1115;color:var(--txt);border:1px solid var(--line);border-radius:8px;padding:5px 7px;color-scheme:dark;max-width:175px}
  .act.mini{padding:4px 10px;font-size:11.5px}
  .visit-tag{display:inline-block;border:1px solid rgba(255,159,67,.5);background:rgba(255,159,67,.16);color:#ffbe8c;border-radius:999px;padding:1px 8px;font-size:10.5px;font-weight:700;letter-spacing:.04em}
  .visit-tag[data-k="done"]{border-color:rgba(62,207,142,.4);background:rgba(62,207,142,.13);color:#8ff0c2}
  .visit-tag[data-k="ok"]{border-color:rgba(62,207,142,.5);background:rgba(62,207,142,.18);color:#9ff0c8}
  .visit-tag[data-k="no"]{border-color:rgba(255,107,107,.45);background:rgba(255,107,107,.13);color:#ffb3b3}
  /* bandeau des visites a venir, en haut de la liste */
  .visits{display:flex;flex-direction:column;gap:6px;margin:16px 0 0}
  .visit-item{display:flex;align-items:center;gap:10px;width:100%;text-align:left;font:inherit;background:rgba(255,159,67,.1);border:1px solid rgba(255,159,67,.38);border-radius:12px;padding:9px 12px;color:var(--txt);cursor:pointer}
  .visit-item:active{background:rgba(255,159,67,.18)}
  .visit-item .vi-when{color:#ffbe8c;font-weight:700;font-size:12px;white-space:nowrap}
  .visit-item .vi-title{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;color:var(--mut)}
  .visit-item .vi-price{font-size:12px;font-weight:600;white-space:nowrap}
  .card.flash{outline:2px solid rgba(255,159,67,.75);outline-offset:2px}
  details{margin-top:34px;color:var(--mut);font-size:13px;border-top:1px solid var(--line);padding-top:18px}
  summary{cursor:pointer}
  li{margin:2px 0}
  @media (max-width:640px){
    body{padding:20px 14px 50px}
    .card{flex-direction:column;gap:12px}
    .gallery{flex:none;width:100%;height:190px}
    .filters{margin-left:0;width:100%}
    .suivi{justify-content:flex-start}
    .suivi-row{width:100%}
    .suivi-sel{flex:1;max-width:none}
    .suivi-date{flex:1;max-width:none}
  }
</style></head>
<body><div class="wrap">
<h1>Coloc hunter</h1>
<div class="sub">Logements entiers uniquement (2 chambres min, ${eur(cfg.budget.max_total_eur)} max, DPE et GES ${esc(String(cfg.energy?.min_class || 'D').toUpperCase())} minimum) · maj ${esc(ranAt.toLocaleString('fr-FR'))} · <b>la page se met à jour toute seule</b> (collecte toutes les 3 min)</div>

<div class="scanbar">
  <button id="scan-all">Tout chercher</button>
  <div class="steps" id="scan-steps">
    <span class="step" data-k="vps"><i></i>VPS</span>
    <span class="step" data-k="pc"><i></i>PC · LeBonCoin + Jinka</span>
    <span class="step" data-k="tel"><i></i>Téléphone</span>
  </div>
  <span class="st" id="scan-state">un clic : VPS + PC + téléphone</span>
</div>

<div class="livebar">
  <span class="st" id="live-state">…</span>
</div>

<div class="bar">
  <div class="progress"><b id="stat-total">0</b> annonces · <b id="stat-like">0</b> aimées · <b id="stat-seen">0</b> vues · <b id="stat-applied">0</b> postulées · <b id="stat-skip">0</b> sans intérêt</div>
  <div class="filters">
    <button data-filter="all" class="on">Tout</button>
    <button data-filter="todo">Pas encore vues</button>
    <button data-filter="liked">♥ Aimées</button>
    <button data-filter="applied">Postulées</button>
    <button data-filter="skipped">Sans intérêt</button>
  </div>
</div>

<div class="visits" id="visits" hidden></div>

<details class="filterpanel" id="filterpanel">
  <summary>Filtres <span class="fstate" id="filter-state">aucun</span></summary>
  <div class="fgrid">
    <label class="wide">Recherche (ville, titre, code postal)
      <input type="search" id="f-q" placeholder="ex. Antony, maison, 91400" autocomplete="off">
    </label>
    <label>Loyer max
      <select id="f-price">
        <option value="">tous</option>
        <option value="900">900 €</option>
        <option value="1000">1 000 €</option>
        <option value="1050">1 050 €</option>
        <option value="1100">1 100 €</option>
        <option value="1150">1 150 €</option>
        <option value="1200">1 200 €</option>
      </select>
    </label>
    <label>Pièces min
      <select id="f-rooms">
        <option value="">toutes</option>
        <option value="2">2</option>
        <option value="3">3</option>
        <option value="4">4</option>
      </select>
    </label>
    <label>Chambres min
      <select id="f-beds">
        <option value="">toutes</option>
        <option value="1">1</option>
        <option value="2">2</option>
        <option value="3">3</option>
      </select>
    </label>
    <label>Surface min
      <select id="f-surface">
        <option value="">toutes</option>
        <option value="40">40 m²</option>
        <option value="50">50 m²</option>
        <option value="60">60 m²</option>
        <option value="70">70 m²</option>
      </select>
    </label>
    <label>Pasteur max
      <select id="f-p">
        <option value="">peu importe</option>
        <option value="30">30 min</option>
        <option value="35">35 min</option>
        <option value="40">40 min</option>
        <option value="45">45 min</option>
        <option value="50">50 min</option>
      </select>
    </label>
    <label>Orsay max
      <select id="f-o">
        <option value="">peu importe</option>
        <option value="30">30 min</option>
        <option value="40">40 min</option>
        <option value="50">50 min</option>
        <option value="60">60 min</option>
        <option value="75">75 min</option>
      </select>
    </label>
    <label>Site
      <select id="f-src">
        <option value="">tous</option>
        <option value="leboncoin">Leboncoin</option>
        <option value="pap">PAP</option>
        <option value="bienici">Bien'ici</option>
        <option value="citya">Citya</option>
        <option value="jinka">Jinka</option>
      </select>
    </label>
    <label>Zone
      <select id="f-zone">
        <option value="">toutes</option>
        ${zones.map((z) => `<option value="${esc(z)}">${esc(z)}</option>`).join('')}
      </select>
    </label>
    <label class="chk"><input type="checkbox" id="f-new"> parues depuis 24 h</label>
    <label class="chk"><input type="checkbox" id="f-photo"> avec photo</label>
    <button class="reset" id="f-reset">Effacer les filtres</button>
  </div>
</details>

<div class="sortbar">
  <span class="lbl">Trier par</span>
  <button data-sort="score">Score</button>
  <button data-sort="date" class="on">Date</button>
  <button data-sort="price-asc">Prix ↑</button>
  <button data-sort="price-desc">Prix ↓</button>
  <button data-sort="surface">Surface</button>
  <button data-sort="pasteur">Pasteur</button>
  <button data-sort="orsay">Orsay</button>
</div>

${section(
  'Toutes les annonces',
  'Retenues et hésitations mélangées, de la plus récente à la plus ancienne. Liseré et pastille verts = retenue, ambre = hésitation ; liseré bleu = trouvée par ton téléphone ; pastille « Suivie » = annonce que tu as aimée ou postulée, gardée même si un critère a changé depuis. Les annonces du téléphone entrent dans cette même liste dès que tu appuies sur « Vérifier les nouvelles annonces ».',
  [
    ...matches.map((a) => ({ ...a, bucket: 'match' })),
    ...maybes.map((a) => ({ ...a, bucket: 'maybe' })),
    ...extraSuivies,
  ],
  cfg,
  'mixed',
)}

<details><summary>${rejected.length} annonce(s) écartée(s) — dont ${nColoc} colocation(s) / prix suspects${nEnergy ? `, ${nEnergy} DPE/GES sous ${esc(String(cfg.energy?.min_class || 'D').toUpperCase())}` : ''}</summary>
<p class="sub">Colocations et prix sous ${floor} €/m² : ce ne sont pas des logements entiers, écartés volontairement. DPE ou GES en E, F ou G : écartés aussi (minimum ${esc(String(cfg.energy?.min_class || 'D').toUpperCase())}, les deux classes doivent passer).</p>
<ul>${rejected
    .slice(0, 100)
    .map((r) => `<li><b>${esc(r.city)}</b> · ${eur(r.price)} · ${esc(String(r.subject)).slice(0, 70)} — <i>${esc(r.rejectedBecause.join(', '))}</i></li>`)
    .join('')}</ul>
</details>

${softRejected.length ? `<details><summary>${softRejected.length} annonce(s) sous la note de ${threshold} — non affichées</summary>
<p class="sub">Elles passent les filtres durs mais leur note reste sous le seuil : trajet trop long, surface juste, chambres incertaines. Elles ne comptent ni dans les retenues ni dans les hésitations, mais restent consultables ici avec leurs raisons.</p>
<ul>${softRejected
    .slice(0, 200)
    .map((r) => `<li><b>${esc(r.city)}</b> · ${eur(r.price)} · <a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(String(r.subject)).slice(0, 70)}</a> — <i>${esc((r.flags || []).join(', ') || `note ${r.score}/100`)}</i></li>`)
    .join('')}</ul>
</details>` : ''}
</div>
<script>window.__LIVE__ = ${JSON.stringify(live ?? {}).split('<').join('\\u003c')};</script>
<script>window.__SCAN__ = ${JSON.stringify(cfg.scan?.api || (cfg.scan?.ntfy && cfg.scan?.topic) ? { ntfy: String(cfg.scan?.ntfy || '').replace(/\/$/, ''), topic: String(cfg.scan?.topic || ''), api: String(cfg.scan?.api || '').replace(/\/$/, '') } : null).split('<').join('\\u003c')};</script>
<script>${MESURE}</script>
<script>${SCRIPT}</script>
</body></html>`;
}
