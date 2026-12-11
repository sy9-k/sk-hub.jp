/* パソコン受験 模擬試験（IELTS・英検 S-CBT）。公式のものではありません。データは data.js。 */
(function () {
  'use strict';
  var EX = window.CBT_EXAMS, app = document.getElementById('app');
  var S = null, timer = null, TF = { T: 'TRUE', F: 'FALSE', NG: 'NOT GIVEN' };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function mmss(s) { s = Math.max(0, Math.round(s)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }
  function fs(n) { try { return Math.min(26, Math.max(13, +(localStorage.getItem('cbt_fs')) || 17)) + (n || 0); } catch (e) { return 17; } }
  function setFs(px) { px = Math.min(26, Math.max(13, px)); try { localStorage.setItem('cbt_fs', px); } catch (e) {} document.documentElement.style.setProperty('--fs', px + 'px'); }

  /* ---------- ホーム ---------- */
  function home() {
    stopAll(); S = null;
    document.title = 'パソコン受験 模擬試験（IELTS・英検 S-CBT） | SK';
    app.innerHTML =
      '<div class="home"><h1>パソコン受験 模擬試験</h1>' +
      '<p class="lead">IELTS（コンピューター版）と英検 S-CBT の、本番に近い画面で練習できます。タイマー、問題番号の見直し、本文のハイライト、Speaking の録音まで。ログインや登録は要りません。</p>' +
      '<div class="cards">' + ['ielts', 'eiken'].map(function (id) {
        var e = EX[id];
        return '<div class="card" data-ex="' + id + '"><h2>' + esc(e.name) + '</h2><p>' + esc(e.blurb) + '</p>' +
          (e.levels ? '<div class="row"><label>級</label><select class="lv">' + e.levels.map(function (l) { return '<option value="' + l.id + '">' + l.name + '</option>'; }).join('') + '</select></div>' : '') +
          '<div class="row"><label>時間</label><select class="sc"><option value="1">本番の時間</option><option value="1.5">1.5 倍（ゆっくり）</option><option value="0">制限なし（練習）</option></select></div>' +
          '<button class="btn go">はじめる</button></div>';
      }).join('') + '</div>' +
      '<div class="note">・問題はすべて SK のオリジナルのサンプルです。公式の過去問や実際の問題は使っていません。本番は科目ごとの問題数も時間も、ここよりずっと多くなります。<br>' +
      '・IELTS は British Council・IDP・Cambridge の、英検は日本英語検定協会の登録商標です。このページはそれらとは関係のない非公式の練習用ツールで、点数・級・バンドの判定はしません（正答数だけ出ます）。<br>' +
      '・Listening は、お使いのブラウザの音声合成で読み上げます（機器や声によって聞こえ方が違います）。Speaking の録音は端末の中だけで扱い、どこにも送りません。<br>' +
      '・Chrome / Edge / Safari の最新版、PC での利用をおすすめします。</div></div>';
    $$('.card').forEach(function (c) {
      $('.go', c).onclick = function () {
        var id = c.dataset.ex, lv = $('.lv', c) ? $('.lv', c).value : null;
        start(id, lv, parseFloat($('.sc', c).value));
      };
    });
  }

  function start(id, lv, scale) {
    var e = EX[id], secs = e.sectionsByLevel ? e.sectionsByLevel[lv] : e.sections;
    var n = 0;
    secs = secs.map(function (s, si) {
      return Object.assign({}, s, { parts: s.parts.map(function (p, pi) {
        return Object.assign({}, p, { qs: p.qs.map(function (q, qi) { n++; return Object.assign({}, q, { id: s.id + pi + '_' + qi, no: n }); }) });
      }) });
    });
    S = { exam: e, level: lv, levelName: lv ? e.levels.filter(function (l) { return l.id === lv; })[0].name : '', scale: scale, secs: secs, si: 0, pi: 0, ans: {}, flags: {}, plays: {}, recs: {}, hl: {}, remain: 0, over: false };
    document.title = e.short + ' 模擬試験 | SK';
    intro();
  }

  /* ---------- 説明画面 ---------- */
  function intro() {
    stopAll();
    var sec = S.secs[S.si], mins = sec.minutes * (S.scale || 1);
    app.innerHTML = topbar('', false) +
      '<div class="panel"><h2>' + esc(sec.name) + '（' + (S.si + 1) + ' / ' + S.secs.length + '）</h2>' +
      '<p>' + (S.scale === 0 ? '制限時間: なし（練習）' : '制限時間: <b>' + Math.round(mins) + ' 分</b>') + '　／　問題数: ' + qcount(sec) + '</p>' +
      '<ul>' + sec.intro.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '<li>いったん科目を終えると、前の科目には戻れません。</li></ul>' +
      (sec.kind === 'listening' ? '<p><button class="btn ghost" id="vol">音量チェック（音を出す）</button> <span class="pnote" id="volst"></span></p>' : '') +
      (sec.kind === 'speaking' ? '<p><button class="btn ghost" id="mic">マイクチェック</button> <span class="pnote" id="micst"></span></p>' : '') +
      '<p><button class="btn" id="begin">' + esc(sec.name) + ' をはじめる</button> <button class="btn ghost" id="quit">やめる</button></p></div>';
    $('#begin').onclick = beginSection;
    $('#quit').onclick = function () { if (confirm('模擬試験をやめてホームに戻りますか？')) home(); };
    if ($('#vol')) $('#vol').onclick = function () { speak('This is a sound check. If you can hear this, the volume is fine.', S.exam.lang, function () { $('#volst').textContent = '聞こえない場合は、端末の音量とヘッドホンを確認してください。'; }); };
    if ($('#mic')) $('#mic').onclick = function () { micCheck($('#micst')); };
  }
  function qcount(sec) { var n = 0; sec.parts.forEach(function (p) { n += p.qs.length; }); return n; }

  function beginSection() {
    var sec = S.secs[S.si];
    S.pi = 0; S.over = false;
    S.remain = S.scale === 0 ? 0 : Math.round(sec.minutes * 60 * S.scale);
    render();
    clearInterval(timer);
    timer = setInterval(tick, 1000);
    tick(true);
  }
  function tick(first) {
    var el = $('.timer'); if (!el) return;
    if (S.scale === 0) { el.textContent = '制限なし'; return; }
    if (!first) S.remain--;
    el.textContent = mmss(S.remain);
    el.className = 'timer' + (S.remain <= 60 ? ' danger' : S.remain <= 300 ? ' warn' : '');
    if (S.remain <= 0) { clearInterval(timer); S.over = true; modal('<h3>時間になりました</h3><p>この科目を終了します。</p>', [['次へ', finishSection]]); }
  }

  /* ---------- 画面 ---------- */
  function topbar(timerHtml, tools) {
    var sec = S && S.secs[S.si];
    return '<div class="top"><div class="ttl">' + esc(S ? S.exam.name + (S.levelName ? ' ' + S.levelName : '') : '') + ' <span class="sec">' + (sec ? '— ' + esc(sec.name) : '') + '</span></div>' +
      (tools ? (sec.kind === 'reading' ? '<button class="tbtn" id="hl">ハイライト</button><button class="tbtn" id="hlc">解除</button>' : '') + '<button class="tbtn" id="fm">A−</button><button class="tbtn" id="fp">A＋</button>' : '') +
      (timerHtml || '') + '</div>';
  }
  function render() {
    var sec = S.secs[S.si], part = sec.parts[S.pi];
    var split = !!part.passage || !!part.prompt;
    var left = '';
    if (part.passage) left = S.hl[S.si + '_' + S.pi] || part.passage;
    else if (part.prompt) left = '<h3>' + esc(part.title) + '</h3><p>' + part.prompt + '</p>';
    app.innerHTML = topbar('<div class="timer">--:--</div>', true) +
      '<div class="stage"><div class="main ' + (split ? 'split' : 'single') + '">' +
      (split ? '<div class="left" id="left">' + left + '</div>' : '') +
      '<div class="right" id="right"><p class="ptitle">' + esc(part.title) + '</p><p class="pnote">' + esc(part.note || '') + '</p>' +
      part.qs.map(function (q) { return qHtml(q, part); }).join('') + '</div></div>' +
      '<div class="bottom"><div class="pal" id="pal"></div>' +
      '<button class="btn ghost" id="prev"' + (S.pi === 0 ? ' disabled' : '') + '>◀ 前へ</button>' +
      '<button class="btn ghost" id="next"' + (S.pi === sec.parts.length - 1 ? ' disabled' : '') + '>次へ ▶</button>' +
      '<button class="btn" id="fin">' + esc(sec.name) + ' を終える</button></div></div>';
    document.documentElement.style.setProperty('--fs', fs() + 'px');
    bind(); palette(); tick(true);
  }
  function qHtml(q, part) {
    var h = '<div class="q' + (S.flags[q.id] ? ' flag' : '') + '" id="q_' + q.id + '"><button class="flagb" data-f="' + q.id + '">' + (S.flags[q.id] ? '★ 見直し' : '☆ 見直し') + '</button>';
    var a = S.ans[q.id];
    if (q.audio && q.t !== 'speak' || (q.t === 'speak' && q.audio)) h += audioBar(q.id, q.audio, q.plays || (q.t === 'speak' ? 99 : 1));
    if (q.t === 'fill') {
      h += '<div class="qt"><span class="qn">' + q.no + '</span>' + esc(q.q).replace('___', '<input class="fill" data-a="' + q.id + '" value="' + esc(a || '') + '" autocomplete="off" spellcheck="false">') + '</div>';
    } else if (q.t === 'mcq' || q.t === 'tfng') {
      var opts = q.t === 'tfng' ? [['T', 'TRUE'], ['F', 'FALSE'], ['NG', 'NOT GIVEN']] : q.o.map(function (o, i) { return [i, o]; });
      h += '<div class="qt"><span class="qn">' + q.no + '</span>' + esc(q.q) + '</div><div class="opts">' + opts.map(function (o) {
        return '<label><input type="radio" name="r_' + q.id + '" data-a="' + q.id + '" value="' + o[0] + '"' + (String(a) === String(o[0]) ? ' checked' : '') + '><span>' + (q.t === 'mcq' ? 'ABCD'[o[0]] + '. ' : '') + esc(o[1]) + '</span></label>';
      }).join('') + '</div>';
    } else if (q.t === 'write') {
      h += '<div class="qt"><span class="qn">' + q.no + '</span>' + esc(q.q) + '</div><textarea class="wr" data-a="' + q.id + '" placeholder="ここに英語で書きます" spellcheck="false">' + esc(a || '') + '</textarea><div class="wc" id="wc_' + q.id + '"></div>';
    } else if (q.t === 'speak') {
      h += '<div class="qt"><span class="qn">' + q.no + '</span>' + q.q + '</div>' + (q.note ? '<div class="pnote" style="margin-left:36px">' + esc(q.note) + '</div>' : '') +
        '<div class="rec" data-r="' + q.id + '"><button class="btn ghost rbtn">● 録音</button><span class="rst pnote"></span>' + (S.recs[q.id] ? '<audio controls src="' + S.recs[q.id] + '"></audio>' : '') + '</div>';
    }
    return h + '</div>';
  }
  function audioBar(id, text, plays) {
    var used = S.plays[id] || 0, left = plays - used;
    return '<div class="audio" data-au="' + id + '"><button class="btn ghost abtn"' + (left <= 0 ? ' disabled' : '') + '>▶ 再生</button><span class="st">' + (plays >= 99 ? '何度でも再生できます' : left > 0 ? '再生できる回数: ' + left : '再生ずみ（これ以上は再生できません）') + '</span></div>';
  }

  function bind() {
    var sec = S.secs[S.si], part = sec.parts[S.pi];
    $('#fm').onclick = function () { setFs(fs() - 1); }; $('#fp').onclick = function () { setFs(fs() + 1); };
    if ($('#hl')) {
      $('#hl').onclick = function () {
        var sel = getSelection(), left = $('#left');
        if (!left || !sel.rangeCount || sel.isCollapsed || !left.contains(sel.anchorNode) || !left.contains(sel.focusNode)) return toast('本文の語句を選択してから押してください');
        try { var m = document.createElement('mark'); sel.getRangeAt(0).surroundContents(m); sel.removeAllRanges(); }
        catch (e) { toast('段落をまたぐ選択は、段落ごとに分けて選んでください'); }
      };
      $('#hlc').onclick = function () { $$('mark', $('#left')).forEach(function (m) { m.replaceWith.apply(m, m.childNodes); }); $('#left').normalize(); };
    }
    $('#prev').onclick = function () { go(S.pi - 1); }; $('#next').onclick = function () { go(S.pi + 1); };
    $('#fin').onclick = confirmFinish;
    $$('[data-a]').forEach(function (el) {
      el.addEventListener(el.tagName === 'INPUT' && el.type === 'radio' ? 'change' : 'input', function () { S.ans[el.dataset.a] = el.value; palette(); if (el.classList.contains('wr')) wc(el); });
      if (el.classList.contains('wr')) wc(el);
    });
    $$('.flagb').forEach(function (b) { b.onclick = function () { var id = b.dataset.f; S.flags[id] = !S.flags[id]; $('#q_' + id).classList.toggle('flag', !!S.flags[id]); b.textContent = S.flags[id] ? '★ 見直し' : '☆ 見直し'; palette(); }; });
    $$('.audio').forEach(function (a) {
      $('.abtn', a).onclick = function () {
        var id = a.dataset.au, q = findQ(id), plays = q.plays || (q.t === 'speak' ? 99 : 1);
        if ((S.plays[id] || 0) >= plays) return;
        S.plays[id] = (S.plays[id] || 0) + 1; var b = this; b.disabled = true;
        $('.st', a).textContent = '再生中…';
        speak(q.audio, S.exam.lang, function () { var left = plays - S.plays[id]; b.disabled = left <= 0; $('.st', a).textContent = plays >= 99 ? '何度でも再生できます' : left > 0 ? '再生できる回数: ' + left : '再生ずみ（これ以上は再生できません）'; });
      };
    });
    $$('.rec').forEach(function (r) { $('.rbtn', r).onclick = function () { recToggle(r); }; });
  }
  function findQ(id) { var f; S.secs.forEach(function (s) { s.parts.forEach(function (p) { p.qs.forEach(function (q) { if (q.id === id) f = q; }); }); }); return f; }
  function wc(ta) {
    var q = findQ(ta.dataset.a), n = (ta.value.trim().match(/\S+/g) || []).length, el = $('#wc_' + q.id);
    el.textContent = '語数: ' + n + '（' + q.min + (q.max ? '〜' + q.max : ' 語以上') + '）'; el.className = 'wc' + (n >= q.min && (!q.max || n <= q.max + 10) ? ' ok' : '');
  }
  function go(i) { saveHl(); S.pi = i; stopAll(); render(); }
  function saveHl() { var l = $('#left'); if (l && S.secs[S.si].parts[S.pi].passage) S.hl[S.si + '_' + S.pi] = l.innerHTML; }

  function answered(q) { var a = S.ans[q.id]; return a != null && String(a).trim() !== ''; }
  function palette() {
    var sec = S.secs[S.si], h = '';
    sec.parts.forEach(function (p, pi) {
      if (pi) h += '<span class="sep"></span>';
      p.qs.forEach(function (q) {
        var d = q.t === 'speak' ? !!S.recs[q.id] : answered(q);
        h += '<button data-pi="' + pi + '" data-q="' + q.id + '" class="' + (d ? 'done ' : '') + (S.flags[q.id] ? 'flag ' : '') + (pi === S.pi ? 'cur' : '') + '" title="' + (S.flags[q.id] ? '見直し' : d ? '解答ずみ' : '未解答') + '">' + q.no + '</button>';
      });
    });
    var pal = $('#pal'); pal.innerHTML = h;
    $$('button', pal).forEach(function (b) {
      b.onclick = function () { var pi = +b.dataset.pi; if (pi !== S.pi) go(pi); var q = $('#q_' + b.dataset.q); if (q) q.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
    });
  }

  function confirmFinish() {
    saveHl();
    var sec = S.secs[S.si], un = 0, fl = 0;
    sec.parts.forEach(function (p) { p.qs.forEach(function (q) { if (q.t !== 'speak' ? !answered(q) : !S.recs[q.id]) un++; if (S.flags[q.id]) fl++; }); });
    modal('<h3>' + esc(sec.name) + ' を終えますか？</h3><p>未解答: <b>' + un + '</b> 問　／　見直しのしるし: <b>' + fl + '</b> 問</p><p class="pnote">終えると、この科目には戻れません。</p>',
      [['もどる', null], ['終える', finishSection]]);
  }
  function finishSection() {
    clearInterval(timer); stopAll(); closeModal();
    if (S.si < S.secs.length - 1) { S.si++; intro(); } else result();
  }

  /* ---------- 採点・結果 ---------- */
  function norm(s) { return String(s).toLowerCase().replace(/[£$,\s]/g, '').replace(/[.。]+$/, ''); }
  function correct(q) {
    var a = S.ans[q.id]; if (a == null || a === '') return false;
    if (q.t === 'mcq') return +a === q.a;
    if (q.t === 'tfng') return a === q.a;
    if (q.t === 'fill') return q.a.some(function (x) { return norm(x) === norm(a); });
    return false;
  }
  function result() {
    stopAll(); document.documentElement.style.removeProperty('--fs');
    var html = '<div class="panel"><h2>結果</h2><p class="pnote">自動採点は、選択式・穴埋めだけです。Writing と Speaking は採点せず、あなたの答えを見直せます。公式の点数・バンド・合否とは関係ありません。</p><div class="sum">';
    var body = '';
    S.secs.forEach(function (sec) {
      var tot = 0, ok = 0, rows = '', extra = '';
      sec.parts.forEach(function (p) { p.qs.forEach(function (q) {
        if (q.t === 'write') {
          var t = S.ans[q.id] || '', n = (t.trim().match(/\S+/g) || []).length;
          extra += '<h4>' + esc(sec.name) + '（' + n + ' 語）</h4><div style="white-space:pre-wrap;border:1px solid #e5e9ee;border-radius:8px;padding:10px;line-height:1.8">' + (t ? esc(t) : '<span class="pnote">（未記入）</span>') + '</div>' +
            '<p class="pnote">見直しの観点: ① 設問に答えている ② 理由・例がある ③ 段落や接続語で構成されている ④ 語数が足りている ⑤ スペル・文法の誤りを減らせた</p>';
        } else if (q.t === 'speak') {
          extra += '<h4>' + esc(sec.name) + ' — 問題 ' + q.no + '</h4>' + (S.recs[q.id] ? '<audio controls src="' + S.recs[q.id] + '"></audio>' : '<p class="pnote">（録音なし）</p>');
        } else {
          tot++; var c = correct(q); if (c) ok++;
          var your = S.ans[q.id], yt = your == null || your === '' ? '—' : q.t === 'mcq' ? 'ABCD'[+your] + '. ' + q.o[+your] : q.t === 'tfng' ? TF[your] : your;
          var ct = q.t === 'mcq' ? 'ABCD'[q.a] + '. ' + q.o[q.a] : q.t === 'tfng' ? TF[q.a] : q.a[0];
          rows += '<tr><td>' + q.no + '</td><td class="' + (c ? 'good' : 'bad') + '">' + (c ? '○' : '×') + '</td><td>' + esc(yt) + '</td><td>' + esc(ct) + '</td></tr>';
        }
      }); });
      if (tot) { html += '<div><span>' + esc(sec.name) + '</span><b>' + ok + ' / ' + tot + '</b></div>'; body += '<h4>' + esc(sec.name) + '</h4><table class="rv"><tr><th>#</th><th></th><th>あなたの答え</th><th>正解</th></tr>' + rows + '</table>'; }
      body += extra;
    });
    html += '</div>' + body + '<p><button class="btn" id="again">もう一度</button> <button class="btn ghost" id="home">ホームへ</button></p></div>';
    app.innerHTML = topbar('', false) + html;
    $('#again').onclick = function () { start(S.exam.id, S.level, S.scale); };
    $('#home').onclick = home;
  }

  /* ---------- 音声・録音 ---------- */
  function speak(text, lang, done) {
    if (!('speechSynthesis' in window)) { toast('このブラウザは音声の読み上げに対応していません'); if (done) done(); return; }
    speechSynthesis.cancel();
    var u = new SpeechSynthesisUtterance(text); u.lang = lang; u.rate = 0.95;
    var vs = speechSynthesis.getVoices().filter(function (v) { return v.lang && v.lang.replace('_', '-').toLowerCase() === lang.toLowerCase(); });
    if (vs[0]) u.voice = vs[0];
    u.onend = u.onerror = function () { if (done) done(); };
    speechSynthesis.speak(u);
  }
  var rec = null;
  function recToggle(box) {
    var st = $('.rst', box), btn = $('.rbtn', box), id = box.dataset.r;
    if (rec && rec.mr.state === 'recording') { rec.mr.stop(); return; }
    if (!navigator.mediaDevices || !window.MediaRecorder) { st.textContent = 'このブラウザは録音に対応していません（Chrome などをお使いください）。'; return; }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      var chunks = [], mr = new MediaRecorder(stream); rec = { mr: mr, stream: stream };
      mr.ondataavailable = function (e) { if (e.data.size) chunks.push(e.data); };
      mr.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); });
        S.recs[id] = URL.createObjectURL(new Blob(chunks, { type: mr.mimeType || 'audio/webm' }));
        btn.textContent = '● 録りなおす'; st.textContent = '録音しました。';
        var old = $('audio', box); if (old) old.remove();
        var a = document.createElement('audio'); a.controls = true; a.src = S.recs[id]; box.appendChild(a); palette();
      };
      mr.start(); btn.innerHTML = '■ 停止'; st.innerHTML = '<span class="dot" style="display:inline-block"></span> 録音中…';
    }).catch(function () { st.textContent = 'マイクを使えません。ブラウザのマイクの許可を確認してください（録音なしで進めることもできます）。'; });
  }
  function micCheck(el) {
    if (!navigator.mediaDevices) { el.textContent = 'このブラウザはマイクに対応していません。'; return; }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) { s.getTracks().forEach(function (t) { t.stop(); }); el.textContent = 'マイクを使えます。'; }).catch(function () { el.textContent = 'マイクを使えません。許可を確認してください。'; });
  }
  function stopAll() { try { speechSynthesis.cancel(); } catch (e) {} if (rec && rec.mr && rec.mr.state === 'recording') { try { rec.mr.stop(); } catch (e) {} } }

  /* ---------- 部品 ---------- */
  function modal(html, btns) {
    closeModal();
    var m = document.createElement('div'); m.className = 'modal'; m.id = 'modal';
    m.innerHTML = '<div class="box">' + html + '<p style="text-align:right;margin-bottom:0">' + btns.map(function (b, i) { return '<button class="btn' + (i === 0 && btns.length > 1 ? ' ghost' : '') + '" data-i="' + i + '">' + b[0] + '</button> '; }).join('') + '</p></div>';
    document.body.appendChild(m);
    $$('button', m).forEach(function (b) { b.onclick = function () { var fn = btns[+b.dataset.i][1]; closeModal(); if (fn) fn(); }; });
  }
  function closeModal() { var m = $('#modal'); if (m) m.remove(); }
  function toast(t) {
    var d = document.createElement('div'); d.textContent = t;
    d.style.cssText = 'position:fixed;left:50%;bottom:80px;transform:translateX(-50%);background:#1c2430;color:#fff;padding:9px 16px;border-radius:8px;z-index:30;font-size:14px';
    document.body.appendChild(d); setTimeout(function () { d.remove(); }, 2600);
  }
  window.addEventListener('beforeunload', function (e) { if (S && S.si < S.secs.length && $('.stage')) { e.preventDefault(); e.returnValue = ''; } });
  document.documentElement.style.setProperty('--fs', fs() + 'px');
  if ('speechSynthesis' in window) speechSynthesis.getVoices();
  home();
})();
