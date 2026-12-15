const BUCKET = 'contract-analyses';
const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_BYTES = 5 * 1024 * 1024;
let selectedFile = null;
let rows = [];
let poll = null;
let activeId = null;
let displayedResultId = null;
let clientPromise;
let previewRow = null;
let previewFocus = null;
let previewGeneration = 0;
const element = id => document.getElementById(id);
const client = () => (clientPromise ||= import('./config.js').then(m => m.supabaseClient));
const message = value => { if (element('contractAnalysisMessage')) element('contractAnalysisMessage').textContent = value; };

function dateTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

function report(row) {
  const article = document.createElement('article');
  article.className = 'contractor-report-article contract-analysis-report';
  const heading = document.createElement('h2');
  heading.textContent = `Анализ: ${row.original_name}`;
  const time = document.createElement('p');
  time.textContent = `Дата и время: ${dateTime(row.completed_at || row.created_at)}`;
  const wrap = document.createElement('div');
  wrap.className = 'contractor-report-table-wrap';
  const table = document.createElement('table');
  const head = document.createElement('thead');
  const headerRow = document.createElement('tr');
  for (const name of ['Выявленные проблемы и риски', 'Предложения по исправлению', 'Почему это выгодно фабрике окон']) {
    const th = document.createElement('th'); th.textContent = name; headerRow.append(th);
  }
  head.append(headerRow);
  const body = document.createElement('tbody');
  for (const finding of Array.isArray(row.findings) ? row.findings : []) {
    const tr = document.createElement('tr');
    for (const value of [finding.problem, finding.proposal, finding.benefit || 'Объяснение не сохранено в этом анализе']) {
      const td = document.createElement('td'); td.textContent = value || ''; tr.append(td);
    }
    body.append(tr);
  }
  if (!body.children.length) {
    const tr = document.createElement('tr'); const td = document.createElement('td');
    td.colSpan = 3; td.textContent = 'Замечаний не обнаружено'; tr.append(td); body.append(tr);
  }
  table.append(head, body); wrap.append(table); article.append(heading, time, wrap);
  const actions = document.createElement('div');
  actions.className = 'contract-document-actions';
  const preview = document.createElement('button');
  preview.type = 'button'; preview.className = 'contract-analysis-link';
  preview.textContent = 'Просмотреть исправленный договор';
  preview.addEventListener('click', () => void openDocumentPreview(row));
  const downloadButton = document.createElement('button');
  downloadButton.type = 'button'; downloadButton.className = 'contract-analysis-link';
  downloadButton.textContent = 'Скачать .docx';
  downloadButton.addEventListener('click', () => void download(row, 'revised'));
  actions.append(preview, downloadButton);
  article.append(actions);
  return article;
}

async function getDocumentBlob(row, kind) {
  const supabase = await client();
  const path = kind === 'original' ? row.original_path : row.revised_path;
  if (!path) throw new Error('Документ не найден');
  const { data, error } = await supabase.storage.from(BUCKET).download(path);
  if (error) throw error;
  return data;
}

async function download(row, kind) {
  try {
    const url = URL.createObjectURL(await getDocumentBlob(row, kind));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = kind === 'original' ? row.original_name : `Исправленный_${row.original_name}`;
    document.body.append(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (error) {
    console.error('contract-analysis download:', error);
    message('Не удалось скачать документ. Попробуйте ещё раз.');
  }
}

async function openDocumentPreview(row) {
  const dialog = element('contractDocumentDialog');
  const body = element('contractDocumentBody');
  if (!dialog || !body || !row.revised_path) return;
  const generation = ++previewGeneration;
  previewRow = row;
  previewFocus = document.activeElement;
  element('contractDocumentDialogTitle').textContent = `Исправленный договор: ${row.original_name}`;
  body.textContent = 'Загружаем договор для просмотра…';
  dialog.showModal();
  document.body.classList.add('contractor-report-open');
  element('contractDocumentCloseBtn').focus();
  try {
    const blob = await getDocumentBlob(row, 'revised');
    const { readContractDocx } = await import('./contract-document-preview.js');
    const content = await readContractDocx(blob);
    if (generation !== previewGeneration || !dialog.open) return;
    const article = document.createElement('article');
    article.className = 'contractor-report-article contract-document-preview';
    article.textContent = content;
    body.replaceChildren(article);
    body.scrollTop = 0;
  } catch (error) {
    if (generation !== previewGeneration || !dialog.open) return;
    console.error('contract preview:', error);
    body.textContent = 'Не удалось открыть документ для просмотра. Вы можете скачать файл .docx.';
  }
}

function render() {
  const history = element('contractHistoryBody');
  if (!history) return;
  history.replaceChildren();
  if (!rows.length) {
    const tr = document.createElement('tr'); const td = document.createElement('td');
    td.colSpan = 5; td.textContent = 'Анализов пока нет'; tr.append(td); history.append(tr);
  }
  for (const row of rows) {
    const tr = document.createElement('tr');
    const date = document.createElement('td'); date.textContent = dateTime(row.created_at);
    const source = document.createElement('td');
    const original = document.createElement('button');
    original.type = 'button'; original.className = 'contract-analysis-link';
    original.textContent = row.original_name;
    original.addEventListener('click', () => void download(row, 'original'));
    source.append(original);
    const result = document.createElement('td');
    if (row.status === 'ready') {
      const open = document.createElement('button');
      open.type = 'button'; open.className = 'contract-analysis-link';
      open.textContent = 'Смотреть анализ';
      open.addEventListener('click', () => openReport(row));
      result.append(open);
    } else {
      result.textContent = ({ pending: 'Ожидание', working: 'Анализируется', error: 'Ошибка анализа' })[row.status] || '—';
      if (row.status === 'error' && row.error_message) result.title = row.error_message;
      if (row.status === 'pending') {
        const start = document.createElement('button');
        start.type = 'button'; start.className = 'contract-analysis-link';
        start.textContent = ' Запустить анализ';
        start.addEventListener('click', () => void requestAnalysis(row.id));
        result.append(start);
      }
    }
    const revised = document.createElement('td');
    if (row.status === 'ready' && row.revised_path) {
      const preview = document.createElement('button');
      preview.type = 'button'; preview.className = 'contract-analysis-link';
      preview.textContent = 'Просмотреть';
      preview.addEventListener('click', () => void openDocumentPreview(row));
      const corrected = document.createElement('button');
      corrected.type = 'button'; corrected.className = 'contract-analysis-link';
      corrected.textContent = 'Скачать .docx';
      corrected.addEventListener('click', () => void download(row, 'revised'));
      const actions = document.createElement('div');
      actions.className = 'contract-document-actions';
      actions.append(preview, corrected);
      revised.append(actions);
    } else revised.textContent = '—';
    const action = document.createElement('td');
    action.className = 'contractor-checks-action-cell';
    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'contractor-check-delete-btn';
    deleteButton.setAttribute('aria-label', `Удалить анализ договора ${row.original_name}`);
    deleteButton.title = row.status === 'working' ? 'Дождитесь завершения анализа' : 'Удалить анализ';
    deleteButton.disabled = row.status === 'working';
    deleteButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14M10 10v6m4-6v6"/></svg>';
    deleteButton.addEventListener('click', () => void deleteAnalysis(row, deleteButton));
    action.append(deleteButton);
    tr.append(date, source, result, revised, action); history.append(tr);
  }
  const current = rows.find(row => row.id === activeId);
  const currentResult = element('contractAnalysisResult');
  if (currentResult && current?.status === 'ready') {
    currentResult.replaceChildren(report(current)); currentResult.hidden = false;
    displayedResultId = current.id;
    message('Анализ завершён. Исправленный договор готов.'); activeId = null;
  } else if (current?.status === 'error') {
    message(`Анализ не завершён: ${current.error_message || 'ошибка обработки'}`); activeId = null;
  }
}

async function deleteAnalysis(row, button) {
  if (!window.confirm(`Действительно удалить анализ договора «${row.original_name}» и оба документа?`)) return;
  button.disabled = true;
  try {
    const supabase = await client();
    const { data: current, error: readError } = await supabase.from('contract_analyses')
      .select('id,status,original_path,revised_path').eq('id', row.id).maybeSingle();
    if (readError) throw readError;
    if (!current) throw new Error('Анализ уже удалён');
    if (current.status === 'working') throw new Error('Дождитесь завершения анализа');
    const paths = [current.original_path, current.revised_path].filter(Boolean);
    if (paths.length) {
      const { error: storageError } = await supabase.storage.from(BUCKET).remove(paths);
      if (storageError) throw storageError;
    }
    const { data: deleted, error: deleteError } = await supabase.from('contract_analyses')
      .delete().eq('id', row.id).neq('status', 'working').select('id');
    if (deleteError) throw deleteError;
    if (!deleted?.length) throw new Error('Анализ не удалён: статус изменился');
    if (activeId === row.id) activeId = null;
    rows = rows.filter(item => item.id !== row.id);
    const result = element('contractAnalysisResult');
    if (result && displayedResultId === row.id) {
      result.replaceChildren(); result.hidden = true; displayedResultId = null;
    }
    render();
    message('Анализ и документы удалены.');
  } catch (error) {
    console.error('contract-analysis delete:', error);
    message(`Не удалось удалить анализ: ${error?.message || 'повторите попытку'}`);
    await loadContractAnalyses();
  } finally { button.disabled = false; }
}

function openReport(row) {
  element('contractAnalysisDialogTitle').textContent = `Анализ: ${row.original_name}`;
  element('contractAnalysisDialogBody').replaceChildren(report(row));
  element('contractAnalysisDialog').showModal();
  document.body.classList.add('contractor-report-open');
}

export async function loadContractAnalyses() {
  try {
    const supabase = await client();
    const { data, error } = await supabase.from('contract_analyses')
      .select('id,created_at,completed_at,original_name,original_path,revised_path,status,findings,error_message')
      .order('created_at', { ascending: false });
    if (error) throw error;
    rows = data || []; render();
  } catch (error) {
    console.error('contract-analysis list:', error);
    message('Не удалось загрузить историю анализов.');
  } finally {
    clearTimeout(poll);
    if (rows.some(row => ['pending', 'working'].includes(row.status))) poll = setTimeout(loadContractAnalyses, 5000);
  }
}

async function requestAnalysis(id) {
  activeId = id;
  try {
    const supabase = await client();
    const { data: auth } = await supabase.auth.getSession();
    if (!auth?.session?.access_token) throw new Error('Сессия истекла. Войдите снова.');
    message('Договор анализируется. Результат появится ниже и сохранится в истории.');
    const response = await fetch('/api/voice-assistant?mode=contract-analysis', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.session.access_token}` },
      body: JSON.stringify({ analysisId: id }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.message || 'Ошибка анализа');
  } catch (error) {
    console.error('contract-analysis request:', error);
    message(error?.message || 'Не удалось выполнить анализ.');
  } finally { await loadContractAnalyses(); }
}

async function analyze() {
  if (!selectedFile) return;
  const file = selectedFile;
  const button = element('contractAnalyzeBtn');
  button.disabled = true;
  try {
    const supabase = await client();
    const { data: auth } = await supabase.auth.getSession();
    if (!auth?.session?.access_token) throw new Error('Сессия истекла. Войдите снова.');
    const id = crypto.randomUUID();
    const path = `${id}/original.docx`;
    message('Загрузка договора…');
    const { error: insertError } = await supabase.from('contract_analyses').insert({ id, original_name: file.name, original_path: path });
    if (insertError) throw insertError;
    const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, file, { contentType: MIME, upsert: false });
    if (uploadError) {
      await supabase.from('contract_analyses').delete().eq('id', id);
      throw uploadError;
    }
    activeId = id; selectedFile = null;
    element('contractFileInput').value = '';
    element('contractSelectedName').textContent = '';
    button.hidden = true;
    await loadContractAnalyses();
    await requestAnalysis(id);
  } catch (error) {
    console.error('contract-analysis:', error);
    message(error?.message || 'Не удалось выполнить анализ.');
    await loadContractAnalyses();
  } finally { button.disabled = false; }
}

export function initContractAnalysis() {
  const upload = element('contractUploadBtn');
  if (!upload || upload.dataset.initialized) return;
  upload.dataset.initialized = 'true';
  upload.addEventListener('click', () => element('contractFileInput').click());
  element('contractFileInput').addEventListener('change', event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!/\.docx$/i.test(file.name) || file.size > MAX_BYTES || file.size === 0) {
      selectedFile = null; element('contractAnalyzeBtn').hidden = true;
      message('Выберите файл .docx размером до 5 МБ.'); return;
    }
    selectedFile = file;
    element('contractSelectedName').textContent = file.name;
    element('contractAnalyzeBtn').hidden = false;
    message('');
  });
  element('contractAnalyzeBtn').addEventListener('click', () => void analyze());
  const dialog = element('contractAnalysisDialog');
  element('contractAnalysisCloseBtn').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => document.body.classList.remove('contractor-report-open'));
  const documentDialog = element('contractDocumentDialog');
  element('contractDocumentCloseBtn').addEventListener('click', () => documentDialog.close());
  element('contractDocumentDownloadBtn').addEventListener('click', () => {
    if (previewRow) void download(previewRow, 'revised');
  });
  documentDialog.addEventListener('click', event => { if (event.target === documentDialog) documentDialog.close(); });
  documentDialog.addEventListener('close', () => {
    ++previewGeneration;
    previewRow = null;
    if (!dialog.open) document.body.classList.remove('contractor-report-open');
    if (previewFocus?.isConnected) previewFocus.focus();
    previewFocus = null;
  });
}

export function leaveContractAnalysis() { clearTimeout(poll); poll = null; }
