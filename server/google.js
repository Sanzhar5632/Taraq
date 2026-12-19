// Вход через Google: проверка «пропуска» (ID token), который выдаёт кнопка Google в браузере.
// Проверку делает сам Google (адрес tokeninfo), поэтому компьютеру с приложением нужен интернет.
import { HttpError } from './util.js';

const ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

/** Возвращает { sub, email, name } или бросает ошибку. */
export async function verifyGoogleToken(credential, clientId) {
  const tok = String(credential || '');
  if (!tok || tok.length > 4096) throw new HttpError(401, 'google_bad_token');
  let res;
  try {
    res = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(tok), {
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new HttpError(502, 'google_unreachable');
  }
  if (!res.ok) throw new HttpError(401, 'google_bad_token');
  const p = await res.json().catch(() => ({}));
  const exp = Number(p.exp) * 1000;
  if (p.aud !== clientId || !ISSUERS.has(p.iss) || !(exp > Date.now()) || !p.sub) {
    throw new HttpError(401, 'google_bad_token');
  }
  const verified = p.email_verified === true || p.email_verified === 'true';
  return { sub: String(p.sub), email: verified ? String(p.email || '') : '', name: String(p.name || '') };
}

/** Похоже ли на Client ID из Google Cloud. */
export const isGoogleClientId = (s) => /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(s);
