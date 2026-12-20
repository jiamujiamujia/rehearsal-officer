/* ===== 评委 Agent 引擎 =====
   控制流在代码：轮次、维度覆盖、难度升/降档、结束条件。
   语义在模型（可选 LLM）：问题措辞、回答评价。
   本地降级引擎：题库 + 讲稿关键词注入 + 启发式评分，离线也能完整走通预演。 */
const Engine = (function () {

  /* ---- 七个评分维度，权重对齐课程合格基准线 ---- */
  const DIMENSIONS = [
    { id:'D1', name:'真实痛点', weight:.15, kw:['用户','场景','痛点','麻烦','具体','截止','每周','凑合','以前','同学'] },
    { id:'D2', name:'完整闭环', weight:.15, kw:['输入','保存','读取','再打开','闭环','流程','结果','反馈','状态','数据库'] },
    { id:'D3', name:'AI 不可替代', weight:.20, kw:['模型','识别','分类','生成','提示词','规则','拿掉','下降','接口','推理'] },
    { id:'D4', name:'数据与状态', weight:.15, kw:['表','字段','sqlite','增删改查','主键','关联','持久化','空状态','加载','失败'] },
    { id:'D5', name:'复杂度与完成度', weight:.15, kw:['模块','界面','异常','边界','阶段作业','迭代','功能','空状态','错误提示','完成'] },
    { id:'D6', name:'可演示可迭代', weight:.10, kw:['三轮','版本','演示','视频','失败场景','依据','反馈','改动','记录','分钟'] },
    { id:'D7', name:'表达与应变', weight:.10, kw:['因为','比如','例如','数据','相比','取舍','如果','优先','权衡','实测'] }
  ];

  const LEVELS = [
    { n:1, name:'事实复述', desc:'讲稿里写了什么' },
    { n:2, name:'解释与举例', desc:'为什么这么做，举个具体例子' },
    { n:3, name:'反驳与权衡', desc:'提出反对意见，比较两种方案' },
    { n:4, name:'边界与反事实', desc:'断网、识别失败、数据为空时会怎样' },
    { n:5, name:'跨维度综合', desc:'把多个维度串起来，给出取舍与优先级' }
  ];

  const PERSONAS = [
    { id:'tech',   name:'严格技术型评委', style:'盯实现与边界：数据库表、异常分支、AI 失败处理、能否解释关键代码' },
    { id:'product',name:'产品用户型评委', style:'盯真实场景：谁在用、什么时候卡住、首次打开有没有引导、空状态是什么样' },
    { id:'cross',  name:'交叉学科型评委', style:'盯取舍与迁移：为什么选这个技术栈、换方案会怎样、范围界定与迭代依据' }
  ];

  /* ---- 角度题库：每维度 L1..L5 各一问，另备一条换角度题 ---- */
  const BANK = {
    D1:[
      {q:'你的作品「{title}」是给谁用的？请照讲稿说清楚，不要说"大学生"这种泛称。',kw:['用户','每周','大二','作业','具体'],hint:'讲稿开头写了目标用户和麻烦时刻。'},
      {q:'你说用户会遇到「{pain}」。举一个真实发生过的具体时刻，说明他当时是怎么凑合解决的。',kw:['比如','例如','周五','截止','凑合','以前','手工'],hint:'给一个人、一个时间、一个他原来的笨办法。'},
      {q:'有人说这个需求用备忘录就能解决，不需要专门做个应用。你怎么反驳？',kw:['因为','相比','但是','规则','自动','备忘录','效率'],hint:'比较两种方案，指出不用 AI 做不到的那一步。'},
      {q:'如果用户描述错了——他其实不在这个场景下遇到这个麻烦，你的产品哪一部分会最先失效？',kw:['如果','失效','前提','假设','验证','访谈','反馈'],hint:'把需求当成可证伪的假设来谈。'},
      {q:'把「{pain}」和你的技术选型（{shape}）连起来讲：为什么这个痛点必须用本地形态而不是网页解决？',kw:['因为','本地','文件','数据库','离线','网页','取舍'],hint:'用真实痛点去约束形态与复杂度。'}
    ],
    D2:[
      {q:'按讲稿复述一遍主线：从用户第一步操作到最后拿到结果反馈，中间经过哪些环节？',kw:['输入','拍照','保存','读取','反馈','结果','流程'],hint:'讲稿的"主流程是这样的"那一段。'},
      {q:'用户第二次打开应用时，上一次的内容为什么还在？请说出数据写到哪、从哪读回来。',kw:['数据库','sqlite','表','保存','读取','再打开','持久化'],hint:'具体到本地文件和表，不要只说"存起来了"。'},
      {q:'有人说你这个闭环只是"录入 + 列表"，够不上产品闭环。你怎么用数据流向反驳？',kw:['因为','闭环','状态','处理','反馈','再次','相比'],hint:'指出输入之后还有处理、状态变化与再次使用。'},
      {q:'如果保存那一步失败（磁盘满 / 数据库被占用），用户会看到什么？流程还能继续吗？',kw:['失败','提示','重试','保留','回滚','不崩溃'],hint:'正常路径之外的失败路径。'},
      {q:'把闭环、数据持久化和 AI 失败处理放在一起排优先级：只能保住一个，你保哪个，为什么？',kw:['优先','取舍','因为','相比','闭环','数据','降级'],hint:'给出取舍依据，别只说"都重要"。'}
    ],
    D3:[
      {q:'讲稿里说 AI 能力点有哪些？分别出现在核心流程的哪个环节？',kw:['识别','分类','生成','模型','拍照','环节','接口'],hint:'照讲稿列出能力点与作用位置。'},
      {q:'以其中一个 AI 能力点为例：给它什么输入、拿回什么输出、你怎么校验输出能用？',kw:['输入','输出','校验','置信','格式','失败','重试','提示词'],hint:'谈具体的输入输出结构和校验方式。'},
      {q:'把模型换成一段固定 if-else 规则，效果会明显下降吗？请给出会失败的具体例子。',kw:['规则','下降','比如','例如','泛化','手写','相比','因为'],hint:'给一个规则写不全的真实样本。'},
      {q:'模型接口断网、超时或者返回一段乱码时，你的核心流程怎么走下去？',kw:['断网','超时','失败','降级','提示','本地','保留','重试'],hint:'说明失败处理与用户看到的信息。'},
      {q:'综合看：AI 承担的是"不用 AI 就做不好的事"吗？如果预算只够保留一个能力点，你砍哪个，如何补？',kw:['优先','取舍','因为','拿掉','不成立','替代','相比'],hint:'把 AI 不可替代性和复杂度、成本一起权衡。'}
    ],
    D4:[
      {q:'讲稿里提到几张表？把表名和主要字段说一遍。',kw:['表','字段','questions','tags','reviews','id','主键'],hint:'讲稿"数据库有三张表"那一段。'},
      {q:'表之间怎么关联？举一条从录入到复习的完整读写路径。',kw:['关联','外键','id','查询','更新','插入','读写','路径'],hint:'用一次真实操作串起增删改查。'},
      {q:'有人说这三张表可以合并成一张大表。你不同意的理由是什么？',kw:['因为','冗余','查询','扩展','范式','相比','拆分'],hint:'比较两种设计带来的具体差别。'},
      {q:'列表页没有数据时是什么样？搜索没有结果、加载中、保存失败各显示什么？',kw:['空状态','提示','加载','失败','示意图','没有找到','重试'],hint:'课程最看重的空状态与错误提示。'},
      {q:'把状态反馈、异常处理和数据库事务一起考虑：一次操作中途失败，界面和数据会不会不一致？',kw:['事务','一致','失败','回滚','状态','提示','因为','取舍'],hint:'跨维度的状态一致性。'}
    ],
    D5:[
      {q:'按讲稿列出功能模块和界面，说说哪个算一个模块。',kw:['模块','界面','录入','检索','统计','设置','复习'],hint:'一个模块要有输入、有处理、有结果。'},
      {q:'举一处你亲自想到的空状态或错误提示，说明为什么需要它。',kw:['空状态','错误','提示','失败','因为','比如','用户'],hint:'这是"本人想到并处理"的部分。'},
      {q:'和阶段作业比，你的成果多了什么、深了什么？不要只说"功能更多"。',kw:['阶段作业','相比','设计','迭代','异常','数据库','AI','闭环'],hint:'对照课程"与阶段作业的区别"表。'},
      {q:'如果有按钮点了没反应、或者页面靠假数据撑着，按课程的完成度口径算什么？你怎么自查？',kw:['假数据','假按钮','未完成','对照表','自查','状态','如实'],hint:'完成度对照表要如实列出未完成项。'},
      {q:'综合复杂度下限与完成度：时间只够再补一项，你补模块数量、异常分支还是界面规范？为什么？',kw:['优先','取舍','因为','下限','完成度','相比','异常'],hint:'给出排序依据，而不是全都要。'}
    ],
    D6:[
      {q:'讲稿说迭代做了几轮？每轮改了什么？',kw:['三轮','第一版','第二版','第三版','改了','迭代'],hint:'讲稿"迭代做了三轮"那一段。'},
      {q:'举一轮迭代：为什么改、依据是什么、改完效果如何？',kw:['因为','依据','反馈','同学','试用','效果','版本'],hint:'要有记录、有依据，不能只说"优化了一下"。'},
      {q:'如果只给你 3 分钟演示视频，你砍掉哪段、保留哪段，才能完整展示主线？',kw:['3分钟','演示','主线','安装','失败场景','取舍','因为'],hint:'视频必须从安装开始并含一个异常场景。'},
      {q:'演示时故意制造一个失败场景（断网、识别失败），如果应用真的崩了，你的视频和报告怎么写？',kw:['失败','崩溃','提示','恢复','如实','已知限制','记录'],hint:'课程要求演示视频含一个失败场景。'},
      {q:'把三轮迭代证据、3 分钟演示主线和评分基准线串起来：哪一轮改动对通过验收最关键？',kw:['关键','因为','相比','基准线','迭代','演示','闭环'],hint:'跨维度给出优先级判断。'}
    ],
    D7:[
      {q:'用一句话说清你的作品做了什么，不要出现"助手""平台""赋能"。',kw:['给','解决','保存','识别','生成','具体'],hint:'一句话介绍要给谁用、解决什么、AI 做什么。'},
      {q:'刚才这个问题，你能给一个带数字或具体例子的回答吗？',kw:['比如','例如','个','次','秒','%','实测','数据'],hint:'用可验证的事实代替形容词。'},
      {q:'我追问的角度和你讲稿里的说法不一致，你选择坚持原说法还是修正？说说依据。',kw:['因为','依据','修正','但是','相比','验证','数据'],hint:'被追问时要自洽，不能前后矛盾。'},
      {q:'如果我要求你现场解释一段自己代码的关键实现，讲不出来会怎样？你怎么准备？',kw:['解释','实现','代码','准备','独立','依据','流程'],hint:'课程要求本人能解释每个核心功能。'},
      {q:'综合前面几轮：你觉得自己最可能被问倒的是哪个维度？现在补一句最有力的回答。',kw:['因为','优先','最','薄弱','补','依据','取舍'],hint:'把自我评估与具体改进连起来。'}
    ]
  };

  const EXTRA = { D1:'换个角度：不用产品术语，向一位没选过这门课的同学解释这个麻烦。',
    D2:'换个角度：如果去掉"再次使用"这一步，剩下的还算闭环吗？',
    D3:'换个角度：你的提示词策略里，上下文是怎么组织的？多轮纠偏做了吗？',
    D4:'换个角度：换一台没装过这个应用的电脑，数据怎么迁移？',
    D5:'换个角度：说说你明确"不做什么"，以及为什么舍掉。',
    D6:'换个角度：设计稿和成品有差异时，你在哪里记录了原因？',
    D7:'换个角度：把上一轮回答压缩到 30 字以内再说一遍。' };

  const STOPWORDS = new Set(['的','了','和','是','在','有','我们','一个','可以','这个','那','就','也','把','用','到','对','与','及','中','为','以','从','被','会','要','说','做','并','但','而','其','它','我','你','请','再','还','能','将','让','给','通过','进行','以及','一些','这些','那些','之后','时候','内容','部分','情况']);
  /* 领域词表：从讲稿里抽取真正能当追问切入点的主题词，避免抽出 "id" 这类无意义片段 */
  const DOMAIN = ['错题','知识点','复习','拍照','图像识别','文本分类','识别','分类','生成','模型','提示词','接口','数据库','sqlite','表','字段','主键','关联','迭代','三轮','版本','试用','反馈','空状态','错误提示','断网','失败','重试','异常','边界','闭环','状态','流程','用户','场景','痛点','模块','界面','演示视频','安装','桌面应用','统计','趋势','技术栈','electron','权限','隐私','降级','讲解稿','讲稿','视频'];

  /* ---- 主题族词表：把作品归到若干「镜头」，问题才能换角度而不套话 ---- */
  const THEME_LEX = {
    ai:      ['图像识别','文本分类','识别','分类','生成','模型','提示词','推理','ocr','向量'],
    data:    ['sqlite','数据库','表','字段','主键','关联','持久化','缓存','json','本地文件'],
    review:  ['复习','知识点','错题','计划','趋势','统计','正确率','标签','归档'],
    capture: ['拍照','录入','上传','扫描','相册','图片','导入'],
    app:     ['桌面应用','electron','安装','网页','小程序','移动端','离线','本地'],
    user:    ['学生','老师','同学','用户','大二','每周','课程作业','截止日期']
  };
  const THEME_LABEL = { ai:'AI 能力', data:'数据与状态', review:'复习与知识组织', capture:'录入与采集', app:'应用形态', user:'用户与场景' };
  const COMMON_EN = new Set(['the','and','for','with','this','that','from','into','your','are','was','were','has','have','not','but','you','use','using','can','will','when','then','than','there','here','what','how','why','api','app','data','text','user']);
  /* 难度引导语：同一镜头在不同难度下也要问得不一样 */
  const LEVEL_LEAD = {
    1:['先照讲稿把事实说清楚：','就「{topic}」这一处，按讲稿复述：'],
    2:['解释一下为什么，并举个具体例子：','说说你这么做的依据：'],
    3:['我提个反对意见，请比较两种做法：','如果换个方案会怎样，给出取舍：'],
    4:['考虑一个边界情形：','假设中途出问题，你怎么处理：'],
    5:['把几个维度串起来做个取舍：','从整体优先级看，回答：']
  };
  /* 主题化多角度题池：每个维度 3 个不同镜头，占位符会被作品画像填充 */
  const THEME_ANGLES = {
    D1:[
      { lens:'具体时刻', text:'你说「{pain}」。请把「{user}」在这个时刻前后各做了什么说清楚，别用"用户"这种泛称。', kw:['因为','比如','以前','凑合','当时','{topic}'] },
      { lens:'替代方案', text:'有人觉得「{topic}」这件事用备忘录或手写就够了，为什么非得做成{shape}？请比较两种做法。', kw:['相比','因为','但是','自动','效率','{topic}'] },
      { lens:'需求可证伪', text:'如果「{user}」其实不在「{pain}」这个场景里卡住，你的「{topic}」哪一部分会最先没人用？你怎么验证？', kw:['如果','假设','验证','访谈','反馈','失效','{topic}'] }
    ],
    D2:[
      { lens:'主线数据流', text:'从用户第一次操作「{topic}」到最后拿到结果，中间经过哪几步？输入、处理、保存、反馈分别在哪？', kw:['输入','保存','读取','反馈','流程','{topic}'] },
      { lens:'再次使用', text:'用户第二次打开应用，上一次的「{topic}」为什么还在？说清写到哪、从哪读回来。', kw:['数据库','表','读取','保存','持久化','{data}','{entity}'] },
      { lens:'失败路径', text:'如果「{topic}」那一步保存失败或被中断，用户看到什么、已填内容还在吗？流程还能继续吗？', kw:['失败','提示','重试','保留','回滚','不崩溃','{topic}'] }
    ],
    D3:[
      { lens:'输入输出校验', text:'以「{ai}」为例：给它什么输入、拿回什么输出、你怎么判断输出能用？', kw:['输入','输出','校验','置信','格式','失败','重试','{ai}'] },
      { lens:'规则替代实验', text:'把「{ai}」换成固定 if-else 规则，处理「{topic}」时会在哪些样本上明显下降？给个真实例子。', kw:['规则','下降','比如','例如','泛化','手写','相比','因为'] },
      { lens:'断网降级', text:'「{ai}」的接口断网、超时或返回乱码，「{topic}」这条核心流程怎么走下去？', kw:['断网','超时','失败','降级','提示','本地','保留','重试'] }
    ],
    D4:[
      { lens:'表与字段', text:'讲稿里的「{data}」是怎么组织的？把主要表/字段说一遍，再举一条从「{topic}」到查询的完整读写路径。', kw:['表','字段','{entity}','关联','查询','更新','插入','读写'] },
      { lens:'状态四态', text:'「{topic}」列表页没有数据、搜索无结果、加载中、保存失败各显示什么？', kw:['空状态','提示','加载','失败','重试','没有找到','{topic}'] },
      { lens:'一致性', text:'一次「{topic}」操作中途失败，界面显示和数据状态会不会不一致？你怎么保证？', kw:['事务','一致','失败','回滚','状态','提示','因为','取舍'] }
    ],
    D5:[
      { lens:'模块边界', text:'围绕「{topic}」，你的模块怎么划分？哪个算一个完整模块（有输入、有处理、有结果）？', kw:['模块','界面','输入','处理','结果','{topic}'] },
      { lens:'本人设计的边界', text:'举一处你亲自为「{topic}」想到的空状态或错误提示，说明为什么需要它。', kw:['空状态','错误','提示','失败','因为','比如','用户'] },
      { lens:'完成度对照', text:'如果有按钮点了没反应、或页面靠假数据撑着，按完成度口径算什么？你如何自查「{topic}」这一块？', kw:['假数据','假按钮','未完成','自查','状态','如实','{topic}'] }
    ],
    D6:[
      { lens:'迭代证据', text:'「{topic}」相关的迭代做了几轮？举一轮说清为什么改、依据是什么、改完效果如何。', kw:['因为','依据','反馈','同学','试用','效果','版本','{topic}'] },
      { lens:'三分钟主线', text:'只给 3 分钟演示视频，你砍哪段、保留哪段，才能把「{topic}」的主线和一个失败场景都展示完？', kw:['3分钟','演示','主线','安装','失败场景','取舍','因为'] },
      { lens:'现场翻车', text:'演示时故意制造失败（断网或「{ai}」识别失败），如果应用真的崩了，视频和报告怎么写？', kw:['失败','崩溃','提示','恢复','如实','已知限制','记录'] }
    ],
    D7:[
      { lens:'一句话', text:'用一句话说清「{topic}」给「{user}」解决了什么，不要出现"助手""平台""赋能"。', kw:['给','解决','保存','识别','生成','具体','{topic}'] },
      { lens:'可验证事实', text:'关于「{topic}」，给一个带数字或具体例子的回答，别用形容词。', kw:['比如','例如','个','次','秒','%','实测','数据'] },
      { lens:'自我评估', text:'综合前面几轮，你觉得自己最可能被问倒的是哪个维度？现在就「{topic}」补一句最有力的回答。', kw:['因为','优先','最','薄弱','补','依据','取舍'] }
    ]
  };

  function analyzeScript(script) {
    const text = (script || '').toLowerCase();
    const freq = {};
    DOMAIN.forEach(w => { const n = text.split(w).length - 1; if (n > 0) freq[w] = n; });
    const topics = Object.keys(freq).sort((a,b) => freq[b]-freq[a]).slice(0, 8).map(w => ({ w, n: freq[w] }));
    const flags = {
      ai: /模型|识别|分类|生成|ai|提示词|接口|推理/.test(text),
      db: /表|数据库|sqlite|字段|持久化|增删改查/.test(text),
      exception: /失败|断网|异常|空状态|错误提示|重试/.test(text),
      iteration: /迭代|三轮|版本|试用|反馈/.test(text),
      user: /用户|学生|同学|大二|每周/.test(text)
    };
    const entities = Array.from(new Set((script||'').match(/\b[a-z_][a-z0-9_]{2,}\b/gi) || []))
      .filter(w => !COMMON_EN.has(w.toLowerCase())).slice(0, 8);
    return { topics, flags, entities, length: (script||'').length };
  }

  /* 作品主题画像：让每一题都带上这个作品自己的词，而不是通用套话 */
  function workProfile(ctx) {
    const a = ctx.analysis || analyzeScript(ctx.script);
    const all = [ctx.title, ctx.summary, ctx.targetUser, ctx.painMoment, ctx.script].filter(Boolean).join(' ').toLowerCase();
    const tags = Object.keys(THEME_LEX).filter(t => THEME_LEX[t].some(w => all.indexOf(w) >= 0));
    const ai = THEME_LEX.ai.filter(w => all.indexOf(w) >= 0);
    const data = THEME_LEX.data.filter(w => all.indexOf(w) >= 0);
    const topics = a.topics.map(t => t.w);
    return {
      title: ctx.title || '你的作品', shape: ctx.shape || '桌面应用', summary: ctx.summary || '',
      user: ctx.targetUser || '你的目标用户', pain: ctx.painMoment || '你描述的麻烦时刻',
      tags, tagLabels: tags.map(t => THEME_LABEL[t]), ai, data, entities: a.entities || [], topics,
      topic: topics[0] || ai[0] || data[0] || '这个功能',
      topic2: topics[1] || topics[0] || '这个模块',
      topic3: topics[2] || topics[0] || '核心流程',
      aiName: ai[0] || '模型能力', dataName: data[0] || '本地数据',
      entity: (a.entities || [])[0] || '数据表'
    };
  }

  function fill(tpl, ctx) {
    const p = workProfile(ctx);
    const map = { title:p.title, shape:p.shape, summary:p.summary, user:p.user, pain:p.pain,
      topic:p.topic, topic2:p.topic2, topic3:p.topic3, ai:p.aiName, data:p.dataName,
      entity:p.entity, primary:p.topic };
    return tpl.replace(/\{(\w+)\}/g, (m,k) => map[k] !== undefined ? map[k] : m);
  }

  /* ---- 状态机：难度自适应 + 每维度 2–3 题配额 + 对话过程记忆 ---- */
  function createState(level, maxRounds) {
    const target = Math.max(2, Math.min(3, Math.floor((maxRounds || 14) / DIMENSIONS.length)));
    return { level: level || 1, covered: [], asked: [], round: 0, mode: 'PICK_UNCOVERED', hint: '', sameCount: 0,
      dimCount: {}, targetPerDim: target, lastDim: null, lastScore: null, lastMiss: [],
      lastLens: '', focus: null };
  }
  function decide(state, q, ev) {
    const s = Object.assign({}, state, {
      covered: state.covered.slice(), asked: state.asked.slice(),
      dimCount: Object.assign({}, state.dimCount || {}), lastMiss: (ev.miss || []).slice(0, 2)
    });
    s.covered = Array.from(new Set(s.covered.concat([q.dimension])));
    s.asked.push(q.dimension + '-L' + q.level + '-' + q.angleIdx);
    s.dimCount[q.dimension] = (s.dimCount[q.dimension] || 0) + 1;
    s.round++;
    s.lastDim = q.dimension; s.lastScore = ev.score; s.lastLens = q.lens || '基础角度';
    s.focus = null;   // focus 只对紧接的下一轮生效，避免长期锁死在单一维度
    if (ev.score < 40) {
      s.level = Math.max(1, s.level - 1);
      s.sameCount = (s.sameCount || 0) + 1;
      // 连续两次答不上就换维度，避免在同一维度反复降档卡死
      s.mode = s.sameCount >= 2 ? 'PICK_UNCOVERED' : 'SAME_DIM_EASIER';
      s.hint = '上一轮依据不足，已降低难度';
      s.focus = q.dimension;   // 短板维度下一轮优先补一道基础题
      if (s.sameCount === 2) s.targetPerDim = Math.min(3, (s.targetPerDim || 2) + 1);
    } else if (ev.score < 75) { s.mode = 'PICK_UNCOVERED'; s.hint = ''; s.sameCount = 0; s.focus = null; }
    else { s.level = Math.min(5, s.level + 1); s.mode = 'DEEPEN_OR_SYNTHESIZE'; s.hint = '回答扎实，已提升难度'; s.sameCount = 0; s.focus = null; }
    return s;
  }
  function dimCount(state, id) { return (state.dimCount && state.dimCount[id]) || 0; }
  function pickDimension(state) {
    const target = state.targetPerDim || 2;
    // 降档后先在当前维度补一道更基础的题（未达配额时）
    if (state.mode === 'SAME_DIM_EASIER' && state.lastDim && dimCount(state, state.lastDim) < target) return state.lastDim;
    const under = DIMENSIONS.filter(d => dimCount(state, d.id) < target);
    if (under.length) {
      if (state.focus && dimCount(state, state.focus) < 2 && under.some(d => d.id === state.focus)) return state.focus;
      const sorted = under.slice().sort((a,b) => dimCount(state,a.id) - dimCount(state,b.id));
      return state.mode === 'DEEPEN_OR_SYNTHESIZE' ? sorted[sorted.length-1].id : sorted[0].id;
    }
    // 全部达标后轮转到题数最少的维度，上限 3 题/维
    const room = DIMENSIONS.filter(d => dimCount(state, d.id) < Math.max(3, target));
    const list = room.length ? room : DIMENSIONS.slice();
    return list.slice().sort((a,b) => dimCount(state,a.id) - dimCount(state,b.id))[0].id;
  }
  /* 主题化候选题：基础题库（每维 5 条）+ 主题镜头（每维 3 条），共 8 个角度 */
  function themeAngles(dim, ctx) {
    const p = workProfile(ctx);
    return (THEME_ANGLES[dim] || []).map((t, i) => ({
      idx:'t' + i, lens:t.lens, text:t.text,
      kw:Array.from(new Set((t.kw || []).map(k => k.indexOf('{') === 0 ? fill(k, ctx) : k)
        .concat([p.topic, p.aiName, p.dataName]).filter(Boolean))).slice(0, 8),
      hint:'', theme:true, near:.6
    }));
  }
  function angleCandidates(dim, level, ctx) {
    const base = BANK[dim].map((p, i) => ({ idx:'b' + i, lens:'基础角度', text:p.q, kw:p.kw,
      hint:p.hint, theme:false, near:1 - Math.abs(i - (level - 1)) / 5 }));
    return base.concat(themeAngles(dim, ctx));
  }
  function pickAngle(state, dim, level, ctx) {
    const all = angleCandidates(dim, level, ctx);
    const used = (idx) => state.asked.some(k => k.indexOf(dim + '-L') === 0 && k.endsWith('-' + idx));
    let cands = all.filter(a => !used(a.idx));
    if (!cands.length) cands = all;   // 角度问尽后轮转复用，但配合难度与镜头仍不重样
    const scored = cands.map(a => ({ a,
      w: (a.near || .5) * 1.1 + (a.theme ? .6 : 0) + (a.lens === state.lastLens ? -1.5 : 0) + Math.random() * .4 }))
      .sort((x,y) => y.w - x.w);
    const a = scored[0].a;
    return { idx:a.idx, text:a.text, kw:a.kw, hint:a.hint, lens:a.lens, theme:a.theme };
  }

  /* ---- 本地出题：主题词注入 + 难度引导 + 承接上一轮表现的追问 ---- */
  function localQuestion(state, ctx) {
    const dim = pickDimension(state);
    let level = state.level;
    if (state.mode === 'SAME_DIM_EASIER') level = Math.max(1, level);
    const a = pickAngle(state, dim, level, ctx);
    let q = fill(a.text, ctx);
    if (a.theme) {
      const leads = LEVEL_LEAD[level] || LEVEL_LEAD[1];
      q = fill(leads[Math.floor(Math.random() * leads.length)], ctx) + q;
    }
    const an = ctx.analysis || analyzeScript(ctx.script);
    if (an.topics.length && Math.random() < .6) {
      q += ' 请结合「' + an.topics[Math.floor(Math.random()*Math.min(3,an.topics.length))].w + '」来说。';
    }
    // 依据对话过程实时调整：承接上一轮缺失要点
    if (state.lastMiss && state.lastMiss.length && state.lastDim === dim && state.round > 0) {
      q = '上一轮你还缺少「' + String(state.lastMiss[0]).slice(0, 14) + '」，' + q;
    }
    const persona = PERSONAS.find(p => p.id === ctx.persona) || PERSONAS[0];
    return { dimension: dim, level, angleIdx: a.idx, angle: a.lens,
      question: q, keywords: a.kw, hint: state.mode === 'SAME_DIM_EASIER' ? (a.hint || '上一轮依据不足，已降低难度') : '',
      persona: persona.name, lens: a.lens };
  }

  /* ---- 回答评价：启发式（离线）/ 模型（在线） ---- */
  const AVOID = ['以后再做','敬请期待','大概','可能吧','不知道','应该可以','没考虑','不清楚','以后再说','差不多'];
  const GOOD = ['因为','比如','例如','相比','取舍','如果','优先','实测','数据','字段','表','失败','提示','重试','迭代','模型','规则','具体'];
  function localEvaluate(answer, q, ctx) {
    const t = (answer || '').trim();
    const hit = [], miss = [];
    let score = 0;
    if (!t) return { score:0, hit, miss:['未作答'], reason:'没有回答内容', comment:'未作答，无法评估。', offline:true };
    const len = t.length;
    score += len < 10 ? 12 : len < 30 ? 32 : len < 80 ? 52 : len < 200 ? 68 : 72;
    const kw = (q.keywords || []);
    let kwHit = 0;
    kw.forEach(k => { if (t.toLowerCase().indexOf(k.toLowerCase()) >= 0) { kwHit++; hit.push(k); } });
    if (kw.length) score += Math.round(18 * kwHit / Math.min(kw.length, 5));
    else miss.push('要点未命中');
    let goodHit = 0; GOOD.forEach(g => { if (t.indexOf(g) >= 0) goodHit++; });
    score += Math.min(12, goodHit * 3);
    if (/\d|[一二三四五六七八九十]张|次|秒|%|分钟/.test(t)) { score += 5; hit.push('含具体数据/例子'); }
    else miss.push('缺少具体数据或例子');
    let avoid = 0; AVOID.forEach(a => { if (t.indexOf(a) >= 0) avoid++; });
    score -= avoid * 9;
    if (avoid) miss.push('含回避性表述');
    if (q.level >= 3 && !/因为|相比|取舍|如果|优先|权衡|但是/.test(t)) { score -= 8; miss.push('未给出权衡与依据'); }
    if (q.level >= 4 && !/如果|失败|断网|异常|空|边界|降级/.test(t)) { score -= 6; miss.push('未触及边界情形'); }
    const an = ctx.analysis || analyzeScript(ctx.script);
    if (an.topics.length && an.topics.slice(0,3).some(x => t.indexOf(x.w) >= 0)) { score += 4; hit.push('与讲稿一致'); }
    else miss.push('与讲稿内容衔接不足');
    score = Math.max(0, Math.min(100, Math.round(score)));
    const comment = score >= 75 ? '扣题且有依据，追问可以加压。' : score >= 40 ? '基本扣题，依据与细节还不足。' : '回答偏空泛或回避，需要降档补基础。';
    return { score, hit, miss, reason: '按长度、要点命中、具体依据与回避表述综合判定', comment, offline: true };
  }

  /* ---- 可选 LLM 引擎 ---- */
  function systemPrompt(ctx) {
    const p = PERSONAS.find(x => x.id === ctx.persona) || PERSONAS[0];
    const w = workProfile(ctx);
    return `你是「演示预演官」的评审委员，不是助手，不主动帮忙答题、不鼓励、不给答案。职责是追问与评估。
人设：${p.name}（${p.style}）
作品：${ctx.title}｜形态：${ctx.shape}｜概述：${ctx.summary}
作品主题标签：${w.tagLabels.join('、')||'通用'}｜核心主题词：${w.topic}｜相关词：${w.topics.slice(0,5).join('、')}｜关键实体：${w.entities.join('、')||'无'}
讲稿全文：\n${ctx.script}\n
评分维度：${DIMENSIONS.map(d=>d.id+' '+d.name).join('；')}
难度档位：L1 事实复述 / L2 解释与举例 / L3 反驳与权衡 / L4 边界与反事实 / L5 跨维度综合。
规则：每轮只问一个短而具体的问题；必须把作品主题词、目标用户或麻烦时刻写进问题里，禁止通用套话；每个维度问 2–3 题，优先补足题数不足的维度；换一个与上一轮不同的切入镜头；不重复问过的角度；回答<40分降一档、40-74维持换维度、>=75升一档；难度上限L5下限L1。
单轮输出严格 JSON（无 Markdown 代码块、无多余文字）：
{"dimension":"D3","level":3,"angle":"角度名","question":"问题","hint":"仅降档时给提示，否则空串"}`;
  }
    /* 断网短路与错误归一化：离线时立即降级，不让界面长时间等待 */
  function offlineReason(e) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return '网络已断开';
    if (e && e.name === 'AbortError') return '接口超时';
    const m = e && e.message ? String(e.message) : '未知错误';
    if (/Failed to fetch|NetworkError|Network request failed|ERR_/i.test(m)) return '网络连接失败';
    return '接口失败：' + m;
  }
  function ensureOnline() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('网络已断开');
  }
  async function llmRequest(cfg, sys, user) {
    ensureOnline();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const r = await fetch(cfg.endpoint, {
        method:'POST', signal:ctrl.signal,
        headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer ' + cfg.key },
        body: JSON.stringify({ model: cfg.model || 'gpt-4o-mini', temperature:.7,
          messages:[{role:'system',content:sys},{role:'user',content:user}] })
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      const txt = d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content || '';
      return JSON.parse(txt.replace(/^```(?:json)?|```$/g,'').trim());
    } finally { clearTimeout(timer); }
  }
  async function llmQuestion(state, ctx, cfg) {
    const covered = state.covered.join(',') || '无';
    const w = workProfile(ctx);
    const quotas = DIMENSIONS.map(d => d.id + '×' + dimCount(state, d.id)).join('，');
    const d = await llmRequest(cfg, systemPrompt(ctx),
      `当前状态：第${state.round+1}轮，难度L${state.level}，每维度目标 ${state.targetPerDim||2} 题，各维度已问[${quotas}]，已覆盖[${covered}]，模式${state.mode}。
       上一轮：维度${state.lastDim||'无'}、得分${state.lastScore==null?'无':state.lastScore}、镜头${state.lastLens||'无'}、缺失要点[${(state.lastMiss||[]).join('、')||'无'}]。
       主题标签：${w.tagLabels.join('、')||'通用'}；主主题词：${w.topic}；关键实体：${w.entities.join('、')||'无'}。
       已问角度：${state.asked.join(',')||'无'}。
       要求：优先补足题数不足的维度；换一个与上一轮不同的切入镜头；把主题词、目标用户或麻烦时刻写进问题里，问得具体，不要通用套话；按状态机选难度，输出下一题 JSON。`);
    const dim = DIMENSIONS.some(x => x.id === d.dimension) ? d.dimension : pickDimension(state);
    return { dimension:dim, level:Math.max(1,Math.min(5,Number(d.level)||state.level)), angleIdx:'llm',
      angle:d.angle||'模型生成', question:d.question||localQuestion(state,ctx).question,
      keywords:DIMENSIONS.find(x=>x.id===dim).kw, hint:d.hint||'', persona:'模型评委', lens:d.angle||'模型生成' };
  }
  async function llmEvaluate(answer, q, ctx, cfg) {
    const d = await llmRequest(cfg, systemPrompt(ctx),
      `你是评审委员。问题（${q.dimension} L${q.level}）：${q.question}\n学生回答：${answer}\n
       先给≤40字短评（只评是否扣题与依据，不夸奖），再输出严格 JSON：
       {"score":0-100,"hit":["命中的要点"],"miss":["缺失或含糊的要点"],"reason":"一句话依据"}`);
    return { score:Math.max(0,Math.min(100,Number(d.score)||0)), hit:d.hit||[], miss:d.miss||[],
      reason:d.reason||'', comment:(d.reason||'已评价').slice(0,40), offline:false };
  }

  /* ---- 对外统一入口 ---- */
  async function nextQuestion(state, ctx, cfg) {
    if (cfg && cfg.endpoint && cfg.key) {
      try { return { q: await llmQuestion(state, ctx, cfg), offline:false }; }
      catch (e) { return { q: localQuestion(state, ctx), offline:true, error: offlineReason(e) }; }
    }
    return { q: localQuestion(state, ctx), offline:true };
  }
  async function evaluate(answer, q, ctx, cfg) {
    if (cfg && cfg.endpoint && cfg.key) {
      try { return { ev: await llmEvaluate(answer, q, ctx, cfg), offline:false }; }
      catch (e) { return { ev: localEvaluate(answer, q, ctx), offline:true, error: offlineReason(e) }; }
    }
    return { ev: localEvaluate(answer, q, ctx), offline:true };
  }

  function shouldEnd(state, maxRounds) {
    const target = state.targetPerDim || 2;
    const done = DIMENSIONS.every(d => dimCount(state, d.id) >= target);
    const minRounds = Math.min(maxRounds, DIMENSIONS.length * target);
    return state.round >= maxRounds || (done && state.round >= minRounds);
  }

  /* ---- 提交前合理性检测 ----
     纯本地启发式，不发起任何模型请求：内容无意义时直接拦下，避免空转追问浪费 token。 */
  const JUNK = /(asdf|qwer|zxcv|123456|abcdef|哈哈|啊啊|测试文本|乱码|xxxx|aaaa|dddd)/i;
  function validateSetup(ctx) {
    const s = String(ctx.script || '').trim();
    const issues = [];
    const stats = { chars:s.length, han:0, sentences:0, topics:0, link:0 };
    let score = 28;   // 基础分
    const fields = [
      ['作品名称', ctx.title, 4, '写出作品的具体名称，不要用「我的作品」「demo」这类泛称'],
      ['一句话概述', ctx.summary, 12, '说清「给谁用、解决什么麻烦、AI 在核心流程里做什么」'],
      ['目标用户', ctx.targetUser, 5, '写到具体人群与身份，例如「每周要交三份课程作业的大二学生」'],
      ['麻烦时刻', ctx.painMoment, 6, '写出一个有时间、有场景的具体卡点']
    ];
    fields.forEach(([label, v, min, tip]) => {
      const t = String(v || '').trim();
      if (!t || t.length < min) { score -= 8; issues.push({ text:`${label}缺失或过短（${t.length} 字）`, hint:tip }); }
      else score += 5;
    });
    // 讲稿体量
    if (s.length >= 300) score += 34;
    else if (s.length >= 180) score += 27;
    else if (s.length >= 120) score += 18;
    else if (s.length >= 60) score += 8;
    else { score -= 10; issues.push({ text:`讲稿只有 ${s.length} 字，内容过少`, hint:'讲稿至少写 120 字以上，覆盖主流程、数据、AI 能力点、异常与迭代，评委才有依据追问' }); }
    // 中文实词率
    const han = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
    stats.han = han;
    const ratio = s.length ? han / s.length : 0;
    if (s.length > 40 && ratio < .3) { score -= 14; issues.push({ text:`中文实词占比仅 ${Math.round(ratio*100)}%，疑似粘贴了代码、乱码或纯符号`, hint:'请粘贴演示要讲的中文讲稿正文，而不是源代码或随机字符' }); }
    else if (ratio >= .45) score += 12;
    else if (ratio >= .3) score += 5;
    // 字符多样性与重复串
    const compact = s.replace(/\s/g, '');
    const uniq = new Set(compact.split('')).size;
    if (compact.length > 20 && uniq / compact.length < .12) { score -= 20; issues.push({ text:'字符几乎重复，像是键盘乱敲', hint:'换成正经讲稿内容再提交' }); }
    else if (compact.length > 20 && uniq / compact.length >= .3) score += 8;
    if (/^(.)\1{5,}$/.test(compact) || JUNK.test(s) || /(.{1,3})\1{4,}/.test(s)) {
      score -= 18; issues.push({ text:'检测到无意义重复串或占位文本', hint:'删掉占位内容，补上真实的演示讲解' });
    }
    // 成句程度
    const sentences = s.split(/[。！？!?；;\n]+/).filter(x => x.trim().length >= 6).length;
    stats.sentences = sentences;
    if (s.length > 60 && sentences < 3) { score -= 12; issues.push({ text:'讲稿缺少成句表达，读起来像关键词堆砌', hint:'按演示顺序写成完整句子，至少 3–5 句' }); }
    else if (sentences >= 5) score += 10;
    else if (sentences >= 3) score += 5;
    // 与作品信息的关联度
    const segs = [ctx.title, ctx.summary, ctx.targetUser, ctx.painMoment].filter(Boolean).join(' ')
      .match(/[\u4e00-\u9fa5]{2,4}|[a-z]{3,}/gi) || [];
    const usable = Array.from(new Set(segs.map(x => x.toLowerCase()))).filter(x => x.length >= 2).slice(0, 24);
    const low = s.toLowerCase();
    const hits = usable.filter(w => low.indexOf(w) >= 0).length;
    stats.link = usable.length ? Math.round(hits / usable.length * 100) : 0;
    if (usable.length >= 4) {
      if (stats.link < 15) { score -= 12; issues.push({ text:`讲稿与作品信息几乎对不上（关联度 ${stats.link}%）`, hint:'讲稿里要实际出现作品名称、目标用户、麻烦时刻或概述里的内容' }); }
      else if (stats.link >= 40) score += 12;
      else score += 5;
    }
    // 主题可辨识度
    const a = analyzeScript(s);
    stats.topics = a.topics.length;
    if (a.topics.length < 2) { score -= 10; issues.push({ text:'讲稿里看不出可追问的作品主题', hint:'写清核心功能、AI 能力点、数据表或迭代过程，评委会据此设计不同角度的问题' }); }
    else score += a.topics.length >= 5 ? 12 : 7;
    score = Math.max(0, Math.min(100, Math.round(score)));
    return { ok: score >= 60 && issues.length <= 1, score,
      level: score >= 80 ? '高' : score >= 60 ? '中' : '低', issues, stats };
  }

  /* ---- 汇总报告 ---- */
  function buildReport(session, qaList) {
    const dims = {};
    DIMENSIONS.forEach(d => {
      const rows = qaList.filter(q => q.dimension === d.id);
      if (!rows.length) { dims[d.id] = { score:0, covered:false, count:0 }; return; }
      let sum = 0, wsum = 0;
      rows.forEach(r => { const w = 1 + .15 * ((r.level||1) - 1); sum += r.score * w; wsum += w; });
      dims[d.id] = { score: Math.round(sum/wsum), covered:true, count:rows.length };
    });
    const total = Math.round(DIMENSIONS.reduce((s,d) => s + dims[d.id].score * d.weight, 0));
    const sorted = DIMENSIONS.slice().sort((a,b) => dims[b.id].score - dims[a.id].score);
    const strengths = sorted.slice(0,2).filter(d=>dims[d.id].covered)
      .map(d => `${d.name}（${dims[d.id].score} 分）：${dims[d.id].count} 轮追问中回答较为稳定`);
    const weaknesses = sorted.slice(-3).reverse().map(d => dims[d.id].covered
      ? `${d.name}（${dims[d.id].score} 分）：${(qaList.filter(q=>q.dimension===d.id).flatMap(q=>q.miss||[]).filter((v,i,a)=>a.indexOf(v)===i).slice(0,2).join('、')||'依据与细节不足')}`
      : `${d.name}：本场未覆盖，按 0 分计入；建议加练该维度`);
    const suggestions = sorted.slice(-3).reverse().map((d,i) => {
      const tips = {
        D1:'补一段具体用户故事：写出某个人、某个时间点、他现在怎么凑合解决，并在讲稿开头点明。',
        D2:'画一张数据流图，标出从输入到保存再到第二次打开读取的每一步，演示视频按这条线走。',
        D3:'准备一个"换成固定规则就失败"的真实样本，并写清模型输入、输出与失败降级路径。',
        D4:'补齐三张表的字段说明与一条真实读写路径，逐个列出空状态、加载、成功、失败四种界面反馈。',
        D5:'填写完成度对照表，如实标注未完成项；补一处本人设计的空状态或错误提示并说明原因。',
        D6:'把三轮迭代整理成"改了什么、依据是什么、效果如何"，并在 3 分钟视频里安排一个失败场景。',
        D7:'练习用一句话讲清作品，每个回答至少带一个数字或例子；准备解释一段关键代码的实现。'
      };
      return `${i+1}. 【${d.name}】${tips[d.id]}`;
    });
    const grade = total >= 85 ? '预演表现稳定，可以准备录制演示视频' : total >= 70 ? '主线成立，按建议补短板后再录' : total >= 50 ? '存在明显缺口，建议先改讲稿再预演一次' : '建议重做一次完整预演，逐条补问题清单';
    return { dimensions:dims, total, grade, strengths, weaknesses, suggestions,
      questionList: qaList.map((q,i) => ({ round:q.round, dimension:q.dimension, level:q.level,
        question:q.question, answer:q.answer, score:q.score, comment:q.comment,
        hit:q.hit||[], miss:q.miss||[] })) };
  }

  /* ---- 通用模型文本接口：自由对话 / 分析对话过程 ---- */
  async function modelText(cfg, sys, user) {
    ensureOnline();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    try {
      const r = await fetch(cfg.endpoint, {
        method:'POST', signal:ctrl.signal,
        headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer ' + cfg.key },
        body: JSON.stringify({ model: cfg.model || 'gpt-4o-mini', temperature:.6,
          messages:[{role:'system',content:sys},{role:'user',content:user}] })
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      const t = (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '';
      if (!t) throw new Error('模型未返回内容');
      return String(t).trim();
    } finally { clearTimeout(timer); }
  }
  async function testConnection(cfg) {
    const t0 = Date.now();
    try {
      const txt = await modelText(cfg, '你是连通性测试助手，只回复“连接正常”四个字。', '请回复：连接正常');
      return { ok:true, ms:Date.now()-t0, preview:txt.slice(0,60) };
    } catch (e) {
      return { ok:false, ms:Date.now()-t0, error: offlineReason(e) };
    }
  }

  return { DIMENSIONS, LEVELS, PERSONAS, BANK, THEME_ANGLES, analyzeScript, workProfile,
           themeAngles, localQuestion, createState, decide, shouldEnd, validateSetup,
           nextQuestion, evaluate, buildReport, systemPrompt, localEvaluate,
           modelText, testConnection };
})();
