/* Planner sheets: month and six-month PDF (jsPDF) and Word (.docx). Shared by planner.html and the app. */

/* ---------- Sheets: one model, drawn as PDF or written as Word ---------- */

var BRAND = {
  teal: '#0b8a84', maroon: '#8c1d2f', navy: '#1d2740', gold: '#f5b82e', goldSoft: '#ffe7a3',
  soft: '#eef0f5', softer: '#f7f8fa', line: '#b9bfca', gridLine: '#6f7786', muted: '#667085'
};
var CREDIT = 'Planner by Ateeb';

function themeColor(filter) { return filter === 'superior' ? BRAND.teal : filter === 'law' ? BRAND.maroon : BRAND.navy; }
function rgb(hex) { return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]; }

function plannerLabel(filter) {
  if (filter === 'both') return 'Master planner: ' + COLLEGES.both.print;
  return COLLEGES[filter].print + ' planner';
}
function bandLines(filter, kind) {
  if (filter === 'both') return [kind === 'dash' || kind === 'desk' ? 'Both colleges' : 'Master planner', COLLEGES.both.print];
  return [COLLEGES[filter].print, kind === 'six' ? 'Six-month planner' : kind === 'dash' ? 'What needs doing' : kind === 'desk' ? 'Posts to make' : 'Monthly planner'];
}

/* opts: {filter, cats, blank, withBirthdays, fixedSix} */
function monthModel(y, m, state, opts) {
  var weeks = monthWeeks(y, m, !!opts.fixedSix).map(function (week) {
    return week.map(function (c) {
      var items = [];
      if (c.inMonth && !opts.blank) {
        items = itemsOn(c.date, state, opts.filter, opts.cats).filter(function (it) {
          return opts.withBirthdays !== false || it.kind !== 'birthday';
        }).map(function (it) {
          return { text: printTitle(it, opts.filter), major: it.size === 'major', birthday: it.kind === 'birthday', color: CATEGORIES[it.cat].color };
        });
      }
      return { d: c.d, inMonth: c.inMonth, items: items };
    });
  });
  return {
    y: y, m: m, name: MONTH_NAMES[m - 1], title: MONTH_NAMES[m - 1] + ' ' + y,
    weeks: weeks,
    notes: opts.blank ? [] : notesFor(y, m, state, opts.filter).map(function (n) { return n.text; })
  };
}

function sixRangeLabel(y, m) {
  var end = addMonths(y, m, 5);
  return MONTH_NAMES[m - 1] + ' ' + y + ' to ' + MONTH_NAMES[end.m - 1] + ' ' + end.y;
}

/* ================= PDF ================= */

/* Wrap on spaces; very long words may break after a hyphen, never mid-word. */
function wrapText(doc, text, width) {
  var words = [];
  text.split(' ').forEach(function (w) {
    if (doc.getTextWidth(w) > width && w.indexOf('-') > 0) {
      var bits = w.split('-');
      bits.forEach(function (b, i) { words.push({ t: b + (i < bits.length - 1 ? '-' : ''), glue: i > 0 }); });
    } else words.push({ t: w, glue: false });
  });
  var lines = [], cur = '';
  words.forEach(function (w) {
    var trial = cur ? cur + (w.glue ? '' : ' ') + w.t : w.t;
    if (cur && doc.getTextWidth(trial) > width) { lines.push(cur); cur = w.t; }
    else cur = trial;
  });
  if (cur) lines.push(cur);
  return lines;
}
function fill(doc, hex) { var c = rgb(hex); doc.setFillColor(c[0], c[1], c[2]); }
function ink(doc, hex) { var c = rgb(hex); doc.setTextColor(c[0], c[1], c[2]); }
function stroke(doc, hex) { var c = rgb(hex); doc.setDrawColor(c[0], c[1], c[2]); }

/* Coloured band across the top: title in the centre, planner name under it. */
function pdfBand(doc, x, y, w, h, filter, title, titleSize, label) {
  if (filter === 'both') {
    /* navy in the middle so the seam never cuts through the title; teal and maroon at the two ends */
    var side = w * 0.16, slant = h * 0.55, a = x + side, b = x + w - side;
    fill(doc, BRAND.navy); doc.rect(x, y, w, h, 'F');
    fill(doc, BRAND.teal); doc.rect(x, y, side, h, 'F'); doc.triangle(a, y, a + slant, y, a, y + h, 'F');
    fill(doc, BRAND.maroon); doc.rect(b, y, side, h, 'F'); doc.triangle(b, y, b, y + h, b - slant, y + h, 'F');
  } else {
    fill(doc, themeColor(filter)); doc.rect(x, y, w, h, 'F');
  }
  fill(doc, BRAND.gold); doc.rect(x, y + h, w, 1.1, 'F');
  ink(doc, '#ffffff');
  var labelSize = titleSize > 20 ? 9.5 : 8.5, titleH = titleSize * 0.3528 * 0.72, labelH = labelSize * 0.3528 * 0.72, gap = titleSize > 20 ? 2.6 : 2;
  var topPad = (h - titleH - gap - labelH) / 2;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(titleSize);
  doc.text(title, x + w / 2, y + topPad + titleH, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(labelSize);
  doc.text(label, x + w / 2, y + topPad + titleH + gap + labelH, { align: 'center' });
  ink(doc, '#000000');
}
function pdfCredit(doc, W, H, mg) {
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); ink(doc, BRAND.muted);
  doc.text(CREDIT, W - mg, H - 6.2, { align: 'right' });
  ink(doc, '#000000');
}

function pdfMonth(JsPdf, state, y, m, opts) {
  var doc = new JsPdf({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  var model = monthModel(y, m, state, opts);
  var W = 297, H = 210, mg = 10, theme = themeColor(opts.filter);
  pdfBand(doc, mg, 8, W - 2 * mg, 20, opts.filter, model.title, 28, plannerLabel(opts.filter));

  var noteLines = [];
  if (model.notes.length) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
    noteLines = wrapText(doc, 'To confirm this month:  ' + model.notes.join('   |   '), W - 2 * mg - 38).slice(0, 3);
  }
  var footer = 6.5 + Math.max(0, noteLines.length - 1) * 4;
  var top = 32, headH = 7.6, gridW = W - 2 * mg, colW = gridW / 7;
  var rows = model.weeks.length, rowH = (H - 5 - footer - top - headH) / rows;

  /* weekday header */
  fill(doc, BRAND.soft); doc.rect(mg, top, gridW, headH, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5); ink(doc, theme);
  for (var c = 0; c < 7; c++) doc.text(DAY_NAMES[c], mg + c * colW + colW / 2, top + 5.3, { align: 'center' });
  ink(doc, '#000000');

  var lineH = 3.5, fs = 8.3;
  model.weeks.forEach(function (week, r) {
    week.forEach(function (cell, ci) {
      var x = mg + ci * colW, yy = top + headH + r * rowH;
      if (!cell.inMonth) { fill(doc, BRAND.softer); doc.rect(x, yy, colW, rowH, 'F'); }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(13.5);
      ink(doc, cell.inMonth ? '#111111' : '#b3b8c2');
      doc.text(String(cell.d), x + 1.9, yy + 5.8);
      ink(doc, '#000000');
      if (!cell.items.length) return;
      var maxLines = Math.floor((rowH - 9.6) / lineH), used = 0, ty = yy + 10.8, tw = colW - 6.2;
      doc.setFontSize(fs);
      for (var i = 0; i < cell.items.length; i++) {
        var it = cell.items[i];
        doc.setFont('helvetica', it.major ? 'bold' : 'normal');
        var lines = wrapText(doc, it.text, tw);
        var remaining = cell.items.length - i;
        var room = maxLines - used - (remaining > 1 ? 1 : 0);
        if (lines.length > room) {
          if (room >= 1 && remaining === 1) { lines = lines.slice(0, room); }
          else {
            doc.setFont('helvetica', 'italic'); ink(doc, BRAND.muted);
            doc.text('and ' + remaining + ' more', x + 4.5, ty + used * lineH);
            ink(doc, '#000000');
            break;
          }
        }
        if (it.major) {
          fill(doc, BRAND.goldSoft);
          doc.roundedRect(x + 1.1, ty + used * lineH - 2.7, colW - 2.2, lines.length * lineH + 0.4, 0.8, 0.8, 'F');
        }
        fill(doc, it.color); doc.rect(x + 1.9, ty + used * lineH - 2.0, 1.55, 1.55, 'F');
        ink(doc, it.birthday ? '#555b66' : '#111111');
        lines.forEach(function (ln, k) { doc.text(ln, x + 4.5, ty + (used + k) * lineH); });
        ink(doc, '#000000');
        used += lines.length;
        if (used >= maxLines) break;
      }
    });
  });

  /* grid lines */
  stroke(doc, BRAND.gridLine); doc.setLineWidth(0.45);
  for (c = 1; c < 7; c++) doc.line(mg + c * colW, top, mg + c * colW, top + headH + rows * rowH);
  for (var r2 = 0; r2 < rows; r2++) doc.line(mg, top + headH + r2 * rowH, mg + gridW, top + headH + r2 * rowH);
  stroke(doc, theme); doc.setLineWidth(0.9);
  doc.rect(mg, top, gridW, headH + rows * rowH);

  if (noteLines.length) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); ink(doc, '#222222');
    doc.text(noteLines, mg, H - 6.2 - (noteLines.length - 1) * 4, { lineHeightFactor: 1.26 });
  }
  pdfCredit(doc, W, H, mg);
  return doc;
}

function pdfSix(JsPdf, state, y, m, opts) {
  var doc = new JsPdf({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  var W = 210, H = 297, mg = 10, gap = 7, theme = themeColor(opts.filter);
  pdfBand(doc, mg, 8, W - 2 * mg, 16, opts.filter, sixRangeLabel(y, m), 16, plannerLabel(opts.filter));

  var top = 29, blockW = (W - 2 * mg - gap) / 2, blockH = (H - top - 12 - 2 * 4) / 3;
  var o = { filter: opts.filter, cats: opts.cats, blank: opts.blank, withBirthdays: false, fixedSix: true };
  for (var i = 0; i < 6; i++) {
    var ym = addMonths(y, m, i), model = monthModel(ym.y, ym.m, state, o);
    var bx = mg + (i % 2) * (blockW + gap), by = top + Math.floor(i / 2) * (blockH + 4);
    var titleH = 6.5, headH = 4.2, noteH = 4.2;
    var colW = blockW / 7, rowH = (blockH - titleH - headH - noteH) / 6;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5); ink(doc, theme);
    doc.text(model.name + ' ' + model.y, bx + blockW / 2, by + 4.7, { align: 'center' });
    var gy = by + titleH + headH;
    fill(doc, BRAND.soft); doc.rect(bx, by + titleH, blockW, headH, 'F');
    doc.setFontSize(7);
    for (var c = 0; c < 7; c++) doc.text(DAY_SHORT[c], bx + c * colW + 1.1, by + titleH + 3.1);
    ink(doc, '#000000');
    model.weeks.forEach(function (week, r) {
      week.forEach(function (cell, ci) {
        var x = bx + ci * colW, yy = gy + r * rowH;
        if (!cell.inMonth) { fill(doc, BRAND.softer); doc.rect(x, yy, colW, rowH, 'F'); }
        var it = cell.items[0], more = cell.items.length - 1;
        if (it && it.major) { fill(doc, BRAND.goldSoft); doc.rect(x, yy, colW, rowH, 'F'); }
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8.3);
        ink(doc, cell.inMonth ? '#111111' : '#b9bec8');
        doc.text(String(cell.d), x + 1.1, yy + 3.4);
        ink(doc, '#000000');
        if (!it) return;
        doc.setFontSize(5.5); doc.setFont('helvetica', it.major ? 'bold' : 'normal');
        var maxL = Math.max(1, Math.floor((rowH - 4.4) / 2.05) - (more ? 1 : 0));
        var lines = wrapText(doc, it.text, colW - 1.6);
        if (lines.length > maxL) { lines = lines.slice(0, maxL); lines[maxL - 1] = lines[maxL - 1].replace(/.{2}$/, '') + '...'; }
        ink(doc, it.major ? '#111111' : it.color);
        lines.forEach(function (ln, k) { doc.text(ln, x + 0.9, yy + 5.7 + k * 2.05); });
        if (more) {
          doc.setFont('helvetica', 'italic'); ink(doc, BRAND.muted);
          doc.text('and ' + more + ' more', x + 0.9, yy + 5.7 + lines.length * 2.05);
        }
        ink(doc, '#000000');
      });
    });
    stroke(doc, BRAND.gridLine); doc.setLineWidth(0.3);
    for (c = 1; c < 7; c++) doc.line(bx + c * colW, gy, bx + c * colW, gy + 6 * rowH);
    for (var r3 = 0; r3 < 6; r3++) doc.line(bx, gy + r3 * rowH, bx + blockW, gy + r3 * rowH);
    stroke(doc, theme); doc.setLineWidth(0.6);
    doc.rect(bx, by + titleH, blockW, headH + 6 * rowH);
    if (model.notes.length) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(6.2); ink(doc, '#333333');
      var nl = doc.splitTextToSize('To confirm: ' + model.notes.join(' | '), blockW);
      doc.text(nl.length > 1 ? nl[0].replace(/.{3}$/, '') + '...' : nl[0], bx, gy + 6 * rowH + 3);
      ink(doc, '#000000');
    }
  }
  pdfCredit(doc, W, H, mg);
  return doc;
}

/* ================= Word (.docx) ================= */

function xmlEsc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function hx(c) { return c.replace('#', '').toUpperCase(); }

function wRun(text, o) {
  o = o || {};
  var rpr = '<w:rFonts w:ascii="' + (o.font || 'Arial') + '" w:hAnsi="' + (o.font || 'Arial') + '" w:cs="Arial"/>' +
    (o.bold ? '<w:b/>' : '') + (o.italic ? '<w:i/>' : '') +
    (o.color ? '<w:color w:val="' + hx(o.color) + '"/>' : '') +
    '<w:sz w:val="' + (o.size || 16) + '"/><w:szCs w:val="' + (o.size || 16) + '"/>' +
    (o.shade ? '<w:shd w:val="clear" w:color="auto" w:fill="' + hx(o.shade) + '"/>' : '');
  return '<w:r><w:rPr>' + rpr + '</w:rPr><w:t xml:space="preserve">' + xmlEsc(text) + '</w:t></w:r>';
}
function wPara(runs, o) {
  o = o || {};
  return '<w:p><w:pPr>' + (o.keep ? '<w:keepNext/>' : '') + '<w:spacing w:before="' + (o.before || 0) + '" w:after="' + (o.after || 0) + '"' +
    (o.line ? ' w:line="' + o.line + '" w:lineRule="exact"' : '') + '/>' +
    (o.align ? '<w:jc w:val="' + o.align + '"/>' : '') + '</w:pPr>' + runs + '</w:p>';
}
function wBorders(sz, color, outerSz, outerColor) {
  var b = '';
  ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].forEach(function (k) {
    var inside = k.indexOf('inside') === 0, z = inside || !outerSz ? sz : outerSz, c = inside || !outerColor ? color : outerColor;
    b += '<w:' + k + ' w:val="' + (z ? 'single' : 'nil') + '" w:sz="' + z + '" w:space="0" w:color="' + hx(c || '#000000') + '"/>';
  });
  return '<w:tblBorders>' + b + '</w:tblBorders>';
}
function wTable(colWidths, rowsXml, o) {
  o = o || {};
  var total = colWidths.reduce(function (a, b) { return a + b; }, 0);
  return '<w:tbl><w:tblPr><w:tblW w:w="' + total + '" w:type="dxa"/>' +
    wBorders(o.border === undefined ? 8 : o.border, o.color, o.outer, o.outerColor) +
    '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="' + (o.pad === undefined ? 30 : o.pad) + '" w:type="dxa"/><w:left w:w="' + (o.padX || 60) + '" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="' + (o.padX || 60) + '" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid>' + colWidths.map(function (w) { return '<w:gridCol w:w="' + w + '"/>'; }).join('') + '</w:tblGrid>' + rowsXml + '</w:tbl>';
}
function wRow(cellsXml, height, exact) {
  return '<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="' + height + '" w:hRule="' + (exact ? 'exact' : 'atLeast') + '"/></w:trPr>' + cellsXml + '</w:tr>';
}
function wCell(width, content, o) {
  o = o || {};
  return '<w:tc><w:tcPr><w:tcW w:w="' + width + '" w:type="dxa"/>' +
    (o.shade ? '<w:shd w:val="clear" w:color="auto" w:fill="' + hx(o.shade) + '"/>' : '') +
    (o.vAlign ? '<w:vAlign w:val="' + o.vAlign + '"/>' : '') + '</w:tcPr>' + content + '</w:tc>';
}

/* Coloured band: one shaded cell, title in the centre, planner name under it. */
function wBand(totalW, filter, title, titleSize, label, height) {
  var cell = wCell(totalW, wPara(wRun(title, { size: titleSize, bold: true, color: '#ffffff' }), { align: 'center' }) +
    wPara(wRun(label, { size: titleSize > 40 ? 19 : 17, color: '#ffffff' }), { align: 'center' }), { shade: themeColor(filter), vAlign: 'center' });
  return wTable([totalW], wRow(cell, height, true), { border: 0, pad: 0, padX: 200 });
}

/* Fit items into a cell by rough line counting. */
function fitItems(items, maxLines, charsPerLine) {
  var out = [], used = 0;
  for (var i = 0; i < items.length; i++) {
    var need = Math.max(1, Math.ceil(items[i].text.length / charsPerLine));
    var remaining = items.length - i;
    if (used + need + (remaining > 1 ? 1 : 0) > maxLines) {
      if (remaining === 1 && used < maxLines) { out.push(items[i]); }
      else out.push({ text: 'and ' + remaining + ' more', more: true });
      break;
    }
    out.push(items[i]); used += need;
  }
  return out;
}

function docxMonthBody(state, y, m, opts) {
  var model = monthModel(y, m, state, opts), theme = themeColor(opts.filter);
  var colW = 2243, cols = [colW, colW, colW, colW, colW, colW, colW];
  var body = wBand(colW * 7, opts.filter, model.title, 56, plannerLabel(opts.filter), 1060);
  body += wPara('', { line: 100 });
  var head = wRow(DAY_NAMES.map(function (d) {
    return wCell(colW, wPara(wRun(d, { size: 21, bold: true, color: theme }), { align: 'center' }), { vAlign: 'center', shade: BRAND.soft });
  }).join(''), 400, true);
  var noteH = model.notes.length ? 580 : 0;
  var rowH = Math.floor((10772 - 1060 - 100 - 400 - noteH - 380 - 120) / model.weeks.length);
  var maxLines = Math.floor((rowH - 360) / 186);
  var rows = model.weeks.map(function (week) {
    return wRow(week.map(function (cell) {
      var c = wPara(wRun(String(cell.d), { size: 27, bold: true, color: cell.inMonth ? '#111111' : '#B3B8C2' }), {});
      fitItems(cell.items, maxLines, 29).forEach(function (it) {
        var runs = it.more ? '' : wRun('\u25A0 ', { size: 12, color: it.color });
        runs += wRun(it.text, { size: 15, bold: it.major, shade: it.major ? BRAND.goldSoft : null, italic: it.more, color: (it.birthday || it.more) ? '#555B66' : '#111111' });
        c += wPara(runs, { line: 186 });
      });
      return wCell(colW, c, { shade: cell.inMonth ? null : BRAND.softer });
    }).join(''), rowH, true);
  }).join('');
  body += wTable(cols, head + rows, { border: 12, color: BRAND.gridLine, outer: 18, outerColor: theme });
  if (model.notes.length) {
    body += wPara(wRun('To confirm this month:  ' + model.notes.join('   |   '), { size: 18 }), { before: 80 });
  }
  body += wPara(wRun(CREDIT, { size: 18, bold: true, color: BRAND.muted }), { align: 'right', before: 60 });
  return body;
}

function docxSixBody(state, y, m, opts) {
  var theme = themeColor(opts.filter);
  var o = { filter: opts.filter, cats: opts.cats, blank: opts.blank, withBirthdays: false, fixedSix: true };
  var inner = 730, innerCols = [inner, inner, inner, inner, inner, inner, inner], outerW = 5386;
  var body = wBand(outerW * 2, opts.filter, sixRangeLabel(y, m), 32, plannerLabel(opts.filter), 760);
  body += wPara('', { line: 120 });
  var outerRows = '';
  for (var r = 0; r < 3; r++) {
    var cells = '';
    for (var k = 0; k < 2; k++) {
      var ym = addMonths(y, m, r * 2 + k), model = monthModel(ym.y, ym.m, state, o);
      var c = wPara(wRun(model.name + ' ' + model.y, { size: 24, bold: true, color: theme }), { align: 'center', after: 40, keep: true });
      var head = wRow(DAY_SHORT.map(function (d) { return wCell(inner, wPara(wRun(d, { size: 14, bold: true, color: theme }), {}), { shade: BRAND.soft }); }).join(''), 220, true);
      var rows = model.weeks.map(function (week) {
        return wRow(week.map(function (cell) {
          var x = wPara(wRun(String(cell.d), { size: 16, bold: true, color: cell.inMonth ? '#111111' : '#B9BEC8' }), { line: 180 });
          var it = cell.items[0], more = cell.items.length - 1;
          if (it) {
            var txt = it.text, cap = more ? 22 : 34;
            if (txt.length > cap) txt = txt.slice(0, cap - 3) + '...';
            x += wPara(wRun(txt, { size: 11, bold: it.major, color: it.major ? '#111111' : it.color }), { line: 122 });
            if (more) x += wPara(wRun('and ' + more + ' more', { size: 11, italic: true, color: BRAND.muted }), { line: 122 });
          }
          return wCell(inner, x, { shade: !cell.inMonth ? BRAND.softer : (it && it.major ? BRAND.goldSoft : null) });
        }).join(''), 660, true);
      }).join('');
      c += wTable(innerCols, head + rows, { border: 8, color: BRAND.gridLine, outer: 12, outerColor: theme, pad: 10, padX: 30 });
      var noteText = model.notes.length ? 'To confirm: ' + model.notes.join(' | ') : ' ';
      if (noteText.length > 95) noteText = noteText.slice(0, 92) + '...';
      c += wPara(wRun(noteText, { size: 11, color: '#333333' }), { before: 30, line: 150 });
      cells += wCell(outerW, c);
    }
    outerRows += wRow(cells, 4770, true);
  }
  body += wTable([outerW, outerW], outerRows, { border: 0, pad: 0, padX: 120 });
  body += wPara(wRun(CREDIT, { size: 18, bold: true, color: BRAND.muted }), { align: 'right', before: 40 });
  return body;
}

function buildDocx(state, kind, y, m, opts) {
  var landscape = kind === 'month';
  var body = landscape ? docxMonthBody(state, y, m, opts) : docxSixBody(state, y, m, opts);
  var sect = '<w:sectPr><w:pgSz w:w="' + (landscape ? 16838 : 11906) + '" w:h="' + (landscape ? 11906 : 16838) + '"' +
    (landscape ? ' w:orient="landscape"' : '') + '/><w:pgMar w:top="567" w:right="567" w:bottom="567" w:left="567" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';
  var ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  var head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  var files = [
    ['[Content_Types].xml', head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'],
    ['_rels/.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/_rels/document.xml.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['word/styles.xml', head + '<w:styles ' + ns + '><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="16"/><w:szCs w:val="16"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>'],
    ['word/document.xml', head + '<w:document ' + ns + '><w:body>' + body + sect + '</w:body></w:document>']
  ];
  return zipStore(files);
}

/* ---- Minimal zip writer (no compression) ---- */
var _crcTable = null;
function crc32(bytes) {
  if (!_crcTable) {
    _crcTable = [];
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); _crcTable[n] = c >>> 0; }
  }
  var crc = 0xFFFFFFFF;
  for (var i = 0; i < bytes.length; i++) crc = _crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
function utf8(str) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
  var s = unescape(encodeURIComponent(str)), a = new Uint8Array(s.length);
  for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
  return a;
}
function zipStore(files) {
  var parts = [], central = [], offset = 0;
  function u16(v) { return [v & 255, (v >>> 8) & 255]; }
  function u32(v) { return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]; }
  files.forEach(function (f) {
    var name = utf8(f[0]), data = utf8(f[1]), crc = crc32(data);
    var local = [].concat(u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0));
    parts.push(new Uint8Array(local), name, data);
    central.push({ name: name, crc: crc, size: data.length, offset: offset });
    offset += local.length + name.length + data.length;
  });
  var cdStart = offset, cdSize = 0;
  central.forEach(function (c) {
    var h = [].concat(u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(c.crc), u32(c.size), u32(c.size), u16(c.name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(c.offset));
    parts.push(new Uint8Array(h), c.name);
    cdSize += h.length + c.name.length;
  });
  parts.push(new Uint8Array([].concat(u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length), u32(cdSize), u32(cdStart), u16(0))));
  var total = parts.reduce(function (a, p) { return a + p.length; }, 0), out = new Uint8Array(total), pos = 0;
  parts.forEach(function (p) { out.set(p, pos); pos += p.length; });
  return out;
}

