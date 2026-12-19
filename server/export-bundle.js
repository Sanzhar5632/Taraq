// Подготовка переноса на сервер: папка (и zip-архив) с кодом приложения, копией базы и фото.
//   node server/export-bundle.js [куда положить]
// По умолчанию — на Рабочий стол. Сама база при этом не меняется: делается её копия (VACUUM INTO),
// целая даже если приложение сейчас работает.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { nowLocal } from './util.js';

const outRoot = process.argv[2] ? path.resolve(process.argv[2]) : path.join(os.homedir(), 'Desktop');
// Имя латиницей: архив без проблем распакуется на сервере Linux.
const name = `Taraq-server-${nowLocal().date}`;
const out = path.join(outRoot, name);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// Код приложения.
for (const d of ['server', 'public', 'deploy']) fs.cpSync(path.join(config.root, d), path.join(out, d), { recursive: true });
for (const f of ['package.json', 'taraq.env.example', 'ИНТЕРНЕТ.md', 'README.md']) {
  const p = path.join(config.root, f);
  if (fs.existsSync(p)) fs.copyFileSync(p, path.join(out, f));
}

// База и фото.
const dataOut = path.join(out, 'data');
fs.mkdirSync(dataOut, { recursive: true });
let hasDb = false;
if (fs.existsSync(config.dbFile)) {
  const src = new DatabaseSync(config.dbFile, { readOnly: true });
  const dst = path.join(dataOut, 'app.db');
  src.exec(`VACUUM INTO '${dst.replace(/'/g, "''")}'`);
  src.close();
  hasDb = true;
}
const uploads = path.join(path.dirname(config.dbFile), 'uploads');
if (fs.existsSync(uploads)) fs.cpSync(uploads, path.join(dataOut, 'uploads'), { recursive: true });

// Zip-архив (в Windows 10/11 есть встроенная программа tar).
const zip = out + '.zip';
fs.rmSync(zip, { force: true });
const winTar = process.env.SystemRoot && path.join(process.env.SystemRoot, 'System32', 'tar.exe');
const tar = winTar && fs.existsSync(winTar) ? winTar : 'tar';
const r = spawnSync(tar, ['-a', '-c', '-f', zip, '-C', outRoot, name], { windowsHide: true });
const zipped = r.status === 0 && fs.existsSync(zip);

console.log(JSON.stringify({ folder: out, zip: zipped ? zip : null, database: hasDb }));
