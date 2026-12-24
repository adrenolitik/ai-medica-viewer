/* AI Medica Viewer — локальный просмотрщик DICOM
 * Все данные обрабатываются в браузере. Внешних запросов нет.
 */
(function () {
  'use strict';

  const DICT = window.__DICOM_DICT__ || {};
  const DICT_RU = window.__DICOM_DICT_RU__ || {};

  // ---------- Вспомогательные ----------
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  function fmtBytes(n) {
    if (n == null) return '—';
    if (n < 1024) return n + ' Б';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' КБ';
    return (n / 1024 / 1024).toFixed(2) + ' МБ';
  }

  function download(filename, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('Скопировано: ' + text); }
    catch (_) { toast('Не удалось скопировать'); }
  }

  // ---------- Словарь и справочники ----------
  const MODALITY_RU = {
    CT: 'Компьютерная томография (КТ)', MR: 'Магнитно-резонансная томография (МРТ)',
    US: 'Ультразвуковое исследование (УЗИ)', CR: 'Компьютерная рентгенография',
    DX: 'Цифровая рентгенография', DR: 'Цифровая рентгенография', MG: 'Маммография',
    PT: 'Позитронно-эмиссионная томография (ПЭТ)', NM: 'Радионуклидная диагностика',
    XA: 'Ангиография', RF: 'Рентгеноскопия', OT: 'Прочее', SR: 'Структурированный отчёт',
    SC: 'Вторичный захват', ES: 'Эндоскопия', XC: 'Колоректальная эндоскопия',
    OCT: 'Оптическая когерентная томография', 'OP': 'Офтальмология'
  };
  const TS_RU = {
    '1.2.840.10008.1.2': 'Неявный VR, Little Endian',
    '1.2.840.10008.1.2.1': 'Явный VR, Little Endian',
    '1.2.840.10008.1.2.2': 'Явный VR, Big Endian',
    '1.2.840.10008.1.2.1.99': 'Deflated Explicit VR, Little Endian',
    '1.2.840.10008.1.2.5': 'RLE без потерь',
    '1.2.840.10008.1.2.4.50': 'JPEG базовый (8 бит)',
    '1.2.840.10008.1.2.4.51': 'JPEG расширенный (12 бит)',
    '1.2.840.10008.1.2.4.57': 'JPEG без потерь',
    '1.2.840.10008.1.2.4.70': 'JPEG без потерь, предсказание 1-го порядка',
    '1.2.840.10008.1.2.4.80': 'JPEG-LS без потерь',
    '1.2.840.10008.1.2.4.81': 'JPEG-LS с почти-без-потерь',
    '1.2.840.10008.1.2.4.90': 'JPEG 2000 без потерь',
    '1.2.840.10008.1.2.4.91': 'JPEG 2000',
    '1.2.840.10008.1.2.4.100': 'MPEG2 Main Profile',
    '1.2.840.10008.1.2.4.101': 'MPEG2 High Profile',
    '1.2.840.10008.1.2.4.102': 'MPEG-4 H.264',
    '1.2.840.10008.1.2.4.103': 'MPEG-4 H.264 BD',
    '1.2.840.10008.1.2.4.104': 'MPEG-4 H.264 2D',
    '1.2.840.10008.1.2.4.105': 'MPEG-4 H.265 2D',
    '1.2.840.10008.1.2.4.106': 'MPEG-4 H.265 3D'
  };
  const UNCOMPRESSED_TS = new Set(['1.2.840.10008.1.2', '1.2.840.10008.1.2.1', '1.2.840.10008.1.2.2']);

  function dictEntry(tag) {
    const d = DICT[tag];
    if (!d) return null;
    return { vr: d[0], vm: d[1], en: d[2], retired: d[3] === 'R', kw: d[4], ru: DICT_RU[tag] || '' };
  }
  function tagLabel(tag) {
    return '(' + tag.slice(0, 4).toUpperCase() + ',' + tag.slice(4).toUpperCase() + ')';
  }
  function nameRu(tag, useRu) {
    const d = dictEntry(tag);
    if (d && d.ru && useRu) return d.ru;
    if (d) return d.en || d.kw;
    return 'Приватный / неизвестный тег';
  }
  function keywordOf(tag) { const d = dictEntry(tag); return d ? d.kw : ''; }

  // ---------- Разбор DICOM ----------
  const TEXT_VR = new Set(['AE', 'AS', 'CS', 'DA', 'DS', 'DT', 'IS', 'LO', 'LT', 'PN', 'SH', 'ST', 'TM', 'UC', 'UI', 'UR', 'UT']);
  const NUM_VR = { US: 'uint16', SS: 'int16', UL: 'uint32', SL: 'int32', FL: 'float32', FD: 'float64' };
  const LONG_VR_NAMES = {
    OB: 'Байты (OB)', OW: 'Слово (OW)', OF: 'Float (OF)', OD: 'Double (OD)', OL: 'Long (OL)',
    UN: 'Неизвестный (UN)', AT: 'Тег атрибута (AT)'
  };

  function decodeCharsetName(raw) {
    const s = (raw || '').trim();
    if (!s) return '';
    if (/192/.test(s)) return 'utf-8';
    if (/144/.test(s)) return 'iso-8859-5';
    if (/ISO_IR 100|ISO 2022 IR 100/i.test(s)) return 'windows-1252';
    if (/ISO_IR 6/i.test(s)) return 'ascii';
    return 'windows-1252';
  }

  function makeDecoder(label) {
    try { return new TextDecoder(label, { fatal: false }); }
    catch (_) { return new TextDecoder('utf-8'); }
  }

  function readRawAscii(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length && i < 64; i++) s += String.fromCharCode(bytes[i]);
    return s.replace(/\0+$/, '');
  }

  function parseBuffer(buf, name) {
    const bytes = new Uint8Array(buf);
    let dataSet;
    try {
      dataSet = dicomParser.parseDicom(bytes);
    } catch (e) {
      throw new Error('Не удалось разобрать DICOM-файл: ' + (e && e.message ? e.message : e));
    }
    dataSet._bytes = bytes;
    dataSet._name = name;
    dataSet._size = buf.byteLength;
    // кодировка
    let charsetLabel = '';
    const csEl = dataSet.elements['x00080005'];
    if (csEl && csEl.length > 0 && !csEl.items) {
      charsetLabel = decodeCharsetName(readRawAscii(sliceBytes(dataSet, csEl)));
    }
    if (!charsetLabel) {
      // эвристика: без объявленной кодировки кириллица обычно в windows-1251
      charsetLabel = 'windows-1252';
      try {
        const probe = new TextDecoder('utf-8', { fatal: true });
        probe.decode(sliceBytes(dataSet, dataSet.elements['x00100010'] || csEl || { dataOffset: 0, length: 0 }));
      } catch (_) {
        // не UTF-8 — проверим наличие байтов кириллицы в имени пациента
        const pn = dataSet.elements['x00100010'];
        if (pn && pn.length) {
          const b = sliceBytes(dataSet, pn);
          for (let i = 0; i < b.length; i++) if (b[i] >= 0xc0 && b[i] <= 0xff) { charsetLabel = 'windows-1251'; break; }
        }
      }
    }
    dataSet._charset = charsetLabel;
    dataSet._decoder = makeDecoder(charsetLabel);
    // порядок байтов пиксельных данных и числовых тегов
    const tsEl = dataSet.elements['x00020010'];
    const ts = tsEl ? decodeText(dataSet, tsEl).replace(/\0/g, '').trim() : '';
    dataSet._bigEndian = ts === '1.2.840.10008.1.2.2';
    return dataSet;
  }

  function sliceBytes(ds, el) {
    const arr = ds._bytes || ds.byteArray;
    return arr.subarray(el.dataOffset, el.dataOffset + (el.length || 0));
  }

  function decodeText(ds, el) {
    const b = sliceBytes(ds, el);
    let s = ds._decoder.decode(b);
    return s.replace(/\0+$/g, '').replace(/^\0+/, '');
  }

  function readNumeric(el, ds, vr) {
    const b = sliceBytes(ds, el);
    const little = vr === 'US' || vr === 'SS' || vr === 'UL' || vr === 'SL' || vr === 'FL' || vr === 'FD'
      ? !ds._bigEndian : true;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const out = [];
    const size = { uint16: 2, int16: 2, uint32: 4, int32: 4, float32: 4, float64: 8 }[NUM_VR[vr]];
    if (!size) return out;
    const n = Math.floor(b.byteLength / size);
    const lim = Math.min(n, 2000);
    for (let i = 0; i < lim; i++) {
      const o = i * size;
      let v;
      if (NUM_VR[vr] === 'uint16') v = dv.getUint16(o, little);
      else if (NUM_VR[vr] === 'int16') v = dv.getInt16(o, little);
      else if (NUM_VR[vr] === 'uint32') v = dv.getUint32(o, little);
      else if (NUM_VR[vr] === 'int32') v = dv.getInt32(o, little);
      else if (NUM_VR[vr] === 'float32') v = dv.getFloat32(o, little);
      else v = dv.getFloat64(o, little);
      out.push(v);
    }
    return out;
  }

  function hexPreview(bytes, max) {
    const n = Math.min(bytes.length, max || 24);
    let parts = [];
    for (let i = 0; i < n; i++) parts.push(bytes[i].toString(16).padStart(2, '0'));
    return parts.join(' ') + (bytes.length > n ? ' …' : '');
  }

  // ---------- Построение дерева тегов ----------
  function resolveVR(el, tag) {
    let vr = el.vr && el.vr !== 'UN' ? el.vr : '';
    if (!vr) {
      const d = DICT[tag];
      if (d && !/ or /.test(d[0])) vr = d[0];
    }
    return (vr || 'UN').trim();
  }

  function valueOf(ds, el, tag, vr) {
    // Пиксельные данные — краткая сводка
    if (tag === '7FE00010') {
      if (el.encapsulatedPixelData) return 'Сжатые пиксельные данные (фрагментированы)';
      return 'Пиксельные данные · ' + fmtBytes(el.length);
    }
    if (el.items || vr === 'SQ') {
      const n = el.items ? el.items.length : 0;
      return 'Последовательность · ' + n + ' ' + plural(n, 'элемент', 'элемента', 'элементов');
    }
    if (el.hadUndefinedLength && !el.length) return '(элемент неопределённой длины)';
    if (TEXT_VR.has(vr)) {
      let s = decodeText(ds, el);
      if (vr === 'PN') s = s.replace(/\^/g, ' ').trim();
      if (vr === 'UI') s = s.replace(/\0/g, '').trim();
      return s;
    }
    if (NUM_VR[vr]) {
      const arr = readNumeric(el, ds, vr);
      let s = arr.slice(0, 16).join(' \\ ');
      if (arr.length > 16) s += ' … (' + arr.length + ')';
      return s;
    }
    if (vr === 'AT') {
      const b = sliceBytes(ds, el);
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      const out = [];
      for (let i = 0; i + 4 <= b.byteLength && out.length < 16; i += 4) {
        out.push('(' + dv.getUint16(i).toString(16).padStart(4, '0').toUpperCase() + ',' + dv.getUint16(i + 2).toString(16).padStart(4, '0').toUpperCase() + ')');
      }
      return out.join(' ');
    }
    if (vr === 'OB' || vr === 'OW' || vr === 'UN' || vr === 'OF' || vr === 'OD' || vr === 'OL' || vr === 'OV') {
      const b = sliceBytes(ds, el);
      if (b.length === 0) return '';
      return '[' + (LONG_VR_NAMES[vr] || vr) + ', ' + fmtBytes(b.length) + '] ' + hexPreview(b, 20);
    }
    return hexPreview(sliceBytes(ds, el), 20);
  }

  function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  function buildNodes(ds, pathPrefix, depth, isRoot) {
    const nodes = [];
    const keys = Object.keys(ds.elements).sort(); // 'xGGEEEE' — лексикографически = по возрастанию тега
    for (const key of keys) {
      const el = ds.elements[key];
      const tag = key.slice(1).toUpperCase();
      if (tag.length !== 8) continue;
      const vr = resolveVR(el, tag);
      const d = dictEntry(tag);
      const group = parseInt(tag.slice(0, 4), 16);
      const isPrivate = (group % 2 === 1) && tag.slice(4) !== '0000';
      const value = valueOf(ds, el, tag, vr);
      const node = {
        id: pathPrefix ? pathPrefix + '/' + tag : tag,
        tag, vr, depth: depth || 0,
        nameRu: nameRu(tag, true),
        nameEn: d ? (d.en || d.kw) : '',
        keyword: d ? d.kw : '',
        vm: d ? d.vm : '',
        desc: d ? (d.ru || d.en) : '',
        retired: d ? d.retired : false,
        isPrivate,
        value,
        empty: value === '' || value == null,
        isSeq: !!(el.items && el.items.length) || vr === 'SQ',
        items: null,
        top: !!isRoot
      };
      if (el.items && el.items.length) {
        node.items = el.items.map((it, i) => {
          if (it.dataSet) {
            // вложенные наборы данных используют те же байты и кодировку, что и корневой
            it.dataSet._bytes = ds._bytes || ds.byteArray;
            it.dataSet._decoder = ds._decoder;
            it.dataSet._charset = ds._charset;
            it.dataSet._bigEndian = ds._bigEndian;
          }
          return {
            index: i + 1,
            nodes: it.dataSet ? buildNodes(it.dataSet, node.id + '#' + i, (depth || 0) + 1, false) : []
          };
        });
        node.childrenCount = node.items.reduce((a, it) => a + it.nodes.length, 0);
      }
      nodes.push(node);
    }
    return nodes;
  }

  function flattenNodes(nodes, out, prefixPath, topLevel) {
    out = out || [];
    for (const n of nodes) {
      const p = prefixPath ? prefixPath + '/' + n.tag : n.tag;
      out.push({ path: p, tag: n.tag, vr: n.vr, nameRu: nameRu(n.tag, true), nameEn: n.nameEn, keyword: n.keyword, value: n.value, isPrivate: n.isPrivate, top: topLevel });
      if (n.items) {
        for (const it of n.items) {
          for (const c of it.nodes) flattenNodes([c], out, p + '[' + it.index + ']', false);
        }
      }
    }
    return out;
  }

  function getString(ds, tag) {
    const el = ds.elements['x' + tag.toLowerCase()];
    if (!el || el.items) return '';
    const vr = resolveVR(el, tag);
    if (TEXT_VR.has(vr)) return decodeText(ds, el).replace(/\0+$/g, '').trim();
    if (NUM_VR[vr]) return readNumeric(el, ds, vr).join('\\');
    return '';
  }
  function getNumber(ds, tag) {
    const s = getString(ds, tag);
    if (!s) return null;
    const v = parseFloat(String(s).replace(/\\/g, ' '));
    return isFinite(v) ? v : null;
  }
  function getNumbers(ds, tag) {
    const s = getString(ds, tag);
    if (!s) return [];
    return s.split('\\').map((x) => parseFloat(x)).filter((x) => isFinite(x));
  }
  function formatDate(s) {
    if (!s) return '';
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(String(s));
    if (m) return m[3] + '.' + m[2] + '.' + m[1];
    return s;
  }
  function formatTime(s) {
    if (!s) return '';
    const m = /^(\d{2})(\d{2})(\d{2})?/.exec(String(s));
    if (m) return m[1] + ':' + m[2] + (m[3] ? ':' + m[3] : '');
    return s;
  }

  // ---------- Вкладки, тема, дисклеймер ----------
  function initChrome() {
    $$('.tab').forEach((t) => {
      t.addEventListener('click', () => {
        $$('.tab').forEach((x) => x.classList.remove('active'));
        $$('.panel').forEach((p) => p.classList.remove('active'));
        t.classList.add('active');
        const p = $('#tab-' + t.dataset.tab);
        if (p) p.classList.add('active');
      });
    });

    const savedTheme = localStorage.getItem('aimv-theme');
    if (savedTheme) document.documentElement.setAttribute('data-theme', savedTheme);
    $('#themeBtn').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('aimv-theme', next);
    });

    const disc = $('#disclaimer');
    const accepted = sessionStorage.getItem('aimv-disclaimer');
    if (accepted) disc.classList.add('hidden');
    $('#acceptBtn').addEventListener('click', () => {
      sessionStorage.setItem('aimv-disclaimer', '1');
      disc.classList.add('hidden');
    });
  }

  // ---------- Загрузка файлов ----------
  function readFileBuffer(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new Error('Не удалось прочитать файл ' + file.name));
      fr.readAsArrayBuffer(file);
    });
  }

  function bindDropzone(zone, input, onFiles) {
    zone.addEventListener('click', (e) => { if (e.target !== input) input.click(); });
    zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    input.addEventListener('change', () => { if (input.files.length) onFiles(Array.from(input.files)); input.value = ''; });
    ['dragenter', 'dragover'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('drag'); }));
    ['dragleave', 'dragend'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove('drag'); }));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('drag');
      const files = Array.from(e.dataTransfer.files || []);
      if (files.length) onFiles(files);
    });
  }

  // ================== ВКЛАДКА «ТЕГИ» ==================
  const tagsState = {
    file: null, ds: null, nodes: [], byId: new Map(), expanded: new Set(), selectedId: null
  };

  function summaryHtml(ds, filename, size) {
    const mod = getString(ds, '00080060');
    const modRu = MODALITY_RU[mod] ? mod + ' — ' + MODALITY_RU[mod] : (mod || '—');
    const ts = getString(ds, '00020010');
    const items = [
      ['Пациент', getString(ds, '00100010') || '—'],
      ['ID пациента', getString(ds, '00100020') || '—'],
      ['Дата рождения', formatDate(getString(ds, '00100030')) || '—'],
      ['Пол', ({ M: 'Мужской', F: 'Женский', O: 'Другой' }[getString(ds, '00100040')] || getString(ds, '00100040') || '—')],
      ['Модальность', modRu],
      ['Дата исследования', formatDate(getString(ds, '00080020')) || '—'],
      ['Описание исследования', getString(ds, '00081030') || '—'],
      ['Описание серии', getString(ds, '0008103E') || '—'],
      ['Учреждение', getString(ds, '00080080') || '—'],
      ['Синтаксис передачи', ts ? (TS_RU[ts] || ts) : '—']
    ];
    return '<div class="s-title">' + esc(filename) +
      '<span class="pill">' + fmtBytes(size) + '</span>' +
      '<span class="pill gray">' + tagsState.nodes.length + ' тегов</span>' +
      '</div>' +
      items.map(([k, v]) => '<div class="s-item"><div class="s-k">' + esc(k) + '</div><div class="s-v">' + esc(v) + '</div></div>').join('');
  }

  async function loadPrimary(file) {
    try {
      const buf = await readFileBuffer(file);
      const ds = parseBuffer(buf, file.name);
      tagsState.file = file;
      tagsState.ds = ds;
      tagsState.nodes = buildNodes(ds, '', 0, true);
      tagsState.byId = new Map();
      tagsState.expanded = new Set();
      tagsState.selectedId = null;
      (function index(ns) {
        for (const n of ns) {
          tagsState.byId.set(n.id, n);
          if (n.items) for (const it of n.items) index(it.nodes);
        }
      })(tagsState.nodes);

      $('#dzPrimary').classList.add('hidden');
      $('#tagsResult').classList.remove('hidden');
      $('#tagsSummary').innerHTML = summaryHtml(ds, file.name, file.size);
      $('#tagDetail').innerHTML = '<div class="detail-empty">Нажмите на строку, чтобы увидеть полное описание тега</div>';
      renderTagTable();
    } catch (e) {
      toast(e.message || 'Ошибка чтения файла');
    }
  }

  function currentFilter() {
    const q = ($('#tagSearch').value || '').trim().toLowerCase();
    return {
      q,
      hidePrivate: $('#hidePrivate').checked,
      hideEmpty: $('#hideEmpty').checked,
      useRu: $('#ruNames').checked
    };
  }

  function nodeMatches(n, f) {
    if (f.hidePrivate && n.isPrivate) return false;
    if (f.hideEmpty && n.empty && !n.isSeq) return false;
    if (!f.q) return true;
    const hay = (n.tag + ' ' + tagLabel(n.tag) + ' ' + n.nameRu + ' ' + n.nameEn + ' ' + n.keyword + ' ' + n.value).toLowerCase();
    return hay.includes(f.q);
  }

  function filterNodes(nodes, f) {
    const out = [];
    for (const n of nodes) {
      const selfMatch = nodeMatches(n, f);
      let items = null;
      if (n.items) {
        items = n.items.map((it) => ({ index: it.index, nodes: filterNodes(it.nodes, f) })).filter((it) => it.nodes.length);
      }
      if (selfMatch || (items && items.length)) {
        const copy = Object.assign({}, n);
        if (items) copy.items = items;
        out.push(copy);
      }
    }
    return out;
  }

  function rowsHtml(nodes, f, parentId) {
    let html = '';
    for (const n of nodes) {
      const seqKey = (parentId ? parentId + '/' : '') + n.tag;
      const expanded = tagsState.expanded.has(seqKey);
      const cls = [n.isPrivate ? 'private' : '', n.empty && !n.isSeq ? 'empty' : '', n.isSeq ? 'seq-row' : '', tagsState.selectedId === seqKey ? 'selected' : ''].join(' ');
      const caret = n.isSeq ? '<span class="seq-caret">' + (expanded ? '▾' : '▸') + '</span>' : '';
      const shownName = f.useRu ? n.nameRu : (n.nameEn || n.nameRu);
      const sub = (f.useRu && n.nameEn && n.nameEn !== shownName) ? '<span class="kw">' + esc(n.nameEn) + '</span>' : '';
      html += '<tr class="' + cls + '" data-id="' + esc(seqKey) + '">' +
        '<td class="tag-cell">' + caret + esc(tagLabel(n.tag)) + '</td>' +
        '<td class="vr-cell">' + esc(n.vr) + '</td>' +
        '<td class="name-cell">' + esc(shownName) + sub + '</td>' +
        '<td class="val-cell">' + esc(truncate(n.value, 220)) + '</td></tr>';
      if (n.isSeq && expanded) {
        n.items.forEach((it) => {
          const itemTotal = n.items.length;
          if (itemTotal > 1 || it.index > 0) {
            html += '<tr class="item-hdr"><td colspan="4">Элемент последовательности #' + it.index + '</td></tr>';
          }
          html += rowsHtml(it.nodes, f, seqKey + '#' + (it.index - 1));
        });
      }
    }
    return html;
  }

  function truncate(s, n) {
    s = s == null ? '' : String(s);
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function renderTagTable() {
    const f = currentFilter();
    const filtered = filterNodes(tagsState.nodes, f);
    const total = countNodes(filtered);
    const body = $('#tagsBody');
    if (!filtered.length) {
      body.innerHTML = '<tr><td colspan="4" style="padding:22px;text-align:center;color:var(--muted)">Ничего не найдено</td></tr>';
    } else {
      body.innerHTML = rowsHtml(filtered, f, '');
    }
  }

  function countNodes(ns) {
    let c = 0;
    for (const n of ns) { c++; if (n.items) for (const it of n.items) c += countNodes(it.nodes); }
    return c;
  }

  function selectTag(id) {
    let n = tagsState.byId.get(id);
    if (!n) return;
    tagsState.selectedId = id;
    const d = dictEntry(n.tag);
    const el = $('#tagDetail');
    const val = n.value || '';
    const valHtml = val === '' ? '<span style="color:var(--muted)">— пусто —</span>' : esc(val);
    el.innerHTML =
      '<h3>' + esc(n.nameRu) + '</h3>' +
      '<div class="d-tag">' + esc(tagLabel(n.tag)) + ' · ' + esc(n.vr) + '</div>' +
      (n.nameEn ? '<div class="d-row"><div class="d-k">Англ.</div><div class="d-v">' + esc(n.nameEn) + '</div></div>' : '') +
      (n.keyword ? '<div class="d-row"><div class="d-k">Keyword</div><div class="d-v mono">' + esc(n.keyword) + '</div></div>' : '') +
      '<div class="d-row"><div class="d-k">VR / VM</div><div class="d-v mono">' + esc(n.vr) + ' / ' + esc(d ? d.vm || '—' : '—') + '</div></div>' +
      (n.isPrivate ? '<div class="d-row"><div class="d-k">Тип</div><div class="d-v">Приватный тег</div></div>' : '') +
      (n.retired ? '<div class="d-row"><div class="d-k">Статус</div><div class="d-v">Устаревший (retired)</div></div>' : '') +
      '<div class="d-row"><div class="d-k">Значение</div><div class="d-v mono">' + valHtml + '</div></div>' +
      (n.isSeq ? '<div class="d-row"><div class="d-k">Состав</div><div class="d-v">' + (n.items ? n.items.length : 0) + ' элем.; ' + (n.childrenCount || 0) + ' вложенных тегов</div></div>' : '') +
      '<div class="d-actions">' +
      '<button class="btn" data-copy="tag">Копировать тег</button>' +
      (n.keyword ? '<button class="btn" data-copy="kw">Копировать имя</button>' : '') +
      (val ? '<button class="btn" data-copy="val">Копировать значение</button>' : '') +
      '</div>';
    el.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => {
      const t = b.dataset.copy;
      copyText(t === 'tag' ? tagLabel(n.tag) : t === 'kw' ? n.keyword : val);
    }));
    renderTagTable();
  }

  function initTags() {
    bindDropzone($('#dzPrimary'), $('#filePrimary'), (files) => loadPrimary(files[0]));
    $('#tagSearch').addEventListener('input', debounce(renderTagTable, 120));
    ['#hidePrivate', '#hideEmpty', '#ruNames'].forEach((s) => $(s).addEventListener('change', renderTagTable));
    $('#tagsBody').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      const id = tr.dataset.id;
      const n = tagsState.byId.get(id);
      if (n && n.isSeq) {
        if (tagsState.expanded.has(id)) tagsState.expanded.delete(id);
        else tagsState.expanded.add(id);
      }
      selectTag(id);
    });
    $('#expCsv').addEventListener('click', () => {
      if (!tagsState.ds) return;
      const f = currentFilter();
      const rows = flattenNodes(filterNodes(tagsState.nodes, f));
      const lines = [['Тег', 'VR', 'Название', 'Английское название', 'Keyword', 'Значение']];
      rows.forEach((r) => lines.push([tagLabel(r.tag), r.vr, r.nameRu, r.nameEn, r.keyword, r.value]));
      download('aimv-tags-' + baseName(tagsState.file.name) + '.csv', toCsv(lines), 'text/csv;charset=utf-8');
    });
    $('#expJson').addEventListener('click', () => {
      if (!tagsState.ds) return;
      const rows = flattenNodes(tagsState.nodes);
      download('aimv-tags-' + baseName(tagsState.file.name) + '.json', JSON.stringify({ file: tagsState.file.name, tags: rows.map((r) => ({ tag: tagLabel(r.tag), vr: r.vr, nameRu: r.nameRu, nameEn: r.nameEn, keyword: r.keyword, value: r.value })) }, null, 2), 'application/json');
    });
    $('#clearPrimary').addEventListener('click', () => resetTags());
  }

  function resetTags() {
    tagsState.file = null; tagsState.ds = null; tagsState.nodes = []; tagsState.byId = new Map(); tagsState.expanded = new Set();
    $('#tagsResult').classList.add('hidden');
    $('#dzPrimary').classList.remove('hidden');
    $('#tagSearch').value = '';
  }

  function baseName(n) { return String(n).replace(/\.[^.]+$/, '').replace(/[^\wа-яА-Я.-]+/g, '_'); }
  function toCsv(rows) {
    return '\uFEFF' + rows.map((r) => r.map((c) => '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"').join(';')).join('\r\n');
  }
  function debounce(fn, ms) {
    let t = null;
    return function () { clearTimeout(t); t = setTimeout(fn, ms); };
  }

  // ================== ВКЛАДКА «СРАВНЕНИЕ» ==================
  const cmpState = { left: null, right: null, rows: [] };

  async function loadCompare(side, file) {
    try {
      const buf = await readFileBuffer(file);
      const ds = parseBuffer(buf, file.name);
      const nodes = buildNodes(ds, '', 0, true);
      const flat = flattenNodes(nodes);
      const map = new Map();
      flat.forEach((r) => map.set(r.path, r));
      cmpState[side] = { file, ds, map, flat };
      const zone = side === 'left' ? $('#dzLeft') : $('#dzRight');
      zone.querySelector('.dz-title').textContent = file.name;
      zone.querySelector('.dz-sub').textContent = fmtBytes(file.size) + ' · ' + getString(ds, '00100010');
      if (cmpState.left && cmpState.right) renderCompare();
    } catch (e) {
      toast(e.message || 'Ошибка чтения файла');
    }
  }

  function computeCompare() {
    const L = cmpState.left, R = cmpState.right;
    const keys = new Set([...L.map.keys(), ...R.map.keys()]);
    const rows = [];
    for (const k of keys) {
      const a = L.map.get(k), b = R.map.get(k);
      const tag = a ? a.tag : b.tag;
      const name = a ? a.nameRu : b.nameRu;
      const nameEn = a ? a.nameEn : b.nameEn;
      let status;
      if (a && !b) status = 'left';
      else if (!a && b) status = 'right';
      else status = (a.value === b.value && a.vr === b.vr) ? 'same' : 'diff';
      rows.push({
        path: k, tag, name, nameEn,
        left: a ? a.value : null, right: b ? b.value : null,
        isPrivate: (a || b).isPrivate, status
      });
    }
    const order = { diff: 0, left: 1, right: 2, same: 3 };
    rows.sort((x, y) => (order[x.status] - order[y.status]) || x.tag.localeCompare(y.tag));
    return rows;
  }

  function cmpFiltered() {
    const q = ($('#cmpSearch').value || '').trim().toLowerCase();
    const diffOnly = $('#cmpDiffOnly').checked;
    const hidePriv = $('#cmpHidePrivate').checked;
    return cmpState.rows.filter((r) => {
      if (diffOnly && r.status === 'same') return false;
      if (hidePriv && r.isPrivate) return false;
      if (q) {
        const hay = (r.tag + ' ' + tagLabel(r.tag) + ' ' + r.name + ' ' + r.nameEn + ' ' + (r.left || '') + ' ' + (r.right || '')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  const CMP_STATUS = {
    same: ['Идентично', 'green'], diff: ['Отличается', 'amber'], left: ['Только слева', 'red'], right: ['Только справа', 'blue']
  };

  function renderCompare() {
    const all = computeCompare();
    cmpState.rows = all;
    const cnt = { same: 0, diff: 0, left: 0, right: 0 };
    all.forEach((r) => cnt[r.status]++);
    $('#cmpSummary').innerHTML =
      '<div class="s-title">Сравнение файлов</div>' +
      '<div class="s-item"><div class="s-k">Слева</div><div class="s-v">' + esc(cmpState.left.file.name) + '</div></div>' +
      '<div class="s-item"><div class="s-k">Справа</div><div class="s-v">' + esc(cmpState.right.file.name) + '</div></div>' +
      '<div class="s-item"><div class="s-k">Различий</div><div class="s-v"><span class="pill amber">' + cnt.diff + '</span> <span class="pill red">' + cnt.left + '</span> <span class="pill blue">' + cnt.right + '</span></div></div>' +
      '<div class="s-item"><div class="s-k">Совпадений</div><div class="s-v"><span class="pill green">' + cnt.same + '</span></div></div>';
    $('#cmpResult').classList.remove('hidden');
    renderCmpTable();
  }

  function renderCmpTable() {
    const rows = cmpFiltered();
    const body = $('#cmpBody');
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="5" style="padding:22px;text-align:center;color:var(--muted)">Различий не найдено</td></tr>';
      return;
    }
    body.innerHTML = rows.map((r) => {
      const [label, cls] = CMP_STATUS[r.status];
      const lv = r.left == null ? '<span style="color:var(--muted)">—</span>' : esc(truncate(r.left, 160));
      const rv = r.right == null ? '<span style="color:var(--muted)">—</span>' : esc(truncate(r.right, 160));
      return '<tr class="st-' + r.status + '" title="' + esc(r.nameEn) + '">' +
        '<td class="tag-cell">' + esc(tagLabel(r.tag)) + '</td>' +
        '<td class="name-cell">' + esc(r.name) + '</td>' +
        '<td class="cmp-val">' + lv + '</td>' +
        '<td class="cmp-val">' + rv + '</td>' +
        '<td><span class="pill ' + cls + '">' + label + '</span></td></tr>';
    }).join('');
  }

  function initCompare() {
    bindDropzone($('#dzLeft'), $('#fileLeft'), (files) => loadCompare('left', files[0]));
    bindDropzone($('#dzRight'), $('#fileRight'), (files) => loadCompare('right', files[0]));
    $('#cmpSearch').addEventListener('input', debounce(renderCmpTable, 120));
    ['#cmpDiffOnly', '#cmpHidePrivate'].forEach((s) => $(s).addEventListener('change', renderCmpTable));
    $('#cmpCsv').addEventListener('click', () => {
      if (!cmpState.rows.length) return toast('Сначала загрузите два файла');
      const rows = cmpFiltered();
      const lines = [['Тег', 'Название', 'Слева', 'Справа', 'Статус']];
      rows.forEach((r) => lines.push([tagLabel(r.tag), r.name, r.left == null ? '' : r.left, r.right == null ? '' : r.right, CMP_STATUS[r.status][0]]));
      download('aimv-diff-' + baseName(cmpState.left.file.name) + '-vs-' + baseName(cmpState.right.file.name) + '.csv', toCsv(lines), 'text/csv;charset=utf-8');
    });
    $('#cmpJson').addEventListener('click', () => {
      if (!cmpState.rows.length) return toast('Сначала загрузите два файла');
      const rows = cmpFiltered();
      download('aimv-diff.json', JSON.stringify({
        left: cmpState.left.file.name, right: cmpState.right.file.name,
        differences: rows.map((r) => ({ tag: tagLabel(r.tag), nameRu: r.name, nameEn: r.nameEn, left: r.left, right: r.right, status: CMP_STATUS[r.status][0] }))
      }, null, 2), 'application/json');
    });
    $('#clearCompare').addEventListener('click', () => {
      cmpState.left = null; cmpState.right = null; cmpState.rows = [];
      $('#cmpResult').classList.add('hidden');
      [['#dzLeft', 'Левый / основной'], ['#dzRight', 'Правый для сравнения']].forEach(([sel, label]) => {
        const z = $(sel);
        z.querySelector('.dz-label').textContent = label;
        z.querySelector('.dz-title').textContent = 'Перетащите DICOM-файл';
        z.querySelector('.dz-sub').innerHTML = 'или <span class="link">нажмите для выбора</span>';
      });
    });
  }

  // ================== ВКЛАДКА «ИЗОБРАЖЕНИЕ» ==================
  const viewer = {
    slices: [],        // { ds, name, frame, frames, rows, cols, ... }
    idx: 0,
    zoom: 1, panX: 0, panY: 0,
    wc: 40, ww: 400, invert: false,
    img: null,          // ImageData текущего среза
    autoMode: true,
    ruler: false,
    measurements: [],
    drag: null,
    offscreen: null,
    pixelInfo: null
  };

  function imageMetaOf(ds) {
    const rows = getNumber(ds, '00280010') || 0;
    const cols = getNumber(ds, '00280011') || 0;
    const bitsAllocated = getNumber(ds, '00280100') || 16;
    const bitsStored = getNumber(ds, '00280101') || bitsAllocated;
    const highBit = getNumber(ds, '00280102') || bitsStored - 1;
    const pixelRep = getNumber(ds, '00280103') || 0;
    const spp = getNumber(ds, '00280002') || 1;
    const photometric = (getString(ds, '00280004') || 'MONOCHROME2').trim();
    const frames = getNumber(ds, '00280008') || 1;
    const slope = getNumber(ds, '00281053');
    const intercept = getNumber(ds, '00281052');
    const wcList = getNumbers(ds, '00281050');
    const wwList = getNumbers(ds, '00281051');
    const spacing = getNumbers(ds, '00280030');
    const ts = (getString(ds, '00020010') || '').trim();
    return {
      rows, cols, bitsAllocated, bitsStored, highBit, pixelRep, spp, photometric, frames,
      slope: slope == null ? 1 : slope,
      intercept: intercept == null ? 0 : intercept,
      wc: wcList.length ? wcList[0] : null,
      ww: wwList.length ? wwList[0] : null,
      spacing: spacing.length >= 2 ? spacing : null,
      ts,
      compressed: !UNCOMPRESSED_TS.has(ts) || !!(ds.elements['x7fe00010'] && ds.elements['x7fe00010'].encapsulatedPixelData),
      littleEndian: ts !== '1.2.840.10008.1.2.2'
    };
  }

  async function loadImageFiles(files) {
    const parsed = [];
    for (const file of files) {
      try {
        const buf = await readFileBuffer(file);
        const ds = parseBuffer(buf, file.name);
        const meta = imageMetaOf(ds);
        if (!ds.elements['x7fe00010']) { toast('В файле ' + file.name + ' нет пиксельных данных'); continue; }
        if (!meta.rows || !meta.cols) { toast('В файле ' + file.name + ' не указаны размеры изображения'); continue; }
        const inst = getNumber(ds, '00200013') || 0;
        const pos = getNumbers(ds, '00200032');
        const z = pos.length >= 3 ? pos[2] : 0;
        parsed.push({ file, ds, meta, inst, z });
      } catch (e) {
        toast(e.message || 'Ошибка чтения ' + file.name);
      }
    }
    if (!parsed.length) return;

    // сортировка: несколько файлов — по позиции/номеру среза
    if (parsed.length > 1) {
      const allZ = parsed.map((p) => p.z);
      const allInst = parsed.map((p) => p.inst);
      const useZ = new Set(allZ).size > 1;
      const useInst = !useZ && new Set(allInst).size > 1;
      if (useZ) parsed.sort((a, b) => a.z - b.z);
      else if (useInst) parsed.sort((a, b) => a.inst - b.inst);
    }

    viewer.slices = [];
    for (const p of parsed) {
      const m = p.meta;
      const frames = Math.max(1, m.compressed ? 1 : (m.frames || 1));
      for (let f = 0; f < frames; f++) {
        viewer.slices.push({ file: p.file, ds: p.ds, meta: m, frame: f, frames: m.frames || 1 });
      }
    }
    viewer.idx = 0;
    viewer.zoom = 1; viewer.panX = 0; viewer.panY = 0;
    viewer.invert = false;
    viewer.measurements = [];
    viewer.autoMode = true;
    viewer.offscreen = null;
    viewer.ruler = false;
    $('#imgRuler').classList.remove('active');

    $('#dzImage').classList.add('hidden');
    $('#imgResult').classList.remove('hidden');
    setupViewer(list => list);
    buildMeasurementList();
    renderSlice();
  }

  function currentSlice() { return viewer.slices[viewer.idx]; }

  function setupViewer() {
    const box = $('#canvasBox');
    const canvas = $('#imgCanvas');
    const dpr = window.devicePixelRatio || 1;
    const rect = box.getBoundingClientRect();
    canvas.width = Math.max(10, Math.round(rect.width * dpr));
    canvas.height = Math.max(10, Math.round(rect.height * dpr));
    viewer.canvasDpr = dpr;
    viewer.canvasW = rect.width;
    viewer.canvasH = rect.height;
  }

  function getPixelBytes(slice) {
    const el = slice.ds.elements['x7fe00010'];
    if (!el) return null;
    return slice.ds._bytes.subarray(el.dataOffset, el.dataOffset + el.length);
  }

  function readFrameValues(slice) {
    const m = slice.meta;
    const bytes = getPixelBytes(slice);
    if (!bytes) return null;
    const { rows, cols, bitsAllocated, bitsStored, pixelRep, spp } = m;
    const pixelsPerFrame = rows * cols;
    const bytesPerPixel = bitsAllocated / 8;
    const frameBytes = pixelsPerFrame * spp * bytesPerPixel;
    const start = slice.frame * frameBytes;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const little = m.littleEndian;
    const vals = new Float64Array(pixelsPerFrame);
    const { slope, intercept } = m;
    const mask = bitsStored >= 32 ? 0xffffffff : ((1 << bitsStored) - 1);
    const signBit = bitsStored > 0 ? (1 << (bitsStored - 1)) : 0;
    const full = 1 << bitsStored;

    for (let i = 0; i < pixelsPerFrame; i++) {
      let raw;
      if (bitsAllocated === 8) {
        raw = bytes[start + i];
      } else if (bitsAllocated === 16) {
        raw = dv.getUint16(start + i * 2, little);
      } else {
        raw = dv.getUint32(start + i * 4, little);
      }
      raw = raw & mask;
      if (pixelRep === 1 && signBit && (raw & signBit)) raw = raw - full;
      vals[i] = raw * slope + intercept;
    }
    return vals;
  }

  function computeAutoWindow(vals) {
    // 1-й и 99-й процентили
    let n = vals.length;
    if (!n) return { wc: 40, ww: 400 };
    const step = Math.max(1, Math.floor(n / 4000));
    const sample = [];
    for (let i = 0; i < n; i += step) sample.push(vals[i]);
    sample.sort((a, b) => a - b);
    const p1 = sample[Math.floor(sample.length * 0.01)] || sample[0];
    const p99 = sample[Math.floor(sample.length * 0.99)] || sample[sample.length - 1];
    let ww = Math.max(1, p99 - p1);
    let wc = (p99 + p1) / 2;
    return { wc, ww };
  }

  function buildImageData(slice, vals) {
    const m = slice.meta;
    const { rows, cols } = m;
    const img = new ImageData(cols, rows);
    const data = img.data;

    if (m.spp === 3 && m.bitsAllocated === 8) {
      const bytes = getPixelBytes(slice);
      const plane = rows * cols;
      const planar = (getNumber(slice.ds, '00280006') || 0) === 1;
      for (let i = 0; i < plane; i++) {
        let r, g, b;
        if (planar) { r = bytes[i]; g = bytes[plane + i]; b = bytes[2 * plane + i]; }
        else { r = bytes[i * 3]; g = bytes[i * 3 + 1]; b = bytes[i * 3 + 2]; }
        data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b; data[i * 4 + 3] = 255;
      }
      return img;
    }

    const low = viewer.wc - viewer.ww / 2;
    const high = viewer.wc + viewer.ww / 2;
    const span = Math.max(1e-6, high - low);
    const mono1 = /^MONOCHROME1$/i.test(m.photometric);
    const inv = viewer.invert ? -1 : 1;

    for (let i = 0; i < rows * cols; i++) {
      let t = (vals[i] - low) / span;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      if (mono1) t = 1 - t;
      if (inv < 0) t = 1 - t;
      const g = Math.round(t * 255);
      data[i * 4] = g; data[i * 4 + 1] = g; data[i * 4 + 2] = g; data[i * 4 + 3] = 255;
    }
    return img;
  }

  function renderSlice() {
    const slice = currentSlice();
    if (!slice) return;
    const m = slice.meta;
    $('#sliceInd').textContent = (viewer.idx + 1) + ' / ' + viewer.slices.length;

    const msg = $('#imgMsg');
    if (m.compressed) {
      msg.classList.remove('hidden');
      msg.innerHTML = 'Сжатые пиксельные данные не поддерживаются.<br><span style="color:var(--muted)">Синтаксис передачи: ' + esc(TS_RU[m.ts] || m.ts || 'неизвестно') + '</span>';
      $('#ovTL').textContent = ''; $('#ovTR').textContent = ''; $('#ovBL').textContent = ''; $('#ovBR').textContent = '';
      $('#imgInfo').innerHTML = infoHtml(slice);
      return;
    }
    if (m.spp !== 1 && !(m.spp === 3 && m.bitsAllocated === 8)) {
      msg.classList.remove('hidden');
      msg.textContent = 'Поддерживаются только полутоновые изображения 8/16 бит и RGB 8 бит.';
      return;
    }
    msg.classList.add('hidden');

    const vals = readFrameValues(slice);
    if (!vals) { msg.classList.remove('hidden'); msg.textContent = 'Пиксельные данные недоступны.'; return; }
    viewer.pixelInfo = vals;

    // окно по умолчанию
    if (viewer.autoMode) {
      let wc = m.wc, ww = m.ww;
      if (wc == null || ww == null || !isFinite(wc) || !isFinite(ww) || ww <= 0 || m.spp === 3) {
        const aw = computeAutoWindow(vals);
        wc = aw.wc; ww = aw.ww;
      }
      viewer.wc = wc; viewer.ww = ww;
      viewer.autoMode = false;
      syncWindowInputs();
    }

    viewer.img = buildImageData(slice, vals);
    paintCanvas();
    updateOverlays(slice);
    $('#imgInfo').innerHTML = infoHtml(slice);
  }

  function syncWindowInputs() {
    const setRange = (r, min, max, v) => {
      r.min = Math.floor(min); r.max = Math.ceil(max); r.value = v;
    };
    $('#wcNum').value = Math.round(viewer.wc);
    $('#wwNum').value = Math.round(viewer.ww);
    setRange($('#wcRange'), -3000, Math.max(5000, viewer.wc + 2000), viewer.wc);
    setRange($('#wwRange'), 1, Math.max(6000, viewer.ww + 2000), viewer.ww);
  }

  function paintCanvas() {
    const canvas = $('#imgCanvas');
    const ctx = canvas.getContext('2d');
    const dpr = viewer.canvasDpr || 1;
    const cw = viewer.canvasW, ch = viewer.canvasH;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, cw, ch);

    const slice = currentSlice();
    if (!slice || !viewer.img) return;

    if (!viewer.offscreen) {
      viewer.offscreen = document.createElement('canvas');
    }
    const off = viewer.offscreen;
    if (off.width !== slice.meta.cols || off.height !== slice.meta.rows) {
      off.width = slice.meta.cols; off.height = slice.meta.rows;
    }
    off.getContext('2d').putImageData(viewer.img, 0, 0);

    const fit = Math.min(cw / slice.meta.cols, ch / slice.meta.rows);
    const s = fit * viewer.zoom;
    const dw = slice.meta.cols * s, dh = slice.meta.rows * s;
    const ox = (cw - dw) / 2 + viewer.panX;
    const oy = (ch - dh) / 2 + viewer.panY;
    ctx.imageSmoothingEnabled = s < 1.5;
    ctx.drawImage(off, ox, oy, dw, dh);
    viewer._draw = { ox, oy, s };

    // измерения
    if (viewer.measurements.length) {
      ctx.lineWidth = 1.5;
      ctx.font = '12px "JetBrains Mono", Consolas, monospace';
      viewer.measurements.forEach((ms) => {
        const x1 = ox + ms.x1 * s, y1 = oy + ms.y1 * s;
        const x2 = ox + ms.x2 * s, y2 = oy + ms.y2 * s;
        ctx.strokeStyle = '#2dd4bf';
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        [[x1, y1], [x2, y2]].forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fillStyle = '#2dd4bf'; ctx.fill(); });
        const label = ms.mm != null ? ms.mm.toFixed(1) + ' мм' : ms.px.toFixed(1) + ' пикс.';
        const tx = (x1 + x2) / 2 + 6, ty = (y1 + y2) / 2 - 6;
        ctx.fillStyle = 'rgba(0,0,0,.65)';
        const tw = ctx.measureText(label).width + 8;
        ctx.fillRect(tx - 4, ty - 12, tw, 16);
        ctx.fillStyle = '#8ff7ea';
        ctx.fillText(label, tx, ty);
      });
    }
  }

  function updateOverlays(slice) {
    const ds = slice.ds;
    const pn = getString(ds, '00100010') || '—';
    const pid = getString(ds, '00100020') || '';
    const mod = getString(ds, '00080060') || '';
    const studyDate = formatDate(getString(ds, '00080020'));
    const series = getString(ds, '0008103E') || '';
    $('#ovTL').textContent = pn + (pid ? '\nID: ' + pid : '');
    $('#ovTR').textContent = (mod ? mod + ' · ' : '') + (studyDate || '');
    $('#ovBL').textContent = 'WW ' + Math.round(viewer.ww) + ' / WC ' + Math.round(viewer.wc) +
      '\nМасштаб: ' + Math.round(viewer.zoom * 100) + '%' +
      '\nСрез ' + (viewer.idx + 1) + ' из ' + viewer.slices.length +
      (slice.meta.frames > 1 ? ' (кадр ' + (slice.frame + 1) + ' из ' + slice.meta.frames + ')' : '');
    $('#ovBR').textContent = (series || '') + (slice.meta.spacing ? '\n' + slice.meta.cols * slice.meta.spacing[1] + ' × ' + slice.meta.rows * slice.meta.spacing[0] + ' мм' : '');
  }

  function infoHtml(slice) {
    const m = slice.meta;
    const ds = slice.ds;
    const ts = m.ts;
    const rows = [
      ['Файл', slice.file.name],
      ['Модальность', getString(ds, '00080060') || '—'],
      ['Матрица', m.cols + ' × ' + m.rows + ' px'],
      ['Бит', m.bitsAllocated + ' (хранится ' + m.bitsStored + ')'],
      ['Фотометрия', m.photometric],
      ['Срезы', String(viewer.slices.length)],
      ['Толщина', (getNumber(ds, '00180050') != null ? getNumber(ds, '00180050') + ' мм' : '—')],
      ['Пиксель', m.spacing ? m.spacing[0] + ' × ' + m.spacing[1] + ' мм' : '—'],
      ['Пересчёт', '×' + m.slope + (m.intercept >= 0 ? ' +' : ' −') + Math.abs(m.intercept)],
      ['Синтаксис', TS_RU[ts] || ts || '—'],
      ['Позиция', getNumbers(ds, '00200032').join(', ') || '—']
    ];
    return '<div class="side-title">Сведения о срезе</div>' +
      rows.map(([k, v]) => '<div class="info-row"><span class="k">' + esc(k) + '</span><span class="v">' + esc(truncate(String(v), 46)) + '</span></div>').join('');
  }

  function sliceStep(delta) {
    if (!viewer.slices.length) return;
    const next = viewer.idx + delta;
    if (next < 0 || next >= viewer.slices.length) return;
    viewer.idx = next;
    viewer.zoom = 1; viewer.panX = 0; viewer.panY = 0;
    renderSlice();
  }

  function buildMeasurementList() {
    const list = $('#measList');
    if (!viewer.measurements.length) {
      list.innerHTML = '<div class="hint">Нет измерений</div>';
      return;
    }
    list.innerHTML = viewer.measurements.map((ms, i) =>
      '<div class="meas-item"><span>#' + (i + 1) + ' · ' + (ms.mm != null ? ms.mm.toFixed(1) + ' мм' : ms.px.toFixed(1) + ' px') + '</span>' +
      '<button title="Удалить" data-del="' + i + '">✕</button></div>').join('');
    list.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
      viewer.measurements.splice(Number(b.dataset.del), 1);
      buildMeasurementList();
      paintCanvas();
    }));
  }

  function canvasToImage(cx, cy) {
    const d = viewer._draw;
    const slice = currentSlice();
    if (!d || !slice) return null;
    return { x: (cx - d.ox) / d.s, y: (cy - d.oy) / d.s, s: d.s };
  }

  function initImageViewer() {
    bindDropzone($('#dzImage'), $('#fileImage'), (files) => loadImageFiles(files));

    $('#imgPrev').addEventListener('click', () => sliceStep(-1));
    $('#imgNext').addEventListener('click', () => sliceStep(1));
    $('#imgFit').addEventListener('click', () => { viewer.zoom = 1; viewer.panX = 0; viewer.panY = 0; paintCanvas(); updateOverlays(currentSlice()); });
    $('#imgInvert').addEventListener('click', () => { viewer.invert = !viewer.invert; $('#imgInvert').classList.toggle('active', viewer.invert); redrawWithEffects(); });
    $('#imgAutoWin').addEventListener('click', () => {
      const slice = currentSlice();
      if (!slice || !viewer.pixelInfo) return;
      const aw = computeAutoWindow(viewer.pixelInfo);
      viewer.wc = aw.wc; viewer.ww = aw.ww;
      syncWindowInputs(); redrawWithEffects();
    });
    $('#imgRuler').addEventListener('click', () => {
      viewer.ruler = !viewer.ruler;
      $('#imgRuler').classList.toggle('active', viewer.ruler);
      $('#canvasBox').classList.toggle('ruler', viewer.ruler);
    });
    $('#imgClearMeas').addEventListener('click', () => { viewer.measurements = []; buildMeasurementList(); paintCanvas(); });
    $('#imgClear').addEventListener('click', () => {
      viewer.slices = []; viewer.idx = 0; viewer.img = null;
      $('#imgResult').classList.add('hidden');
      $('#dzImage').classList.remove('hidden');
    });

    const applyWin = (which, val) => {
      val = Number(val);
      if (!isFinite(val)) return;
      if (which === 'wc') viewer.wc = val; else viewer.ww = Math.max(1, val);
      syncWindowInputs(); redrawWithEffects();
    };
    $('#wcNum').addEventListener('input', (e) => applyWin('wc', e.target.value));
    $('#wcRange').addEventListener('input', (e) => applyWin('wc', e.target.value));
    $('#wwNum').addEventListener('input', (e) => applyWin('ww', e.target.value));
    $('#wwRange').addEventListener('input', (e) => applyWin('ww', e.target.value));

    const box = $('#canvasBox');
    const canvas = $('#imgCanvas');

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('mousedown', (e) => {
      if (!viewer.slices.length) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      if (viewer.ruler) {
        const ip = canvasToImage(x, y);
        if (!ip) return;
        viewer.drag = { type: 'ruler', x1: ip.x, y1: ip.y, x2: ip.x, y2: ip.y };
        paintCanvas();
        return;
      }
      if (e.button === 1 || e.button === 2 || e.shiftKey) {
        viewer.drag = { type: 'pan', startX: x, startY: y, panX: viewer.panX, panY: viewer.panY };
        box.classList.add('dragging');
      } else {
        viewer.drag = { type: 'wl', startX: x, startY: y, wc: viewer.wc, ww: viewer.ww };
        box.classList.add('dragging');
      }
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      const inCanvas = x >= 0 && y >= 0 && x <= rect.width && y <= rect.height;

      if (viewer.drag) {
        if (viewer.drag.type === 'wl') {
          const dx = x - viewer.drag.startX, dy = y - viewer.drag.startY;
          viewer.ww = Math.max(1, viewer.drag.ww + dx * 2);
          viewer.wc = viewer.drag.wc + dy * 2;
          syncWindowInputs();
          redrawWithEffects();
        } else if (viewer.drag.type === 'pan') {
          viewer.panX = viewer.drag.panX + (x - viewer.drag.startX);
          viewer.panY = viewer.drag.panY + (y - viewer.drag.startY);
          paintCanvas();
        } else if (viewer.drag.type === 'ruler') {
          const ip = canvasToImage(x, y);
          if (ip) { viewer.drag.x2 = ip.x; viewer.drag.y2 = ip.y; }
          paintCanvas();
          drawTempRuler();
          updateValueOverlay(x, y);
        }
        return;
      }
      if (inCanvas && viewer.slices.length) updateValueOverlay(x, y);
    });

    window.addEventListener('mouseup', () => {
      const d = viewer.drag;
      viewer.drag = null;
      box.classList.remove('dragging');
      if (d && d.type === 'ruler') {
        const slice = currentSlice();
        const dx = d.x2 - d.x1, dy = d.y2 - d.y1;
        const px = Math.sqrt(dx * dx + dy * dy);
        if (px < 2) { paintCanvas(); return; }
        let mm = null;
        if (slice && slice.meta.spacing) {
          const sx = slice.meta.spacing[1], sy = slice.meta.spacing[0];
          mm = Math.sqrt(dx * dx * sx * sx + dy * dy * sy * sy);
        }
        viewer.measurements.push({ x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2, px, mm });
        buildMeasurementList();
        paintCanvas();
      }
    });

    function drawTempRuler() {
      // временная линия во время перетаскивания
      const d = viewer.drag;
      if (!d || d.type !== 'ruler') return;
      const ctx = canvas.getContext('2d');
      const dpr = viewer.canvasDpr || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const dd = viewer._draw;
      if (!dd) return;
      ctx.strokeStyle = '#2dd4bf';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(dd.ox + d.x1 * dd.s, dd.oy + d.y1 * dd.s);
      ctx.lineTo(dd.ox + d.x2 * dd.s, dd.oy + d.y2 * dd.s);
      ctx.stroke();
    }

    function updateValueOverlay(x, y) {
      const ip = canvasToImage(x, y);
      const slice = currentSlice();
      if (!ip || !slice || !viewer.pixelInfo) return;
      const ix = Math.floor(ip.x), iy = Math.floor(ip.y);
      const m = slice.meta;
      if (ix < 0 || iy < 0 || ix >= m.cols || iy >= m.rows) { $('#ovTR').textContent = ''; return; }
      const v = viewer.pixelInfo[iy * m.cols + ix];
      const unit = m.slope === 1 && m.intercept === -1024 ? ' HU' : '';
      let coordTxt = 'X ' + ix + ', Y ' + iy;
      if (m.spacing) coordTxt = (ix * m.spacing[1]).toFixed(1) + ' мм, ' + (iy * m.spacing[0]).toFixed(1) + ' мм';
      const pn = getString(slice.ds, '00100010');
      const mod = getString(slice.ds, '00080060') || '';
      const studyDate = formatDate(getString(slice.ds, '00080020'));
      $('#ovTR').textContent = (mod ? mod + ' · ' : '') + (studyDate || '') + '\nЗначение: ' + (isFinite(v) ? Math.round(v) : '—') + unit + '\n' + coordTxt;
      $('#ovTL').textContent = pn + '\nID: ' + (getString(slice.ds, '00100020') || '—');
    }

    canvas.addEventListener('wheel', (e) => {
      if (!viewer.slices.length) return;
      e.preventDefault();
      if (e.ctrlKey) {
        const rect = canvas.getBoundingClientRect();
        const cx = e.clientX - rect.left - rect.width / 2;
        const cy = e.clientY - rect.top - rect.height / 2;
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const newZoom = Math.min(12, Math.max(0.2, viewer.zoom * factor));
        const k = newZoom / viewer.zoom;
        viewer.panX = (viewer.panX - cx) * k + cx;
        viewer.panY = (viewer.panY - cy) * k + cy;
        viewer.zoom = newZoom;
        paintCanvas();
        updateOverlays(currentSlice());
      } else {
        sliceStep(e.deltaY > 0 ? 1 : -1);
      }
    }, { passive: false });

    window.addEventListener('resize', debounce(() => {
      if (viewer.slices.length) { setupViewer(); paintCanvas(); }
    }, 120));

    document.addEventListener('keydown', (e) => {
      const active = document.querySelector('.panel.active');
      if (!active || active.id !== 'tab-image') return;
      if (e.target && /input|textarea|select/i.test(e.target.tagName)) return;
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); sliceStep(-1); }
      else if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); sliceStep(1); }
      else if (e.key === 'f' || e.key === 'F' || e.key === 'а' || e.key === 'А') { viewer.zoom = 1; viewer.panX = 0; viewer.panY = 0; paintCanvas(); updateOverlays(currentSlice()); }
      else if (e.key === 'i' || e.key === 'I' || e.key === 'ш' || e.key === 'Ш') { viewer.invert = !viewer.invert; $('#imgInvert').classList.toggle('active', viewer.invert); redrawWithEffects(); }
      else if (e.key === 'r' || e.key === 'R' || e.key === 'к' || e.key === 'К') { viewer.ruler = !viewer.ruler; $('#imgRuler').classList.toggle('active', viewer.ruler); $('#canvasBox').classList.toggle('ruler', viewer.ruler); }
    });
  }

  function redrawWithEffects() {
    const slice = currentSlice();
    if (!slice || !viewer.pixelInfo) return;
    viewer.img = buildImageData(slice, viewer.pixelInfo);
    paintCanvas();
    updateOverlays(slice);
  }

  // ================== ВКЛАДКА «СПРАВОЧНИК» ==================
  let lookupRendered = false;

  function renderLookup() {
    const q = ($('#lookupSearch').value || '').trim().toLowerCase();
    const tags = Object.keys(DICT).sort();
    const matches = [];
    for (const tag of tags) {
      const d = DICT[tag];
      const ru = DICT_RU[tag] || '';
      // без запроса показываем только теги с русскими названиями — они полезнее, чем группа 0000
      if (!q) { if (ru) matches.push({ tag, d, ru }); continue; }
      const qq = q.replace(/[(),\s]/g, '');
      const hay = (tag + ' ' + tagLabel(tag) + ' ' + (d[2] || '') + ' ' + (d[4] || '') + ' ' + ru).toLowerCase();
      const hayClean = hay.replace(/[(),\s]/g, '');
      if (hay.includes(q) || (qq.length >= 4 && hayClean.includes(qq))) matches.push({ tag, d, ru });
    }
    const limit = 300;
    const shown = matches.slice(0, limit);
    $('#lookupMeta').textContent = q
      ? 'Найдено: ' + matches.length + ' из ' + tags.length + ' тегов' + (matches.length > limit ? ' · показаны первые ' + limit : '')
      : 'Основные теги с русскими названиями: ' + matches.length + ' из ' + tags.length + ' · введите запрос для поиска по всему словарю';
    $('#lookupBody').innerHTML = shown.length ? shown.map(({ tag, d, ru }) => {
      const retired = d[3] === 'R';
      return '<tr class="lk-row" data-tag="' + tag + '">' +
        '<td>' + esc(tagLabel(tag)) + '</td>' +
        '<td class="vr-cell">' + esc(d[0]) + '</td>' +
        '<td class="vr-cell">' + esc(d[1]) + '</td>' +
        '<td class="name-cell">' + esc(ru || '—') + (retired ? ' <span class="pill gray">устар.</span>' : '') + '</td>' +
        '<td class="name-cell"><span class="kw" style="display:inline">' + esc(d[4] || '') + '</span></td>' +
        '<td class="name-cell">' + esc(d[2] || '') + '</td></tr>';
    }).join('') : '<tr><td colspan="6" style="padding:22px;text-align:center;color:var(--muted)">Ничего не найдено</td></tr>';
  }

  function initLookup() {
    $('#lookupSearch').addEventListener('input', debounce(renderLookup, 100));
    $('#lookupBody').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-tag]');
      if (tr) copyText(tagLabel(tr.dataset.tag.toUpperCase()));
    });
    // при первом открытии вкладки
    $$('.tab').forEach((t) => t.addEventListener('click', () => {
      if (t.dataset.tab === 'lookup' && !lookupRendered) { lookupRendered = true; renderLookup(); }
    }));
  }

  // ---------- Старт ----------
  document.addEventListener('DOMContentLoaded', () => {
    initChrome();
    initTags();
    initCompare();
    initImageViewer();
    initLookup();
  });
})();
