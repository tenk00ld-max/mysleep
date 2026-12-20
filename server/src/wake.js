// Réveil à distance (phase 8) : ce que le site affiche et autorise, à partir de faits mesurés.
//
// Règles (cahier des charges) :
// - on n'affiche « ALLUMER MON PC » que si le réveil a RÉELLEMENT marché lors d'un test ;
// - un PC éteint complètement (arrêt) n'est jamais présenté comme réveillable ;
// - une clé Wi-Fi USB est signalée : le réveil par le réseau y est rarement possible.
//
// Deux méthodes existent :
// - « timer » (réveil programmé) : une tâche Windows réveille le PC à une heure précise. Fiable si la
//   veille et les minuteries de réveil sont actives. Ne permet pas un réveil « à la demande ».
// - « wol » (Wake-on-LAN) : un AUTRE PC MySleep allumé sur le même réseau envoie le paquet magique.
//   Le serveur n'envoie rien sur Internet vers la box : aucun port à ouvrir.

export const WAKE_TEST_DELAY_S = 120;      // test « timer » : réveil 2 min après la mise en veille
export const WOL_PACKET_AFTER_MS = 60_000; // test « wol » : paquet envoyé 1 min après la veille
export const WAKING_MS = 120_000;          // RÉVEIL EN COURS pendant 2 min au plus

/** Ce que le matériel permet en théorie (avant tout test). */
export function capabilities(report) {
  if (!report) return null;
  const canSleep = Boolean(report.sleepS3 || report.modernStandby);
  const adapter = report.adapter || {};
  const timer = canSleep && report.rtcWake && report.wakeTimers !== 0;
  const wol = canSleep && Boolean(adapter.mac) && adapter.armed === true;
  const notes = [];
  if (!canSleep) notes.push("Ce PC n'a pas de mode veille utilisable : il ne peut pas être réveillé à distance.");
  if (report.modernStandby && !report.sleepS3) notes.push('Ce PC utilise la « veille moderne » : le réveil dépend du pilote, le test dira si ça marche.');
  if (canSleep && report.wakeTimers === 0) notes.push('Les minuteries de réveil sont désactivées dans les options d’alimentation de Windows.');
  if (canSleep && !report.rtcWake) notes.push('Le matériel ne déclare pas de réveil à heure fixe.');
  if (adapter.usb) notes.push(`Carte réseau USB (${adapter.name}) : le réveil par le réseau est rarement possible avec une clé USB, surtout en Wi-Fi.`);
  if (adapter.kind === 'wifi' && !adapter.usb) notes.push('Wi-Fi : le réveil par le réseau (WoWLAN) dépend de la carte et du pilote.');
  if (adapter.mac && adapter.armed !== true) notes.push("La carte réseau n'est pas autorisée à réveiller le PC (Gestionnaire de périphériques → carte réseau → Gestion de l'alimentation).");
  notes.push("Depuis un arrêt complet, MySleep ne peut pas rallumer le PC. Utilise la veille.");
  return { timer, wol, notes };
}

/** Résumé du réveil pour la page « Mes PC ». */
export function wakeView(m, { relayLive, premium }) {
  const w = m.wake || {};
  const caps = capabilities(w.report);
  const verified = w.verified || {};
  const onDemand = Boolean(verified.wol) && relayLive;
  let reason;
  if (!w.report) reason = "Réveil à distance pas encore analysé : lance l'analyse quand le PC est allumé.";
  else if (onDemand) reason = null;
  else if (verified.wol && !relayLive) reason = "Le réveil réseau a marché, mais il faut un autre PC MySleep allumé sur le même réseau pour l'envoyer.";
  else if (verified.timer) reason = 'Ce PC ne se réveille qu’à heure programmée (réveil programmé vérifié).';
  else if (caps?.timer || caps?.wol) reason = 'Réveil possible en théorie, mais pas encore vérifié : lance le test.';
  else reason = 'Le matériel de ce PC ne permet pas le réveil à distance.';
  return {
    possible: onDemand,
    reason,
    analyzed: Boolean(w.report),
    reportAt: w.reportAt || null,
    capabilities: caps,
    adapter: w.report?.adapter ? { name: w.report.adapter.name, kind: w.report.adapter.kind, usb: w.report.adapter.usb, armed: w.report.adapter.armed } : null,
    verified: { timer: verified.timer || null, wol: verified.wol || null },
    relayLive,
    lastTest: w.lastTest || null,
    testing: w.test ? { mode: w.test.mode, startedAt: w.test.startedAt } : null,
    schedules: premium ? (w.schedules || []).filter((s) => s.at > Date.now() - 3600_000) : [],
  };
}
