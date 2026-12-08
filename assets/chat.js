/**
 * 고객센터 도움말 챗봇 — 사람 연결 없음
 *
 * 상담원이 늘 앉아 있을 수 없으므로 '채팅 상담'이 아니라 **도움말을 찾아 주는 안내원**이다.
 *  · 도움말 문서(assets/kb.json)에서 묻는 말과 가까운 글을 찾아 보여 준다
 *  · 풀렸으면 거기서 끝난다(문의가 아예 안 생긴다)
 *  · 못 풀면 1:1 문의 양식으로 넘기면서, 주고받은 내용을 함께 보낸다
 *    → 상담원은 "이미 뭘 봤는지" 아는 채로 티켓을 받는다
 *  · 못 푼 말은 서버에 남겨(bot_miss) 운영자 화면 '도움말 구멍'이 빠진 문서를 찾는 데 쓴다
 *
 * 서버를 부르는 곳은 '못 풀었다'는 기록 하나뿐이고, 답은 모두 브라우저에서 찾는다(빠르고 비용이 없다).
 */
(function () {
  'use strict';

  var CFG = window.OGQ_HELP || {};
  var MOCK = CFG.API_URL === 'MOCK';
  var LOG_KEY = 'ogq_bot_log';
  var SEEN_KEY = 'ogq_bot_seen';

  var GREET = '안녕하세요! 궁금한 것을 한 줄로 적어 주세요. 도움말에서 찾아 드릴게요.';
  var NOTE = '상담원이 바로 답하는 채팅은 아니에요. 해결되지 않으면 1:1 문의로 넘겨 드립니다.';

  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function strip(html) {
    var d = new DOMParser().parseFromString(html || '', 'text/html');
    return (d.body.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /* ───────── 도움말 문서 ───────── */
  var kbP = null;
  function kb() {
    if (kbP) return kbP;
    return (kbP = fetch('assets/kb.json').then(function (r) { return r.json(); }).then(function (d) {
      d.sec = {}; d.cat = {};
      (d.categories || []).forEach(function (c) { d.cat[c.id] = c; });
      (d.sections || []).forEach(function (s) { d.sec[s.id] = s; });
      (d.articles || []).forEach(function (a) {
        a.text = strip(a.body);
        var sec = d.sec[a.section_id] || {}, cat = d.cat[sec.category_id] || {};
        a.catName = cat.name || '';
      });
      return d;
    }));
  }

  /**
   * 묻는 말과 가까운 문서 찾기
   * 한국어는 조사가 붙어 '정산금은'처럼 들어오므로, 낱말을 뒤에서 한 글자씩 깎아 가며
   * 두 글자까지 맞춰 본다('정산금은' → '정산금' → '정산'). 짧게 깎을수록 점수를 덜 준다.
   */
  var Q_STOP = { '어떻게': 1, '언제': 1, '무엇': 1, '뭔가요': 1, '인가요': 1, '있나요': 1, '하나요': 1, '되나요': 1,
    '알려': 1, '주세요': 1, '문의': 1, '관련': 1, '싶어요': 1, '합니다': 1, '해주세요': 1 };

  function hit(where, w) {
    for (var n = w.length; n >= 2; n--) {
      if (where.indexOf(w.slice(0, n)) >= 0) return n / w.length;   // 많이 깎을수록 1보다 작아진다
    }
    return 0;
  }

  function search(d, q) {
    var words = q.toLowerCase().split(/[\s,.?!]+/).filter(function (w) {
      return w.length >= 2 && !Q_STOP[w];
    });
    if (!words.length) return [];
    return (d.articles || []).map(function (a) {
      var title = a.title.toLowerCase(), text = (a.text || '').toLowerCase();
      var score = 0;
      words.forEach(function (w) {
        var t = hit(title, w);
        if (t) { score += 6 * t * t; return; }     // 제목이 맞으면 크게 친다
        var b = hit(text, w);
        if (b) score += 1 * b * b;
      });
      return { a: a, score: score };
    }).filter(function (x) { return x.score >= 1.5; })
      .sort(function (x, y) { return y.score - x.score; })
      .slice(0, 3).map(function (x) { return x.a; });
  }

  /* ───────── 기록 ───────── */
  function pushLog(q, a) {
    try {
      var list = JSON.parse(sessionStorage.getItem(LOG_KEY) || '[]');
      list.push({ q: String(q).slice(0, 200), a: String(a || '').slice(0, 300) });
      sessionStorage.setItem(LOG_KEY, JSON.stringify(list.slice(-12)));
    } catch (e) { }
  }
  function track(q) {
    if (MOCK || !CFG.API_URL) return;
    try {
      fetch(CFG.API_URL, {
        method: 'post', redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'track', kind: 'bot_miss', q: String(q).slice(0, 120) })
      }).catch(function () { });
    } catch (e) { }
  }

  /* ───────── 화면 ───────── */
  var root, panel, body, input, launcher, badge;
  var opened = false, busy = false;

  function build() {
    root = el('div', 'ogqbot');
    root.innerHTML =
      '<div class="ogqbot__panel" hidden>' +
      '  <div class="ogqbot__head">' +
      '    <div><strong>무엇을 도와드릴까요?</strong><span>도움말에서 찾아 드려요</span></div>' +
      '    <button type="button" class="ogqbot__x" aria-label="닫기">✕</button>' +
      '  </div>' +
      '  <div class="ogqbot__body" role="log" aria-live="polite"></div>' +
      '  <form class="ogqbot__foot">' +
      '    <input type="text" placeholder="예) 정산은 언제 들어오나요" autocomplete="off" aria-label="질문">' +
      '    <button type="submit" aria-label="보내기">→</button>' +
      '  </form>' +
      '</div>' +
      '<button type="button" class="ogqbot__btn" aria-label="도움말 챗봇 열기">' +
      '  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '    <path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z"/></svg>' +
      '  <i class="ogqbot__badge" hidden>1</i>' +
      '</button>';
    document.body.appendChild(root);

    panel = root.querySelector('.ogqbot__panel');
    body = root.querySelector('.ogqbot__body');
    input = root.querySelector('input');
    launcher = root.querySelector('.ogqbot__btn');
    badge = root.querySelector('.ogqbot__badge');

    launcher.addEventListener('click', toggle);
    root.querySelector('.ogqbot__x').addEventListener('click', toggle);
    root.querySelector('form').addEventListener('submit', function (e) {
      e.preventDefault();
      ask(input.value);
    });

    try {
      if (!sessionStorage.getItem(SEEN_KEY)) badge.hidden = false;
    } catch (e) { }
  }

  function toggle() {
    opened = !opened;
    panel.hidden = !opened;
    badge.hidden = true;
    try { sessionStorage.setItem(SEEN_KEY, '1'); } catch (e) { }
    if (opened) {
      if (!body.childElementCount) start();
      setTimeout(function () { input.focus(); }, 50);
    }
  }

  function say(who, html, cls) {
    var row = el('div', 'ogqbot__msg ogqbot__msg--' + who + (cls ? ' ' + cls : ''));
    row.appendChild(el('div', 'ogqbot__bubble', html));
    body.appendChild(row);
    body.scrollTop = body.scrollHeight;
    return row;
  }

  /** 처음 보여 줄 질문 네 개 — 약관 문서는 빼고, 자주 묻는 주제부터 고른다 */
  var HOT_WORDS = ['정산', '심사', '반려', '수정', '환불', '가입', '업로드', '승인', '저작권'];
  function starters(d) {
    var pool = (d.articles || []).filter(function (a) { return a.catName.indexOf('약관') < 0 && a.catName.indexOf('개인정보') < 0; });
    var picked = [], usedSec = {};
    HOT_WORDS.forEach(function (w) {
      if (picked.length >= 4) return;
      for (var i = 0; i < pool.length; i++) {
        var a = pool[i];
        if (usedSec[a.section_id] || picked.indexOf(a) >= 0) continue;
        if (a.title.indexOf(w) < 0) continue;
        picked.push(a); usedSec[a.section_id] = 1;
        break;
      }
    });
    for (var i = 0; i < pool.length && picked.length < 4; i++) {
      if (picked.indexOf(pool[i]) < 0) picked.push(pool[i]);
    }
    return picked.slice(0, 4);
  }

  function start() {
    say('bot', esc(GREET));
    say('bot', '<span class="ogqbot__note">' + esc(NOTE) + '</span>');
    kb().then(function (d) {
      var hot = starters(d);
      var chips = el('div', 'ogqbot__chips');
      hot.forEach(function (a) {
        var b = el('button', '', esc(a.title));
        b.type = 'button';
        b.addEventListener('click', function () { ask(a.title); });
        chips.appendChild(b);
      });
      body.appendChild(chips);
      body.scrollTop = body.scrollHeight;
    }).catch(function () { });
  }

  function ask(q) {
    q = String(q || '').trim();
    if (!q || busy) return;
    busy = true;
    input.value = '';
    say('me', esc(q));
    var chips = body.querySelector('.ogqbot__chips');
    if (chips) chips.remove();

    var typing = say('bot', '<span class="ogqbot__dots"><i></i><i></i><i></i></span>', 'ogqbot__msg--typing');

    kb().then(function (d) {
      var hits = search(d, q);
      setTimeout(function () {
        typing.remove();
        busy = false;
        if (!hits.length) {
          say('bot', '찾지 못했어요. 다르게 적어 보시거나, 바로 문의를 남겨 주세요.');
          pushLog(q, '답을 찾지 못함');
          track(q);
          offerRequest(q);
          input.focus();
          return;
        }
        answer(d, q, hits);
        input.focus();
      }, 450);
    }).catch(function () {
      typing.remove();
      busy = false;
      say('bot', '도움말을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.');
    });
  }

  function answer(d, q, hits) {
    var top = hits[0];
    var sec = d.sec[top.section_id] || {};
    var preview = (top.text || '').slice(0, 170);
    say('bot',
      '<div class="ogqbot__card"><b>' + esc(top.title) + '</b>' +
      '<span class="ogqbot__cat">' + esc(sec.name || '') + '</span>' +
      '<p>' + esc(preview) + (top.text && top.text.length > 170 ? '…' : '') + '</p>' +
      '<a href="article?id=' + top.id + '" target="_blank" rel="noopener">문서 전체 보기</a></div>' +
      (hits.length > 1 ? '<div class="ogqbot__more">이것도 비슷해요<br>' + hits.slice(1).map(function (a) {
        return '<a href="article?id=' + a.id + '" target="_blank" rel="noopener">' + esc(a.title) + '</a>';
      }).join('<br>') + '</div>' : '')
    );
    pushLog(q, top.title);

    var ask2 = say('bot', '이 내용이 도움이 되었나요?', 'ogqbot__msg--ask');
    var row = el('div', 'ogqbot__chips');
    var yes = el('button', '', '네, 해결됐어요');
    var no = el('button', '', '아니요');
    yes.type = no.type = 'button';
    yes.addEventListener('click', function () {
      row.remove(); ask2.remove();
      say('bot', '다행이에요! 또 궁금한 점이 있으면 적어 주세요.');
    });
    no.addEventListener('click', function () {
      row.remove(); ask2.remove();
      say('bot', '도움이 못 되어 죄송합니다. 상담원이 직접 확인할 수 있게 문의를 남겨 주세요.');
      pushLog(q, '도움이 되지 않음(' + top.title + ')');
      track(q);
      offerRequest(q);
    });
    row.appendChild(yes);
    row.appendChild(no);
    body.appendChild(row);
    body.scrollTop = body.scrollHeight;
  }

  function offerRequest(q) {
    var row = el('div', 'ogqbot__chips');
    var go = el('button', 'ogqbot__go', '1:1 문의 남기기');
    go.type = 'button';
    go.addEventListener('click', function () {
      location.href = 'request?from=bot&q=' + encodeURIComponent(String(q).slice(0, 120));
    });
    row.appendChild(go);
    body.appendChild(row);
    body.scrollTop = body.scrollHeight;
  }

  /* ───────── 띄우기 ───────── */
  function init() {
    if (document.querySelector('.ogqbot')) return;
    // 문의 양식 화면에서는 띄우지 않는다(이미 문의를 쓰고 있는 사람에게는 방해가 된다)
    if (/request/.test(location.pathname)) return;
    // 관리 화면에서 끄면(설정 CHATBOT=N) 숨긴다. app.js가 받아 둔 설정을 그대로 본다(요청을 더 보내지 않는다)
    try {
      var c = JSON.parse(sessionStorage.getItem('ogq_help_cfg2') || 'null');
      if (c && c.d && c.d.chatbot === false) return;
    } catch (e) { }
    build();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
