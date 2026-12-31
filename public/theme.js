// Sets the color theme before the page is drawn, so it never flashes the
// wrong one: the choice made with the theme switch, or else the system's.
// A plain script, run before the styles apply. src/ui/theme.js does the rest.
(function () {
  var theme = null;
  try {
    theme = localStorage.getItem('pdf-editor.theme');
  } catch (error) {
    // Storage is blocked: follow the system.
  }
  if (theme !== 'light' && theme !== 'dark') {
    theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', theme);
})();
