// ビューア本体。依存なし。作品由来の文字列は textContent のみで出す（innerHTML は使わない）。
// 作品は埋め込まない。同じ配信元の目録 index/ で一覧を作り、作品ファイルはカードが画面に近づいたときに取得する。
(function () {
  'use strict';
  var grid = document.getElementById('grid');
  var bar = document.getElementById('bar');
  var countEl = document.getElementById('count');
  var pager = document.getElementById('pager');
  var PAGE_SIZE = 60;
  var TAG_BUTTONS = 40;
  var page = 0;
  var items = [];

  // 配信規約（README「利用側の約束」）: 知らない schema の目録は失敗、不正な項目は1件ずつ飛ばす
  var INDEX_SCHEMA = 'kneiro-asset-index/1';
  var PART_SCHEMA = 'kneiro-asset-index-part/1';
  var PART_PATH_RE = /^[A-Za-z]{2}(-[A-Za-z]{2})?\/[1-9][0-9]*\.json$/;
  var SHA_RE = /^[0-9a-f]{64}$/;
  var ITEM_SCHEMA = 'kneiro-asset/1';
  var PATH_RE = /^[a-z]+\/[a-z0-9]+(-[a-z0-9]+)*\.json$/;
  var ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  var KIND_OP = Object.assign(Object.create(null), { shape: 'add_shape', shape_composite: 'add_shape_composite', line: 'add_line', line_composite: 'add_line_composite', sound: 'add_sound' });
  var TIMEOUT_MS = 15000;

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
  function isWord(v) { return typeof v === 'string' && v !== ''; }
  function titleOf(it) {
    return pick(it.title, isWord) || { value: it.id, lang: '' };
  }
  // 表示言語の語の並び（文字列でない語と重複は除く）
  function tagsOf(it) {
    var found = pick(it.tags, function (v) { return Array.isArray(v) && v.some(isWord); });
    if (!found) return { value: [], lang: '' };
    return { value: found.value.filter(function (t, i, a) { return isWord(t) && a.indexOf(t) === i; }), lang: found.lang };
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

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function getJson(url) {
    var ac = new AbortController();
    var timer = setTimeout(function () { ac.abort(); }, TIMEOUT_MS);
    var done = function () { clearTimeout(timer); };
    return fetch(url, { cache: 'no-cache', redirect: 'error', signal: ac.signal }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (v) { done(); return v; }, function (e) { done(); throw e; });
  }

  // 目録: 親 index/index.json → 表示言語の分割ファイル。どれか1つでも読めない・件数が合わないときは全体を失敗にする
  function loadIndex() {
    return getJson('index/index.json').then(function (top) {
      var parts = isObj(top) && top.schema === INDEX_SCHEMA && isObj(top.languages) ? top.languages[lang] : null;
      if (!Array.isArray(parts)) throw new Error('index');
      return Promise.all(parts.map(function (p) {
        if (!isObj(p) || typeof p.path !== 'string' || !PART_PATH_RE.test(p.path) || !SHA_RE.test(p.sha256)) throw new Error('index');
        // ?v= は古いキャッシュを使わないための指定（内容の照合はしない）
        return getJson('index/' + p.path + '?v=' + p.sha256).then(function (json) {
          if (!isObj(json) || json.schema !== PART_SCHEMA || !Array.isArray(json.items) || json.items.length !== p.count) throw new Error('index part');
          return json.items;
        });
      })).then(function (lists) {
        var all = [].concat.apply([], lists);
        if (all.length !== top.count) throw new Error('index count');
        return readItems(all);
      });
    });
  }
  function readItems(list) {
    var seen = new Set();
    return list.filter(function (x) {
      var ok = isObj(x) && typeof x.id === 'string' && ID_RE.test(x.id) && !seen.has(x.id)
        && typeof x.path === 'string' && PATH_RE.test(x.path)
        && typeof x.kind === 'string' && x.kind in KIND_OP
        && isObj(x.title) && LANGS.some(function (l) { return isWord(x.title[l]); })
        && Number.isSafeInteger(x.duration_ms) && x.duration_ms > 0 && isWord(x.license);
      if (ok) seen.add(x.id);
      return ok;
    });
  }
  // 作品ファイルは目録の項目と一致し、その kind の追加 op が1件だけのものを受け付ける
  function readWork(json, it) {
    var env = isObj(json) && json.schema === ITEM_SCHEMA && json.id === it.id && json.kind === it.kind ? json.ops : null;
    if (!isObj(env) || env.version !== 1 || !Array.isArray(env.ops) || env.ops.length !== 1 || !isObj(env.ops[0]) || env.ops[0].op !== KIND_OP[it.kind]) throw new Error('work');
    return env;
  }

  // 取れた作品は保持し、id ごとに1回だけ取得する。失敗は保持しない（絞り込みの切替で再試行される）
  var works = new Map(), pending = new Map();
  function loadWork(it) {
    if (!pending.has(it.id)) {
      var p = getJson('common/' + it.path).then(function (json) {
        var env = readWork(json, it);
        works.set(it.id, env);
        return env;
      });
      p.catch(function () { pending.delete(it.id); });
      pending.set(it.id, p);
    }
    return pending.get(it.id);
  }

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
      page = 0;
      refreshBar();
      render();
    });
    bar.appendChild(b);
    return b;
  }
  var extraTags = [], showAllTags = false, moreButton = null;
  function refreshBar() {
    Array.prototype.forEach.call(bar.children, function (b) {
      if (b.dataset.group) b.setAttribute('aria-pressed', String(filter[b.dataset.group] === b.dataset.value));
    });
    // 畳んでいても、選んでいるタグは隠さない
    extraTags.forEach(function (b) { b.hidden = !showAllTags && filter.tag !== b.dataset.value; });
    if (moreButton) {
      moreButton.textContent = showAllTags ? '少なく表示' : 'すべて表示';
      moreButton.setAttribute('aria-expanded', String(showAllTags));
    }
  }
  // タグのボタンは、表示言語で2件以上の作品が使う語のうち多い順に40語。残りは「すべて表示」で出す（カード内には全部出す）
  function buildBar() {
    var kinds = [], uses = new Map(), tagLang = new Map();
    items.forEach(function (it) {
      if (kinds.indexOf(it.kind) < 0) kinds.push(it.kind);
      var own = tagsOf(it);
      own.value.forEach(function (t) {
        uses.set(t, (uses.get(t) || 0) + 1);
        if (!tagLang.has(t)) tagLang.set(t, own.lang);
      });
    });
    kinds.forEach(function (k) { chip(KIND_LABEL[k], 'kind', k); });
    var tags = Array.from(uses.keys()).filter(function (t) { return uses.get(t) >= 2; }).sort();
    var top = new Set(tags.slice().sort(function (a, b) { return uses.get(b) - uses.get(a); }).slice(0, TAG_BUTTONS));
    tags.forEach(function (t) {
      var b = mark(chip('#' + t, 'tag', t), tagLang.get(t));
      if (!top.has(t)) extraTags.push(b);
    });
    if (extraTags.length) {
      moreButton = el('button', 'more');
      moreButton.type = 'button';
      moreButton.addEventListener('click', function () { showAllTags = !showAllTags; refreshBar(); });
      bar.appendChild(moreButton);
    }
    refreshBar();
  }

  var audioCtx = null;
  function play(env, btn) {
    btn.disabled = true;
    var label = btn.textContent;
    btn.textContent = '生成中…';
    KN.renderPcm(env.ops[0]).then(function (r) {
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

  // カードと、作品を取得できたときの反映（load）を作る。コピー・試聴は取得できるまで押せない
  function card(it) {
    var c = el('article', 'card');
    var title = titleOf(it);
    c.appendChild(mark(el('h2', '', title.value), title.lang));
    var meta = el('div', 'meta');
    meta.appendChild(el('span', '', KIND_LABEL[it.kind]));
    meta.appendChild(el('span', '', (Math.round(it.duration_ms / 100) / 10) + ' 秒'));
    meta.appendChild(el('span', '', 'license: ' + it.license));
    if (it.fit) meta.appendChild(el('span', 'fit', '追加後に拡大が必要'));
    c.appendChild(meta);
    var stage = el('div', 'stage');
    c.appendChild(stage);
    var acts = el('div', 'acts');
    var isShape = it.kind === 'shape' || it.kind === 'shape_composite';
    var env = null, pb = null;
    if (it.kind === 'sound') {
      pb = el('button', 'primary', '▶ 試聴'); pb.type = 'button'; pb.disabled = true;
      pb.addEventListener('click', function () { play(env, pb); });
      acts.appendChild(pb);
      stage.appendChild(el('div', 'note', '「試聴」で生成して再生します（seed 固定。毎回同じ音）'));
    } else if (isShape) {
      stage.appendChild(el('div', 'note loading', '読み込み中…'));
    } else {
      stage.appendChild(el('div', 'note', 'この種類はプレビュー未対応です（JSON は使えます）'));
    }
    var cb = el('button', '', 'ops JSON をコピー'); cb.type = 'button'; cb.disabled = true; cb.dataset.label = cb.textContent;
    cb.addEventListener('click', function () { copyText(JSON.stringify(env, null, 1), cb); });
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

    function show(work) {
      env = work;
      cb.disabled = false;
      if (pb) pb.disabled = false;
      if (!isShape) return;
      stage.textContent = '';
      var cv = document.createElement('canvas');
      stage.appendChild(cv);
      try { KN.drawShape(cv, it.kind, work.ops[0], 480); } catch (e) { stage.removeChild(cv); stage.appendChild(el('div', 'note err', '描画できません')); }
    }
    function fail() {
      stage.textContent = '';
      stage.appendChild(el('div', 'note err', '作品を読み込めませんでした。再読み込みしてください'));
    }
    return { el: c, show: show, load: function () { loadWork(it).then(show, fail); } };
  }

  var observer = null;
  function render() {
    if (observer) observer.disconnect();
    var loaders = new Map();
    observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        observer.unobserve(e.target);
        loaders.get(e.target)();
      });
    }, { rootMargin: '200px' });
    while (grid.firstChild) grid.removeChild(grid.firstChild);
    var shown = items.filter(function (it) {
      return (!filter.kind || it.kind === filter.kind) && (!filter.tag || tagsOf(it).value.indexOf(filter.tag) >= 0);
    });
    var pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
    page = Math.min(page, pages - 1);
    shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).forEach(function (it) {
      try {
        var c = card(it);
        grid.appendChild(c.el);
        if (works.has(it.id)) c.show(works.get(it.id));
        else {
          loaders.set(c.el, c.load);
          observer.observe(c.el);
        }
      } catch (e) { /* 壊れた作品は飛ばす */ }
    });
    countEl.textContent = shown.length + ' / ' + items.length + ' 件';
    renderPager(pages);
  }

  var prev = el('button', '', '前へ'), next = el('button', '', '次へ'), pageLabel = el('span');
  function turn(step) {
    page += step;
    render();
    bar.scrollIntoView({ block: 'start' });
  }
  prev.type = next.type = 'button';
  prev.addEventListener('click', function () { turn(-1); });
  next.addEventListener('click', function () { turn(1); });
  pager.appendChild(prev);
  pager.appendChild(pageLabel);
  pager.appendChild(next);
  function renderPager(pages) {
    pager.hidden = pages < 2;
    prev.disabled = page === 0;
    next.disabled = page >= pages - 1;
    pageLabel.textContent = (page + 1) + ' / ' + pages + ' ページ';
  }

  if (location.protocol === 'file:') {
    showError('ファイルを直接開くと作品を読み込めません。公開ページを開くか、HTTP サーバー経由で開いてください（例: このフォルダで python -m http.server --bind 127.0.0.1）');
    return;
  }
  var loading = el('p', 'sub', '読み込み中…');
  grid.parentNode.insertBefore(loading, grid);
  loadIndex().then(function (list) {
    items = list;
    loading.remove();
    buildBar();
    render();
  }).catch(function () {
    loading.remove();
    showError('作品の目録を読み込めませんでした。通信を確認して、再読み込みしてください');
  });
})();
