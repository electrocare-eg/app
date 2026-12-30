/* ============================================================
   إلكتروكير — تطبيق الحجوزات (PWA)
   يقرا من نفس endpoint بتاع Apps Script اللي الموقع بيستخدمه.
   الحقول بتتقرا بالأسماء من صف العناوين، مش بأرقام الأعمدة.
   ============================================================ */

var CFG = {
  ENDPOINT: 'https://script.google.com/macros/s/AKfycbxvVUxpAIACrZx-EJHG8XtN8PFAfvLeFW02u99NnBwCNvRh8obVp8-Zm1JNmG9AH2Uw/exec',
  TOKEN_KEY: 'ec_app_token',
  CACHE_KEY: 'ec_app_cache_v1',
  STATUSES: ['جديد', 'رايح', 'اتصلح', 'مستلم']
};

/* عقد الكتابة: الحجز بيتحدد بـ«كود الطلب»، والأعمدة المسموح تعديلها هي أعمدة الشغل بس */
var WRITE = {
  action: 'updateBooking',
  idField: 'value',
  fieldsField: 'fields',
  allowed: ['الحالة', 'تاريخ المعاينة', 'نتيجة المعاينة', 'المقايسة (القطع والشغل)',
            'سعر المقايسة', 'المبلغ المدفوع', 'ملاحظات الشغل', 'تاريخ التنفيذ', 'حالة المقايسة']
};

/* ---------- أدوات صغيرة ---------- */
function $(s, r) { return (r || document).querySelector(s); }
function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
/* أرقام عربية-هندية للعرض */
function arNum(v) {
  if (v == null || v === '') return '';
  return String(v).replace(/[0-9]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'[+d]; });
}
/* تحويل الأرقام العربية لاتينية (للقراءة والفلوس) */
function toLatin(v) {
  return String(v == null ? '' : v).replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 1584); })
    .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 1728); });
}
function num(v) {
  var s = toLatin(v).replace(/[^\d.\-]/g, '');
  var n = parseFloat(s);
  return isFinite(n) ? n : 0;
}
function money(v) {
  var n = num(v);
  if (!n) return '—';
  return arNum(n.toLocaleString('en-US', { maximumFractionDigits: 0 })) + ' ج';
}

var toastT = null;
function setOffline(on, msg) {
  var bar = $('#offlineBar');
  if (!bar) return;
  bar.hidden = !on;
  if (on && msg) $('#offlineMsg').textContent = msg;
}

function toast(msg, isErr) {
  var t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(function () { t.hidden = true; }, 2800);
}

/* ---------- التوكن ---------- */
/* بيقبل: كود لوحده، أو لينك فيه ?token= أو #k= */
function parseToken(v) {
  var s = String(v || '').trim();
  if (!s) return '';
  try {
    if (/^https?:\/\//i.test(s) || s.indexOf('token=') >= 0 || s.indexOf('k=') >= 0) {
      var q = s.split('#')[1] || s.split('?')[1] || s;
      var m = q.match(/(?:token|k)=([^&]+)/);
      if (m) return decodeURIComponent(m[1]);
    }
  } catch (e) {}
  return s.replace(/\s+/g, '');
}

function getToken() {
  try {
    var h = location.hash || '';
    var m = h.match(/[#&]k=([^&]+)/);
    if (m) {
      var tk = decodeURIComponent(m[1]);
      localStorage.setItem(CFG.TOKEN_KEY, tk);
      history.replaceState(null, '', location.pathname + location.search);
      return tk;
    }
  } catch (e) {}
  try { return localStorage.getItem(CFG.TOKEN_KEY) || ''; } catch (e) { return ''; }
}

/* ---------- قراءة الأعمدة بالاسم ---------- */
/* نطبّع اسم العمود: نشيل المسافات والرموز ونوحّد الهمزات والتاء المربوطة */
function normKey(s) {
  return toLatin(String(s == null ? '' : s))
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[^0-9A-Za-z\u0600-\u06FF]/g, '')
    .trim();
}

/* الحقول المطلوبة: كل اسم بيقبل أكتر من صيغة للعمود */
var FIELD_ALIASES = {
  name:          ['الاسم', 'اسم العميل', 'الاسم بالكامل'],
  phone:         ['التليفون', 'رقم التليفون', 'الهاتف', 'الموبايل', 'رقم الموبايل', 'التلفون'],
  city:          ['المدينة/المركز', 'المدينة', 'المركز', 'المدينة المركز'],
  village:       ['القرية/الحي', 'القرية', 'الحي', 'القرية الحي'],
  addr:          ['القرية/العنوان', 'العنوان', 'العنوان التفصيلي', 'العنوان بالتفصيل'],
  device:        ['الجهاز', 'نوع الجهاز', 'الأجهزة'],
  problem:       ['المشكلة', 'العطل', 'الأعطال', 'المشكله'],
  notes:         ['ملاحظات', 'ملاحظة', 'ملاحظات العميل'],
  time:          ['الميعاد المناسب', 'الميعاد', 'الوقت المناسب', 'الميعاد المناسب للزيارة'],
  heard:         ['عرفت عننا منين؟', 'عرفت عننا منين', 'المصدر', 'مصدر المعرفة'],
  src:           ['مصدر الحجز (كود)', 'مصدر الحجز', 'كود المصدر'],
  ref:           ['كود التوصية', 'كود الاحالة', 'التوصية'],
  orderCode:     ['كود الطلب', 'رقم الطلب'],
  customerCode:  ['كود العميل', 'رقم العميل'],
  date:          ['التاريخ', 'تاريخ الطلب', 'تاريخ الحجز'],
  status:        ['الحالة', 'حالة الطلب', 'حالة الحجز'],
  inspDate:      ['تاريخ المعاينة', 'تاريخ الكشف'],
  inspResult:    ['نتيجة المعاينة', 'نتيجة الكشف', 'نتيجة الفحص'],
  estimate:      ['المقايسة (القطع والشغل)', 'المقايسة', 'الكشف والمصنعية'],
  estimatePrice: ['سعر المقايسة', 'قيمة المقايسة', 'المصنعية', 'التكلفة'],
  paid:          ['المبلغ المدفوع', 'المدفوع', 'الخالص'],
  workNotes:     ['ملاحظات الشغل', 'ملاحظات العمل', 'ملاحظات الفني'],
  execDate:      ['تاريخ التنفيذ', 'تاريخ الشغل'],
  estStatus:     ['حالة المقايسة', 'حالة العرض']
};

function buildKeyIndex(row) {
  var idx = {};
  Object.keys(row).forEach(function (k) { idx[normKey(k)] = k; });
  return idx;
}
function pick(idx, row, field) {
  var al = FIELD_ALIASES[field] || [];
  for (var i = 0; i < al.length; i++) {
    var k = idx[normKey(al[i])];
    if (k && row[k] != null && String(row[k]).trim() !== '') return row[k];
  }
  return '';
}

/* ---------- تطبيع الصفوف ---------- */
function rowsFromPayload(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  var keys = ['rows', 'data', 'bookings', 'items', 'result', 'values'];
  for (var i = 0; i < keys.length; i++) {
    if (Array.isArray(payload[keys[i]])) return payload[keys[i]];
  }
  return [];
}

function normalizeRows(rows) {
  if (!rows.length) return [];
  /* لو رجع مصفوفة مصفوفات: أول صف عناوين */
  if (Array.isArray(rows[0])) {
    var headers = rows[0].map(function (h) { return String(h || '').trim(); });
    var objs = rows.slice(1).map(function (r) {
      var o = {};
      headers.forEach(function (h, i) { if (h) o[h] = r[i]; });
      return o;
    });
    return normalizeRows(objs);
  }
  return rows.map(function (row, i) {
    var idx = buildKeyIndex(row);
    var b = {
      _row: row._row || row.row || row.__row || (i + 2),
      name: pick(idx, row, 'name'),
      phone: String(pick(idx, row, 'phone')).trim(),
      city: pick(idx, row, 'city'),
      village: pick(idx, row, 'village'),
      addr: pick(idx, row, 'addr'),
      device: pick(idx, row, 'device'),
      problem: pick(idx, row, 'problem'),
      notes: pick(idx, row, 'notes'),
      time: pick(idx, row, 'time'),
      heard: pick(idx, row, 'heard'),
      src: pick(idx, row, 'src'),
      ref: pick(idx, row, 'ref'),
      orderCode: pick(idx, row, 'orderCode'),
      customerCode: pick(idx, row, 'customerCode'),
      dateRaw: pick(idx, row, 'date'),
      status: String(pick(idx, row, 'status') || 'جديد').trim(),
      inspDate: pick(idx, row, 'inspDate'),
      inspResult: pick(idx, row, 'inspResult'),
      estimate: pick(idx, row, 'estimate'),
      estimatePrice: num(pick(idx, row, 'estimatePrice')),
      paid: num(pick(idx, row, 'paid')),
      workNotes: pick(idx, row, 'workNotes'),
      execDate: pick(idx, row, 'execDate'),
      estStatus: pick(idx, row, 'estStatus')
    };
    b.when = parseWhen(b.dateRaw);
    b.remaining = Math.max(0, b.estimatePrice - b.paid);
    return b;
  }).filter(function (b) { return b.name || b.phone || b.orderCode; });
}

/* ---------- التواريخ ---------- */
function parseWhen(v) {
  var s = toLatin(String(v || '')).trim();
  if (!s) return null;
  var m, d;
  m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  if (m) {
    d = new Date(+m[1], +m[2] - 1, +m[3]);
    var t2 = s.match(/(\d{1,2}):(\d{2})/);
    if (t2) d.setHours(+t2[1], +t2[2], 0, 0);
    return isNaN(d) ? null : d;
  }
  m = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/);
  if (m) {
    d = new Date(+m[3], +m[2] - 1, +m[1]);
    var t = s.match(/(\d{1,2}):(\d{2})/);
    if (t) d.setHours(+t[1], +t[2], 0, 0);
    return isNaN(d) ? null : d;
  }
  d = new Date(s);
  return isNaN(d) ? null : d;
}
var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
function sameDay(a, b) {
  return a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function whenLabel(d) {
  if (!d) return '—';
  var now = new Date();
  var yest = new Date(now.getTime() - 864e5);
  var hm = arNum(pad(d.getHours() % 12 || 12)) + ':' + arNum(pad(d.getMinutes())) + (d.getHours() >= 12 ? ' م' : ' ص');
  if (sameDay(d, now)) return 'النهاردة ' + hm;
  if (sameDay(d, yest)) return 'أمس ' + hm;
  return arNum(d.getDate()) + ' ' + MONTHS[d.getMonth()] + ' ' + arNum(d.getFullYear());
}
function pad(n) { return (n < 10 ? '0' : '') + n; }

/* ---------- حالة التطبيق ---------- */
var S = {
  token: '',
  bookings: [],
  filter: 'all',
  q: '',
  loading: false,
  demo: false,
  offline: false
};

/* ---------- قراءة البيانات ---------- */
function loadCache() {
  try {
    var raw = localStorage.getItem(CFG.CACHE_KEY);
    if (!raw) return null;
    var o = JSON.parse(raw);
    o.bookings.forEach(function (b) { b.when = b.when ? new Date(b.when) : null; });
    return o;
  } catch (e) { return null; }
}
function saveCache() {
  if (S.demo) return;
  try {
    localStorage.setItem(CFG.CACHE_KEY, JSON.stringify({
      at: Date.now(), bookings: S.bookings
    }));
  } catch (e) {}
}

function fetchBookings() {
  var url = CFG.ENDPOINT + '?token=' + encodeURIComponent(S.token);
  return fetch(url, { method: 'GET', cache: 'no-store', redirect: 'follow' })
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    })
    .then(function (t) {
      var s = String(t || '').trim();
      if (!s) throw new Error('رد فاضي من السيرفر');
      if (s.charAt(0) === '<') throw new Error('السيرفر رجّع صفحة مش بيانات — الكود غالبًا غلط');
      var j;
      try { j = JSON.parse(s); } catch (e) { throw new Error('الرد مش JSON: ' + s.slice(0, 60)); }
      if (j && j.ok === false) throw new Error(j.error || 'السيرفر رفض الطلب');
      var rows = rowsFromPayload(j);
      if (!rows.length && j && j.error) throw new Error(j.error);
      return normalizeRows(rows);
    });
}

function refresh(manual) {
  if (S.demo) { render(); return Promise.resolve(); }
  if (S.loading) return Promise.resolve();
  S.loading = true;
  $('#refreshBtn').classList.add('spin');
  return fetchBookings().then(function (list) {
    S.bookings = list;
    S.offline = false;
    setOffline(false);
    saveCache();
    render();
    if (manual) toast(list.length ? 'اتحدّث — ' + arNum(list.length) + ' حجز' : 'مفيش حجوزات لحد دلوقتي');
  }).catch(function (e) {
    var msg = String(e && e.message || '');
    if (/unauthori|unauthorized|token/i.test(msg)) {
      S.loading = false;
      $('#refreshBtn').classList.remove('spin');
      setOffline(false);
      showGate('الكود مش مقبول. الصق الكود تاني، أو اطلبه من إلكتروكير.');
      return;
    }
    var netErr = !navigator.onLine || /failed to fetch|networkerror|load failed|offline|fetch/i.test(msg);
    S.offline = true;
    render();
    setOffline(true, netErr
      ? (S.bookings.length
          ? 'مفيش نت دلوقتي. اللي تحت ده آخر نسخة محفوظة على الموبايل.'
          : 'مفيش نت دلوقتي. اتأكد من الاتصال وجرّب تاني.')
      : 'مش قادر أوصل للسيرفر (' + msg + '). جرّب تاني.');
    toast(netErr ? 'مفيش نت — جرّب تاني' : 'مشكلة في الاتصال بالسيرفر', true);
  }).then(function () {
    S.loading = false;
    $('#refreshBtn').classList.remove('spin');
  });
}

/* ---------- عرض ---------- */
function render() {
  renderStats();
  renderList();
}

function renderStats() {
  var today = new Date();
  var nNew = S.bookings.filter(function (b) { return b.status === 'جديد'; }).length;
  var nWork = S.bookings.filter(function (b) { return b.status === 'رايح' || b.status === 'اتصلح'; }).length;
  var nToday = S.bookings.filter(function (b) { return sameDay(b.when, today); }).length;
  $('#stats').innerHTML =
    '<div class="stat new"><b>' + arNum(nNew) + '</b><span>جديد</span></div>' +
    '<div class="stat work"><b>' + arNum(nWork) + '</b><span>شغال عليه</span></div>' +
    '<div class="stat"><b>' + arNum(nToday) + '</b><span>النهاردة</span></div>';
}

function visibleBookings() {
  var today = new Date();
  var q = toLatin(S.q || '').replace(/\s+/g, '').toLowerCase();
  return S.bookings.filter(function (b) {
    if (S.filter === 'today' && !sameDay(b.when, today)) return false;
    if (S.filter === 'money' && !(b.remaining > 0)) return false;
    if (S.filter !== 'all' && S.filter !== 'today' && S.filter !== 'money' && b.status !== S.filter) return false;
    if (q) {
      var hay = (toLatin([b.name, b.phone, b.orderCode, b.customerCode, b.device, b.village, b.city].join(' ')))
        .replace(/\s+/g, '').toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  }).sort(function (a, b) {
    var ta = a.when ? a.when.getTime() : 0, tb = b.when ? b.when.getTime() : 0;
    return tb - ta;
  });
}

function renderList() {
  var list = visibleBookings();
  var el = $('#list');
  $('#empty').hidden = list.length > 0;
  el.innerHTML = list.map(function (b, i) {
    var area = (b.city && b.village && b.city === b.village) ? b.city
      : [b.city, b.village].filter(Boolean).join(' — ');
    var moneyTag = b.remaining > 0 ? '<span style="color:var(--warn)">متبقي ' + money(b.remaining) + '</span>' : '';
    return '<button class="card" data-i="' + S.bookings.indexOf(b) + '">' +
      '<div class="card-h"><span class="card-n">' + esc(b.name || 'من غير اسم') + '</span>' +
      '<span class="pill ' + (CFG.STATUSES.indexOf(b.status) >= 0 ? b.status : 'غير') + '">' + esc(b.status || 'جديد') + '</span></div>' +
      '<div class="card-d"><span>' + esc(b.device || 'جهاز غير محدد') + '</span>' +
      (b.problem ? '<span>· <i>' + esc(String(b.problem).split('|')[0].slice(0, 40)) + '</i></span>' : '') + '</div>' +
      (area ? '<div class="card-d"><span>' + esc(area) + '</span></div>' : '') +
      '<div class="card-f"><span>' + esc(b.orderCode || b.customerCode || '—') + '</span>' +
      '<span>' + (moneyTag || esc(whenLabel(b.when))) + '</span></div>' +
      '</button>';
  }).join('');
}

/* ---------- تفاصيل الحجز ---------- */
function openDetail(i) {
  var b = S.bookings[i];
  if (!b) return;
  var d = $('#detail');
  var waNum = toLatin(b.phone).replace(/[^\d]/g, '').replace(/^0/, '20');
  var tel = toLatin(b.phone).replace(/[^\d+]/g, '');

  function row(k, v, mono) {
    if (!v) return '';
    return '<div class="row"><span class="k">' + esc(k) + '</span><span class="v' + (mono ? ' mono' : '') + '">' + esc(v) + '</span></div>';
  }

  d.innerHTML =
    '<div class="d-top">' +
      '<button class="icon-btn" id="dBack" aria-label="رجوع">' +
        '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>' +
      '</button>' +
      '<h2>' + esc(b.name || 'حجز') + '</h2>' +
      '<span class="pill ' + (CFG.STATUSES.indexOf(b.status) >= 0 ? b.status : 'غير') + '">' + esc(b.status) + '</span>' +
    '</div>' +
    '<div class="d-body">' +

    '<div class="sec"><h3>العميل</h3>' +
      row('التليفون', toLatin(b.phone), true) +
      row('المدينة/المركز', b.city) +
      row('القرية/الحي', b.village) +
      row('العنوان', b.addr) +
      '<div class="acts">' +
        (tel ? '<a class="btn primary" href="tel:' + esc(tel) + '">اتصال</a>' : '') +
        (waNum ? '<a class="btn wa" href="https://wa.me/' + esc(waNum) + '" target="_blank" rel="noopener">واتساب</a>' : '') +
      '</div>' +
    '</div>' +

    '<div class="sec"><h3>الجهاز والعطل</h3>' +
      row('الجهاز', b.device) +
      row('العطل', b.problem) +
      row('ملاحظات', b.notes) +
    '</div>' +

    '<div class="sec"><h3>الطلب</h3>' +
      row('الميعاد المناسب', b.time) +
      row('عرفت عننا منين', b.heard) +
      row('مصدر الحجز', b.src) +
      row('كود التوصية', b.ref) +
      row('كود الطلب', b.orderCode, true) +
      row('كود العميل', b.customerCode, true) +
      row('التاريخ', whenLabel(b.when)) +
    '</div>' +

    '<div class="sec"><h3>الحالة</h3>' +
      '<div class="seg" id="segStatus">' +
        CFG.STATUSES.map(function (s) {
          return '<button data-s="' + s + '" class="' + (s === b.status ? 'on' : '') + '">' + s + '</button>';
        }).join('') +
      '</div>' +
      (b.orderCode
        ? '<p class="hint">بيتكتب على الشيت على طول.</p>'
        : '<p class="hint" style="color:var(--warn)">الحجز ده مش من الموقع (مفيش كود طلب)، فالتعديل من الشيت مباشرة.</p>') +
    '</div>' +

    '<div class="sec"><h3>الشغل والفلوس</h3>' +
      '<div class="fields">' +
        '<div class="f full"><label>المقايسة (القطع والشغل)</label><input id="fEstimate" type="text" value="' + esc(b.estimate) + '"/></div>' +
        '<div class="f"><label>سعر المقايسة</label><input id="fPrice" type="number" inputmode="decimal" value="' + (b.estimatePrice || '') + '"/></div>' +
        '<div class="f"><label>المدفوع</label><input id="fPaid" type="number" inputmode="decimal" value="' + (b.paid || '') + '"/></div>' +
        '<div class="f"><label>تاريخ المعاينة</label><input id="fInspDate" type="text" value="' + esc(b.inspDate) + '"/></div>' +
        '<div class="f"><label>نتيجة المعاينة</label><input id="fInspRes" type="text" value="' + esc(b.inspResult) + '"/></div>' +
        '<div class="f"><label>تاريخ التنفيذ</label><input id="fExecDate" type="text" value="' + esc(b.execDate) + '"/></div>' +
        '<div class="f"><label>حالة المقايسة</label><input id="fEstStatus" type="text" value="' + esc(b.estStatus) + '"/></div>' +
        '<div class="f full"><label>ملاحظات الشغل</label><textarea id="fWorkNotes">' + esc(b.workNotes) + '</textarea></div>' +
      '</div>' +
      '<div class="money-sum"><span>المتبقي</span><b id="fRemaining">' + money(b.remaining) + '</b></div>' +
      '<button class="btn primary sm" id="saveMoney">حفظ الشغل والفلوس</button>' +
    '</div>' +

    '</div>';

  d.hidden = false;
  d.scrollTop = 0;

  $('#dBack').onclick = function () { d.hidden = true; d.innerHTML = ''; };

  $('#segStatus').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-s]');
    if (!btn) return;
    var next = btn.getAttribute('data-s');
    if (next === b.status) return;
    setStatus(b, next, $('#segStatus'));
  });

  function recalc() {
    var rem = Math.max(0, num($('#fPrice').value) - num($('#fPaid').value));
    $('#fRemaining').textContent = money(rem);
  }
  $('#fPrice').addEventListener('input', recalc);
  $('#fPaid').addEventListener('input', recalc);
  if (!b.orderCode) { $('#saveMoney').disabled = true; }

  $('#saveMoney').onclick = function () {
    var patch = {
      'المقايسة (القطع والشغل)': $('#fEstimate').value.trim(),
      'سعر المقايسة': num($('#fPrice').value) || '',
      'المبلغ المدفوع': num($('#fPaid').value) || '',
      'تاريخ المعاينة': $('#fInspDate').value.trim(),
      'نتيجة المعاينة': $('#fInspRes').value.trim(),
      'تاريخ التنفيذ': $('#fExecDate').value.trim(),
      'حالة المقايسة': $('#fEstStatus').value.trim(),
      'ملاحظات الشغل': $('#fWorkNotes').value.trim()
    };
    var btn = this;
    btn.disabled = true;
    savePatch(b, patch).then(function () {
      b.estimate = patch['المقايسة (القطع والشغل)'];
      b.estimatePrice = num(patch['سعر المقايسة']);
      b.paid = num(patch['المبلغ المدفوع']);
      b.remaining = Math.max(0, b.estimatePrice - b.paid);
      b.inspDate = patch['تاريخ المعاينة'];
      b.inspResult = patch['نتيجة المعاينة'];
      b.execDate = patch['تاريخ التنفيذ'];
      b.estStatus = patch['حالة المقايسة'];
      b.workNotes = patch['ملاحظات الشغل'];
      $('#fRemaining').textContent = money(b.remaining);
      saveCache(); render();
      toast('اتحفظ');
    }).catch(function (e) {
      toast(e.message || 'مش قادر أحفظ', true);
    }).then(function () { btn.disabled = false; });
  };
}

function setStatus(b, next, seg) {
  var prev = b.status;
  b.status = next;
  if (seg) $$('button', seg).forEach(function (x) { x.classList.toggle('on', x.getAttribute('data-s') === next); });
  renderStats();
  savePatch(b, { 'الحالة': next }).then(function () {
    saveCache(); renderList();
    toast('الحالة اتغيرت لـ' + next);
  }).catch(function (e) {
    b.status = prev;
    if (seg) $$('button', seg).forEach(function (x) { x.classList.toggle('on', x.getAttribute('data-s') === prev); });
    renderStats();
    toast(e.message || 'مش قادر أغير الحالة', true);
  });
}

/* ---------- الكتابة على الشيت ---------- */
/* العقد: POST JSON للـendpoint. الحقول بتتبعت بأسماء الأعمدة.
   (بيتأكد من المسؤول عن السكربت — لو الـaction مختلف بيتظبط هنا وبس) */
function savePatch(b, patch) {
  if (S.demo) return new Promise(function (res) { setTimeout(res, 250); });
  if (!b.orderCode) {
    return Promise.reject(new Error('الحجز ده مش من الموقع — مفيش كود طلب، فمش ممكن يتعدل من التطبيق'));
  }
  var fields = {};
  Object.keys(patch).forEach(function (k) {
    if (WRITE.allowed.indexOf(k) >= 0) fields[k] = patch[k];
  });
  if (!Object.keys(fields).length) return Promise.reject(new Error('مفيش حقل مسموح في التعديل'));

  var body = { action: WRITE.action, token: S.token };
  body[WRITE.idField] = b.orderCode;
  body[WRITE.fieldsField] = fields;

  return fetch(CFG.ENDPOINT, {
    method: 'POST',
    mode: 'cors',
    cache: 'no-store',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body)
  }).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.text();
  }).then(function (t) {
    var s = String(t || '').trim();
    if (s.charAt(0) === '<') throw new Error('السيرفر رفض الحفظ');
    var j = {};
    try { j = JSON.parse(s) || {}; } catch (e) {}
    if (j.ok === false || j.error) throw new Error(j.error || 'الحفظ اترفض');
    if (j.rejected && j.rejected.length) {
      throw new Error('الشيت رفض: ' + j.rejected.join('، '));
    }
    if (Array.isArray(j.applied) && j.applied.length === 0) throw new Error('مفيش حقل اتكتب على الشيت');
    return j;
  });
}

/* ---------- الفلوس ---------- */
function renderMoney() {
  var withMoney = S.bookings.filter(function (b) { return b.estimatePrice || b.paid || b.remaining; });
  var totalEst = withMoney.reduce(function (a, b) { return a + (b.estimatePrice || 0); }, 0);
  var totalPaid = withMoney.reduce(function (a, b) { return a + (b.paid || 0); }, 0);
  var totalRem = withMoney.reduce(function (a, b) { return a + (b.remaining || 0); }, 0);

  $('#list').innerHTML =
    '<div class="sec"><h3>الإجمالي</h3>' +
      '<div class="row"><span class="k">إجمالي المقايسات</span><span class="v">' + money(totalEst) + '</span></div>' +
      '<div class="row"><span class="k">المحصّل</span><span class="v">' + money(totalPaid) + '</span></div>' +
      '<div class="row"><span class="k">المتبقي</span><span class="v" style="color:var(--warn)">' + money(totalRem) + '</span></div>' +
    '</div>' +
    (withMoney.length
      ? withMoney.map(function (b) {
          return '<button class="card" data-i="' + S.bookings.indexOf(b) + '">' +
            '<div class="card-h"><span class="card-n">' + esc(b.name || '—') + '</span>' +
            '<span class="pill ' + (CFG.STATUSES.indexOf(b.status) >= 0 ? b.status : 'غير') + '">' + esc(b.status) + '</span></div>' +
            '<div class="card-d"><span>' + esc(b.device || '') + '</span></div>' +
            '<div class="card-f"><span>مقايسة ' + money(b.estimatePrice) + '</span>' +
            '<span>مدفوع ' + money(b.paid) + '</span>' +
            '<span style="color:var(--warn)">متبقي ' + money(b.remaining) + '</span></div>' +
            '</button>';
        }).join('')
      : '<div class="empty"><p>مفيش فلوس متسجلة لحد دلوقتي.<br>افتح أي حجز واكتب المقايسة والمدفوع.</p></div>');
}

/* ---------- الإعدادات ---------- */
function renderSettings() {
  var cached = loadCache();
  var last = cached && cached.at ? new Date(cached.at) : null;
  $('#list').innerHTML =
    '<div class="sec"><h3>الربط</h3>' +
      '<div class="set-row"><span class="k">حالة الاتصال</span>' +
        '<span class="badge' + (S.offline ? ' off' : '') + '">' + (S.offline ? 'مش متصل' : 'متصل') + '</span></div>' +
      '<div class="set-row"><span class="k">الكود</span><span class="v">' + (S.token ? 'محفوظ على الموبايل' : 'مش متسجل') + '</span></div>' +
      '<div class="set-row"><span class="k">آخر تحديث</span><span class="v">' + (last ? whenLabel(last) : '—') + '</span></div>' +
      '<div class="set-row"><span class="k">عدد الحجوزات</span><span class="v">' + arNum(S.bookings.length) + '</span></div>' +
      '<button class="btn ghost sm" id="setRefresh" style="margin-top:12px">تحديث البيانات</button>' +
      '<button class="btn ghost sm" id="setLogout" style="margin-top:8px">تسجيل الخروج (مسح الكود)</button>' +
    '</div>' +
    '<div class="sec"><h3>عن التطبيق</h3>' +
      '<p class="mini">إلكتروكير — إدارة الحجوزات. بيقرا من شيت «حجوزات إلكتروكير» على طول، وأي تغيير في الحالة أو الفلوس بيتكتب على الشيت.</p>' +
    '</div>';

  $('#setRefresh').onclick = function () { refresh(true); };
  $('#setLogout').onclick = function () {
    if (!confirm('هتمسح الكود من الموبايل. متأكد؟')) return;
    try { localStorage.removeItem(CFG.TOKEN_KEY); localStorage.removeItem(CFG.CACHE_KEY); } catch (e) {}
    location.reload();
  };
}

/* ---------- التبويبات ---------- */
var currentTab = 'home';
function switchTab(tab) {
  currentTab = tab;
  $$('.tab').forEach(function (t) { t.classList.toggle('on', t.getAttribute('data-tab') === tab); });
  var isHome = tab === 'home';
  $('#stats').hidden = !isHome;
  $('#filters').hidden = !isHome;
  $('.search').hidden = !isHome;
  if (tab === 'home') { renderList(); }
  else if (tab === 'money') { renderMoney(); }
  else { renderSettings(); }
}

/* ---------- بيانات تجريبية (للمعاينة بس) ---------- */
function demoData() {
  var today = new Date();
  function d(daysAgo, h, m) {
    var x = new Date(today.getTime() - daysAgo * 864e5);
    x.setHours(h, m, 0, 0); return x;
  }
  function row(o) {
    var base = {
      'الاسم': o.n, 'التليفون': o.p, 'المدينة/المركز': o.c || 'بني سويف', 'القرية/الحي': o.v || '',
      'القرية/العنوان': o.a || '', 'الجهاز': o.d, 'المشكلة': o.pr, 'ملاحظات': o.no || '',
      'الميعاد المناسب': o.t || 'في أقرب وقت', 'عرفت عننا منين؟': o.h || 'فيسبوك',
      'مصدر الحجز (كود)': o.src || 'order', 'كود التوصية': '', 'كود الطلب': o.oc,
      'كود العميل': o.cc, 'التاريخ': fmt(o.when), 'الحالة': o.s,
      'تاريخ المعاينة': o.insp || '', 'نتيجة المعاينة': o.ir || '', 'المقايسة (القطع والشغل)': o.est || '',
      'سعر المقايسة': o.price || '', 'المبلغ المدفوع': o.paid || '', 'ملاحظات الشغل': o.wn || '',
      'تاريخ التنفيذ': '', 'حالة المقايسة': o.es || 'اتبعتت للعميل'
    };
    return base;
  }
  function fmt(x) { return pad(x.getDate()) + '-' + pad(x.getMonth() + 1) + '-' + x.getFullYear() + ' ' + pad(x.getHours()) + ':' + pad(x.getMinutes()) + ':00'; }

  return [
    row({ n: 'محمود عبد العاطي', p: '01012345678', v: 'الواسطي', a: 'شارع الجمهورية، جنب صيدلية النور', d: 'ثلاجة', pr: 'مش بتبرد', no: 'بعد العصر', oc: 'EC-2612-0031', cc: 'C-0025', when: d(0, 9, 12), s: 'جديد', h: 'فيسبوك' }),
    row({ n: 'سعاد إبراهيم', p: '01198765432', v: 'بوش', a: 'عمارة ٧، الدور التالت', d: 'غسالة أوتوماتيك', pr: 'بتسرب مياه', no: 'الصبح بدري', oc: 'EC-2612-0030', cc: 'C-0024', when: d(0, 8, 40), s: 'جديد', h: 'واتساب' }),
    row({ n: 'أحمد سمير', p: '01234567890', v: 'بني سويف', a: 'شارع ٤٧ من طراد النيل', d: 'سخان كهرباء', pr: 'مش بيسخن', oc: 'EC-2612-0029', cc: 'C-0023', when: d(1, 18, 5), s: 'رايح', insp: '29-12-2026', ir: 'الترموستات تالف', est: 'ترموستات + مصنعية', price: 650, paid: 0, es: 'اتبعتت للعميل' }),
    row({ n: 'هدى مصطفى', p: '01055512345', v: 'الواسطي', a: 'بجوار مسجد الرحمة', d: 'بوتاجاز', pr: 'العيون مش بتولّع', oc: 'EC-2612-0028', cc: 'C-0022', when: d(2, 11, 20), s: 'اتصلح', insp: '28-12-2026', ir: 'ولاعة تالفة', est: 'ولاعة + مصنعية', price: 350, paid: 200, wn: 'اتغيّرت الولاعة واتظبطت الشعلة', es: 'مقبولة' }),
    row({ n: 'كريم فتحي', p: '01566778899', v: 'ناصر', a: 'شارع المستشفى', d: 'تليفزيون', pr: 'الشاشة مش بتفتح', oc: 'EC-2612-0027', cc: 'C-0021', when: d(3, 16, 0), s: 'مستلم', est: 'بوردة باور', price: 1200, paid: 1200, wn: 'اتغيرت البوردة واتجرب', es: 'مقبولة' }),
    row({ n: 'منى حسن', p: '01099887766', v: 'بوش', a: 'شارع الترعة', d: 'غسالة أطباق', pr: 'مش بتصرف مياه', oc: 'EC-2612-0026', cc: 'C-0020', when: d(4, 13, 45), s: 'رايح', insp: '27-12-2026', ir: 'طرمبة الصرف', est: 'طرمبة جديدة', price: 800, paid: 300, es: 'اتبعتت للعميل' })
  ];
}

/* ---------- الإقلاع ---------- */
function showGate(msg) {
  $('#app').hidden = true;
  $('#gate').hidden = false;
  $('#gateErr').textContent = msg || '';
  $('#gateInput').value = '';
  var btn = $('#gatePaste');
  if (btn) btn.onclick = function () {
    if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then(function (t) {
        $('#gateInput').value = t || '';
        $('#gateBtn').click();
      }).catch(function () { $('#gateInput').focus(); });
    } else { $('#gateInput').focus(); }
  };
  $('#gateBtn').onclick = function () {
    var v = parseToken($('#gateInput').value);
    if (!v) { $('#gateErr').textContent = 'الصق الكود الأول'; return; }
    try { localStorage.setItem(CFG.TOKEN_KEY, v); } catch (e) {}
    S.token = v;
    $('#gate').hidden = true;
    $('#app').hidden = false;
    refresh(true);
  };
  $('#gateInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('#gateBtn').click(); });
}

function boot() {
  S.token = getToken();
  var params = new URLSearchParams(location.search);
  S.demo = params.get('demo') === '1';

  if (!S.demo && !S.token) {
    $('#gate').hidden = false;
    function tryEnter() {
      var v = parseToken($('#gateInput').value);
      if (!v) { $('#gateErr').textContent = 'الصق الكود الأول'; return; }
      try { localStorage.setItem(CFG.TOKEN_KEY, v); } catch (e) {}
      S.token = v;
      $('#gate').hidden = true;
      $('#app').hidden = false;
      refresh(true);
    }
    $('#gateBtn').onclick = tryEnter;
    $('#gatePaste').onclick = function () {
      if (navigator.clipboard && navigator.clipboard.readText) {
        navigator.clipboard.readText().then(function (t) {
          $('#gateInput').value = t || '';
          tryEnter();
        }).catch(function () {
          $('#gateInput').focus();
          $('#gateErr').textContent = 'دوس مطوّل على الخانة واختار «لصق»';
        });
      } else {
        $('#gateInput').focus();
      }
    };
    $('#gateInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') tryEnter(); });
    return;
  }

  $('#app').hidden = false;

  if (S.demo) {
    S.bookings = normalizeRows(demoData());
    render();
    document.body.insertAdjacentHTML('beforeend',
      '<div style="position:fixed;bottom:calc(64px + env(safe-area-inset-bottom));left:12px;z-index:300;background:#FFC24B;color:#080F1B;font-size:11px;font-weight:700;padding:3px 10px;border-radius:999px;opacity:.9">بيانات تجريبية</div>');
  } else {
    var c = loadCache();
    if (c) { S.bookings = c.bookings; render(); }
    refresh(false);
  }

  $('#refreshBtn').onclick = function () { refresh(true); };
  var rt = $('#offlineRetry');
  if (rt) rt.onclick = function () { refresh(true); };
  window.addEventListener('online', function () { refresh(false); });
  window.addEventListener('offline', function () { setOffline(true, 'مفيش نت دلوقتي. اللي تحت ده آخر نسخة محفوظة على الموبايل.'); });
  $('#q').addEventListener('input', function () { S.q = this.value; renderList(); });
  $('#filters').addEventListener('click', function (e) {
    var c = e.target.closest('.chip');
    if (!c) return;
    $$('.chip').forEach(function (x) { x.classList.remove('on'); });
    c.classList.add('on');
    S.filter = c.getAttribute('data-f');
    renderList();
  });
  $('#list').addEventListener('click', function (e) {
    var card = e.target.closest('.card');
    if (!card) return;
    openDetail(+card.getAttribute('data-i'));
  });
  $$('.tab').forEach(function (t) {
    t.onclick = function () { switchTab(t.getAttribute('data-tab')); };
  });

  /* تحديث تلقائي كل ٥ دقايق لو التطبيق مفتوح */
  setInterval(function () { if (!document.hidden) refresh(false); }, 300000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !S.demo) refresh(false);
  });
}

/* ---------- تثبيت التطبيق على الشاشة الرئيسية ---------- */
var deferredPrompt = null;
window.addEventListener('beforeinstallprompt', function (e) {
  e.preventDefault();
  deferredPrompt = e;
  var bar = $('#installBar');
  if (!bar || localStorage.getItem('ec_install_hide')) return;
  bar.hidden = false;
});
document.addEventListener('DOMContentLoaded', function () {
  var yes = $('#installYes'), no = $('#installNo');
  if (yes) yes.onclick = function () {
    $('#installBar').hidden = true;
    if (deferredPrompt) { deferredPrompt.prompt(); deferredPrompt = null; }
    else toast('من قايمة المتصفح: «إضافة إلى الشاشة الرئيسية»');
  };
  if (no) no.onclick = function () {
    $('#installBar').hidden = true;
    try { localStorage.setItem('ec_install_hide', '1'); } catch (e) {}
  };
});

document.addEventListener('DOMContentLoaded', boot);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  });
}
