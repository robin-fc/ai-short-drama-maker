import * as filesystem from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// Windows scanners/readers can briefly hold the destination during replacement.
// Retry the file operation, never the model call, and publish state only after
// an atomic rename succeeds. An original file is never removed as a fallback.
export async function atomicWriteJson(filename, value, { fs = filesystem, sleep = delay } = {}) {
  const temporary = `${filename}.${randomUUID()}.tmp`;
  const retry = async operation => {
    const pauses = [20, 50, 100, 200, 500];
    for (let attempt = 0; ; attempt++) {
      try { return await operation(); }
      catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= pauses.length) throw error;
        await sleep(pauses[attempt]);
      }
    }
  };
  try {
    await retry(() => fs.writeFile(temporary, JSON.stringify(value), { mode: 0o600 }));
    await retry(() => fs.rename(temporary, filename));
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}
