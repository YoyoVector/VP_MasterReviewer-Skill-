function commentNameField(input) {
  return 'reference-name:' + JSON.stringify([input.dataset.commentSource, input.dataset.fileName]);
}

function createCommentNames(storagePrefix, storage) {
  const inputs = [...document.querySelectorAll('[data-comment-source]')];
  const sources = new Map(inputs.map(input => [input.dataset.commentSource, input]));
  const references = new Map([...document.querySelectorAll('.comment[data-references]')]
    .map(comment => [comment, JSON.parse(comment.dataset.references)]));
  const bodies = new WeakMap();
  const status = document.getElementById('comment-source-status');

  const referencesFor = node => references.get(node.closest('.comment')) || [];
  const fileName = id => sources.get(id).dataset.fileName;
  const nameFor = id => sources.get(id).value.trim() || fileName(id);

  function cleanBody(node, value) {
    const ids = referencesFor(node);
    // Previous versions stored the whole comment, including the generated reference list.
    const footer = /\n\n(?:Reference files:|參考文件[：:])\n((?:- [^\n]+(?:\n|$))+)$/u.exec(value);
    if (footer && footer[1].trimEnd().split('\n').every(line => ids.some(id => fileName(id) === line.slice(2)))) {
      value = value.slice(0, footer.index);
    }
    for (const id of ids) {
      const name = fileName(id);
      if (ids.filter(candidate => fileName(candidate) === name).length === 1) {
        value = value.replaceAll(name, '[[' + id + ']]');
      }
    }
    return value;
  }

  function render(node) {
    const body = bodies.get(node);
    if (!body) {
      node.textContent = '';
      return;
    }
    const ids = referencesFor(node);
    const mentioned = new Set();
    const text = body.replace(/\[\[([\w-]+)\]\]/gu, (token, id) => {
      if (!ids.includes(id)) return token;
      mentioned.add(id);
      return nameFor(id);
    });
    const missing = ids.filter(id => !mentioned.has(id));
    const heading = node.lang === 'zh-Hant' ? '參考文件：' : 'Reference files:';
    node.textContent = missing.length ? text + '\n\n' + heading + '\n' + missing.map(id => '- ' + nameFor(id)).join('\n') : text;
  }

  for (const [id, input] of sources) {
    const key = storagePrefix + commentNameField(input);
    try { input.value = storage().getItem(key) || ''; } catch { /* Use the default filename. */ }
    input.addEventListener('input', () => {
      for (const [comment, ids] of references) {
        if (ids.includes(id)) comment.querySelectorAll('.comment-text').forEach(render);
      }
      const name = input.value.trim();
      let message = '名稱已套用到廠商意見，並儲存在此瀏覽器。';
      try {
        if (name) storage().setItem(key, name);
        else storage().removeItem(key);
      } catch {
        message = '名稱已套用到本頁。瀏覽器無法保留至下次。';
      }
      if (status.textContent !== message) status.textContent = message;
    });
  }

  return {
    cleanBody,
    setBody(node, value) {
      const body = cleanBody(node, value);
      bodies.set(node, body);
      render(node);
      return body;
    },
    body: node => bodies.get(node) || '',
    hint(node) {
      const tokens = referencesFor(node).map(id => '[[' + id + ']] = ' + nameFor(id));
      return tokens.length ? '需要在內文點名文件時，可保留這些代號。' + tokens.join('、') : '';
    },
  };
}
