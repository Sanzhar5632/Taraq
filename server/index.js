// Запуск сервера: node server/index.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createApp } from './app.js';
import { config } from './config.js';
import { scheduleBackups } from './backup.js';

const app = createApp();
const { server } = app;

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\nПорт ${config.port} уже занят. Скорее всего, приложение уже запущено.`);
    console.error(`Откройте в браузере: http://localhost:${config.port}\n`);
  } else {
    console.error(e);
  }
  process.exit(1);
});

// Номер процесса в файле рядом с базой: по нему «Taraq — остановить.vbs» находит и останавливает приложение.
const pidFile = path.join(path.dirname(config.dbFile), 'server.pid');
function removePidFile() {
  try {
    if (fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) fs.rmSync(pidFile);
  } catch {
    /* файла нет — ничего не делаем */
  }
}
process.on('exit', removePidFile);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => process.exit(0));

server.listen(config.port, config.host, () => {
  fs.writeFileSync(pidFile, String(process.pid));
  const url = `http://localhost:${config.port}`;
  console.log('');
  console.log('  Приложение запущено!');
  console.log(`  На этом компьютере:  ${url}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  С телефона (та же Wi-Fi сеть):  http://${a.address}:${config.port}`);
    }
  }
  console.log(`  База данных: ${config.dbFile}`);
  console.log('');
  // Резервные копии базы (в демо-режиме отключены: BACKUPS=0).
  if (process.env.BACKUPS !== '0') scheduleBackups(app, config.dbFile);
  // Старые забытые входы удаляем при запуске и затем раз в сутки.
  const cleanup = () => {
    try {
      app.cleanupSessions();
    } catch (e) {
      console.error('  Не удалось почистить старые входы:', e.message);
    }
  };
  cleanup();
  setInterval(cleanup, 24 * 60 * 60 * 1000).unref();
  if (config.publicUrl) console.log(`  Адрес в интернете: ${config.publicUrl}`);
  console.log('');
  console.log('  Чтобы остановить — закройте это окно (или нажмите Ctrl+C) либо запустите «Taraq — остановить.vbs».');
  console.log('');
  if (process.env.OPEN_BROWSER === '1' && process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
});
