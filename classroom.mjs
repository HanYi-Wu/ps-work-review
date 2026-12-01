export function createClassroom({ db, query, requireThat, findTask, findWork, workByReceipt, workFrom,
  imageResponse, bodyJson, string, integer, now, randomUUID, transaction }) {
  const columns = new Set(db.prepare('PRAGMA table_info(submissions)').all().map(row => row.name));
  for (const [name, type] of [['media', 'TEXT'], ['change_key', 'TEXT'], ['coverage', 'INTEGER'], ['explanation', 'TEXT']]) {
    if (!columns.has(name)) db.exec('ALTER TABLE submissions ADD COLUMN ' + name + ' ' + type);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_versions (id TEXT PRIMARY KEY, work TEXT NOT NULL, snapshot TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS version_work ON work_versions(work);
    CREATE TABLE IF NOT EXISTS classroom_settings (task TEXT PRIMARY KEY, settings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS exhibits (work TEXT PRIMARY KEY, media TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS peer_reviews (
      reviewer TEXT NOT NULL, work TEXT NOT NULL, media TEXT NOT NULL, items TEXT NOT NULL, note TEXT NOT NULL,
      PRIMARY KEY(reviewer, work, media)
    );
    CREATE TABLE IF NOT EXISTS discussions (
      id TEXT PRIMARY KEY, task TEXT NOT NULL, kind TEXT NOT NULL, parent TEXT, body TEXT NOT NULL,
      created TEXT NOT NULL, answer TEXT NOT NULL DEFAULT '', closed INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS discussion_task ON discussions(task);
    CREATE TABLE IF NOT EXISTS discussion_votes (item TEXT NOT NULL, actor TEXT NOT NULL, PRIMARY KEY(item, actor));
  `);
  const stmt = sql => db.prepare(sql);
  const config = stmt('SELECT settings FROM classroom_settings WHERE task=?');
  const writeConfig = stmt('INSERT OR REPLACE INTO classroom_settings VALUES(?,?)');
  const versions = stmt('SELECT * FROM work_versions WHERE work=? ORDER BY rowid');
  const version = stmt('SELECT snapshot FROM work_versions WHERE id=? AND work=?');
  const saveVersion = stmt('INSERT INTO work_versions VALUES(?,?,?)');
  const updateMedia = stmt(`UPDATE submissions SET media=?, change_key=?, format=?, width=?, height=?,
    transparent=?, coverage=?, explanation=?, created=?, report=NULL, published=NULL, revision=revision+1 WHERE id=?`);
  const setCoverage = stmt('UPDATE submissions SET coverage=? WHERE id=?');
  const exhibit = stmt('SELECT media FROM exhibits WHERE work=?');
  const exhibitList = stmt(`SELECT s.id, s.media FROM exhibits e JOIN submissions s ON s.id=e.work
    WHERE s.task=? AND e.media=COALESCE(s.media,s.id) ORDER BY s.created`);
  const saveExhibit = stmt('INSERT OR REPLACE INTO exhibits VALUES(?,?)');
  const removeExhibit = stmt('DELETE FROM exhibits WHERE work=?');
  const peer = stmt('SELECT reviewer,items,note FROM peer_reviews WHERE work=? AND media=?');
  const savePeer = stmt('INSERT OR REPLACE INTO peer_reviews VALUES(?,?,?,?,?)');
  const entries = stmt(`SELECT d.*, (SELECT count(*) FROM discussion_votes v WHERE v.item=d.id) AS votes
    FROM discussions d WHERE d.task=? ORDER BY created DESC`);
  const entry = stmt('SELECT * FROM discussions WHERE id=? AND task=?');
  const addEntry = stmt('INSERT INTO discussions (id,task,kind,parent,body,created) VALUES(?,?,?,?,?,?)');
  const moderateEntry = stmt('UPDATE discussions SET answer=?, closed=?, hidden=? WHERE id=?');
  const getVote = stmt('SELECT 1 FROM discussion_votes WHERE item=? AND actor=?');
  const addVote = stmt('INSERT INTO discussion_votes VALUES(?,?)');
  const removeVote = stmt('DELETE FROM discussion_votes WHERE item=? AND actor=?');
  const readCounts = stmt(`SELECT count(*) as submitted, count(report) as reviewed,
    count(published) as published FROM submissions WHERE task=?`);

  function settings(id) {
    const row = config.get(id);
    return { revisions: false, showcase: false, peers: false, discussions: false, visualChecks: false,
      ...(row && JSON.parse(row.settings)) };
  }

  function history(work, publishedOnly) {
    const task = findTask(work.task);
    return versions.all(work.id).map((row, index) => {
      const snapshot = JSON.parse(row.snapshot);
      const data = workFrom(snapshot, task, !publishedOnly || Boolean(snapshot.published));
      return { ...data, explanation: snapshot.explanation || '', number: index + 1 };
    }).filter(row => !publishedOnly || row.published);
  }

  function getVersion(work, id) {
    const row = version.get(id, work.id);
    requireThat(row, '找不到该作品版本。', 404);
    return JSON.parse(row.snapshot);
  }

  function replace(previous, work, data) {
    const media = previous.media || previous.id;
    saveVersion.run(media, previous.id, JSON.stringify(previous));
    updateMedia.run(work.id, data.edit, work.format, data.width, data.height, Number(data.transparent),
      data.coverage, data.explanation, work.created, previous.id);
    removeExhibit.run(previous.id);
  }

  function checkRevision(task, previous, expected) {
    requireThat(settings(task.id).revisions && previous?.published, '教师开放改稿并发布本轮成绩后，才可提交下一版。', 409);
    requireThat((previous.media || previous.id) === expected, '作品已更新，请刷新报告后重试。', 409);
    requireThat(versions.all(previous.id).length < 9, '每项作业最多提交十版作品。', 409);
  }

  function preclassBoard() {
    return query.allTasks.all().flatMap(row => {
      const task = JSON.parse(row.config);
      return task.phase === 'preclass' ? [{ id: row.id, title: task.title, ...readCounts.get(row.id) }] : [];
    });
  }

  function peerSummary(work) {
    if (!settings(work.task).peers) return { count: 0, results: [] };
    const rows = peer.all(work.id, work.media || work.id);
    return { count: rows.length, results: rows.map(row => ({ items: JSON.parse(row.items), note: row.note })) };
  }

  function debates(task, includeHidden = false, actor = '') {
    const rows = entries.all(task);
    const hidden = new Set(rows.filter(row => row.hidden).map(row => row.id));
    return rows.filter(row => includeHidden || (!row.hidden && !hidden.has(row.parent)))
      .map(row => ({ ...row, voted: actor ? Boolean(getVote.get(row.id, actor)) : false }));
  }

  function overview(task) {
    const policy = settings(task.id);
    const works = query.allWorks.all(task.id);
    const progress = works.map(work => {
      const prior = history(work, false);
      const earlier = prior.find(item => item.report);
      const report = workFrom(work, task).report;
      const scores = [...prior.map(item => item.report), report].filter(Boolean);
      return { id: work.id, name: work.name, student: work.student, count: prior.length + 1,
        status: report ? '已评阅' : '待评阅',
        gain: earlier && scores.length > 1 ? scores.at(-1).total - earlier.report.total : null,
        peer: peerSummary(work).count, exhibit: exhibit.get(work.id)?.media === (work.media || work.id) };
    });
    return { policy, progress };
  }

  function readRoute(url) {
    const match = /^\/api\/classroom\/([a-f0-9-]+)(?:\/(thumb|version)\/([a-f0-9-]+)(?:\/([a-f0-9-]+))?)?$/.exec(url.pathname);
    requireThat(match, '找不到此课堂功能。', 404);
    return { task: findTask(match[1]), action: match[2], id: match[3], media: match[4] };
  }

  async function teacher(req, url, res) {
    const { task, action, id, media } = readRoute(url);
    if (req.method === 'GET' && action === 'version') {
      const work = findWork(id);
      requireThat(work.task === task.id, '找不到作业版本。', 404);
      return imageResponse(res, getVersion(work, media), 'original');
    }
    if (req.method === 'GET') return { ...overview(task), entries: debates(task.id, true) };
    requireThat(req.method === 'POST' && !action, '找不到此课堂功能。', 404);
    const body = await bodyJson(req);
    if (body.op === 'settings') {
      const policy = settings(task.id);
      for (const key of Object.keys(policy)) {
        if (typeof body[key] === 'boolean') policy[key] = body[key];
      }
      writeConfig.run(task.id, JSON.stringify(policy));
    } else if (body.op === 'work') {
      const work = findWork(body.id);
      requireThat(work.task === task.id, '找不到作业作品。', 404);
      return { history: history(work, false), explanation: work.explanation || '',
        number: versions.all(work.id).length + 1, peer: peerSummary(work) };
    } else if (body.op === 'exhibit') {
      const work = findWork(body.id);
      requireThat(work.task === task.id, '找不到作业作品。', 404);
      if (body.enabled === true) {
        requireThat((work.media || work.id) === body.media, '作品版本已更新，请重新打开详情。', 409);
        saveExhibit.run(work.id, work.media || work.id);
      } else {
        removeExhibit.run(work.id);
      }
    } else if (body.op === 'prompt') {
      const text = string(body.body, '思考题', 1200, true);
      transaction(() => {
        for (const row of entries.all(task.id)) {
          if (row.kind === 'prompt' && !row.closed) moderateEntry.run(row.answer, 1, row.hidden, row.id);
        }
        addEntry.run(randomUUID(), task.id, 'prompt', null, text, now());
      });
    } else if (body.op === 'moderate') {
      const row = entry.get(body.id, task.id);
      requireThat(row, '找不到课前讨论。', 404);
      moderateEntry.run(typeof body.answer === 'string' ? string(body.answer, '教师答复', 1200) : row.answer,
        typeof body.closed === 'boolean' ? Number(body.closed) : row.closed,
        typeof body.hidden === 'boolean' ? Number(body.hidden) : row.hidden, row.id);
    } else {
      requireThat(false, '找不到此课堂操作。', 404);
    }
    return { ok: true };
  }

  function showItems(task, viewer) {
    return exhibitList.all(task.id).map((row, index) => ({ id: row.id, media: row.media || row.id,
      label: `作品 ${index + 1}`, mine: viewer?.id === row.id,
      reviewed: viewer ? peer.all(row.id, row.media || row.id).some(item => item.reviewer === viewer.id) : false }));
  }

  async function student(req, url, res) {
    const { task, action, id, media } = readRoute(url);
    requireThat(task.started, '作业尚未开放。', 404);
    const policy = settings(task.id);
    if (req.method === 'GET' && action === 'thumb') {
      const row = exhibitList.all(task.id).find(item => item.id === id && (item.media || item.id) === media);
      requireThat(policy.showcase && row, '作品展已关闭或作品未入选。', 404);
      return imageResponse(res, findWork(id), 'thumb');
    }
    requireThat(req.method === 'POST' && !action, '找不到此课堂功能。', 404);
    const body = await bodyJson(req);
    const actor = typeof body.actor === 'string' && /^[a-f0-9]{32}$/.test(body.actor) ? body.actor : '';
    const viewer = body.receipt ? workByReceipt(body.receipt) : null;
    requireThat(!viewer || viewer.task === task.id, '查询码不属于该作业。', 403);
    if (body.op === 'view') {
      return { policy, exhibits: policy.showcase ? showItems(task, viewer) : [], canReview: Boolean(viewer && policy.peers && policy.showcase),
        entries: policy.discussions ? debates(task.id, false, actor) : [] };
    }
    if (body.op === 'peer') {
      requireThat(policy.peers && policy.showcase && viewer, '请先提交作品，并等待教师开启互评。', 403);
      const work = findWork(body.id);
      requireThat(work.task === task.id && work.id !== viewer.id, '请选择本次作业的其他同学作品。', 403);
      requireThat(exhibit.get(work.id)?.media === body.media && (work.media || work.id) === body.media, '作品已更新或撤展。', 409);
      requireThat(Array.isArray(body.items) && body.items.length === task.rubric.length, '请完成全部评分项。');
      const items = body.items.map((points, index) => integer(points, 0, task.rubric[index].max, task.rubric[index].name));
      const note = string(body.note, '同伴建议', 350, true);
      savePeer.run(viewer.id, work.id, body.media, JSON.stringify(items), note);
      return { ok: true };
    }
    requireThat(policy.discussions && actor, '本次作业未开放课前讨论。', 403);
    if (body.op === 'vote') {
      const row = entry.get(body.id, task.id);
      const parent = row?.parent && entry.get(row.parent, task.id);
      requireThat(row && !row.hidden && row.kind !== 'prompt' && (!parent || !parent.hidden), '该内容不可投票。', 404);
      if (getVote.get(row.id, actor)) removeVote.run(row.id, actor);
      else addVote.run(row.id, actor);
    } else if (body.op === 'ask' || body.op === 'answer') {
      if (body.op === 'answer') {
        const prompt = entry.get(body.parent, task.id);
        requireThat(prompt?.kind === 'prompt' && !prompt.closed && !prompt.hidden, '思考题已结束。', 409);
      }
      const text = string(body.body, body.op === 'ask' ? '问题' : '答案', 600, true);
      addEntry.run(randomUUID(), task.id, body.op, body.op === 'answer' ? body.parent : null, text, now());
    } else {
      requireThat(false, '找不到此课堂操作。', 404);
    }
    return { ok: true };
  }

  return { publicSettings: settings, checkRevision, replace, history, getVersion, peerSummary,
    overview, teacher, student, preclassBoard, recordCoverage: (id, points) => setCoverage.run(points, id),
    versionNumber: id => versions.all(id).length + 1 };
}
