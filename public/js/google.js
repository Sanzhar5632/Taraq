// Кнопка «Войти через Google» (Google Identity Services).
// Работает, только если суперадмин вписал Client ID в «Настройках» и сайт открыт
// по адресу http://localhost или https://… (так требует Google).
import { api } from './api.js';
import { getLang } from './i18n.js';
import { h, showError } from './ui.js';

let clientIdPromise = null;
let scriptPromise = null;
let handler = null; // кому отдать «пропуск» от Google при следующем нажатии

function clientId() {
  if (!clientIdPromise) {
    clientIdPromise = api.get('/api/auth/config').then((r) => r.google_client_id || '').catch(() => {
      clientIdPromise = null;
      return '';
    });
  }
  return clientIdPromise;
}
/** Сбросить запомненный Client ID (после изменения в настройках). */
export function resetGoogleConfig() {
  clientIdPromise = null;
}

function loadScript() {
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve(window.google);
      s.onerror = () => {
        scriptPromise = null;
        reject(new Error('gsi_load'));
      };
      document.head.append(s);
    });
  }
  return scriptPromise;
}

let initializedFor = '';

/**
 * Контейнер с кнопкой Google. Пока кнопка не готова (или вход через Google выключен) — пустой.
 * onCredential(credential) вызывается после выбора аккаунта.
 */
export function googleButton(onCredential, { text = 'continue_with', before = null, onReady = null } = {}) {
  const slot = h('div', { class: 'google-slot', hidden: true });
  const btnBox = h('div', { class: 'google-btn' });
  slot.append(...[before, btnBox].filter(Boolean));
  if (!window.isSecureContext) return slot; // телефон по адресу в Wi-Fi: Google такое не разрешает
  (async () => {
    const id = await clientId();
    if (!id) return;
    const google = await loadScript();
    if (initializedFor !== id) {
      google.accounts.id.initialize({
        client_id: id,
        callback: (resp) => handler && handler(resp.credential),
        ux_mode: 'popup',
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      initializedFor = id;
    }
    slot.hidden = false;
    onReady?.();
    const width = Math.min(400, Math.max(220, Math.floor(btnBox.getBoundingClientRect().width || 320)));
    google.accounts.id.renderButton(btnBox, {
      type: 'standard', theme: 'filled_black', size: 'large', shape: 'pill', text, width,
      locale: { ru: 'ru', kk: 'kk', uz: 'uz' }[getLang()] || 'ru',
      click_listener: () => {
        handler = (cred) => Promise.resolve(onCredential(cred)).catch(showError);
      },
    });
    // Если click_listener не сработал (старые браузеры) — последний показанный обработчик.
    handler = (cred) => Promise.resolve(onCredential(cred)).catch(showError);
  })().catch(() => {
    /* нет интернета — кнопку просто не показываем */
  });
  return slot;
}
