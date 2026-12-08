'use strict';

const STORAGE_KEY = 'expense-tracker:v1';
const DATA_VERSION = 1;
const LIMIT_KEY = 'expense-tracker:weekly-limit';
const LIMIT_VERSION = 1;
const PROFILES_KEY = 'expense-tracker:profiles';
const PROFILES_VERSION = 1;
const PROFILE_PREFIX = 'expense-tracker:profile:';
const DEFAULT_PROFILE_ID = 'default';
const DEFAULT_PROFILE_NAME = 'Основной';
const MAX_PROFILE_NAME_LENGTH = 40;
const OLD_BACKUP_KEYS = ['expense-tracker:backup', 'expense-tracker:weekly-limit-backup'];
const MONDAY = 1;
const WEEK_START_DAY = MONDAY;
const DAYS_IN_WEEK = 7;
const MIN_DATE = '2000-01-01';
const MAX_TITLE_LENGTH = 80;
const MAX_AMOUNT_MINOR = 100_000_000_000;
const MAX_FILE_SIZE = 2 * 1024 * 1024;

const CATEGORIES = {
  expense: {
    food: 'Продукты',
    transport: 'Транспорт',
    housing: 'Жилье и связь',
    health: 'Здоровье',
    education: 'Образование',
    leisure: 'Отдых',
    clothes: 'Одежда',
    'other-expense': 'Прочие расходы',
  },
  income: {
    salary: 'Зарплата',
    scholarship: 'Стипендия',
    freelance: 'Подработка',
    gift: 'Подарки',
    'other-income': 'Прочие доходы',
  },
};

const TYPE_LABELS = { expense: 'Расходы', income: 'Доходы' };

const moneyFormat = new Intl.NumberFormat('ru-KZ', { style: 'currency', currency: 'KZT' });

const $ = (selector) => document.querySelector(selector);

const ui = {
  notice: $('#notice'),
  profileSelect: $('#profile-select'),
  deleteProfileButton: $('#delete-profile-button'),
  profileForm: $('#profile-form'),
  profileHint: $('#profile-hint'),
  balance: $('#balance'),
  incomeTotal: $('#income-total'),
  expenseTotal: $('#expense-total'),
  periodLabel: $('#period-label'),
  limitForm: $('#limit-form'),
  removeLimitButton: $('#remove-limit-button'),
  weekRemaining: $('#week-remaining'),
  todayGuide: $('#today-guide'),
  tomorrowGuide: $('#tomorrow-guide'),
  overspentItem: $('#overspent-item'),
  overspent: $('#overspent'),
  weekNote: $('#week-note'),
  form: $('#operation-form'),
  formTitle: $('#form-title'),
  submitButton: $('#submit-button'),
  cancelButton: $('#cancel-button'),
  filters: $('#filters-form'),
  periodError: $('#period-error'),
  listCount: $('#list-count'),
  table: $('#table'),
  body: $('#operations-body'),
  empty: $('#empty'),
  exportButton: $('#export-button'),
  importButton: $('#import-button'),
  importInput: $('#import-input'),
  dialog: $('#confirm-dialog'),
  dialogTitle: $('#confirm-title'),
  dialogText: $('#confirm-text'),
  dialogButton: $('#confirm-button'),
};

const state = {
  profiles: [],
  activeId: DEFAULT_PROFILE_ID,
  canWriteProfiles: true,
  operations: [],
  editingId: null,
  canWrite: true,
  weeklyLimit: null,
  canWriteLimit: true,
};

let noticeTimer;

function toIsoDate(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function today() {
  return toIsoDate(new Date());
}

function formatDate(isoDate) {
  return isoDate.split('-').reverse().join('.');
}

function formatMoney(minor) {
  return moneyFormat.format(minor / 100);
}

function isRealDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00`);
  return !Number.isNaN(date.getTime()) && toIsoDate(date) === value;
}

function parseAmount(text) {
  const match = text.replace(/\s/g, '').match(/^(\d+)(?:[.,](\d{1,2}))?$/);
  if (!match) return null;
  const [, whole, fraction = ''] = match;
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

function formatAmountInput(minor) {
  const whole = Math.trunc(minor / 100);
  const fraction = String(minor % 100).padStart(2, '0');
  return `${whole},${fraction}`;
}

function getTitleError(title) {
  if (!title) return 'Введите название операции.';
  if (title.length > MAX_TITLE_LENGTH) return `Название не должно быть длиннее ${MAX_TITLE_LENGTH} символов.`;
  return '';
}

function getAmountError(amount) {
  if (amount === null) return 'Введите положительное число, не более двух знаков после запятой. Например: 1500,50.';
  if (!Number.isInteger(amount) || amount <= 0) return 'Сумма должна быть больше нуля.';
  if (amount > MAX_AMOUNT_MINOR) return 'Сумма не может превышать 1 000 000 000.';
  return '';
}

function getCategoryError(type, category) {
  const isKnown = Object.hasOwn(CATEGORIES, type) && Object.hasOwn(CATEGORIES[type], category);
  return isKnown ? '' : 'Выберите категорию из списка.';
}

function getDateError(date) {
  if (!date) return 'Укажите дату полностью.';
  if (!isRealDate(date)) return 'Такой даты не существует.';
  if (date < MIN_DATE) return 'Дата не может быть раньше 01.01.2000.';
  if (date > today()) return 'Дата не может быть позже сегодняшней.';
  return '';
}

function validateOperation({ type, title, amount, category, date }) {
  const errors = {
    title: getTitleError(title),
    amount: getAmountError(amount),
    category: getCategoryError(type, category),
    date: getDateError(date),
  };
  return Object.fromEntries(Object.entries(errors).filter(([, message]) => message));
}

function isValidRecord(record) {
  if (!record || typeof record !== 'object') return false;
  const hasStrings = ['id', 'type', 'title', 'category', 'date']
    .every((key) => typeof record[key] === 'string');
  return hasStrings && record.id !== '' && record.title.trim() !== ''
    && Object.keys(validateOperation(record)).length === 0;
}

function pickFields({ id, type, title, amount, category, date }) {
  return { id, type, title: title.trim(), amount, category, date };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Файл или запись не является корректным JSON.');
  }
}

function parseData(text) {
  const data = parseJson(text);
  if (data?.version !== DATA_VERSION || !Array.isArray(data.operations)) {
    throw new Error('Неподдерживаемая структура данных.');
  }
  return checkRecords(data.operations);
}

function checkRecords(records) {
  const invalidIndex = records.findIndex((record) => !isValidRecord(record));
  if (invalidIndex !== -1) {
    throw new Error(`Запись № ${invalidIndex + 1} содержит ошибочные данные.`);
  }
  if (new Set(records.map((record) => record.id)).size !== records.length) {
    throw new Error('В данных есть повторяющиеся идентификаторы.');
  }
  return records.map(pickFields);
}

function serializeData(operations, profile) {
  return JSON.stringify({ version: DATA_VERSION, profile, operations }, null, 2);
}

function parseLimit(text) {
  const data = parseJson(text);
  if (data?.version !== LIMIT_VERSION || getAmountError(data.weeklyLimit)) {
    throw new Error('Неподдерживаемая структура лимита.');
  }
  return data.weeklyLimit;
}

function getProfileNameError(name) {
  if (!name) return 'Введите имя профиля.';
  if (name.length > MAX_PROFILE_NAME_LENGTH) {
    return `Имя не должно быть длиннее ${MAX_PROFILE_NAME_LENGTH} символов.`;
  }
  return '';
}

function isValidProfile(profile) {
  return typeof profile?.id === 'string' && profile.id !== ''
    && typeof profile.name === 'string' && !getProfileNameError(profile.name);
}

function isValidProfileList(profiles) {
  return Array.isArray(profiles) && profiles.length > 0 && profiles.every(isValidProfile)
    && new Set(profiles.map((profile) => profile.id)).size === profiles.length;
}

function parseProfiles(text) {
  const data = parseJson(text);
  if (data?.version !== PROFILES_VERSION || !isValidProfileList(data.profiles)) {
    throw new Error('Неподдерживаемая структура списка профилей.');
  }
  const profiles = data.profiles.map(({ id, name }) => ({ id, name }));
  const isKnown = profiles.some((profile) => profile.id === data.activeId);
  return { profiles, activeId: isKnown ? data.activeId : profiles[0].id };
}

function createDefaultProfiles() {
  const profile = { id: DEFAULT_PROFILE_ID, name: DEFAULT_PROFILE_NAME };
  return { profiles: [profile], activeId: profile.id };
}

function getOperationsKey(profileId) {
  return profileId === DEFAULT_PROFILE_ID ? STORAGE_KEY : `${PROFILE_PREFIX}${profileId}:operations`;
}

function getLimitKey(profileId) {
  return profileId === DEFAULT_PROFILE_ID ? LIMIT_KEY : `${PROFILE_PREFIX}${profileId}:limit`;
}

function getProfileKeys(profileId) {
  const keys = [getOperationsKey(profileId), getLimitKey(profileId)]
    .flatMap((key) => [key, `${key}:backup`]);
  return profileId === DEFAULT_PROFILE_ID ? [...keys, ...OLD_BACKUP_KEYS] : keys;
}

function readStored(key, parse, fallback) {
  let raw;
  try {
    raw = localStorage.getItem(key);
  } catch {
    showError('Браузер запретил доступ к хранилищу. Изменения не сохранятся после закрытия страницы.');
    return { value: fallback, canWrite: false };
  }
  return raw === null ? { value: fallback, canWrite: true } : parseStored(key, raw, parse, fallback);
}

function parseStored(key, raw, parse, fallback) {
  try {
    return { value: parse(raw), canWrite: true };
  } catch (error) {
    return { value: fallback, canWrite: backupDamaged(key, raw, error.message) };
  }
}

function backupDamaged(key, raw, reason) {
  const backupKey = `${key}:backup`;
  try {
    localStorage.setItem(backupKey, raw);
    showError(`Сохраненные данные повреждены. ${reason} Копия помещена в ключ ${backupKey}.`);
    return true;
  } catch {
    showError(`Сохраненные данные повреждены, создать копию не удалось. Запись отключена. ${reason}`);
    return false;
  }
}

function writeStored(key, text, canWrite) {
  if (!canWrite) return false;
  try {
    localStorage.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

function removeStored(keys) {
  try {
    keys.forEach((key) => localStorage.removeItem(key));
    return true;
  } catch {
    return false;
  }
}

function loadProfiles() {
  const { value, canWrite } = readStored(PROFILES_KEY, parseProfiles, createDefaultProfiles());
  state.profiles = value.profiles;
  state.canWriteProfiles = canWrite;
  return value.activeId;
}

function saveProfiles(profiles = state.profiles, activeId = state.activeId) {
  const text = JSON.stringify({ version: PROFILES_VERSION, activeId, profiles });
  return writeStored(PROFILES_KEY, text, state.canWriteProfiles);
}

function loadOperations() {
  const { value, canWrite } = readStored(getOperationsKey(state.activeId), parseData, []);
  state.canWrite = canWrite;
  return value;
}

function saveOperations() {
  const key = getOperationsKey(state.activeId);
  return writeStored(key, serializeData(state.operations), state.canWrite);
}

function loadLimit() {
  const { value, canWrite } = readStored(getLimitKey(state.activeId), parseLimit, null);
  state.canWriteLimit = canWrite;
  return value;
}

function saveLimit() {
  const key = getLimitKey(state.activeId);
  if (state.weeklyLimit === null) return state.canWriteLimit && removeStored([key]);
  const text = JSON.stringify({ version: LIMIT_VERSION, weeklyLimit: state.weeklyLimit });
  return writeStored(key, text, state.canWriteLimit);
}

function commit(operations, successMessage) {
  state.operations = operations;
  const isSaved = saveOperations();
  render();
  if (isSaved) {
    showSuccess(successMessage);
  } else {
    showError('Не удалось сохранить данные в браузере. Сделайте экспорт в JSON, чтобы не потерять изменения.');
  }
}

function commitLimit(limit, successMessage) {
  state.weeklyLimit = limit;
  const isSaved = saveLimit();
  fillLimitForm();
  render();
  if (isSaved) {
    showSuccess(successMessage);
  } else {
    showError('Не удалось сохранить изменение лимита. После перезагрузки страницы оно пропадет.');
  }
}

function showNotice(message, isError) {
  clearTimeout(noticeTimer);
  ui.notice.textContent = message;
  ui.notice.classList.toggle('notice--error', isError);
  ui.notice.hidden = false;
}

function showSuccess(message) {
  showNotice(message, false);
  noticeTimer = setTimeout(() => { ui.notice.hidden = true; }, 4000);
}

function showError(message) {
  showNotice(message, true);
}

function hideNotice() {
  clearTimeout(noticeTimer);
  ui.notice.hidden = true;
}

function createElement(tag, className = '', text = '') {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function createOptions(categories) {
  return Object.entries(categories).map(([value, label]) => new Option(label, value));
}

function createOptionGroup(type) {
  const group = document.createElement('optgroup');
  group.label = TYPE_LABELS[type];
  group.append(...createOptions(CATEGORIES[type]));
  return group;
}

function fillFormCategories(type) {
  const placeholder = new Option('Выберите категорию', '');
  ui.form.elements.category.replaceChildren(placeholder, ...createOptions(CATEGORIES[type]));
}

function fillFilterCategories(type) {
  const select = ui.filters.elements.category;
  const previous = select.value;
  const types = type ? [type] : Object.keys(CATEGORIES);
  select.replaceChildren(new Option('Все категории', ''), ...types.map(createOptionGroup));
  select.value = previous;
  if (select.selectedIndex === -1) select.value = '';
}

function getFilters() {
  const { search, type, category, from, to } = ui.filters.elements;
  return {
    search: search.value.trim().toLocaleLowerCase('ru'),
    type: type.value,
    category: category.value,
    from: from.value,
    to: to.value,
  };
}

function isPeriodValid({ from, to }) {
  return !from || !to || from <= to;
}

function isInPeriod({ date }, { from, to }) {
  return (!from || date >= from) && (!to || date <= to);
}

function matchesFilters(operation, filters) {
  return isInPeriod(operation, filters)
    && (!filters.type || operation.type === filters.type)
    && (!filters.category || operation.category === filters.category)
    && operation.title.toLocaleLowerCase('ru').includes(filters.search);
}

function sumByType(operations, type) {
  return operations
    .filter((operation) => operation.type === type)
    .reduce((total, operation) => total + operation.amount, 0);
}

function describePeriod({ from, to }) {
  if (from && to) return `Период: ${formatDate(from)} – ${formatDate(to)}.`;
  if (from) return `Период: с ${formatDate(from)}.`;
  if (to) return `Период: по ${formatDate(to)}.`;
  return 'Период: все время.';
}

function getSummaryNote(filters) {
  const period = isPeriodValid(filters) ? describePeriod(filters) : 'Период задан неверно.';
  return `${period} Баланс считается за все время по всем записям. Доходы и расходы за период зависят только от дат «с» и «по»: поиск, тип и категория на них не влияют.`;
}

function renderBalance() {
  const balance = sumByType(state.operations, 'income') - sumByType(state.operations, 'expense');
  ui.balance.textContent = formatMoney(balance);
}

function renderPeriodTotals(filters) {
  const isValid = isPeriodValid(filters);
  const inPeriod = state.operations.filter((operation) => isInPeriod(operation, filters));
  ui.incomeTotal.textContent = isValid ? formatMoney(sumByType(inPeriod, 'income')) : '—';
  ui.expenseTotal.textContent = isValid ? formatMoney(sumByType(inPeriod, 'expense')) : '—';
}

function renderSummary(filters) {
  renderBalance();
  renderPeriodTotals(filters);
  ui.periodLabel.textContent = getSummaryNote(filters);
}

function addDays(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

function getWeekDayIndex(date) {
  return (date.getDay() - WEEK_START_DAY + DAYS_IN_WEEK) % DAYS_IN_WEEK;
}

function getCurrentWeek() {
  const now = new Date();
  const daysPassed = getWeekDayIndex(now);
  const from = addDays(now, -daysPassed);
  return {
    from: toIsoDate(from),
    to: toIsoDate(addDays(from, DAYS_IN_WEEK - 1)),
    daysLeft: DAYS_IN_WEEK - daysPassed,
  };
}

function getWeekExpenses(week) {
  const inWeek = state.operations.filter((operation) => isInPeriod(operation, week));
  return sumByType(inWeek, 'expense');
}

function calculateBudget(limit, spent, daysLeft) {
  const remaining = Math.max(limit - spent, 0);
  const daysAfterToday = daysLeft - 1;
  return {
    remaining,
    overspent: Math.max(spent - limit, 0),
    today: Math.floor(remaining / daysLeft),
    tomorrow: daysAfterToday > 0 ? Math.floor(remaining / daysAfterToday) : null,
  };
}

function formatOptionalMoney(minor) {
  return minor === null ? '—' : formatMoney(minor);
}

function getWeekNote(week, spent) {
  const period = `Неделя: ${formatDate(week.from)} – ${formatDate(week.to)}.`;
  if (state.weeklyLimit === null) return `${period} Лимит не задан.`;
  return `${period} Расходы: ${formatMoney(spent)} из ${formatMoney(state.weeklyLimit)}.`;
}

function renderBudgetValues(budget) {
  ui.weekRemaining.textContent = formatOptionalMoney(budget.remaining);
  ui.todayGuide.textContent = formatOptionalMoney(budget.today);
  ui.tomorrowGuide.textContent = formatOptionalMoney(budget.tomorrow);
  ui.overspent.textContent = formatOptionalMoney(budget.overspent);
  ui.overspentItem.hidden = !budget.overspent;
}

function renderBudget() {
  const week = getCurrentWeek();
  const spent = getWeekExpenses(week);
  const emptyBudget = { remaining: null, today: null, tomorrow: null, overspent: null };
  renderBudgetValues(state.weeklyLimit === null
    ? emptyBudget
    : calculateBudget(state.weeklyLimit, spent, week.daysLeft));
  ui.weekNote.textContent = getWeekNote(week, spent);
}

function createActionButton(action, label, operation) {
  const button = createElement('button', 'button button--small', label);
  button.type = 'button';
  button.dataset.action = action;
  button.dataset.id = operation.id;
  button.setAttribute('aria-label', `${label}: ${operation.title}`);
  if (action === 'delete') button.classList.add('button--danger');
  return button;
}

function createActionsCell(operation) {
  const cell = createElement('td');
  const actions = createElement('div', 'actions');
  actions.append(
    createActionButton('edit', 'Изменить', operation),
    createActionButton('delete', 'Удалить', operation),
  );
  cell.append(actions);
  return cell;
}

function createRow(operation) {
  const { type, title, amount, category, date } = operation;
  const sign = type === 'income' ? '+' : '−';
  const row = createElement('tr');
  row.append(
    createElement('td', 'table__date', formatDate(date)),
    createElement('td', 'table__title', title),
    createElement('td', '', CATEGORIES[type][category]),
    createElement('td', `table__amount table__amount--${type}`, `${sign}${formatMoney(amount)}`),
    createActionsCell(operation),
  );
  return row;
}

function getEmptyMessage(filters) {
  if (!isPeriodValid(filters)) return 'Исправьте период, чтобы увидеть операции.';
  if (state.operations.length === 0) return 'Операций пока нет. Добавьте первую в форме.';
  return 'По заданным условиям ничего не найдено.';
}

function sortByDate(operations) {
  const order = new Map(state.operations.map((operation, index) => [operation.id, index]));
  return [...operations].sort((first, second) => second.date.localeCompare(first.date)
    || order.get(first.id) - order.get(second.id));
}

function getVisibleOperations(filters) {
  if (!isPeriodValid(filters)) return [];
  return sortByDate(state.operations.filter((operation) => matchesFilters(operation, filters)));
}

function renderList(filters) {
  const visible = getVisibleOperations(filters);
  ui.body.replaceChildren(...visible.map(createRow));
  ui.listCount.textContent = `Показано: ${visible.length} из ${state.operations.length}`;
  ui.table.hidden = visible.length === 0;
  ui.empty.hidden = visible.length > 0;
  ui.empty.textContent = getEmptyMessage(filters);
}

function render() {
  const filters = getFilters();
  ui.periodError.textContent = isPeriodValid(filters)
    ? ''
    : 'Начальная дата не может быть позже конечной.';
  renderSummary(filters);
  renderBudget();
  renderList(filters);
}

function readForm() {
  const { type, title, amount, category, date } = ui.form.elements;
  return {
    type: type.value,
    title: title.value.trim(),
    amount: parseAmount(amount.value),
    category: category.value,
    date: date.value,
  };
}

function setFieldError(field, message) {
  field.setAttribute('aria-invalid', String(Boolean(message)));
  $(`#${field.id}-error`).textContent = message;
}

function showFormErrors(errors) {
  ['title', 'amount', 'category', 'date']
    .forEach((name) => setFieldError(ui.form.elements[name], errors[name] ?? ''));
}

function resetForm() {
  state.editingId = null;
  ui.form.reset();
  fillFormCategories('expense');
  ui.form.elements.date.value = today();
  ui.form.elements.date.max = today();
  ui.formTitle.textContent = 'Новая операция';
  ui.submitButton.textContent = 'Добавить';
  ui.cancelButton.hidden = true;
  showFormErrors({});
}

function fillForm(operation) {
  const { elements } = ui.form;
  elements.type.value = operation.type;
  fillFormCategories(operation.type);
  elements.title.value = operation.title;
  elements.amount.value = formatAmountInput(operation.amount);
  elements.category.value = operation.category;
  elements.date.value = operation.date;
}

function startEditing(id) {
  const operation = state.operations.find((item) => item.id === id);
  if (!operation) return;
  resetForm();
  state.editingId = id;
  fillForm(operation);
  ui.formTitle.textContent = 'Редактирование операции';
  ui.submitButton.textContent = 'Сохранить';
  ui.cancelButton.hidden = false;
  ui.form.elements.title.focus();
}

function createId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function upsertOperation(operation) {
  const exists = state.operations.some((item) => item.id === operation.id);
  if (!exists) return [...state.operations, operation];
  return state.operations.map((item) => (item.id === operation.id ? operation : item));
}

function getSaveMessage(operation) {
  const isVisible = matchesFilters(operation, getFilters());
  return isVisible ? 'Операция сохранена.' : 'Операция сохранена, но скрыта текущими фильтрами.';
}

function handleSubmit(event) {
  event.preventDefault();
  const values = readForm();
  const errors = validateOperation(values);
  showFormErrors(errors);
  const [firstInvalid] = Object.keys(errors);
  if (firstInvalid) {
    ui.form.elements[firstInvalid].focus();
    return;
  }
  const operation = { id: state.editingId ?? createId(), ...values };
  const operations = upsertOperation(operation);
  resetForm();
  commit(operations, getSaveMessage(operation));
}

function fillLimitForm() {
  const { limit } = ui.limitForm.elements;
  limit.value = state.weeklyLimit === null ? '' : formatAmountInput(state.weeklyLimit);
  ui.removeLimitButton.hidden = state.weeklyLimit === null;
  setFieldError(limit, '');
}

function handleLimitSubmit(event) {
  event.preventDefault();
  const field = ui.limitForm.elements.limit;
  const limit = parseAmount(field.value);
  const error = getAmountError(limit);
  setFieldError(field, error);
  if (error) {
    field.focus();
    return;
  }
  commitLimit(limit, 'Недельный лимит сохранен.');
}

function removeLimit() {
  commitLimit(null, 'Недельный лимит убран.');
}

function getActiveProfile() {
  return state.profiles.find((profile) => profile.id === state.activeId);
}

function renderProfiles() {
  const options = state.profiles.map(({ id, name }) => new Option(name, id));
  ui.profileSelect.replaceChildren(...options);
  ui.profileSelect.value = state.activeId;
  const isLast = state.profiles.length === 1;
  ui.deleteProfileButton.disabled = isLast;
  ui.profileHint.hidden = !isLast;
}

function showActiveProfile() {
  ui.filters.reset();
  fillFilterCategories('');
  resetForm();
  reloadOperations();
  reloadLimit();
  renderProfiles();
  render();
}

function selectProfile(id, successMessage = '') {
  state.activeId = id;
  const isSaved = saveProfiles();
  hideNotice();
  showActiveProfile();
  if (!isSaved) {
    showError('Не удалось сохранить список профилей. После перезагрузки страницы изменение пропадет.');
  } else if (successMessage && ui.notice.hidden) {
    showSuccess(successMessage);
  }
}

function isNameTaken(name) {
  const normalized = name.toLocaleLowerCase('ru');
  return state.profiles.some((profile) => profile.name.toLocaleLowerCase('ru') === normalized);
}

function getNewProfileError(name) {
  return getProfileNameError(name) || (isNameTaken(name) ? 'Профиль с таким именем уже есть.' : '');
}

function createProfile(name) {
  const profile = { id: createId(), name };
  state.profiles = [...state.profiles, profile];
  ui.profileForm.reset();
  selectProfile(profile.id, `Создан профиль «${name}».`);
}

function handleProfileSubmit(event) {
  event.preventDefault();
  const field = ui.profileForm.elements.name;
  const name = field.value.trim();
  const error = getNewProfileError(name);
  setFieldError(field, error);
  if (error) {
    field.focus();
    return;
  }
  createProfile(name);
}

function removeProfile({ id, name }) {
  const remaining = state.profiles.filter((profile) => profile.id !== id);
  if (!saveProfiles(remaining, remaining[0].id)) {
    showError('Не удалось удалить профиль: хранилище недоступно для записи.');
    return;
  }
  const isCleared = removeStored(getProfileKeys(id));
  state.profiles = remaining;
  selectProfile(remaining[0].id, `Профиль «${name}» удален.`);
  if (!isCleared) showError('Профиль удален из списка, но его данные стереть не удалось.');
}

async function deleteActiveProfile() {
  if (state.profiles.length === 1) return;
  const profile = getActiveProfile();
  const text = `Профиль «${profile.name}», его операции (${state.operations.length}) и недельный лимит будут удалены из этого браузера. Отменить удаление будет нельзя.`;
  if (!await askConfirmation('Удалить профиль?', text, 'Удалить')) return;
  if (state.activeId === profile.id && state.profiles.length > 1) removeProfile(profile);
}

function askConfirmation(title, text, confirmLabel) {
  ui.dialogTitle.textContent = title;
  ui.dialogText.textContent = text;
  ui.dialogButton.textContent = confirmLabel;
  ui.dialog.returnValue = '';
  ui.dialog.showModal();
  return new Promise((resolve) => {
    ui.dialog.addEventListener('close', () => resolve(ui.dialog.returnValue === 'confirm'), { once: true });
  });
}

async function deleteOperation(id) {
  const operation = state.operations.find((item) => item.id === id);
  if (!operation) return;
  const text = `«${operation.title}», ${formatMoney(operation.amount)}, ${formatDate(operation.date)}. Отменить удаление будет нельзя.`;
  if (!await askConfirmation('Удалить запись?', text, 'Удалить')) return;
  if (state.editingId === id) resetForm();
  commit(state.operations.filter((item) => item.id !== id), 'Запись удалена.');
}

function handleTableClick(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === 'edit') startEditing(id);
  if (action === 'delete') deleteOperation(id);
}

function exportData() {
  const text = serializeData(state.operations, getActiveProfile());
  const blob = new Blob([text], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `expenses-${today()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
}

async function readImportFile(file) {
  if (file.size > MAX_FILE_SIZE) throw new Error('Файл больше 2 МБ.');
  const text = await file.text();
  const operations = parseData(text);
  const name = parseJson(text).profile?.name;
  return { operations, sourceName: typeof name === 'string' ? name : '' };
}

function getImportText(operations, sourceName) {
  const source = sourceName ? `Файл выгружен из профиля «${sourceName}».` : 'В файле не указан профиль.';
  return `${source} Записи профиля «${getActiveProfile().name}» (${state.operations.length}) будут заменены записями из файла (${operations.length}).`;
}

async function applyImport({ operations, sourceName }) {
  const targetId = state.activeId;
  const text = getImportText(operations, sourceName);
  if (!await askConfirmation('Импортировать данные?', text, 'Заменить')) return;
  if (state.activeId !== targetId) {
    showError('Импорт отменен: активный профиль изменился.');
    return;
  }
  resetForm();
  commit(operations, `Импортировано записей: ${operations.length}.`);
}

async function handleImport() {
  const [file] = ui.importInput.files;
  ui.importInput.value = '';
  if (!file) return;
  try {
    await applyImport(await readImportFile(file));
  } catch (error) {
    showError(`Импорт не выполнен. ${error.message}`);
  }
}

function reloadOperations() {
  state.operations = loadOperations();
  if (state.editingId) resetForm();
}

function reloadLimit() {
  state.weeklyLimit = loadLimit();
  fillLimitForm();
}

function syncProfiles() {
  const storedId = loadProfiles();
  if (state.profiles.some((profile) => profile.id === state.activeId)) {
    reloadOperations();
    reloadLimit();
    renderProfiles();
    render();
    return;
  }
  state.activeId = storedId;
  showActiveProfile();
  showError('Активный профиль удален в другой вкладке. Открыт другой профиль.');
}

function handleStorageChange(event) {
  if (event.key === PROFILES_KEY || event.key === null) {
    syncProfiles();
    return;
  }
  if (event.key === getOperationsKey(state.activeId)) reloadOperations();
  if (event.key === getLimitKey(state.activeId)) reloadLimit();
  render();
}

function handleFiltersInput(event) {
  if (event.target.name === 'type') fillFilterCategories(event.target.value);
  render();
}

function handleFiltersReset() {
  setTimeout(() => {
    fillFilterCategories('');
    render();
  }, 0);
}

function bindProfileEvents() {
  ui.profileSelect.addEventListener('change', () => selectProfile(ui.profileSelect.value));
  ui.profileForm.addEventListener('submit', handleProfileSubmit);
  ui.profileForm.addEventListener('input', (event) => setFieldError(event.target, ''));
  ui.deleteProfileButton.addEventListener('click', deleteActiveProfile);
}

function bindEvents() {
  ui.form.addEventListener('submit', handleSubmit);
  ui.form.addEventListener('change', (event) => {
    if (event.target.name === 'type') fillFormCategories(event.target.value);
  });
  ui.form.addEventListener('input', (event) => {
    if (event.target.name !== 'type') setFieldError(event.target, '');
  });
  ui.limitForm.addEventListener('submit', handleLimitSubmit);
  ui.limitForm.addEventListener('input', (event) => setFieldError(event.target, ''));
  ui.removeLimitButton.addEventListener('click', removeLimit);
  document.addEventListener('visibilitychange', render);
  ui.cancelButton.addEventListener('click', resetForm);
  ui.filters.addEventListener('input', handleFiltersInput);
  ui.filters.addEventListener('reset', handleFiltersReset);
  ui.filters.addEventListener('submit', (event) => event.preventDefault());
  ui.body.addEventListener('click', handleTableClick);
  ui.exportButton.addEventListener('click', exportData);
  ui.importButton.addEventListener('click', () => ui.importInput.click());
  ui.importInput.addEventListener('change', handleImport);
  window.addEventListener('storage', handleStorageChange);
}

function init() {
  state.activeId = loadProfiles();
  saveProfiles();
  bindProfileEvents();
  bindEvents();
  showActiveProfile();
}

init();