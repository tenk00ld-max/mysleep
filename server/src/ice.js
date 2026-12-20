// Serveurs STUN/TURN donnés au navigateur et à l'agent pour établir la connexion WebRTC.
//
// - STUN (gratuit, public) : suffit dans la plupart des cas, la vidéo passe en direct entre le PC et le navigateur.
// - TURN (relais) : utile quand un réseau bloque le direct (réseau d'école, 4G, box stricte).
//   Il coûte de la bande passante, donc il est réservé à Premium (« relais prioritaire »),
//   et seulement s'il est configuré :
//     TURN_URLS=turn:turn.exemple.fr:3478,turns:turn.exemple.fr:5349
//     TURN_USERNAME=...   TURN_CREDENTIAL=...
//   ou bien le service TURN de Cloudflare (identifiants temporaires générés à chaque session) :
//     CF_TURN_KEY_ID=...  CF_TURN_API_TOKEN=...
const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];

export const turnConfigured = () =>
  Boolean((process.env.TURN_URLS && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL)
    || (process.env.CF_TURN_KEY_ID && process.env.CF_TURN_API_TOKEN));

async function cloudflareTurn() {
  const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${process.env.CF_TURN_KEY_ID}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.CF_TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: 6 * 3600 }),
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`Cloudflare TURN ${res.status}`);
  const data = await res.json();
  return (data.iceServers || []).filter((s) => s.username); // garde uniquement les entrées TURN
}

/** Liste ICE pour une session ; `relay` = droit au relais TURN (Premium). */
export async function iceServersFor(relay) {
  if (!relay || !turnConfigured()) return { iceServers: STUN, relay: false };
  try {
    if (process.env.CF_TURN_KEY_ID) return { iceServers: [...STUN, ...(await cloudflareTurn())], relay: true };
    const urls = process.env.TURN_URLS.split(',').map((u) => u.trim()).filter(Boolean);
    return {
      iceServers: [...STUN, { urls, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL }],
      relay: true,
    };
  } catch (err) {
    console.warn(`Relais TURN indisponible : ${err.message}`);
    return { iceServers: STUN, relay: false };
  }
}
