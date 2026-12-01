(() => {
  'use strict';

  const { parseParticipants, pickWinner } = window.Lottery;
  const rollingMessages = [
    'AI 正在扫描全场，寻找有缘人……',
    'AI算力加载中，好运正在匹配！',
    '价值与安全之外，还有一份幸运',
    '别眨眼，幸运正在向你靠近'
  ];
  const celebrationMessages = [
    '恭喜！AI 选中了今天的幸运伙伴✨',
    '深耕制造数字化，幸运如期而至',
    '安全协同，惊喜出圈',
    '在 AI 浪潮里，接住这份专属好运'
  ];
  const storageKey = 'ai-lucky-moment-v1';
  const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const folderAvailable = location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const rosterApi = '/api/roster-files';

  const $ = id => document.getElementById(id);
  const stage = $('stage');
  const confetti = $('confetti');
  const speechBubble = $('speech-bubble');
  const speechMessage = $('speech-message');
  const screenName = $('screen-name');
  const screenCompany = $('screen-company');
  const drawButton = $('draw-button');
  const uploadRosterButton = $('upload-roster');
  const openRosterButton = $('open-roster');
  const openHistoryButton = $('open-history');
  const rosterDialog = $('roster-dialog');
  const rosterInput = $('roster-input');
  const excelFile = $('excel-file');
  const folderChoice = $('folder-choice');
  const folderFile = $('folder-file');
  const historyDialog = $('history-dialog');
  const resetDialog = $('reset-dialog');
  let isDrawing = false;
  let celebrationTimer;
  let isLoadingFolder = false;
  let isImporting = false;
  let draftParticipants = [];
  let draftFolder = null;
  let draftText = '';

  function cleanCell(value) {
    return typeof value === 'string' ? value.replace(/[\r\n\t]+/g, ' ').trim() : '';
  }

  function participantKey({ name, company }) {
    return JSON.stringify([name, company]);
  }

  function normalizeParticipants(rows) {
    const participants = new Map();
    for (const row of rows) {
      const name = cleanCell(row?.name);
      if (!name) continue;
      const participant = { name, company: cleanCell(row.company) };
      participants.set(participantKey(participant), participant);
    }
    return [...participants.values()];
  }

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      let rows = saved?.participants;
      if (!Array.isArray(rows) && Array.isArray(saved?.names)) {
        rows = saved.names.map(name => ({ name }));
      }
      if (Array.isArray(rows) && Array.isArray(saved?.winners)) {
        return {
          participants: normalizeParticipants(rows),
          winners: saved.winners.filter(item => item && typeof item.name === 'string'
            && item.name && Number.isFinite(new Date(item.date).getTime()))
            .map(({ name, company, date }) => ({ name: cleanCell(name), company: cleanCell(company), date })),
          folderName: typeof saved.folderName === 'string' ? saved.folderName : null,
          configured: true
        };
      }
    } catch {
      $('storage-warning').hidden = false;
    }
    return { participants: [], winners: [], folderName: null, configured: false };
  }

  const state = loadState();

  function saveState() {
    try {
      const { participants, winners, folderName } = state;
      localStorage.setItem(storageKey, JSON.stringify({ participants, winners, folderName }));
    } catch {
      $('storage-warning').hidden = false;
    }
  }

  function replaceRoster(participants, source) {
    state.participants = participants;
    state.folderName = source;
    state.configured = true;

    // Older records may only have a name. Fill in the company when there is one clear match.
    const companiesByName = new Map();
    for (const { name, company } of participants) {
      companiesByName.set(name, companiesByName.has(name) ? '' : company);
    }
    state.winners = state.winners.map(winner => ({
      ...winner,
      company: winner.company || companiesByName.get(winner.name) || ''
    }));
    saveState();
    showResult();
  }

  function eligibleParticipants() {
    const previousWinners = new Set(state.winners.map(participantKey));
    const previousNames = new Set(state.winners.map(winner => winner.name));
    const previousNamesWithoutCompany = new Set(state.winners.filter(winner => !winner.company).map(winner => winner.name));
    return state.participants.filter(participant => {
      if (!participant.company) return !previousNames.has(participant.name);
      return !previousNamesWithoutCompany.has(participant.name) && !previousWinners.has(participantKey(participant));
    });
  }

  function updateControls() {
    const eligible = eligibleParticipants().length;
    drawButton.disabled = isDrawing || isLoadingFolder || (state.participants.length > 0 && eligible === 0);
    uploadRosterButton.disabled = isDrawing || isLoadingFolder;
    openRosterButton.disabled = isDrawing || isLoadingFolder;
    openHistoryButton.disabled = isDrawing || isLoadingFolder;
    $('read-folder').hidden = !folderAvailable;

    let label = state.winners.length ? '再抽一位' : '开始抽奖';
    if (isLoadingFolder) label = '正在读取人员名单…';
    else if (isDrawing) label = '开奖滚动中…';
    else if (state.participants.length === 0) label = '添加参与名单';
    else if (eligible === 0) label = '本轮已抽完';
    $('draw-label').textContent = label;
  }

  function displayName(name) {
    screenName.textContent = name;
    screenName.classList.toggle('is-long', name.length > 9);
  }

  function setPhase(phase, label, { name, company = '' }, message = '') {
    stage.dataset.phase = phase;
    $('screen-label').textContent = label;
    displayName(name);
    const revealedCompany = phase === 'revealed' ? company : '';
    screenCompany.textContent = revealedCompany;
    screenCompany.hidden = !revealedCompany;
    speechMessage.textContent = message;
    speechBubble.hidden = !message;
  }

  function stopCelebration() {
    window.clearTimeout(celebrationTimer);
    stage.classList.remove('is-celebrating');
    confetti.replaceChildren();
  }

  function celebrate() {
    if (reducedMotion.matches) return;

    const count = stage.clientWidth < 500 ? 34 : 48;
    const maxDuration = 2500;
    const maxDelay = 420;
    const pieces = document.createDocumentFragment();
    confetti.style.setProperty('--drop', (confetti.clientHeight + 24) + 'px');

    for (let index = 0; index < count; index += 1) {
      const piece = document.createElement('span');
      piece.style.setProperty('--start', ((index + Math.random()) / count * 100) + '%');
      piece.style.setProperty('--drift', (Math.random() * 150 - 75) + 'px');
      piece.style.setProperty('--twist', (index % 2 ? 540 : -540) + 'deg');
      piece.style.setProperty('--duration', (maxDuration - Math.random() * 850) + 'ms');
      piece.style.setProperty('--delay', (Math.random() * maxDelay) + 'ms');
      pieces.append(piece);
    }

    confetti.replaceChildren(pieces);
    stage.classList.add('is-celebrating');
    celebrationTimer = window.setTimeout(stopCelebration, maxDuration + maxDelay);
  }

  function showResult(animate = false) {
    stopCelebration();
    const winner = state.winners.at(-1);
    if (!winner) {
      setPhase('idle', '幸运嘉宾', { name: '等待开奖' });
      $('draw-announcement').textContent = '';
      return;
    }
    const message = celebrationMessages[(state.winners.length - 1) % celebrationMessages.length];
    setPhase('revealed', '幸运嘉宾', winner, message);
    const identity = winner.company ? winner.name + '，' + winner.company : winner.name;
    $('draw-announcement').textContent = '中奖嘉宾 ' + identity + '。' + message;
    if (animate) celebrate();
  }

  function draw() {
    if (isDrawing || isLoadingFolder) return;
    if (state.participants.length === 0) {
      openRoster();
      return;
    }

    const eligible = eligibleParticipants();
    const winner = pickWinner(eligible);
    if (winner === null) return;

    isDrawing = true;
    stopCelebration();
    let messageIndex = 0;
    const messageDuration = 1120;
    const duration = messageDuration * rollingMessages.length;
    const start = performance.now();
    const scrollNames = !reducedMotion.matches;
    let previousIndex = -1;
    let nameTimer;

    function scrollName() {
      let nextIndex = Math.floor(Math.random() * eligible.length);
      if (nextIndex === previousIndex) nextIndex = (nextIndex + 1) % eligible.length;
      previousIndex = nextIndex;
      displayName(eligible[nextIndex].name);
      const progress = Math.min((performance.now() - start) / duration, 1);
      nameTimer = window.setTimeout(scrollName, 75 + 230 * progress ** 4);
    }

    setPhase('rolling', '正在抽取', scrollNames ? eligible[0] : { name: '抽取中' }, rollingMessages[0]);
    $('draw-announcement').textContent = '抽奖开始。' + rollingMessages[0];
    updateControls();
    if (scrollNames) scrollName();

    const messageTimer = window.setInterval(() => {
      messageIndex += 1;
      if (messageIndex < rollingMessages.length) {
        speechMessage.textContent = rollingMessages[messageIndex];
        return;
      }

      window.clearInterval(messageTimer);
      window.clearTimeout(nameTimer);
      state.winners.push({ ...winner, date: new Date().toISOString() });
      saveState();
      isDrawing = false;
      showResult(true);
      updateControls();
    }, messageDuration);
  }

  function renderHistory() {
    const list = $('history-list');
    const fragment = document.createDocumentFragment();
    for (const result of state.winners.slice().reverse()) {
      const item = document.createElement('li');
      const row = document.createElement('div');
      row.className = 'history-row';
      const person = document.createElement('div');
      person.className = 'history-person';
      const name = document.createElement('strong');
      name.textContent = result.name;
      person.append(name);
      if (result.company) {
        const company = document.createElement('span');
        company.className = 'history-company';
        company.textContent = result.company;
        person.append(company);
      }
      const time = document.createElement('time');
      time.dateTime = result.date;
      time.textContent = dateFormat.format(new Date(result.date));
      row.append(person, time);
      item.append(row);
      fragment.append(item);
    }
    list.replaceChildren(fragment);
    list.hidden = state.winners.length === 0;
    $('history-empty').hidden = !list.hidden;
    $('open-reset').hidden = list.hidden;
  }

  function currentDraftParticipants() {
    if (rosterInput.value === draftText) return draftParticipants;
    const rows = rosterInput.value.split(/\r?\n/).flatMap(line => {
      const [name, company] = line.split('\t', 2);
      return company === undefined ? parseParticipants(name).map(value => ({ name: value })) : [{ name, company }];
    });
    return normalizeParticipants(rows);
  }

  function updateRosterCount() {
    $('roster-count').textContent = '共 ' + currentDraftParticipants().length + ' 人';
  }

  function useDraft(participants, source = null) {
    draftParticipants = participants;
    draftFolder = source;
    rosterInput.value = participants.map(({ name, company }) => company ? name + '\t' + company : name).join('\n');
    draftText = rosterInput.value;
    updateRosterCount();
  }

  function setImportStatus(message = '', error = false) {
    const status = $('import-status');
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle('is-error', error);
  }

  function setFolderNotice(message = '') {
    const notice = $('folder-notice');
    notice.textContent = message;
    notice.hidden = !message;
  }

  function openRoster() {
    useDraft(state.participants, state.folderName);
    folderChoice.hidden = true;
    setImportStatus();
    rosterDialog.showModal();
  }

  function setImporting(active) {
    isImporting = active;
    $('choose-excel').disabled = active;
    $('read-folder').disabled = active;
    $('save-roster').disabled = active;
    folderFile.disabled = active;
    rosterInput.readOnly = active;
  }

  async function getFolderFiles() {
    const response = await fetch(rosterApi, { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) throw new Error('暂时无法读取人员名单文件夹。');
    return await response.json();
  }

  async function readExcel(blob) {
    const participants = normalizeParticipants(await window.RosterXlsx.readParticipants(blob));
    if (participants.length === 0) throw new Error('未找到姓名。请在 Excel 里检查“姓名”一列。');
    return participants;
  }

  async function readFolderFile(name) {
    const response = await fetch(rosterApi + '/' + encodeURIComponent(name), { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) throw new Error('无法读取该 Excel 文件，请检查文件是否仍在人员名单文件夹。');
    return await readExcel(await response.blob());
  }

  async function importDraft(loadRoster, fileName) {
    setImportStatus('正在读取 Excel…');
    setImporting(true);
    try {
      const { participants, source } = await loadRoster();
      useDraft(participants, source);
      setImportStatus('已读取 ' + participants.length + ' 人。保存后将替换当前参与名单。');
    } catch (error) {
      setImportStatus(error.message || ('无法读取 ' + fileName), true);
    } finally {
      setImporting(false);
    }
  }

  async function selectFolderFile() {
    if (isImporting) return;
    setImportStatus('正在查找 Excel 文件…');
    setImporting(true);
    try {
      const files = await getFolderFiles();
      if (files.length === 0) {
        folderChoice.hidden = true;
        setImportStatus('请先把 .xlsx 文件放入项目的「人员名单」文件夹。');
      } else if (files.length === 1) {
        folderChoice.hidden = true;
        await importDraft(async () => ({ participants: await readFolderFile(files[0]), source: files[0] }), files[0]);
      } else {
        folderFile.replaceChildren(new Option('请选择文件', ''), ...files.map(name => new Option(name, name)));
        folderChoice.hidden = false;
        setImportStatus();
      }
    } catch (error) {
      setImportStatus(error.message, true);
    } finally {
      setImporting(false);
    }
  }

  async function autoLoadFolder() {
    if (!folderAvailable || (state.configured && !state.folderName)) return;
    isLoadingFolder = true;
    updateControls();
    let source = state.folderName;
    try {
      const files = await getFolderFiles();
      if (!source && files.length === 1) source = files[0];
      if (!source) return;
      const participants = await readFolderFile(source);
      replaceRoster(participants, source);
    } catch (error) {
      if (source) setFolderNotice('未能更新文件夹名单。' + error.message);
    } finally {
      isLoadingFolder = false;
      updateControls();
    }
  }

  $('roster-form').addEventListener('submit', event => {
    event.preventDefault();
    if (isImporting) return;
    replaceRoster(currentDraftParticipants(), rosterInput.value === draftText ? draftFolder : null);
    setFolderNotice();
    updateControls();
    rosterDialog.close();
  });
  openRosterButton.addEventListener('click', openRoster);
  rosterInput.addEventListener('input', updateRosterCount);
  for (const button of [uploadRosterButton, $('choose-excel')]) {
    button.addEventListener('click', () => excelFile.click());
  }
  excelFile.addEventListener('change', () => {
    const file = excelFile.files[0];
    excelFile.value = '';
    if (!file || isDrawing || isLoadingFolder || isImporting) return;
    if (!rosterDialog.open) openRoster();
    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      setImportStatus('请选择 .xlsx 格式的 Excel 文件。', true);
      return;
    }
    void importDraft(async () => ({ participants: await readExcel(file), source: null }), file.name);
  });
  $('read-folder').addEventListener('click', selectFolderFile);
  folderFile.addEventListener('change', () => {
    const name = folderFile.value;
    if (name) void importDraft(async () => ({ participants: await readFolderFile(name), source: name }), name);
  });
  rosterDialog.addEventListener('cancel', event => {
    if (isImporting) event.preventDefault();
  });
  openHistoryButton.addEventListener('click', () => {
    renderHistory();
    historyDialog.showModal();
  });
  $('open-reset').addEventListener('click', () => resetDialog.showModal());
  $('confirm-reset').addEventListener('click', () => {
    state.winners = [];
    saveState();
    resetDialog.close();
    historyDialog.close();
    showResult();
    updateControls();
    (drawButton.disabled ? openRosterButton : drawButton).focus();
  });
  document.querySelectorAll('[data-close]').forEach(button => {
    button.addEventListener('click', () => {
      if (button.closest('dialog') === rosterDialog && isImporting) return;
      button.closest('dialog').close();
    });
  });
  drawButton.addEventListener('click', draw);

  showResult();
  updateControls();
  void autoLoadFolder();
})();
