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
  let picking = false;
  let selection;
  let statusTimer;

  const menu = document.createElement('div');
  menu.className = 'passage-actions';
  menu.hidden = true;
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', '선택한 본문 공유');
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
    if (menu.contains(document.activeElement)) picker.focus({ preventScroll: true });
    menu.hidden = true;
    selection = undefined;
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
  const question = link('질문하기');
  const correction = link('수정 제안');
  button('닫기', close);
  menu.append(fallback);
  document.body.append(menu, status);
  picker.hidden = false;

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
    selection = { url: url.href, context };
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
    picking = false;
    article.classList.remove('picking-passage');
    picker.setAttribute('aria-pressed', 'false');
    for (const passage of focusable) passage.removeAttribute('tabindex');
  }
  picker.addEventListener('click', () => {
    picking = true;
    article.classList.add('picking-passage');
    for (const passage of focusable) passage.tabIndex = 0;
    const first = article.querySelector('[data-passage]:target') || passages[0];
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
    let id;
    try { id = decodeURIComponent(location.hash.slice(1)); } catch { return; }
    if (!id) return;
    let target = document.getElementById(id);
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
  async function loadQuestions() {
    if (!discussionPanel.open || refresh.disabled) return;
    refresh.disabled = true;
    questionStatus.textContent = '최근 질문을 불러오는 중입니다.';
    const endpoint = repo.replace('https://github.com/', 'https://api.github.com/repos/');
    try {
      const response = await fetch(endpoint + '/discussions?per_page=100&sort=updated&direction=desc', { cache: 'no-store' });
      if (!response.ok) throw new Error(response.status);
      const all = await response.json();
      const rows = all.filter(row => Number.isSafeInteger(row.number) && row.category?.slug === 'q-a' && row.title?.startsWith(tag));
      questions.replaceChildren(...rows.map(row => {
        const item = document.createElement('li');
        const question = document.createElement('a');
        question.href = repo + '/discussions/' + row.number;
        question.textContent = row.title.slice(tag.length).trim() || '질문 #' + row.number;
        item.append(question);
        if (row.answer_chosen_at) item.append(' · 답변 채택됨');
        return item;
      }));
      questionStatus.textContent = rows.length ? '' : '최근 토론에서 이 장의 질문을 찾지 못했습니다.';
    } catch {
      questionStatus.textContent = '질문 목록을 불러오지 못했습니다. GitHub에서 확인할 수 있습니다.';
    } finally {
      refresh.disabled = false;
    }
  }
  refresh.addEventListener('click', loadQuestions);
  discussionPanel.addEventListener('toggle', loadQuestions);
  window.addEventListener('focus', loadQuestions);
  window.addEventListener('pageshow', event => { if (event.persisted) loadQuestions(); });
})();
