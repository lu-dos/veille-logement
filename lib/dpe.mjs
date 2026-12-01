// Classes énergie (DPE) et gaz à effet de serre (GES) d'une annonce.
//
// Deux sources possibles :
//   - les sites qui publient la donnée en clair (Leboncoin : attributs
//     energy_rate / ges ; Bien'ici : energyClassification /
//     greenhouseGazClassification) ;
//   - le texte de l'annonce, quand elle l'écrit ("DPE : D", "GES : B").
//
// On ne devine jamais : sans lettre explicite, le champ reste absent. Une
// classe inventée serait pire qu'une case vide.

const LETTERS = new Set(['A', 'B', 'C', 'D', 'E', 'F', 'G']);

export function energyLetter(value) {
  if (value == null) return null;
  const s = String(value).trim().toUpperCase();
  return LETTERS.has(s) ? s : null;
}

// Rang d'une classe : A = 0 (meilleure) ... G = 6. null quand le site ne
// publie rien : une case vide n'est pas une mauvaise note.
export function energyRank(value) {
  const l = energyLetter(value);
  return l ? 'ABCDEFG'.indexOf(l) : null;
}

// Classes jugees insuffisantes par rapport au minimum demande (D par defaut).
// Une classe absente ne rejette jamais : beaucoup d'annonces ne la publient
// pas, et exclure ces logements viderait la liste.
export function energyRejects(ad, minClass = 'D') {
  const min = energyRank(minClass);
  const out = [];
  if (min == null) return out;
  for (const [label, key] of [['DPE', 'dpe'], ['GES', 'ges']]) {
    const rank = energyRank(ad?.[key]);
    if (rank != null && rank > min) {
      out.push(`${label} ${energyLetter(ad[key])} : sous le minimum ${energyLetter(minClass)}`);
    }
  }
  return out;
}

// Les tournures rencontrees dans les annonces. Volontairement strictes :
// le mot DPE/GES doit preceder la lettre, sinon "classe D" peut designer
// n'importe quoi.
const PATTERNS = [
  ['dpe', /\bDPE\b[^A-Za-z0-9]{0,8}([A-G])\b/i],
  ['dpe', /diagnostic\s+de\s+performance\s+[eé]nerg[eé]tique[^A-Za-z0-9]{0,8}([A-G])\b/i],
  ['dpe', /\bclasse\s+[eé]ner(?:gie|g[eé]tique)[^A-Za-z0-9]{0,8}([A-G])\b/i],
  ['ges', /\bGES\b[^A-Za-z0-9]{0,8}([A-G])\b/i],
  ['ges', /(?:[eé]missions?\s+de\s+)?gaz\s+[aà]\s+effet\s+de\s+serre[^A-Za-z0-9]{0,8}([A-G])\b/i],
];

export function parseEnergyText(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const out = {};
  for (const [key, re] of PATTERNS) {
    if (out[key]) continue;
    const m = re.exec(t);
    if (m) out[key] = m[1].toUpperCase();
  }
  return out;
}

const positive = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};

// Normalise une annonce sans jamais effacer une valeur deja connue : les
// collecteurs passent tous par ici avant la fusion et l'ecriture du store.
export function withEnergy(ad) {
  if (!ad) return ad;
  const parsed = parseEnergyText(ad.description || ad.body);
  const out = { ...ad };
  const dpe = energyLetter(ad.dpe) || parsed.dpe;
  const ges = energyLetter(ad.ges) || parsed.ges;
  const dpeValue = positive(ad.dpeValue);
  const gesValue = positive(ad.gesValue);
  if (dpe) out.dpe = dpe;
  else delete out.dpe;
  if (ges) out.ges = ges;
  else delete out.ges;
  if (dpeValue) out.dpeValue = dpeValue;
  else delete out.dpeValue;
  if (gesValue) out.gesValue = gesValue;
  else delete out.gesValue;
  return out;
}
