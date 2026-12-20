// Chargé tout en haut de chaque page (avant l'affichage) : applique le thème
// et les préférences enregistrées, pour éviter un flash de la mauvaise couleur.
(function () {
  var prefs = {};
  try { prefs = JSON.parse(localStorage.getItem('ms-prefs') || '{}'); } catch (e) { prefs = {}; }
  var root = document.documentElement;
  var theme = prefs.theme || 'auto';
  if (theme === 'auto') {
    theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  root.dataset.theme = theme;
  if (prefs.accent) root.dataset.accent = prefs.accent;
  if (prefs.light === false) root.dataset.light = 'off';
  if (prefs.glass === false) root.dataset.glass = 'off';
  if (prefs.motion) root.dataset.motion = prefs.motion;
})();
