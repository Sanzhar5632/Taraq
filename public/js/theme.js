// Светлый / тёмный фон. Подключается в <head> обычным скриптом, чтобы страница
// сразу открылась нужным цветом, без мигания. Выбор запоминается на этом телефоне.
(function () {
  var KEY = 'taraq-theme';
  var COLORS = { dark: '#0b0b0d', light: '#f6f3ee' };
  function read() { try { return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'; } catch (e) { return 'dark'; } }
  function apply(theme) {
    var root = document.documentElement;
    if (theme === 'light') root.setAttribute('data-theme', 'light'); else root.removeAttribute('data-theme');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', COLORS[theme]);
    var scheme = document.querySelector('meta[name="color-scheme"]');
    if (scheme) scheme.setAttribute('content', theme);
  }
  window.taraqTheme = {
    get: read,
    set: function (theme) { try { localStorage.setItem(KEY, theme); } catch (e) {} apply(theme); },
  };
  apply(read());
})();
