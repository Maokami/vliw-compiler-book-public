(() => {
  const article = document.querySelector('article');
  const tools = document.querySelector('#reader-tools');
  const picker = document.querySelector('#choose-passage');
  if (!article || !tools || !picker) return;

  const revision = document.querySelector('meta[name="book-source-commit"]').content;
  const repo = tools.dataset.repo;
  const tag = '[' + tools.dataset.chapter + ']';
  const passages = [...article.querySelectorAll('[data-passage]')];
  const focusable = passages.filter(passage => !passage.hasAttribute('tabindex'));
  const formerPassages = new Map(passages.filter(block => block.dataset.formerPassage)
    .map(block => [block.dataset.formerPassage, block]));
  const savedList = document.querySelector('#saved-passage-list');
  const savedStatus = document.querySelector('#saved-passages-status');
  const savedKey = 'vliw-saved:' + tools.dataset.chapter;
  let picking = false;
  let selection;
  let statusTimer;

  const menu = document.createElement('div');
  menu.className = 'passage-actions';
  menu.hidden = true;
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', '선택한 본문 공유');
  const preview = document.createElement('p');
  preview.className = 'passage-preview';
  menu.append(preview);
  function button(label, callback) {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    node.addEventListener('click', callback);
    menu.append(node);
    return node;
  }
  function link(label) {
    const node = document.createElement('a');
    node.textContent = label;
    menu.append(node);
    return node;
  }
  const status = document.createElement('p');
  status.className = 'passage-status';
  status.setAttribute('role', 'status');
  function announce(message) {
    clearTimeout(statusTimer);
    status.textContent = message;
    statusTimer = setTimeout(() => { status.textContent = ''; }, 5000);
  }
  const fallback = document.createElement('textarea');
  fallback.readOnly = true;
  fallback.hidden = true;
  fallback.setAttribute('aria-label', '복사할 내용');
  function close() {
    stopPicking();
    if (menu.contains(document.activeElement) && selection) focusPassage(selection.block);
    menu.hidden = true;
    selection = undefined;
  }
  function focusPassage(block) {
    if (!block.hasAttribute('tabindex')) {
      block.tabIndex = -1;
      block.addEventListener('blur', () => {
        if (!picking) block.removeAttribute('tabindex');
      }, { once: true });
    }
    block.focus({ preventScroll: true });
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      close();
      announce('클립보드에 복사했습니다.');
    } catch {
      fallback.value = text;
      fallback.hidden = false;
      fallback.select();
      announce('복사할 내용을 선택했습니다. 기기의 복사 기능을 사용해 주세요.');
    }
  }
  const copyLink = button('링크 복사', () => copy(selection.url));
  button('인용문과 링크 복사', () => copy(selection.context));
  const saveButton = button('문단 저장', savePassage);
  const question = link('질문하기');
  const correction = link('수정 제안');
  for (const [entry, mode] of [[question, 'question'], [correction, 'correction']]) {
    entry.addEventListener('click', event => {
      if (!tools.dataset.intakeReady || !selection || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button) return;
      event.preventDefault();
      tools.dispatchEvent(new CustomEvent('compose', {detail: {
        mode, anchor: selection.hash.slice(1), quote: selection.fullQuote,
      }}));
    });
  }
  button('닫기', close);
  menu.append(fallback);
  document.body.append(menu, status);
  picker.hidden = false;
  renderSaved();

  function readSaved() {
    try {
      const items = JSON.parse(localStorage.getItem(savedKey) || '[]');
      return Array.isArray(items) ? items.filter(item => item && /^#[\w-]+$/.test(item.hash)
        && typeof item.quote === 'string').slice(0, 50) : [];
    } catch {
      return [];
    }
  }
  function writeSaved(items) {
    try {
      localStorage.setItem(savedKey, JSON.stringify(items));
      renderSaved();
      return true;
    } catch {
      announce('이 브라우저에 문단을 저장할 수 없습니다.');
      return false;
    }
  }
  function savePassage() {
    const { hash, quote } = selection;
    const items = readSaved();
    if (items.some(item => item.hash === hash)) {
      announce('이미 저장한 위치입니다.');
      return;
    }
    if (items.length >= 50) {
      announce('저장은 장마다 50곳까지 가능합니다. 기존 저장을 삭제한 뒤 추가해 주세요.');
      return;
    }
    if (writeSaved([{ hash, quote }, ...items])) {
      close();
      announce('이 장의 ‘저장한 문단’에 추가했습니다.');
    }
  }
  function renderSaved() {
    const items = readSaved();
    savedStatus.hidden = items.length > 0;
    savedList.replaceChildren(...items.map(({ hash, quote }) => {
      const row = document.createElement('li');
      const entry = document.createElement('a');
      entry.href = hash;
      entry.textContent = quote;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '삭제';
      remove.setAttribute('aria-label', '저장 삭제: ' + quote);
      remove.addEventListener('click', () => {
        if (writeSaved(readSaved().filter(item => item.hash !== hash))) {
          savedList.closest('details').querySelector('summary').focus();
        }
      });
      row.append(entry, remove);
      return row;
    }));
  }
  window.addEventListener('storage', event => { if (event.key === savedKey) renderSaved(); });

  function blockFor(node) {
    return (node?.nodeType === 1 ? node : node?.parentElement)?.closest('[data-passage]');
  }
  function quoteText(fragment) {
    for (const index of fragment.querySelectorAll('sub, sup')) {
      const prefix = index.tagName === 'SUB' ? '_' : '^';
      index.replaceWith(prefix + '(' + index.textContent + ')');
    }
    for (const lineBreak of fragment.querySelectorAll('br')) lineBreak.replaceWith('\n');
    for (const block of fragment.querySelectorAll('p, li, pre, figcaption')) block.after('\n');
    return fragment.textContent.trim();
  }
  function choose(block, quote, end = block) {
    const url = new URL(location.pathname, location.origin);
    url.hash = block === end && block.id ? block.id : block.dataset.passage;
    const title = article.querySelector('h1').textContent.trim();
    const quoted = quote.trim().slice(0, 1200).split('\n').map(line => '> ' + line).join('\n');
    const context = quoted + '\n\n' + url.href + '\n원고 리비전 ' + revision;
    const excerpt = quote.trim().replace(/\s+/g, ' ');
    const shortQuote = excerpt.length > 112 ? excerpt.slice(0, 112) + '…' : excerpt;
    selection = { url: url.href, hash: url.hash, quote: shortQuote, fullQuote: quote.trim().slice(0, 1200), context, block };
    preview.textContent = shortQuote;
    saveButton.textContent = block === end ? '문단 저장' : '절 저장';
    question.href = repo + '/discussions/new?' + new URLSearchParams({
      category: 'q-a', title: tag + ' ', body: title + '\n\n' + context + '\n\n질문\n',
    });
    correction.href = repo + '/issues/new?' + new URLSearchParams({
      template: 'correction.md', title: tag + ' ', body: title + '\n\n' + context + '\n\n제안하는 변경과 이유\n',
    });
    fallback.hidden = true;
    status.textContent = '';
    menu.hidden = false;
  }
  // Keep the copy controls available when a mobile browser clears its text selection.
  function selectionChanged() {
    const current = getSelection();
    if (picking || !current?.rangeCount || current.isCollapsed) return;
    const range = current.getRangeAt(0);
    const start = blockFor(range.startContainer);
    const end = blockFor(range.endContainer);
    if (start && end && article.contains(start) && article.contains(end)) {
      const quote = quoteText(range.cloneContents());
      if (quote) choose(start, quote, end);
    }
  }
  document.addEventListener('selectionchange', selectionChanged);

  function stopPicking() {
    if (!picking) return;
    picking = false;
    article.classList.remove('picking-passage');
    picker.setAttribute('aria-pressed', 'false');
    for (const passage of focusable) passage.removeAttribute('tabindex');
  }
  picker.addEventListener('click', () => {
    picking = true;
    article.classList.add('picking-passage');
    for (const passage of focusable) passage.tabIndex = 0;
    const first = article.querySelector('.passage-current, [data-passage]:target') || passages[0];
    first?.focus();
    first?.scrollIntoView({ block: 'center' });
    announce('문단을 탭하거나 Tab과 Enter로 고르세요.');
    menu.hidden = true;
    picker.setAttribute('aria-pressed', 'true');
  });
  function pick(event) {
    if (!picking || (event.type === 'keydown' && !['Enter', ' '].includes(event.key))) return;
    const target = event.target;
    if (target.closest('a, button, summary, input, label, select, textarea')) return;
    const block = blockFor(target);
    if (!block) return;
    event.preventDefault();
    stopPicking();
    choose(block, quoteText(block.cloneNode(true)));
    copyLink.focus({ preventScroll: true });
  }
  article.addEventListener('click', event => {
    if (picking) pick(event);
    else if (!getSelection()?.toString().trim()) close();
  });
  article.addEventListener('keydown', pick);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (document.querySelector('.reader-intake[open]')) return;
      const wasPicking = picking;
      close();
      if (wasPicking) picker.focus({ preventScroll: true });
    }
  });

  const notice = document.createElement('p');
  notice.className = 'passage-notice';
  notice.setAttribute('role', 'status');
  function reveal() {
    notice.remove();
    article.querySelector('.passage-current')?.classList.remove('passage-current');
    let id;
    try { id = decodeURIComponent(location.hash.slice(1)); } catch { return; }
    if (!id) return;
    let target = document.getElementById(id) || formerPassages.get(id);
    if (target?.hasAttribute('data-passage')) target.classList.add('passage-current');
    if (!target) {
      const oldSection = /^passage-([A-Za-z0-9_-]+)--[a-f0-9]{16}$/.exec(id)?.[1];
      if (!oldSection) return;
      target = document.getElementById(oldSection) || document.getElementById('chapter-start');
      if (!target) return;
      notice.textContent = '이 문단은 개정되었습니다. 이전에 속한 절을 표시합니다.';
      target.after(notice);
    }
    for (let node = target; node; node = node.parentElement) {
      if (node.tagName === 'DETAILS') node.open = true;
    }
    target.scrollIntoView();
  }
  reveal();
  window.addEventListener('hashchange', reveal);

  const discussionPanel = document.querySelector('#chapter-discussion');
  const questions = document.querySelector('#chapter-questions');
  const questionStatus = document.querySelector('#chapter-questions-status');
  const refresh = document.querySelector('#refresh-questions');
  refresh.hidden = false;
  let refreshAfterLoad = false;
  const questionFeeds = [
    {
      path: '/issues',
      query: 'labels=textbook%20feedback%2Cquestion&state=all&per_page=100&sort=updated&direction=desc',
      accepts: row => !row.pull_request && ['textbook feedback', 'question']
        .every(name => row.labels?.some(label => label.name === name)),
    },
    {
      path: '/discussions',
      query: 'per_page=100&sort=updated&direction=desc',
      accepts: row => row.category?.slug === 'q-a',
    },
  ];
  const questionPageLimit = 2;
  async function readQuestions(endpoint, feed) {
    const matches = new Map();
    let more = false;
    try {
      for (let page = 1; page <= questionPageLimit; page++) {
        const url = endpoint + feed.path + '?' + feed.query + '&page=' + page;
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) throw new Error(response.status);
        const rows = await response.json();
        for (const row of rows) {
          if (Number.isSafeInteger(row?.number) && row.number > 0
              && typeof row.title === 'string' && row.title.startsWith(tag) && feed.accepts(row)) {
            if (!matches.has(row.number)) matches.set(row.number, {row, path: feed.path});
          }
        }
        more = /<[^>]+>\s*;\s*rel="next"/i.test(response.headers.get('Link') || '');
        if (!more) break;
      }
      return {rows: [...matches.values()], more, failed: false};
    } catch {
      return {rows: [...matches.values()], more, failed: true};
    }
  }
  async function loadQuestions() {
    if (!discussionPanel.open || refresh.disabled) return;
    refresh.disabled = true;
    questionStatus.textContent = '최근 질문을 불러오는 중입니다.';
    const endpoint = repo.replace('https://github.com/', 'https://api.github.com/repos/');
    try {
      const results = await Promise.all(questionFeeds.map(feed => readQuestions(endpoint, feed)));
      const rows = results.flatMap(result => result.rows);
      rows.sort((a, b) => (Date.parse(b.row.updated_at) || 0) - (Date.parse(a.row.updated_at) || 0));
      questions.replaceChildren(...rows.map(({row, path}) => {
        const item = document.createElement('li');
        const question = document.createElement('a');
        question.href = repo + path + '/' + row.number;
        question.textContent = row.title.slice(tag.length).trim() || '질문 #' + row.number;
        item.append(question);
        if (row.answer_chosen_at) item.append(' · 답변 채택됨');
        return item;
      }));
      questionStatus.textContent = results.some(result => result.failed)
        ? '일부 질문 목록을 불러오지 못했습니다. GitHub에서 확인할 수 있습니다.'
        : results.some(result => result.more)
          ? '각 목록의 최근 두 페이지를 확인했습니다. 이전 질문은 GitHub에서 찾을 수 있습니다.'
          : rows.length ? '' : '이 장의 최근 질문을 찾지 못했습니다.';
    } finally {
      refresh.disabled = false;
      if (refreshAfterLoad) {
        refreshAfterLoad = false;
        void loadQuestions();
      }
    }
  }
  refresh.addEventListener('click', loadQuestions);
  discussionPanel.addEventListener('toggle', loadQuestions);
  tools.addEventListener('feedback-question-received', () => {
    if (refresh.disabled) refreshAfterLoad = true;
    else void loadQuestions();
  });
  window.addEventListener('focus', loadQuestions);
  window.addEventListener('pageshow', event => { if (event.persisted) loadQuestions(); });
})();
