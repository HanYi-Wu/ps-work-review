import { $, api, button, copyText, element, formatNames, icon, json,
  message, pill, rubricLine, statuses, technicalChecks, time, toast } from './common.js';
import { classroomPath, classroomPost, comparison, reviewSummary, teacherClassroom, templates } from './classroom.js';

const preset = [
  { name: '光影', max: 30, description: '主光方向明确，亮部和暗部有细节，明暗过渡自然。' },
  { name: '质感', max: 30, description: '材质和纹理辨识度高，修饰与合成保留必要细节。' },
  { name: '色彩与氛围', max: 20, description: '色调统一，冷暖和对比有主次，能够强化主题与情绪。' },
  { name: '完整性', max: 20, description: '构图完整，主体突出，边缘干净，作品符合本次主题和交付要求。' },
];

const setupForm = $('setupForm');
const reviewForm = $('reviewForm');
let board = { task: null, tasks: [], works: [], links: [] };
let taskId = new URL(location.href).searchParams.get('task') || '';
let filter = 'all';
let setupId;
let viewing;
let requestNumber = 0;
let lastBoard;
let receivingBusy = false;
let classroomSignature;

function taskPath(action = '') {
  return '/api/tasks/' + board.task.id + action;
}

function taskState(task) {
  return task.receiving ? '接收中' : task.started ? '已停止接收' : '待开放';
}

async function loadBoard(id = taskId) {
  const version = ++requestNumber;
  try {
    const next = await api('/api/board' + (id ? '?task=' + encodeURIComponent(id) : ''));
    if (version !== requestNumber) return;
    taskId = next.task?.id || '';
    message('boardError');
    const signature = JSON.stringify(next);
    if (signature !== lastBoard) {
      lastBoard = signature;
      board = next;
      renderBoard();
    }
  } catch (error) {
    if (version === requestNumber) message('boardError', error.message);
  }
}

function selectTask(id) {
  filter = 'all';
  $('search').value = '';
  const url = new URL(location.href);
  url.searchParams.set('task', id);
  history.replaceState(null, '', url);
  taskId = id;
  loadBoard(id);
}

function renderBoard() {
  const { task, tasks, works } = board;
  $('taskSelect').replaceChildren(...tasks.map(item => {
    const option = element('option', '', (item.phase === 'preclass' ? '课前 · ' : '') + item.title + (item.receiving ? ' · 接收中' : ''));
    option.value = item.id;
    option.selected = item.id === taskId;
    return option;
  }));
  $('taskSelect').hidden = tasks.length === 0;
  $('className').textContent = task?.group || 'Photoshop 课堂';
  $('taskTitle').textContent = task?.title || '班级作品评阅';
  $('taskState').textContent = task ? taskState(task) : '未创建作业';
  $('taskState').classList.toggle('receiving', Boolean(task?.receiving));
  $('taskIntro').textContent = task?.prompt || (task?.receiving ? '学生可以通过作业链接提交作品。' :
    task ? '开放作业后，将学生入口发给班级。' : '创建作业并设置评分标准，然后将提交地址发给学生。');
  $('receive').replaceChildren(icon(task ? task.receiving ? 'pause' : 'play' : 'plus'),
    task?.receiving ? '停止接收' : task ? '开始接收' : '创建第一项作业');
  $('share').hidden = !task?.started;
  const reviewed = works.filter(work => work.report);
  const published = works.filter(work => work.status === 'published');
  $('stats').replaceChildren(
    metric('已收作品', works.length, 'image', `${works.length} 名学生已提交`),
    metric('待评阅', works.length - reviewed.length, 'clock', `${reviewed.length} 份已评分`),
    metric('班级均分', average(reviewed.map(work => work.report.total)), 'chart', '按已评分作品计算'),
    metric('已发布', published.length, 'check', `${reviewed.length - published.length} 份待发布`),
  );
  renderCharts(reviewed);
  renderWorks();
  renderSettings();
  const preclass = board.preclass || [];
  $('preclassBoard').hidden = !preclass.length;
  $('preclassBoard').replaceChildren(element('h3', '', '课前作业看板'),
    ...preclass.map(item => element('div', 'preclass-task',
      button(item.title, 'secondary small', () => {
        selectTask(item.id);
        $('gallery').scrollIntoView();
      }, 'file'),
      element('small', '', `${item.submitted} 份已交 · ${item.reviewed} 份已评阅 · ${item.published} 份已发布`))));
  const nextClassroom = JSON.stringify([task?.id, board.classroom]);
  if (nextClassroom !== classroomSignature) {
    classroomSignature = nextClassroom;
    teacherClassroom($('teacherClassroom'), task, () => loadBoard());
  }
}

function metric(label, value, symbol, sub) {
  return element('article', 'panel metric', element('span', '', label), icon(symbol, 'metric-icon'),
    element('strong', '', String(value)), element('small', '', sub));
}

function average(numbers) {
  return numbers.length ? (numbers.reduce((sum, number) => sum + number, 0) / numbers.length).toFixed(1) : '—';
}

function renderCharts(reviewed) {
  const bins = [[0, 29], [30, 47], [48, 61], [62, 74], [75, 87], [88, 100]];
  const frequencies = bins.map(([min, max]) => reviewed.filter(({ report }) => report.total >= min && report.total <= max).length);
  const peak = Math.max(1, ...frequencies);
  $('distribution').replaceChildren(...bins.map(([min, max], index) => {
    const count = frequencies[index];
    const bar = element('span', 'vertical-value');
    bar.style.setProperty('--value', `${count / peak * 100}%`);
    const column = element('div', 'bar-col', element('small', '', reviewed.length ? String(count) : '—'),
      element('div', 'vertical-track', bar), element('small', '', `${min}–${max}`));
    column.setAttribute('aria-label', `${min} 到 ${max} 分，${count} 份`);
    return column;
  }));
  const rubric = board.task?.rubric || preset;
  $('dimensions').replaceChildren(...rubric.map((row, index) => {
    const points = average(reviewed.map(work => work.report.items[index].points));
    const bar = element('span', 'track-fill');
    bar.style.setProperty('--value', `${reviewed.length ? Number(points) / row.max * 100 : 0}%`);
    return element('div', 'dimension', element('span', '', row.name),
      element('div', 'track', bar), element('strong', '', `${points} / ${row.max}`));
  }));
}

function renderWorks() {
  const { task, works } = board;
  const filterText = $('search').value.trim().toLowerCase();
  const shown = works.filter(work => (filter === 'all' || work.status === filter) &&
    [work.name, work.student, work.title].some(value => value.toLowerCase().includes(filterText)));
  if ($('sort').value === 'score') shown.sort((a, b) => (b.report?.total ?? -1) - (a.report?.total ?? -1));
  if ($('sort').value === 'student') shown.sort((a, b) => a.student.localeCompare(b.student, 'zh-CN', { numeric: true }));
  for (const tab of $('statusFilters').querySelectorAll('button')) {
    const active = tab.dataset.filter === filter;
    tab.classList.toggle('selected', active);
    tab.setAttribute('aria-pressed', String(active));
  }
  $('batch').disabled = !works.some(work => work.status === 'reviewed');
  $('export').disabled = !works.length;
  $('workCount').textContent = works.length ? `显示 ${shown.length} 份 · 共 ${works.length} 份` :
    '在这里查看和评阅学生作品。';
  if (!shown.length) {
    const text = works.length ? ['没有匹配的作品', '调整筛选条件或搜索关键词。'] :
      ['暂无学生作品', task?.receiving ? '学生提交后，缩略图与进度会自动出现在这里。' : '开始接收后，学生就可以通过作业链接提交。'];
    $('works').replaceChildren(element('div', 'empty', icon(works.length ? 'search' : 'image'),
      element('h3', '', text[0]), element('p', '', text[1])));
    return;
  }
  $('works').replaceChildren(...shown.map(work => {
    const photo = element('img');
    photo.src = '/api/works/' + work.id + '/thumb';
    photo.alt = '';
    photo.loading = 'lazy';
    const card = element('button', 'work-card', element('div', 'work-visual', photo, pill(statuses[work.status], work.status)),
      element('span', 'work-card-body', element('strong', '', work.title || '未命名作品'),
        element('span', 'work-card-meta', element('span', '', `${work.name} · ${work.student}`),
          element('b', '', work.report ? `${work.report.total} 分` : '评阅'))));
    card.type = 'button';
    card.addEventListener('click', () => openReview(work));
    return card;
  }));
}

function renderSettings() {
  const { task } = board;
  if (!task) {
    $('settingsBody').replaceChildren(element('p', '', '创建作业后可在这里查看配置。'));
    return;
  }
  const modes = element('select');
  modes.setAttribute('aria-label', '发布方式');
  for (const [value, name] of [['manual', '教师确认后发布'], ['auto', '保存评分时自动发布']]) {
    const option = element('option', '', name);
    option.value = value;
    option.selected = task.mode === value;
    modes.append(option);
  }
  modes.addEventListener('change', async () => {
    modes.disabled = true;
    try {
      await api('/api/tasks/' + task.id + '/mode', json('POST', { mode: modes.value }));
      toast('发布方式已更新');
      await loadBoard();
    } catch (error) {
      modes.value = task.mode;
      toast(error.message);
    } finally {
      modes.disabled = false;
    }
  });
  const formats = task.formats.map(format => formatNames[format]).join('、');
  const fields = ['姓名、学号', task.titleRequired ? '作品名称必填' : '作品名称选填',
    task.noteEnabled ? '创作说明选填' : ''].filter(Boolean).join(' · ');
  const checks = [task.minWidth ? `宽度 ≥ ${task.minWidth} px` : '',
    task.minHeight ? `高度 ≥ ${task.minHeight} px` : '',
    task.transparency ? 'PNG 含透明像素' : ''].filter(Boolean);
  $('settingsBody').replaceChildren(element('div', 'settings-grid',
    element('section', '', element('h3', '', '提交与发布'),
      element('p', '', task.phase === 'preclass' ? '课前作业' : '课堂作品'),
      element('p', '', `${formats} · 单张 ≤ 20 MB\n${fields}`),
      element('p', '', checks.length ? '过程性检查 · ' + checks.join('、') : '未设置额外过程性检查'),
      element('p', '', '保存目录 · ' + (task.storage || board.defaultStorage)),
      element('label', '', '发布方式', modes),
      element('small', '', '自动发布应用于之后保存的评分。待发布记录可以批量发布。'),
      element('div', 'actions', button(task.started ? '复制为新作业' : '编辑设置', 'secondary small',
        () => openSetup(task, task.started), task.started ? 'copy' : 'sliders'))),
    element('section', '', element('h3', '', `评分标准 · 达标线 ${task.threshold} 分`),
      element('div', 'settings-rubric', ...task.rubric.map(row => rubricLine(row.name, `${row.max} 分`, row.description))))));
}

function input(name, type, value, settings) {
  const field = element('input');
  field.name = name;
  field.type = type;
  field.value = value ?? '';
  Object.assign(field, settings);
  return field;
}

function addRubricRow(row = {}) {
  const remove = element('button', 'icon-button', icon('close'));
  remove.type = 'button';
  remove.setAttribute('aria-label', '移除此评分项');
  remove.addEventListener('click', () => {
    remove.closest('.rubric-row').remove();
    updateRubricTotal();
  });
  $('rubricRows').append(element('div', 'rubric-row',
    element('label', '', '维度名称', input('dimension', 'text', row.name, { maxLength: 24, required: true })),
    element('label', '', '满分', input('max', 'number', row.max, { min: 1, max: 100, required: true })),
    remove,
    element('label', 'rubric-description', '评分要点', input('description', 'text', row.description, { maxLength: 300, required: true })),
  ));
  updateRubricTotal();
}

function updateRubricTotal() {
  const rows = [...$('rubricRows').children];
  const total = rows.reduce((sum, row) => sum + Number(row.querySelector('[name=max]').value), 0);
  $('rubricTotal').textContent = `满分合计 ${total} / 100`;
  $('rubricTotal').className = total === 100 ? 'valid' : 'invalid';
  $('addRubric').disabled = rows.length >= 8;
  for (const row of rows) row.querySelector('button').disabled = rows.length === 1;
}

function openSetup(task = null, duplicate = false) {
  setupId = duplicate ? null : task?.id;
  $('setupTitle').textContent = duplicate ? '复制为新作业' : task ? '编辑作业' : '新建作业';
  const fields = setupForm.elements;
  fields.title.value = task ? task.title + (duplicate ? '（副本）' : '') : '';
  if (duplicate) fields.title.value = fields.title.value.slice(0, 70);
  fields.group.value = task?.group ?? board.task?.group ?? '';
  fields.prompt.value = task?.prompt ?? '';
  fields.phase.value = task?.phase ?? 'class';
  $('templatePreset').value = '';
  fields.storage.value = task?.storage ?? '';
  fields.storage.placeholder = board.defaultStorage || '留空使用项目默认目录';
  for (const format of ['jpg', 'png']) fields[format].checked = task?.formats.includes(format) ?? true;
  fields.titleRequired.checked = task?.titleRequired ?? true;
  fields.noteEnabled.checked = task?.noteEnabled ?? true;
  fields.transparency.checked = task?.transparency ?? false;
  fields.minWidth.value = task?.minWidth ?? 0;
  fields.minHeight.value = task?.minHeight ?? 0;
  fields.threshold.value = task?.threshold ?? 62;
  fields.mode.value = task?.mode ?? 'manual';
  $('rubricRows').replaceChildren();
  for (const row of task?.rubric || preset) addRubricRow(row);
  message('setupError');
  $('setupDialog').showModal();
}

function setupPayload() {
  const fields = setupForm.elements;
  const rubric = [...$('rubricRows').children].map(row => ({
    name: row.querySelector('[name=dimension]').value,
    max: Number(row.querySelector('[name=max]').value),
    description: row.querySelector('[name=description]').value,
  }));
  return {
    title: fields.title.value, group: fields.group.value, prompt: fields.prompt.value,
    storage: fields.storage.value, formats: ['jpg', 'png'].filter(format => fields[format].checked),
    titleRequired: fields.titleRequired.checked, noteEnabled: fields.noteEnabled.checked,
    threshold: Number(fields.threshold.value), rubric, mode: fields.mode.value,
    minWidth: Number(fields.minWidth.value), minHeight: Number(fields.minHeight.value),
    transparency: fields.transparency.checked,
    phase: fields.phase.value,
  };
}

setupForm.addEventListener('submit', async event => {
  event.preventDefault();
  const payload = setupPayload();
  const trigger = event.submitter;
  trigger.disabled = true;
  try {
    const task = await api('/api/tasks' + (setupId ? '/' + setupId : ''), json(setupId ? 'PUT' : 'POST', payload));
    $('setupDialog').close();
    selectTask(task.id);
    toast('作业设置已保存');
  } catch (error) {
    message('setupError', error.message);
  } finally {
    trigger.disabled = false;
  }
});

async function receive() {
  if (receivingBusy) return;
  const { task, tasks } = board;
  if (!task) return openSetup();
  const current = tasks.find(item => item.receiving && item.id !== task.id);
  if (!task.receiving && current && !window.confirm(`开始接收后，「${current.title}」将停止接收。继续吗？`)) return;
  receivingBusy = true;
  $('receive').disabled = true;
  try {
    await api(taskPath('/receive'), json('POST', { receiving: !task.receiving }));
    await loadBoard();
    toast(task.receiving ? '已停止接收新作品' : '已开始接收作品');
  } catch (error) {
    toast(error.message);
  } finally {
    receivingBusy = false;
    $('receive').disabled = false;
  }
}

function openShare() {
  const { task, links } = board;
  const rows = links.map(({ adapter, url }) => {
    const href = url + '/?task=' + task.id;
    const anchor = element('a', '', href);
    anchor.href = href;
    anchor.target = '_blank';
    anchor.rel = 'noopener';
    return element('div', 'share-row', element('strong', '', adapter), anchor,
      element('div', 'actions', button('复制地址', 'secondary small', () => copyText(href), 'copy')));
  });
  $('shareLinks').replaceChildren(...rows);
  $('shareDialog').showModal();
}

function openReview(work) {
  const task = board.task;
  viewing = { work, task };
  $('reviewTitle').textContent = work.title || '未命名作品';
  $('reviewMeta').textContent = `${work.name} · ${work.student} · ${time(work.created)}`;
  const full = '/api/works/' + work.id + '/original';
  $('reviewImage').src = full;
  $('reviewImageLink').href = full;
  $('reviewImageLink').setAttribute('aria-label', '在新标签页查看原图');
  const file = element('a', 'button secondary small', icon('download'), '下载原图');
  file.href = full;
  file.download = (work.title || work.student) + '.' + work.format;
  const facts = element('div', 'facts', element('span', '', `${work.format.toUpperCase()} · ${work.width} × ${work.height} px`),
    element('div', 'actions', file));
  facts.lastChild.style.justifyContent = 'start';
  if (work.note) facts.append(element('p', '', work.note));
  const visibleTask = { ...task, ...board.classroom?.policy };
  const checks = technicalChecks(visibleTask, work);
  if (checks) facts.append(checks);
  $('fileFacts').replaceChildren(facts);
  $('reviewState').className = 'pill ' + work.status;
  $('reviewState').textContent = statuses[work.status];
  $('reviewRows').replaceChildren(...task.rubric.map((row, index) => {
    const previous = work.report?.items[index];
    const comment = element('textarea');
    comment.name = 'feedback';
    comment.rows = 2;
    comment.maxLength = 450;
    comment.value = previous?.feedback || '';
    return element('div', 'score-row', element('h3', '', row.name), element('small', '', row.description),
      element('label', '', `得分 / ${row.max}`, input('points', 'number', previous?.points,
        { min: 0, max: row.max, required: true, 'ariaLabel': row.name + '得分' })),
      element('label', '', '单项评语（选填）', comment));
  }));
  reviewForm.elements.summary.value = work.report?.summary || '';
  reviewForm.elements.reflection.value = work.report?.reflection || 'unchecked';
  $('reflectionField').hidden = !visibleTask.visualChecks;
  $('saveDraft').hidden = work.status === 'published' || task.mode === 'auto';
  $('savePublish').textContent = work.status === 'published' ? '更新已发布成绩' :
    task.mode === 'auto' ? '保存并发布' : '确认并发布';
  message('reviewError');
  reviewTotal();
  $('reviewDialog').showModal();
  loadReviewExtras(task, work);
}

async function loadReviewExtras(task, work) {
  const host = $('reviewExtras');
  host.replaceChildren();
  try {
    const detail = await classroomPost(task, { op: 'work', id: work.id });
    if (!$('reviewDialog').open || viewing?.work !== work) return;
    const checked = board.classroom?.progress.find(item => item.id === work.id)?.exhibit;
    host.append(button(checked ? '从作品展撤下' : '选入匿名作品展', 'secondary small', async () => {
      try {
        await classroomPost(task, { op: 'exhibit', id: work.id, media: work.media, enabled: !checked });
        await loadBoard();
        await loadReviewExtras(task, work);
      } catch (error) { toast(error.message); }
    }));
    const compare = comparison(task, detail.history, { ...work, ...detail }, (img, media) => {
      img.src = media === work.media ? '/api/works/' + work.id + '/original' :
        classroomPath(task) + '/version/' + work.id + '/' + media;
    });
    if (detail.explanation) host.append(element('p', '', '修改说明 · ' + detail.explanation));
    if (compare) host.append(compare);
    const peers = reviewSummary(task, detail.peer);
    if (peers) host.append(peers);
  } catch (error) { toast(error.message); }
}

function reviewTotal() {
  const scores = [...reviewForm.querySelectorAll('[name=points]')];
  $('reviewTotal').textContent = scores.every(field => field.value !== '' && field.validity.valid) ?
    scores.reduce((sum, field) => sum + Number(field.value), 0) + ' / 100' : '—';
}

reviewForm.addEventListener('submit', async event => {
  event.preventDefault();
  const work = viewing.work;
  const items = [...$('reviewRows').children].map(row => ({
    points: Number(row.querySelector('[name=points]').value),
    feedback: row.querySelector('[name=feedback]').value,
  }));
  $('saveDraft').disabled = true;
  $('savePublish').disabled = true;
  try {
    const result = await api('/api/works/' + work.id + '/review', json('PUT', {
      revision: work.revision, items, summary: reviewForm.elements.summary.value,
      reflection: reviewForm.elements.reflection.value,
      publish: event.submitter?.value === 'publish',
    }));
    $('reviewDialog').close();
    toast(result.published ? '学生已可查看本次成绩' : '评分已保存，等待发布');
    await loadBoard();
  } catch (error) {
    message('reviewError', error.message);
  } finally {
    $('saveDraft').disabled = false;
    $('savePublish').disabled = false;
  }
});

async function batchPublish() {
  const pending = board.works.filter(work => work.status === 'reviewed').length;
  if (!pending || !window.confirm(`发布 ${pending} 份已评分的作品？发布后学生可查看各自结果。`)) return;
  $('batch').disabled = true;
  try {
    const result = await api(taskPath('/publish'), json('POST'));
    toast(`已发布 ${result.published} 份成绩`);
    await loadBoard();
  } catch (error) {
    toast(error.message);
  } finally {
    $('batch').disabled = !board.works.some(work => work.status === 'reviewed');
  }
}

function exportCsv() {
  const { task, works } = board;
  const header = ['学号', '姓名', '作品名称', '提交时间', '状态', '总分', '等级', '达标结论',
    ...task.rubric.flatMap(item => [item.name + '得分', item.name + '评语']), '整体评语'];
  const rows = works.map(work => [work.student, work.name, work.title, new Date(work.created).toLocaleString('zh-CN'),
    statuses[work.status], work.report?.total ?? '', work.report?.grade || '',
    work.report ? work.report.passed ? '达标' : '未达标' : '',
    ...task.rubric.flatMap((_, index) => [work.report?.items[index].points ?? '', work.report?.items[index].feedback || '']),
    work.report?.summary || '']);
  const value = field => {
    let text = String(field);
    if (typeof field === 'string' && /^[\s\uFEFF]*[=+\-@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const csv = [header, ...rows].map(row => row.map(value).join(',')).join('\r\n');
  const href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const anchor = element('a');
  anchor.href = href;
  anchor.download = task.title + '-成绩表.csv';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(href), 3000);
}

$('newTask').addEventListener('click', () => openSetup());
$('taskSelect').addEventListener('change', event => selectTask(event.target.value));
$('receive').addEventListener('click', receive);
$('share').addEventListener('click', openShare);
$('search').addEventListener('input', renderWorks);
$('sort').addEventListener('change', renderWorks);
$('batch').addEventListener('click', batchPublish);
$('export').addEventListener('click', exportCsv);
$('addRubric').addEventListener('click', () => addRubricRow());
$('rubricRows').addEventListener('input', updateRubricTotal);
$('reviewRows').addEventListener('input', reviewTotal);
$('reviewDialog').addEventListener('close', () => $('reviewImage').removeAttribute('src'));
for (const [key, template] of Object.entries(templates)) {
  const option = element('option', '', template.title);
  option.value = key;
  $('templatePreset').append(option);
}

function fillTemplate(source) {
  if (!source || !Array.isArray(source.rubric) || source.rubric.length < 1 || source.rubric.length > 8 ||
      source.rubric.some(item => !item || typeof item.name !== 'string' || typeof item.description !== 'string' ||
        !Number.isInteger(item.max) || item.max < 1 || item.max > 100) ||
      source.rubric.reduce((sum, item) => sum + item.max, 0) !== 100) {
    throw new Error('模板须包含 1 至 8 项评分标准，满分合计 100 分。');
  }
  const fields = setupForm.elements;
  fields.title.value = typeof source.title === 'string' ? source.title.slice(0, 70) : '';
  fields.prompt.value = typeof source.prompt === 'string' ? source.prompt.slice(0, 2000) : '';
  fields.phase.value = source.phase === 'preclass' ? 'preclass' : 'class';
  fields.threshold.value = Number.isInteger(source.threshold) ? source.threshold : 62;
  fields.mode.value = source.mode === 'auto' ? 'auto' : 'manual';
  const formats = Array.isArray(source.formats) ? source.formats : ['jpg', 'png'];
  for (const key of ['jpg', 'png']) fields[key].checked = formats.includes(key);
  for (const key of ['titleRequired', 'noteEnabled']) fields[key].checked = source[key] !== false;
  fields.transparency.checked = source.transparency === true;
  for (const key of ['minWidth', 'minHeight']) fields[key].value = Number.isInteger(source[key]) ? source[key] : 0;
  $('rubricRows').replaceChildren();
  for (const row of source.rubric) addRubricRow(row);
}

$('templatePreset').addEventListener('change', event => {
  const template = templates[event.target.value];
  if (template) fillTemplate({ ...template, rubric: template.rubric.map(([name, max, description]) => ({ name, max, description })) });
});
$('importTemplate').addEventListener('click', () => $('templateFile').click());
$('templateFile').addEventListener('change', async event => {
  const [file] = event.target.files;
  if (!file) return;
  try {
    if (file.size > 65000) throw new Error('模板文件过大。');
    const data = JSON.parse(await file.text());
    if (data.version !== 1) throw new Error('请使用版本 1 的 JSON 作业模板。');
    fillTemplate(data);
    $('templatePreset').value = '';
    message('setupError');
    toast('已导入模板，请核对标准后保存');
  } catch (error) {
    message('setupError', error instanceof SyntaxError ? '模板 JSON 无法读取。' : error.message);
  } finally { event.target.value = ''; }
});
$('exportTemplate').addEventListener('click', () => {
  const { group, storage, ...config } = setupPayload();
  try { if (!config.title.trim() || config.rubric.some(row => !row.name.trim() || !row.description.trim()) ||
    !config.rubric.length || config.rubric.reduce((sum, row) => sum + row.max, 0) !== 100) throw new Error('请填写作业名称和完整的评分标准。'); }
  catch (error) { message('setupError', error.message); return; }
  const href = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, ...config }, null, 2)], { type: 'application/json' }));
  const anchor = element('a');
  anchor.href = href;
  anchor.download = config.title + '-作业模板.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(href), 3000);
});
$('prepPrompt').addEventListener('click', () => copyText(
  '请为中职 Photoshop 游戏美术课起草一个作业模板。先明确一个可观察的学习目标，再用 3–5 项可观察标准评分，整数满分合计 100。给出初稿任务和改稿提示。只使用虚构案例。请仅输出 JSON，字段为 version（数字 1）、title、phase（class 或 preclass）、prompt、formats（jpg 或 png 的数组）、threshold（0–100 整数）、rubric（每项包含 name、max、description）。内容由教师核对后才用于课堂。',
));
for (const control of document.querySelectorAll('[data-close]')) {
  control.addEventListener('click', () => control.closest('dialog').close());
}
for (const control of $('statusFilters').querySelectorAll('button')) {
  control.addEventListener('click', () => {
    filter = control.dataset.filter;
    renderWorks();
  });
}
for (const link of document.querySelectorAll('[data-nav]')) {
  link.addEventListener('click', () => {
    document.querySelector('.rail-link.current')?.classList.remove('current');
    link.classList.add('current');
    $('breadcrumb').textContent = link.textContent.trim();
  });
}
renderBoard();
loadBoard();
setInterval(() => {
  if (!document.hidden) loadBoard();
}, 4500);
