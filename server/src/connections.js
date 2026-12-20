// Historique des connexions à distance (qui, quel PC, quand, combien de temps, pourquoi c'est fini).
// Conservé 7 jours en Gratuit, 1 an en Premium. Aucune image ni frappe clavier n'est enregistrée.
import { Router } from 'express';
import { db, save, findUserById } from './db.js';
import { requireAuth } from './sessions.js';
import { planOf } from './plans.js';

if (!Array.isArray(db.connections)) db.connections = [];

export function recordConnection(entry) {
  db.connections.push(entry);
  save();
  return entry;
}

export function finishConnection(entry, reason) {
  if (!entry || entry.endedAt) return;
  entry.endedAt = Date.now();
  entry.reason = reason;
  save();
}

function prune() {
  const keep = new Map();
  db.connections = db.connections.filter((c) => {
    if (!keep.has(c.userId)) {
      const user = findUserById(c.userId);
      keep.set(c.userId, user ? planOf(user).limits.historyDays : 0);
    }
    return c.startedAt > Date.now() - keep.get(c.userId) * 86400_000;
  });
  save();
}
setInterval(prune, 6 * 3600_000).unref();

/** Connexions restées ouvertes lors d'un redémarrage du serveur : on les clôt honnêtement. */
for (const c of db.connections) if (!c.endedAt) { c.endedAt = c.startedAt; c.reason = 'serveur-redémarré'; }

export const connections = Router();

connections.get('/api/account/connections', requireAuth, (req, res) => {
  const user = findUserById(req.session.userId);
  const days = planOf(user).limits.historyDays;
  const since = Date.now() - days * 86400_000;
  const names = new Map((user.machines || []).map((m) => [m.id, m.name]));
  const list = db.connections
    .filter((c) => c.userId === user.id && c.startedAt > since)
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, 200)
    .map((c) => ({
      id: c.id,
      machine: names.get(c.machineId) || c.machineName || 'PC oublié',
      device: c.device,
      startedAt: c.startedAt,
      connectedAt: c.connectedAt || null,
      endedAt: c.endedAt || null,
      reason: c.reason || null,
      relay: Boolean(c.relay),
      profile: c.profile,
    }));
  res.json({ connections: list, days });
});
