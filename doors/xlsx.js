// Minimal .xlsx reader/writer — plain Node.js, no dependencies (uses built-in zlib).
// Reader: first sheet (or named sheet) -> array of rows (arrays of string|number|null).
// Writer: multiple sheets, a fixed palette of cell styles, column widths, freeze pane, autofilter.
import zlib from 'node:zlib';
import fs from 'node:fs';

// ---------- ZIP ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function unzip(buf) {
  // Locate End Of Central Directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid .xlsx (zip) file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt zip central directory');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(start, start + compSize);
    files[name] = { method, data };
    p += 46 + nameLen + extraLen + commentLen;
  }
  return {
    names: Object.keys(files),
    read(name) {
      const f = files[name] || files[name.replace(/^\//, '')];
      if (!f) return null;
      if (f.method === 0) return f.data.toString('utf8');
      if (f.method === 8) return zlib.inflateRawSync(f.data).toString('utf8');
      throw new Error('Unsupported zip compression method ' + f.method);
    },
  };
}

function zip(entries) {
  // entries: [{name, data: string|Buffer}]
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    const comp = zlib.deflateRawSync(raw, { level: 6 });
    const nameBuf = Buffer.from(e.name, 'utf8');
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

// ---------- XML helpers ----------
function decodeXml(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (m, e) => {
    if (e === 'lt') return '<'; if (e === 'gt') return '>'; if (e === 'amp') return '&';
    if (e === 'quot') return '"'; if (e === 'apos') return "'";
    if (e[1] === 'x') return String.fromCodePoint(parseInt(e.slice(2), 16));
    return String.fromCodePoint(parseInt(e.slice(1), 10));
  }).replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}
function escapeXml(s) {
  return String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function attr(tag, name) {
  const m = tag.match(new RegExp('\\s' + name + '="([^"]*)"'));
  return m ? decodeXml(m[1]) : null;
}
function textOf(xml) {
  // concatenate all <t> runs (handles rich text)
  let out = '';
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g;
  let m;
  while ((m = re.exec(xml))) out += m[1] ? decodeXml(m[1]) : '';
  return out;
}
function colToIndex(letters) {
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return n - 1;
}
function indexToCol(i) {
  let s = '';
  i += 1;
  while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); }
  return s;
}

// ---------- READ ----------
function readXlsx(file, opts = {}) {
  const buf = Buffer.isBuffer(file) ? file : fs.readFileSync(file);
  const z = unzip(buf);
  const wb = z.read('xl/workbook.xml');
  if (!wb) throw new Error('xl/workbook.xml missing');
  const rels = z.read('xl/_rels/workbook.xml.rels') || '';
  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*\/?>/g)) {
    sheets.push({ name: attr(m[0], 'name'), rid: attr(m[0], 'r:id') });
  }
  const relMap = {};
  for (const m of rels.matchAll(/<Relationship\b[^>]*\/?>/g)) relMap[attr(m[0], 'Id')] = attr(m[0], 'Target');
  let sheet = sheets[0];
  if (opts.sheet != null) {
    sheet = typeof opts.sheet === 'number' ? sheets[opts.sheet] : sheets.find(s => s.name === opts.sheet);
    if (!sheet) throw new Error(`Sheet "${opts.sheet}" not found. Sheets: ${sheets.map(s => s.name).join(', ')}`);
  }
  let target = relMap[sheet.rid] || 'worksheets/sheet1.xml';
  target = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
  const sheetXml = z.read(target);
  if (!sheetXml) throw new Error('Sheet XML not found: ' + target);

  const shared = [];
  const ss = z.read('xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(m[1] ? textOf(m[1]) : '');

  const rows = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let rm, autoRow = 0;
  while ((rm = rowRe.exec(sheetXml))) {
    const rAttr = attr(' ' + (rm[1] || rm[3] || ''), 'r');
    const rIdx = rAttr ? parseInt(rAttr, 10) - 1 : autoRow;
    autoRow = rIdx + 1;
    const row = [];
    const body = rm[2] || '';
    let cm, autoCol = 0;
    cellRe.lastIndex = 0;
    while ((cm = cellRe.exec(body))) {
      const a = ' ' + cm[1];
      const ref = attr(a, 'r');
      const cIdx = ref ? colToIndex(ref.replace(/\d+/g, '')) : autoCol;
      autoCol = cIdx + 1;
      const t = attr(a, 't');
      const inner = cm[2] || '';
      let v = null;
      const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
      if (t === 's') v = vm ? shared[parseInt(vm[1], 10)] : null;
      else if (t === 'inlineStr') v = textOf(inner);
      else if (t === 'str' || t === 'e') v = vm ? decodeXml(vm[1]) : null;
      else if (t === 'b') v = vm ? (vm[1] === '1' ? 'TRUE' : 'FALSE') : null;
      else if (vm) { const n = Number(vm[1]); v = Number.isFinite(n) ? n : decodeXml(vm[1]); }
      if (v !== null && v !== '') row[cIdx] = v;
    }
    rows[rIdx] = row;
  }
  for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
  // Ενωμένα κελιά (merged) στις πρώτες γραμμές: η τιμή υπάρχει μόνο στο πάνω-αριστερό κελί.
  // Τη «γεμίζουμε» σε όλο το εύρος, ώστε οι επικεφαλίδες ομάδων (π.χ. STRUCTURAL OPENING) να φτάνουν σε κάθε υπο-στήλη.
  for (const m of sheetXml.matchAll(/<mergeCell\b[^>]*ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
    const c1 = colToIndex(m[1]), r1 = +m[2] - 1, c2 = colToIndex(m[3]), r2 = +m[4] - 1;
    if (r1 > 30) continue;
    const v = (rows[r1] || [])[c1];
    if (v == null || v === '') continue;
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
      if (!rows[r]) rows[r] = [];
      if (rows[r][c] == null || rows[r][c] === '') rows[r][c] = v;
    }
  }
  return { sheetName: sheet.name, sheetNames: sheets.map(s => s.name), rows };
}

// CSV / TSV reader (Revit schedule exports are often .txt tab-delimited)
function readDelimited(file) {
  let text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0];
  const delim = first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',');
  const rows = [];
  let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"' && cur === '') q = true;
    else if (ch === delim) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return { sheetName: 'csv', sheetNames: ['csv'], rows: rows.map(r => r.map(c => (c === '' ? undefined : c))) };
}

function readTable(file, opts) {
  return /\.(csv|txt|tsv)$/i.test(file) ? readDelimited(file) : readXlsx(file, opts);
}

// ---------- WRITE ----------
// Style palette (index = cellXfs index)
const STYLES = {
  normal: 0, header: 1, changed: 2, added: 3, removed: 4, bold: 5, title: 6,
  ok: 7, warn: 8, bad: 9, info: 10, wrap: 11, critical: 12, muted: 13,
};
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="5">
<font><sz val="10"/><name val="Calibri"/></font>
<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
<font><b/><sz val="10"/><name val="Calibri"/></font>
<font><b/><sz val="14"/><name val="Calibri"/></font>
<font><sz val="10"/><color rgb="FF808080"/><name val="Calibri"/></font>
</fonts>
<fills count="10">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF1F3A4D"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFE066"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFB7E4C7"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF4B6B6"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFD8F0DF"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFF1C2"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF9D3D3"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFDCE8F5"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFBFBFBF"/></left><right style="thin"><color rgb="FFBFBFBF"/></right><top style="thin"><color rgb="FFBFBFBF"/></top><bottom style="thin"><color rgb="FFBFBFBF"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="14">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="6" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="7" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="8" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="9" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
<xf numFmtId="0" fontId="2" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function cellXml(ref, cell) {
  if (cell == null) return '';
  let v = cell, s = 0;
  if (typeof cell === 'object') { v = cell.v; s = STYLES[cell.s] || 0; }
  const sAttr = s ? ` s="${s}"` : '';
  if (v == null || v === '') return s ? `<c r="${ref}"${sAttr}/>` : '';
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${sAttr}><v>${v}</v></c>`;
  const str = String(v);
  const sp = /^\s|\s$/.test(str) ? ' xml:space="preserve"' : '';
  return `<c r="${ref}"${sAttr} t="inlineStr"><is><t${sp}>${escapeXml(str)}</t></is></c>`;
}

function sheetXml(sh) {
  const rows = sh.rows || [];
  const maxCols = rows.reduce((m, r) => Math.max(m, r ? r.length : 0), 1);
  const parts = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'];
  parts.push(`<dimension ref="A1:${indexToCol(maxCols - 1)}${Math.max(rows.length, 1)}"/>`);
  if (sh.freeze) {
    const { row = 0, col = 0 } = sh.freeze;
    const tl = indexToCol(col) + (row + 1);
    const pane = row && col ? 'bottomRight' : row ? 'bottomLeft' : 'topRight';
    parts.push(`<sheetViews><sheetView workbookViewId="0"${sh.tabSelected ? ' tabSelected="1"' : ''}><pane${col ? ` xSplit="${col}"` : ''}${row ? ` ySplit="${row}"` : ''} topLeftCell="${tl}" activePane="${pane}" state="frozen"/><selection pane="${pane}" activeCell="${tl}" sqref="${tl}"/></sheetView></sheetViews>`);
  } else {
    parts.push(`<sheetViews><sheetView workbookViewId="0"${sh.tabSelected ? ' tabSelected="1"' : ''}/></sheetViews>`);
  }
  parts.push('<sheetFormatPr defaultRowHeight="15"/>');
  if (sh.colWidths && sh.colWidths.length) {
    parts.push('<cols>' + sh.colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w || 12}" customWidth="1"/>`).join('') + '</cols>');
  }
  parts.push('<sheetData>');
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] || [];
    let cells = '';
    for (let c = 0; c < row.length; c++) cells += cellXml(indexToCol(c) + (r + 1), row[c]);
    parts.push(`<row r="${r + 1}">${cells}</row>`);
  }
  parts.push('</sheetData>');
  if (sh.autoFilter && rows.length) {
    const hr = (sh.autoFilter.row || 0) + 1;
    const hdrLen = (rows[hr - 1] || []).length || maxCols;
    parts.push(`<autoFilter ref="A${hr}:${indexToCol(hdrLen - 1)}${rows.length}"/>`);
  }
  if (sh.merges && sh.merges.length) {
    parts.push(`<mergeCells count="${sh.merges.length}">` + sh.merges.map(m => `<mergeCell ref="${m}"/>`).join('') + '</mergeCells>');
  }
  parts.push('</worksheet>');
  return parts.join('');
}

function safeSheetName(n, used) {
  let s = String(n).replace(/[\\\/\?\*\[\]:]/g, ' ').slice(0, 31) || 'Sheet';
  let base = s, i = 2;
  while (used.has(s.toLowerCase())) s = base.slice(0, 28) + ' ' + i++;
  used.add(s.toLowerCase());
  return s;
}

function writeXlsx(file, sheets) {
  const used = new Set();
  const names = sheets.map(s => safeSheetName(s.name, used));
  const definedNames = [];
  sheets.forEach((sh, i) => {
    if (sh.autoFilter && sh.rows && sh.rows.length) {
      const hr = (sh.autoFilter.row || 0) + 1;
      const len = (sh.rows[hr - 1] || []).length || 1;
      definedNames.push(`<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${names[i].replace(/'/g, "''")}'!$A$${hr}:$${indexToCol(len - 1)}$${sh.rows.length}</definedName>`);
    }
  });
  const entries = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>` },
    { name: 'docProps/app.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Ergon</Application></Properties>` },
    { name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>Ergon</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created></cp:coreProperties>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="${Math.max(0, sheets.findIndex(s => s.tabSelected))}"/></bookViews><sheets>${names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${definedNames.length ? '<definedNames>' + definedNames.join('') + '</definedNames>' : ''}</workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: STYLES_XML },
    ...sheets.map((sh, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(sh) })),
  ];
  const buf = zip(entries);
  if (file) fs.writeFileSync(file, buf);
  return buf;
}

export { readXlsx, readDelimited, readTable, writeXlsx, indexToCol, colToIndex, STYLES };
