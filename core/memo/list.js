// =============================================================
// 自分用メモの一覧（すべての講義。講義画面とライブラリの両方から開く）
//   ・タグ・「済みを隠す」・文字で絞り込む。講義画面では「この講義だけ」も選べる。
//   ・行をタップすると、その講義のそのページを開いてメモのパネルを出す。
//   ・絞り込んだメモをテキストでコピーできる（次の年度の教材の直しの一覧などに使う）。
// 書き込みと同じ IndexedDB（pages の PageRecord.memos）から読む。読むだけで、ここでは変更しない。
// =============================================================
import { h } from '../util.js';
import { MEMO_TAGS, validMemos, memoHasContent, memoTags, memoSummary, drawMemoInk } from './memo.js';

const THUMB = { w: 192, h: 90 };

/** 講義 ID → { title, path, course } を、教材一覧の控え・ダウンロード済みの記録・最近使った教材から集める */
async function lectureNames(store) {
  const out = new Map();
  const put = (id, o) => {
    if (!id) return;
    const cur = out.get(id) || {};
    out.set(id, { title: cur.title || o.title || '', path: cur.path || o.path || '', course: cur.course || o.course || '', date: cur.date || o.date || '' });
  };
  try {
    const cat = await store.kvGet('catalog');
    for (const e of cat?.data?.lectures || []) put(e.id, e);
  } catch { /* 無視 */ }
  try {
    for (const r of await store.getLibrary()) put(r.id, { path: r.path, ...(r.versions?.[r.current]?.entry || {}) });
  } catch { /* 無視 */ }
  try {
    const recent = (await store.kvGet('recent')) || {};
    for (const [id, v] of Object.entries(recent)) put(id, v);
  } catch { /* 無視 */ }
  return out;
}

/** すべてのメモ：[{ lectureId, pageId, memo }] */
async function allMemos(store) {
  const all = await store.exportAllInk();
  const out = [];
  for (const [lectureId, d] of Object.entries(all)) {
    for (const [pageId, rec] of Object.entries(d.pages || {})) {
      for (const memo of validMemos(rec?.memos)) if (memoHasContent(memo)) out.push({ lectureId, pageId, memo });
    }
  }
  return out;
}

/**
 * 一覧を開く。
 *   store         openStore() の接続
 *   current       講義画面から開いたときの講義 ID（「この講義だけ」の既定）
 *   open(item, names)  行をタップしたとき（item = { lectureId, pageId, memo }）
 *   toast(msg)    通知
 */
export async function openMemoList({ store, current = null, open, toast = () => {} }) {
  document.querySelector('.lw-memolist')?.remove();
  const [items, names] = await Promise.all([allMemos(store), lectureNames(store)]);
  const st = { q: '', tag: null, hideDone: false, scope: current && items.some((x) => x.lectureId === current) ? 'this' : 'all' };

  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  const list = h('div', { class: 'lw-ml-list' });
  const chips = h('div', { class: 'lw-ml-chips' });
  const count = h('span', { class: 'lw-ml-count' });
  const search = h('input', { type: 'search', class: 'lw-ml-search', placeholder: '文字で探す', oninput: (e) => { st.q = e.target.value.trim(); render(); } });
  const scope = current ? h('div', { class: 'lw-seg lw-ml-scope' },
    [['this', 'この講義'], ['all', 'すべての講義']].map(([v, label]) => h('button', {
      type: 'button', class: 'lw-seg-btn' + (st.scope === v ? ' on' : ''),
      onclick: (e) => {
        st.scope = v;
        for (const b of e.currentTarget.parentNode.children) b.classList.remove('on');
        e.currentTarget.classList.add('on');
        render();
      },
    }, label))) : null;
  const panel = h('div', { class: 'lw-ml-panel' },
    h('div', { class: 'lw-ml-head' },
      h('h2', {}, '自分用メモ'), count,
      h('span', { class: 'lw-ml-spacer' }),
      h('button', { type: 'button', class: 'lw-memo-hbtn', title: '表示中のメモをテキストでコピー', onclick: () => copy() }, 'コピー'),
      h('button', { type: 'button', class: 'lw-memo-hbtn', 'aria-label': '閉じる', onclick: close }, '✕')),
    h('div', { class: 'lw-ml-controls' }, scope, search),
    chips, list);
  const wrap = h('div', { class: 'lw-overlay lw-memolist', 'data-ink': 'off', onclick: (e) => { if (e.target === wrap) close(); } }, panel);
  document.body.appendChild(wrap);
  document.addEventListener('keydown', onKey, true);

  const nameOf = (id) => names.get(id)?.title || id;
  const filtered = () => items.filter(({ lectureId, memo }) => {
    if (st.scope === 'this' && lectureId !== current) return false;
    if (st.hideDone && memo.done) return false;
    if (st.tag && !memoTags(memo).includes(st.tag)) return false;
    if (st.q) {
      const hay = `${memo.v}\n${memo.pt}\n${nameOf(lectureId)}\n${memoTags(memo).join(' ')}`.toLowerCase();
      if (!hay.includes(st.q.toLowerCase())) return false;
    }
    return true;
  });

  /** 講義ごとにまとめる（科目・授業日・講義名の順）。講義の中はページ順 */
  const groups = (rows) => {
    const g = new Map();
    for (const r of rows) {
      if (!g.has(r.lectureId)) g.set(r.lectureId, []);
      g.get(r.lectureId).push(r);
    }
    const key = (id) => { const n = names.get(id) || {}; return `${n.course || '~'}\u0001${n.date || ''}\u0001${n.title || id}`; };
    return [...g.entries()]
      .sort((a, b) => key(a[0]).localeCompare(key(b[0]), 'ja'))
      .map(([id, rs]) => [id, rs.sort((a, b) => (a.memo.pn || 1e9) - (b.memo.pn || 1e9) || a.memo.at - b.memo.at)]);
  };

  function renderChips() {
    const scoped = items.filter((x) => st.scope !== 'this' || x.lectureId === current);
    const used = new Set(scoped.flatMap((x) => memoTags(x.memo)));
    const tags = [...MEMO_TAGS.filter((t) => used.has(t)), ...[...used].filter((t) => !MEMO_TAGS.includes(t)).sort()];
    if (st.tag && !used.has(st.tag)) st.tag = null;
    chips.textContent = '';
    const chip = (label, on, fn) => h('button', { type: 'button', class: 'lw-memo-tag' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: fn }, label);
    chips.appendChild(chip('すべて', !st.tag, () => { st.tag = null; render(); }));
    for (const t of tags) chips.appendChild(chip(MEMO_TAGS.includes(t) ? t : '#' + t, st.tag === t, () => { st.tag = st.tag === t ? null : t; render(); }));
    chips.appendChild(h('label', { class: 'lw-ml-hide' },
      h('input', { type: 'checkbox', checked: st.hideDone, onchange: (e) => { st.hideDone = e.target.checked; render(); } }), '済みを隠す'));
  }

  function render() {
    renderChips();
    const rows = filtered();
    count.textContent = `${rows.length} 件`;
    list.textContent = '';
    if (!rows.length) {
      list.appendChild(h('p', { class: 'lw-memo-empty' }, items.length
        ? '条件に合うメモはありません。'
        : 'メモはまだありません。講義画面のツールバーの付箋のボタン（キー m）で、ページごとに書けます。'));
      return;
    }
    for (const [id, rs] of groups(rows)) {
      const n = names.get(id) || {};
      list.appendChild(h('div', { class: 'lw-ml-lecture' },
        h('span', { class: 'lw-ml-ltitle' }, n.title || id),
        n.course ? h('span', { class: 'lw-ml-lsub' }, n.course) : null));
      for (const r of rs) list.appendChild(row(r));
    }
  }

  function row(r) {
    const m = r.memo;
    const thumb = m.ink.length ? h('canvas', { class: 'lw-ml-thumb' }) : null;
    if (thumb) {
      thumb.style.width = THUMB.w + 'px';
      thumb.style.height = THUMB.h + 'px';
      drawMemoInk(thumb, m.ink, THUMB.w, THUMB.h);
    }
    return h('button', { type: 'button', class: 'lw-ml-row' + (m.done ? ' done' : ''), onclick: () => { close(); open(r, names); } },
      h('div', { class: 'lw-ml-where' },
        h('span', { class: 'lw-ml-pn' }, m.pn ? `${m.pn} ページ` : ''),
        h('span', { class: 'lw-ml-pt' }, m.pt || ''),
        m.done ? h('span', { class: 'lw-ml-done' }, '✓ 済み') : null,
        h('span', { class: 'lw-ml-date' }, fmtDate(m.up || m.at))),
      memoTags(m).length ? h('div', { class: 'lw-ml-tags' }, memoTags(m).map((t) => h('span', { class: 'lw-memo-tag on fixed' }, MEMO_TAGS.includes(t) ? t : '#' + t))) : null,
      m.v.trim() ? h('div', { class: 'lw-ml-text' }, memoSummary(m, 240)) : null,
      thumb);
  }

  async function copy() {
    const lines = [];
    for (const [id, rs] of groups(filtered())) {
      lines.push(`## ${nameOf(id)}（${id}）`);
      for (const r of rs) {
        const m = r.memo;
        const tags = memoTags(m).filter((t) => !m.v.includes('#' + t)).map((t) => `[${t}]`).join('');
        const text = m.v.trim() ? m.v.trim().replace(/\n/g, ' / ') : '（手書き）';
        lines.push(`- ${m.done ? '[済] ' : ''}${m.pn ? m.pn + ' ページ' : ''}${m.pt ? '「' + m.pt + '」' : ''}（ページ ID ${r.pageId}）${tags ? ' ' + tags : ''}：${text}`);
      }
      lines.push('');
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      toast('表示中のメモをコピーしました');
    } catch {
      toast('コピーできませんでした');
    }
  }

  render();
  return { close };
}

function fmtDate(t) {
  if (!t) return '';
  const d = new Date(t);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}
