// Настройки приложения. Здесь можно менять правила работы.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Настройки для сервера в интернете можно записать в файл taraq.env (образец: taraq.env.example).
// В тестах файл не читается, чтобы они всегда шли одинаково.
const envFile = path.join(root, 'taraq.env');
if (!process.env.NODE_TEST_CONTEXT && fs.existsSync(envFile)) process.loadEnvFile(envFile);

export const config = {
  root,
  publicDir: path.join(root, 'public'),
  port: Number(process.env.PORT) || 3000,
  // На каком адресе слушать. 0.0.0.0 — доступно с телефонов в Wi-Fi. На сервере за Caddy: 127.0.0.1.
  host: process.env.HOST || '0.0.0.0',
  // 1 = приложение стоит за Caddy/nginx: настоящий адрес посетителя берём из X-Forwarded-For.
  trustProxy: process.env.TRUST_PROXY === '1',
  // Через сколько дней без входа сессия на устройстве закрывается (нужно войти снова).
  sessionDays: Number(process.env.SESSION_DAYS) || 60,
  // Файл базы данных. Для демо-режима подставляется другой файл (см. demo.bat).
  dbFile: process.env.DB_FILE ? path.resolve(root, process.env.DB_FILE) : path.join(root, 'data', 'app.db'),

  // Часовой пояс Шымкента: UTC+5 (в минутах). Не зависит от времени на компьютере.
  tzOffsetMin: 300,
  // Шаг сетки времени для записи (минуты): 10:00, 10:30, 11:00 ...
  slotStep: 15,
  // На сколько дней вперёд можно записаться.
  bookingDaysAhead: 30,
  // Сколько активных (будущих) записей может быть у одного клиента одновременно.
  maxActiveBookings: 3,
  // За сколько минут до начала клиент ещё может сам отменить запись (0 = до самого начала).
  cancelMinBefore: 0,
  // Сколько фото работ может загрузить один мастер.
  galleryMax: 12,
  // Сколько ежедневных резервных копий базы хранить (папка data/backups).
  backupsKeep: 14,
  // Адрес приложения в интернете (например https://taraq.kz), когда оно будет размещено.
  // Пока пусто — в приглашениях используется адрес в Wi-Fi сети этого компьютера.
  publicUrl: process.env.PUBLIC_URL || '',
};
