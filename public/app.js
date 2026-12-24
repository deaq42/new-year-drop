'use strict';

const $ = (id) => document.getElementById(id);
const plural = new Intl.PluralRules('ru');
const introCopy = $('hero-copy').textContent;
const demoGifts = [
  { title: 'Термокружка', description: 'Для кофе между созвонами.' },
  { title: 'Механическая клавиатура', description: 'Чтобы закрывать задачи с характерным щелчком.' },
  { title: 'Бейсболка', description: 'Тёмно-синяя, с вышивкой и регулировкой размера.' },
];

const participantKey = 'team-drop-participant';
let token = localStorage.getItem(participantKey);
if (!/^[a-f0-9]{64}$/.test(token || '')) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  localStorage.setItem(participantKey, token);
}

let lottery;
let picks = new Set();
let dirty = false;
let adminCode = '';
let refreshRunning = false;
let mutationCount = 0;
let revision = 0;
let toastTimer;

function amount(count, forms) {
  return `${count} ${forms[plural.select(count)]}`;
}

const giftsAmount = (count) => amount(count, { one: 'подарок', few: 'подарка', many: 'подарков' });
const entriesAmount = (count) => amount(count, { one: 'заявка', few: 'заявки', many: 'заявок' });

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function message(id, text = '') {
  $(id).textContent = text;
  $(id).hidden = !text;
}

function toast(text) {
  clearTimeout(toastTimer);
  message('toast', text);
  toastTimer = setTimeout(() => message('toast'), 3500);
}

async function api(path, { method = 'GET', data, code } = {}) {
  const headers = { 'X-Participant-Token': token };
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  if (code) headers['X-Admin-Code'] = encodeURIComponent(code);
  const response = await fetch(path, { method, headers, body: JSON.stringify(data) });
  const payload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error), { status: response.status });
  return payload;
}

function setChoice(card, button, selected) {
  card.classList.toggle('is-selected', selected);
  button.setAttribute('aria-pressed', String(selected));
  button.textContent = selected ? '✓ Выбрано' : '+ Выбрать';
}

function giftCard(gift, demoIndex) {
  const demo = demoIndex !== undefined;
  const card = element('article', 'gift');
  const photo = element('div', demo ? `gift-photo demo-${demoIndex}` : 'gift-photo');
  const image = element('img');
  image.src = demo ? '/demo.webp' : gift.photo;
  image.alt = demo ? '' : gift.title;
  photo.append(image);

  const body = element('div', 'gift-body');
  body.append(element('h3', '', gift.title));
  body.append(element('p', 'gift-description', gift.description));
  card.append(photo, body);
  if (demo) return card;

  const footer = element('div', 'gift-footer');
  if (lottery.drawnAt) {
    footer.append(element('span', gift.winner ? 'winner' : '', gift.winner ? `Победитель — ${gift.winner}` : 'Подарок остался без победителя'));
  } else {
    const choose = element('button', 'button button-outline');
    choose.type = 'button';
    choose.dataset.giftId = gift.id;
    choose.setAttribute('aria-label', `Выбрать подарок «${gift.title}»`);
    setChoice(card, choose, picks.has(gift.id));
    choose.addEventListener('click', () => {
      if (picks.has(gift.id)) picks.delete(gift.id);
      else picks.add(gift.id);
      const saved = lottery.mine?.giftIds || [];
      dirty = picks.size !== saved.length || saved.some((id) => !picks.has(id));
      setChoice(card, choose, picks.has(gift.id));
      renderSelection();
    });
    footer.append(element('span', '', entriesAmount(gift.count)), choose);
  }
  body.append(footer);
  return card;
}

function renderSelection() {
  $('selection').hidden = Boolean(lottery.drawnAt) || (!picks.size && !lottery.mine);
  $('selection-title').textContent = picks.size ? `Выбрано — ${giftsAmount(picks.size)}` : 'Выбор очищен';
  $('selection-hint').textContent = dirty ? 'Сохраните изменения, чтобы обновить заявку.' : 'Заявка сохранена.';
  $('open-entry').textContent = !picks.size ? 'Отозвать заявку' : dirty ? 'Сохранить заявку ↗' : 'Изменить заявку ↗';
}

function renderCatalog() {
  const grid = $('gift-grid');
  const focusedGift = document.activeElement?.dataset.giftId;
  const demo = lottery.gifts.length === 0;
  const closed = Boolean(lottery.drawnAt);
  $('demo-tag').hidden = !demo;
  $('phase').hidden = false;
  $('phase-text').textContent = demo ? 'Подготовка розыгрыша' : closed ? 'Розыгрыш завершён' : 'Приём заявок открыт';
  $('hero-copy').textContent = closed
    ? 'Список победителей уже в проде. Ищите своё имя под фотографиями подарков.'
    : introCopy;
  $('hero-link').firstChild.textContent = closed ? 'К результатам ' : 'К каталогу ';
  $('catalog-title').textContent = closed ? 'Результаты розыгрыша' : 'Каталог подарков';
  $('catalog-caption').textContent = demo
    ? 'Примеры подарков. Каталог откроется, когда организатор добавит фотографии.'
    : `${giftsAmount(lottery.gifts.length)} · ${entriesAmount(lottery.participantCount)}`;

  grid.replaceChildren(...(demo ? demoGifts.map(giftCard) : lottery.gifts.map((gift) => giftCard(gift))));
  grid.setAttribute('aria-busy', 'false');
  if (focusedGift && !closed) {
    grid.querySelector(`[data-gift-id="${focusedGift}"]`)?.focus({ preventScroll: true });
  }
  renderSelection();
}

function renderAdmin() {
  $('login-form').hidden = Boolean(adminCode);
  $('admin-panel').hidden = !adminCode;
  if (!adminCode) return;

  const closed = Boolean(lottery?.drawnAt);
  const count = lottery?.participantCount || 0;
  $('gift-form').hidden = closed;
  $('draw-button').hidden = closed || !$('draw-confirm').hidden;
  $('draw-button').disabled = count === 0;
  $('draw-copy').textContent = closed ? 'Победители опубликованы в каталоге.' : `${entriesAmount(count)}. После жеребьёвки заявки закроются.`;
  if (closed) $('draw-confirm').hidden = true;

  const rows = [];
  for (const gift of lottery?.gifts || []) {
    const row = element('div', 'manage-row');
    row.append(element('span', '', gift.title));
    if (!closed && gift.count === 0) {
      const remove = element('button', 'button button-outline', 'Удалить');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Удалить подарок «${gift.title}»`);
      remove.addEventListener('click', () => {
        if (!window.confirm(`Удалить подарок «${gift.title}»?`)) return;
        adminAction(remove, async () => {
          applyState(await api(`/api/admin/gifts/${gift.id}`, { method: 'DELETE', code: adminCode }));
          message('admin-status', 'Подарок удалён.');
        });
      });
      row.append(remove);
    }
    rows.push(row);
  }
  $('manage-gifts').replaceChildren(...rows);
}

function applyState(data) {
  const changed = JSON.stringify(lottery) !== JSON.stringify(data);
  lottery = data;
  if (!dirty || data.drawnAt) {
    picks = new Set(data.mine?.giftIds || []);
    dirty = false;
  } else {
    const ids = new Set(data.gifts.map((gift) => gift.id));
    picks = new Set([...picks].filter((id) => ids.has(id)));
    const saved = data.mine?.giftIds || [];
    dirty = picks.size !== saved.length || saved.some((id) => !picks.has(id));
  }
  if (changed) {
    renderCatalog();
    renderAdmin();
  }
}

async function refresh() {
  if (refreshRunning || mutationCount) return;
  refreshRunning = true;
  const startedAt = revision;
  try {
    const data = await api('/api/lottery');
    if (startedAt === revision) applyState(data);
  } catch {
    if (!lottery) {
      const retry = element('button', 'button button-outline', 'Повторить');
      retry.type = 'button';
      retry.addEventListener('click', refresh);
      const notice = element('div', 'catalog-error');
      notice.append(element('p', 'dialog-copy', 'Не удалось загрузить каталог.'), retry);
      $('gift-grid').replaceChildren(notice);
      $('gift-grid').setAttribute('aria-busy', 'false');
    }
  } finally {
    refreshRunning = false;
  }
}

async function withButton(button, errorId, action) {
  if (button.disabled || mutationCount) return;
  button.disabled = true;
  mutationCount++;
  revision++;
  message(errorId);
  try {
    await action();
  } catch (error) {
    if (error.status === 401 && adminCode) {
      adminCode = '';
      renderAdmin();
    }
    message(errorId, error.status ? error.message : 'Не удалось выполнить действие. Попробуйте ещё раз.');
    $(errorId).scrollIntoView({ block: 'nearest' });
  } finally {
    button.disabled = false;
    mutationCount--;
  }
}

function adminAction(button, action) {
  message('admin-status');
  return withButton(button, 'admin-error', action);
}

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}

$('open-entry').addEventListener('click', () => {
  const withdraw = picks.size === 0;
  message('entry-error');
  $('entry-title').textContent = withdraw ? 'Отозвать заявку?' : 'Ваша заявка';
  $('entry-copy').textContent = withdraw ? 'После отзыва вы сможете подать новую заявку до жеребьёвки.' : `Выбрано — ${giftsAmount(picks.size)}.`;
  $('entry-name-label').hidden = withdraw;
  $('entry-name').required = !withdraw;
  $('entry-name').value = lottery.mine?.name || '';
  $('save-entry').textContent = withdraw ? 'Отозвать заявку' : 'Сохранить заявку';
  $('entry-dialog').showModal();
});

$('entry-form').addEventListener('submit', (event) => {
  event.preventDefault();
  withButton($('save-entry'), 'entry-error', async () => {
    const result = await api('/api/entry', {
      method: 'PUT',
      data: { name: $('entry-name').value, giftIds: [...picks] },
    });
    dirty = false;
    applyState(result);
    renderSelection();
    $('entry-dialog').close();
    toast(result.mine ? 'Заявка сохранена.' : 'Заявка отозвана.');
  });
});

$('open-admin').addEventListener('click', () => {
  message('admin-error');
  message('admin-status');
  $('draw-confirm').hidden = true;
  renderAdmin();
  $('admin-dialog').showModal();
  refresh();
});

$('login-form').addEventListener('submit', (event) => {
  event.preventDefault();
  adminAction(event.submitter, async () => {
    const code = $('admin-code').value;
    await api('/api/admin/check', { method: 'POST', code });
    adminCode = code;
    $('login-form').reset();
    renderAdmin();
    if (!lottery?.drawnAt) $('gift-form').elements.title.focus();
  });
});

function readPhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(Object.assign(new Error('Не удалось прочитать фотографию.'), { status: 400 }));
    reader.readAsDataURL(file);
  });
}

$('gift-form').addEventListener('submit', (event) => {
  event.preventDefault();
  adminAction(event.submitter, async () => {
    const form = event.target;
    const data = new FormData(form);
    const file = data.get('photo');
    if (file.size > 3 * 1024 * 1024) {
      throw Object.assign(new Error('Файл слишком большой. Максимум 3 МБ.'), { status: 413 });
    }
    const photo = await readPhoto(file);
    applyState(await api('/api/admin/gifts', {
      method: 'POST',
      code: adminCode,
      data: { title: data.get('title'), description: data.get('description'), photo },
    }));
    form.reset();
    message('admin-status', 'Подарок добавлен в каталог.');
    form.elements.title.focus();
  });
});

$('draw-button').addEventListener('click', () => {
  $('draw-confirm').hidden = false;
  $('draw-button').hidden = true;
  $('confirm-draw').focus();
});

$('cancel-draw').addEventListener('click', () => {
  $('draw-confirm').hidden = true;
  $('draw-button').hidden = false;
  $('draw-button').focus();
});

$('confirm-draw').addEventListener('click', (event) => {
  adminAction(event.currentTarget, async () => {
    applyState(await api('/api/admin/draw', { method: 'POST', code: adminCode }));
    $('admin-dialog').close();
    $('catalog').scrollIntoView();
    toast('Победители опубликованы.');
  });
});

refresh();
setInterval(refresh, 10000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
