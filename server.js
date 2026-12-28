'use strict';

const { createServer } = require('node:http');
const { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } = require('node:crypto');
const { mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } = require('node:fs');
const { join, resolve } = require('node:path');

const dataDir = resolve(process.env.DATA_DIR || join(__dirname, 'data'));
const photosDir = join(dataDir, 'photos');
const stateFile = join(dataDir, 'lottery.json');
const adminCode = process.env.ADMIN_CODE || randomBytes(12).toString('base64url');
const adminHeader = Buffer.from(encodeURIComponent(adminCode));
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3000);
const maxPhoto = 3 * 1024 * 1024;
const maxGiftBody = Math.ceil(maxPhoto * 4 / 3) + 4096;
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/demo.webp', ['demo.webp', 'image/webp']],
  ['/holiday.webp', ['holiday.webp', 'image/webp']],
  ['/icon.png', ['icon.png', 'image/png']],
]);

mkdirSync(photosDir, { recursive: true, mode: 0o700 });
let state;
try {
  state = JSON.parse(readFileSync(stateFile, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  state = { gifts: [], entries: [], drawnAt: null, winners: {} };
}

function save(next) {
  const tempFile = `${stateFile}.tmp`;
  writeFileSync(tempFile, JSON.stringify(next), { mode: 0o600 });
  renameSync(tempFile, stateFile);
  state = next;
}

function photoFile(gift) {
  return join(photosDir, gift.photoId || gift.id);
}

function removePhoto(gift) {
  try {
    rmSync(photoFile(gift), { force: true });
  } catch (error) {
    console.error(error);
  }
}

function assert(condition, status, message) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

function send(res, status, type, body) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': type.startsWith('image/') ? 'public, max-age=3600' : 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' blob:; style-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
  });
  res.end(body);
}

function json(res, status, body) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(body));
}

async function body(req, limit = 8192) {
  assert(req.headers['content-type']?.split(';')[0] === 'application/json', 415, 'Ожидается JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  assert(size <= limit, 413, 'Файл слишком большой. Максимум 3 МБ.');
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    assert(false, 400, 'Не удалось прочитать данные.');
  }
  assert(data && typeof data === 'object' && !Array.isArray(data), 400, 'Не удалось прочитать данные.');
  return data;
}

function requireAdmin(req) {
  const received = Buffer.from(req.headers['x-admin-code'] || '');
  assert(received.length === adminHeader.length && timingSafeEqual(received, adminHeader), 401, 'Неверный код организатора.');
}

function clean(value, maxLength) {
  assert(typeof value === 'string', 400, 'Проверьте заполнение полей.');
  const normalized = value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  assert(normalized.length <= maxLength, 400, `Длина поля ограничена ${maxLength} символами.`);
  return normalized;
}

function snapshot(token) {
  const counts = new Map();
  for (const entry of state.entries) {
    for (const id of entry.giftIds) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const mine = state.entries.find((entry) => entry.token === token);
  return {
    gifts: state.gifts.map(({ id, title, description, photoId }) => {
      const winner = state.winners[id];
      return {
        id, title, description, photo: photoId ? `/photos/${id}?v=${photoId}` : `/photos/${id}`,
        count: counts.get(id) || 0,
        awarded: Boolean(winner), won: Boolean(winner && winner === mine?.name),
      };
    }),
    drawnAt: state.drawnAt,
    participantCount: state.entries.length,
    mine: mine ? { name: mine.name, giftIds: mine.giftIds } : null,
  };
}

function entryId(entry) {
  return createHash('sha256').update(`team-drop/entry/${entry.token}`).digest('hex');
}

function adminSnapshot(token) {
  const catalog = snapshot(token);
  return {
    ...catalog,
    gifts: catalog.gifts.map((gift) => ({ ...gift, winner: state.winners[gift.id] || null })),
    entries: state.entries.map((entry) => ({
      id: entryId(entry), name: entry.name, giftIds: entry.giftIds,
    })),
  };
}

function photoFrom(value) {
  const match = typeof value === 'string' && /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  assert(match, 400, 'Загрузите фотографию в формате JPG, PNG или WebP.');
  const [, format, encoded] = match;
  const bytes = Buffer.from(encoded, 'base64');
  assert(bytes.length <= maxPhoto, 413, 'Файл слишком большой. Максимум 3 МБ.');
  const signatures = {
    png: () => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
    jpeg: () => bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')),
    webp: () => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP',
  };
  assert(signatures[format](), 400, 'Не удалось прочитать фотографию.');
  return { bytes, type: `image/${format}` };
}

function shuffled(items) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function drawWinners(gifts, entries) {
  const candidates = new Map(gifts.map(({ id }) => [id, []]));
  for (const entry of entries) {
    for (const id of entry.giftIds) candidates.get(id).push(entry);
  }
  for (const [id, interested] of candidates) candidates.set(id, shuffled(interested));

  const assignment = new Map();
  function assign(giftId, seen) {
    for (const entry of candidates.get(giftId)) {
      if (seen.has(entry.token)) continue;
      seen.add(entry.token);
      const previous = assignment.get(entry.token);
      // Move an existing winner to another requested gift if it lets us award both.
      if (!previous || assign(previous.giftId, seen)) {
        assignment.set(entry.token, { giftId, name: entry.name });
        return true;
      }
    }
    return false;
  }

  for (const id of shuffled(candidates.keys())) assign(id, new Set());
  return Object.fromEntries([...assignment.values()].map(({ giftId, name }) => [giftId, name]));
}

async function route(req, res) {
  const path = new URL(req.url, 'http://localhost').pathname;
  const token = req.headers['x-participant-token'];

  if (req.method === 'GET') {
    const asset = assets.get(path);
    if (asset) return send(res, 200, asset[1], readFileSync(join(__dirname, 'public', asset[0])));
    if (path === '/api/lottery') return json(res, 200, snapshot(token));
    if (path.startsWith('/photos/')) {
      const gift = state.gifts.find(({ id }) => path === `/photos/${id}`);
      assert(gift, 404, 'Фотография не найдена.');
      return send(res, 200, gift.photoType, readFileSync(photoFile(gift)));
    }
  }

  if (req.method === 'PUT' && path === '/api/entry') {
    assert(typeof token === 'string' && /^[a-f0-9]{64}$/.test(token), 400, 'Не удалось определить участника.');
    const data = await body(req);
    assert(!state.drawnAt, 409, 'Розыгрыш уже завершён.');
    const name = clean(data.name, 80);
    assert(Array.isArray(data.giftIds), 400, 'Выберите подарки из каталога.');
    const giftIds = [...new Set(data.giftIds)];
    const currentIds = new Set(state.gifts.map(({ id }) => id));
    assert(giftIds.every((id) => currentIds.has(id)), 409, 'Каталог изменился. Обновите выбор.');
    const entries = state.entries.filter((entry) => entry.token !== token);
    if (giftIds.length) {
      assert(name.length >= 2, 400, 'Введите имя, по которому вас узнают коллеги.');
      const taken = entries.some((entry) => entry.name.toLowerCase() === name.toLowerCase());
      assert(!taken, 409, 'Это имя уже занято. Добавьте фамилию или уточните имя.');
      entries.push({ token, name, giftIds });
    }
    save({ ...state, entries });
    return json(res, 200, snapshot(token));
  }

  if (path.startsWith('/api/admin/')) requireAdmin(req);
  if (req.method === 'POST' && path === '/api/admin/check') return json(res, 200, { ok: true });
  if (req.method === 'GET' && path === '/api/admin/lottery') return json(res, 200, adminSnapshot(token));

  const entryRoute = req.method === 'DELETE' && /^\/api\/admin\/entries\/([^/]+)(?:\/gifts\/([^/]+))?$/.exec(path);
  if (entryRoute) {
    assert(!state.drawnAt, 409, 'Розыгрыш уже завершён.');
    const [, id, giftId] = entryRoute;
    const entry = state.entries.find((current) => entryId(current) === id);
    assert(entry, 404, 'Заявка не найдена.');
    assert(!giftId || entry.giftIds.includes(giftId), 404, 'На этот подарок заявки уже нет.');
    const giftIds = giftId ? entry.giftIds.filter((current) => current !== giftId) : [];
    const entries = giftIds.length
      ? state.entries.map((current) => current === entry ? { ...entry, giftIds } : current)
      : state.entries.filter((current) => current !== entry);
    save({ ...state, entries });
    return json(res, 200, adminSnapshot(token));
  }

  const giftPath = '/api/admin/gifts/';
  const addingGift = req.method === 'POST' && path === '/api/admin/gifts';
  const editingGift = req.method === 'PUT' && path.startsWith(giftPath);
  if (addingGift || editingGift) {
    const data = await body(req, maxGiftBody);
    assert(!state.drawnAt, 409, 'Розыгрыш уже завершён.');
    const existing = editingGift ? state.gifts.find(({ id }) => path === giftPath + id) : null;
    assert(!editingGift || existing, 404, 'Подарок не найден.');
    const title = clean(data.title, 80);
    const description = clean(data.description, 240);
    assert(title.length, 400, 'Введите название подарка.');
    const gift = { ...existing, id: existing?.id || randomUUID(), title, description };
    const photo = !existing || data.photo !== undefined ? photoFrom(data.photo) : null;
    if (photo) {
      gift.photoType = photo.type;
      // Keep the old image readable until the new reference is committed.
      if (existing) gift.photoId = randomUUID();
    }
    try {
      if (photo) writeFileSync(photoFile(gift), photo.bytes, { mode: 0o600 });
      const gifts = existing
        ? state.gifts.map((current) => current.id === gift.id ? gift : current)
        : [...state.gifts, gift];
      save({ ...state, gifts });
    } catch (error) {
      if (photo) removePhoto(gift);
      throw error;
    }
    if (existing && photo) removePhoto(existing);
    return json(res, existing ? 200 : 201, adminSnapshot(token));
  }

  if (req.method === 'DELETE' && path.startsWith(giftPath)) {
    const id = path.slice(giftPath.length);
    assert(!state.drawnAt, 409, 'Розыгрыш уже завершён.');
    const gift = state.gifts.find((current) => current.id === id);
    assert(gift, 404, 'Подарок не найден.');
    const entries = state.entries
      .map((entry) => ({ ...entry, giftIds: entry.giftIds.filter((giftId) => giftId !== id) }))
      .filter((entry) => entry.giftIds.length);
    save({ ...state, gifts: state.gifts.filter((current) => current.id !== id), entries });
    removePhoto(gift);
    return json(res, 200, adminSnapshot(token));
  }

  if (req.method === 'POST' && path === '/api/admin/draw') {
    assert(!state.drawnAt, 409, 'Розыгрыш уже завершён.');
    assert(state.entries.length, 409, 'Пока нет заявок на подарки.');
    const winners = drawWinners(state.gifts, state.entries);
    save({ ...state, winners, drawnAt: new Date().toISOString() });
    return json(res, 200, adminSnapshot(token));
  }

  json(res, 404, { error: 'Страница не найдена.' });
}

createServer((req, res) => {
  route(req, res).catch((error) => {
    if (!error.status) console.error(error);
    if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : 'Ошибка сервера. Попробуйте ещё раз.' });
  });
}).listen(port, host, () => {
  console.log(`Дроп запущен на http://${host}:${port}`);
  if (!process.env.ADMIN_CODE) console.log(`Код организатора: ${adminCode}`);
});
