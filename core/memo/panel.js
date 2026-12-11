// =============================================================
// 自分用メモ：講義画面のパネルとページ上の付箋
//
//   ・ツールバーの付箋ボタン（キー m）で、右側にこのページのメモのパネルを開く。
//     開いたままページを送ると、そのページのメモに切り替わる。
//   ・メモは本文（#タグ も書ける）と手書きの欄、よく使うタグ、「済み」の印。
//   ・ページの上には小さな付箋（.lw-memo-layer）を出す。タップでそのメモを開き、ドラッグで動かせる。
//     授業モード（ツールバーを隠したとき）と、メニューで付箋を隠したときは出さない。PDF 出力にも出ない。
//   ・空のメモ（本文も手書きもない）は、ページを切り替えた・パネルを閉じたときに片付ける。
//   ・削除はパネルの「元に戻す」で取り消せる。
// =============================================================
import { h, uid, clamp } from '../util.js';
import { PAGE_WIDTH, PEN_COLORS } from '../config.js';
import { round1, round2 } from '../ink/stroke.js';
import { MEMO_TAGS, PAD, memoHasContent, memoTags, drawMemoInk } from './memo.js';

const MARK = 30;   // 付箋の大きさ（論理px）

export class MemoPanel {
  /** onList(): すべてのメモの一覧を開く。onChange(): 件数が変わった（ツールバーのバッジ） */
  constructor({ root, view, book, settings, onList, onChange }) {
    this.view = view;
    this.book = book;
    this.settings = settings;
    this.onList = onList;
    this.onChange = onChange || (() => {});
    this.page = null;
    this.undo = null;    // 直前に削除したメモ { page, memo, index }
    this.focusId = null;

    this.layer = h('div', { class: 'lw-memo-layer', 'data-ink': 'off' });
    view.pageEl.appendChild(this.layer);

    this.body = h('div', { class: 'lw-memo-body' });
    this.titleEl = h('div', { class: 'lw-memo-title' });
    this.el = h('aside', { class: 'lw-memo-panel', 'data-ink': 'off', hidden: true, 'aria-label': '自分用メモ' },
      h('div', { class: 'lw-memo-head' },
        this.titleEl,
        h('button', { type: 'button', class: 'lw-memo-hbtn', title: 'すべての講義のメモの一覧', onclick: () => this.onList() }, '一覧'),
        h('button', { type: 'button', class: 'lw-memo-hbtn', title: '閉じる（Esc）', 'aria-label': '閉じる', onclick: () => this.close() }, '✕')),
      h('div', { class: 'lw-memo-adds' },
        h('button', { type: 'button', class: 'lw-memo-add', onclick: () => this.add('text') }, '＋ 文字で書く'),
        h('button', { type: 'button', class: 'lw-memo-add', onclick: () => this.add('ink') }, '＋ 手書きで書く')),
      this.body,
      h('p', { class: 'lw-memo-note' }, '自分だけのメモです。授業モード（ツールバーを隠したとき）と PDF には出ません。バックアップには入ります。'));
    // パネルの中のキー操作は講義画面に渡さない（Esc は閉じる）
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); this.close(); }
      e.stopPropagation();
    });
    root.appendChild(this.el);

    view.on('page', () => this._pageChanged());
    settings.on('change', (k) => { if (k === 'memoMarks' || k === 'compact') this.renderMarks(); });
    this._pageChanged();
  }

  get isOpen() { return !this.el.hidden; }
  get memos() { return this.view.page?.state.memos || []; }

  toggle() { this.isOpen ? this.close() : this.open(); }

  open(memoId = null) {
    this.el.hidden = false;
    document.body.classList.add('lw-memo-open');
    this.focusId = memoId;
    this.render();
    if (memoId) {
      const card = this.body.querySelector(`[data-memo="${CSS.escape(memoId)}"]`);
      card?.scrollIntoView({ block: 'nearest' });
      card?.classList.add('flash');
      setTimeout(() => card?.classList.remove('flash'), 1200);
    }
  }

  close() {
    if (!this.isOpen) return;
    document.activeElement?.blur?.();
    this.el.hidden = true;
    document.body.classList.remove('lw-memo-open');
    this.focusId = null;
    this._prune(this.view.page);
    this.undo = null;
    this.renderMarks();
  }

  /** 新しいメモ（kind: 'text' | 'ink'）。付箋は表示中の範囲の右上に置く */
  add(kind = 'text') {
    const page = this.view.page;
    if (!page) return null;
    if (!this.isOpen) this.open();
    const { top, bottom } = this.view.visibleRange();
    const n = page.state.memos.length;
    const m = {
      id: uid(), v: '', ink: [], tags: [], done: false,
      x: PAGE_WIDTH - MARK - 10, y: round1(clamp(top + 12 + (n % 8) * (MARK + 8), 0, Math.max(0, bottom - MARK - 12))),
      pt: '', pn: 0, at: Date.now(), up: Date.now(),
    };
    page.state.memos.push(m);
    this.focusId = m.id;
    this._changed(page, m, false);
    this.render();
    const card = this.body.querySelector(`[data-memo="${CSS.escape(m.id)}"]`);
    if (kind === 'ink') {
      this._showPad(card, m);
      card?.scrollIntoView({ block: 'nearest' });
    } else {
      const ta = card?.querySelector('textarea');
      ta?.focus();
      card?.scrollIntoView({ block: 'nearest' });
    }
    return m;
  }

  remove(m) {
    const page = this.view.page;
    const i = page.state.memos.indexOf(m);
    if (i < 0) return;
    page.state.memos.splice(i, 1);
    this.undo = memoHasContent(m) ? { page, memo: m, index: i } : null;
    this.book.markDirty(page);
    this.render();
    this.renderMarks();
    this.onChange();
  }

  restore() {
    const u = this.undo;
    if (!u) return;
    this.undo = null;
    u.page.state.memos.splice(Math.min(u.index, u.page.state.memos.length), 0, u.memo);
    this.book.markDirty(u.page);
    this.render();
    this.renderMarks();
    this.onChange();
  }

  // ---- 内部 ----
  _pageChanged() {
    const prev = this.page;
    if (prev && prev !== this.view.page) {
      this.focusId = null;
      this._prune(prev);
    }
    this.page = this.view.page;
    if (this.undo && this.undo.page !== this.page) this.undo = null;
    this.renderMarks();
    if (this.isOpen) this.render();
    this.onChange();
  }

  /** 空のメモを片付ける */
  _prune(page) {
    if (!page) return;
    const before = page.state.memos.length;
    page.state.memos = page.state.memos.filter((m) => memoHasContent(m) || m.id === this.focusId);
    if (page.state.memos.length !== before) {
      this.book.markDirty(page);
      this.onChange();
    }
  }

  _changed(page, m, rerenderMarks = true) {
    m.up = Date.now();
    m.pt = this.book.title(page).replace(/<[^>]*>/g, '').slice(0, 200);
    m.pn = this.book.pages.indexOf(page) + 1;
    this.book.markDirty(page);
    if (rerenderMarks) this.renderMarks();
    this.onChange();
  }

  render() {
    const page = this.view.page;
    const memos = this.memos;
    this.titleEl.textContent = `このページのメモ（${this.view.index + 1} ページ）`;
    const b = this.body;
    b.textContent = '';
    if (this.undo && this.undo.page === page) {
      b.appendChild(h('div', { class: 'lw-memo-undo' }, 'メモを削除しました',
        h('button', { type: 'button', class: 'lw-memo-hbtn', onclick: () => this.restore() }, '元に戻す')));
    }
    if (!memos.length) b.appendChild(h('p', { class: 'lw-memo-empty' }, 'このページにはメモがありません。'));
    for (const m of memos) b.appendChild(this._card(page, m));
  }

  _card(page, m) {
    const tagBox = h('div', { class: 'lw-memo-tags' });
    const renderTags = () => {
      tagBox.textContent = '';
      const auto = memoTags(m).filter((t) => !MEMO_TAGS.includes(t) && !m.tags.includes(t));
      for (const t of MEMO_TAGS) {
        tagBox.appendChild(h('button', { type: 'button', class: 'lw-memo-tag' + (m.tags.includes(t) ? ' on' : ''), 'aria-pressed': String(m.tags.includes(t)),
          onclick: () => {
            m.tags = m.tags.includes(t) ? m.tags.filter((x) => x !== t) : [...m.tags, t];
            this._changed(page, m);
            renderTags();
          } }, t));
      }
      for (const t of m.tags.filter((x) => !MEMO_TAGS.includes(x))) tagBox.appendChild(h('span', { class: 'lw-memo-tag on fixed' }, t));
      for (const t of auto) tagBox.appendChild(h('span', { class: 'lw-memo-tag on fixed' }, '#' + t));
    };
    renderTags();

    const ta = h('textarea', { class: 'lw-memo-text', rows: 2, placeholder: '気づいたこと（#タグ も書けます）', spellcheck: 'false' });
    ta.value = m.v;
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(320, ta.scrollHeight + 2) + 'px'; };
    ta.addEventListener('input', () => {
      m.v = ta.value;
      this._changed(page, m);
      renderTags();
      grow();
    });
    ta.addEventListener('focus', () => { this.focusId = m.id; });
    requestAnimationFrame(grow);

    const done = h('label', { class: 'lw-memo-done' },
      h('input', { type: 'checkbox', checked: m.done, onchange: (e) => { m.done = e.target.checked; card.classList.toggle('done', m.done); this._changed(page, m); } }),
      '済み');
    const card = h('div', { class: 'lw-memo-card' + (m.done ? ' done' : ''), dataset: { memo: m.id } },
      h('div', { class: 'lw-memo-row' }, tagBox,
        h('button', { type: 'button', class: 'lw-memo-del', title: 'このメモを削除', 'aria-label': 'このメモを削除', onclick: () => this.remove(m) }, '🗑')),
      ta,
      h('div', { class: 'lw-memo-pad-slot' }),
      h('div', { class: 'lw-memo-row foot' },
        h('button', { type: 'button', class: 'lw-memo-hbtn lw-memo-inkbtn', onclick: () => this._showPad(card, m) }, '✎ 手書き'),
        done,
        h('span', { class: 'lw-memo-date' }, fmtDate(m.up || m.at))));
    if (m.ink.length) this._showPad(card, m);
    return card;
  }

  /** 手書きの欄（ペン・マウスで書く。指は設定「指でも書く」のときだけ） */
  _showPad(card, m) {
    if (!card) return;
    const slot = card.querySelector('.lw-memo-pad-slot');
    if (!slot || slot.firstChild) return;
    card.querySelector('.lw-memo-inkbtn')?.setAttribute('hidden', '');
    const page = this.view.page;
    const canvas = h('canvas', { class: 'lw-memo-pad', width: PAD.w, height: PAD.h });
    canvas.style.width = PAD.w + 'px';
    canvas.style.height = PAD.h + 'px';
    const redo = [];
    const draw = () => drawMemoInk(canvas, m.ink);
    let cur = null;
    let raf = 0;
    const sched = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); };
    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return [round1((e.clientX - r.left) * PAD.w / r.width), round1((e.clientY - r.top) * PAD.h / r.height)];
    };
    const accept = (e) => e.pointerType !== 'touch' || this.settings.get('fingerDraw');
    canvas.addEventListener('pointerdown', (e) => {
      if (!accept(e) || cur) return;
      e.preventDefault();
      try { canvas.setPointerCapture?.(e.pointerId); } catch { /* 合成イベント */ }
      this.focusId = m.id;
      const [x, y] = pos(e);
      const pr = e.pointerType === 'pen' ? Math.max(0.05, e.pressure || 0.25) : 0.25;
      cur = { id: e.pointerId, s: { id: uid(), t: 'pen', c: PEN_COLORS[0], w: 2, p: [x, y, round2(pr)] }, pr };
      m.ink.push(cur.s);
      redo.length = 0;
      sched();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!cur || e.pointerId !== cur.id) return;
      const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of (list.length ? list : [e])) {
        const [x, y] = pos(ev);
        const p = cur.s.p;
        const dx = x - p[p.length - 3], dy = y - p[p.length - 2];
        if (dx * dx + dy * dy < 0.25) continue;
        if (ev.pointerType === 'pen') cur.pr += (Math.max(0.05, ev.pressure || 0) - cur.pr) * 0.35;
        p.push(x, y, round2(cur.pr));
      }
      sched();
    });
    const end = (e) => {
      if (!cur || e.pointerId !== cur.id) return;
      cur = null;
      this._changed(page, m);
      sched();
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    // ペンで書くときにスクロール・選択・拡大が始まらないようにする
    canvas.addEventListener('touchstart', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    const tools = h('div', { class: 'lw-memo-padtools' },
      h('button', { type: 'button', class: 'lw-memo-hbtn', title: '最後の線を消す', onclick: () => {
        const s = m.ink.pop();
        if (s) { redo.push(s); this._changed(page, m); draw(); }
      } }, '↶'),
      h('button', { type: 'button', class: 'lw-memo-hbtn', title: '消した線を戻す', onclick: () => {
        const s = redo.pop();
        if (s) { m.ink.push(s); this._changed(page, m); draw(); }
      } }, '↷'),
      h('span', { class: 'lw-memo-padhint' }, this.settings.get('fingerDraw') ? 'ペン・指で書けます' : 'ペンで書けます'));
    slot.append(canvas, tools);
    draw();
  }

  /** ページ上の付箋 */
  renderMarks() {
    const L = this.layer;
    L.textContent = '';
    const show = this.settings.get('memoMarks') && !this.settings.get('compact');
    L.hidden = !show;
    if (!show) return;
    for (const m of this.memos) {
      if (!memoHasContent(m) && m.id !== this.focusId) continue;
      const tags = memoTags(m);
      const el = h('button', { type: 'button', class: 'lw-memo-mark' + (m.done ? ' done' : '') + (tags.includes('次回修正') ? ' fix' : ''),
        title: m.v ? m.v.slice(0, 60) : '手書きのメモ', 'aria-label': 'メモを開く' });
      el.style.left = m.x + 'px';
      el.style.top = m.y + 'px';
      this._dragMark(el, m);
      L.appendChild(el);
    }
  }

  /** 付箋：タップで開く、ドラッグで動かす */
  _dragMark(el, m) {
    let d = null;
    el.addEventListener('pointerdown', (e) => {
      if (d) return;
      e.preventDefault();
      e.stopPropagation();
      try { el.setPointerCapture?.(e.pointerId); } catch { /* 合成イベント */ }
      d = { id: e.pointerId, x0: e.clientX, y0: e.clientY, mx: m.x, my: m.y, moved: false };
    });
    el.addEventListener('pointermove', (e) => {
      if (!d || e.pointerId !== d.id) return;
      const s = this.view.scale;
      const dx = (e.clientX - d.x0) / s, dy = (e.clientY - d.y0) / s;
      if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 6) return;
      d.moved = true;
      m.x = round1(clamp(d.mx + dx, -MARK / 2, PAGE_WIDTH - MARK / 2));
      m.y = round1(Math.max(0, d.my + dy));
      el.style.left = m.x + 'px';
      el.style.top = m.y + 'px';
    });
    const end = (e) => {
      if (!d || e.pointerId !== d.id) return;
      const moved = d.moved;
      d = null;
      if (moved) this._changed(this.view.page, m, false);
      else if (e.type === 'pointerup') this.open(m.id);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('touchstart', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  }
}

function fmtDate(t) {
  if (!t) return '';
  const d = new Date(t);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}
