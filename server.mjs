import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { createClassroom } from './classroom.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env.PS_DATA_DIR || path.join(root, '.classroom'));
const defaultStorage = path.join(dataDir, 'works');
const maxBytes = 20 * 1024 * 1024;
const teacherPort = port(process.env.PS_TEACHER_PORT, 8021);
const studentPort = port(process.env.PS_STUDENT_PORT, 8020);
if (teacherPort === studentPort) throw new Error('Teacher and student ports must differ.');

function port(value, fallback) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error('Invalid port.');
  return number;
}

mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'classroom.sqlite'));
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS assignments (
    id TEXT PRIMARY KEY, config TEXT NOT NULL, created TEXT NOT NULL,
    receiving INTEGER NOT NULL DEFAULT 0, started INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_receiving ON assignments(receiving) WHERE receiving = 1;
  CREATE TABLE IF NOT EXISTS submissions (
    id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES assignments(id),
    student TEXT NOT NULL, student_key TEXT NOT NULL, name TEXT NOT NULL,
    title TEXT NOT NULL, note TEXT NOT NULL, receipt TEXT NOT NULL UNIQUE,
    format TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
    transparent INTEGER NOT NULL, created TEXT NOT NULL, report TEXT,
    published TEXT, revision INTEGER NOT NULL DEFAULT 0,
    UNIQUE(task, student_key)
  );
`);

const query = {
  allTasks: db.prepare('SELECT * FROM assignments ORDER BY created DESC'),
  task: db.prepare('SELECT * FROM assignments WHERE id=?'),
  active: db.prepare('SELECT * FROM assignments WHERE receiving=1'),
  addTask: db.prepare('INSERT INTO assignments (id, config, created) VALUES (?, ?, ?)'),
  updateTask: db.prepare('UPDATE assignments SET config=? WHERE id=?'),
  pauseAll: db.prepare('UPDATE assignments SET receiving=0 WHERE receiving=1'),
  start: db.prepare('UPDATE assignments SET receiving=1, started=1 WHERE id=?'),
  pause: db.prepare('UPDATE assignments SET receiving=0 WHERE id=?'),
  allWorks: db.prepare('SELECT * FROM submissions WHERE task=? ORDER BY created DESC'),
  work: db.prepare('SELECT * FROM submissions WHERE id=?'),
  studentWork: db.prepare('SELECT * FROM submissions WHERE task=? AND student_key=?'),
  receipt: db.prepare('SELECT * FROM submissions WHERE receipt=?'),
  insert: db.prepare(`INSERT INTO submissions
    (id, task, student, student_key, name, title, note, receipt, format, width, height, transparent, created)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  review: db.prepare('UPDATE submissions SET report=?, published=?, revision=revision+1 WHERE id=?'),
  publish: db.prepare('UPDATE submissions SET published=?, revision=revision+1 WHERE id=? AND report IS NOT NULL AND published IS NULL'),
  publishAll: db.prepare('UPDATE submissions SET published=?, revision=revision+1 WHERE task=? AND report IS NOT NULL AND published IS NULL'),
};

function transaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireThat(condition, message, status = 400) {
  if (!condition) throw new HttpError(status, message);
}

function string(value, label, max, required = false) {
  requireThat(typeof value === 'string', `${label}格式有误。`);
  const clean = value.trim();
  requireThat(clean.length <= max && (!required || clean.length > 0), required ?
    `请填写${label}，最多 ${max} 个字符。` : `${label}最多 ${max} 个字符。`);
  return clean;
}

function integer(value, low, high, label) {
  requireThat(Number.isInteger(value) && value >= low && value <= high,
    `${label}须为 ${low} 至 ${high} 的整数。`);
  return value;
}

function mode(value) {
  requireThat(value === 'manual' || value === 'auto', '请选择成绩发布方式。');
  return value;
}

const now = () => new Date().toISOString();
const tokenPattern = /^[a-f0-9]{32}$/;
const digest = value => createHash('sha256').update(value).digest('hex');

function taskFrom(row) {
  return row && { ...JSON.parse(row.config), id: row.id, created: row.created,
    receiving: Boolean(row.receiving), started: Boolean(row.started) };
}

function findTask(id) {
  const task = taskFrom(query.task.get(id));
  requireThat(task, '未找到该作业。', 404);
  return task;
}

function findWork(id) {
  const work = query.work.get(id);
  requireThat(work, '未找到该作品。', 404);
  return work;
}

function studentTask(task) {
  const { id, title, group, prompt, rubric, formats, titleRequired, noteEnabled,
    threshold, minWidth, minHeight, transparency, receiving } = task;
  return { id, title, group, prompt, rubric, formats, titleRequired, noteEnabled,
    threshold, minWidth, minHeight, transparency, receiving, maxMB: maxBytes / 1024 ** 2,
    phase: task.phase || 'class', ...classroom.publicSettings(task.id) };
}

function grade(total) {
  if (total >= 88) return '优秀';
  if (total >= 75) return '良好';
  if (total >= 62) return '合格档';
  if (total >= 48) return '待提升';
  if (total >= 30) return '需返工';
  return '完成度不足';
}

function reportFrom(work, task) {
  if (!work.report) return null;
  const report = JSON.parse(work.report);
  const total = report.items.reduce((sum, item) => sum + item.points, 0);
  return { ...report, total, grade: grade(total), passed: total >= task.threshold };
}

function workFrom(work, task, showReport = true) {
  return { id: work.id, task: work.task, name: work.name, student: work.student,
    title: work.title, note: work.note, format: work.format, width: work.width,
    height: work.height, transparent: Boolean(work.transparent), created: work.created,
    status: work.published ? 'published' : work.report ? 'reviewed' : 'pending',
    published: work.published, report: showReport ? reportFrom(work, task) : null,
    revision: work.revision, media: work.media || work.id, coverage: work.coverage ?? null };
}

async function configFrom(body) {
  requireThat(Array.isArray(body.rubric) && body.rubric.length >= 1 && body.rubric.length <= 8,
    '请设置 1 至 8 个评分维度。');
  const rubric = body.rubric.map(item => ({
    name: string(item?.name, '评分项名称', 24, true),
    description: string(item?.description, '评分要点', 300, true),
    max: integer(item?.max, 1, 100, '评分项满分'),
  }));
  requireThat(new Set(rubric.map(item => item.name)).size === rubric.length, '评分项名称不能重复。');
  requireThat(rubric.reduce((sum, item) => sum + item.max, 0) === 100, '评分项满分合计须为 100 分。');
  requireThat(Array.isArray(body.formats) && body.formats.length > 0 &&
    body.formats.every(format => ['jpg', 'png'].includes(format)), '请选择 JPG 或 PNG。');
  const requested = string(body.storage, '作品目录', 500);
  requireThat(!requested || path.isAbsolute(requested), '请输入作品目录的完整路径。');
  const storage = requested ? path.resolve(requested) : defaultStorage;
  const config = {
    title: string(body.title, '作业名称', 70, true),
    group: string(body.group, '班级', 45, true),
    prompt: string(body.prompt, '学生提示', 2000),
    storage: requested ? storage : '', rubric, formats: [...new Set(body.formats)],
    threshold: integer(body.threshold, 0, 100, '达标线'),
    mode: mode(body.mode),
    titleRequired: Boolean(body.titleRequired),
    noteEnabled: Boolean(body.noteEnabled),
    minWidth: integer(body.minWidth, 0, 15000, '最低宽度'),
    minHeight: integer(body.minHeight, 0, 15000, '最低高度'),
    transparency: Boolean(body.transparency),
    phase: body.phase === 'preclass' ? 'preclass' : 'class',
  };
  requireThat(!config.transparency || config.formats.includes('png'), '要求透明背景时，请允许提交 PNG。');
  const probe = path.join(storage, `.write-check-${randomUUID()}`);
  try {
    await mkdir(storage, { recursive: true });
    await writeFile(probe, '', { flag: 'wx' });
    await unlink(probe);
  } catch {
    throw new HttpError(400, '无法写入作品目录，请检查路径和文件夹权限。');
  }
  return config;
}

async function readBody(req, limit) {
  const declared = Number(req.headers['content-length']);
  requireThat(!Number.isFinite(declared) || declared <= limit, '请求内容过大。', 413);
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    requireThat(length <= limit, '请求内容过大。', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function parseJson(value) {
  try {
    const result = JSON.parse(value);
    if (result && typeof result === 'object' && !Array.isArray(result)) return result;
  } catch {
    // Malformed request body.
  }
  throw new HttpError(400, '请求数据格式错误。');
}

async function bodyJson(req) {
  requireThat(req.headers['content-type']?.split(';')[0] === 'application/json', '请求须使用 JSON。', 415);
  return parseJson(await readBody(req, 40 * 1024));
}

function fileFor(task, work, variant) {
  const directory = path.join(task.storage || defaultStorage, task.id);
  const media = work.media || work.id;
  return path.join(directory, variant === 'thumb' ? `${media}.thumb.webp` : `${media}.${work.format}`);
}

function retryReceipt(task, studentKey, receipt) {
  const byReceipt = query.receipt.get(receipt);
  if (byReceipt?.task === task.id && byReceipt.student_key === studentKey) return byReceipt;
  requireThat(!query.studentWork.get(task.id, studentKey), '这个学号已提交，请使用原查询码查看结果。', 409);
  requireThat(!byReceipt, '查询码冲突，请刷新页面后重试。', 409);
  return null;
}

let uploads = 0;
async function submit(req) {
  requireThat(uploads < 8, '当前提交人数较多，请稍后重试。', 503);
  uploads++;
  try {
    let metadata;
    try {
      metadata = parseJson(decodeURIComponent(req.headers['x-submission'] || ''));
    } catch {
      throw new HttpError(400, '提交信息格式错误。');
    }
    const task = findTask(string(metadata.task, '作业编号', 40, true));
    requireThat(task.started, '这项作业尚未开放。', 404);
    requireThat(typeof metadata.receipt === 'string' && tokenPattern.test(metadata.receipt), '查询码格式错误。');
    const receipt = digest(metadata.receipt);
    const edit = typeof metadata.change === 'string' ? metadata.change : '';
    requireThat(!edit || tokenPattern.test(edit), '改稿编号无效。');
    const owner = edit ? workByReceipt(metadata.receipt) : null;
    requireThat(!owner || owner.task === task.id, '查询码不属于该作业。', 403);
    const student = owner?.student ?? string(metadata.student, '学号', 32, true);
    const studentKey = student.normalize('NFKC').toLowerCase();
    const name = owner?.name ?? string(metadata.name, '姓名', 32, true);
    const title = owner?.title ?? string(metadata.title, '作品名称', 72, task.titleRequired);
    const note = owner?.note ?? (task.noteEnabled ? string(metadata.note, '创作说明', 350) : '');
    const existing = retryReceipt(task, studentKey, receipt);
    const explanation = edit ? string(metadata.explanation, '修改说明', 250, true) : '';
    if (existing && (!edit || existing.change_key === edit)) return { id: existing.id, created: existing.created };
    if (edit) classroom.checkRevision(task, existing, metadata.expected);
    requireThat(task.receiving, '此作业已停止接收。', 409);
    const mime = req.headers['content-type'];
    requireThat(mime === 'image/jpeg' || mime === 'image/png' || mime === 'application/octet-stream',
      '请选择 JPG 或 PNG 图片。', 415);
    const input = await readBody(req, maxBytes);
    let properties;
    let thumbnail;
    let transparent = false;
    let coverage = null;
    try {
      const image = sharp(input, { limitInputPixels: 40000000, failOn: 'warning' });
      properties = await image.metadata();
      requireThat(properties.format === 'png' || properties.format === 'jpeg', '文件实际格式须为 JPG 或 PNG。', 415);
      requireThat((properties.pages || 1) === 1, '请提交单张静态 JPG 或 PNG。', 415);
      const format = properties.format === 'jpeg' ? 'jpg' : 'png';
      requireThat(task.formats.includes(format), '文件格式不在本次作业允许范围内。', 415);
      thumbnail = await image.clone().autoOrient().resize({
        width: 560, height: 420, fit: 'inside', withoutEnlargement: true,
      }).webp({ quality: 82 }).toBuffer();
      if (properties.hasAlpha) {
        const alpha = (await image.stats()).channels.at(-1);
        transparent = alpha.min < 255;
        if (transparent) {
          const { data, info } = await image.clone().autoOrient().resize({ width: 512, height: 512,
            fit: 'inside', withoutEnlargement: true }).ensureAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
          let left = info.width, top = info.height, right = -1, bottom = -1;
          for (let y = 0; y < info.height; y++) {
            for (let x = 0; x < info.width; x++) {
              if (data[(y * info.width + x) * info.channels + info.channels - 1] < 128) continue;
              left = Math.min(left, x); right = Math.max(right, x);
              top = Math.min(top, y); bottom = Math.max(bottom, y);
            }
          }
          coverage = right < 0 ? 0 : Math.round(100 * Math.max((right-left+1)/info.width, (bottom-top+1)/info.height));
        }
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(422, '图片无法读取。请重新导出静态 JPG 或 PNG，像素数不超过 4000 万。');
    }
    const work = { id: randomUUID(), created: now(), format: properties.format === 'jpeg' ? 'jpg' : 'png' };
    const { width, height } = properties.autoOrient || properties;
    const imagePath = fileFor(task, work, 'original');
    const thumbPath = fileFor(task, work, 'thumb');
    let stored = false;
    try {
      await mkdir(path.dirname(imagePath), { recursive: true });
      await writeFile(imagePath, input, { flag: 'wx' });
      await writeFile(thumbPath, thumbnail, { flag: 'wx' });
      const result = transaction(() => {
        const latest = findTask(task.id);
        const retry = retryReceipt(latest, studentKey, receipt);
        if (retry && (!edit || retry.change_key === edit)) return { id: retry.id, created: retry.created };
        requireThat(latest.receiving, '作业已停止接收，本次图片未提交。', 409);
        if (edit) {
          classroom.checkRevision(latest, retry, metadata.expected);
          classroom.replace(retry, work, { width, height, transparent, coverage, explanation, edit });
          return { id: retry.id, created: work.created, media: work.id };
        }
        query.insert.run(work.id, task.id, student, studentKey, name, title, note, receipt,
          work.format, width, height, Number(transparent), work.created);
        classroom.recordCoverage(work.id, coverage);
        return { id: work.id, created: work.created };
      });
      stored = (result.media || result.id) === work.id;
      return result;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      console.error('Submission storage error:', error);
      throw new HttpError(507, '作品写入失败，请联系老师检查保存目录和磁盘空间。');
    } finally {
      if (!stored) await Promise.allSettled([unlink(imagePath), unlink(thumbPath)]);
    }
  } finally {
    uploads--;
  }
}

function workByReceipt(token) {
  requireThat(typeof token === 'string' && tokenPattern.test(token), '请输入提交成功后获得的 32 位查询码。');
  const work = query.receipt.get(digest(token));
  requireThat(work, '找不到提交记录，请核对查询码。', 404);
  return work;
}

function saveReview(work, body) {
  const task = findTask(work.task);
  requireThat(work.revision === body.revision, '这份成绩刚刚发生变化，请关闭详情后重新打开。', 409);
  requireThat(Array.isArray(body.items) && body.items.length === task.rubric.length, '请填写各项评分。');
  const items = body.items.map((item, index) => ({
    points: integer(item?.points, 0, task.rubric[index].max, task.rubric[index].name),
    feedback: string(item?.feedback, '单项评语', 450),
  }));
  const reflection = ['pass', 'fail', 'unchecked'].includes(body.reflection) ? body.reflection : 'unchecked';
  const report = JSON.stringify({ items, summary: string(body.summary, '整体评语', 1200), reflection });
  const publish = body.publish === true || task.mode === 'auto';
  query.review.run(report, work.published || (publish ? now() : null), work.id);
  return workFrom(findWork(work.id), task);
}

function networkUrls() {
  const seen = new Set();
  const urls = [];
  for (const [adapter, addresses] of Object.entries(networkInterfaces())) {
    for (const info of addresses) {
      if (info.family !== 'IPv4' || info.internal || /^(169\.254\.|198\.(18|19)\.)/.test(info.address) ||
          seen.has(info.address)) continue;
      if (!/^10\.|^172\.(1[6-9]|2\d|3[01])\.|^192\.168\./.test(info.address)) continue;
      seen.add(info.address);
      urls.push({ adapter, url: `http://${info.address}:${studentPort}` });
    }
  }
  urls.push({ adapter: '本机测试', url: `http://127.0.0.1:${studentPort}` });
  return urls;
}

const staticFiles = new Map([
  ['/favicon.png', ['favicon.png', 'image/png']],
  ['/layout.css', ['layout.css', 'text/css']],
  ['/common.js', ['common.js', 'text/javascript']],
  ['/teacher.js', ['teacher.js', 'text/javascript', 'teacher']],
  ['/student.js', ['student.js', 'text/javascript', 'student']],
  ['/classroom.js', ['classroom.js', 'text/javascript']],
]);

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function imageResponse(res, work, variant) {
  const task = findTask(work.task);
  let bytes;
  try {
    bytes = await readFile(fileFor(task, work, variant));
  } catch {
    throw new HttpError(404, '找不到本地图片，请检查作业保存目录。');
  }
  const mime = variant === 'thumb' ? 'image/webp' : work.format === 'jpg' ? 'image/jpeg' : 'image/png';
  return send(res, 200, bytes, mime);
}

const classroom = createClassroom({ db, query, requireThat, findTask, findWork, workByReceipt, workFrom,
  imageResponse, bodyJson, string, integer, now, randomUUID, transaction });

async function teacherApi(req, url, res) {
  const { pathname } = url;
  const method = req.method;
  if (pathname.startsWith('/api/classroom/')) return classroom.teacher(req, url, res);
  if (method === 'GET' && pathname === '/api/board') {
    const tasks = query.allTasks.all().map(taskFrom);
    const task = url.searchParams.get('task') ? findTask(url.searchParams.get('task')) :
      tasks.find(item => item.receiving) || tasks[0];
    return { tasks, task: task || null, works: task ? query.allWorks.all(task.id).map(work => workFrom(work, task)) : [],
      links: networkUrls(), defaultStorage, classroom: task ? classroom.overview(task) : null,
      preclass: classroom.preclassBoard() };
  }
  if (method === 'POST' && pathname === '/api/tasks') {
    const config = await configFrom(await bodyJson(req));
    const id = randomUUID();
    query.addTask.run(id, JSON.stringify(config), now());
    return findTask(id);
  }
  const taskRoute = /^\/api\/tasks\/([a-f0-9-]+)(?:\/(receive|mode|publish))?$/.exec(pathname);
  if (taskRoute) {
    const task = findTask(taskRoute[1]);
    const action = taskRoute[2];
    if (method === 'PUT' && !action) {
      requireThat(!task.started, '首次开放后评分标准已锁定，可用“复制为新作业”调整。', 409);
      const config = await configFrom(await bodyJson(req));
      requireThat(!findTask(task.id).started, '作业已开放，评分标准已锁定。', 409);
      query.updateTask.run(JSON.stringify(config), task.id);
      return findTask(task.id);
    }
    if (method === 'POST' && action === 'receive') {
      const { receiving } = await bodyJson(req);
      requireThat(typeof receiving === 'boolean', '接收状态有误。');
      transaction(() => {
        if (receiving) {
          query.pauseAll.run();
          query.start.run(task.id);
        } else {
          query.pause.run(task.id);
        }
      });
      return findTask(task.id);
    }
    if (method === 'POST' && action === 'mode') {
      const next = mode((await bodyJson(req)).mode);
      const config = JSON.parse(query.task.get(task.id).config);
      query.updateTask.run(JSON.stringify({ ...config, mode: next }), task.id);
      return findTask(task.id);
    }
    if (method === 'POST' && action === 'publish') {
      await bodyJson(req);
      return { published: query.publishAll.run(now(), task.id).changes };
    }
  }
  const workRoute = /^\/api\/works\/([a-f0-9-]+)(?:\/(thumb|original|review|publish))?$/.exec(pathname);
  if (workRoute) {
    const work = findWork(workRoute[1]);
    const action = workRoute[2];
    if (method === 'GET' && !action) return workFrom(work, findTask(work.task));
    if (method === 'GET' && (action === 'thumb' || action === 'original')) {
      await imageResponse(res, work, action);
      return;
    }
    if (method === 'PUT' && action === 'review') {
      const body = await bodyJson(req);
      return saveReview(findWork(work.id), body);
    }
    if (method === 'POST' && action === 'publish') {
      await bodyJson(req);
      const latest = findWork(work.id);
      requireThat(latest.report, '请先保存评分。', 409);
      query.publish.run(now(), work.id);
      return workFrom(findWork(work.id), findTask(work.task));
    }
  }
  throw new HttpError(404, '找不到此教师端功能。');
}

async function studentApi(req, url, res) {
  const { pathname } = url;
  if (pathname.startsWith('/api/classroom/')) return classroom.student(req, url, res);
  if (req.method === 'GET' && pathname === '/api/assignment') {
    const id = url.searchParams.get('task');
    const task = id ? findTask(id) : taskFrom(query.active.get());
    return { task: task?.started ? studentTask(task) : null };
  }
  if (req.method === 'POST' && pathname === '/api/submit') return submit(req);
  if (req.method === 'POST' && pathname === '/api/result') {
    const { receipt } = await bodyJson(req);
    const work = workByReceipt(receipt);
    const task = findTask(work.task);
    const result = work.published ? workFrom(work, task) : {
      name: work.name, title: work.title, created: work.created, status: 'pending', report: null,
    };
    return { work: { ...result, media: work.media || work.id, number: classroom.versionNumber(work.id),
        explanation: work.explanation || '' },
      history: classroom.history(work, true), peer: classroom.peerSummary(work), task: studentTask(task) };
  }
  if (req.method === 'GET' && pathname === '/api/my-image') {
    const token = req.headers.authorization?.replace(/^Bearer /, '');
    const work = workByReceipt(token);
    const version = url.searchParams.get('version');
    await imageResponse(res, version ? classroom.getVersion(work, version) : work, 'thumb');
    return;
  }
  throw new HttpError(404, '找不到此学生端功能。');
}

function handler(role) {
  return async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const host = req.headers.host;
      if (role === 'teacher') {
        requireThat(host === `127.0.0.1:${teacherPort}` || host === `localhost:${teacherPort}`,
          '请在教师电脑访问教师端。', 403);
      }
      if (req.headers.origin) requireThat(req.headers.origin === `http://${host}`, '请在当前页面操作。', 403);
      requireThat(req.headers['sec-fetch-site'] !== 'cross-site' || req.method === 'GET',
        '请在当前页面操作。', 403);
      const url = new URL(req.url, 'http://classroom.local');
      if (url.pathname.startsWith('/api/')) {
        const result = await (role === 'teacher' ? teacherApi(req, url, res) : studentApi(req, url, res));
        if (!res.headersSent) send(res, 200, result);
        return;
      }
      const entry = url.pathname === '/' || url.pathname === (role === 'teacher' ? '/teacher.html' : '/index.html');
      const entryFile = [role === 'teacher' ? 'teacher.html' : 'student.html', 'text/html'];
      const file = entry ? entryFile : staticFiles.get(url.pathname);
      requireThat(req.method === 'GET' && file && (!file[2] || file[2] === role), '页面不存在。', 404);
      const type = file[1].startsWith('text/') ? `${file[1]}; charset=utf-8` : file[1];
      send(res, 200, await readFile(path.join(root, 'public', file[0])), type);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(error);
      if (!res.headersSent && !res.destroyed) {
        send(res, error.status || 500, { error: error.status ? error.message : '服务暂时无法处理请求。' });
      }
      if (!req.complete) req.resume();
    }
  };
}

function listen(role, targetPort, host) {
  return new Promise((resolve, reject) => {
    const server = createServer({ requestTimeout: 90000 }, handler(role));
    server.once('error', reject);
    server.listen(targetPort, host, resolve);
  });
}

try {
  await Promise.all([
    listen('teacher', teacherPort, '127.0.0.1'),
    listen('student', studentPort, '0.0.0.0'),
  ]);
  const teacherUrl = `http://127.0.0.1:${teacherPort}/`;
  const links = networkUrls();
  console.log(`Teacher: ${teacherUrl}`);
  for (const { url, adapter } of links) console.log(`Student: ${url}/  (${adapter})`);
  console.log('Keep this window open during class. Press Ctrl+C to stop.');
  if (process.argv.includes('--open') && process.platform === 'win32') {
    const studentUrl = links.at(-1).url + '/';
    const browser = spawn(process.env.ComSpec || 'cmd.exe',
      ['/d', '/c', 'start', '""', teacherUrl, '&', 'start', '""', studentUrl],
      { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
    browser.on('error', () => console.log('Open the addresses above in a browser.'));
    browser.unref();
  }
} catch (error) {
  console.error(error.code === 'EADDRINUSE' ? `Port already in use: ${error.port}` : error);
  process.exit(1);
}
