// «Поделиться» и QR-код: ссылка на мастера или салон для WhatsApp, Telegram, Instagram и печати.
import { api } from './api.js';
import { t } from './i18n.js';
import { h, modal, toast, waLink } from './ui.js';
import { icon } from './icons.js';
import { qrSvg, qrPng } from './qr.js';

let appUrlCache = null;
/** Адрес приложения, который откроется у других людей (не localhost). */
export async function appUrl() {
  if (!appUrlCache) {
    const r = await api.get('/api/app-url').catch(() => ({ url: '', public: false }));
    const url = (r.url || location.origin).replace(/\/+$/, '');
    appUrlCache = { url, public: !!r.public || location.protocol === 'https:' };
  }
  return appUrlCache;
}

async function copyText(text, input) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Обычный http в Wi-Fi сети: буфер обмена недоступен — выделяем текст и копируем по-старому.
    input.focus();
    input.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    }
  }
}

/**
 * Окно «Поделиться».
 * path — путь внутри приложения ('/master/5'); text — текст сообщения; title/subtitle — подписи под QR-кодом;
 * qr — показать QR-код и кнопку «Скачать картинку»; fileName — имя картинки.
 */
export async function shareDialog({ path, text, title, subtitle = '', qr = true, fileName = 'taraq-qr' }) {
  const app = await appUrl();
  const url = app.url + '/#' + path;
  const message = text ? text + '\n' + url : url;
  const isLocalOnly = !app.public && /^http:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(app.url);

  const input = h('input', { class: 'share-url', value: url, readonly: true, onclick: (e) => e.target.select() });
  const copyBtn = h('button', { class: 'btn', type: 'button' }, icon('copy'), ' ', t('share.copy'));
  copyBtn.addEventListener('click', async () => toast(t((await copyText(url, input)) ? 'share.copied' : 'share.copy_manual'), 'info'));

  const canNative = typeof navigator.share === 'function';
  const nativeBtn = canNative && h('button', { class: 'btn primary', type: 'button' }, icon('share'), ' ', t('share.native'));
  nativeBtn?.addEventListener('click', () => navigator.share({ title, text: text || title, url }).catch(() => {}));

  const download = () => {
    const a = h('a', { href: qrPng(url, { title, subtitle }), download: fileName + '.png' });
    document.body.append(a);
    a.click();
    a.remove();
    toast(t('share.downloaded'));
  };

  const close = modal(
    h('div', { class: 'share-box' },
      h('p', { class: 'modal-text' }, icon(qr ? 'qr' : 'share'), ' ', title),
      qr && h('div', { class: 'qr-wrap' }, qrSvg(url, { size: 220 }), h('small', null, t('share.qr_hint'))),
      input,
      isLocalOnly && h('div', { class: 'hint small' }, t('share.lan_note')),
      h('div', { class: 'stack' },
        nativeBtn,
        h('a', { class: 'btn wa', href: waLink('', message), target: '_blank', rel: 'noopener' }, icon('chat'), ' WhatsApp'),
        h('a', { class: 'btn tg', href: 'https://t.me/share/url?url=' + encodeURIComponent(url) + (text ? '&text=' + encodeURIComponent(text) : ''), target: '_blank', rel: 'noopener' }, icon('send'), ' Telegram'),
        copyBtn,
        qr && h('button', { class: 'btn', type: 'button', onclick: download }, icon('download'), ' ', t('share.download_qr')),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => close() }, t('common.close')),
      ),
    ),
  );
}

/** Маленькая круглая кнопка «Поделиться» (для карточки мастера). */
export function shareButton(opts, { flat = false } = {}) {
  return h('button', {
    type: 'button',
    class: 'share-btn' + (flat ? ' flat' : ''),
    'aria-label': t('share.title'),
    title: t('share.title'),
    onclick: (e) => {
      e.preventDefault();
      e.stopPropagation();
      shareDialog(opts);
    },
  }, icon('share'));
}
