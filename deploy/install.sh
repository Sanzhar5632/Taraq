#!/usr/bin/env bash
# Установка или обновление Taraq на сервере Ubuntu 24.04.
#
#   sudo bash deploy/install.sh taraq.kz
#
# Запускать из распакованной папки «Taraq-server-...» (её делает «Подготовить перенос на сервер.vbs»).
# Первый раз: ставит Python и Django, Caddy (HTTPS), создаёт пользователя taraq, копирует приложение и базу,
#             включает автозапуск и брандмауэр.
# Повторно (обновление): заменяет только код. База и фото на сервере НЕ трогаются.
set -euo pipefail

DOMAIN="${1:-}"
if [[ -z "$DOMAIN" ]]; then
  echo "Укажите домен, например:  sudo bash deploy/install.sh taraq.kz" >&2
  exit 1
fi
if [[ $EUID -ne 0 ]]; then
  echo "Нужно запускать через sudo." >&2
  exit 1
fi

SRC="$(cd "$(dirname "$0")/.." && pwd)"
APP=/opt/taraq
echo "== Taraq: установка для $DOMAIN из $SRC"

# ---------- 1. Python (нужна версия 3.12 или новее — для Django 6) ----------
apt-get update
apt-get install -y python3 python3-venv curl
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 12) else 1)' || {
  echo "Нужен Python 3.12 или новее (есть в Ubuntu 24.04)." >&2
  exit 1
}

# ---------- 2. Caddy (получает сертификат HTTPS сам) ----------
if ! command -v caddy >/dev/null; then
  echo "== Ставлю Caddy"
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update
  apt-get install -y caddy
fi

# ---------- 3. Пользователь и папка приложения ----------
id taraq >/dev/null 2>&1 || useradd --system --home "$APP" --shell /usr/sbin/nologin taraq
mkdir -p "$APP/data"

# Код: заменяем целиком (booking, taraq, public, deploy и файлы рядом). Папку data не трогаем.
rm -rf "${APP:?}/server" "${APP:?}/package.json"  # остатки старой версии на Node.js, если были
for d in booking taraq public deploy; do
  rm -rf "${APP:?}/$d"
  cp -r "$SRC/$d" "$APP/$d"
done
cp "$SRC/manage.py" "$SRC/requirements.txt" "$APP/"
[[ -f "$SRC/taraq.env.example" ]] && cp "$SRC/taraq.env.example" "$APP/"

# База и фото: только при первой установке (если на сервере базы ещё нет).
if [[ ! -f "$APP/data/taraq.db" && -f "$SRC/data/taraq.db" ]]; then
  echo "== Переношу базу и фото с компьютера"
  cp "$SRC/data/taraq.db" "$APP/data/taraq.db"
  if [[ -d "$SRC/data/uploads" ]]; then cp -r "$SRC/data/uploads" "$APP/data/"; fi
fi

# Настройки: создаём один раз, дальше не перезаписываем (их можно менять руками).
if [[ ! -f "$APP/taraq.env" ]]; then
  sed -e "s#^PUBLIC_URL=.*#PUBLIC_URL=https://$DOMAIN#" "$APP/taraq.env.example" > "$APP/taraq.env"
fi
chown -R taraq:taraq "$APP"
chmod 600 "$APP/taraq.env"

# Django и gunicorn — в отдельной папке venv, системный Python не трогаем.
echo "== Ставлю Django"
[[ -x "$APP/venv/bin/python" ]] || sudo -u taraq python3 -m venv "$APP/venv"
sudo -u taraq "$APP/venv/bin/pip" install --quiet --upgrade pip
sudo -u taraq "$APP/venv/bin/pip" install --quiet -r "$APP/requirements.txt" gunicorn
# Новые таблицы и столбцы после обновления.
(cd "$APP" && sudo -u taraq "$APP/venv/bin/python" manage.py migrate --noinput)

# ---------- 4. Автозапуск ----------
cp "$APP/deploy/taraq.service" /etc/systemd/system/taraq.service
systemctl daemon-reload
systemctl enable taraq >/dev/null
systemctl restart taraq

# ---------- 5. Caddy: домен → приложение ----------
sed -e "s#taraq\.kz, www\.taraq\.kz#$DOMAIN, www.$DOMAIN#" "$APP/deploy/Caddyfile" > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl enable caddy >/dev/null
systemctl reload caddy || systemctl restart caddy

# ---------- 6. Брандмауэр: только SSH и сайт ----------
if command -v ufw >/dev/null; then
  ufw allow OpenSSH >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw --force enable >/dev/null
fi

# ---------- 7. Проверка ----------
sleep 2
if curl -fsS http://127.0.0.1:3000/api/health >/dev/null; then
  echo
  echo "== Готово! Сайт: https://$DOMAIN"
  echo "   (Первый раз сертификат HTTPS может получаться 1–2 минуты.)"
  echo "   Журнал приложения:  journalctl -u taraq -f"
else
  echo "Приложение не ответило. Посмотрите журнал:  journalctl -u taraq -n 50" >&2
  exit 1
fi
