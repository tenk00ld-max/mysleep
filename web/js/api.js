// Petit client pour l'API du serveur MySleep.

export class ApiError extends Error {
  constructor(message, { status, field, code } = {}) {
    super(message);
    this.status = status;
    this.field = field;
    this.code = code;
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Le serveur MySleep ne répond pas. Vérifie ta connexion Internet.', { status: 0 });
  }
  let data = {};
  try { data = await res.json(); } catch { /* réponse vide */ }
  if (!res.ok) {
    throw new ApiError(data.error || `Erreur ${res.status}.`, { status: res.status, field: data.field, code: data.code });
  }
  return data;
}

export const get = (path) => api(path);
export const post = (path, body = {}) => api(path, { method: 'POST', body });
export const patch = (path, body = {}) => api(path, { method: 'PATCH', body });
export const del = (path) => api(path, { method: 'DELETE', body: {} });
