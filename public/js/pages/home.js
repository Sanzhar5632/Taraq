// Главная для клиентов: поиск, кто свободен сегодня, лучшие мастера, избранное, фото работ.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { h, Redirect, fmtPrice, fmtDate, relDay, addDays, openViewer } from '../ui.js';
import { state, go, homePath, role } from '../app.js';
import { icon } from '../icons.js';
import { favButton, loadFavorites, favList } from '../favorites.js';
import { installCard } from '../pwa.js';
import { waitCard } from './client.js';

export async function homePage() {
  if (state.me && role() !== 'client') throw new Redirect(homePath());
  const isClient = role() === 'client';
  const [d, cities, favs, my, wl] = await Promise.all([
    api.get('/api/home'),
    api.get('/api/cities').catch(() => []),
    loadFavorites().catch(() => []),
    isClient ? api.get('/api/my/bookings').catch(() => null) : null,
    isClient ? api.get('/api/my/waitlist').catch(() => null) : null,
  ]);
  const favMasters = favs.length ? (await api.get('/api/masters?ids=' + favs.slice(0, 20).join(',')).catch(() => ({ masters: [] }))).masters : [];
  const order = new Map(favList().map((id, i) => [id, i]));
  favMasters.sort((a, b) => order.get(a.id) - order.get(b.id));
  const today = d.today;

  // ---- первый экран ----
  const q = h('input', { type: 'search', name: 'q', placeholder: t('home.search_ph'), enterkeyhint: 'search', autocomplete: 'off' });
  const search = h('form', { class: 'hero-search' },
    h('span', { class: 's-ico' }, icon('search')),
    q,
    h('button', { class: 'btn primary', type: 'submit' }, t('home.search_btn')),
  );
  search.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = q.value.trim();
    go('/masters' + (v ? '?q=' + encodeURIComponent(v) : ''));
  });
  const chip = (label, href, ico) => h('a', { class: 'pill', href: '#' + href }, ico && icon(ico), label);

  const hero = h('section', { class: 'home-hero' },
    h('div', { class: 'hero-art' }, icon('scissors')),
    h('div', { class: 'eyebrow' }, t('home.eyebrow')),
    h('h1', null, t('home.title_1'), ' ', h('em', null, t('home.title_2'))),
    h('p', null, t('home.subtitle')),
    search,
    h('div', { class: 'hero-chips' },
      chip(t('masters.today_only'), '/masters?today=1', 'bolt'),
      chip(t('home.chip_men'), '/masters?gender=men'),
      chip(t('home.chip_women'), '/masters?gender=women'),
      cities.slice(0, 3).map((c) => chip(c, '/masters?city=' + encodeURIComponent(c), 'pin')),
    ),
    d.counts.masters > 0 &&
      h('div', { class: 'hero-stats' },
        h('div', null, h('b', null, d.counts.masters), h('span', null, t('home.stat_masters'))),
        d.counts.cities > 0 && h('div', null, h('b', null, d.counts.cities), h('span', null, t('home.stat_cities'))),
        h('div', null, h('b', null, '24/7'), h('span', null, t('home.stat_online'))),
      ),
  );

  // ---- ближайшая запись клиента ----
  const next = my?.bookings
    .filter((b) => b.status === 'active')
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start))[0];
  const nextCard = next &&
    h('a', { class: 'cta-card', href: '#/my' },
      h('span', { class: 'c-ico' }, icon('calendar')),
      h('span', null,
        h('small', null, t('home.next_booking')),
        h('b', null, whenText(next.date, today) + ' · ' + next.start),
        h('small', null, next.service_name + ' · ' + next.master_name),
        next.master_off && h('small', { class: 'warn-text' }, t('my.master_off_short')),
      ),
      h('span', { class: 'go' }, '›'),
    );

  // ---- лист ожидания: освободилось время ----
  const freed = (wl?.items || []).filter((w) => w.free_time).map((w) => waitCard(w, today));

  // ---- «Пора подстричься?»: прошло 3+ недели после визита, а новой записи к этому мастеру нет ----
  const AGAIN_DAYS = 21;
  const daysSince = (date) => Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(date + 'T00:00:00Z')) / 864e5);
  const again = (() => {
    if (!my) return null;
    const last = new Map();
    for (const b of my.bookings) {
      if (b.status !== 'done') continue;
      const cur = last.get(b.master_id);
      if (!cur || b.date > cur.date) last.set(b.master_id, b);
    }
    const booked = new Set(my.bookings.filter((b) => b.status === 'active').map((b) => b.master_id));
    const list = [...last.values()]
      .filter((b) => !booked.has(b.master_id) && !localStorage.getItem('again_hide_' + b.id))
      .map((b) => ({ b, days: daysSince(b.date) }))
      .filter((x) => x.days >= AGAIN_DAYS && x.days <= 120)
      .sort((a, b) => a.days - b.days);
    if (!list.length) return null;
    const { b, days } = list[0];
    const card = h('div', { class: 'card again-card' },
      h('div', { class: 'row between' },
        h('b', null, icon('scissors', 'gold'), ' ', t('again.title')),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => { localStorage.setItem('again_hide_' + b.id, '1'); card.remove(); } }, t('again.hide')),
      ),
      h('p', { class: 'small muted', style: { margin: '6px 0 10px' } }, t('again.text', { name: b.master_name, weeks: Math.floor(days / 7) })),
      h('a', { class: 'btn primary small', href: '#/master/' + b.master_id + (b.service_id ? '?service=' + b.service_id : '') }, icon('repeat'), ' ', t('again.book')),
    );
    return card;
  })();

  const section = (ico, title, link, body) => [
    h('div', { class: 'section-title' },
      h('h2', null, icon(ico, 'gold'), ' ', title),
      link && h('a', { href: '#' + link }, t('home.see_all'), ' ›'),
    ),
    body,
  ];
  const strip = (list) => h('div', { class: 'h-scroll' }, list.map((m) => masterTile(m, today)));

  return h('div', { class: 'home' },
    hero,
    d.announcement &&
      h('div', { class: 'announce' },
        h('span', { class: 'a-ico' }, icon('megaphone')),
        h('p', null, d.announcement),
      ),
    freed,
    nextCard,
    again,
    favMasters.length > 0 && section('heart', t('home.favorites'), '/masters?fav=1', strip(favMasters)),
    d.free_today.length > 0 && section('bolt', t('home.free_today'), '/masters?today=1', strip(d.free_today)),
    d.top.length > 0
      ? section('crown', t('home.top'), '/masters', strip(d.top))
      : h('div', { class: 'card empty' }, t('home.no_masters')),
    d.works.length > 0 &&
      section('camera', t('home.works'), null,
        h('div', { class: 'works' },
          d.works.map((w, i) =>
            h('button', {
              type: 'button',
              'aria-label': w.master_name,
              onclick: () =>
                openViewer(d.works.map((x) => ({ url: x.url, caption: x.master_name, href: '#/master/' + x.master_id })), i),
            }, h('img', { src: w.url, alt: '', loading: 'lazy' })),
          ),
        ),
      ),
    section('sparkle', t('home.how_title'), null,
      h('div', { class: 'steps' },
        [['search', 'home.how_1', 'home.how_1_text'], ['clock', 'home.how_2', 'home.how_2_text'], ['scissors', 'home.how_3', 'home.how_3_text']].map(
          ([ico, title, text]) => h('div', { class: 'step-card' }, h('div', { class: 'n' }, icon(ico)), h('div', null, h('b', null, t(title)), h('small', null, t(text)))),
        ),
      ),
    ),
    installCard(),
    !state.me &&
      h('a', { class: 'cta-card', href: '#/register?role=provider' },
        h('span', { class: 'c-ico' }, icon('barber')),
        h('span', null, h('b', null, t('home.for_pros')), h('small', null, t('home.for_pros_text'))),
        h('span', { class: 'go' }, '›'),
      ),
    !state.me && h('p', { class: 'center muted', style: { marginTop: '18px' } }, t('welcome.have_account'), ' ', h('a', { href: '#/login' }, t('auth.login'))),
  );
}

function whenText(date, today) {
  if (date === today || date === addDays(today, 1)) return relDay(date, today);
  return fmtDate(date, { weekday: true });
}

/** Карточка мастера для горизонтальной ленты. */
export function masterTile(m, today) {
  const initials = String(m.name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const free = m.next_free;
  return h('a', { class: 'm-tile', href: '#/master/' + m.id },
    h('div', { class: 'ph' },
      m.photo ? h('img', { src: m.photo, alt: '', loading: 'lazy' }) : h('span', { class: 'ini' }, initials),
      m.reviews > 0 && h('span', { class: 'rate' }, icon('star'), m.rating),
      m.featured && h('span', { class: 'feat' }, icon('crown'), t('feat.badge')),
    ),
    favButton(m.id),
    h('div', { class: 'body' },
      h('b', null, m.name),
      h('small', null, m.salon_name || m.city || ''),
      free
        ? h('span', { class: 'free' }, free.date === today ? t('home.free_at_today', { time: free.time }) : relDay(free.date, today) + ' · ' + free.time)
        : h('small', null, t('masters.no_free')),
      h('small', null, t('common.from_price', { price: fmtPrice(m.min_price) })),
    ),
  );
}
