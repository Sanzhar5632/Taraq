// Приветствие, вход, регистрация, первая настройка, аккаунт.
import { api } from '../api.js';
import { t, LANGS, getLang, setLang } from '../i18n.js';
import { h, field, busy, toast, modal, confirmDialog, Redirect, fmtPhone, normPhoneDigits, waLink } from '../ui.js';
import { state, go, homePath, afterLoginPath, loginWith, logout, render } from '../app.js';
import { icon } from '../icons.js';
import { googleButton } from '../google.js';
import { installCard } from '../pwa.js';

const phoneInput = (value = '') =>
  h('input', { type: 'tel', name: 'phone', autocomplete: 'tel', placeholder: '+7 7__ ___ __ __', value, required: true, inputmode: 'tel' });
const passInput = (autocomplete = 'current-password') =>
  h('input', { type: 'password', name: 'password', autocomplete, minlength: 6, required: true });

export function welcomePage() {
  if (state.me) throw new Redirect(homePath());
  return h('div', { class: 'welcome' },
    h('div', { class: 'hero' },
      h('div', { class: 'hero-logo' }, h('img', { src: '/icon.svg', alt: '' })),
      h('h1', null, t('app.name')),
      h('p', { class: 'muted' }, t('welcome.subtitle')),
    ),
    h('p', { class: 'center' }, h('b', null, t('welcome.who'))),
    h('div', { class: 'stack' },
      h('a', { class: 'choice', href: '#/masters' },
        h('span', { class: 'choice-icon' }, icon('user')),
        h('span', null, h('b', null, t('welcome.client')), h('small', null, t('welcome.client_hint'))),
      ),
      h('a', { class: 'choice', href: '#/register?role=provider' },
        h('span', { class: 'choice-icon' }, icon('scissors')),
        h('span', null, h('b', null, t('welcome.provider')), h('small', null, t('welcome.provider_hint'))),
      ),
    ),
    h('div', { class: 'welcome-foot center' },
      h('p', { class: 'muted', style: { marginBottom: '8px' } }, t('welcome.have_account')),
      h('a', { class: 'btn block', href: '#/login' }, t('auth.login')),
    ),
  );
}

export function loginPage() {
  if (state.me) throw new Redirect(homePath());
  const phone = phoneInput();
  const pass = passInput();
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, t('auth.login'));
  const form = h('form', { class: 'form' },
    field(t('auth.phone'), phone),
    field(t('auth.password'), pass),
    btn,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(btn, async () => {
      const r = await api.post('/api/login', { phone: phone.value, password: pass.value });
      await loginWith(r.token);
      go(afterLoginPath());
    });
  });
  return h('div', null,
    h('div', { class: 'card' },
      h('h1', null, t('auth.login_title')),
      form,
      googleButton((cred) => googleLogin(cred), { text: 'signin_with', before: orLine() }),
    ),
    h('div', { class: 'card center' },
      h('p', null, t('auth.no_account')),
      h('div', { class: 'btn-row', style: { justifyContent: 'center' } },
        h('a', { class: 'btn small', href: '#/register?role=client' }, icon('user'), ' ', t('auth.register_client')),
        h('a', { class: 'btn small', href: '#/register?role=provider' }, icon('scissors'), ' ', t('auth.register_provider')),
      ),
    ),
    h('p', { class: 'center' },
      h('a', { href: '#/login', onclick: (e) => { e.preventDefault(); forgotDialog(phone.value); } }, t('auth.forgot_link')),
    ),
  );
}

const orLine = () => h('div', { class: 'or-line' }, h('span', null, t('auth.or')));

/** Вход через Google: знакомый аккаунт — сразу внутрь, новый — дописать телефон. */
async function googleLogin(credential, { provider = false } = {}) {
  const r = await api.post('/api/auth/google', { credential });
  if (r.token) {
    await loginWith(r.token);
    go(afterLoginPath());
    return;
  }
  sessionStorage.setItem('google_signup', JSON.stringify({ ticket: r.ticket, name: r.name, email: r.email, provider }));
  go('/google-signup');
}

/** «Забыли пароль?» — написать суперадмину в WhatsApp, он выдаст временный пароль. */
async function forgotDialog(typedPhone) {
  let wa = '';
  try {
    wa = (await api.get('/api/support')).whatsapp;
  } catch {
    /* нет связи — покажем общий текст */
  }
  const digits = normPhoneDigits(typedPhone);
  const close = modal(
    h('div', null,
      h('p', { class: 'modal-text' }, t('forgot.title')),
      wa
        ? [
            h('p', null, t('forgot.text')),
            h('div', { class: 'stack' },
              h('a', {
                class: 'btn wa', href: waLink(wa, t('forgot.wa_text', { phone: digits ? fmtPhone(digits) : '' })),
                target: '_blank', rel: 'noopener', onclick: () => close(),
              }, icon('chat'), ' ', t('forgot.write_admin')),
              h('button', { class: 'btn ghost', onclick: () => close() }, t('common.close')),
            ),
          ]
        : [h('p', null, t('auth.forgot')), h('button', { class: 'btn block', onclick: () => close() }, t('common.close'))],
    ),
  );
}

export function registerPage(params, query) {
  if (state.me) throw new Redirect(homePath());
  const isProvider = query.role === 'provider';
  let kind = isProvider ? 'master' : 'client';

  const name = h('input', { name: 'name', autocomplete: 'name', required: true, maxlength: 80 });
  const nameLabel = h('label', null, t(isProvider ? 'reg.master_name' : 'reg.your_name'));
  const phone = phoneInput();
  const pass = passInput('new-password');
  const pass2 = passInput('new-password');
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, isProvider ? t('reg.send_request') : t('reg.create'));

  const cards = h('div', { class: 'choice-cards' });
  const drawCards = () => {
    cards.replaceChildren(
      ...[
        ['master', icon('scissors'), t('reg.kind_master'), t('reg.kind_master_hint')],
        ['salon', icon('home'), t('reg.kind_salon'), t('reg.kind_salon_hint')],
      ].map(([k, ico, title, hint]) =>
        h('button', {
          type: 'button',
          class: 'choice-card' + (kind === k ? ' on' : ''),
          onclick: () => {
            kind = k;
            nameLabel.textContent = t(k === 'salon' ? 'reg.salon_name' : 'reg.master_name');
            drawCards();
          },
        }, h('span', { class: 'big' }, ico), h('b', null, title), h('small', { class: 'muted' }, hint)),
      ),
    );
  };
  if (isProvider) drawCards();

  const form = h('form', { class: 'form' },
    isProvider && h('div', { class: 'field' }, h('span', { class: 'label' }, t('reg.who_are_you')), cards),
    h('div', { class: 'field' }, nameLabel, name),
    field(t('auth.phone'), phone, isProvider ? t('reg.phone_help_provider') : null),
    field(t('auth.password'), pass, t('reg.password_help')),
    field(t('reg.password2'), pass2),
    btn,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (pass.value !== pass2.value) return toast(t('reg.passwords_differ'), 'error');
    busy(btn, async () => {
      const r = await api.post('/api/register', { role: kind, name: name.value, phone: phone.value, password: pass.value });
      await loginWith(r.token);
      go(isProvider ? '/panel' : afterLoginPath());
    });
  });

  return h('div', null,
    h('div', { class: 'card' },
      h('h1', null, t(isProvider ? 'reg.title_provider' : 'reg.title_client')),
      isProvider && h('div', { class: 'hint' }, t('reg.provider_note')),
      form,
      googleButton((cred) => googleLogin(cred, { provider: isProvider }), { text: 'signup_with', before: orLine() }),
    ),
    h('p', { class: 'center' }, t('welcome.have_account'), ' ', h('a', { href: '#/login' }, t('auth.login'))),
    isProvider
      ? h('p', { class: 'center small' }, h('a', { href: '#/register?role=client' }, t('reg.switch_to_client')))
      : h('p', { class: 'center small' }, h('a', { href: '#/register?role=provider' }, t('reg.switch_to_provider'))),
  );
}

/** После первого входа через Google: имя, телефон и кто вы (клиент, мастер, салон). */
export function googleSignupPage() {
  if (state.me) throw new Redirect(homePath());
  let g;
  try {
    g = JSON.parse(sessionStorage.getItem('google_signup') || 'null');
  } catch {
    g = null;
  }
  if (!g?.ticket) throw new Redirect('/login');
  let kind = g.provider ? 'master' : 'client';

  const nameLabel = h('label', null, t('reg.your_name'));
  const name = h('input', { name: 'name', autocomplete: 'name', required: true, maxlength: 80, value: g.name || '' });
  const phone = phoneInput();
  const note = h('div', { class: 'hint', hidden: kind === 'client' }, t('gsign.provider_note'));
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, t('gsign.create'));
  const cards = h('div', { class: 'choice-cards three' });
  const drawCards = () => {
    nameLabel.textContent = t(kind === 'salon' ? 'reg.salon_name' : kind === 'master' ? 'reg.master_name' : 'reg.your_name');
    note.hidden = kind === 'client';
    cards.replaceChildren(
      ...[
        ['client', 'user', t('gsign.kind_client'), t('gsign.kind_client_hint')],
        ['master', 'scissors', t('reg.kind_master'), t('reg.kind_master_hint')],
        ['salon', 'home', t('reg.kind_salon'), t('reg.kind_salon_hint')],
      ].map(([k, ico, title, hint]) =>
        h('button', {
          type: 'button',
          class: 'choice-card' + (kind === k ? ' on' : ''),
          onclick: () => {
            kind = k;
            drawCards();
          },
        }, h('span', { class: 'big' }, icon(ico)), h('b', null, title), h('small', { class: 'muted' }, hint)),
      ),
    );
  };
  drawCards();

  const form = h('form', { class: 'form' },
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('gsign.who')), cards),
    note,
    h('div', { class: 'field' }, nameLabel, name),
    field(t('auth.phone'), phone, kind === 'client' ? null : t('reg.phone_help_provider')),
    btn,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(btn, async () => {
      try {
        const r = await api.post('/api/auth/google/register', { ticket: g.ticket, role: kind, name: name.value, phone: phone.value });
        sessionStorage.removeItem('google_signup');
        await loginWith(r.token);
        go(kind === 'client' ? afterLoginPath() : '/panel');
      } catch (err) {
        if (err.code === 'google_ticket_expired') {
          sessionStorage.removeItem('google_signup');
          go('/login');
        }
        throw err;
      }
    });
  });

  return h('div', { class: 'card' },
    h('h1', null, t('gsign.title')),
    h('p', { class: 'muted' }, t('gsign.text')),
    g.email && h('p', null, h('span', { class: 'badge info' }, g.email)),
    form,
  );
}

export function setupPage() {
  if (!state.setupNeeded) throw new Redirect('/');
  const name = h('input', { required: true, maxlength: 80, autocomplete: 'name' });
  const phone = phoneInput();
  const pass = passInput('new-password');
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, t('setup.create'));
  const form = h('form', { class: 'form' },
    field(t('reg.your_name'), name),
    field(t('auth.phone'), phone),
    field(t('auth.password'), pass, t('reg.password_help')),
    btn,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(btn, async () => {
      const r = await api.post('/api/setup', { name: name.value, phone: phone.value, password: pass.value });
      state.setupNeeded = false;
      await loginWith(r.token);
      go('/admin');
    });
  });
  return h('div', { class: 'card' },
    h('h1', null, icon('shield'), ' ', t('setup.title')),
    h('p', { class: 'muted' }, t('setup.text')),
    form,
  );
}

export function accountPage() {
  if (!state.me) {
    sessionStorage.setItem('after_login', '/account');
    throw new Redirect('/login');
  }
  const u = state.me.user;

  const nameIn = h('input', { value: u.name, maxlength: 80, required: true });
  const nameBtn = h('button', { class: 'btn primary', type: 'submit' }, t('common.save'));
  const nameForm = h('form', { class: 'form' }, field(t('account.name'), nameIn), h('div', null, nameBtn));
  nameForm.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(nameBtn, async () => {
      state.me = await api.post('/api/me/name', { name: nameIn.value });
      toast(t('common.saved'));
    });
  });

  // После сброса пароля админом: сначала нужно придумать свой пароль, старый не спрашиваем.
  const mustChange = !!u.must_change_password;
  // Вошёл через Google и пароля ещё нет: старый пароль не спрашиваем.
  const noPassword = !mustChange && !u.has_password;
  const askRepeat = mustChange || noPassword;
  const oldIn = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const newIn = h('input', { type: 'password', autocomplete: 'new-password', minlength: 6, required: true });
  const new2In = h('input', { type: 'password', autocomplete: 'new-password', minlength: 6, required: true });
  const pwBtn = h('button', { class: 'btn primary', type: 'submit' }, t('account.change_password'));
  const pwForm = h('form', { class: 'form' },
    !mustChange && !noPassword && field(t('account.old_password'), oldIn),
    field(t('account.new_password'), newIn, t('reg.password_help')),
    askRepeat && field(t('reg.password2'), new2In),
    h('div', null, pwBtn),
  );
  pwForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (askRepeat && newIn.value !== new2In.value) return toast(t('reg.passwords_differ'), 'error');
    busy(pwBtn, async () => {
      await api.post('/api/me/password', { old: oldIn.value, new: newIn.value });
      oldIn.value = newIn.value = new2In.value = '';
      toast(t('account.password_changed'));
      if (mustChange) {
        state.me = await api.get('/api/me');
        go(homePath());
      } else if (noPassword) {
        state.me = await api.get('/api/me');
        render();
      }
    });
  });

  if (mustChange) {
    return h('div', null,
      h('div', { class: 'card' },
        h('h1', null, icon('key'), ' ', t('account.must_change_title')),
        h('div', { class: 'hint' }, t('account.must_change_text')),
        pwForm,
      ),
      h('button', { class: 'btn danger block', onclick: () => logout() }, t('account.logout')),
    );
  }

  return h('div', null,
    h('div', { class: 'card' },
      h('h1', null, u.name),
      h('div', { class: 'muted' }, fmtPhone(u.phone)),
      h('div', { class: 'row', style: { marginTop: '8px' } },
        h('span', { class: 'badge info' }, t('role.' + u.role)),
        u.status !== 'active' && h('span', { class: 'badge warn' }, t('ustatus.' + u.status)),
      ),
    ),
    h('div', { class: 'card' }, nameForm),
    h('div', { class: 'card' },
      h('h2', null, t(noPassword ? 'account.set_password_title' : 'account.password_title')),
      noPassword && h('div', { class: 'hint' }, t('account.no_password_text')),
      pwForm,
    ),
    googleCard(u),
    u.role === 'client' &&
      h('a', { class: 'cta-card', href: '#/masters?fav=1' },
        h('span', { class: 'c-ico' }, icon('heart')),
        h('span', null, h('b', null, t('home.favorites')), h('small', null, t('fav.add'))),
        h('span', { class: 'go' }, '›'),
      ),
    installCard(),
    h('div', { class: 'card' },
      h('h2', null, t('account.language')),
      h('div', { class: 'btn-row' },
        LANGS.map((l) =>
          h('button', { class: 'btn small' + (l.code === getLang() ? ' primary' : ''), onclick: () => { setLang(l.code); render(); } }, l.name),
        ),
      ),
    ),
    h('button', { class: 'btn danger block', onclick: () => logout() }, t('account.logout')),
  );
}

/** Профиль: подключить или отключить вход через Google. */
function googleCard(u) {
  if (u.google) {
    const off = h('button', { class: 'btn small' }, t('account.google_unlink'));
    off.addEventListener('click', async () => {
      if (!(await confirmDialog(t('account.google_unlink_confirm'), { okText: t('account.google_unlink') }))) return;
      busy(off, async () => {
        state.me = await api.del('/api/me/google');
        toast(t('common.done'));
        render();
      });
    });
    return h('div', { class: 'card' },
      h('h2', null, t('account.google_title')),
      h('p', null, icon('checkCircle', 'ok'), ' ', t('account.google_linked'), u.email && h('span', { class: 'muted' }, ' · ' + u.email)),
      h('div', { class: 'btn-row' }, off),
    );
  }
  // Карточку показываем, только когда кнопка Google готова (вход включён и адрес подходит).
  const card = h('div', { class: 'card', hidden: true },
    h('h2', null, t('account.google_title')),
    h('p', { class: 'muted' }, t('account.google_text')),
  );
  card.append(googleButton(async (credential) => {
    state.me = await api.post('/api/me/google', { credential });
    toast(t('account.google_linked_ok'));
    render();
  }, { onReady: () => (card.hidden = false) }));
  return card;
}
