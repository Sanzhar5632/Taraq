// «Установить на телефон»: значок Taraq на экране телефона, открывается как приложение.
// Если браузер умеет ставить сам (Chrome по https или на этом компьютере) — одна кнопка.
// Иначе показываем короткую инструкцию для Android и iPhone.
import { t } from './i18n.js';
import { h, modal } from './ui.js';
import { icon } from './icons.js';

let deferred = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferred = e;
});
window.addEventListener('appinstalled', () => {
  deferred = null;
  localStorage.setItem('taraq_installed', '1');
});

/** Уже открыто как установленное приложение. */
export const isInstalled = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true ||
  localStorage.getItem('taraq_installed') === '1';

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export async function installApp() {
  if (deferred) {
    deferred.prompt();
    const r = await deferred.userChoice.catch(() => null);
    deferred = null;
    if (r?.outcome === 'accepted') localStorage.setItem('taraq_installed', '1');
    return;
  }
  const ios = isIos();
  const steps = ios
    ? [
        [t('install.ios_1'), icon('share')],
        [t('install.ios_2'), icon('plusSquare')],
        [t('install.ios_3'), null],
      ]
    : [
        [t('install.android_1'), icon('moreV')],
        [t('install.android_2'), icon('smartphone')],
        [t('install.android_3'), null],
      ];
  const close = modal(
    h('div', null,
      h('p', { class: 'modal-text' }, t('install.title')),
      h('p', { class: 'muted' }, t('install.text')),
      h('ol', { class: 'install-steps' }, steps.map(([text, ico]) => h('li', null, h('span', null, text, ico && [' ', ico])))),
      h('button', { class: 'btn primary block', onclick: () => close() }, t('install.ok')),
    ),
  );
}

/** Карточка-приглашение установить приложение (не показывается, если уже установлено). */
export function installCard() {
  if (isInstalled()) return null;
  return h('a', {
    class: 'cta-card', href: '#',
    onclick: (e) => {
      e.preventDefault();
      installApp();
    },
  },
    h('span', { class: 'c-ico' }, icon('download')),
    h('span', null, h('b', null, t('install.card_title')), h('small', null, t('install.card_text'))),
    h('span', { class: 'go' }, '›'),
  );
}
