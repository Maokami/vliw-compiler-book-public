(() => {
  const tools = document.querySelector('#reader-tools');
  const controls = tools?.querySelector('.reader-compose');
  const article = tools?.closest('article');
  const heading = article?.querySelector('h1[data-passage]');
  if (!controls || !heading || !tools.dataset.intakeEndpoint || !tools.dataset.intakeSitekey) return;
  const {chapter, repo, intakeEndpoint, intakeSitekey} = tools.dataset;
  const revision = document.querySelector('meta[name="book-source-commit"]').content;
  const chapterURL = new URL(location.pathname, location.origin);
  const dialog = document.createElement('dialog');
  dialog.className = 'reader-intake';
  dialog.setAttribute('aria-labelledby', 'intake-title');
  dialog.innerHTML = `<form>
    <h2 id="intake-title"></h2>
    <label><span data-copy="language"></span>
      <select name="language"><option value="ko" lang="ko">한국어</option><option value="en" lang="en">English</option></select>
    </label>
    <p><a class="intake-location" target="_blank" rel="noopener"></a></p>
    <blockquote hidden></blockquote>
    <label><span data-copy="subject"></span><input name="subject" required maxlength="120"></label>
    <label><span class="intake-prompt"></span><textarea name="message" required rows="5" maxlength="4000"></textarea></label>
    <label class="intake-consent"><input type="checkbox" name="consent"><span data-copy="consent"></span></label>
    <div class="intake-challenge"></div>
    <p class="intake-status" role="status"></p>
    <footer><button type="button" class="intake-close" data-copy="close"></button><button type="submit"></button></footer>
  </form>`;
  document.body.append(dialog);
  controls.hidden = false;
  tools.dataset.intakeReady = 'true';

  const strings = {
    question: ['질문하기', 'Ask a question'],
    correction: ['수정 제안', 'Suggest a correction'],
    language: ['작성 언어', 'Form language'],
    subject: ['제목 (120자 이내)', 'Title (up to 120 characters)'],
    questionPrompt: ['무엇이 궁금한가요?', 'What would you like to ask?'],
    correctionPrompt: ['무엇을 어떻게 고치면 좋을까요?', 'What would you change, and why?'],
    location: ['인용한 원문 열기', 'Open the cited passage'],
    consent: [
      '작성한 내용, 인용문, 원문 링크가 교재 봇 이름으로 공개 GitHub 이슈에 게시됩니다. 개인정보는 넣지 마세요.',
      'Publish your feedback, quote, and passage link as a public GitHub issue under the textbook bot’s name. Leave out personal information.',
    ],
    close: ['닫기', 'Close'],
    send: ['의견 보내기', 'Submit feedback'],
    recheck: ['이 접수 다시 확인', 'Check this submission again'],
    checking: ['접수 확인 중…', 'Checking submission…'],
    pending: ['접수 결과를 확인하지 못했습니다. 이 접수를 다시 확인해 주세요.', 'The result is unknown. Check this submission again to avoid a duplicate.'],
    offline: ['오프라인입니다. 이번 요청은 전송되지 않았습니다.', 'You are offline. This request was not sent.'],
    storage: ['재확인에 필요한 초안을 이 탭에 저장할 수 없어 이번 요청은 전송되지 않았습니다.', 'This tab could not save the draft for a safe retry. This request was not sent.'],
    challenge: ['제출 확인을 사용할 수 없습니다. 작성 창을 닫았다가 다시 열어 주세요.', 'Verification is unavailable. Close and reopen the form to try again.'],
    declined: ['전송되지 않았습니다. 초안을 보존했습니다. 제출 확인 후 다시 시도해 주세요.', 'Nothing was sent. Your draft is saved. Verify and try again.'],
    limit: ['접수 한도에 도달했습니다. 나중에 다시 시도해 주세요.', 'The submission limit was reached. Try again later.'],
    stale: ['전송되지 않았습니다. 장을 새로고침해 원문 위치를 갱신해 주세요.', 'Nothing was sent. Reload the chapter to update the passage location.'],
    reviewed: ['이전 초안은 전송되지 않았습니다. 현재 원문을 확인한 뒤 제출해 주세요.', 'The earlier draft was not sent. Review the current passage before submitting.'],
    received: ['의견을 접수했습니다. 공개 이슈 ', 'Feedback received. Public issue '],
  };
  const form = dialog.querySelector('form');
  const {subject, message, consent, language} = form.elements;
  const submit = form.querySelector('[type="submit"]');
  const status = form.querySelector('.intake-status');
  const quoteBox = form.querySelector('blockquote');
  const passageLink = form.querySelector('.intake-location');
  const challenge = form.querySelector('.intake-challenge');
  let mode, anchor, quote, selected, focusOrigin, attempt, notice, receipt, busy, stale;
  let token, widget, challengeLoader, challengeGeneration = 0;
  const key = () => 'vliw-feedback:' + chapter + ':' + mode;
  const t = name => strings[name][language.value === 'en' ? 1 : 0];

  function save() {
    try {
      sessionStorage.setItem(key(), JSON.stringify({
        subject: subject.value, message: message.value, language: language.value,
        revision, anchor, quote, attempt, stale,
      }));
      return true;
    } catch { return false; }
  }

  function draw() {
    dialog.lang = language.value;
    for (const node of form.querySelectorAll('[data-copy]')) node.textContent = t(node.dataset.copy);
    dialog.querySelector('h2').textContent = t(mode);
    form.querySelector('.intake-prompt').textContent = t(mode + 'Prompt');
    const passage = new URL(chapterURL);
    passage.hash = attempt?.anchor || anchor;
    passageLink.href = passage.href;
    passageLink.textContent = t('location');
    quoteBox.textContent = attempt?.quote ?? quote;
    quoteBox.hidden = !quoteBox.textContent;
    subject.disabled = message.disabled = Boolean(attempt || busy || receipt);
    language.disabled = Boolean(busy);
    consent.disabled = Boolean(busy || receipt);
    submit.disabled = Boolean(busy || receipt || stale || !token || !consent.checked ||
      !subject.value.trim() || !message.value.trim());
    submit.textContent = t(attempt ? 'recheck' : 'send');
    if (receipt) {
      const link = document.createElement('a');
      link.href = receipt.url;
      link.textContent = '#' + receipt.number;
      status.replaceChildren(t('received'), link);
    } else {
      status.textContent = notice ? t(notice) : '';
    }
  }

  function loadChallenge() {
    if (window.turnstile) return Promise.resolve();
    return challengeLoader ??= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error()); };
      document.head.append(script);
    });
  }

  async function prepareChallenge() {
    const generation = ++challengeGeneration;
    token = '';
    draw();
    try {
      if (widget !== undefined) {
        window.turnstile.remove(widget);
        widget = undefined;
      }
      await loadChallenge();
      if (!dialog.open || generation !== challengeGeneration) return;
      widget = window.turnstile.render(challenge, {
        sitekey: intakeSitekey, action: 'vliw-feedback', language: language.value, size: 'compact',
        callback: value => { token = value; draw(); },
        'expired-callback': () => { token = ''; draw(); },
        'error-callback': () => { token = ''; notice ||= 'challenge'; draw(); },
      });
    } catch {
      challengeLoader = undefined;
      if (dialog.open && generation === challengeGeneration) {
        notice ||= 'challenge';
        draw();
      }
    }
  }

  function open(detail) {
    if (dialog.open) return;
    mode = detail.mode;
    selected = {anchor: detail.anchor || heading.id, quote: detail.quote || ''};
    focusOrigin = document.activeElement;
    let draft;
    try { draft = JSON.parse(sessionStorage.getItem(key())); } catch {}
    attempt = draft?.attempt;
    stale = Boolean(draft?.stale && draft.revision === revision);
    ({anchor, quote} = !detail.anchor && draft?.revision === revision && draft.anchor ? draft : selected);
    subject.value = draft?.subject || '';
    message.value = draft?.message || '';
    language.value = draft?.language === 'en' ? 'en' : 'ko';
    consent.checked = Boolean(attempt);
    receipt = undefined;
    notice = attempt ? 'pending' : stale ? 'stale' : draft && draft.revision !== revision ? 'reviewed' : '';
    dialog.showModal();
    void prepareChallenge();
    (subject.disabled ? language : subject).focus();
  }

  async function send(event) {
    event.preventDefault();
    if (submit.disabled || busy) return;
    const retry = Boolean(attempt);
    if (!navigator.onLine) {
      notice = retry ? 'pending' : 'offline';
      draw();
      return;
    }
    attempt ??= {id: crypto.randomUUID(), mode, language: language.value, chapter, anchor, revision,
      quote, title: subject.value.trim(), text: message.value.trim(), consent: true};
    if (!save()) {
      if (!retry) attempt = undefined;
      notice = retry ? 'pending' : 'storage';
      draw();
      return;
    }
    const challengeToken = token;
    token = '';
    busy = true;
    notice = 'checking';
    draw();
    try {
      const response = await fetch(intakeEndpoint, {
        method: 'POST', credentials: 'omit', redirect: 'error',
        headers: {'Content-Type': 'application/json'}, signal: AbortSignal.timeout(22000),
        body: JSON.stringify({...attempt, token: challengeToken, retry}),
      });
      const reply = await response.json();
      if (response.ok && reply.status === 'received' && Number.isSafeInteger(reply.number)
          && reply.number > 0 && reply.url === repo + '/issues/' + reply.number) {
        receipt = reply;
        attempt = undefined;
        try { sessionStorage.removeItem(key()); } catch {}
        if (mode === 'question') tools.dispatchEvent(new Event('feedback-question-received'));
      } else if (response.status === 422 && reply.status === 'not_sent' && reply.reason === 'location') {
        stale = attempt.revision === revision;
        attempt = undefined;
        if (!stale) ({anchor, quote} = selected);
        notice = stale ? 'stale' : 'reviewed';
        consent.checked = false;
        save();
      } else if (!retry && !response.ok && ['not_sent', 'blocked'].includes(reply.status)) {
        attempt = undefined;
        notice = response.status === 429 ? 'limit' : 'declined';
        save();
      } else {
        notice = 'pending';
      }
    } catch {
      notice = 'pending';
    } finally {
      busy = false;
      draw();
      if (widget !== undefined && !receipt && !stale) window.turnstile.reset(widget);
    }
  }

  form.addEventListener('submit', send);
  form.addEventListener('input', () => { if (!receipt) save(); draw(); });
  language.addEventListener('change', () => { if (!receipt && !stale) void prepareChallenge(); });
  form.querySelector('.intake-close').onclick = () => { if (!busy) dialog.close(); };
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { if (!dialog.open) focusOrigin?.focus({preventScroll: true}); });
  controls.addEventListener('click', event => {
    const button = event.target.closest('[data-compose]');
    if (button) open({mode: button.dataset.compose});
  });
  tools.addEventListener('compose', event => open(event.detail));
})();
