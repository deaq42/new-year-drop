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
let giftAction = null;
let adminSection = 'gifts';
let deletingEntry = null;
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
  footer.append(element('span', 'gift-count', entriesAmount(gift.count)));
  if (lottery.drawnAt) {
    let result = gift.awarded ? 'Подарок разыгран' : 'Подарок остался без победителя';
    if (gift.won) result = 'Ваш выигрыш';
    footer.append(element('span', gift.won ? 'winner' : '', result));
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
    footer.append(choose);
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
  let heroCopy = introCopy;
  if (closed) {
    heroCopy = lottery.gifts.some((gift) => gift.won)
      ? 'Вы выиграли подарок! Ищите отметку «Ваш выигрыш» под его фотографией.'
      : 'Проверьте результаты в браузере, где вы подавали заявку.';
  }
  $('hero-copy').textContent = heroCopy;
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

function beginGiftAction(type, gift) {
  if (mutationCount) return;
  giftAction = { type, id: gift?.id };
  message('admin-error');
  message('admin-status');
  $('draw-confirm').hidden = true;
  if (type !== 'delete') {
    const form = $('gift-form');
    form.reset();
    form.elements.title.value = gift?.title || '';
    form.elements.description.value = gift?.description || '';
    form.elements.photo.required = !gift;
    $('gift-form-title').textContent = gift ? 'Редактировать подарок' : 'Добавить подарок';
    $('gift-photo-label').textContent = gift ? 'Заменить фото (необязательно)' : 'Фотография';
    $('save-gift').textContent = gift ? 'Сохранить изменения' : 'Добавить подарок';
    $('gift-current-photo').hidden = !gift;
    if (gift) $('gift-photo-preview').src = gift.photo;
  }
  renderAdmin();
  const focus = type === 'delete' ? $('cancel-delete-gift') : $('gift-form').elements.title;
  focus.focus();
}

function entryRemoveButtonId(entryId, giftId) {
  return giftId ? `manage-remove-${entryId}-${giftId}` : `manage-delete-entry-${entryId}`;
}

function entryRemoveButton(entry, gift) {
  const remove = element('button', 'button button-outline', gift ? 'Снять с лота' : 'Удалить заявку');
  remove.type = 'button';
  remove.id = entryRemoveButtonId(entry.id, gift?.id);
  remove.setAttribute('aria-label', gift
    ? `Снять заявку участника «${entry.name}» с лота «${gift.title}»`
    : `Удалить заявку участника «${entry.name}»`);
  remove.addEventListener('click', () => {
    if (mutationCount) return;
    deletingEntry = { id: entry.id, giftId: gift?.id };
    message('admin-error');
    message('admin-status');
    renderAdmin();
    $('cancel-delete-entry').focus();
  });
  return remove;
}

function manageGiftRow(gift, applicants, closed) {
  const row = element('li', 'manage-row');
  const summary = element('div', 'manage-gift');
  const photo = element('img', 'manage-photo');
  photo.src = gift.photo;
  photo.alt = '';
  photo.loading = 'lazy';
  const info = element('div');
  info.append(element('strong', '', gift.title), element('p', '', entriesAmount(gift.count)));
  if (closed && gift.winner) info.append(element('p', '', `Победитель — ${gift.winner}`));
  summary.append(photo, info);
  row.append(summary);
  if (!closed) {
    const actions = element('div', 'admin-actions');
    for (const [type, label] of [['edit', 'Редактировать'], ['delete', 'Удалить']]) {
      const button = element('button', 'button button-outline', label);
      button.type = 'button';
      button.id = `manage-${type}-${gift.id}`;
      button.setAttribute('aria-label', `${label} подарок «${gift.title}»`);
      button.addEventListener('click', () => beginGiftAction(type, gift));
      actions.append(button);
    }
    row.append(actions);
  }
  if (applicants.length) {
    const list = element('ul', 'lot-applicants');
    list.setAttribute('aria-label', `Заявки на лот «${gift.title}»`);
    for (const entry of applicants) {
      const applicant = element('li', 'lot-applicant');
      applicant.append(element('span', '', entry.name));
      if (!closed) applicant.append(entryRemoveButton(entry, gift));
      list.append(applicant);
    }
    row.append(list);
  }
  return row;
}

function manageEntryRow(entry, choices, closed) {
  const row = element('li', 'manage-row');
  const info = element('div', 'manage-entry');
  info.append(element('strong', '', entry.name), element('p', '', choices));
  row.append(info);
  if (!closed) row.append(entryRemoveButton(entry));
  return row;
}

function renderManageList(id, rows) {
  const list = $(id);
  const focused = list.contains(document.activeElement) ? document.activeElement.id : '';
  list.replaceChildren(...rows);
  if (focused) $(focused)?.focus({ preventScroll: true });
}

function renderEntryDeletion(entry, gift, choices) {
  $('delete-entry-title').textContent = gift ? 'Снять заявку с лота?' : 'Удалить заявку?';
  $('delete-entry-name').textContent = entry.name;
  $('delete-entry-gifts').textContent = gift ? gift.title : choices;
  $('confirm-delete-entry').textContent = gift ? 'Снять с лота' : 'Удалить заявку';
  let copy = 'Заявка будет снята со всех выбранных подарков. Участник сможет подать новую заявку до жеребьёвки.';
  if (gift) {
    copy = entry.giftIds.length > 1
      ? 'Участник продолжит участвовать в розыгрыше остальных выбранных подарков.'
      : 'Это единственный выбранный подарок. После снятия с лота заявка будет удалена.';
  }
  $('delete-entry-copy').textContent = copy;
}

function renderAdmin() {
  $('login-form').hidden = Boolean(adminCode);
  $('admin-panel').hidden = !adminCode;
  if (!adminCode) return;

  const closed = Boolean(lottery?.drawnAt);
  const gifts = lottery?.gifts || [];
  const entries = lottery?.entries || [];
  const currentGift = gifts.find(({ id }) => id === giftAction?.id);
  if (giftAction && (closed || (giftAction.id && !currentGift))) {
    giftAction = null;
    message('admin-status', closed ? 'Розыгрыш завершён.' : 'Подарок уже удалён.');
  }
  const currentEntry = entries.find(({ id }) => id === deletingEntry?.id);
  const entryGiftId = deletingEntry?.giftId;
  const entryGift = gifts.find(({ id }) => id === entryGiftId);
  const hasEntryChoice = !entryGiftId || (entryGift && currentEntry?.giftIds.includes(entryGiftId));
  if (deletingEntry && (closed || !currentEntry || !hasEntryChoice)) {
    deletingEntry = null;
    message('admin-status', closed ? 'Розыгрыш завершён.' : 'Заявка уже снята.');
  }
  const managing = !giftAction && !deletingEntry;
  const deleting = giftAction?.type === 'delete';
  const showingEntries = adminSection === 'entries';
  $('admin-tabs').hidden = !managing;
  $('admin-entry-count').textContent = lottery?.participantCount || 0;
  $('admin-gifts-tab').setAttribute('aria-pressed', String(!showingEntries));
  $('admin-entries-tab').setAttribute('aria-pressed', String(showingEntries));
  $('manage-view').hidden = !managing || showingEntries;
  $('entries-view').hidden = !managing || !showingEntries;
  $('gift-form').hidden = !giftAction || deleting;
  $('delete-gift-panel').hidden = !deleting;
  $('delete-entry-panel').hidden = !deletingEntry;
  if (deleting) {
    $('delete-gift-photo').src = currentGift.photo;
    $('delete-gift-name').textContent = currentGift.title;
    $('delete-gift-count').textContent = entriesAmount(currentGift.count);
  }
  if (giftAction) return;

  if (deletingEntry || showingEntries) {
    const titles = new Map(gifts.map(({ id, title }) => [id, title]));
    const choices = (entry) => entry.giftIds.map((id) => titles.get(id)).join(' · ');
    if (deletingEntry) {
      renderEntryDeletion(currentEntry, entryGift, choices(currentEntry));
      return;
    }
    message('manage-entries-empty', entries.length ? '' : lottery?.entries ? 'Заявок пока нет.' : 'Загружаем заявки…');
    renderManageList('manage-entries', entries.map((entry) => manageEntryRow(entry, choices(entry), closed)));
    return;
  }

  const count = lottery?.participantCount || 0;
  $('add-gift').hidden = closed;
  $('manage-empty').hidden = gifts.length > 0;
  $('draw-button').hidden = closed || !$('draw-confirm').hidden;
  $('draw-button').disabled = count === 0;
  $('draw-copy').textContent = closed ? 'Имена победителей указаны в списке подарков.' : `${entriesAmount(count)}. После жеребьёвки заявки закроются.`;
  if (closed) $('draw-confirm').hidden = true;

  const applicants = new Map(gifts.map(({ id }) => [id, []]));
  for (const entry of entries) {
    for (const id of entry.giftIds) applicants.get(id).push(entry);
  }
  renderManageList('manage-gifts', gifts.map((gift) => manageGiftRow(gift, applicants.get(gift.id), closed)));
}

function applyState(data, ownEntryChange = false) {
  const changed = JSON.stringify(lottery) !== JSON.stringify(data);
  const ids = new Set(data.gifts.map((gift) => gift.id));
  const removedChoice = [...picks].some((id) => !ids.has(id));
  const saved = data.mine?.giftIds || [];
  const removedFromEntry = new Set(!ownEntryChange && !data.drawnAt
    ? (lottery?.mine?.giftIds || []).filter((id) => !saved.includes(id))
    : []);
  lottery = data;
  if (!dirty || data.drawnAt) {
    picks = new Set(saved);
    dirty = false;
  } else {
    picks = new Set([...picks].filter((id) => ids.has(id) && !removedFromEntry.has(id)));
    dirty = picks.size !== saved.length || saved.some((id) => !picks.has(id));
  }
  if (changed) {
    renderCatalog();
    renderAdmin();
  }
  if (removedChoice || removedFromEntry.size) {
    $('entry-dialog').close();
    const notice = data.mine ? 'Заявка обновлена. Проверьте список выбранных подарков.' : 'Заявка снята. Вы можете подать новую.';
    toast(removedChoice ? 'Подарок удалён из каталога. Проверьте свой выбор.' : notice);
  }
  return changed;
}

async function refresh() {
  if (refreshRunning || mutationCount) return;
  refreshRunning = true;
  const startedAt = revision;
  const code = adminCode;
  try {
    const data = await api(code ? '/api/admin/lottery' : '/api/lottery', { code });
    if (startedAt === revision) applyState(data);
  } catch (error) {
    if (startedAt !== revision) return;
    if (code && error.status === 401) {
      adminCode = '';
      renderAdmin();
      message('admin-error', error.message);
    }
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
  $('entry-visibility').hidden = withdraw;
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
    applyState(result, true);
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
    const result = await api('/api/admin/lottery', { code });
    adminCode = code;
    $('login-form').reset();
    if (!applyState(result)) renderAdmin();
    if (!$('admin-tabs').hidden) $(`admin-${adminSection}-tab`).focus();
  });
});

for (const section of ['gifts', 'entries']) {
  $(`admin-${section}-tab`).addEventListener('click', () => {
    if (mutationCount) return;
    adminSection = section;
    message('admin-error');
    message('admin-status');
    renderAdmin();
  });
}

function finishEntryDeletion(result) {
  const { id, giftId } = deletingEntry;
  deletingEntry = null;
  if (!result || !applyState(result)) renderAdmin();
  message('admin-error');
  if (result) message('admin-status', giftId ? 'Заявка на лот снята.' : 'Заявка удалена.');
  const fallback = giftId ? $(`manage-edit-${giftId}`) || $('admin-gifts-tab') : $('admin-entries-tab');
  if ($('admin-dialog').open) ($(entryRemoveButtonId(id, giftId)) || fallback).focus();
}

$('cancel-delete-entry').addEventListener('click', () => {
  if (!mutationCount) finishEntryDeletion();
});

$('confirm-delete-entry').addEventListener('click', (event) => {
  adminAction(event.currentTarget, async () => {
    const { id, giftId } = deletingEntry;
    const path = `/api/admin/entries/${id}` + (giftId ? `/gifts/${giftId}` : '');
    const result = await api(path, { method: 'DELETE', code: adminCode });
    finishEntryDeletion(result);
  });
});

$('add-gift').addEventListener('click', () => beginGiftAction('add'));

function returnToGifts(result, status) {
  const previous = giftAction;
  giftAction = null;
  if (!result || !applyState(result)) renderAdmin();
  message('admin-error');
  message('admin-status', status);
  const focus = $(`manage-${previous.type}-${previous.id}`) || $('add-gift');
  if ($('admin-dialog').open) focus.focus();
}

for (const id of ['cancel-gift-form', 'cancel-delete-gift']) {
  $(id).addEventListener('click', () => {
    if (!mutationCount) returnToGifts();
  });
}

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
  const form = event.currentTarget;
  adminAction($('save-gift'), async () => {
    const { id } = giftAction;
    const fields = new FormData(form);
    const file = fields.get('photo');
    if (file.size > 3 * 1024 * 1024) {
      throw Object.assign(new Error('Файл слишком большой. Максимум 3 МБ.'), { status: 413 });
    }
    const data = { title: fields.get('title'), description: fields.get('description') };
    if (file.name) data.photo = await readPhoto(file);
    const result = await api(id ? `/api/admin/gifts/${id}` : '/api/admin/gifts', {
      method: id ? 'PUT' : 'POST',
      code: adminCode,
      data,
    });
    returnToGifts(result, id ? 'Изменения сохранены.' : 'Подарок добавлен в каталог.');
  });
});

$('confirm-delete-gift').addEventListener('click', (event) => {
  adminAction(event.currentTarget, async () => {
    const result = await api(`/api/admin/gifts/${giftAction.id}`, { method: 'DELETE', code: adminCode });
    returnToGifts(result, 'Подарок удалён.');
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
    toast('Результаты опубликованы.');
  });
});

refresh();
setInterval(refresh, 10000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
