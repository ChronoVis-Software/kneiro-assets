// ビューア本体。依存なし。作品由来の文字列は textContent のみで出す（innerHTML は使わない）。
(function () {
  'use strict';
  var grid = document.getElementById('grid');
  var bar = document.getElementById('bar');
  var countEl = document.getElementById('count');
  var items = [];
  try {
    var parsed = JSON.parse(document.getElementById('data').textContent);
    if (Array.isArray(parsed)) items = parsed.filter(function (x) { return x && typeof x === 'object' && x.ops && Array.isArray(x.ops.ops); });
  } catch (e) { showError('作品データを読めませんでした'); }

  // 端末の言語を作品の8言語に寄せる: 完全一致 → 主言語が同じコード → en（大文字・小文字は区別しない）
  var LANGS = ['ja', 'en', 'ar', 'de', 'es', 'ko', 'pt-BR', 'zh-TW'];
  function pickLang(code) {
    var c = String(code || '').toLowerCase();
    var primary = c.split('-')[0];
    return LANGS.filter(function (l) { return l.toLowerCase() === c; })[0]
      || LANGS.filter(function (l) { return l.split('-')[0] === primary; })[0]
      || 'en';
  }
  var lang = pickLang(navigator.language);
  // 言語キーの辞書から「表示言語 → en → ja」の順で選ぶ。lang は実際に選んだ言語
  function pick(dict, valid) {
    var d = dict && typeof dict === 'object' ? dict : {};
    var found = [lang, 'en', 'ja'].filter(function (l) { return valid(d[l]); })[0];
    return found ? { value: d[found], lang: found } : null;
  }
  function titleOf(it) {
    return pick(it.title, function (v) { return typeof v === 'string' && v !== ''; }) || { value: String(it.id || '(untitled)'), lang: '' };
  }
  function tagsOf(it) {
    return pick(it.tags, Array.isArray) || { value: [], lang: '' };
  }
  // 作品由来の文字にだけ、言語と文字の向きを付ける（画面の文言は日本語のまま）
  function mark(e, l) {
    if (l) e.lang = l;
    e.dir = 'auto';
    return e;
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function showError(msg) { var p = el('p', 'err', msg); grid.parentNode.insertBefore(p, grid); }

  var KIND_LABEL = Object.assign(Object.create(null), { shape: '図形', shape_composite: '図形（組み合わせ）', line: '線', line_composite: '線（組み合わせ）', sound: '効果音' });
  var filter = { kind: '', tag: '' };

  function chip(label, group, value) {
    var b = el('button', '', label);
    b.type = 'button';
    b.setAttribute('aria-pressed', 'false');
    b.dataset.group = group;
    b.dataset.value = value;
    b.addEventListener('click', function () {
      filter[group] = filter[group] === value ? '' : value;
      refreshBar();
      render();
    });
    bar.appendChild(b);
    return b;
  }
  function refreshBar() {
    Array.prototype.forEach.call(bar.children, function (b) {
      b.setAttribute('aria-pressed', String(filter[b.dataset.group] === b.dataset.value));
    });
  }
  var kinds = [], tags = [], tagLang = Object.create(null);
  items.forEach(function (it) {
    if (kinds.indexOf(it.kind) < 0) kinds.push(it.kind);
    var own = tagsOf(it);
    own.value.forEach(function (t) { if (tags.indexOf(t) < 0) { tags.push(t); tagLang[t] = own.lang; } });
  });
  kinds.forEach(function (k) { chip(KIND_LABEL[k] || String(k), 'kind', k); });
  tags.sort().forEach(function (t) { mark(chip('#' + t, 'tag', t), tagLang[t]); });

  var audioCtx = null;
  function play(it, btn) {
    btn.disabled = true;
    var label = btn.textContent;
    btn.textContent = '生成中…';
    KN.renderPcm(it.ops.ops[0]).then(function (r) {
      var AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = audioCtx || new AC();
      var n = r.channels[0].length;
      var buf = audioCtx.createBuffer(r.channels.length, n, r.sampleRate);
      r.channels.forEach(function (c, i) { buf.copyToChannel(c, i); });
      var src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(audioCtx.destination);
      src.onended = function () { btn.disabled = false; btn.textContent = label; };
      var go = function () { src.start(); btn.textContent = '再生中…'; };
      if (audioCtx.state === 'suspended') audioCtx.resume().then(go, fail); else go();
    }).catch(fail);
    function fail() { btn.disabled = false; btn.textContent = label; btn.title = '再生できませんでした'; }
  }

  function copyText(text, btn) {
    var done = function () { var l = btn.dataset.label; btn.textContent = 'コピーしました'; setTimeout(function () { btn.textContent = l; }, 1400); };
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, fallback); } else fallback();
    function fallback() {
      var ta = el('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { if (document.execCommand('copy')) done(); else btn.textContent = 'コピーできません'; } catch (e) { btn.textContent = 'コピーできません'; }
      document.body.removeChild(ta);
    }
  }

  function card(it) {
    var c = el('article', 'card');
    var title = titleOf(it);
    c.appendChild(mark(el('h2', '', String(title.value)), title.lang));
    var meta = el('div', 'meta');
    meta.appendChild(el('span', '', KIND_LABEL[it.kind] || String(it.kind)));
    meta.appendChild(el('span', '', (Math.round(Number(it.duration_ms) / 100) / 10) + ' 秒'));
    meta.appendChild(el('span', '', 'license: ' + it.license));
    if (it.fit) meta.appendChild(el('span', 'fit', '追加後に拡大が必要'));
    c.appendChild(meta);
    var stage = el('div', 'stage');
    c.appendChild(stage);
    var acts = el('div', 'acts');
    if (it.kind === 'sound') {
      var pb = el('button', 'primary', '▶ 試聴'); pb.type = 'button';
      pb.addEventListener('click', function () { play(it, pb); });
      acts.appendChild(pb);
      stage.appendChild(el('div', 'note', '「試聴」で生成して再生します（seed 固定。毎回同じ音）'));
    } else if (it.kind === 'shape' || it.kind === 'shape_composite') {
      var cv = document.createElement('canvas');
      stage.appendChild(cv);
      try { KN.drawShape(cv, it.kind, it.ops.ops[0], 480); } catch (e) { stage.removeChild(cv); stage.appendChild(el('div', 'note err', '描画できません')); }
    } else {
      stage.appendChild(el('div', 'note', 'この種類はプレビュー未対応です（JSON は使えます）'));
    }
    var json = JSON.stringify(it.ops, null, 1);
    var cb = el('button', '', 'ops JSON をコピー'); cb.type = 'button'; cb.dataset.label = cb.textContent;
    cb.addEventListener('click', function () { copyText(json, cb); });
    acts.appendChild(cb);
    c.appendChild(acts);
    var tg = el('div', 'meta');
    var own = tagsOf(it);
    own.value.forEach(function (t) { tg.appendChild(mark(el('span', '', '#' + t), own.lang)); });
    c.appendChild(tg);
    var d = el('details');
    d.appendChild(el('summary', '', 'CLI で追加する'));
    d.appendChild(el('pre', '', '# 上でコピーした JSON を ops.json に保存して:\nnode kneiro.mjs apply my.kneiro --ops ops.json --dry-run\nnode kneiro.mjs apply my.kneiro --ops ops.json\n# 取り込み後の長さ・位置は apply 後に set_* で調整（時刻は 0 起点で入っています）'));
    c.appendChild(d);
    return c;
  }

  function render() {
    while (grid.firstChild) grid.removeChild(grid.firstChild);
    var shown = items.filter(function (it) {
      return (!filter.kind || it.kind === filter.kind) && (!filter.tag || tagsOf(it).value.indexOf(filter.tag) >= 0);
    });
    shown.forEach(function (it) {
      try { grid.appendChild(card(it)); } catch (e) { /* 壊れた作品は飛ばす */ }
    });
    countEl.textContent = shown.length + ' / ' + items.length + ' 件';
  }
  render();
})();
