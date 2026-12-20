/* ===== 界面与交互 =====
   三大导航：工作台（导入 → 对话预演 → 报告与留存）／报告汇总（列表·详情·两两对比）／API 接口（模型搭配使用） */
(function () {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt = (iso) => { if (!iso) return '—'; const d = new Date(iso); if (isNaN(d.getTime())) return '—'; try { return d.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}); } catch(e){ return '—'; } };
  const dimName = (id) => (Engine.DIMENSIONS.find(d => d.id === id) || {name:id}).name;
  const ORDER = ['setup','rehearse','report'];
  const NAV = ['workbench','summary','api'];
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const PRESETS = [
    { id:'custom', name:'自定义 / OpenAI 兼容', endpoint:'', model:'' },
    { id:'openai', name:'OpenAI', endpoint:'https://api.openai.com/v1/chat/completions', model:'gpt-4o-mini' },
    { id:'deepseek', name:'DeepSeek', endpoint:'https://api.deepseek.com/v1/chat/completions', model:'deepseek-chat' },
    { id:'moonshot', name:'Moonshot 月之暗面', endpoint:'https://api.moonshot.cn/v1/chat/completions', model:'moonshot-v1-8k' },
    { id:'zhipu', name:'智谱 GLM', endpoint:'https://open.bigmodel.cn/api/paas/v4/chat/completions', model:'glm-4-flash' },
    { id:'qwen', name:'通义千问（兼容模式）', endpoint:'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', model:'qwen-plus' },
    { id:'ollama', name:'Ollama 本地模型', endpoint:'http://localhost:11434/v1/chat/completions', model:'qwen2.5:7b' }
  ];

  let current = null;          // 进行中的预演 { session, state, q, ctx, work }
  let workReport = null;       // 工作台阶段 03 显示的报告
  let selected = [];           // 报告汇总里勾选的两份报告 id
  let viewing = null;          // 当前查看（高亮白边）的报告 id
  let compareData = null;      // 最近一次对比结果
  let confirmCb = null;
  let netOnline = (typeof navigator === 'undefined' || navigator.onLine !== false);

  /* ---------- 通用反馈 ---------- */
  function toast(msg, kind) {
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    $('#toastWrap').appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateX(20px)'; setTimeout(()=>el.remove(),250); }, 3600);
  }
  function status(text, ok) {
    $('#statusLine').innerHTML = '<span class="state-dot' + (ok === false ? ' off' : '') + '"></span><span>' + esc(text) + '</span>';
  }
  function confirmBox(title, text, cb) {
    $('#confirmTitle').textContent = title; $('#confirmText').textContent = text;
    // 每次打开都还原确认按钮，避免沿用上一处（如"结束并出报告"）的文字与配色
    const yes = $('#confirmYes'); yes.textContent = '确认'; yes.className = 'btn danger';
    $('#confirmMask').classList.remove('hidden'); confirmCb = cb;
  }
  $('#confirmNo').onclick = () => { $('#confirmMask').classList.add('hidden'); confirmCb = null; };
  $('#confirmYes').onclick = () => { $('#confirmMask').classList.add('hidden'); if (confirmCb) confirmCb(); confirmCb = null; };
  function emptyBlock(title, desc, btnText, btnId) {
    return `<div class="empty"><svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2"><rect x="10" y="16" width="44" height="34" rx="5"/><path d="M10 26h44M20 36h12M20 44h24"/><circle cx="46" cy="44" r="7"/></svg><h3>${esc(title)}</h3><p>${esc(desc)}</p>${btnText?`<button class="btn small primary" id="${btnId}">${esc(btnText)}</button>`:''}</div>`;
  }
  function showWorkReportEmpty() {
    $('#workReportEmpty').innerHTML = emptyBlock('还没有本次报告','完成一场预演后，这里会出现评分、建议、问题清单，并保存完整对话与评价记录。','去导入与设置','btnGoSetupEmpty');
    $('#btnGoSetupEmpty').onclick = () => stage('setup');
  }
  function download(name, text, type) {
    const b = new Blob([text], {type:type||'text/plain;charset=utf-8'});
    const u = URL.createObjectURL(b); const a = document.createElement('a');
    a.href = u; a.download = name; document.body.appendChild(a); a.click();
    setTimeout(()=>{ URL.revokeObjectURL(u); a.remove(); }, 500);
  }

  /* ---------- 导航、阶段与切换过渡 ---------- */
  let activeView = 'workbench', activeStage = 'setup';
  let navTimer = null, stageTimer = null, pendingView = null, pendingStage = null;

  function pulseBar() {
    const b = $('#transitionBar'); if (!b) return;
    b.classList.remove('run'); void b.offsetWidth; b.classList.add('run');
  }
  function moveIndicator(view) {
    const b = $$('.nav-item').filter(x => x.dataset.view === (view || activeView))[0];
    const ind = $('#navIndicator'); if (!b || !ind) return;
    ind.style.width = b.offsetWidth + 'px';
    ind.style.transform = 'translateX(' + b.offsetLeft + 'px)';
  }
  window.addEventListener('resize', () => moveIndicator());

  function applyView(view) {
    $$('.view').forEach(v => v.classList.remove('leaving'));
    $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
    activeView = view;
    if (view === 'summary') renderSummary();
    if (view === 'api') renderApi();
    if (view === 'workbench') renderEngineState();
  }
  function goto(view) {
    if (NAV.indexOf(view) < 0) return;
    // 过渡中再次点击：先立即结算上一轮，避免状态竞态
    if (navTimer) { clearTimeout(navTimer); navTimer = null; if (pendingView) applyView(pendingView); pendingView = null; }
    if (view === activeView) { moveIndicator(view); return; }
    const dir = NAV.indexOf(view) > NAV.indexOf(activeView) ? 1 : -1;
    $('#main').style.setProperty('--dir', dir);
    $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    moveIndicator(view); pulseBar();
    const cur = $('#view-' + activeView);
    if (cur && !reduceMotion) cur.classList.add('leaving');
    pendingView = view;
    navTimer = setTimeout(() => {
      navTimer = null; applyView(view); pendingView = null;
      window.scrollTo({top:0,behavior:'smooth'});
    }, reduceMotion ? 0 : 190);
  }
  $('#nav').addEventListener('click', e => { const b = e.target.closest('.nav-item'); if (b) goto(b.dataset.view); });
  $('#engineBadge').onclick = () => goto('api');
  document.addEventListener('click', e => { const b = e.target.closest('[data-goto-view]'); if (b) goto(b.dataset.gotoView); });

  function applyStage(name) {
    $$('.stage-view').forEach(v => v.classList.remove('leaving'));
    $$('.stage-view').forEach(v => v.classList.toggle('active', v.id === 'stage-' + name));
    activeStage = name;
  }
  function stage(name) {
    if (ORDER.indexOf(name) < 0) return;
    if (stageTimer) { clearTimeout(stageTimer); stageTimer = null; if (pendingStage) applyStage(pendingStage); pendingStage = null; }
    if (name === activeStage) return;
    const dir = ORDER.indexOf(name) > ORDER.indexOf(activeStage) ? 1 : -1;
    $('#view-workbench').style.setProperty('--sdir', dir);
    $$('.stage').forEach(b => {
      const n = b.dataset.stage;
      b.classList.toggle('active', n === name);
      b.classList.toggle('done', ORDER.indexOf(n) < ORDER.indexOf(name));
    });
    pulseBar();
    const cur = $('#stage-' + activeStage);
    if (cur && !reduceMotion) cur.classList.add('leaving');
    pendingStage = name;
    stageTimer = setTimeout(() => {
      stageTimer = null; applyStage(name); pendingStage = null;
      window.scrollTo({top:0,behavior:'smooth'});
    }, reduceMotion ? 0 : 170);
  }
  $$('.stage').forEach(b => b.onclick = () => {
    const n = b.dataset.stage;
    if (n === 'rehearse' && !current) { toast('先在阶段 01 导入讲稿并开始预演', 'warn'); return; }
    if (n === 'report' && !workReport) { toast('还没有本次报告，先完成一场预演', 'warn'); return; }
    stage(n);
  });

  /* ---------- 首页封面与账号 ---------- */
  let authMode = 'login';
  function entered() { try { return sessionStorage.getItem('ro_entered') === '1'; } catch(e) { return false; } }
  function flash(msg) { try { sessionStorage.setItem('ro_flash', msg); } catch(e) {} }
  function authErr(msg) { const e = $('#authErr'); if (e) { e.textContent = msg; e.classList.remove('hidden'); } }
  /* 登录/注册成功后原地切换账号态，不做整页 reload：
     避免浏览器存储受限（内存兜底）或换来源打开时，刚注册的账号在重载后"消失" */
  function applyAuthState(msg) {
    const u = Store.currentUser();
    if (!u) return;
    try { sessionStorage.setItem('ro_entered','1'); } catch(e) {}
    current = null; workReport = null; selected = []; compareData = null; viewing = null;
    $('#chatScroll').innerHTML = '';
    setComposer(false);
    renderForgotList(); renderAuth();
    $('#userChip').classList.remove('hidden');
    $('#userName').textContent = u.username;
    $('#userAvatar').textContent = u.username.slice(0,1).toUpperCase();
    refreshAccountViews();
    restoreOngoing();
    if (msg) toast(msg);
    enterApp('workbench');
  }
  function refreshAccountViews() {
    renderSetup(); renderApi(); renderRailEmpty(); renderEngineState(); apiChatEmpty(); renderSummary();
    $('#workReportBody').classList.add('hidden');
    showWorkReportEmpty();
    checking = false; hideCheck();
    renderAboutBody();
  }

  function renderAuth(mode, keepUser) {
    authMode = mode || authMode || 'login';
    const u = Store.currentUser(), body = $('#authBody');
    $$('.auth-tab').forEach(b => b.classList.toggle('active', b.dataset.mode === authMode));
    $('#authTabs').classList.toggle('hidden', !!u);
    $('#forgotCorner').classList.toggle('hidden', !!u);
    if (u) { $('#forgotPanel').classList.add('hidden'); $('#btnForgotCorner').classList.remove('active'); $('#cover').classList.remove('forgot-open'); }
    const err = '<div class="auth-error hidden" id="authErr"></div>';
    const uVal = keepUser ? esc(keepUser) : '';
    if (u) {
      $('#authTitle').textContent = '欢迎回来';
      $('#authDesc').textContent = '你的分析报告和对话记录已按账号单独保存';
      const st = Store.stats();
      body.innerHTML = `<div class="auth-welcome"><div class="wa">${esc(u.username.slice(0,1).toUpperCase())}</div><div><strong>${esc(u.username)}</strong><span>已登录 · 本机账号库</span></div></div>
        <div class="auth-metrics"><div><b>${st.reports}</b><span>分析报告</span></div><div><b>${st.records}</b><span>对话轮次</span></div><div><b>${st.works}</b><span>作品</span></div></div>
        <button class="btn primary auth-submit" id="btnAuthEnter">进入工作台</button>
        <div class="btn-row" style="margin-top:10px"><button class="btn ghost small" id="btnAuthLogout" style="flex:1">退出登录</button></div>`;
      $('#btnAuthEnter').onclick = () => enterApp('workbench');
      $('#btnAuthLogout').onclick = doLogout;
      return;
    }
    const qopts = Store.questions().map(q => `<option value="${q.id}">${esc(q.text)}</option>`).join('');
    if (authMode === 'register') {
      $('#authTitle').textContent = '注册账号';
      $('#authDesc').textContent = '创建后会为你单独保存所有报告与对话记录';
      body.innerHTML = `<label class="auth-field"><span>账号</span><input id="aUser" type="text" value="${uVal}" placeholder="中英文、数字或邮箱，2–40 字符" autocomplete="username"></label>
        <label class="auth-field"><span>密码</span><input id="aPass" type="password" placeholder="至少 6 位" autocomplete="new-password"></label>
        <label class="auth-field"><span>确认密码</span><input id="aPass2" type="password" placeholder="再输入一次" autocomplete="new-password"></label>
        <label class="auth-field"><span>安保问题（用于找回密码）</span><select id="aQuestion">${qopts}</select></label>
        <label class="auth-field"><span>问题答案</span><input id="aAnswer" type="text" placeholder="例如：张建国"></label>
        ${err}<button class="btn primary auth-submit" id="btnAuthRegister">注册并创建我的数据空间</button>`;
      $('#btnAuthRegister').onclick = doRegister;
    } else {
      $('#authTitle').textContent = '登录账号';
      $('#authDesc').textContent = '每个账号拥有独立的分析报告与对话记录';
      body.innerHTML = `<label class="auth-field"><span>账号</span><input id="aUser" type="text" value="${uVal}" placeholder="你的账号" autocomplete="username"></label>
        <label class="auth-field"><span>密码</span><input id="aPass" type="password" placeholder="你的密码" autocomplete="current-password"></label>
        ${err}<button class="btn primary auth-submit" id="btnAuthLogin">登录并进入工作台</button>`;
      $('#btnAuthLogin').onclick = doLogin;
    }
    const enter = (fn) => { const u = $('#aUser'); if (u) u.addEventListener('keydown', e => { if (e.key === 'Enter') fn(); }); };
    enter(authMode === 'register' ? doRegister : doLogin);
  }

  /* ---------- 右下角：忘记密码（独立面板，显示安保题目） ---------- */
  function forgotErr(msg) { const e = $('#fErr'); if (e) { e.textContent = msg; e.classList.remove('hidden'); } }
  function renderForgotList() {
    $('#fqList').innerHTML = '<span>可选题目类型</span>' +
      Store.questions().map(q => `<i>${esc(q.text)}</i>`).join('');
  }
  function showForgotQuestion() {
    const name = $('#fUser').value.trim();
    const r = name ? Store.securityQuestion(name) : { ok:false, error:'' };
    $('#fqBox').classList.toggle('hit', !!r.ok);
    $('#fqText').textContent = r.ok ? r.questionText
      : (name ? '未找到该账号：' + r.error : '输入账号后显示题目');
    const e = $('#fErr'); if (e) e.classList.add('hidden');
  }
  function toggleForgot(force) {
    const p = $('#forgotPanel');
    const open = force === undefined ? p.classList.contains('hidden') : force;
    p.classList.toggle('hidden', !open);
    $('#btnForgotCorner').classList.toggle('active', open);
    $('#cover').classList.toggle('forgot-open', open);
    if (open) {
      if ($('#aUser') && $('#aUser').value) $('#fUser').value = $('#aUser').value;
      showForgotQuestion();
      setTimeout(() => { try { $('#fUser').focus(); } catch (e) {} }, 60);
    }
  }
  function doForgotReset() {
    const name = $('#fUser').value;
    const r = Store.resetPassword(name, $('#fAnswer').value, $('#fNewPass').value);
    if (!r.ok) return forgotErr(r.error);
    toggleForgot(false);
    renderAuth('login', name);
    toast('密码已重置，请用新密码登录');
  }
  $('#btnForgotCorner').onclick = () => toggleForgot();
  $('#btnForgotClose').onclick = () => toggleForgot(false);
  $('#btnForgotBack').onclick = () => { toggleForgot(false); renderAuth('login'); };
  $('#fUser').addEventListener('input', showForgotQuestion);
  $('#btnForgotReset').onclick = doForgotReset;
  ['#fUser','#fAnswer','#fNewPass'].forEach(s => $(s).addEventListener('keydown', e => { if (e.key === 'Enter') doForgotReset(); }));

  $('#authTabs').addEventListener('click', e => {
    const b = e.target.closest('.auth-tab'); if (!b) return;
    const keep = $('#aUser') ? $('#aUser').value : '';
    toggleForgot(false);
    renderAuth(b.dataset.mode, keep);
  });
  function doLogin() {
    const r = Store.login($('#aUser').value, $('#aPass').value);
    if (!r.ok) return authErr(r.error);
    applyAuthState('登录成功，欢迎回来，' + r.user.username);
  }
  function doRegister() {
    if ($('#aPass').value !== $('#aPass2').value) return authErr('两次输入的密码不一致');
    const r = Store.register({ username:$('#aUser').value, password:$('#aPass').value,
      questionId:$('#aQuestion').value, answer:$('#aAnswer').value });
    if (!r.ok) return authErr(r.error);
    applyAuthState('注册成功，已为 ' + r.user.username + ' 创建独立的数据空间');
  }
  function doLogout() {
    Store.logout();
    try { sessionStorage.removeItem('ro_entered'); } catch(e) {}
    current = null; workReport = null; selected = []; compareData = null; viewing = null;
    $('#chatScroll').innerHTML = '';
    setComposer(false);
    $('#userChip').classList.add('hidden');
    refreshAccountViews(); renderAuth('login'); showCover();
    toast('已退出登录');
  }
  $('#btnLogout').onclick = doLogout;

  function enterApp(view) {
    if (!Store.currentUser()) { toast('请先登录或注册账号', 'warn'); toggleForgot(false); renderAuth('login'); return; }
    const c = $('#cover');
    if (c.classList.contains('hidden')) { goto(view); return; }
    try { sessionStorage.setItem('ro_entered','1'); } catch(e) {}
    c.classList.remove('in','entering'); c.classList.add('out');
    document.body.classList.remove('cover-mode');
    setTimeout(() => { c.classList.add('hidden'); c.classList.remove('out'); }, reduceMotion ? 0 : 560);
    goto(view);
    moveIndicator(view);
    window.scrollTo({top:0,behavior:'smooth'});
    showOnboarding();
  }
  function showCover() {
    const c = $('#cover');
    renderAuth();
    c.classList.remove('out','hidden'); c.classList.add('in','entering');
    document.body.classList.add('cover-mode');
    window.scrollTo({top:0,behavior:'smooth'});
    setTimeout(() => c.classList.remove('in','entering'), reduceMotion ? 0 : 900);
  }
  $('#btnEnter').onclick = () => enterApp('workbench');
  $('#btnCoverReports').onclick = () => enterApp('summary');
  $('#btnCoverApi').onclick = () => enterApp('api');
  $('#btnHome').onclick = showCover;

  /* ---------- 模型配置 ---------- */
  function apiCfg() { return Store.engine() || null; }
  function chatCfg() { const c = apiCfg(); return c && c.enabled !== false && c.useChat ? c : null; }
  function analysisCfg() { const c = apiCfg(); return c && c.enabled !== false && c.useAnalysis ? c : null; }
  function renderEngineState() {
    const c = apiCfg(), on = !!(c && c.enabled !== false);
    const label = on ? ('模型评审 · ' + (c.model || '')) : '本地评审引擎';
    $('#engineLabel').textContent = label;
    $('#engineBadge').querySelector('.dot').classList.toggle('off', !on);
    $('#engineStateTitle').textContent = on ? ('模型已接入 · ' + (c.model || '未指定模型')) : '本地评审引擎（离线可用）';
    $('#engineStateDesc').textContent = on
      ? ('当前用于：' + [c.useChat?'预演对话':'', c.useAnalysis?'分析对话过程':''].filter(Boolean).join(' + ') + '。接口失败会自动降级本地引擎，已输入内容不丢失。')
      : '题库 + 讲稿关键词注入 + 启发式评分，断网也能完整走通预演。可在「API 接口」接入其他大模型，用于预演对话或分析对话过程，两者可搭配使用。';
    const tag = $('#apiStateTag'); if (tag) tag.textContent = on ? (netOnline?'已启用':'已启用 · 当前离线') : '未启用';
    const desc = $('#engineStateDesc');
    if (desc && !netOnline) desc.textContent = on
      ? '当前离线：模型接口暂不可调用，已自动切换本地评审引擎；导入、预演、报告与导出全部照常可用，联网后自动恢复。'
      : '题库 + 讲稿关键词注入 + 启发式评分，当前离线也能完整走通预演；联网后可在「API 接口」接入其他大模型。';
  }

  /* ---------- 网络状态：断网反馈与全阶段降级 ---------- */
  function renderNetState(changed) {
    const b = $('#netBadge'); if (!b) return;
    b.classList.toggle('offline', !netOnline);
    $('#netLabel').textContent = netOnline ? '在线' : '离线 · 本地可用';
    b.title = netOnline ? '网络正常：可调用第三方模型接口' : '网络已断开：本地引擎与本机数据照常可用，模型接口暂不可用';
    renderEngineState(); renderModelDisplay();
    if (changed) toast(netOnline ? '网络已恢复，模型接口可重新调用' : '网络已断开：已切换本地引擎，导入 / 预演 / 报告 / 导出不受影响', netOnline ? '' : 'warn');
  }
  window.addEventListener('offline', () => { netOnline = false; renderNetState(true); });
  window.addEventListener('online',  () => { netOnline = true;  renderNetState(true); });
  function friendlyNetError(e) {
    if (!netOnline) return '网络已断开，已由本地引擎接管';
    if (e && e.name === 'AbortError') return '接口超时，已由本地引擎接管';
    const m = e && e.message ? e.message : '未知错误';
    if (/Failed to fetch|NetworkError|Network request failed|ERR_/i.test(m)) return '网络连接失败，已由本地引擎接管';
    return '接口失败（' + m + '），已由本地引擎接管';
  }
  function modelCfg(kind) {
    if (!netOnline) return null;                 // 断网一律走本地，不发会卡住的请求
    return kind === 'chat' ? chatCfg() : analysisCfg();
  }

  /* ---------- 工作台 01：导入与设置 ---------- */
  function renderSetup() {
    const sel = $('#fPersona');
    if (!sel.options.length) sel.innerHTML = Engine.PERSONAS.map(p => `<option value="${p.id}">${p.name} — ${p.style}</option>`).join('');
    const lv = $('#fLevel');
    if (!lv.options.length) lv.innerHTML = Engine.LEVELS.map(l => `<option value="${l.n}">L${l.n} · ${l.name}</option>`).join('');
    $('#fPreset').innerHTML = PRESETS.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    updateScriptStat(); renderEngineState();
  }
  function fillSetup(w) {
    $('#fTitle').value = w.title || ''; $('#fShape').value = w.shape || '桌面应用';
    $('#fSummary').value = w.summary || ''; $('#fTargetUser').value = w.targetUser || '';
    $('#fPain').value = w.painMoment || ''; $('#fScript').value = w.script || '';
    $('#fileName').textContent = w.isDemo ? '示例作品自带讲稿' : '未选择文件';
    updateScriptStat();
  }
  function updateScriptStat() {
    const n = $('#fScript').value.length;
    $('#scriptStat').textContent = n + ' 字' + (n && n < 120 ? '（偏短，可能无法通过合理性检测）' : '');
  }
  $('#fScript').addEventListener('input', updateScriptStat);
  $('#fRounds').addEventListener('input', e => $('#roundVal').textContent = e.target.value);
  $('#btnFillDemoScript').onclick = () => {
    const w = Store.seedDemo(); fillSetup(w); toast('已载入示例作品与讲稿，可直接开始预演');
  };
  $('#btnPickFile').onclick = () => $('#fileInput').click();
  $('#fileInput').addEventListener('change', e => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 512 * 1024) { toast('文件超过 512KB，请精简后再导入', 'error'); e.target.value=''; return; }
    if (!/\.(txt|md|markdown)$/i.test(f.name)) { toast('仅支持 .txt / .md 讲稿文件', 'error'); e.target.value=''; return; }
    const rd = new FileReader();
    rd.onload = () => { $('#fScript').value = String(rd.result || ''); $('#fileName').textContent = f.name; updateScriptStat(); toast('讲稿导入成功'); };
    rd.onerror = () => toast('读取文件失败，请改用粘贴方式', 'error');
    rd.readAsText(f, 'utf-8');
    e.target.value = '';
  });
  function setupError(msg) { const e = $('#setupError'); e.className = 'inline-error'; e.textContent = msg; }
  let checking = false;
  function showCheckCard(html, cls) { const e = $('#setupError'); e.className = 'check-card ' + cls; e.innerHTML = html; }
  function hideCheck() { const e = $('#setupError'); e.className = 'inline-error hidden'; e.innerHTML = ''; }
  $('#btnStart').onclick = startRehearsal;

  /* 提交后先做本地合理性检测：内容无意义就不开始对话，避免空转追问浪费 token */
  function startRehearsal() {
    if (checking) return;
    const ctx = { title:$('#fTitle').value.trim(), shape:$('#fShape').value,
      summary:$('#fSummary').value.trim(), targetUser:$('#fTargetUser').value.trim(),
      painMoment:$('#fPain').value.trim(), script:$('#fScript').value.trim(), persona:$('#fPersona').value };
    if (!ctx.title) { setupError('请先填作品名称'); $('#fTitle').focus(); return; }
    checking = true;
    showCheckCard('<div class="cc-head"><b>正在检测作品信息与讲稿合理性…</b><span>本地检测 · 不消耗模型 token</span></div><div class="cc-meter"><i style="width:35%"></i></div>', 'running');
    setTimeout(() => {
      const c = Engine.validateSetup(ctx);
      checking = false;
      const stat = `讲稿 ${c.stats.chars} 字 · 中文实词 ${c.stats.han} 字 · 成句 ${c.stats.sentences} 句 · 主题词 ${c.stats.topics} 个 · 与作品信息关联 ${c.stats.link}%`;
      if (!c.ok) {
        showCheckCard(`<div class="cc-head"><b>合理性检测未通过</b><span class="cc-score fail">${c.score} 分 · 合理性${c.level}</span></div>
          <p class="cc-lead">为避免无意义追问浪费 token，本场<b>不会开始对话</b>。请按下面的建议改完，再点「进入对话预演」。</p>
          <ul class="cc-list">${c.issues.map(i => `<li><b>${esc(i.text)}</b><span>${esc(i.hint)}</span></li>`).join('')}</ul>
          <div class="cc-stats">${stat}</div>`, 'fail');
        toast('合理性检测未通过（' + c.score + ' 分），已阻止开始对话', 'error');
        $('#fScript').focus();
        return;
      }
      const p = Engine.workProfile(ctx);
      showCheckCard(`<div class="cc-head"><b>合理性检测通过</b><span class="cc-score pass">${c.score} 分 · 合理性${c.level}</span></div>
        <p class="cc-lead">主题可辨识，评委将按「${esc(p.tagLabels.join(' / ') || '通用')}」等角度，逐维追问 2–3 题，并依据每轮回答实时调整难度与切入角度。</p>
        <div class="cc-stats">${stat}</div>`, 'pass');
      toast('合理性检测通过（' + c.score + ' 分），评委开始准备提问');
      setTimeout(() => { hideCheck(); beginRehearsal(ctx); }, 520);
    }, 360);
  }

  function beginRehearsal(ctx) {
    const persona = ctx.persona;
    const work = Store.works.add({ title:ctx.title, shape:ctx.shape, summary:ctx.summary,
      targetUser:ctx.targetUser, painMoment:ctx.painMoment, script:ctx.script });
    const cfgRounds = Math.max(9, Math.min(24, Number($('#fRounds').value) || 14));
    const startLevel = Number($('#fLevel').value) || 1;
    const p = Engine.PERSONAS.find(x => x.id === persona) || Engine.PERSONAS[0];
    const session = Store.sessions.add({ workId:work.id, persona, personaName:p.name,
      maxRounds:cfgRounds, startLevel, status:'ongoing', round:0, level:startLevel, state:null, currentQ:null });
    current = { session, work,
      ctx: Object.assign({}, ctx, { analysis:Engine.analyzeScript(ctx.script) }),
      state: Engine.createState(startLevel, cfgRounds), q:null };
    workReport = null;
    persist();
    $('#chatScroll').innerHTML = '';
    stage('rehearse');
    toast(netOnline ? '预演开始，评委正在按作品主题组织第一个问题' : '当前离线：预演由本地评审引擎接管，流程不受影响', netOnline ? '' : 'warn');
    askNext();
  }

  /* ---------- 工作台 02：对话式预演 ---------- */
  function persist() {
    if (!current) return;
    Store.sessions.update(current.session.id, { round:current.state.round, level:current.state.level,
      state:current.state, currentQ:current.q, status:current.session.status });
  }
  function renderRail() {
    if (!current) return;
    const s = current.state, se = current.session;
    $('#railWork').textContent = current.work.title;
    $('#railPersona').textContent = se.personaName;
    $('#railRound').textContent = Math.min(s.round + (current.q?1:0), se.maxRounds) + ' / ' + se.maxRounds;
    $('#railLevel').textContent = 'L' + s.level;
    $('#levelDesc').textContent = Engine.LEVELS[s.level-1].name + ' · ' + Engine.LEVELS[s.level-1].desc;
    $('#levelBar').innerHTML = Engine.LEVELS.map(l => `<i class="${l.n<=s.level?'on':''} ${l.n>=4&&l.n<=s.level?'hi':''}"></i>`).join('');
    const target = s.targetPerDim || 2;
    const dc = s.dimCount || {};
    const doneDims = Engine.DIMENSIONS.filter(d => (dc[d.id]||0) >= target).length;
    $('#railCover').textContent = doneDims + ' / 7 维达标';
    $('#coverList').innerHTML = Engine.DIMENSIONS.map(d => {
      const rows = Store.qa.where(q => q.sessionId === se.id && q.dimension === d.id);
      const v = rows.length ? Math.round(rows.reduce((a,b)=>a+b.score,0)/rows.length) : 0;
      const cnt = dc[d.id]||0;
      return `<div class="cover-row ${cnt>=target?'done':''}"><b>${d.id}</b><span class="bar"><i style="width:${v}%"></i></span><span>${v||'—'}</span><span class="dim-n">×${cnt}/${target}</span></div>`;
    }).join('');
    $('#chatTitle').textContent = current.work.title;
    $('#chatSub').textContent = se.personaName + ' · ' + se.maxRounds + ' 轮 · 每维 ' + target + ' 题 · 起始 L' + se.startLevel;
    const live = se.status === 'ongoing' && !!current.q;
    $('#chatBadge').textContent = se.status === 'done' ? '已结束' : live ? '追问中' : '思考中';
    $('#chatBadge').classList.toggle('live', live);
  }
  function bubble(who, meta, text, evalHtml) {
    const div = document.createElement('div');
    div.className = 'msg ' + who;
    div.innerHTML = `<div class="avatar">${who==='judge'?'评委':'我'}</div><div class="bubble">${meta?`<div class="meta">${meta}</div>`:''}<div class="q-text">${esc(text)}</div>${evalHtml||''}</div>`;
    $('#chatScroll').appendChild(div);
    $('#chatScroll').scrollTop = $('#chatScroll').scrollHeight;
    return div;
  }
  function typing(show) {
    const old = $('#typingEl'); if (old) old.remove();
    if (!show) return;
    const d = document.createElement('div'); d.className='msg judge'; d.id='typingEl';
    d.innerHTML = '<div class="avatar">评委</div><div class="bubble"><div class="typing"><i></i><i></i><i></i></div></div>';
    $('#chatScroll').appendChild(d); $('#chatScroll').scrollTop = $('#chatScroll').scrollHeight;
  }
  function setComposer(enabled, hint) {
    $('#answerInput').disabled = !enabled; $('#btnSubmit').disabled = !enabled; $('#btnSkip').disabled = !enabled;
    $('#composerHint').textContent = hint || '';
    if (enabled) $('#answerInput').focus();
  }
  async function askNext() {
    if (!current || current.session.status === 'done') return;
    renderRail();
    if (Engine.shouldEnd(current.state, current.session.maxRounds)) { finish(); return; }
    typing(true); status('评委正在组织问题…'); setComposer(false, '评委正在提问');
    const cfg = modelCfg('chat');
    const res = await Engine.nextQuestion(current.state, current.ctx, cfg);
    typing(false);
    if (res.error) { toast(friendlyNetError({message:res.error}), 'warn'); status('接口失败，已降级本地引擎', false); }
    else if (!netOnline) status('当前离线 · 本地评审引擎接管', false);
    else status(cfg ? '模型评审引擎在线（预演对话）' : '本地评审引擎运行中');
    current.q = res.q;
    persist();
    const meta = `<span>第 ${current.state.round+1} 轮</span><span class="lv">L${res.q.level} ${Engine.LEVELS[res.q.level-1].name}</span><span>${esc(res.q.dimension)} ${esc(dimName(res.q.dimension))}</span>`;
    const hint = res.q.hint ? `<div class="eval"><b>提示：</b>${esc(res.q.hint)}</div>` : '';
    bubble('judge', meta, res.q.question, hint);
    renderRail();
    setComposer(true, res.q.hint ? '已降低难度，可参考上方提示作答' : '请作答，Ctrl + Enter 提交');
  }
  async function submitAnswer(skipped) {
    if (!current || !current.q || current.session.status !== 'ongoing') return;
    const input = $('#answerInput');
    const answer = skipped ? '' : input.value.trim();
    if (!skipped && !answer) { toast('回答不能为空，或点「这题答不上来，跳过」', 'error'); input.focus(); return; }
    bubble('user', '', skipped ? '（跳过本题，未作答）' : answer);
    input.value = ''; $('#answerStat').textContent = '0 字';
    setComposer(false, '评委正在评估你的回答…'); status('评估中…');
    const q = current.q, cfg = modelCfg('chat');
    const res = await Engine.evaluate(answer, q, current.ctx, cfg);
    if (res.error) { toast(friendlyNetError({message:res.error}), 'warn'); status('接口失败，已降级本地引擎', false); }
    else if (!netOnline) status('当前离线 · 本地评价完成', false);
    const ev = res.ev;
    const last = $('#chatScroll').lastElementChild;
    if (last && last.classList.contains('msg')) {
      const evalDiv = document.createElement('div'); evalDiv.className = 'eval';
      evalDiv.innerHTML = `<b>评委短评：</b>${esc(ev.comment)}`;
      last.querySelector('.bubble').appendChild(evalDiv);
    }
    Store.qa.add({ sessionId:current.session.id, round:current.state.round+1, dimension:q.dimension,
      level:q.level, question:q.question, answer, score:ev.score, comment:ev.comment,
      hit:ev.hit, miss:ev.miss, reason:ev.reason });
    const prevLevel = current.state.level;
    current.state = Engine.decide(current.state, q, ev);
    current.q = null;
    persist();
    if (current.state.level > prevLevel) toast('回答扎实，评委提升了难度', 'warn');
    else if (current.state.level < prevLevel) toast('依据不足，评委降低了难度并给出提示', 'warn');
    renderRail();
    await askNext();
  }
  $('#btnSubmit').onclick = () => submitAnswer(false);
  $('#btnSkip').onclick = () => submitAnswer(true);
  $('#answerInput').addEventListener('input', e => $('#answerStat').textContent = e.target.value.length + ' 字');
  $('#answerInput').addEventListener('keydown', e => { if (e.ctrlKey && e.key === 'Enter') submitAnswer(false); });
  $('#btnEndEarly').onclick = () => {
    if (!current || current.session.status === 'done') { toast('当前没有进行中的预演', 'warn'); return; }
    confirmBox('结束本场预演？','结束后会立即生成评分报告与建议，并保存本场对话与评价记录。', finish);
    $('#confirmYes').textContent = '结束并出报告'; $('#confirmYes').className = 'btn primary';
  };
  function finish() {
    if (!current) return;
    const qa = Store.qa.where(q => q.sessionId === current.session.id).sort((a,b)=>a.round-b.round);
    if (!qa.length) { toast('还没有问答，无法生成报告', 'warn'); return; }
    const rep = Engine.buildReport(current.session, qa);
    const row = Store.reports.add({ sessionId:current.session.id, total:rep.total, grade:rep.grade,
      dimensions:rep.dimensions, strengths:rep.strengths, weaknesses:rep.weaknesses,
      suggestions:rep.suggestions, questionList:rep.questionList,
      dialogue: qa.map(q => ({ round:q.round, dimension:q.dimension, level:q.level, question:q.question,
        answer:q.answer, score:q.score, comment:q.comment, hit:q.hit||[], miss:q.miss||[], reason:q.reason||'' })) });
    current.session.status = 'done'; persist();
    setComposer(false, '本场预演已结束');
    status('已生成评估报告');
    toast('预演结束，评分报告与对话记录已保存');
    renderRail();
    renderWorkReport(row);
    stage('report');
  }

  /* ---------- 工作台 03：本次报告与留存 ---------- */
  function qlHtml(list, suggestions) {
    return list.map((q,i) => {
      const cls = q.score < 40 ? 'low' : q.score < 70 ? 'mid' : 'high';
      return `<div class="ql-item"><div class="ql-head"><span class="ql-idx">Q${i+1}</span><span class="ql-dim">${esc(q.dimension)} ${esc(dimName(q.dimension))} · L${q.level}</span><span class="ql-q">${esc(q.question)}</span><span class="ql-score ${cls}">${q.score}</span></div><div class="ql-body"><div class="blk"><div class="lbl">你的回答</div><div class="ans">${esc(q.answer||'（未作答）')}</div></div><div class="blk"><div class="lbl">评委短评</div>${esc(q.comment)}</div>${(q.miss&&q.miss.length)?`<div class="blk"><div class="lbl">缺失或含糊的要点</div><div class="miss">${esc(q.miss.join('、'))}</div></div>`:''}${q.score<70?`<div class="blk"><div class="lbl">改进建议</div><div class="advice">${esc((suggestions||[]).find(x=>x.indexOf(dimName(q.dimension))>=0)||'结合讲稿补充具体依据、数据或例子，再练一次该维度。')}</div></div>`:''}</div></div>`;
    }).join('');
  }
  function dimRowsHtml(dims) {
    return Engine.DIMENSIONS.map(d => {
      const v = dims[d.id] ? dims[d.id].score : 0;
      const cls = v < 40 ? 'low' : v < 70 ? 'mid' : '';
      return `<div class="dim-row"><div class="dr-name"><b>${d.id}</b>${d.name}${dims[d.id]&&!dims[d.id].covered?' · 未覆盖':''}</div><div class="dr-track"><i class="${cls}" style="width:${v}%"></i></div><div class="dr-val">${v}</div></div>`;
    }).join('');
  }
  function recordHtml(row) {
    const d = row.dialogue || row.questionList || [];
    if (!d.length) return '<p class="muted small">本场没有留存对话。</p>';
    return d.map((q,i) => `<div class="rec-item"><div class="rec-head"><span class="ql-idx">${i+1}</span><b>L${q.level} · ${esc(dimName(q.dimension))}</b><span class="ql-score ${q.score<40?'low':q.score<70?'mid':'high'}">${q.score}</span></div><div class="rec-q">问：${esc(q.question)}</div><div class="rec-a">答：${esc(q.answer||'（跳过，未作答）')}</div><div class="rec-e">评委短评：${esc(q.comment||'—')}${(q.miss&&q.miss.length)?'　｜　缺失：'+esc(q.miss.join('、')):''}</div></div>`).join('');
  }
  function renderWorkReport(row) {
    workReport = row;
    const s = Store.sessions.get(row.sessionId); const w = s ? Store.works.get(s.workId) : null;
    $('#workReportEmpty').innerHTML = '';
    $('#workReportBody').classList.remove('hidden');
    $('#workReportMeta').textContent = `${w?w.title:'未命名作品'} · ${esc(s?s.personaName:'')} · ${fmt(row.createdAt)} · ${row.questionList.length} 轮问答`;
    $('#workScoreNum').textContent = row.total;
    $('#workScoreRing').style.background = `conic-gradient(var(--primary) ${row.total*3.6}deg, var(--surface-3) ${row.total*3.6}deg)`;
    $('#workScoreGrade').textContent = row.grade;
    $('#workDimScores').innerHTML = dimRowsHtml(row.dimensions);
    const list = (id, arr) => { $(id).innerHTML = (arr||[]).length ? arr.map(x=>`<li>${esc(x)}</li>`).join('') : '<li class="muted">暂无</li>'; };
    list('#workStrengths', row.strengths); list('#workWeaknesses', row.weaknesses);
    $('#workSuggestions').innerHTML = (row.suggestions||[]).map((x,i)=>`<li data-n="${i+1}">${esc(x.replace(/^\d+\.\s*/,''))}</li>`).join('') || '<li class="muted">暂无</li>';
    $('#workQlCount').textContent = row.questionList.length + ' 条';
    $('#workQuestionList').innerHTML = qlHtml(row.questionList, row.suggestions);
    $$('#workQuestionList .ql-head').forEach(h => h.onclick = () => h.parentElement.classList.toggle('open'));
    $('#recordBox').innerHTML = '<div class="record-title">完整对话与评价记录（已保存）</div>' + recordHtml(row);
    $('#recordBox').classList.add('hidden');
    $('#btnToggleRecord').textContent = '查看完整对话记录';
  }
  $('#btnToggleRecord').onclick = () => {
    const b = $('#recordBox'), open = !b.classList.contains('hidden');
    b.classList.toggle('hidden', open);
    $('#btnToggleRecord').textContent = open ? '查看完整对话记录' : '收起对话记录';
  };
  function reportMarkdown(row) {
    const s = Store.sessions.get(row.sessionId); const w = s ? Store.works.get(s.workId) : null;
    let md = `# 演示预演官 · 评估报告\n\n作品：${w?w.title:'—'}\n评委：${s?s.personaName:'—'}\n时间：${fmt(row.createdAt)}\n总分：**${row.total}/100**\n结论：${row.grade}\n\n## 维度得分\n\n| 维度 | 得分 | 权重 |\n|---|---|---|\n`;
    Engine.DIMENSIONS.forEach(d => md += `| ${d.id} ${d.name} | ${row.dimensions[d.id]?row.dimensions[d.id].score:0} | ${Math.round(d.weight*100)}% |\n`);
    md += `\n## 问题清单与对话记录\n\n`;
    row.questionList.forEach((q,i) => md += `### Q${i+1} [${q.dimension} L${q.level}] ${q.score}分\n\n问：${q.question}\n\n答：${q.answer||'（未作答）'}\n\n短评：${q.comment}\n\n缺失：${(q.miss||[]).join('、')||'—'}\n\n`);
    md += `\n## 答得较稳\n\n` + (row.strengths||[]).map(x=>'- '+x).join('\n');
    md += `\n\n## 主要短板\n\n` + (row.weaknesses||[]).map(x=>'- '+x).join('\n');
    md += `\n\n## 改进建议\n\n` + (row.suggestions||[]).map(x=>'- '+x.replace(/^\d+\.\s*/,'')).join('\n') + '\n';
    return md;
  }
  $('#btnExportWork').onclick = () => {
    if (!workReport) { toast('暂无本次报告可导出', 'warn'); return; }
    download('预演评估报告.md', reportMarkdown(workReport), 'text/markdown;charset=utf-8'); toast('报告已导出');
  };
  $('#btnWorkAgain').onclick = () => { stage('setup'); toast('可以改设置后，再预演一次'); };
  $('#btnGoSummary').onclick = () => goto('summary');

  /* ---------- 报告汇总：列表 / 详情 / 两两对比 ---------- */
  function reportWork(r) {
    const s = Store.sessions.get(r.sessionId);
    return s ? Store.works.get(s.workId) : null;
  }
  function reportTitle(r) { const w = reportWork(r); return w ? w.title : '未命名作品'; }
  function reportMeta(r) {
    const s = Store.sessions.get(r.sessionId);
    return { persona: s ? s.personaName : '—', date: fmt(r.createdAt || (s&&s.createdAt)) };
  }
  function sortedReports() {
    return Store.reports.all().slice().sort((a,b) => (b.createdAt||'').localeCompare(a.createdAt||''));
  }
  function filterBounds() {
    const lo = parseFloat($('#fMinScore').value), hi = parseFloat($('#fMaxScore').value);
    return { lo: isNaN(lo) ? null : Math.max(0,Math.min(100,lo)), hi: isNaN(hi) ? null : Math.max(0,Math.min(100,hi)) };
  }
  function setFilter(lo, hi, tag) {
    $('#fMinScore').value = lo == null ? '' : lo;
    $('#fMaxScore').value = hi == null ? '' : hi;
    $$('#filterQuick .chip').forEach(c => c.classList.toggle('active', c.dataset.filter === tag));
    renderSummary();
  }
  function filteredReports() {
    const b = filterBounds();
    return sortedReports().filter(r => (b.lo == null || r.total >= b.lo) && (b.hi == null || r.total <= b.hi));
  }
  function groupReports(rows) {
    const map = new Map();
    rows.forEach(r => {
      const w = reportWork(r);
      // 按「同一个应用演示」归类：以作品名称为准，同一作品多次预演归为一个集合
      const title = w ? (w.title || '未命名作品') : (r.title || '未命名作品');
      const key = 'title:' + title.trim();
      if (!map.has(key)) map.set(key, { key, title, shape: w ? (w.shape||'其他可安装形态') : '其他可安装形态', rows: [] });
      map.get(key).rows.push(r);
    });
    return Array.from(map.values()).sort((a,b) => (b.rows[0].createdAt||'').localeCompare(a.rows[0].createdAt||''));
  }
  const SET_LINES = `<svg class="set-lines" viewBox="0 0 250 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <g stroke="#fff" stroke-opacity=".16" stroke-width="1"><path d="M0 40h250M0 80h250M0 120h250M0 160h250M50 0v200M100 0v200M150 0v200M200 0v200"/></g>
    <path d="M-10 170C60 150 90 60 150 70S220 140 260 60" fill="none" stroke="#fff" stroke-opacity=".32" stroke-width="1.5"/>
    <circle cx="150" cy="70" r="4" fill="#fff" fill-opacity=".55"/><circle cx="150" cy="70" r="11" fill="none" stroke="#fff" stroke-opacity=".28"/>
    <path d="M-10 190C70 180 100 100 170 105S230 165 260 100" fill="none" stroke="#fff" stroke-opacity=".2" stroke-dasharray="6 8"/>
  </svg>`;
  function cardHtml(r) {
    const m = reportMeta(r), on = selected.indexOf(r.id) >= 0, v = viewing === r.id;
    return `<div class="summary-card ${v?'viewing':''} ${on?'picked':''}" data-id="${r.id}">
      ${v?'<span class="view-flag">✓ 当前查看</span>':''}
      <label class="sum-check"><input type="checkbox" data-pick="${r.id}" ${on?'checked':''}><span>选入对比</span></label>
      <div class="sum-top"><strong>${esc(reportTitle(r))}</strong><span class="sum-score">${r.total}</span></div>
      <div class="muted small">${esc(m.date)} · ${esc(m.persona)} · ${r.questionList.length} 轮问答</div>
      <div class="sum-grade">${esc(r.grade)}</div>
      <div class="card-actions"><button class="btn small ghost" data-view-report="${r.id}">查看报告</button><button class="btn small ghost rep-del" data-del-report="${r.id}">删除报告</button></div>
    </div>`;
  }
  function setHtml(g, i) {
    const rs = g.rows, avg = Math.round(rs.reduce((s,r)=>s+r.total,0)/rs.length);
    const best = Math.max.apply(null, rs.map(r=>r.total));
    const bars = rs.slice(0,8).map(r => `<i class="${r.total===best?'best':''}" style="height:${Math.max(6,Math.round(r.total/100*30))}px" title="${r.total} 分"></i>`).join('');
    return `<div class="set-wrap" data-set="${esc(g.key)}">
      <div class="set-cover v${(i%4)+1}">${SET_LINES}
        <div class="set-cover-top"><span>${esc(g.shape)}</span><span>${rs.length} 份报告</span></div>
        <div class="set-avatar">${esc((g.title||'作').slice(0,1).toUpperCase())}</div>
        <h3>${esc(g.title)}</h3>
        <p>平均 ${avg} 分 · 最高 ${best} 分<br>最近 ${esc(fmt(rs[0].createdAt))}</p>
        <div class="set-bars">${bars}</div>
        <div class="set-actions"><button class="set-again" data-rehearse="${esc(g.key)}" title="用该应用的信息开始新一轮预演">↻ 再次预演</button><button class="set-toggle" data-toggle="${esc(g.key)}">收起报告 ↑</button></div>
      </div>
      <div class="set-reports" data-reports="${esc(g.key)}">${rs.map(cardHtml).join('')}</div>
    </div>`;
  }
  function renderSummary() {
    const all = sortedReports(), rows = filteredReports(), groups = groupReports(rows);
    const box = $('#summaryList');
    const u = Store.currentUser(), st = Store.stats();
    const sb = $('#scopeBanner');
    sb.classList.remove('hidden');
    sb.innerHTML = `<span class="state-dot"></span><span>当前账号 <b>${esc(u ? u.username : '未登录')}</b> 的专属数据</span>
      <span class="sb-stats"><span>分析报告 <b>${st.reports}</b> 份</span><span>对话与评价记录 <b>${st.records}</b> 轮</span><span>作品 <b>${st.works}</b> 个</span></span>`;
    $('#filterStat').textContent = `共 ${all.length} 份报告 · 当前显示 ${rows.length} 份 · ${groups.length} 个应用集合`;
    if (!all.length) {
      box.innerHTML = emptyBlock('还没有报告记录','完成一场预演后，报告、对话与评价记录会保存在这里，并按同一个应用演示归类。','去工作台开始预演','btnSummaryStart');
      $('#btnSummaryStart').onclick = () => { goto('workbench'); stage('setup'); };
      return;
    }
    if (!rows.length) {
      box.innerHTML = emptyBlock('没有符合条件的报告','当前分数区间内没有报告。换个区间，或点「全部」查看所有应用集合。','显示全部报告','btnFilterReset');
      $('#btnFilterReset').onclick = () => setFilter(null, null, 'all');
      return;
    }
    box.innerHTML = groups.map(setHtml).join('');
    $$('#summaryList [data-pick]').forEach(c => {
      c.onchange = (e) => { e.stopPropagation(); pickReport(c.dataset.pick, c.checked); };
      c.onclick = (e) => e.stopPropagation();
    });
    $$('#summaryList [data-view-report]').forEach(b => b.onclick = (e) => { e.stopPropagation(); openReport(b.dataset.viewReport); });
    $$('#summaryList .summary-card').forEach(el => el.onclick = () => openReport(el.dataset.id));
    $$('#summaryList [data-toggle]').forEach(b => b.onclick = () => {
      const box2 = $$('#summaryList [data-reports]').filter(x => x.dataset.reports === b.dataset.toggle)[0];
      if (!box2) return;
      const collapsed = box2.classList.toggle('collapsed');
      b.textContent = collapsed ? '展开报告 ↓' : '收起报告 ↑';
    });
    $$('#summaryList [data-rehearse]').forEach(b => b.onclick = (e) => { e.stopPropagation(); rehearseAgain(b.dataset.rehearse); });
    $$('#summaryList [data-del-report]').forEach(b => b.onclick = (e) => { e.stopPropagation(); deleteReport(b.dataset.delReport); });
    updateSelectionUI(); renderModelDisplay();
  }
  /* 选择态局部刷新：不重建列表，勾选/查看时页面不跳动 */
  function updateSelectionUI() {
    $$('#summaryList .summary-card').forEach(el => {
      const id = el.dataset.id, on = selected.indexOf(id) >= 0, v = viewing === id;
      el.classList.toggle('picked', on); el.classList.toggle('viewing', v);
      const c = el.querySelector('[data-pick]'); if (c) c.checked = on;
      let flag = el.querySelector('.view-flag');
      if (v && !flag) { flag = document.createElement('span'); flag.className = 'view-flag'; flag.textContent = '✓ 当前查看'; el.appendChild(flag); }
      if (!v && flag) flag.remove();
    });
    $('#selectHint').textContent = selected.length
      ? ('已选 ' + selected.length + ' / 2 份报告：' + selected.map(id => { const r = Store.reports.get(id); return r ? reportTitle(r) : ''; }).filter(Boolean).join('、'))
      : (viewing ? '点任意报告可高亮查看，勾选两份可对比进步与共性缺点' : '勾选两份报告，点「对比选中报告」查看进步与共性缺点');
  }
  function openReport(id) {
    const r = Store.reports.get(id); if (!r) { toast('报告数据已变化，请刷新后重试', 'warn'); return; }
    viewing = id; updateSelectionUI(); renderDetail(r);
  }
  function pickReport(id, on) {
    if (on) {
      if (selected.length >= 2) { toast('最多只能选两份报告进行对比', 'warn'); updateSelectionUI(); return; }
      if (selected.indexOf(id) < 0) selected.push(id);
    } else selected = selected.filter(x => x !== id);
    updateSelectionUI();
  }

  /* 按应用集合「再次预演」：自动填好基本信息、讲稿与上场预演配置，再跳到工作台 */
  function rehearseAgain(key) {
    const g = groupReports(sortedReports()).find(x => x.key === key);
    if (!g) { toast('该应用集合已变化，请刷新后重试', 'warn'); renderSummary(); return; }
    const ws = g.rows.map(reportWork).filter(Boolean)
      .sort((a,b) => (b.createdAt||'').localeCompare(a.createdAt||''));
    const w = ws[0] || { title:g.title, shape:g.shape, summary:'', targetUser:'', painMoment:'', script:'' };
    fillSetup(w);
    const s = Store.sessions.get(g.rows[0].sessionId);
    if (s) {
      if (s.persona && $$('#fPersona option').some(o => o.value === s.persona)) $('#fPersona').value = s.persona;
      if (s.startLevel) $('#fLevel').value = s.startLevel;
      if (s.maxRounds) { const r = Math.max(9, Math.min(24, Number(s.maxRounds) || 14)); $('#fRounds').value = r; $('#roundVal').textContent = r; }
    }
    // 上一场若仍未结束，先标记结束，避免新预演与残留会话混淆
    if (current && current.session.status === 'ongoing') Store.sessions.update(current.session.id, { status:'done' });
    current = null;
    hideCheck();
    enterApp('workbench');
    stage('setup');
    window.scrollTo({top:0,behavior:'smooth'});
    toast('已填好「' + (w.title || '该应用') + '」的基本信息、讲稿与上场设置，可改设置后开始新一轮预演');
  }

  /* 删除单份报告：连同该场问答与会话一起清理，不影响同一应用的其它报告 */
  function deleteReport(id) {
    const r = Store.reports.get(id);
    if (!r) { toast('报告已不存在，列表将刷新', 'warn'); renderSummary(); return; }
    const title = reportTitle(r), date = reportMeta(r).date;
    confirmBox('删除这份报告？',
      '将删除「' + title + ' · ' + date + '」的评分报告与该场对话记录；同一应用的其它报告、作品信息与账号数据不受影响。此操作不可撤销。',
      () => {
        if (r.sessionId) Store.removeSession(r.sessionId);
        Store.reports.remove(id);   // 兜底：sessionId 缺失时也能删掉
        selected = selected.filter(x => x !== id);
        if (viewing === id) { viewing = null; $('#detailBox').classList.add('hidden'); }
        if (compareData && ((compareData.a && compareData.a.id === id) || (compareData.b && compareData.b.id === id))) {
          compareData = null; $('#compareBox').classList.add('hidden');
        }
        $('#aiAnalysisBox').classList.add('hidden');
        if (workReport && workReport.id === id) {
          workReport = null; $('#workReportBody').classList.add('hidden'); showWorkReportEmpty();
        }
        renderSummary();
        toast('已删除报告：' + title);
      });
  }

  $('#btnClearSel').onclick = () => {
    selected = []; viewing = null;
    $('#detailBox').classList.add('hidden');
    updateSelectionUI(); toast('已清除选择');
  };
  ['fMinScore','fMaxScore'].forEach(id => $('#'+id).addEventListener('input', () => {
    $$('#filterQuick .chip').forEach(c => c.classList.remove('active'));
    renderSummary();
  }));
  $('#filterQuick').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    const f = b.dataset.filter;
    if (f === 'all') setFilter(null,null,'all');
    else if (f === '60') setFilter(60,null,'60');
    else if (f === '75') setFilter(75,null,'75');
    else if (f === '60-80') setFilter(60,80,'60-80');
  });
  $('#btnCompare').onclick = () => {
    if (selected.length !== 2) { toast('请勾选两份报告', 'error'); return; }
    let a = Store.reports.get(selected[0]), b = Store.reports.get(selected[1]);
    if (!a || !b) { toast('报告数据已变化，请重新选择', 'error'); selected = []; renderSummary(); return; }
    if ((a.createdAt||'') > (b.createdAt||'')) { const t = a; a = b; b = t; }  // a=较早, b=较晚
    compareData = computeCompare(a, b);
    renderCompare(compareData);
    $('#detailBox').classList.add('hidden');
    $('#compareBox').scrollIntoView({behavior:'smooth',block:'start'});
  };
  function computeCompare(a, b) {
    const dims = Engine.DIMENSIONS.map(d => {
      const x = a.dimensions[d.id] || {score:0,covered:false}, y = b.dimensions[d.id] || {score:0,covered:false};
      return { id:d.id, name:d.name, a:x.score, b:y.score, delta:y.score-x.score,
               ca:x.covered, cb:y.covered };
    });
    const improved = dims.filter(x=>x.delta>=10).sort((x,y)=>y.delta-x.delta);
    const declined = dims.filter(x=>x.delta<=-10).sort((x,y)=>x.delta-y.delta);
    const commonWeak = dims.filter(x=>x.a<70 && x.b<70);
    const commonStrong = dims.filter(x=>x.a>=70 && x.b>=70);
    const missA = new Set((a.questionList||[]).flatMap(q=>q.miss||[]));
    const missB = new Set((b.questionList||[]).flatMap(q=>q.miss||[]));
    const commonMiss = Array.from(missA).filter(x=>missB.has(x)).slice(0,8);
    const stat = (r) => {
      const qs = r.questionList||[];
      return { rounds:qs.length, avg: qs.length?Math.round(qs.reduce((s,q)=>s+q.score,0)/qs.length):0,
        skips: qs.filter(q=>!q.answer).length, chars: qs.reduce((s,q)=>s+(q.answer||'').length,0),
        maxLevel: qs.reduce((s,q)=>Math.max(s,q.level||1),1) };
    };
    const sa = stat(a), sb = stat(b);
    const conclusion = (() => {
      const d = b.total - a.total;
      const up = d>0 ? `总分提升 ${d} 分` : d<0 ? `总分下降 ${-d} 分` : '总分持平';
      const p1 = improved.length ? `进步集中在 ${improved.slice(0,2).map(x=>x.name+'（+'+x.delta+'）').join('、')}` : '暂未出现明显进步维度';
      const p2 = commonWeak.length ? `两次都偏弱的共性缺点是 ${commonWeak.slice(0,3).map(x=>x.name).join('、')}` : '两次没有共同的低分维度';
      const p3 = commonMiss.length ? `反复出现的缺失要点：${commonMiss.slice(0,3).join('、')}` : '没有重复出现的缺失要点';
      return `${up}。${p1}；${p2}；${p3}。下一场建议优先补 ${(commonWeak[0]||declined[0]||dims.slice().sort((x,y)=>x.b-y.b)[0]).name}。`;
    })();
    return { a, b, dims, improved, declined, commonWeak, commonStrong, commonMiss, sa, sb, conclusion };
  }
  function renderCompare(c) {
    const box = $('#compareBox');
    const delta = c.b.total - c.a.total;
    box.innerHTML = `<div class="card-head"><h3>两份报告对比分析</h3><span class="tag">${delta>=0?'进步 +'+delta:'变化 '+delta} 分</span></div>
      <div class="cmp-head"><div><span class="cmp-label">A · 较早</span><strong>${esc(reportTitle(c.a))}</strong><span class="cmp-score">${c.a.total} 分</span><span class="muted small">${fmt(c.a.createdAt)}</span></div>
      <span class="cmp-arrow">→</span>
      <div><span class="cmp-label">B · 较晚</span><strong>${esc(reportTitle(c.b))}</strong><span class="cmp-score">${c.b.total} 分</span><span class="muted small">${fmt(c.b.createdAt)}</span></div></div>
      <div class="cmp-grid">
        <div><h4>七维得分对比</h4>${c.dims.map(d=>`<div class="cmp-dim"><span class="cd-n">${esc(d.name)}</span><span class="cd-a" style="width:${d.a/2}%"></span><span class="cd-b" style="width:${d.b/2}%"></span><span class="cd-v">${d.a} → ${d.b} <b class="${d.delta>0?'up':d.delta<0?'down':''}">${d.delta>0?'+':''}${d.delta}</b></span></div>`).join('')}
          <p class="muted tiny">上条为 A（淡紫），下条为 B（亮紫），各占半宽表示 0–100 分。</p></div>
        <div>
          <h4>进步与退步</h4>
          <ul class="plain-list">${c.improved.length?c.improved.map(x=>`<li>↑ ${esc(x.name)} +${x.delta} 分</li>`).join(''):'<li>暂无明显进步维度</li>'}${c.declined.map(x=>`<li>↓ ${esc(x.name)} ${x.delta} 分</li>`).join('')}</ul>
          <h4>共性缺点（两次都 &lt;70）</h4>
          <ul class="plain-list">${c.commonWeak.length?c.commonWeak.map(x=>`<li>${esc(x.name)}：A ${x.a} / B ${x.b}${x.ca?'':'（A 未覆盖）'}${x.cb?'':'（B 未覆盖）'}</li>`).join(''):'<li>无共同低分维度</li>'}</ul>
          <h4>共同优势</h4>
          <ul class="plain-list">${c.commonStrong.length?c.commonStrong.map(x=>`<li>${esc(x.name)}：A ${x.a} / B ${x.b}</li>`).join(''):'<li>两次都没有稳定高分的维度</li>'}</ul>
          <h4>反复出现的缺失要点</h4>
          <ul class="plain-list">${c.commonMiss.length?c.commonMiss.map(x=>`<li>${esc(x)}</li>`).join(''):'<li>没有重复出现的缺失要点</li>'}</ul>
        </div>
      </div>
      <div class="cmp-stats"><span>轮数 <b>${c.sa.rounds} → ${c.sb.rounds}</b></span><span>平均得分 <b>${c.sa.avg} → ${c.sb.avg}</b></span><span>跳过题数 <b>${c.sa.skips} → ${c.sb.skips}</b></span><span>回答字数 <b>${c.sa.chars} → ${c.sb.chars}</b></span><span>最高难度 <b>L${c.sa.maxLevel} → L${c.sb.maxLevel}</b></span></div>
      <div class="cmp-conclusion"><b>结论：</b>${esc(c.conclusion)}</div>`;
    box.classList.remove('hidden');
  }
  function renderDetail(r) {
    const box = $('#detailBox');
    box.innerHTML = `<div class="card-head"><h3>报告详情 · ${esc(reportTitle(r))}</h3><span class="tag">${r.total} 分</span></div>
      <p class="muted small">${fmt(r.createdAt)} · ${esc(reportMeta(r).persona)} · ${r.questionList.length} 轮问答 · ${esc(r.grade)}</p>
      <h4>七维得分</h4>${dimRowsHtml(r.dimensions)}
      <h4>改进建议</h4><ul class="suggest-list">${(r.suggestions||[]).map((x,i)=>`<li data-n="${i+1}">${esc(x.replace(/^\d+\.\s*/,''))}</li>`).join('')}</ul>
      <h4>问题清单</h4><div class="ql-wrap">${qlHtml(r.questionList, r.suggestions)}</div>
      <h4>对话与评价记录</h4><div class="record-box">${recordHtml(r)}</div>`;
    $$('#detailBox .ql-head').forEach(h => h.onclick = () => h.parentElement.classList.toggle('open'));
    box.classList.remove('hidden');
    $('#compareBox').classList.add('hidden');
    box.scrollIntoView({behavior:'smooth',block:'start'});
  }
  function dialogueDigest(rows) {
    return rows.map(r => ({
      作品: reportTitle(r), 时间: fmt(r.createdAt), 总分: r.total, 等级: r.grade,
      维度: Engine.DIMENSIONS.map(d => ({ 维度:d.name, 得分:(r.dimensions[d.id]||{}).score||0 })),
      对话: (r.dialogue || r.questionList || []).map(q => ({ 轮次:q.round, 维度:dimName(q.dimension), 难度:'L'+q.level,
        问题:q.question, 回答:q.answer||'（跳过）', 得分:q.score, 短评:q.comment, 缺失:q.miss||[] }))
    }));
  }
  /* 当前使用模型展示（无模型 / 离线一律显示本地模型，不跳转导航） */
  function renderModelDisplay() {
    const c = apiCfg(), on = !!(c && c.enabled !== false);
    $('#modelName').textContent = on ? (c.model || '未命名模型') : '本地模型';
    const uses = on ? [c.useChat?'预演对话':'', c.useAnalysis?'分析对话过程':''].filter(Boolean).join(' + ') : '离线可用 · 本地评审引擎';
    $('#modelSub').textContent = !netOnline ? '当前离线 · 接口暂不可用，本地引擎接管' : uses;
    $('#mdDot').className = 'md-dot' + (!netOnline ? ' off' : on ? '' : ' local');
    const b = $('#btnAiAnalyze');
    if (b) { b.textContent = on && netOnline ? '用该模型分析对话过程' : '本地分析对话过程';
      b.title = on && netOnline ? ('用 ' + (c.model||'模型') + ' 做语义化复盘') : '当前使用本地模型，基于对话记录统计出结论'; }
  }
  function localAnalysis(rows, note) {
    const box = $('#aiAnalysisBox'); box.classList.remove('hidden');
    const rs = rows.slice().sort((a,b)=>(a.createdAt||'').localeCompare(b.createdAt||''));
    let html = `<div class="card-head"><h3>对话过程分析</h3><span class="tag">本地模型</span></div>`;
    html += note
      ? `<p class="muted small">${esc(note)}；以下结论由本机对话记录统计得出，全部功能照常可用。</p>`
      : `<p class="muted small">当前使用本地模型（未接入在线模型），结论由本机对话记录统计得出；联网并启用模型后可获得语义化复盘。</p>`;
    const stat = (r) => {
      const qs = r.questionList || [];
      const dims = Engine.DIMENSIONS.map(d => ({ name:d.name, score:(r.dimensions[d.id]||{}).score||0 })).sort((a,b)=>a.score-b.score);
      const miss = Array.from(new Set(qs.flatMap(q=>q.miss||[]))).slice(0,5);
      return { rounds:qs.length, avg: qs.length?Math.round(qs.reduce((s,q)=>s+q.score,0)/qs.length):0,
        skips:qs.filter(q=>!q.answer).length, maxLevel:qs.reduce((s,q)=>Math.max(s,q.level||1),1),
        low:dims.slice(0,3), miss };
    };
    const li = (s) => `<li>${esc(s)}</li>`;
    html += `<div class="ai-text">`;
    rs.forEach((r,i) => {
      const s = stat(r);
      html += `<p><b>${i+1}. ${esc(reportTitle(r))}（${r.total} 分）</b><br>
        ${s.rounds} 轮问答，平均 ${s.avg} 分，跳过 ${s.skips} 题，最高难度 L${s.maxLevel}。<br>
        最薄弱维度：${esc(s.low.map(x=>x.name+' '+x.score).join('、'))}。<br>
        ${s.miss.length?'反复出现的缺失要点：'+esc(s.miss.join('、')):'本场没有重复出现的缺失要点'}。</p>`;
    });
    const todo = [];
    if (rs.length >= 2) {
      const c = computeCompare(rs[0], rs[rs.length-1]);
      html += `<p><b>进步与共性缺点</b><br>${esc(c.conclusion)}</p>`;
      c.commonWeak.slice(0,3).forEach(x => todo.push('补强「' + x.name + '」：两次都低于 70 分'));
      c.commonMiss.slice(0,2).forEach(x => todo.push('讲清「' + x + '」：反复被判为缺失要点'));
    }
    const last = stat(rs[rs.length-1]);
    last.low.slice(0,3).forEach(x => { if (todo.length < 3) todo.push('重点准备「' + x.name + '」的追问（当前 ' + x.score + ' 分）'); });
    html += `<p><b>下一场最该练的三件事</b></p><ul class="plain-list">${(todo.length?todo.slice(0,3):['保持现有节奏，增加一轮高难度追问']).map(li).join('')}</ul>`;
    html += `</div><p class="muted small">分析对象：${rs.map(r=>esc(reportTitle(r))).join(' → ')}。本地对比结论仍以「两份报告对比分析」为准。</p>`;
    box.innerHTML = html;
    box.scrollIntoView({behavior:'smooth',block:'start'});
    toast('已用本地模型完成对话过程分析');
  }
  $('#btnAiAnalyze').onclick = async () => {
    let rows = selected.length ? selected.map(id=>Store.reports.get(id)).filter(Boolean) : [];
    if (!rows.length) rows = sortedReports().slice(0,1);
    if (!rows.length) { toast('还没有可分析的对话记录', 'warn'); return; }
    rows.sort((a,b)=>(a.createdAt||'').localeCompare(b.createdAt||''));
    const cfg = modelCfg('analysis');
    if (!cfg) { localAnalysis(rows, netOnline ? '' : '当前离线'); return; }   // 不跳转 API 导航
    const box = $('#aiAnalysisBox');
    box.classList.remove('hidden');
    box.innerHTML = `<div class="card-head"><h3>对话过程分析</h3><span class="tag">${esc(cfg.model||'模型')}</span></div><p class="muted small">正在用 ${esc(cfg.model||'模型')} 分析 ${rows.length} 场预演的对话与评价记录…</p>`;
    const sys = '你是「演示预演官」的复盘分析师。基于给出的预演对话与评价记录，用中文分点作答：1) 进步体现在哪里（写出具体维度、问题与回答证据）；2) 共性缺点与反复出现的缺失要点；3) 下一场预演最该练的三件事。每点都要带依据，不要空泛鼓励，不要编造记录里没有的内容。';
    const usr = '以下是预演记录（JSON）：\n' + JSON.stringify(dialogueDigest(rows)).slice(0, 16000);
    try {
      const text = await Engine.modelText(cfg, sys, usr);
      box.innerHTML = `<div class="card-head"><h3>对话过程分析</h3><span class="tag">${esc(cfg.model||'模型')}</span></div>
        <div class="ai-text">${esc(text).replace(/\n/g,'<br>')}</div>
        <p class="muted small">分析对象：${rows.map(r=>esc(reportTitle(r))).join(' → ')}。以上为模型生成的语义化补充，本地对比结论仍以「两份报告对比分析」为准。</p>`;
      toast('模型分析完成');
    } catch (e) {
      localAnalysis(rows, friendlyNetError(e));   // 断网/失败降级为本地统计，不卡退
    }
  };

  /* ---------- API 接口：配置、测试、自由对话 ---------- */
  function readApiForm() {
    return { preset:$('#fPreset').value, endpoint:$('#fEndpoint').value.trim(), key:$('#fKey').value.trim(),
      model:$('#fModel').value.trim(), useChat:$('#fUseChat').checked, useAnalysis:$('#fUseAnalysis').checked,
      enabled:$('#fEnabled').checked };
  }
  function renderApi() {
    const c = apiCfg();
    $('#fPreset').value = c ? (c.preset||'custom') : 'custom';
    $('#fEndpoint').value = c ? (c.endpoint||'') : '';
    $('#fKey').value = c ? (c.key||'') : '';
    $('#fModel').value = c ? (c.model||'') : '';
    $('#fUseChat').checked = c ? c.useChat !== false : true;
    $('#fUseAnalysis').checked = c ? c.useAnalysis !== false : true;
    $('#fEnabled').checked = !!(c && c.enabled !== false);
    $('#apiTestResult').textContent = '';
    renderEngineState();
  }
  $('#fPreset').onchange = () => {
    const p = PRESETS.find(x=>x.id===$('#fPreset').value);
    if (p && p.id !== 'custom') { $('#fEndpoint').value = p.endpoint; $('#fModel').value = p.model; }
    $('#apiTestResult').textContent = '';
  };
  function validApi(c, needKey) {
    if (!/^https?:\/\//.test(c.endpoint)) { toast('接口地址要以 http(s):// 开头', 'error'); return false; }
    if (needKey && !c.key) { toast('请填写 API Key（本地模型可填任意字符）', 'error'); return false; }
    return true;
  }
  $('#btnSaveApi').onclick = () => {
    const c = readApiForm();
    if (!c.enabled) { Store.clearEngine(); renderApi(); renderEngineState(); toast('已保存，当前使用本地评审引擎'); return; }
    if (!c.useChat && !c.useAnalysis) { toast('至少勾选一个用途，或取消启用', 'error'); return; }
    if (!validApi(c, true)) return;
    Store.setEngine(c); renderApi(); renderEngineState(); renderModelDisplay();
    toast('已启用：' + (c.model||'未指定模型') + '（' + [c.useChat?'预演对话':'', c.useAnalysis?'分析对话过程':''].filter(Boolean).join(' + ') + '）' + (netOnline?'':'；当前离线，联网后才会调用接口'));
  };
  $('#btnClearApi').onclick = () => {
    Store.clearEngine(); renderApi(); renderEngineState(); toast('已清除，回到本地评审引擎');
  };
  $('#btnTestApi').onclick = async () => {
    const c = readApiForm();
    if (!netOnline) { $('#apiTestResult').textContent = '当前离线：无法测试在线接口。配置已可保存在本机，联网后再测试；本地引擎不受影响。'; toast('当前离线，接口测试已跳过', 'warn'); return; }
    if (!/^https?:\/\//.test(c.endpoint)) { $('#apiTestResult').textContent = '请先填写以 http(s):// 开头的接口地址，或在「供应商预设」里选一个；本地引擎无需测试即可使用。'; toast('接口地址要以 http(s):// 开头', 'error'); return; }
    $('#apiTestResult').textContent = '正在连接…';
    $('#btnTestApi').disabled = true;
    const r = await Engine.testConnection(Object.assign({ key:c.key||'none', model:c.model }, c));
    $('#btnTestApi').disabled = false;
    $('#apiTestResult').textContent = r.ok ? ('连接成功 · ' + r.ms + ' ms · ' + r.preview) : ('连接失败 · ' + r.ms + ' ms · ' + r.error);
    toast(r.ok ? '连接成功' : '连接失败，请检查地址与密钥', r.ok ? '' : 'error');
  };
  function apiMsg(who, text) {
    const d = document.createElement('div');
    d.className = 'api-msg ' + who;
    d.innerHTML = '<b>' + (who==='me'?'我':'模型') + '</b><div>' + esc(text).replace(/\n/g,'<br>') + '</div>';
    $('#apiChat').appendChild(d);
    $('#apiChat').scrollTop = $('#apiChat').scrollHeight;
  }
  function apiChatEmpty() {
    if (!$('#apiChat').children.length) $('#apiChat').innerHTML = '<div class="api-empty">还没有对话。启用模型后，可以在这里讨论作品、讲稿或复盘思路。</div>';
  }
  $('#btnApiClearChat').onclick = () => { $('#apiChat').innerHTML = ''; apiChatEmpty(); };
  $('#btnApiSend').onclick = async () => {
    const cfg = modelCfg('analysis');
    if (!cfg) {
      const msg = !netOnline
        ? '当前离线：自由对话需要联网；导入、预演、报告、对比与导出均照常可用，已输入内容不会丢失。'
        : '当前使用本地模型：自由对话需先在「API 接口」启用模型并勾选「分析对话过程」；本地评审与对比不受影响。';
      const empty = $('#apiChat .api-empty'); if (empty) empty.remove();
      apiMsg('ai', msg); toast(msg, 'warn'); return;
    }
    const t = $('#apiInput').value.trim();
    if (!t) { toast('先写点想问的内容', 'error'); return; }
    $('#apiInput').value = '';
    const empty = $('#apiChat .api-empty'); if (empty) empty.remove();
    apiMsg('me', t);
    $('#btnApiSend').disabled = true;
    const w = Store.works.all().slice(-1)[0];
    const sys = '你是「演示预演官」的复盘与讲稿顾问，帮助学生准备演示答辩。回答要具体、简短、给可执行的建议，不要空泛鼓励。' +
      (w ? ('\n当前作品：' + w.title + '｜概述：' + (w.summary||'') + '\n讲稿摘录：' + (w.script||'').slice(0,2500)) : '');
    try {
      const text = await Engine.modelText(cfg, sys, t);
      apiMsg('ai', text);
    } catch (e) {
      apiMsg('ai', '（' + friendlyNetError(e) + '；可继续用本地引擎完成预演、报告与对比，不会丢失内容）');
      toast(friendlyNetError(e), 'warn');
    }
    $('#btnApiSend').disabled = false;
  };

  /* ---------- 数据与关于：引导 / 本地数据 / 版本收尾 / 隐私安全 ---------- */
  const APP_VERSION = '3.0.0';
  const SCHEMA = [
    { t:'users（全局账号库）', f:'id, username, salt, passHash, questionId, answerHash, createdAt', r:'1 个账号 → 1 份独立业务库' },
    { t:'works（作品）', f:'id, title, shape, summary, targetUser, painMoment, script, isDemo, createdAt', r:'1 作品 → N 场预演' },
    { t:'sessions（预演场次）', f:'id, workId, persona, personaName, maxRounds, startLevel, status, round, level, state, currentQ', r:'1 场次 → N 条问答 / 1 份报告' },
    { t:'qa（逐轮问答）', f:'id, sessionId, round, dimension, level, question, answer, score, comment, missing', r:'按 sessionId 归属场次' },
    { t:'reports（评分报告）', f:'id, sessionId, workId, title, score, grade, dims, strengths, weaknesses, suggestions, questionList, dialogue', r:'dialogue 内嵌整场对话与评价记录' },
    { t:'settings（设置）', f:'engine（模型配置）, seeded（示例数据标记）', r:'与账号库同属一个本地库' }
  ];
  const FEATURES = [
    ['账号与认证','注册 / 登录 / 退出 / 安保问题找回','已完成','加盐哈希存密码与答案，按账号隔离数据'],
    ['导入与设置','作品信息、.txt/.md 讲稿导入、示例数据、合理性检测','已完成','检测不通过不开始对话，避免空转浪费 token'],
    ['对话式预演','七维 × 2–3 题、主题化角度、L1–L5 实时难度调整','已完成','按上轮得分、缺失要点与镜头决定下一题'],
    ['评分与留存','七维评分、问题清单、改进建议、逐轮对话记录','已完成','报告 dialogue 保存完整问答与短评'],
    ['报告汇总','分数筛选、按应用集合归类、封面、选中高亮、两两对比','已完成','可查看进步、共性缺点与本地/模型分析'],
    ['报告维护','删除报告、集合内再次预演并自动填充','已完成','删除连带清理该场对话与选择状态'],
    ['模型接入','供应商预设、连接测试、对话/分析搭配使用','已完成','联网才调用；失败自动降级本地引擎'],
    ['异常与反馈','空状态、加载态、成功/失败提示、断网降级','已完成','离线时导入 / 预演 / 报告 / 导出全部可用'],
    ['数据管理','备份导出、备份导入、作品载入编辑与删除、清空数据','已完成','本版本新增，账号密码不受影响'],
    ['桌面形态','安装程序、应用窗口启动、卸载入口','已完成','安装包在桌面应用中交付']
  ];
  const CHECKS = [
    '安装包能在别人的电脑上安装，安装到进入主流程不超过 1 分钟',
    '断网或接口失败时有提示，不崩溃',
    '功能模块不少于 3 个',
    '有多个界面，列表页有空状态，调用失败有错误提示',
    '本地数据不少于 3 张表，关掉再开数据还在',
    '核心流程中用到了 AI；拿掉 AI 应用明显不成立',
    '不以网页 / 小程序 / H5 交付，不是游戏，不是聊天套壳',
    '八项设计内容齐全，设计稿与成品对得上',
    '计划内功能全部做完，没有假按钮和占位页面',
    '与阶段作业相比，范围、设计深度、完成度都有明显提升',
    'GitHub 提交记录完整，能看到三轮迭代',
    '演示视频 3 分钟以内，本人出声讲解，含一个失败场景',
    'AI 使用说明写清了 AI 做了什么、自己做了什么',
    '作品说明文档十个板块齐全',
    '能独立解释每个核心功能'
  ];
  const ITERATIONS = [
    { v:'v1.0', t:'第一轮 · 从界面到可用闭环', d:'确立三导航与工作台三阶段，做出账号库、按账号隔离的本地数据库、七维评分与报告留存；用本地评审引擎保证断网也能走通主线。', why:'第一版只有零散页面，数据关掉就丢、也无法解释核心控制流，需要先补完整闭环。' },
    { v:'v2.0', t:'第二轮 · 让问答真的像评委', d:'重写出题状态机：从讲稿提取主题画像，每维 8 个候选角度、按维度配额 2–3 题，依据上轮得分与缺失要点实时调整难度；提交前加入合理性检测，拦截无意义输入。', why:'试用发现题目同质化、无意义讲稿会持续空转浪费 token，且提问太少缺乏针对性。' },
    { v:'v3.0', t:'第三轮 · 桌面化与可维护性', d:'换浅蓝白线条视觉、报告按应用集合归类并加分数筛选与封面、选中白边高亮、按钮滞留特效、断网全阶段降级；新增再次预演与报告删除、数据备份与首次引导、版本与隐私说明，并产出可安装的桌面应用安装包。', why:'对照提交要求补齐可安装形态、数据可修改删除、首次使用引导、收尾说明与安装验证。' }
  ];
  let aboutTab = 'guide';

  function openAbout(tab) {
    if (tab) aboutTab = tab;
    $$('.ab-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === aboutTab));
    renderAboutBody();
    $('#aboutMask').classList.remove('hidden');
  }
  function closeAbout() { $('#aboutMask').classList.add('hidden'); }
  $('#btnAbout').onclick = () => openAbout();
  $('#btnAboutClose').onclick = closeAbout;
  $('#aboutMask').addEventListener('click', e => { if (e.target === $('#aboutMask')) closeAbout(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#aboutMask').classList.contains('hidden')) closeAbout(); });
  $('#abTabs').addEventListener('click', e => { const b = e.target.closest('.ab-tab'); if (b) openAbout(b.dataset.tab); });

  function abMsg(text, kind) {
    const e = $('#abDataMsg'); if (!e) return;
    e.className = 'ab-msg ' + (kind || ''); e.textContent = text || '';
  }
  function renderAboutBody() {
    const box = $('#abBody'); if (!box) return;
    if (aboutTab === 'guide') {
      box.innerHTML = `<div class="ab-section">
        <h3>第一次打开，从哪里开始</h3>
        <p class="muted">第一次登录会自动载入一份示例作品与讲稿，讲稿导入框不会是一片空白；可以直接改掉它换成自己的作品，也可以照着它体验完整流程。</p>
        <div class="ab-steps">
          <div class="ab-step"><b>01</b><strong>导入与设置</strong><span>填作品名称、目标用户、麻烦时刻，粘贴或选择 .txt / .md 讲稿，选评委人设、起始难度与轮数。</span></div>
          <div class="ab-step"><b>02</b><strong>对话式预演</strong><span>提交后先做本地合理性检测；通过后评委按七个维度逐轮追问，依据回答实时调整难度与角度。</span></div>
          <div class="ab-step"><b>03</b><strong>报告与留存</strong><span>自动出七维评分、问题清单与建议，整场对话与评价记录存到当前账号，可在报告汇总里回看、筛选、对比、删除或再次预演。</span></div>
        </div>
        <div class="ab-btn-row"><button class="btn small primary" data-ab="demo">载入示例作品与讲稿</button><button class="btn small ghost" data-ab="goto-setup">去导入与设置</button><button class="btn small ghost" data-ab="goto-summary">查看报告汇总</button></div>
        <div class="ab-tip"><b>提示</b>：断网时本地评审引擎会接管，导入、预演、报告、导出都不受影响；只有第三方模型接口需要联网。</div>
      </div>`;
    } else if (aboutTab === 'data') {
      const st = Store.stats(), w = Store.works.all();
      box.innerHTML = `<div class="ab-section">
        <h3>本地数据概览</h3>
        <p class="muted">数据保存在本机浏览器本地存储中，按账号分库；关闭应用再打开，上一次的内容仍在。密码与安保答案只存加盐哈希。</p>
        <div class="ab-stats"><div><b>${st.works}</b><span>作品</span></div><div><b>${Store.sessions.all().length}</b><span>预演场次</span></div><div><b>${Store.qa.all().length}</b><span>逐轮问答</span></div><div><b>${st.reports}</b><span>评分报告</span></div></div>
        <div class="ab-btn-row"><button class="btn small primary" data-ab="export">导出备份 JSON</button><button class="btn small ghost" data-ab="import">导入备份</button><button class="btn small ghost" data-ab="clear">清空当前账号业务数据</button></div>
        <input type="file" id="abImportFile" accept=".json,application/json" hidden>
        <div class="ab-msg" id="abDataMsg"></div>
        <h3>表结构与关系</h3>
        <div class="ab-table"><div class="ab-tr ab-th"><span>数据表</span><span>主要字段</span><span>关系</span></div>
          ${SCHEMA.map(s => `<div class="ab-tr"><span><b>${esc(s.t)}</b></span><span>${esc(s.f)}</span><span>${esc(s.r)}</span></div>`).join('')}</div>
        <h3>作品（可载入编辑或删除）</h3>
        ${w.length ? `<div class="ab-works">${w.map(x => `<div class="ab-work"><div><strong>${esc(x.title)}</strong><span class="muted small">${esc(x.shape)} · 讲稿 ${(x.script||'').length} 字 · ${fmt(x.createdAt)}</span></div><div class="btn-row"><button class="btn tiny ghost" data-ab="load" data-id="${x.id}">载入编辑</button><button class="btn tiny ghost" data-ab="delwork" data-id="${x.id}">删除</button></div></div>`).join('')}</div>` : `<div class="ab-empty">还没有作品，点「载入示例作品与讲稿」或在导入与设置里新建一个。</div>`}
        <p class="muted small">删除作品会连带删除它名下的预演场次、逐轮问答与评分报告；清空业务数据不会删除账号与密码。导入备份会先校验结构，再整体替换当前账号的业务数据。</p>
      </div>`;
    } else if (aboutTab === 'release') {
      box.innerHTML = `<div class="ab-section">
        <h3>版本说明 · v${APP_VERSION}</h3>
        <p class="muted">当前版本为可安装的桌面应用形态：原生 HTML / CSS / JS 界面 + 安装程序以应用窗口启动，本地数据闭环，可选择接入 OpenAI 兼容模型。</p>
        <div class="ab-iter">${ITERATIONS.map(i => `<div class="ab-iter-card"><span class="ab-ver">${i.v}</span><strong>${esc(i.t)}</strong><p>${esc(i.d)}</p><p class="muted small">改动依据：${esc(i.why)}</p></div>`).join('')}</div>
        <h3>完成度对照表</h3>
        <div class="ab-table cols4"><div class="ab-tr ab-th"><span>模块</span><span>功能</span><span>状态</span><span>说明</span></div>
          ${FEATURES.map(f => `<div class="ab-tr"><span><b>${esc(f[0])}</b></span><span>${esc(f[1])}</span><span class="ab-ok">${esc(f[2])}</span><span>${esc(f[3])}</span></div>`).join('')}</div>
        <h3>已知限制</h3>
        <ul class="ab-list"><li>未接入模型时，出题与评分来自本地题库与启发式规则，深度不及大模型。</li><li>用 file:// 直接打开时，浏览器跨域策略可能拦截第三方模型接口；安装包以本地服务方式启动可避免。</li><li>浏览器本地存储有容量上限；长期使用建议定期用「导出备份 JSON」留存。</li><li>演示视频与作品说明文档需本人另行录制与撰写，本应用不包含这两项提交物。</li></ul>
        <h3>下一步计划</h3>
        <ul class="ab-list"><li>接入本地小模型，实现完全离线的语义化追问与评分。</li><li>增加复习计划式的改进项跟踪，把每轮短板转成可勾选的待办。</li><li>补充真实用户试用反馈与更细的权限说明。</li></ul>
        <h3>提交前自检表（对照课程要求）</h3>
        <div class="ab-checks">${CHECKS.map((c,i) => `<div><b>${String(i+1).padStart(2,'0')}</b><span>${esc(c)}</span></div>`).join('')}</div>
      </div>`;
    } else {
      box.innerHTML = `<div class="ab-section">
        <h3>权限与安全说明</h3>
        <div class="ab-table cols2"><div class="ab-tr ab-th"><span>项目</span><span>本应用的行为</span></div>
          <div class="ab-tr"><span><b>能读写什么</b></span><span>只读写本机浏览器本地存储中本应用自己的键；导入时读取用户主动选择的 .txt / .md / .json 文件，导出时写入用户下载目录。</span></div>
          <div class="ab-tr"><span><b>调用什么</b></span><span>仅在用户启用模型配置且联网时，向用户填写的 OpenAI 兼容 /chat/completions 地址发送请求，内容为作品信息、讲稿片段与对话文本。</span></div>
          <div class="ab-tr"><span><b>何时停下来问人</b></span><span>删除报告 / 作品、清空数据、导入备份（会替换现有数据）、开始新一轮预演之前都会弹确认或明确提示；模型接口失败不会自动重试消耗 token，而是提示并降级本地引擎。</span></div>
          <div class="ab-tr"><span><b>不做什么</b></span><span>不上传账号密码与安保答案，不采集设备信息，不后台静默联网，不写入除自身数据目录与快捷方式以外的位置。</span></div></div>
        <h3>AI 使用说明</h3>
        <ul class="ab-list"><li>界面结构、样式、状态机与评分规则、账号与数据层、安装包脚本均由 AI 辅助生成，本人逐轮审阅、改写并提出修改意见。</li><li>提示词策略：把作品画像、七维定义、状态机模式、已问角度与上一轮缺失要点组织成结构化上下文，要求模型只输出一个短问题或结构化评分 JSON。</li><li>本人做的判断与修改：确定三导航与三阶段的控制流、主题化题池与配额、合理性检测阈值、断网降级顺序、报告按作品名称归类、账号隔离口径，以及每次 bug 自查后的修复取舍。</li><li>模型是可选增强；拿掉模型，本地评审引擎仍承担出题与评分，核心 AI 能力点不依赖云端。</li></ul>
        <h3>工具与技术栈</h3>
        <ul class="ab-list"><li>原生 HTML / CSS / JavaScript，无构建工具：双击即可运行，便于解释每个核心功能。</li><li>本地存储按账号分库，加盐哈希保存凭据；备份文件为 JSON。</li><li>模型接入为 OpenAI 兼容接口，可搭配本地 Ollama；接口失败自动降级。</li><li>桌面形态由安装程序以应用窗口启动，安装、快捷方式与卸载均在本机完成。</li></ul>
      </div>`;
    }
  }
  $('#abBody').addEventListener('click', e => {
    const b = e.target.closest('[data-ab]'); if (!b) return;
    const act = b.dataset.ab;
    if (act === 'demo') { const w = Store.seedDemo(); fillSetup(w); toast('已载入示例作品与讲稿'); closeAbout(); goto('workbench'); stage('setup'); }
    else if (act === 'goto-setup') { closeAbout(); goto('workbench'); stage('setup'); }
    else if (act === 'goto-summary') { closeAbout(); goto('summary'); }
    else if (act === 'export') {
      download('rehearsal-officer-backup-' + new Date().toISOString().slice(0,10) + '.json', Store.exportAll(), 'application/json;charset=utf-8');
      abMsg('备份已导出到下载目录（含作品、场次、问答、报告与设置，不含账号密码）', 'ok');
      toast('本地数据备份已导出');
    }
    else if (act === 'import') { const f = $('#abImportFile'); if (f) f.click(); }
    else if (act === 'clear') {
      confirmBox('清空当前账号业务数据', '将删除当前账号的全部作品、预演场次、问答与评分报告，且无法撤销。账号、密码与安保问题不受影响。建议先导出备份。', () => {
        current = null; workReport = null; selected = []; viewing = null; compareData = null;
        setComposer(false); $('#chatScroll').innerHTML = '';
        Store.clearData(); refreshAccountViews(); renderAboutBody();
        abMsg('当前账号业务数据已清空，账号仍可正常使用', 'ok'); toast('业务数据已清空');
      });
    }
    else if (act === 'load') {
      const w = Store.works.get(b.dataset.id); if (!w) { abMsg('作品不存在或已被删除', 'err'); return; }
      fillSetup(w); closeAbout(); goto('workbench'); stage('setup'); toast('已载入「' + w.title + '」，可修改后再开始预演');
    }
    else if (act === 'delwork') {
      const w = Store.works.get(b.dataset.id); if (!w) { abMsg('作品不存在或已被删除', 'err'); return; }
      confirmBox('删除作品', '将删除「' + w.title + '」及其名下全部预演场次、逐轮问答与评分报告，无法撤销。', () => {
        Store.sessions.where(s => s.workId === w.id).forEach(s => Store.removeSession(s.id));
        Store.works.remove(w.id);
        if (current && current.work.id === w.id) { current = null; setComposer(false); $('#chatScroll').innerHTML = ''; }
        if (workReport && workReport.workId === w.id) { workReport = null; $('#workReportBody').classList.add('hidden'); showWorkReportEmpty(); }
        selected = []; viewing = null; compareData = null;
        renderSummary(); renderAboutBody(); abMsg('作品及其预演记录已删除', 'ok'); toast('作品已删除');
      });
    }
  });
  $('#abBody').addEventListener('change', e => {
    if (e.target.id !== 'abImportFile') return;
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    if (f.size > 4 * 1024 * 1024) { abMsg('备份文件超过 4MB，请确认是本应用导出的文件', 'err'); return; }
    const rd = new FileReader();
    rd.onload = () => {
      confirmBox('导入备份', '导入会整体替换当前账号的业务数据（作品、场次、问答、报告、设置），当前的本地数据将被覆盖，无法撤销。', () => {
        const r = Store.importAll(String(rd.result || ''));
        if (!r.ok) { abMsg('导入失败：' + r.error, 'err'); toast('备份导入失败', 'error'); return; }
        current = null; workReport = null; selected = []; viewing = null; compareData = null;
        setComposer(false); $('#chatScroll').innerHTML = '';
        refreshAccountViews(); renderAboutBody();
        abMsg(`导入成功：作品 ${r.counts.works} · 场次 ${r.counts.sessions} · 问答 ${r.counts.qa} · 报告 ${r.counts.reports}`, 'ok');
        toast('本地数据备份已恢复');
      });
    };
    rd.onerror = () => { abMsg('读取文件失败，请重试或换一个备份文件', 'err'); toast('读取备份失败', 'error'); };
    rd.readAsText(f, 'utf-8');
  });

  /* 首次使用引导：自动示例数据 + 一次性引导条 */
  let onboardMem = false;
  function onboardKey() { const u = Store.currentUser(); return 'ro_onboard_v3::' + (u ? u.id : 'anon'); }
  function onboardSeen() { try { return localStorage.getItem(onboardKey()) === '1'; } catch(e) { return onboardMem; } }
  function onboardDone() { onboardMem = true; try { localStorage.setItem(onboardKey(), '1'); } catch(e) {} }
  function showOnboarding() {
    if (!Store.currentUser() || onboardSeen()) return;
    const st = Store.stats(); if (st.works || st.reports) { onboardDone(); return; }
    const w = Store.seedDemo(); fillSetup(w); onboardDone();
    const host = $('#stage-setup'); if (!host || $('#guideBanner')) return;
    const b = document.createElement('div');
    b.id = 'guideBanner'; b.className = 'guide-banner';
    b.innerHTML = `<span class="gb-dot"></span><div><strong>第一次使用？已经帮你准备好示例</strong><p class="muted small">作品信息与讲稿已自动填好，可直接点「进入对话预演」体验完整流程，也可以改成自己的作品。</p></div>
      <div class="btn-row"><button class="btn tiny ghost" data-guide="help">查看快速上手</button><button class="btn tiny ghost" data-guide="close">知道了</button></div>`;
    host.insertBefore(b, host.firstChild);
    b.addEventListener('click', e => {
      const t = e.target.closest('[data-guide]'); if (!t) return;
      b.remove();
      if (t.dataset.guide === 'help') openAbout('guide');
    });
  }

  /* ---------- 启动 ---------- */
  function renderRailEmpty() {
    $('#railWork').textContent = '—'; $('#railPersona').textContent='—'; $('#railRound').textContent='0 / 0';
    $('#railLevel').textContent='L1'; $('#railCover').textContent='0 / 7';
    $('#levelDesc').textContent='导入讲稿后开始';
    $('#levelBar').innerHTML = Engine.LEVELS.map(()=>'<i></i>').join('');
    $('#coverList').innerHTML = Engine.DIMENSIONS.map(d=>`<div class="cover-row"><b>${d.id}</b><span class="bar"><i></i></span><span>—</span></div>`).join('');
  }
  function boot() {
    moveIndicator();
    const u = Store.currentUser();
    renderForgotList(); renderAuth();
    if (u) {
      $('#userChip').classList.remove('hidden');
      $('#userName').textContent = u.username;
      $('#userAvatar').textContent = u.username.slice(0,1).toUpperCase();
    }
    let flashMsg = '';
    try { flashMsg = sessionStorage.getItem('ro_flash') || ''; sessionStorage.removeItem('ro_flash'); } catch(e) {}
    const hash = (location.hash || '').replace(/^#/,'');
    if (!u) {
      // 未登录一律停在首页封面，忽略直达锚点与上次进入状态
      try { sessionStorage.removeItem('ro_entered'); } catch(e) {}
    } else if (NAV.indexOf(hash) >= 0 || entered()) {
      const c = $('#cover');
      c.classList.remove('in'); c.classList.add('hidden');
      document.body.classList.remove('cover-mode');
      if (NAV.indexOf(hash) >= 0) goto(hash);
    }
    if (flashMsg) toast(flashMsg);
    renderSetup(); renderApi(); renderRailEmpty(); renderEngineState(); apiChatEmpty();
    renderNetState(false);
    showWorkReportEmpty();
    renderAboutBody();
    if (!Store.isAvailable()) toast('本地存储不可用，本次数据仅保存在内存中', 'warn');
    restoreOngoing();
    showOnboarding();
  }
  /* 恢复当前账号未结束的预演（登录态切换时复用） */
  function restoreOngoing() {
    const ongoing = Store.sessions.where(s => s.status === 'ongoing').slice(-1)[0];
    if (!ongoing || !ongoing.currentQ) return;
    const w = Store.works.get(ongoing.workId);
    if (!w) return;
    current = { session:ongoing, work:w,
      ctx: { title:w.title, shape:w.shape, summary:w.summary, targetUser:w.targetUser,
             painMoment:w.painMoment, script:w.script, persona:ongoing.persona,
             analysis:Engine.analyzeScript(w.script) },
      state: ongoing.state || Engine.createState(ongoing.startLevel), q:ongoing.currentQ };
    const qa = Store.qa.where(q=>q.sessionId===ongoing.id).sort((a,b)=>a.round-b.round);
    $('#chatScroll').innerHTML = '';
    qa.forEach(q => {
      bubble('judge', `<span>第 ${q.round} 轮</span><span class="lv">L${q.level}</span><span>${esc(q.dimension)} ${esc(dimName(q.dimension))}</span>`, q.question);
      bubble('user','', q.answer||'（跳过本题，未作答）');
    });
    if (current.q) {
      bubble('judge', `<span>第 ${current.state.round+1} 轮</span><span class="lv">L${current.q.level}</span><span>${esc(current.q.dimension)}</span>`, current.q.question);
      setComposer(true, '已恢复上一场预演，请继续作答');
    }
    renderRail(); status('已恢复未结束的预演');
    stage('rehearse');
  }
  boot();
})();
