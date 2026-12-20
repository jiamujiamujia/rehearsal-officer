/* ===== 本地数据层（账号库 + 按账号分库） =====
   用户表：rehearsal_officer_users_v1（账号、加盐哈希密码、安保问题与哈希答案）
   登录态：rehearsal_officer_session_v1（当前账号 id）
   业务库：rehearsal_officer_db_v1::u_<id>，每个账号独立一张库，
           内含 works / sessions / qa / reports 四张表 + settings，
           报告里的 dialogue 即为逐轮对话与评价记录。 */
const Store = (function () {
  const KEY = 'rehearsal_officer_db_v1';
  const USERS_KEY = 'rehearsal_officer_users_v1';
  const SESSION_KEY = 'rehearsal_officer_session_v1';
  const empty = () => ({ works: [], sessions: [], qa: [], reports: [], settings: { engine: null }, seeded: false });
  let mem = {};            // localStorage 不可用时的内存兜底：key -> 字符串
  let available = true;
  let currentUid = null;   // 当前登录账号

  function rawGet(k) {
    if (available) { try { return localStorage.getItem(k); } catch (e) { available = false; } }
    return mem[k] || null;
  }
  function rawSet(k, v) {
    if (available) { try { localStorage.setItem(k, v); return; } catch (e) { available = false; } }
    mem[k] = v;
  }
  function rawRemove(k) {
    if (available) { try { localStorage.removeItem(k); return; } catch (e) { available = false; } }
    delete mem[k];
  }
  function parse(v, fallback) { try { return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } }

  const uid = (p) => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  function dbKey() { return KEY + (currentUid ? '::u_' + currentUid : ''); }

  /* ---------- 账号库 ---------- */
  const QUESTIONS = [
    { id:'father',  text:'你的父亲的名字是' },
    { id:'mother',  text:'你母亲的姓名是' },
    { id:'school',  text:'你第一所小学的名称是' },
    { id:'city',    text:'你出生的城市是' },
    { id:'teacher', text:'你最喜欢的老师姓' },
    { id:'pet',     text:'你第一只宠物的名字是' }
  ];
  const norm = (s) => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, '');
  /* 演示级加盐哈希：不存明文密码 / 明文安保答案，同步可用，file:// 也能跑 */
  function hash(s, salt) {
    const t = String(s) + '|' + String(salt || '') + '|rehearsal-officer';
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < t.length; i++) {
      const c = t.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 + c + i, 2246822519) >>> 0;
      h1 = (h1 ^ (h2 >>> 7)) >>> 0;
    }
    let x = (h1 ^ h2) >>> 0, out = '';
    for (let k = 0; k < 4; k++) {
      x = Math.imul(x ^ (x >>> 15), 2246822519) >>> 0;
      x = (x ^ (x >>> 13)) >>> 0;
      out += ('00000000' + x.toString(16)).slice(-8);
    }
    return out;
  }
  function usersRaw() { return parse(rawGet(USERS_KEY), []); }
  function saveUsers(list) { rawSet(USERS_KEY, JSON.stringify(list)); }
  function findUser(username) {
    const n = norm(username);
    return usersRaw().find(u => norm(u.username) === n) || null;
  }
  function publicUser(u) {
    if (!u) return null;
    const q = QUESTIONS.find(x => x.id === u.questionId);
    return { id:u.id, username:u.username, createdAt:u.createdAt, questionId:u.questionId,
             questionText:q ? q.text : '' };
  }
  function setUser(id) { currentUid = id || null; if (id) rawSet(SESSION_KEY, id); else rawRemove(SESSION_KEY); }
  function currentUser() { return publicUser(currentUid ? usersRaw().find(u => u.id === currentUid) : null); }
  function logout() { setUser(null); }

  function register(o) {
    const username = String(o.username || '').trim();
    const password = String(o.password || '');
    const answer = String(o.answer || '').trim();
    if (username.length < 2 || username.length > 40) return { ok:false, error:'账号需 2–40 个字符' };
    if (!/^[\w\u4e00-\u9fa5.@+-]+$/.test(username)) return { ok:false, error:'账号只能含中英文、数字、下划线、短横线、@ 或 .（可用邮箱）' };
    if (password.length < 6) return { ok:false, error:'密码至少 6 位' };
    if (!QUESTIONS.some(q => q.id === o.questionId)) return { ok:false, error:'请选择安保问题' };
    if (!answer) return { ok:false, error:'请填写安保问题答案' };
    if (findUser(username)) return { ok:false, error:'该账号已存在，请直接登录' };
    const list = usersRaw();
    const salt = uid('s');
    const u = { id:uid('u'), username, salt,
                passHash:hash(password, salt), questionId:o.questionId,
                answerHash:hash(norm(answer), salt),
                createdAt:new Date().toISOString() };
    list.push(u); saveUsers(list);
    setUser(u.id);
    return { ok:true, user:publicUser(u) };
  }
  function noUserError() {
    const names = usersRaw().map(u => u.username);
    if (!names.length) return '本机还没有任何账号，请先在「注册」页创建账号';
    return '账号不存在，请先注册。本机已有账号：' + names.slice(0, 5).join('、') + (names.length > 5 ? ' 等' : '');
  }
  function login(username, password) {
    const u = findUser(username);
    if (!u) return { ok:false, error:noUserError() };
    if (hash(String(password || ''), u.salt) !== u.passHash) return { ok:false, error:'密码不正确' };
    setUser(u.id);
    return { ok:true, user:publicUser(u) };
  }
  function securityQuestion(username) {
    const u = findUser(username);
    if (!u) return { ok:false, error:noUserError() };
    return { ok:true, questionId:u.questionId, questionText:publicUser(u).questionText };
  }
  function resetPassword(username, answer, newPassword) {
    const u = findUser(username);
    if (!u) return { ok:false, error:noUserError() };
    if (hash(norm(answer), u.salt) !== u.answerHash) return { ok:false, error:'安保问题答案不正确' };
    if (String(newPassword || '').length < 6) return { ok:false, error:'新密码至少 6 位' };
    const list = usersRaw(); const row = list.find(x => x.id === u.id);
    row.passHash = hash(String(newPassword), u.salt);
    saveUsers(list);
    return { ok:true, user:publicUser(row) };
  }
  function stats() {
    const db = read();
    return { reports:db.reports.length,
             records:db.reports.reduce((n,r) => n + ((r.dialogue||r.questionList||[]).length), 0),
             works:db.works.length };
  }

  /* ---------- 业务库（按账号隔离） ---------- */
  function read() {
    const d = parse(rawGet(dbKey()), null);
    return d ? Object.assign(empty(), d) : empty();
  }
  function write(db) { rawSet(dbKey(), JSON.stringify(db)); }

  function table(name) {
    return {
      all() { return read()[name].slice(); },
      get(id) { return read()[name].find(x => x.id === id) || null; },
      add(obj) {
        const db = read();
        const row = Object.assign({ id: uid(name.slice(0, 2)), createdAt: new Date().toISOString() }, obj);
        db[name].push(row); write(db); return row;
      },
      update(id, patch) {
        const db = read(); const row = db[name].find(x => x.id === id);
        if (row) { Object.assign(row, patch); write(db); }
        return row || null;
      },
      remove(id) { const db = read(); db[name] = db[name].filter(x => x.id !== id); write(db); },
      where(fn) { return read()[name].filter(fn); }
    };
  }

  const works = table('works'), sessions = table('sessions'), qa = table('qa'), reports = table('reports');

  function engine() { return read().settings.engine || null; }
  function setEngine(cfg) { const db = read(); db.settings.engine = cfg; write(db); }
  function clearEngine() { const db = read(); db.settings.engine = null; write(db); }

  /* 冷启动示例数据：第一次打开不会面对一片空白 */
  function seedDemo() {
    const db = read();
    if (db.seeded && db.works.length) return works.all()[0];
    const demo = works.add({
      title: '错题本 · 拍一页就入库',
      shape: '桌面应用',
      summary: '给每周要交三份课程作业的大二学生，把散在各处的错题拍照归档、按知识点归类并生成复习计划；AI 负责图像识别与知识点归类。',
      targetUser: '每周要交三份课程作业的大二学生',
      painMoment: '周五晚上发现下周有两个截止日期撞在一起，错题还散在课本和试卷里',
      script: DEMO_SCRIPT,
      isDemo: true
    });
    const after = read(); after.seeded = true; write(after); // 用最新状态写，避免覆盖 add 的结果
    return demo;
  }

  function removeSession(id) {
    qa.where(q => q.sessionId === id).forEach(q => qa.remove(q.id));
    reports.where(r => r.sessionId === id).forEach(r => reports.remove(r.id));
    sessions.remove(id);
  }

  function exportAll() { return JSON.stringify(read(), null, 2); }
  /* 备份恢复：校验结构与表类型，只恢复业务库，不覆盖账号库（密码与安保答案始终保留） */
  function importAll(text) {
    let d;
    try { d = JSON.parse(text); } catch (e) { return { ok:false, error:'文件不是有效的 JSON 备份' }; }
    if (!d || typeof d !== 'object') return { ok:false, error:'备份内容格式不正确' };
    const tables = ['works','sessions','qa','reports'];
    for (const t of tables) {
      if (!Array.isArray(d[t])) return { ok:false, error:'缺少数据表 ' + t + '，可能不是本应用导出的备份' };
      if (d[t].some(x => !x || typeof x !== 'object' || !x.id)) return { ok:false, error:'数据表 ' + t + ' 中存在无效记录' };
    }
    const db = Object.assign(empty(), {
      works:d.works, sessions:d.sessions, qa:d.qa, reports:d.reports,
      settings: (d.settings && typeof d.settings === 'object') ? d.settings : { engine:null },
      seeded: !!d.seeded
    });
    write(db);
    return { ok:true, counts:{ works:db.works.length, sessions:db.sessions.length,
                              qa:db.qa.length, reports:db.reports.length } };
  }
  /* 清空当前账号的业务数据（账号、密码、安保问题不动） */
  function clearData() { write(empty()); }
  function isAvailable() { return available; }

  const DEMO_SCRIPT = `各位老师好，我演示的作品是「错题本」，一个桌面应用，给每周要交三份课程作业的大二学生用。
痛点很具体：周五晚上发现下周有两个截止日期撞在一起，错题还散在课本、试卷和手机相册里，想复习时找不到。
主流程是这样的：打开应用，点拍照录入，选一张错题照片，系统调用图像识别把文字提出来，再由模型判断它属于哪个知识点，自动填好学科、知识点、难度和来源，确认后保存到本地 SQLite 数据库。
数据库有三张表：questions 存题目文本、图片路径、知识点、掌握程度；tags 存知识点标签和父级关系；reviews 存每次复习的时间、结果和下一次复习日期。三张表通过 question_id 和 tag_id 关联。
复习模块按掌握程度和上次复习时间排序，生成当天的复习清单；统计模块用月度趋势图显示每个知识点的正确率变化。
AI 能力点有两个：图像识别负责把照片变成文字，文本分类负责知识点归类。拿掉这两个能力，用户就得手抄题目、自己想知识点，这个产品的核心用途就不成立了。
异常方面，识别失败会提示「没有识别出文字，请换角度再拍一次」并保留照片；搜索没有结果会显示「没有找到相关内容，换个关键词试试」；列表为空时有引导示意图；调用模型接口断网时提示「网络连接失败，请检查后重试」，已输入的内容不会丢。
迭代做了三轮：第一版只有录入和列表，发现关掉应用数据还在但没法删除；第二版加了编辑删除、空状态和错误提示；第三版加了复习计划和趋势统计，并根据三位同学试用的反馈把拍照按钮挪到了右下角。
技术栈是 Electron 加 SQLite，前端原生 HTML/CSS/JS，模型用云端文本与图像接口。选 Electron 是因为课程要求可安装的桌面应用形态，且需要读写本地文件和本地数据库。
已知限制是离线时无法识别新题目，下一步计划接入本地小模型。`;

  /* 恢复登录态：会话里的账号必须仍存在于账号库 */
  (function restore() {
    const id = rawGet(SESSION_KEY);
    if (id && usersRaw().some(u => u.id === id)) currentUid = id;
    else if (id) rawRemove(SESSION_KEY);
  })();

  return { works, sessions, qa, reports, engine, setEngine, clearEngine, seedDemo,
           removeSession, exportAll, importAll, clearData, isAvailable, DEMO_SCRIPT,
           QUESTIONS, questions: () => QUESTIONS.slice(), users: () => usersRaw().map(publicUser),
           currentUser, register, login, logout, securityQuestion, resetPassword, stats };
})();
