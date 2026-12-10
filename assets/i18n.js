// Til qatlami: interfeys matni o'zbekcha yoziladi, rus tili tanlanganda
// ekranga chiqqan har bir matn lug'at (assets/i18n-ru.js) bo'yicha almashtiriladi.
(function () {
  var lang = null;
  try { lang = localStorage.getItem('ielts_lang'); } catch (_) {}
  var api = { lang: lang === 'ru' ? 'ru' : (lang === 'uz' ? 'uz' : null), tr: function (s) { return s; } };
  window.I18N = api;
  if (api.lang !== 'ru') return;

  var RU = window.I18N_RU || {};
  var exact = new Map();
  var pats = [];
  var norm = function (s) { return s.replace(/\s+/g, ' ').trim(); };
  var esc = function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
  Object.keys(RU).forEach(function (k) {
    var key = norm(k), v = RU[k];
    if (key.indexOf('#') < 0) { exact.set(key, v); return; }
    pats.push({ re: new RegExp('^' + key.split('#').map(esc).join('(.*?)') + '$'), v: v, lit: key.replace(/#/g, '').length });
  });
  pats.sort(function (a, b) { return b.lit - a.lit; });

  function plural(n, forms) {
    n = Math.abs(Math.floor(n));
    var i = (n % 10 === 1 && n % 100 !== 11) ? 0 : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)) ? 1 : 2;
    return forms[i] != null ? forms[i] : forms[forms.length - 1];
  }
  function fill(v, caps) {
    var i = 0, last = 5;
    return v.replace(/#|\{([^{}]*\|[^{}]*)\}/g, function (m, forms) {
      if (m === '#') {
        var c = caps[i++]; c = c == null ? '' : c;
        var num = String(c).match(/\d+/g);
        if (num) last = Number(num[num.length - 1]);
        return tr(c);
      }
      return plural(last, forms.split('|'));
    });
  }
  var cache = new Map();
  function tr(s) {
    if (!s || !/[A-Za-z]/.test(s)) return s;
    var key = norm(s);
    if (!key) return s;
    var r = cache.get(key);
    if (r === undefined) {
      r = exact.has(key) ? exact.get(key) : null;
      if (r === null) {
        for (var j = 0; j < pats.length; j++) {
          var m = key.match(pats[j].re);
          if (m) { r = fill(pats[j].v, m.slice(1)); break; }
        }
      }
      // "Sarlavha · Bugungi so'zlar · B2" kabi qatorlar: har bo'lak alohida
      if (r === null && key.indexOf(' · ') > 0) {
        var segs = key.split(' · '), outSegs = segs.map(tr);
        if (outSegs.some(function (x, k) { return x !== segs[k]; })) r = outSegs.join(' · ');
      }
      if (cache.size > 4000) cache.clear();
      cache.set(key, r);
    }
    if (r === null) return s;
    var lead = s.match(/^\s*/)[0], trail = s.match(/\s*$/)[0];
    return lead + r + trail;
  }
  api.tr = tr;

  var ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
  var SKIP = 'script,style,textarea,code,[data-no-i18n]';
  function skipped(el) { return !el || (el.closest && el.closest(SKIP)); }
  function doText(n) {
    var v = n.nodeValue;
    if (!v || !/[A-Za-z]/.test(v)) return;
    var t = tr(v);
    if (t !== v) n.nodeValue = t;
  }
  function doEl(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var v = el.getAttribute(ATTRS[i]);
      if (v) { var t = tr(v); if (t !== v) el.setAttribute(ATTRS[i], t); }
    }
  }
  function walk(root) {
    if (root.nodeType === 3) { if (!skipped(root.parentElement)) doText(root); return; }
    if (root.nodeType !== 1) return;
    if (skipped(root)) { if (root.tagName === 'TEXTAREA' && !root.closest('[data-no-i18n]')) doEl(root); return; }
    doEl(root);
    var w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        if (n.nodeType !== 1 || !n.matches(SKIP)) return NodeFilter.FILTER_ACCEPT;
        if (n.tagName === 'TEXTAREA' && !n.closest('[data-no-i18n]')) doEl(n); // faqat placeholder
        return NodeFilter.FILTER_REJECT;
      }
    });
    var n;
    while ((n = w.nextNode())) { if (n.nodeType === 3) doText(n); else doEl(n); }
  }
  api.walk = walk;

  new MutationObserver(function (list) {
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (m.type === 'childList') { for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j]); }
      else if (m.type === 'characterData') { if (!skipped(m.target.parentElement)) doText(m.target); }
      else if (m.type === 'attributes' && !(m.target.closest && m.target.closest('script,style,[data-no-i18n]'))) doEl(m.target);
    }
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });

  var c0 = window.confirm.bind(window), a0 = window.alert.bind(window);
  window.confirm = function (m) { return c0(tr(String(m))); };
  window.alert = function (m) { return a0(tr(String(m))); };

  function done() { walk(document.documentElement); document.documentElement.classList.remove('i18n-wait'); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', done); else done();
})();
