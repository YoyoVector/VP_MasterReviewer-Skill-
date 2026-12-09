(() => {
  const toolbar = document.querySelector('#annotation-bar');
  const summary = document.querySelector('#annotation-summary');
  const start = document.querySelector('#start-annotations');
  const dialog = document.querySelector('#annotation-dialog');
  const files = document.querySelector('#annotation-files');
  const input = document.querySelector('#annotation-input');
  const strict = document.querySelector('#annotation-strict');
  const shape = document.querySelector('#annotation-shape');
  const color = document.querySelector('#annotation-color');
  const result = document.querySelector('#annotation-result');
  const downloads = document.querySelector('#annotation-downloads');
  const close = dialog.querySelector('.close');
  const groups = new Map();
  const links = [];
  const controls = [...document.querySelectorAll('.annotation-choice')];
  let pickingGroup;

  function approved() {
    return controls.filter((choice) => choice.value === 'approve').map((choice) => choice.closest('.comment'));
  }

  function updateSummary() {
    const accepted = approved();
    const count = accepted.filter((comment) => comment.dataset.pdfAnnotation).length;
    summary.textContent = `已同意 ${count} 則 PDF 註解${accepted.length > count ? ` · ${accepted.length - count} 則的貼文文件為非 PDF` : ''}`;
    start.disabled = count === 0;
  }

  for (const choice of controls) {
    choice.closest('label').hidden = false;
    const key = `${storagePrefix}${choice.closest('.comment').id}:annotation`;
    try { choice.value = localStorage.getItem(key) || ''; } catch { /* The current page still retains decisions. */ }
    choice.addEventListener('change', () => {
      try { localStorage.setItem(key, choice.value); } catch { /* The current page still retains decisions. */ }
      updateSummary();
    });
  }
  if (controls.length) toolbar.hidden = false;
  updateSummary();

  function renderRequirements() {
    files.replaceChildren(...Array.from(groups.values(), (group) => {
      const item = document.createElement('li');
      const details = document.createElement('div');
      details.className = 'annotation-file-details';
      const filename = document.createElement('strong');
      filename.textContent = `${group.source} · ${group.file}`;
      const size = document.createElement('span');
      size.textContent = `${group.page_count} 頁 · ${group.comments.length} 則註解`;
      group.status = document.createElement('span');
      details.append(filename, size, group.status);
      group.button = document.createElement('button');
      group.button.type = 'button';
      group.button.className = 'copy';
      group.button.textContent = '選擇 PDF';
      group.button.setAttribute('aria-label', `選擇 ${group.source} 的 PDF`);
      group.button.addEventListener('click', () => {
        pickingGroup = group;
        input.click();
      });
      item.append(details, group.button);
      return item;
    }));
  }

  function clearDownloads() {
    for (const url of links.splice(0)) URL.revokeObjectURL(url);
    downloads.replaceChildren();
  }

  function clearSelections() {
    for (const group of groups.values()) {
      group.selected = undefined;
      group.status.textContent = '';
    }
    clearDownloads();
  }

  function setBusy(busy) {
    input.disabled = close.disabled = strict.disabled = shape.disabled = color.disabled = busy;
    for (const group of groups.values()) group.button.disabled = busy;
  }

  start.addEventListener('click', () => {
    groups.clear();
    clearDownloads();
    input.value = '';
    result.textContent = '';
    for (const comment of approved()) {
      if (!comment.dataset.pdfAnnotation) continue;
      const placement = JSON.parse(comment.dataset.pdfAnnotation);
      const lang = comment.querySelector('.comment-language').value;
      const text = commentFor(comment, lang).textContent.trim();
      if (!text) continue;
      if (!groups.has(placement.source)) groups.set(placement.source, { ...placement, comments: [] });
      groups.get(placement.source).comments.push({ ...placement, text });
    }
    if (!groups.size) {
      summary.textContent = '請為已同意的註解選擇有內容的語言。';
      return;
    }
    renderRequirements();
    dialog.showModal();
  });

  dialog.addEventListener('cancel', (event) => {
    if (input.disabled) event.preventDefault();
  });

  dialog.addEventListener('close', () => {
    pickingGroup = undefined;
    groups.clear();
    files.replaceChildren();
    clearDownloads();
  });

  strict.addEventListener('change', () => {
    clearSelections();
    result.textContent = '';
  });

  for (const control of [shape, color]) control.addEventListener('change', () => {
    if (links.length) {
      clearDownloads();
      result.textContent = '樣式已變更。請重新選取任一份 PDF，套用新樣式。';
    }
  });

  input.addEventListener('change', async () => {
    const file = input.files[0];
    const group = pickingGroup;
    if (!file || !group) return;
    setBusy(true);
    clearDownloads();
    group.selected = undefined;
    group.status.textContent = '';
    result.textContent = '正在本機核對 PDF…';
    try {
      const buffer = await file.arrayBuffer();
      const pdf = await PDFLib.PDFDocument.load(buffer, { updateMetadata: false });
      if (pdf.getPageCount() !== group.page_count) {
        result.textContent = `${file.name} 頁數不符。所選檔案 ${pdf.getPageCount()} 頁，受審文件 ${group.page_count} 頁。`;
        return;
      }
      if (strict.checked) {
        if (!globalThis.crypto?.subtle) {
          result.textContent = '目前瀏覽器無法比對 SHA-256。請用 Chrome 或 Edge 開啟本機 HTML。';
          return;
        }
        const digest = await crypto.subtle.digest('SHA-256', buffer);
        const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
        if (hash !== group.sha256) {
          result.textContent = `${file.name} 的 SHA-256 與受審文件不符。請選擇審查時使用的 PDF。`;
          return;
        }
      }
      group.selected = { name: file.name, buffer };
      group.status.textContent = `${file.name} · ${strict.checked ? 'SHA-256 相符' : '頁數相符'}`;
      if (Array.from(groups.values()).every((item) => item.selected)) await createCopies();
      else result.textContent = '請再選取尚未核對的 PDF 原件。';
    } catch {
      result.textContent = '無法讀取所選 PDF。請確認原件可在本機開啟。';
    } finally {
      input.value = '';
      pickingGroup = undefined;
      setBusy(false);
      group.button.focus();
    }
  });

  function pagePoint(page, u, v) {
    const { x, y, width, height } = page.getCropBox();
    const rotation = ((page.getRotation().angle % 360) + 360) % 360;
    if (rotation === 90) return [x + v * width, y + u * height];
    if (rotation === 180) return [x + (1 - u) * width, y + v * height];
    if (rotation === 270) return [x + (1 - v) * width, y + (1 - u) * height];
    return [x + u * width, y + (1 - v) * height];
  }

  function bounds(a, b, inset = 0) {
    return [Math.min(a[0], b[0]) - inset, Math.min(a[1], b[1]) - inset, Math.max(a[0], b[0]) + inset, Math.max(a[1], b[1]) + inset];
  }

  function addMark(doc, page, Rect, dict, drawing) {
    const bbox = [0, 0, Rect[2] - Rect[0], Rect[3] - Rect[1]];
    const AP = drawing ? { N: doc.context.register(doc.context.flateStream(drawing, { Type: 'XObject', Subtype: 'Form', BBox: bbox, Resources: {} })) } : undefined;
    const annotation = doc.context.obj({ Type: 'Annot', Rect, F: 4, P: page.ref, ...dict, ...(AP && { AP }) });
    page.node.addAnnot(doc.context.register(annotation));
  }

  function frame(doc, page, rect, { isSquare, ink }) {
    if (isSquare) {
      const width = rect[2] - rect[0] - 2;
      const height = rect[3] - rect[1] - 2;
      addMark(doc, page, rect, { Subtype: 'Square', C: ink, BS: { W: 1.5 } }, `q ${ink.join(' ')} RG 1.5 w 1 1 ${width} ${height} re S Q`);
      return;
    }
    const x = (rect[2] - rect[0]) / 2, y = (rect[3] - rect[1]) / 2;
    const r = x - 1.2, s = y - 1.2, rx = r * .55228475, sy = s * .55228475;
    const path = `${x + r} ${y} m ${x + r} ${y + sy} ${x + rx} ${y + s} ${x} ${y + s} c ${x - rx} ${y + s} ${x - r} ${y + sy} ${x - r} ${y} c ${x - r} ${y - sy} ${x - rx} ${y - s} ${x} ${y - s} c ${x + rx} ${y - s} ${x + r} ${y - sy} ${x + r} ${y} c S`;
    addMark(doc, page, rect, { Subtype: 'Circle', C: ink, BS: { W: 1.5 } }, `q ${ink.join(' ')} RG 1.5 w ${path} Q`);
  }

  function leader(doc, page, from, to, ink) {
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 3) return;
    const rect = bounds(from, to, 10);
    const point = ([x, y]) => `${x - rect[0]} ${y - rect[1]}`;
    const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
    const tip = (turn) => [to[0] - 7 * Math.cos(angle + turn), to[1] - 7 * Math.sin(angle + turn)];
    const drawing = `q ${ink.join(' ')} RG 1.35 w ${point(from)} m ${point(to)} l S ${point(tip(-.45))} m ${point(to)} l ${point(tip(.45))} l S Q`;
    addMark(doc, page, rect, { Subtype: 'Line', C: ink, L: [...from, ...to], LE: ['None', 'OpenArrow'], BS: { W: 1.35 } }, drawing);
  }

  function applyNote(doc, page, comment, index, style) {
    const { ink } = style;
    const marks = comment.marks.map(([left, top, right, bottom]) => bounds(pagePoint(page, left, top), pagePoint(page, right, bottom), 3));
    const mark = marks[0];
    for (const area of marks) frame(doc, page, area, style);
    const { x, y, width, height } = page.getCropBox();
    const noteSize = 20;
    const noteX = mark && mark[2] + 55 <= x + width ? mark[2] + 30 : mark ? mark[0] - 52 : x + width - 34;
    const noteY = (mark ? mark[3] - 11 : y + height - 38) - (index % 5) * 14;
    const nx = Math.max(x + 3, Math.min(x + width - noteSize - 3, noteX));
    const ny = Math.max(y + 3, Math.min(y + height - noteSize - 3, noteY));
    if (mark) {
      const from = [nx + noteSize / 2, ny + noteSize / 2];
      const to = [from[0] >= (mark[0] + mark[2]) / 2 ? mark[2] : mark[0], (mark[1] + mark[3]) / 2];
      leader(doc, page, from, to, ink);
    }
    const text = PDFLib.PDFHexString.fromText;
    const tint = ink.map((channel) => ((4 + channel) / 5).toFixed(3));
    addMark(doc, page, [nx, ny, nx + noteSize, ny + noteSize], {
      Subtype: 'Text', Name: 'Comment', Contents: text(comment.text), T: text('Reviewer Owl'), C: ink,
    }, `q ${tint.join(' ')} rg 1 1 18 18 re f ${ink.join(' ')} RG 1.25 w 1 1 18 18 re S 4 13 m 16 13 l 4 10 m 16 10 l 4 7 m 12 7 l S Q`);
  }

  async function createCopies() {
    clearDownloads();
    result.textContent = '正在本機建立註解副本…';
    const output = [];
    const style = { isSquare: shape.value === 'square', ink: [1, 3, 5].map((offset) => Number.parseInt(color.value.slice(offset, offset + 2), 16) / 255) };
    let signed = false;
    try {
      for (const group of groups.values()) {
        const { buffer, name } = group.selected;
        const document = await PDFLib.PDFDocument.load(buffer, { updateMetadata: false });
        signed ||= document.getForm().getFields().some((field) => field instanceof PDFLib.PDFSignature);
        const pages = new Map();
        for (const comment of group.comments) {
          const page = document.getPage(comment.page - 1);
          const index = pages.get(comment.page) ?? 0;
          applyNote(document, page, comment, index, style);
          pages.set(comment.page, index + 1);
        }
        output.push({ name: name.replace(/\.pdf$/iu, '') + '-註解副本.pdf', bytes: await document.save({ useObjectStreams: false, updateFieldAppearances: false }) });
      }
      for (const { name, bytes } of output) {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        links.push(url);
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        link.textContent = name;
        downloads.append(link);
        if (output.length === 1) link.click();
      }
      result.textContent = `已建立 ${output.length} 份 PDF 副本。${signed ? '具數位簽章的原件請留作驗證依據。' : ''}`;
    } catch {
      result.textContent = '無法建立 PDF 副本。請確認原件未加密且可在本機正常開啟。';
    }
  }
})();
