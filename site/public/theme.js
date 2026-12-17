// Runs before the page is drawn, so that it never flashes in the wrong theme. A plain script:
// the page's policy allows no inline ones. src/ui/theme.ts takes over once the app has loaded.
(function () {
  var choice = null;
  try {
    choice = localStorage.getItem('meetcue.theme');
  } catch {
    // Storage blocked: the system's theme.
  }
  if (choice !== 'light' && choice !== 'gray' && choice !== 'dark')
    choice = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', choice);
})();
