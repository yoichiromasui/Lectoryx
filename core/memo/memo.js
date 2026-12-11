// =============================================================
// 自分用メモ（教員だけが見る付箋）のデータ
//
//   Memo = { id, v:本文, ink:[Stroke…]（手書き。メモの手書き欄の座標 PAD）, tags:[…], done:済み,
//            x, y:付箋の位置（論理ページ座標）, pt:ページの名前, pn:ページ番号（一覧の表示・並び順用）,
//            at:作った時刻, up:直した時刻 }
//   PageRecord.memos = [Memo…]（書き込みと同じく「講義 ID ＋ページ ID」に紐づく。教材を更新・削除しても消えない）
//
// 授業モード（ツールバーを隠したとき）・PDF 出力には出さない。書き出し・バックアップには入る。
// 「書き込みのあるページ」には数えない（旧版を残す判断には使わない）。
// DOM に依存しない（book.js から使う）。描画の関数は呼んだときだけ DOM を使う。
// =============================================================
import { drawStroke } from '../ink/stroke.js';

/** よく使うタグ（パネルでワンタップで付け外しできる）。本文の #タグ もタグになる */
export const MEMO_TAGS = ['次回修正', '質問', 'アイデア', '時間配分'];

/** 手書き欄の大きさ（CSS px。ストロークはこの座標で保存する） */
export const PAD = { w: 320, h: 150 };

const str = (v, max = 20000) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function validStroke(s) {
  return s && typeof s.id === 'string' && (s.t === 'pen' || s.t === 'hl') &&
    typeof s.c === 'string' && typeof s.w === 'number' &&
    Array.isArray(s.p) && s.p.length >= 3 && s.p.length % 3 === 0;
}

export function validMemo(m) {
  return !!m && typeof m === 'object' && typeof m.id === 'string';
}

/** 保存・読み込み用に整える（知らない項目は捨てる） */
export function cleanMemo(m) {
  return {
    id: m.id,
    v: str(m.v),
    ink: Array.isArray(m.ink) ? m.ink.filter(validStroke) : [],
    tags: Array.isArray(m.tags) ? [...new Set(m.tags.filter((t) => typeof t === 'string' && t).map((t) => t.slice(0, 40)))] : [],
    done: !!m.done,
    x: num(m.x), y: num(m.y),
    pt: str(m.pt, 200), pn: num(m.pn),
    at: num(m.at), up: num(m.up),
  };
}

export function validMemos(a) {
  return Array.isArray(a) ? a.filter(validMemo).map(cleanMemo) : [];
}

/** 中身があるか（空のメモはページを離れたときに片付ける） */
export function memoHasContent(m) {
  return !!(m.v.trim() || m.ink.length);
}

/** タグ（付けたタグ＋本文の #タグ） */
export function memoTags(m) {
  const out = new Set(m.tags);
  for (const x of m.v.matchAll(/(?:^|[\s　(（])#([^\s　#、。，．,.()（）]+)/g)) out.add(x[1]);
  return [...out];
}

/** 一覧用の 1 行の要約 */
export function memoSummary(m, max = 80) {
  const t = m.v.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

/**
 * 手書きをキャンバスに描く（cssW × cssH に縮小。PAD の座標で描いたもの）
 * 小さく表示するときは線が細くなりすぎないよう、太さを少し補う。
 */
export function drawMemoInk(canvas, ink, cssW = PAD.w, cssH = PAD.h) {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const W = Math.round(cssW * dpr), H = Math.round(cssH * dpr);
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const k = Math.min(cssW / PAD.w, cssH / PAD.h);
  ctx.setTransform(k * dpr, 0, 0, k * dpr, 0, 0);
  const thick = k < 0.8 ? 1 / Math.max(k, 0.3) * 0.8 : 1;
  for (const s of ink) drawStroke(ctx, thick === 1 ? s : { ...s, w: s.w * thick });
}
