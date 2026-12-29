// Runs before the page paints, so a saved dark theme never flashes white. src/lib/theme.ts takes over later.
(function () {
  var theme = null;
  try {
    theme = localStorage.getItem('finora-theme');
  } catch {
    // Storage can be blocked; follow the system instead.
  }
  if (theme !== 'light' && theme !== 'dark') {
    theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = theme;
})();
