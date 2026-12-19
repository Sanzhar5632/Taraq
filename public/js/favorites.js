// Избранные мастера. До входа хранятся на этом телефоне, после входа — в аккаунте
// (при входе отмеченные раньше переносятся в аккаунт).
import { api, getToken } from './api.js';
import { t } from './i18n.js';
import { h, toast, showError } from './ui.js';
import { icon } from './icons.js';

const KEY = 'taraq_favs';
let ids = null; // массив id, новые сначала
let loading = null;

const readLocal = () => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => Number.isInteger(x) && x > 0) : [];
  } catch {
    return [];
  }
};
const writeLocal = (list) => localStorage.setItem(KEY, JSON.stringify(list.slice(0, 100)));

/** Загрузить список (один раз за сеанс или после входа/выхода). */
export function loadFavorites() {
  if (ids) return Promise.resolve(ids);
  if (!loading) {
    loading = (async () => {
      if (!getToken()) {
        ids = readLocal();
        return ids;
      }
      try {
        const local = readLocal();
        const r = local.length ? await api.post('/api/favorites-merge', { ids: local }) : await api.get('/api/favorites');
        if (local.length) localStorage.removeItem(KEY);
        ids = r.ids;
      } catch {
        ids = readLocal();
      }
      return ids;
    })().finally(() => (loading = null));
  }
  return loading;
}
/** Сбросить после входа или выхода. */
export function resetFavorites() {
  ids = null;
}
export const favList = () => ids || [];
export const isFav = (id) => !!ids && ids.includes(id);

async function toggle(id) {
  await loadFavorites();
  const on = !isFav(id);
  if (getToken()) {
    const r = await api.post('/api/favorites/' + id, { on });
    ids = r.ids;
  } else {
    ids = on ? [id, ...ids.filter((x) => x !== id)] : ids.filter((x) => x !== id);
    writeLocal(ids);
  }
  return on;
}

/** Кнопка-сердечко. Работает и внутри ссылки-карточки (не открывает её). */
export function favButton(id, { flat = false, onChange } = {}) {
  const btn = h('button', { type: 'button', class: 'fav-btn' + (flat ? ' flat' : ''), 'aria-pressed': 'false' }, icon('heart'));
  const paint = () => {
    const on = isFav(id);
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
    btn.title = t(on ? 'fav.remove' : 'fav.add');
    btn.setAttribute('aria-label', btn.title);
  };
  loadFavorites().then(paint);
  paint();
  btn.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      const on = await toggle(id);
      paint();
      btn.classList.remove('pop');
      void btn.offsetWidth;
      btn.classList.add('pop');
      toast(t(on ? 'fav.added' : 'fav.removed'));
      onChange?.(on);
    } catch (err) {
      showError(err);
    }
  });
  return btn;
}
