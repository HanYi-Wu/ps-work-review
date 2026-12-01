import { $, api, button, element, json, pill, time, toast } from './common.js';

export const classroomPath = task => '/api/classroom/' + task.id;
export const classroomPost = (task, body) => api(classroomPath(task), json('POST', body));
export const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('');

export const templates = {
  lighting: { title: '光影重绘练习', phase: 'class', prompt: '为游戏场景统一主光方向，保留暗部层次。提交可用于制作前后对比的静态成品。',
    rubric: [['光影方向', 40, '人物、道具和环境的主光方向一致。'], ['明暗层次', 35, '主体可读，亮暗部保留细节。'], ['视觉叙事', 25, '视觉焦点和光线能表达场景叙事。']] },
  color: { title: '游戏场景色彩统一', phase: 'class', prompt: '用同一色彩方案统一角色与场景，创作说明写出主色和强调色。',
    rubric: [['色调统一', 40, '主色服务场景情绪并保持一致。'], ['色彩对比', 35, '强调色突出主体，冷暖关系明确。'], ['构图', 25, '主体和视觉层次清晰。']] },
  cutout: { title: '课前练习 · 游戏道具透明图', phase: 'preclass', prompt: '抠出游戏道具并导出透明 PNG，检查细碎边缘和半透明区域。',
    formats: ['png'], transparency: true, rubric: [['边缘质量', 45, '边缘过渡自然，无明显残留。'], ['透明输出', 30, '透明背景和道具半透明区域正确保留。'], ['画面可读性', 25, '道具完整且易于使用。']] },
};

export function comparison(task, history, current, imageSource) {
  if (!history.length) return null;
  const selected = element('select');
  selected.setAttribute('aria-label', '选择对比的旧版');
  for (const row of history) {
    const option = element('option', '', `第 ${row.number} 版 · ${time(row.created)}`);
    option.value = row.media;
    selected.append(option);
  }
  const detail = element('div', 'class-module');
  const redraw = () => {
    const earlier = history.find(row => row.media === selected.value);
    const frames = [earlier, current].map(row => {
      const img = element('img');
      img.alt = `第 ${row.number} 版作品`;
      imageSource(img, row.media);
      return element('figure', '', img, element('figcaption', '', `第 ${row.number} 版`),
        element('p', '', row.explanation || ''));
    });
    const score = (row, index) => row.report ? String(index === -1 ? row.report.total : row.report.items[index].points) : '待评阅';
    const table = element('table', 'comparison-table',
      element('thead', '', element('tr', '', ...['评分项', '旧版', '当前版'].map(text => element('th', '', text)))),
      element('tbody', '', ...[...task.rubric.map(item => item.name), '总分'].map((name, index) => {
        const key = index === task.rubric.length ? -1 : index;
        return element('tr', '', element('th', '', name), element('td', '', score(earlier, key)), element('td', '', score(current, key)));
      })));
    detail.replaceChildren(element('div', 'compare-grid', ...frames), table);
    if (earlier.report?.summary) detail.append(element('p', '', '旧版评语 · ' + earlier.report.summary));
  };
  selected.addEventListener('change', redraw);
  redraw();
  return element('section', 'discussion-card', element('h3', '', '前后对比'), selected, detail);
}

export function reviewSummary(task, peer) {
  if (!peer?.count) return null;
  const averages = task.rubric.map((item, index) => {
    const average = peer.results.reduce((sum, row) => sum + row.items[index], 0) / peer.count;
    return `${item.name} ${average.toFixed(1)} / ${item.max}`;
  });
  return element('section', 'discussion-card', element('h3', '', `同伴反馈 · ${peer.count} 份`),
    element('small', '', '供改稿参考，正式成绩由教师评定。'), element('p', '', averages.join(' · ')),
    ...peer.results.map(row => element('p', '', row.note)));
}

export function textForm(label, submitText, submit, placeholder = '', max = 600) {
  const field = element('textarea');
  field.rows = 2;
  field.required = true;
  field.maxLength = max;
  field.placeholder = placeholder;
  const trigger = element('button', 'button secondary small', submitText);
  trigger.type = 'submit';
  const form = element('form', 'class-form', element('label', '', label, field), trigger);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!field.value.trim()) return field.focus();
    trigger.disabled = true;
    try { await submit(field.value.trim()); form.reset(); }
    catch (error) { toast(error.message); }
    finally { trigger.disabled = false; }
  });
  return form;
}

function discussionCards(rows, teacher, act) {
  const labels = { ask: '学生提问', prompt: '教师思考题', answer: '学生回答' };
  const render = row => {
    const title = element('div', '', pill(labels[row.kind]), ' ',
      row.closed ? pill(row.kind === 'ask' ? '已解答' : '已结束') : '');
    const card = element('article', 'discussion-card', title, element('p', '', row.body));
    if (row.answer) card.append(element('p', '', '教师答复 · ' + row.answer));
    if (teacher) {
      if (row.kind !== 'prompt') card.append(element('small', '', `${row.votes} 人投票`));
      const actions = element('div', 'actions', button(row.hidden ? '恢复显示' : '隐藏', 'secondary small',
        () => act({ op: 'moderate', id: row.id, hidden: !row.hidden })));
      if (row.kind === 'prompt' && !row.closed) actions.append(button('结束作答', 'secondary small',
        () => act({ op: 'moderate', id: row.id, closed: true })));
      card.append(actions);
      if (row.kind === 'ask') card.append(textForm('教师答复', '保存答复',
        answer => act({ op: 'moderate', id: row.id, answer, closed: true }), row.answer, 1200));
    } else if (row.kind !== 'prompt') {
      card.append(element('div', 'actions', button((row.voted ? '取消投票' : '投票') + ` · ${row.votes}`, 'secondary small',
        () => act({ op: 'vote', id: row.id }))));
    } else if (!row.closed) {
      card.append(textForm('我的回答', '提交回答', body => act({ op: 'answer', parent: row.id, body })));
    }
    if (row.kind === 'prompt') {
      const replies = rows.filter(reply => reply.parent === row.id).sort((a, b) => b.votes - a.votes);
      card.append(...replies.map(render));
    }
    return card;
  };
  return rows.filter(row => row.kind !== 'answer').sort((a, b) =>
    Number(b.kind === 'prompt') - Number(a.kind === 'prompt') || b.votes - a.votes).map(render);
}

export async function teacherClassroom(host, task, onChange) {
  if (!task) {
    host.replaceChildren(element('p', '', '创建作业后可开启课堂互动。'));
    return;
  }
  const id = task.id;
  host.dataset.task = id;
  const act = async (body) => {
    try {
      await classroomPost(task, body);
      await load();
      onChange();
    } catch (error) {
      toast(error.message);
      throw error;
    }
  };
  const load = async () => {
    try {
      const data = await api(classroomPath(task));
      if (host.dataset.task !== id) return;
      const policies = element('div', 'checks', ...[
        ['revisions', '允许改稿'], ['showcase', '开放匿名作品展'], ['peers', '开放同伴互评'],
        ['discussions', '开放课前讨论'], ['visualChecks', '检查主体占幅和反光'],
      ].map(([key, title]) => {
        const input = element('input');
        input.type = 'checkbox';
        input.checked = data.policy[key];
        input.addEventListener('change', () => {
          input.disabled = true;
          act({ op: 'settings', [key]: input.checked }).catch(() => { input.checked = !input.checked; input.disabled = false; });
        });
        return element('label', '', input, title);
      }));
      const progress = data.progress.slice().sort((a, b) => (b.gain ?? -101) - (a.gain ?? -101));
      const improved = progress.filter(row => row.gain > 0).slice(0, 3);
      host.replaceChildren(policies,
        element('small', '', '在作品详情中选入作品展。开启展览和互评后，已交件的学生可以按评分标准互评。'),
        element('h3', '', '班级改稿进度'),
        ...(improved.length ? [element('div', 'discussion-card', element('h3', '', '进步作品'),
          element('p', '', improved.map(row => `${row.name} +${row.gain} 分`).join(' · ')))] : []),
        progress.length ? element('table', 'comparison-table',
          element('thead', '', element('tr', '', ...['学生', '版本', '提分', '互评数', '展评'].map(label => element('th', '', label)))),
          element('tbody', '', ...progress.map(row => element('tr', '', ...[
            row.name + ' · ' + row.student, String(row.count), row.gain === null ? '—' : `${row.gain > 0 ? '+' : ''}${row.gain}`,
            String(row.peer), row.exhibit ? '已选入' : '—',
          ].map(value => element('td', '', value))))))
          : element('p', '', '暂无学生作品。'),
        element('h3', '', '课前讨论与思考题'),
        button('刷新讨论', 'secondary small', () => load(), 'refresh'),
        textForm('思考题', '发布思考题', body => act({ op: 'prompt', body }), '例如：选一张游戏角色海报，说说最大的光影问题。', 1200),
        ...discussionCards(data.entries, true, body => act(body).catch(() => {})));
    } catch (error) {
      if (host.dataset.task === id) host.replaceChildren(element('p', 'error', error.message));
    }
  };
  await load();
}

export async function studentClassroom(host, task, receipt, actor, onReceipt) {
  if (!task) {
    host.replaceChildren(element('p', '', '教师开放作业后可参加课堂活动。'));
    return;
  }
  const act = async body => {
    try {
      await classroomPost(task, { ...body, actor, receipt });
      await load(receipt);
    } catch (error) { toast(error.message); throw error; }
  };
  const load = async token => {
    try {
      const data = await classroomPost(task, { op: 'view', actor, receipt: token });
      const policy = data.policy;
      receipt = token;
      onReceipt(token);
      const items = data.exhibits.map(row => {
        const img = element('img');
        img.alt = row.label;
        img.loading = 'lazy';
        img.src = classroomPath(task) + '/thumb/' + row.id + '/' + row.media;
        const card = element('article', 'discussion-card', img,
          element('h3', '', row.label + (row.mine ? ' · 你的作品' : '')));
        if (data.canReview && !row.mine) {
          const form = element('form', 'class-form');
          const inputs = task.rubric.map(item => {
            const input = element('input');
            input.type = 'number'; input.min = 0; input.max = item.max; input.required = true;
            form.append(element('label', '', `${item.name} / ${item.max}`, input));
            return input;
          });
          const note = element('textarea');
          note.rows = 2; note.maxLength = 350; note.required = true;
          const submit = element('button', 'button secondary small', row.reviewed ? '更新我的评价' : '提交互评');
          form.append(element('label', '', '给同学的改稿建议', note), submit);
          form.addEventListener('submit', async event => {
            event.preventDefault();
            submit.disabled = true;
            try { await act({ op: 'peer', id: row.id, media: row.media, items: inputs.map(input => Number(input.value)), note: note.value }); toast('互评已保存'); }
            catch {} finally { submit.disabled = false; }
          });
          card.append(form);
        }
        return card;
      });
      const blocks = [button('刷新课堂活动', 'secondary small', () => load(receipt), 'refresh')];
      if (policy.showcase) blocks.push(element('h3', '', '班级作品展'),
        items.length ? element('div', 'class-gallery', ...items) : element('p', '', '教师尚未选入作品。'));
      if (policy.showcase && policy.peers && !data.canReview) {
        const tokenField = element('input');
        tokenField.maxLength = 32; tokenField.minLength = 32; tokenField.required = true; tokenField.autocomplete = 'off';
        const verify = element('form', 'class-form', element('label', '', '已交件同学的查询码', tokenField),
          element('button', 'button secondary small', '进入互评'));
        verify.addEventListener('submit', event => { event.preventDefault(); load(tokenField.value.trim().toLowerCase()); });
        blocks.push(verify);
      }
      if (policy.discussions) blocks.push(element('h3', '', '课前讨论与思考题'),
        textForm('课前提问', '提交问题', body => act({ op: 'ask', body })), ...discussionCards(data.entries, false, body => act(body).catch(() => {})));
      if (!policy.discussions && !policy.showcase) blocks.push(element('p', '', '教师尚未开放讨论或作品展。'));
      host.replaceChildren(...blocks);
    } catch (error) { toast(error.message); }
  };
  await load(receipt);
}
