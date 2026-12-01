import { $, api, button, copyText, element, formatNames, icon, json, message,
  pill, rubricLine, technicalChecks, time } from './common.js';
import { comparison, randomToken, reviewSummary, studentClassroom } from './classroom.js';

const form = $('submitForm');
const taskParam = new URL(location.href).searchParams.get('task');
const storageKey = 'ps-classroom-receipts';
const attempts = new Map();
let saved = readSaved();
let remembered = new Set(saved.map(row => row.receipt));
let assignment;
let assignmentSignature;
let assignmentLoading = false;
let selectedFile;
let previewUrl;
let reportImageUrl;
let activeReceipt;
let activeSignature;
let showingResults = false;
let uploadPending = false;
let lookupNumber = 0;
let loadingResult = false;
let classroomActive = false;
const classroomReceipts = new Map();
let actor = randomToken();
try {
  actor = sessionStorage.getItem('ps-classroom-actor') || actor;
  sessionStorage.setItem('ps-classroom-actor', actor);
} catch {
  // This page can still vote during the current visit.
}

function readSaved() {
  try {
    const rows = JSON.parse(localStorage.getItem(storageKey));
    return Array.isArray(rows) ? rows.filter(row => /^[a-f0-9]{32}$/.test(row?.receipt) &&
      typeof row.title === 'string' && typeof row.group === 'string') : [];
  } catch {
    return [];
  }
}

function storeRecord(receipt, work, task, remember = false) {
  if (!saved.some(row => row.receipt === receipt)) {
    saved = [{ receipt, title: work.title || '未命名作品', group: task.title, created: work.created },
      ...saved].slice(0, 40);
  }
  if (!remember) return;
  remembered.add(receipt);
  try {
    localStorage.setItem(storageKey, JSON.stringify(saved.filter(row => remembered.has(row.receipt))));
  } catch {
    // The visible receipt also works when browser storage is unavailable.
  }
}

function toggleResults(show) {
  const changed = showingResults !== show || classroomActive;
  classroomActive = false;
  $('classPanel').hidden = true;
  $('classTab').classList.remove('selected');
  $('classTab').setAttribute('aria-pressed', 'false');
  showingResults = show;
  $('submitPanel').hidden = show;
  $('resultPanel').hidden = !show;
  $('resultsTab').classList.toggle('selected', show);
  $('submitTab').classList.toggle('selected', !show);
  $('resultsTab').setAttribute('aria-pressed', String(show));
  $('submitTab').setAttribute('aria-pressed', String(!show));
  if (show) {
    renderHistory();
    if (!activeReceipt && saved.length) lookup(saved[0].receipt);
  } else {
    refreshAssignment();
  }
  if (changed) window.scrollTo(0, 0);
}

async function refreshAssignment() {
  if (assignmentLoading || uploadPending) return;
  assignmentLoading = true;
  try {
    const { task } = await api('/api/assignment' + (taskParam ? '?task=' + encodeURIComponent(taskParam) : ''));
    const signature = JSON.stringify(task);
    message('studentError');
    if (assignmentSignature === signature) return;
    assignmentSignature = signature;
    if (assignment?.id !== task?.id) {
      form.reset();
      setFile();
    }
    assignment = task;
    renderAssignment(task);
  } catch (error) {
    message('studentError', error.message);
  } finally {
    assignmentLoading = false;
  }
}

function renderAssignment(task) {
  $('studentClass').textContent = task?.group || 'Photoshop 课堂';
  $('studentTitle').textContent = task?.title || '提交课堂作品';
  $('studentState').textContent = task ? task.receiving ? '接收中' : '已停止接收' : '等待作业';
  $('studentState').classList.toggle('receiving', Boolean(task?.receiving));
  $('studentIntro').textContent = task?.prompt || (task?.receiving ? '填写信息并上传你的作品。' :
    task ? '本次作业已停止接收，可在「我的结果」查看已提交作品。' : '教师开放作业后，可在此上传图片。');
  $('waiting').hidden = Boolean(task?.receiving);
  $('submitColumns').hidden = !task?.receiving;
  $('waiting').querySelector('h2').textContent = task ? '本次作业已停止接收' : '等待教师开放作业';
  $('waiting').querySelector('p').textContent = task ? '已提交的同学可凭查询码查看自己的记录。' : '开放后会自动显示提交表。';
  if (!task?.receiving) return;
  const fields = form.elements;
  fields.title.required = task.titleRequired;
  fields.title.placeholder = task.titleRequired ? '为作品填写名称' : '作品名称（选填）';
  $('noteField').hidden = !task.noteEnabled;
  fields.image.accept = task.formats.map(format => format === 'jpg' ? 'image/jpeg' : 'image/png').join(',');
  const formats = task.formats.map(format => formatNames[format]).join('、');
  $('fileHint').textContent = `${formats}，最大 ${task.maxMB} MB`;
  const checks = [];
  if (task.minWidth) checks.push(`宽度至少 ${task.minWidth} px`);
  if (task.minHeight) checks.push(`高度至少 ${task.minHeight} px`);
  if (task.transparency) checks.push('PNG 含透明像素');
  $('requirements').replaceChildren(
    element('div', '', element('h2', '', '评分标准'), element('small', '', `总分 100 分 · 达标线 ${task.threshold} 分`)),
    ...task.rubric.map(row => rubricLine(row.name, `${row.max} 分`, row.description)),
    element('small', '', checks.length ? '过程性检查 · ' + checks.join('、') : '提交成功后，请保留查询码。'),
  );
}

function setFile(file) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  selectedFile = null;
  $('uploadPreview').hidden = true;
  $('uploadPreview').removeAttribute('src');
  $('dropPlaceholder').hidden = false;
  $('selectedFile').hidden = true;
  message('formError');
  if (!file) {
    form.elements.image.value = '';
    return;
  }
  const format = /\.jpe?g$/i.test(file.name) ? 'jpg' : /\.png$/i.test(file.name) ? 'png' : '';
  if (!assignment?.formats.includes(format) || file.size > assignment.maxMB * 1024 * 1024 || !file.size) {
    form.elements.image.value = '';
    message('formError', '请选择符合要求的图片。' + $('fileHint').textContent + '。');
    return;
  }
  selectedFile = { file, format };
  previewUrl = URL.createObjectURL(file);
  $('uploadPreview').src = previewUrl;
  $('uploadPreview').hidden = false;
  $('dropPlaceholder').hidden = true;
  $('selectedFile').hidden = false;
  $('fileName').textContent = file.name + ' · ' + (file.size / 1024 ** 2).toFixed(2) + ' MB';
}

function receiptFor(taskId, student) {
  const key = taskId + ':' + student.normalize('NFKC').toLowerCase();
  if (!attempts.has(key)) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    attempts.set(key, Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join(''));
  }
  return attempts.get(key);
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (uploadPending || !assignment?.receiving) return;
  if (!selectedFile) {
    message('formError', '请先选择一张作品图片。');
    form.elements.image.focus();
    return;
  }
  const task = assignment;
  const fields = form.elements;
  const student = fields.student.value.trim();
  const remember = fields.remember.checked;
  const receipt = receiptFor(task.id, student);
  const metadata = { task: task.id, receipt, student, name: fields.name.value, title: fields.title.value, note: fields.note.value };
  const { file, format } = selectedFile;
  message('formError');
  uploadPending = true;
  $('submitWork').disabled = true;
  $('submitWork').textContent = '正在提交…';
  try {
    const result = await api('/api/submit', {
      method: 'POST',
      headers: { 'Content-Type': format === 'jpg' ? 'image/jpeg' : 'image/png',
        'X-Submission': encodeURIComponent(JSON.stringify(metadata)) },
      body: file,
    });
    storeRecord(receipt, { ...metadata, created: result.created }, task, remember);
    form.reset();
    setFile();
    activeReceipt = receipt;
    classroomReceipts.set(task.id, receipt);
    activeSignature = null;
    toggleResults(true);
    $('report').replaceChildren(element('div', 'empty', icon('check'), element('h2', '', '作品已提交'),
      element('p', '', '等待教师评阅。'), receiptBox(receipt)));
    await lookup(receipt);
  } catch (error) {
    message('formError', error.message);
  } finally {
    uploadPending = false;
    $('submitWork').disabled = false;
    $('submitWork').replaceChildren(icon('upload'), '提交作品');
  }
});

function receiptBox(receipt) {
  return element('div', 'receipt-box', element('strong', '', '本次查询码'),
    element('code', '', receipt), element('small', '', '请妥善保存，换设备也能查阅这份提交。'),
    element('div', 'actions', button('复制查询码', 'secondary small', () => copyText(receipt), 'copy')));
}

function renderHistory() {
  $('historyBlock').hidden = saved.length === 0;
  $('history').replaceChildren(...saved.map(item => {
    const entry = element('button', 'history-item', element('span', '', item.title),
      element('small', '', item.group + ' · ' + time(item.created)));
    entry.type = 'button';
    entry.setAttribute('aria-current', item.receipt === activeReceipt ? 'true' : 'false');
    entry.addEventListener('click', () => lookup(item.receipt));
    return entry;
  }));
}

async function lookup(receipt, poll = false, remember = false) {
  if (poll && loadingResult) return;
  const current = ++lookupNumber;
  loadingResult = true;
  try {
    const data = await api('/api/result', json('POST', { receipt }));
    if (current !== lookupNumber) return;
    message('resultError');
    activeReceipt = receipt;
    classroomReceipts.set(data.task.id, receipt);
    if (!poll) {
      $('lookupForm').reset();
      storeRecord(receipt, data.work, data.task, remember);
      renderHistory();
    }
    const signature = receipt + JSON.stringify(data);
    if (signature === activeSignature) return;
    activeSignature = signature;
    renderResult(receipt, data.work, data.task, data.history || [], data.peer);
  } catch (error) {
    if (current === lookupNumber && !poll) message('resultError', error.message);
  } finally {
    if (current === lookupNumber) loadingResult = false;
  }
}

function renderResult(receipt, work, task, history, peer) {
  if (reportImageUrl) URL.revokeObjectURL(reportImageUrl);
  reportImageUrl = null;
  const title = work.title || '未命名作品';
  const details = element('div', '', element('h2', '', title),
    element('p', '', `${task.title} · ${work.name} · ${time(work.created)}`));
  const header = element('header', 'report-head', details, pill(work.published ? '已发布' : '已提交', work.status));
  const photo = element('img');
  photo.alt = title;
  const photoFrame = element('figure', 'report-image', photo);
  photoFrame.hidden = true;
  const body = element('article', 'report-content', header, photoFrame);
  if (!work.report) {
    body.append(element('p', '', '作品已送达。教师发布成绩后，这里会显示分数和评语。'),
      receiptBox(receipt), element('div', 'actions',
        button('刷新结果', 'secondary', () => lookup(receipt), 'refresh')));
  } else {
    const { report } = work;
    body.append(element('div', 'report-score',
      element('span', '', element('strong', '', String(report.total)), '/ 100'),
      element('span', '', `${report.grade} · 达标线 ${task.threshold}`),
      pill(report.passed ? '达标' : '未达标', report.passed ? 'pass' : 'fail')));
    body.append(element('h3', '', '各项评分'),
      ...task.rubric.map((row, index) => rubricLine(row.name,
        `${report.items[index].points} / ${row.max}`, report.items[index].feedback || row.description)));
    if (report.summary) body.append(element('h3', '', '教师评语'), element('p', 'report-summary', report.summary));
    const checks = technicalChecks(task, work);
    if (checks) body.append(checks);
    if (task.revisions && task.receiving && work.number < 10) body.append(revisionForm(receipt, work, task));
    body.append(receiptBox(receipt), element('div', 'actions',
      button('打印 / 存为 PDF', 'secondary', () => window.print(), 'file')));
  }
  const compare = comparison(task, history, work, (img, media) => {
    const query = media === work.media ? '' : '?version=' + encodeURIComponent(media);
    fetch('/api/my-image' + query, { headers: { Authorization: 'Bearer ' + receipt } })
      .then(response => response.ok ? response.blob() : null)
      .then(blob => {
        if (!blob || !img.isConnected) return;
        const url = URL.createObjectURL(blob);
        img.onload = img.onerror = () => URL.revokeObjectURL(url);
        img.src = url;
      }).catch(() => {});
  });
  if (compare) body.append(compare);
  const peerReport = reviewSummary(task, peer);
  if (peerReport) body.append(peerReport);
  $('report').replaceChildren(body);
  fetch('/api/my-image', { headers: { Authorization: 'Bearer ' + receipt } })
    .then(response => response.ok ? response.blob() : null)
    .then(blob => {
      if (!blob || !photo.isConnected) return;
      reportImageUrl = URL.createObjectURL(blob);
      photo.src = reportImageUrl;
      photoFrame.hidden = false;
    }).catch(() => {});
}

function revisionForm(receipt, work, task) {
  const file = element('input');
  file.type = 'file'; file.required = true;
  file.accept = task.formats.map(format => format === 'jpg' ? 'image/jpeg' : 'image/png').join(',');
  const note = element('textarea');
  note.required = true; note.maxLength = 250; note.rows = 2;
  const trigger = element('button', 'button primary', '提交改稿');
  const form = element('form', 'class-form', element('label', '', '改稿图片', file),
    element('label', '', '根据反馈改了什么', note), trigger);
  const failure = element('p', 'error');
  failure.setAttribute('role', 'alert');
  failure.hidden = true;
  form.append(failure);
  const change = randomToken();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const [image] = file.files;
    if (!image) return;
    const format = /\.jpe?g$/i.test(image.name) ? 'jpg' : /\.png$/i.test(image.name) ? 'png' : '';
    failure.hidden = true;
    trigger.disabled = true;
    try {
      if (!task.formats.includes(format) || image.size > task.maxMB * 1024 ** 2) throw new Error('请选择符合本次要求的图片。');
      await api('/api/submit', { method: 'POST', body: image, headers: {
        'Content-Type': format === 'jpg' ? 'image/jpeg' : 'image/png',
        'X-Submission': encodeURIComponent(JSON.stringify({ task: task.id, receipt, change,
          expected: work.media, explanation: note.value })),
      } });
      toast('改稿已提交，上一版成绩仍可查看');
      await lookup(receipt);
    } catch (error) {
      failure.textContent = error.message;
      failure.hidden = false;
    } finally {
      trigger.disabled = false;
    }
  });
  return element('section', 'discussion-card', element('h3', '', '提交下一版'), form);
}

async function openClassroom() {
  classroomActive = true;
  showingResults = false;
  $('submitPanel').hidden = true;
  $('resultPanel').hidden = true;
  $('classPanel').hidden = false;
  for (const name of ['submitTab', 'resultsTab', 'classTab']) {
    $(name).classList.toggle('selected', name === 'classTab');
    $(name).setAttribute('aria-pressed', String(name === 'classTab'));
  }
  await refreshAssignment();
  if (!classroomActive) return;
  const task = assignment;
  studentClassroom($('studentClassroom'), task, task && classroomReceipts.get(task.id), actor,
    receipt => { if (receipt) classroomReceipts.set(task.id, receipt); });
  window.scrollTo(0, 0);
}

form.elements.image.addEventListener('change', event => setFile(event.target.files[0]));
$('removeFile').addEventListener('click', () => setFile());
$('uploadPreview').addEventListener('error', () => {
  setFile();
  message('formError', '无法预览这张图片，请重新导出后再上传。');
});
for (const type of ['dragenter', 'dragover']) {
  $('dropZone').addEventListener(type, event => {
    event.preventDefault();
    $('dropZone').classList.add('dragging');
  });
}
$('dropZone').addEventListener('dragleave', event => {
  if (!$('dropZone').contains(event.relatedTarget)) $('dropZone').classList.remove('dragging');
});
$('dropZone').addEventListener('drop', event => {
  event.preventDefault();
  $('dropZone').classList.remove('dragging');
  if (!uploadPending) setFile(event.dataTransfer.files[0]);
});
$('submitTab').addEventListener('click', () => toggleResults(false));
$('resultsTab').addEventListener('click', () => toggleResults(true));
$('classTab').addEventListener('click', openClassroom);
$('refreshAssignment').addEventListener('click', refreshAssignment);
$('lookupForm').addEventListener('submit', event => {
  event.preventDefault();
  const fields = event.currentTarget.elements;
  lookup(fields.receipt.value.trim().toLowerCase(), false, fields.remember.checked);
});
$('clearHistory').addEventListener('click', () => {
  if (!window.confirm('已保存查询码？清除后，仍可用查询码找回结果。')) return;
  saved = [];
  remembered = new Set();
  try { localStorage.removeItem(storageKey); } catch {}
  activeReceipt = null;
  classroomReceipts.clear();
  activeSignature = null;
  lookupNumber++;
  loadingResult = false;
  if (reportImageUrl) URL.revokeObjectURL(reportImageUrl);
  reportImageUrl = null;
  message('resultError');
  $('report').replaceChildren(element('div', 'empty', icon('file'),
    element('h2', '', '查看评阅报告'), element('p', '', '输入查询码查阅你的作品。')));
  renderHistory();
});
document.querySelector('.brand').addEventListener('click', event => {
  event.preventDefault();
  toggleResults(false);
});
refreshAssignment();
setInterval(() => {
  if (document.hidden) return;
  if (classroomActive) return;
  if (!showingResults) refreshAssignment();
  else if (activeReceipt) lookup(activeReceipt, true);
}, 5000);
