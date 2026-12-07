import { transitMinutes, carMinutes } from './geo.mjs';
import { energyRejects } from './dpe.mjs';
import { taillesChambres } from './chambres.mjs';

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const ramp = (x, ideal, max) => (x == null ? 1 : clamp01((x - ideal) / Math.max(1, max - ideal)));

// Meublé : lit, bureau, canapé, table sont déjà là, ce qui évite un vrai budget
// pour un an d'alternance. Drapeau du site quand il existe (Bien'ici, Jinka),
// sinon le texte de l'annonce — en écartant « non meublé » et « démeublé ».
export function isFurnished(ad) {
  if (ad?.meuble === true) return true;
  const txt = `${ad?.subject || ''} ${ad?.title || ''} ${ad?.description || ''} ${ad?.body || ''}`;
  if (!txt.trim()) return false;
  // Sans accents : « meublé » et « meublée » se ramènent à « meuble(e) »,
  // « à meubler » et « démeublé » ne matchent pas, « non meublé » est retiré.
  const cleaned = txt
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/non[\s-]*meublee?s?/g, ' ');
  return /\bmeublee?s?\b|furnished/.test(cleaned);
}

// ---------------------------------------------------------------------------
// 1. Filtre dur : ce qui disqualifie pour de bon.
//    (colocation, logement trop petit, prix hors budget au-dela de la tolerance)
// ---------------------------------------------------------------------------
export function hardFilter(ad, cfg) {
  const reasons = [];
  const price = Number(ad.price) || 0;
  const { max_total_eur } = cfg.budget;
  const { min_bedrooms, min_rooms } = cfg.requirements;
  const floor = cfg.scam?.min_eur_per_m2 ?? 12;
  const tol = cfg.tolerances ?? {};
  const priceCeil = max_total_eur * (1 + (tol.price_over_pct ?? 10) / 100);
  // Plancher technique : sous 35 m2, un "3 pieces 2 chambres" n'existe pas.
  // La surface n'est pas un critere de rejet au-dela : elle pese sur la note.
  const surfaceHard = tol.surface_min_hard ?? 35;
  const bedroomHard = tol.bedroom_min_hard ?? 10;

  if (!price) reasons.push('loyer inconnu');
  if (price > priceCeil) reasons.push(`${price} € > ${Math.round(priceCeil)} €`);
  if (ad.rooms != null && ad.rooms < min_rooms) reasons.push(`${ad.rooms} pièces < ${min_rooms}`);
  if (ad.bedrooms != null && ad.bedrooms < min_bedrooms) reasons.push(`${ad.bedrooms} ch. < ${min_bedrooms}`);
  if (ad.surface != null && ad.surface < surfaceHard) reasons.push(`${ad.surface} m² < ${surfaceHard}`);
  if (ad.lat == null || ad.lon == null) reasons.push('pas de coordonnées');

  // Ce qui compte, c'est la place DANS les chambres (lit double + bureau), pas
  // la taille du sejour. Une chambre publiee sous 10 m2 ecarte l'annonce.
  // Une seule taille donnee reste un doute : on ne sait pas si c'est la petite
  // ou la grande des deux.
  const ch = taillesChambres(ad.description || ad.body);
  if (ch.length >= 2) {
    const petite = Math.min(...ch);
    if (petite < bedroomHard) reasons.push(`chambre ${petite} m² < ${bedroomHard}`);
  }

  // DPE et GES : sous D (E, F, G), le logement est ecarte. Les deux classes
  // doivent passer. Une classe absente ne rejette pas : le site ne la publie
  // pas toujours, et on ne veut pas jeter un bon logement sur un champ vide.
  if (cfg.energy?.min_class) reasons.push(...energyRejects(ad, cfg.energy.min_class));

  // Colocation = prix par personne, pas un logement entier. On n'en veut pas.
  if (ad.kind === 'chambre-coloc') {
    reasons.push('colocation / chambre au détail');
  } else if (ad.surface) {
    const eurM2 = price / ad.surface;
    if (eurM2 < floor) {
      reasons.push(`prix suspect (${eurM2.toFixed(1)} €/m² < ${floor}) : coloc déguisée ou arnaque`);
    }
  }
  return reasons;
}

// ---------------------------------------------------------------------------
// 2. Notes + doutes. Un doute n'exclut pas : il envoie l'annonce en "hésitation".
// ---------------------------------------------------------------------------
export async function scoreAd(ad, cfg) {
  const from = { lat: ad.lat, lon: ad.lon };
  const [pasteur, orsay, car] = await Promise.all([
    transitMinutes(from, cfg.anchors.pasteur),
    transitMinutes(from, cfg.anchors.orsay),
    cfg.car_anchor ? carMinutes(from, cfg.car_anchor) : Promise.resolve({ minutes: null }),
  ]);

  const { max_total_eur, target_total_eur } = cfg.budget;
  let s = 100;

  const over = clamp01((ad.price - target_total_eur) / Math.max(1, max_total_eur - target_total_eur));
  s -= over * 18;

  const rp = ramp(pasteur.minutes, cfg.anchors.pasteur.ideal_min, cfg.anchors.pasteur.max_min);
  const ro = ramp(orsay.minutes, cfg.anchors.orsay.ideal_min, cfg.anchors.orsay.max_min);
  s -= rp * 30;
  s -= ro * 32;
  if (pasteur.minutes == null) s -= 12;
  if (orsay.minutes == null) s -= 12;

  if (cfg.car_anchor && car.minutes != null) {
    s -= ramp(car.minutes, cfg.car_anchor.ideal_min, cfg.car_anchor.ideal_min + 40) * (cfg.car_anchor.weight || 8);
  }

  // La surface ne disqualifie pas et ne bloque pas : elle pese sur la note.
  // Un petit sejour avec deux grandes chambres nous va, donc le malus est
  // divise quand les tailles publiees prouvent que la place est dans les pièces.
  const ch = taillesChambres(ad.description || ad.body);
  const chMin = ch.length ? Math.min(...ch) : null;
  const chCompletes = ad.bedrooms >= 2 && ch.length >= ad.bedrooms;
  const placeDansChambres = chCompletes && chMin >= (cfg.requirements.min_bedroom_m2 ?? 12) + 2;
  if (ad.surface) {
    const gain = clamp01((ad.surface - 40) / 30); // 40 m2 -> 0, 70 m2 -> 1
    let malus = (1 - gain) * 18;
    if (placeDansChambres) malus *= 0.25;
    s -= malus;
    if (ad.surface >= 85) s += 2;
  }

  // Meublé : +4 par défaut, réglable dans config.json.
  const furnished = isFurnished(ad);
  const furnishedBonus = cfg.scoring?.furnished_bonus ?? 4;
  if (furnished) s += furnishedBonus;

  s = Math.round(Math.max(0, Math.min(100, s)));

  const travel = {
    pasteur: pasteur.minutes,
    pasteurModes: pasteur.modes || [],
    orsay: orsay.minutes,
    orsayModes: orsay.modes || [],
    carEtrechy: car.minutes,
    carKm: car.km ?? null,
  };

  const flags = doubts(ad, cfg, travel, s);
  const bucket = decideBucket(ad, cfg, s, flags, travel);

  return {
    score: s,
    furnished,
    verdict: s >= 75 ? 'excellent' : s >= 60 ? 'bon' : s >= 45 ? 'moyen' : 'faible',
    bucket,
    flags,
    travel,
  };
}

// Ce qui empêche de dire "oui" franchement.
export function doubts(ad, cfg, travel, score) {
  const flags = [];
  const floor = cfg.scam?.min_eur_per_m2 ?? 12;
  const tol = cfg.tolerances ?? {};
  const threshold = cfg.scoring.notify_threshold;

  if (ad.bedrooms == null) flags.push('nombre de chambres non précisé dans l\'annonce');
  if (ad.surface == null) flags.push('surface non précisée');
  if (ad.price > cfg.budget.max_total_eur) {
    flags.push(`${ad.price} € : ${Math.round(ad.price - cfg.budget.max_total_eur)} € au-dessus du plafond`);
  }
  // Ce que l'annonce dit des chambres elles-memes : c'est la que doivent tenir
  // le lit double et le bureau. Une chambre de 10-12 m2 passe en hesitation.
  const ch = taillesChambres(ad.description || ad.body);
  if (ch.length) {
    const petite = Math.min(...ch);
    const seuil = cfg.requirements.min_bedroom_m2 ?? 12;
    if (petite < seuil) {
      const partiel = ad.bedrooms && ad.bedrooms > ch.length ? ` (${ch.length} sur ${ad.bedrooms})` : '';
      flags.push(`chambre ${petite} m²${partiel} : juste pour un lit double + un bureau`);
    }
  }
  // Sans les deux tailles de chambre, le ratio surface / nombre de chambres est
  // le seul signal : 50 m2 decoupes en 2 donnent des pieces de 10-11 m2.
  if (ch.length < 2 && ad.bedrooms >= 2 && ad.surface) {
    const mini = cfg.tolerances?.surface_per_bedroom_min ?? 24;
    if (ad.surface / ad.bedrooms < mini) {
      flags.push(`${ad.surface} m² pour ${ad.bedrooms} chambres : chambres probablement petites`);
    }
  }
  if (ad.surface) {
    const eurM2 = ad.price / ad.surface;
    if (eurM2 < floor + 1.5) flags.push(`${eurM2.toFixed(1)} €/m² : prix bas pour la surface, à vérifier`);
  }
  if (travel.pasteur != null && travel.pasteur > cfg.anchors.pasteur.max_min) {
    flags.push(`Pasteur ${travel.pasteur} min (limite ${cfg.anchors.pasteur.max_min})`);
  }
  if (travel.orsay != null && travel.orsay > cfg.anchors.orsay.max_min) {
    flags.push(`Orsay ${travel.orsay} min (limite ${cfg.anchors.orsay.max_min})`);
  }
  if (travel.pasteur == null) flags.push('trajet Pasteur non calculé');
  if (travel.orsay == null) flags.push('trajet Orsay non calculé');
  if (score < threshold) flags.push(`note ${score}/100 sous le seuil ${threshold}`);

  return flags;
}

export function decideBucket(ad, cfg, score, flags, travel = {}) {
  const threshold = cfg.scoring.notify_threshold;
  const gap = cfg.scoring.maybe_gap ?? 20;
  const over = cfg.tolerances?.transit_over_min ?? 20;

  // Un trajet franchement hors limite n'est pas une hesitation, c'est un non.
  const pMax = cfg.anchors.pasteur.max_min + over;
  const oMax = cfg.anchors.orsay.max_min + over;
  if (travel.pasteur != null && travel.pasteur > pMax) return 'low';
  if (travel.orsay != null && travel.orsay > oMax) return 'low';

  if (score >= threshold && flags.length === 0) return 'match';
  if (score >= threshold - gap) return 'maybe';
  return 'low';
}
