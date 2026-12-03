// Fusion de deux etats d'annonces (telephone / PC) sans perdre le dernier geste.
//
// Regle : pour chaque drapeau, le changement le plus recent gagne. Les anciennes
// entrees n'ont pas les champs *At : on prend alors la valeur du drapeau comme date
// (like / skip / seen etaient deja des horodatages). Le suivi de candidature
// (postule, visite, reponse) est arbitre par suiviAt.
//
// Fonction pure, recopiee telle quelle dans la page (toString) : ne rien y mettre
// qui depende d'un import ou d'une variable externe.

export function mergeState(local, distant) {
  var a = local || {};
  var b = distant || {};
  var out = {};
  var vus = {};
  var ids = Object.keys(a).concat(Object.keys(b));

  for (var i = 0; i < ids.length; i++) {
    var id = ids[i];
    if (vus[id]) continue;
    vus[id] = 1;
    var x = a[id] || {};
    var y = b[id] || {};

    // dernier changement d'un drapeau : la valeur peut etre 0 (annule)
    function pick(field, at) {
      var xa = x[at] || (x[field] ? x[field] : 0);
      var ya = y[at] || (y[field] ? y[field] : 0);
      if (xa > ya) return { v: x[field] || 0, at: xa };
      if (ya > xa) return { v: y[field] || 0, at: ya };
      return { v: x[field] || y[field] || 0, at: xa };
    }

    var lk = pick('like', 'likeAt');
    var sk = pick('skip', 'skipAt');
    var sn = pick('seen', 'seenAt');

    // Aimer et ecarter s'excluent : si "J'aime" est le dernier geste, il sort
    // l'annonce du seau "sans interet" (meme regle que le bouton de la page).
    if (lk.v && sk.v && lk.at >= sk.at) sk.v = 0;

    // suivi : le plus recent gagne ; a egalite (vieilles donnees), celui qui a
    // quelque chose a raconter plutot qu'une entree vide
    var sx = x.suiviAt || 0;
    var sy = y.suiviAt || 0;
    var su = sx > sy ? x : sy > sx ? y : x.stage || x.applied ? x : y;

    out[id] = {
      seen: sn.v,
      seenAt: sn.at,
      lastSeen: Math.max(x.lastSeen || 0, y.lastSeen || 0),
      opens: Math.max(x.opens || 0, y.opens || 0),
      applied: su.applied || 0,
      skip: sk.v,
      skipAt: sk.at,
      like: lk.v,
      likeAt: lk.at,
      stage: su.stage || '',
      visitAt: su.visitAt || 0,
      suiviAt: Math.max(sx, sy),
    };
  }
  return out;
}
