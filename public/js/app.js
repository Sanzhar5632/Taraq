import { api, getToken, setToken } from './api.js';
import { t, LANGS, getLang, setLang } from './i18n.js';
import { h, Redirect, errText, backButton } from './ui.js';
import { welcomePage, loginPage, registerPage, googleSignupPage, setupPage, accountPage } from './pages/auth.js';
import { mastersPage, masterPage, myBookingsPage } from './pages/client.js';
import { panelPage, panelMasterPage, adminSalonPage } from './pages/provider.js';
import { adminPage } from './pages/admin.js';
import { icon } from './icons.js';
import { homePage } from './pages/home.js';
import { resetFavorites } from './favorites.js';
import './pwa.js';
import { startPulse, stopPulse, paintPulse } from './pulse.js';

export const state = { me: null, setupNeeded: false };

const ROUTES = [
  ['/', homePage],
  ['/welcome', welcomePage],
  ['/login', loginPage],
  ['/register', registerPage],
  ['/google-signup', googleSignupPage],
  ['/setup', setupPage],
  ['/account', accountPage],
  ['/masters', mastersPage],
  ['/master/:id', masterPage],
  ['/my', myBookingsPage],
  ['/panel', panelPage],
  ['/panel/m/:mid', panelMasterPage],
  ['/panel/m/:mid/:tab', panelMasterPage],
  ['/panel/:tab', panelPage],
  ['/admin', adminPage],
  ['/admin/:tab', adminPage],
  ['/admin/salon/:uid', adminSalonPage],
  ['/admin/salon/:uid/:tab', adminSalonPage],
].map(([pattern, page]) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  return { re, keys, page };
});

export function go(path) {
  if (location.hash === '#' + path) render();
  else location.hash = path;
}

/** Куда вести пользователя после входа. */
export function homePath() {
  const role = state.me?.user.role;
  if (role === 'admin') return '/admin';
  if (role === 'master' || role === 'salon') return '/panel';
  return '/';
}
export function afterLoginPath() {
  const p = sessionStorage.getItem('after_login');
  sessionStorage.removeItem('after_login');
  return p || homePath();
}
export async function loginWith(token) {
  setToken(token);
  resetFavorites();
  await loadMe();
}
export async function logout() {
  try {
    await api.post('/api/logout');
  } catch {
    /* не важно */
  }
  setToken(null);
  state.me = null;
  stopPulse();
  resetFavorites();
  go('/');
}
async function loadMe() {
  if (!getToken()) {
    state.me = null;
    return;
  }
  try {
    state.me = await api.get('/api/me');
  } catch (e) {
    if (e.status === 401) {
      setToken(null);
      state.me = null;
    } else throw e;
  }
}
export const role = () => state.me?.user.role || null;

// ---------- Шапка и нижнее меню ----------
function renderHeader() {
  const el = document.getElementById('header');
  el.replaceChildren(
    h('div', { class: 'header-inner' },
      h('a', { class: 'brand', href: '#/' }, h('img', { src: '/icon.svg', alt: '' }), h('span', { class: 'brand-text' }, t('app.name'))),
      h('span', { class: 'header-spacer' }),
      themeButton(),
      h('div', { class: 'lang-switch' },
        LANGS.map((l) =>
          h('button', {
            class: l.code === getLang() ? 'on' : '',
            onclick: () => {
              setLang(l.code);
              render();
            },
          }, l.label),
        ),
      ),
    ),
  );
  document.documentElement.lang = getLang();
  document.title = t('app.name');
}

// Кнопка «белый / чёрный фон»: солнце — включить светлый, луна — вернуть тёмный.
function themeButton() {
  const light = window.taraqTheme?.get() === 'light';
  const label = t(light ? 'theme.dark' : 'theme.light');
  return h('button', {
    class: 'theme-btn', type: 'button', title: label, 'aria-label': label,
    onclick: () => {
      window.taraqTheme?.set(light ? 'dark' : 'light');
      renderHeader();
    },
  }, icon(light ? 'moon' : 'sun'));
}

function renderTabbar(path) {
  const el = document.getElementById('tabbar');
  if (state.setupNeeded) return el.replaceChildren();
  const r = role();
  let items;
  if (r === 'admin') {
    items = [['/admin', icon('shield'), t('nav.admin')], ['/masters', icon('scissors'), t('nav.masters')], ['/account', icon('user'), t('nav.account')]];
  } else if (r === 'master' || r === 'salon') {
    items = [['/panel', icon('clipboard'), t('nav.panel')], ['/masters', icon('scissors'), t('nav.masters')], ['/account', icon('user'), t('nav.account')]];
  } else {
    items = [
      ['/', icon('home'), t('nav.home')],
      ['/masters', icon('scissors'), t('nav.masters')],
      ['/my', icon('calendar'), t('nav.my')],
      r ? ['/account', icon('user'), t('nav.account')] : ['/login', icon('user'), t('auth.login')],
    ];
  }
  el.replaceChildren(
    h('div', { class: 'tabbar-inner' },
      items.map(([href, ico, label]) => {
        const on = path === href || (href !== '/' && path.startsWith(href + '/')) || (href === '/masters' && path.startsWith('/master/'));
        return h('a', { href: '#' + href, class: on ? 'on' : '', 'data-pulse': href === '/panel' || href === '/my' || null }, h('span', { class: 'ico' }, ico), label);
      }),
    ),
  );
}

/** Внутренние страницы получают кнопку «Назад»; возвращаем, куда идти, если истории нет. */
function backFor(path, query) {
  if (path.startsWith('/master/')) return query.move ? '/my' : '/masters';
  if (path === '/register' || path === '/google-signup') return '/login';
  if (path === '/masters' && (query.salon || query.today || query.fav)) return '/';
  return null;
}

// ---------- Отрисовка текущего экрана ----------
let seq = 0;
let lastPath = null;
export async function render() {
  const my = ++seq;
  const raw = location.hash.slice(1) || '/';
  const [path, qs] = raw.split('?');
  const query = Object.fromEntries(new URLSearchParams(qs || ''));
  if (state.setupNeeded && path !== '/setup') return go('/setup');
  // Вход по временному паролю от админа: сначала придумать свой.
  if (state.me?.user.must_change_password && path !== '/account') return go('/account');

  let route = null;
  let params = {};
  for (const r of ROUTES) {
    const m = r.re.exec(path);
    if (m) {
      route = r;
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      break;
    }
  }
  renderHeader();
  renderTabbar(path);
  startPulse(state.me);
  paintPulse();
  const main = document.getElementById('main');
  const samePath = path === lastPath;
  lastPath = path;
  if (!route) {
    main.replaceChildren(h('div', { class: 'empty' }, t('common.not_found'), h('div', null, h('a', { href: '#/' }, t('common.home')))));
    return;
  }
  if (!samePath) main.replaceChildren(h('div', { class: 'loading' }));
  try {
    const el = await route.page(params, query);
    if (my !== seq) return;
    const back = backFor(path, query);
    main.replaceChildren(...(back ? [backButton(back), el] : [el]));
    paintPulse();
    if (!samePath) window.scrollTo(0, 0);
  } catch (e) {
    if (my !== seq) return;
    if (e instanceof Redirect) return go(e.path);
    if (e?.status === 401) {
      setToken(null);
      state.me = null;
      sessionStorage.setItem('after_login', path);
      return go('/login');
    }
    console.error(e);
    main.replaceChildren(
      h('div', { class: 'card error-box' },
        h('div', null, errText(e)),
        h('button', { class: 'btn', onclick: () => render() }, t('common.retry')),
      ),
    );
  }
}

async function start() {
  try {
    const [setup] = await Promise.all([api.get('/api/setup'), loadMe()]);
    state.setupNeeded = setup.needed;
  } catch (e) {
    console.error(e);
  }
  window.addEventListener('hashchange', render);
  render();
}
start();
