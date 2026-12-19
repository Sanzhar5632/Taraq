// Резервные копии: раз в день копия базы в папку backups рядом с базой
// (например data/backups/app-2026-12-07.db). Хранятся последние config.backupsKeep копий.
// Фото (папка uploads) докопируются в backups/uploads — удалённые фото там остаются.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { nowLocal } from './util.js';

export function backupDir(dbFile) {
  return path.join(path.dirname(dbFile), 'backups');
}

/** Сделать копию за сегодня, если её ещё нет. Возвращает путь к новой копии или null. */
export function backupNow({ db, dbFile, uploadsDir, keep = config.backupsKeep, date = nowLocal().date }) {
  const dir = backupDir(dbFile);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(dbFile, path.extname(dbFile));
  const file = path.join(dir, `${base}-${date}.db`);
  let made = null;
  if (!fs.existsSync(file)) {
    // VACUUM INTO делает целую, согласованную копию даже во время работы приложения.
    const tmp = file + '.tmp';
    fs.rmSync(tmp, { force: true });
    db.raw.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    fs.renameSync(tmp, file);
    made = file;
  }

  // Фото: копируем те, которых ещё нет в копии.
  if (uploadsDir && fs.existsSync(uploadsDir)) {
    const dst = path.join(dir, 'uploads');
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(uploadsDir)) {
      const to = path.join(dst, name);
      if (!fs.existsSync(to)) fs.copyFileSync(path.join(uploadsDir, name), to);
    }
  }

  // Старые копии удаляем, оставляем последние keep.
  const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{4}-\\d{2}-\\d{2}\\.db$`);
  const all = fs.readdirSync(dir).filter((n) => re.test(n)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) fs.rmSync(path.join(dir, old), { force: true });
  return made;
}

/** Копия при запуске и затем проверка каждый час (новая копия появится после полуночи). */
export function scheduleBackups(app, dbFile) {
  const run = () => {
    try {
      const f = backupNow({ db: app.db, dbFile, uploadsDir: app.uploadsDir });
      if (f) console.log(`  Резервная копия: ${f}`);
    } catch (e) {
      console.error('  Не удалось сделать резервную копию:', e.message);
    }
  };
  run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
  return timer;
}
