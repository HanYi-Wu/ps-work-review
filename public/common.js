export const $ = (id) => document.getElementById(id);

const icons = {
  aperture: '<circle cx="12" cy="12" r="9"/><path d="m14.8 3.5-4.4 7.6m10.2-2.9h-8.7m7.2 9.7-4.4-7.5m-5.6 10.1 4.4-7.6M3.4 15.8h8.7M4.9 6.1l4.4 7.5"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m21 16-5-5-7 8"/>',
  sliders: '<path d="M4 6h4m4 0h8M4 12h9m4 0h3M4 18h2m4 0h10"/><circle cx="10" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  link: '<path d="m10 13 4-4m-6 6-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m5 2 1-1a3.5 3.5 0 0 1 5 5l-4 4a3.5 3.5 0 0 1-5 0" transform="rotate(-9 12 12)"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/>',
  check: '<path d="m5 12 4 4 10-10"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  file: '<path d="M6 3h9l4 4v14H6zm9 0v5h4M9 12h7m-7 4h7"/>',
  chart: '<path d="M4 4v16h16M8 15l4-4 3 2 5-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.4 8a7.5 7.5 0 0 1 12.4-2l2.2 3m-16 6 2.2 3a7.5 7.5 0 0 0 12.4-2"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',
  play: '<path d="m8 5 12 7-12 7z"/>',
  pause: '<path d="M9 5v14m6-14v14"/>',
};

export function element(tag, className = '', ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

export function icon(name, className = '') {
  const span = element('span', className);
  span.dataset.icon = name;
  hydrateIcons(span);
  return span;
}

export function hydrateIcons(root = document) {
  const nodes = root.dataset?.icon ? [root] : root.querySelectorAll('[data-icon]');
  for (const node of nodes) {
    if (node.firstChild || !icons[node.dataset.icon]) continue;
    node.setAttribute('aria-hidden', 'true');
    node.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[node.dataset.icon]}</svg>`;
  }
}

export function button(label, className, onClick, symbol) {
  const node = element('button', `button ${className}`, ...(symbol ? [icon(symbol)] : []), label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

export function pill(label, status = '') {
  return element('span', `pill ${status}`, label);
}

export function message(id, text = '') {
  $(id).hidden = !text;
  $(id).textContent = text;
}

let toastTimer;
export function toast(text) {
  message('toast', text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => message('toast'), 3600);
}

export async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const input = element('textarea', 'sr-only');
    input.value = value;
    const focused = document.activeElement;
    (document.querySelector('dialog[open]') || document.body).append(input);
    input.select();
    const copied = document.execCommand('copy');
    input.remove();
    focused?.focus();
    if (!copied) {
      window.prompt('请手动复制', value);
      return;
    }
  }
  toast('已复制');
}

export async function api(url, options = {}) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error('无法连接课堂服务，请检查网络并重试。');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '操作失败，请重试。');
  return data;
}

export function json(method, body = {}) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

export function time(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));
}

export const statuses = { pending: '待评阅', reviewed: '待发布', published: '已发布' };
export const formatNames = { jpg: 'JPG / JPEG', png: 'PNG' };

export function technicalChecks(task, work) {
  const results = [];
  if (task.minWidth) results.push([`宽度 ≥ ${task.minWidth} px`, work.width >= task.minWidth]);
  if (task.minHeight) results.push([`高度 ≥ ${task.minHeight} px`, work.height >= task.minHeight]);
  if (task.transparency || task.visualChecks) results.push(['PNG 含透明像素', work.format === 'png' && work.transparent]);
  if (task.visualChecks) {
    results.push([work.coverage == null ? '主体最大跨度 · 适用于透明 PNG' : `主体最大跨度 ${work.coverage}% · 要求 ≥ 50%`,
      work.coverage == null ? null : work.coverage >= 50]);
    const reflection = work.report?.reflection;
    results.push(['反光控制（教师观察）', !reflection || reflection === 'unchecked' ? null : reflection === 'pass']);
  }
  if (!results.length) return null;
  const list = element('ul', 'check-list', ...results.map(([name, pass]) =>
    element('li', '', element('span', '', name), pill(pass === null ? '未判定' : pass ? '通过' : '未通过',
      pass === null ? '' : pass ? 'pass' : 'fail'))));
  return element('section', '', element('h3', '', '过程性检查'), list);
}

export function rubricLine(title, max, description) {
  return element('div', 'rubric-line',
    element('div', '', element('h3', '', title), element('b', '', max)), element('p', '', description));
}

hydrateIcons();
