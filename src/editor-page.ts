/** Возвращает браузерный интерфейс редактора с одноразовым локальным токеном сессии. */
export const editorPage = (token: string): string => `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Ebb Style DNA — локальный редактор</title>
  <style>
    :root{font:16px/1.5 system-ui,sans-serif;color:#20242a;background:#f4f3ef}*{box-sizing:border-box}body{margin:0}header{background:#20242a;color:white;padding:18px 24px}h1{font-size:1.2rem;margin:0}main{display:grid;grid-template-columns:minmax(230px,300px) 1fr;gap:20px;padding:20px;max-width:1440px;margin:auto}section,aside{background:white;border:1px solid #d8d8d2;border-radius:10px;padding:16px;margin-bottom:16px}button,input,select,textarea{font:inherit}button{border:1px solid #687077;border-radius:6px;padding:7px 12px;background:#fff;cursor:pointer;margin:3px}button.primary{background:#235a46;color:#fff;border-color:#235a46}button:disabled{opacity:.5;cursor:default}input,select,textarea{border:1px solid #aeb3b5;border-radius:5px;padding:7px;width:100%;margin:4px 0 10px}textarea{min-height:84px}label{display:block;font-weight:600;font-size:.9rem}.item{padding:10px;border-bottom:1px solid #e6e5e0;cursor:pointer}.item:hover,.item.selected{background:#edf4ef}.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.row>*{flex:1}.muted{color:#62686c;font-size:.9rem}.error{color:#a42626;white-space:pre-wrap}.rule{border:1px solid #deded8;padding:12px;border-radius:8px;margin:12px 0}.evidence{background:#f4f7f5;border-left:3px solid #60927d;padding:8px;margin:6px 0;font-size:.9rem}.unknown{color:#735f11}.badge{display:inline-block;padding:2px 7px;background:#ece9df;border-radius:10px;font-size:.78rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f3ef;padding:10px;border-radius:6px}.hide{display:none}.conflict{border-left:4px solid #be711e;padding-left:12px;margin:12px 0}@media(max-width:800px){main{grid-template-columns:1fr;padding:12px}}
  </style>
</head>
<body>
<header><h1>Ebb Style DNA · локальный редактор паспортов</h1><a style="color:#fff" href="/studies">Слепое исследование ассетов</a></header>
<main>
  <nav>
    <section><h2>Учётные данные OpenAI</h2><p id="credentialStatus" class="muted">Проверка локального хранилища…</p>
      <label>API key<input id="openAiKey" type="password" autocomplete="new-password" spellcheck="false" placeholder="sk-…"></label>
      <div class="row"><button id="saveOpenAiKey" class="primary">Сохранить в macOS Keychain</button><button id="deleteOpenAiKey">Удалить ключ</button></div>
      <button id="allowEnvironmentKey">Разрешить OPENAI_API_KEY на эту сессию</button>
      <p class="muted">Ключ из окружения используется только после отдельного согласия и только до перезапуска редактора.</p>
    </section>
    <section><h2>Библиотека стилей</h2><div id="library"></div>
      <h3>Новый паспорт</h3>
      <label>ID стиля<input id="newStyleId" placeholder="my-style"></label>
      <label>Название<input id="newTitle" placeholder="Мой стиль"></label>
      <label>Категория<select id="newCategory"><option value="symbol">Символ</option><option value="character">Персонаж</option><option value="environment">Окружение</option><option value="ui">Интерфейс</option></select></label>
      <button class="primary" id="createStyle">Создать пустой паспорт</button>
      <h3>Импорт паспорта</h3><label>JSON-паспорт (до 1 МиБ)<input id="passportFile" type="file" accept=".json,application/json"></label><button id="importPassport">Импортировать паспорт</button>
    </section>
    <section><h2>Импортированные изображения</h2><div id="catalogs" class="muted">Каталоги не найдены</div>
      <label>Анализ<select id="analysisMode"><option value="local">Локальные измерения</option><option value="fixture">Синтетический анализатор plan-2</option><option value="http">Внешний анализатор HTTP</option></select></label>
      <label>Получатель<input id="recipient" placeholder="для OpenAI: openai:responses"></label>
      <button id="analyze" class="primary" disabled>Запустить анализ</button>
    </section>
  </nav>
  <div>
    <section id="welcome"><h2>Выберите стиль или создайте паспорт</h2><p class="muted">Редакции, основания анализа и задания хранятся в выбранном локальном каталоге данных.</p></section>
    <section id="editor" class="hide"></section>
    <section id="details" class="hide"></section>
    <section id="message" class="hide"></section>
  </div>
</main>
<script>
/** Одноразовый токен, подтверждающий same-origin запросы интерфейса. */
const token = ${JSON.stringify(token)};
/** Данные стилей и доступных каталогов из локального сервиса. */
let library = {styles:[],catalogs:[]};
/** ID открытого стиля. */
let active = null;
/** Номер редакции, на основе которой открыт текущий ввод. */
let baseRevision = null;
/** Счётчик версии формы, на основе которой открыт текущий ввод. */
let baseVersion = null;
/** Неизменяемый снимок паспорта, который редактирует пользователь. */
let basePassport = null;
/** Паспорт, фактически отображённый в форме, включая предложенный конфликтный вариант. */
let formPassport = null;
/** ID конфликта, загруженного в форму для явного объединения. */
let editingConflictId = null;
/** Текущие редакции, задания и конфликты открытого стиля. */
let currentDetail = null;
/** Возвращает DOM-элемент по ID интерфейса. @param {string} id Идентификатор элемента. @returns {HTMLElement} Найденный элемент. */
const $ = (id) => document.getElementById(id);

/** Выполняет защищённый same-origin запрос к локальному редактору. */
async function api(path, options={}) {
  /** Заголовки same-origin запроса и токен локальной сессии. */
  const headers = {...(options.headers||{}), 'x-ebb-token':token};
  if (options.body) headers['content-type']='application/json';
  /** Ответ локального HTTP сервиса. */
  const response = await fetch(path,{...options,headers});
  /** Тип данных ответа для выбора JSON или текста. */
  const type = response.headers.get('content-type')||'';
  /** Декодированное тело ответа. */
  const value = type.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) throw new Error(value.error||value||'Ошибка запроса');
  return value;
}

/** Загружает только безопасные флаги наличия ключа, не читая секрет в браузер. */
async function refreshCredentialStatus() {
  /** Безопасная сводка наличия ключа, без его значения. */
  const status=await api('/api/credentials/status',{method:'POST',body:'{}'});
  /** Текст состояния системного Keychain для пользователя. */
  const state=status.keychainConfigured?'Ключ сохранён в macOS Keychain.':status.keychainAvailable?'Ключ не задан. Keychain доступен.':'Keychain доступен только в установленном приложении.';
  /** Текст наличия переменной окружения без раскрытия её значения. */
  const env=status.environmentKeyAvailable?' В окружении процесса найден OPENAI_API_KEY.':'';
  $('credentialStatus').textContent=state+env+(status.environmentKeyConsent?' Согласие на env-ключ действует до закрытия приложения.':'');
}

/** Сохраняет введённый секрет в системный Keychain и сразу очищает поле. */
async function saveOpenAiKey() {
  /** Поле ввода, содержимое которого не сохраняется в браузерном хранилище. */
  const input=$('openAiKey');
  /** Введённый владельцем ключ для передачи по локальному same-origin каналу. */
  const key=input.value;
  if(!key)throw new Error('Введите API key');
  await api('/api/credentials/save',{method:'POST',body:JSON.stringify({key})});
  input.value=''; await refreshCredentialStatus(); message('Ключ сохранён в macOS Keychain.');
}

/** Удаляет сохранённый ключ после отдельного подтверждения. */
async function deleteOpenAiKey() {
  if(!window.confirm('Удалить сохранённый в macOS Keychain ключ OpenAI?'))return;
  await api('/api/credentials/delete',{method:'POST',body:'{}'});
  await refreshCredentialStatus(); message('Ключ удалён из macOS Keychain.');
}

/** Запрашивает отдельное согласие на env-ключ до закрытия текущего редактора. */
async function allowEnvironmentKey() {
  /** Ответ владельца для отдельного согласия на env-ключ. */
  const confirm=window.confirm('Разрешить использовать OPENAI_API_KEY из окружения этого процесса для запросов OpenAI до перезапуска редактора?');
  await api('/api/credentials/environment-consent',{method:'POST',body:JSON.stringify({confirm})});
  await refreshCredentialStatus(); message(confirm?'Согласие действует только в этой сессии редактора.':'Согласие на env-ключ отозвано.');
}

/** Показывает сообщение об ошибке или выполненном действии. */
function message(text,error=false) {
  /** Элемент уведомления для пользователя. */
  const element=$('message'); element.classList.remove('hide');
  element.className=error?'error':'muted'; element.textContent=text;
}

/** Загружает библиотеку и доступные каталоги plan-2. */
async function refreshLibrary() {
  library=await api('/api/library');
  $('library').innerHTML=library.styles.map(
    /** Формирует карточку паспорта с последней сохранённой редакцией. */
    item=>'<div class="item" data-style="'+escapeHtml(item.styleId)+'"><strong>'+escapeHtml(item.title)+'</strong><br><span class="muted">'+escapeHtml(item.styleId)+' · редакция '+item.latest.revision+' · '+item.latest.status+'</span></div>',
  ).join('')||'<p class="muted">Пока нет сохранённых стилей.</p>';
  document.querySelectorAll('[data-style]').forEach(
    /** Назначает действие открытия карточке выбранного стиля. */
    node=>node.addEventListener('click',
      /** Открывает редакцию выбранного стиля. */
      ()=>openStyle(node.getAttribute('data-style')),
    ),
  );
  $('catalogs').innerHTML=library.catalogs.map(
    /** Формирует строку импортированного набора изображений. */
    (catalog,index)=>'<div class="item"><label><input type="radio" name="catalog" value="'+escapeHtml(catalog.id)+'" '+(index===0?'checked':'')+'>'+escapeHtml(catalog.styleId)+' · '+catalog.count+' изображ.</label><span class="muted">'+escapeHtml(catalog.reservedSubject)+'</span></div>',
  ).join('')||'Импортируйте набор через CLI plan-2.';
  $('analyze').disabled=library.catalogs.length===0;
}

/** Экранирует текст перед выводом в разметку интерфейса. */
function escapeHtml(value) { return String(value).replace(/[&<>"']/g,
  /** Преобразует управляющие символы HTML в безопасные сущности. */
  char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]),
); }

/** Открывает выбранную редакцию, задания и неразрешённые изменения. */
async function openStyle(styleId,revision=null) {
  editingConflictId=null;
  active=styleId; currentDetail=await api('/api/styles/'+encodeURIComponent(styleId));
  /** Запрошенный снимок редакции или самая новая редакция. */
  const selected=revision ? currentDetail.revisions.find(
    /** Выбирает запрошенную редакцию из истории стиля. */
    item=>item.revision===revision,
  ) : currentDetail.revisions[0];
  if(!selected) throw new Error('Редакция не найдена');
  baseRevision=selected.revision;
  baseVersion=selected.version;
  basePassport=structuredClone(selected.passport);
  renderEditor(selected,currentDetail);
}

/** Строит форму редактирования и панель оснований рядом с правилами. */
function renderEditor(record,detail) {
  $('welcome').classList.add('hide'); $('editor').classList.remove('hide'); $('details').classList.remove('hide');
  /** Проверенная модель паспорта открытой редакции. */
  const passport=record.passport;
  formPassport=structuredClone(passport);
  $('editor').innerHTML='<div class="row"><div><h2>'+escapeHtml(passport.styleId)+'</h2><span class="badge">Редакция '+record.revision+' · '+record.status+'</span></div><div><label>Редакция для сравнения<select id="compareRevision">'+detail.revisions.map(
    /** Формирует пункт списка сохранённых редакций. */
    item=>'<option value="'+item.revision+'">'+item.revision+' · '+item.status+'</option>',
  ).join('')+'</select></label></div></div><h3>Правила</h3><div id="rules"></div><button id="addRule">Добавить правило</button><h3>Брифы</h3><div id="briefs"></div><button id="addBrief">Добавить бриф</button><div class="row"><button id="save" class="primary">Сохранить черновик</button><button id="approve">Утвердить редакцию</button><button id="exportJson">Экспорт JSON</button><button id="exportMarkdown">Экспорт Markdown</button></div><label>Бриф сохранённой редакции <select id="jobBrief">'+passport.briefs.map(
    /** Предлагает для задания только брифы сохранённой редакции. */
    brief=>'<option value="'+escapeHtml(brief.id)+'">'+escapeHtml(brief.id)+' · '+escapeHtml(brief.subject)+'</option>',
  ).join('')+'</select></label><label>Операция <select id="executionOperation"><option value="generation">Генерация</option><option value="analysis">Анализ референсов</option><option value="edit">Правка исходника</option></select></label><label>Исходник для правки · ID<input id="executionSourceId"></label><label>Что изменить в исходнике<textarea id="executionEditInstruction" rows="3"></textarea></label><label><input id="confirmTransfer" type="checkbox"> Подтверждаю отправку изображений выбранному получателю</label><label>Исполнение <select id="executionMode"><option value="agent">Внешний агент</option><option value="openai">OpenAI Responses API</option></select></label><button id="createJob">Создать задание</button>';
  $('rules').innerHTML=passport.rules.map(
    /** Строит редактируемое правило вместе с основаниями. */
    (rule,index)=>ruleEditor(rule,index,record.analysis),
  ).join('')||'<p class="muted">Правил пока нет.</p>';
  document.querySelectorAll('[data-remove]').forEach(
    /** Назначает действие удаления строки правила. */
    button=>button.onclick=
      /** Удаляет только выбранную форму правила. */
      ()=>button.closest('.rule').remove(),
  );
  $('briefs').innerHTML=passport.briefs.map(
    /** Строит форму редактирования каждого сохранённого брифа. */
    brief=>briefEditor(brief),
  ).join('')||'<p class="unknown" data-no-briefs>Брифы не заданы.</p>';
  connectBriefRemoval();
  $('addBrief').onclick=
    /** Добавляет новый бриф с уникальным устойчивым ID. */
    ()=>addBrief();
  if(record.analysis?.observations) {
    /** Категории, упомянутые в брифах паспорта. */
    const categories=[...new Set(passport.briefs.map(
      /** Собирает категории всех брифов паспорта. */
      brief=>brief.category,
    ))];
    /** Категории без поддерживающих наблюдений. */
    const unknown=categories.filter(
      /** Находит категории без визуальных наблюдений. */
      category=>!record.analysis.observations.some(
        /** Проверяет наличие хотя бы одного наблюдения категории. */
        item=>item.scope===category,
      ),
    );
    if(unknown.length)$('briefs').insertAdjacentHTML('beforeend',unknown.map(
      /** Показывает неизвестное свойство категории рядом с брифом. */
      category=>'<div class="unknown">'+escapeHtml(category)+': не установлено по данным анализа.</div>',
    ).join(''));
  }
  $('addRule').onclick=
    /** Добавляет строку правила в текущую форму. */
    ()=>addRule();
  $('save').onclick=
    /** Сохраняет правила и брифы либо показывает ошибку без потери формы. */
    ()=>saveEditor().catch(
      /** Отображает ошибку проверки брифа или сохранения. */
      error=>message(error.message,true),
    );
  $('approve').onclick=
    /** Утверждает открытую редакцию либо показывает отказ. */
    ()=>approve().catch(
      /** Отображает ошибку утверждения. */
      error=>message(error.message,true),
    );
  $('exportJson').onclick=
    /** Экспортирует JSON открытой редакции. */
    ()=>downloadExport('json',record.revision);
  $('exportMarkdown').onclick=
    /** Экспортирует читаемый Markdown открытой редакции. */
    ()=>downloadExport('md',record.revision);
  $('createJob').onclick=
    /** Создаёт задание по выбранному сохранённому брифу и показывает ошибки. */
    ()=>createJob(record.revision,$('jobBrief').value,$('executionMode').value,$('executionOperation').value).catch(
      /** Отображает причину отказа создания задания. */
      error=>message(error.message,true),
    );
  $('compareRevision').onchange=
    /** Показывает разницу выбранной и открытой редакций. */
    ()=>compareRevision(Number($('compareRevision').value),record.revision);
  /** Все локальные наблюдения, в том числе не породившие правило. */
  const observations=record.analysis?.observations||[];
  /** Панель evidence для проверки черновика. */
  const observationPanel=observations.length?'<h3>Наблюдения анализа</h3>'+observations.map(
    /** Показывает наблюдение независимо от наличия соответствующего правила. */
    item=>'<div class="evidence"><strong>'+escapeHtml(item.status)+'</strong> · '+escapeHtml(item.feature||'наблюдение')+': '+escapeHtml(item.value||item.text)+'<br>Референсы: '+escapeHtml((item.referenceIds||[]).join(', '))+' · метод: '+escapeHtml(item.method||'не указан')+(item.conflictIds?.length?'<br><span class="error">Конфликтует с: '+escapeHtml(item.conflictIds.join(', '))+'</span>':'')+'</div>',
  ).join(''):'';
  /** Список неизменяемых заданий из истории стиля. */
  const jobsPanel='<h3>История заданий и попыток</h3>'+(detail.jobs.length?detail.jobs.map(
    /** Формирует раскрываемый снимок сохранённого задания. */
    function renderJob(job) {
      /** Попытки, относящиеся к текущему заданию. */
      const attempts=(detail.executionAttempts||[]).filter(function matchAttempt(attempt){return attempt.jobId===job.id;});
      /** HTML-сводка статусов попыток. */
      const attemptsHtml=attempts.map(function renderAttempt(attempt){
        /** Графические ассеты, принятые для этой попытки. */
        const assets=(attempt.result&&attempt.result.assets)||[];
        /** Исходники до локальной нормализации результата. */
        const sourceAssets=(attempt.result&&attempt.result.sourceAssets)||[];
        /** Исходник, зарегистрированный для направленной правки. */
        const parentAsset=attempt.result&&attempt.result.parentAsset;
        /** HTML-представление результатов и исходных ответов провайдера. */
        const parentHtml=parentAsset?'<figure><img alt="Оригинал для правки" width="180" src="/api/executions/'+escapeHtml(attempt.attemptId)+'/assets/'+escapeHtml(parentAsset.filename)+'"><figcaption>Оригинал для правки · '+escapeHtml(parentAsset.mimeType||'')+' · SHA-256 '+escapeHtml(parentAsset.sha256||'')+'</figcaption></figure>':'';
        /** Формирует предпросмотр SVG или растрового результата с техническими метаданными. */
        const assetHtml=parentHtml+assets.map(function renderAsset(asset){
          /** Базовый путь принятого файла этой попытки. */
          const assetUrl='/api/executions/'+encodeURIComponent(attempt.attemptId)+'/assets/'+encodeURIComponent(asset.filename);
          /** Метаданные проверенного SVG, если файл векторный. */
          const svg=asset.mimeType==='image/svg+xml'?asset.svgMetrics:null;
          /** Группы, переключение которых разрешено профилем задания. */
          const requiredGroups=(attempt.manifest&&attempt.manifest.expected&&attempt.manifest.expected.requiredGroups)||[];
          /** Выбираемые элементы с поддерживаемыми цветными атрибутами. */
          const editable=(svg&&svg.editableElements||[]).flatMap(function expandEditable(item){return [item.fill?'fill':null,item.stroke?'stroke':null].filter(Boolean).map(function makeOption(attribute){return {id:item.id,attribute};});});
          /** Управление точечной перекраской SVG по существующему ID. */
          const editControls=svg&&editable.length?'<div class="row"><label>Деталь и свойство<select data-svg-element>'+editable.map(function option(item){return '<option value="'+escapeHtml(item.id)+'|'+item.attribute+'">'+escapeHtml(item.id)+' · '+item.attribute+'</option>';}).join('')+'</select></label><label>Новый цвет<input type="color" value="#d5a74a" data-svg-color></label><button data-svg-recolor>Сохранить производную версию</button></div>':'';
          /** Кнопки переключения доступных именованных групп. */
          const groupControls=svg&&requiredGroups.length?'<div class="row">'+requiredGroups.filter(function knownGroup(group){return svg.groups.includes(group);}).map(function groupButton(group){return '<button data-svg-group="'+escapeHtml(group)+'">Показать '+escapeHtml(group)+'</button>';}).join('')+'</div>':'';
          /** Просмотр исходного SVG с безопасным внешним img-запросом. */
          const preview=svg?'<div class="row"><figure><img data-svg-preview alt="SVG в целевом размере 64 × 64" width="64" height="64" src="'+assetUrl+'" style="background: repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50% / 16px 16px"><figcaption>64 × 64 · 100%</figcaption></figure><figure><img data-svg-preview alt="SVG при увеличении 400%" width="256" height="256" src="'+assetUrl+'" style="background: repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50% / 16px 16px"><figcaption>256 × 256 · 400%</figcaption></figure></div>': '<img alt="Результат попытки '+escapeHtml(asset.mimeType||'')+'" width="180" src="'+assetUrl+'">';
          /** Ссылка скачивает именно сохранённые байты результата. */
          const download='<a href="'+assetUrl+'" download="'+escapeHtml(asset.filename)+'">Скачать исходный файл</a>';
          /** Сведения о размере и проверенной структуре вектора или растра. */
          const details=svg?'SVG · '+svg.width+'×'+svg.height+' · viewBox '+escapeHtml(svg.viewBox)+' · ID '+svg.ids.length+' · группы '+escapeHtml(svg.groups.join(', ')||'нет')+' · SHA-256 '+escapeHtml(asset.sha256||''):escapeHtml(asset.mimeType||'')+' · '+escapeHtml(String(asset.width||''))+'×'+escapeHtml(String(asset.height||''))+' · SHA-256 '+escapeHtml(asset.sha256||'');
          /** Связь производной версии с родителем и записанной цветовой операцией. */
          const provenance=asset.derivedFrom?'<br>Производная от '+escapeHtml(asset.derivedFrom.filename)+' · SHA-256 исходника '+escapeHtml(asset.derivedFrom.sha256||'')+(asset.editOperation?' · изменён '+escapeHtml(asset.editOperation.elementId)+'.'+escapeHtml(asset.editOperation.attribute)+' на '+escapeHtml(asset.editOperation.color):''):'';
          return '<figure data-svg-editor="'+(svg?escapeHtml(asset.filename):'')+'" data-svg-attempt="'+(svg?escapeHtml(attempt.attemptId):'')+'">'+preview+'<figcaption>'+details+provenance+'<br>'+download+'</figcaption>'+groupControls+editControls+'</figure>';
        }).join('')+sourceAssets.filter(function omitParentSource(asset){return !parentAsset||asset.filename!==parentAsset.filename;}).map(function renderSourceAsset(asset){return '<figure><img alt="Исходный ответ провайдера" width="180" src="/api/executions/'+escapeHtml(attempt.attemptId)+'/assets/'+escapeHtml(asset.filename)+'"><figcaption>Исходный ответ · '+escapeHtml(asset.mimeType||'')+' · SHA-256 '+escapeHtml(asset.sha256||'')+'</figcaption></figure>';}).join('');
        /** Текстовые наблюдения анализа или описание результата. */
        const textHtml=attempt.result&&attempt.result.text?'<pre>'+escapeHtml(attempt.result.text)+'</pre>':'';
        /** Доступное действие для текущего статуса. */
        const action=attempt.status==='queued'?'<button data-cancel-attempt="'+escapeHtml(attempt.attemptId)+'">Отменить</button>':attempt.status==='needs-reconciliation'?'<button data-reconcile-attempt="'+escapeHtml(attempt.attemptId)+'">Сверить OpenAI</button>':'';
        return '<p>Попытка '+escapeHtml(attempt.attemptId)+' · '+escapeHtml(attempt.status)+' · '+escapeHtml(attempt.mode)+(attempt.providerResponseId?' · OpenAI '+escapeHtml(attempt.providerResponseId):'')+(attempt.errorMessage?' · '+escapeHtml(attempt.errorMessage):'')+'</p>'+textHtml+assetHtml+action;
      }).join('');
      return '<details class="evidence"><summary>Задание · редакция '+job.revision+' · '+escapeHtml(job.createdAt)+'</summary><pre>'+escapeHtml(job.content)+'</pre>'+(attemptsHtml||'<p class="muted">Попыток пока нет.</p>')+'</details>';
    },
  ).join(''):'<p class="muted">Заданий пока нет.</p>');
  /** Список конфликтов с тремя сохранёнными состояниями. */
  const conflictPanel='<h3>Конфликтующие черновики</h3>'+(detail.conflicts.length?detail.conflicts.map(
    /** Показывает базовую, сохранённую и предложенную версии рядом. */
    conflict=>'<div class="conflict"><strong>Конфликт от редакции '+conflict.baseRevision+'</strong><div class="row"><details><summary>База</summary><pre>'+escapeHtml(JSON.stringify(conflict.base,null,2))+'</pre></details><details><summary>Сохранено в первом окне</summary><pre>'+escapeHtml(JSON.stringify(conflict.current,null,2))+'</pre></details><details><summary>Ввод второго окна</summary><pre>'+escapeHtml(JSON.stringify(conflict.proposed,null,2))+'</pre></details></div><button data-conflict="'+conflict.id+'">Открыть предложенную правку</button><button data-resolve="'+conflict.id+'">Сохранить объединённую форму как новую редакцию</button></div>',
  ).join(''):'<p class="muted">Конфликтов нет.</p>');
  $('details').innerHTML=observationPanel+jobsPanel+conflictPanel;
  document.querySelectorAll('[data-cancel-attempt]').forEach(function connectAttemptCancel(button) {
    /** Выполняет отмену ожидающей попытки из истории. */
    button.onclick=async function cancelAttempt() {try{await api('/api/executions/'+button.getAttribute('data-cancel-attempt')+'/cancel',{method:'POST',body:'{}'});await openStyle(active,record.revision);}catch(error){message(error.message,true);}};
  });
  document.querySelectorAll('[data-reconcile-attempt]').forEach(function connectAttemptReconciliation(button) {
    /** Сверяет внешний вызов без повторной отправки запроса. */
    button.onclick=async function reconcileAttempt() {try{await api('/api/executions/'+button.getAttribute('data-reconcile-attempt')+'/reconcile',{method:'POST',body:'{}'});await openStyle(active,record.revision);}catch(error){message(error.message,true);}};
  });
  document.querySelectorAll('[data-svg-editor]').forEach(function connectSvgControls(panel) {
    /** Имя исходного векторного файла для всех действий панели. */
    const filename=panel.getAttribute('data-svg-editor');
    /** Идентификатор попытки, которому принадлежит SVG-панель. */
    const attemptId=panel.getAttribute('data-svg-attempt');
    /** Изображение текущего предпросмотра. */
    /** Предпросмотры цели 64 px и увеличения 400%. */
    const previews=panel.querySelectorAll('[data-svg-preview]');
    panel.querySelectorAll('[data-svg-group]').forEach(function connectGroupToggle(button) {
      /** Обновляет предпросмотр, не изменяя сохранённый SVG. */
      button.onclick=function showSvgGroup(){
        /** Общий URL выбранного состояния для двух масштабов. */
        const previewUrl='/api/executions/'+encodeURIComponent(attemptId)+'/assets/'+encodeURIComponent(filename)+'?visibleGroup='+encodeURIComponent(button.getAttribute('data-svg-group'));
        previews.forEach(
          /** Переключает все масштабы на одно состояние без изменения оригинала. */
          image=>{image.src=previewUrl;},
        );
      };
    });
    /** Кнопка сохранения новой версии SVG после перекраски. */
    const recolorButton=panel.querySelector('[data-svg-recolor]');
    if(recolorButton) recolorButton.onclick=async function saveSvgRecolor(){
      try {
        /** Выбранный элемент и единственный редактируемый атрибут. */
        const selection=panel.querySelector('[data-svg-element]').value.split('|');
        await api('/api/executions/'+encodeURIComponent(attemptId)+'/assets/'+encodeURIComponent(filename)+'/recolor',{method:'POST',body:JSON.stringify({elementId:selection[0],attribute:selection[1],color:panel.querySelector('[data-svg-color]').value})});
        message('Сохранена отдельная SVG-версия; оригинал не изменён.');
        await openStyle(active,record.revision);
      } catch(error) { message(error.message,true); }
    };
  });
  document.querySelectorAll('[data-conflict]').forEach(
    /** Подключает открытие конфликтующего варианта. */
    button=>button.onclick=
      /** Загружает предложенную форму в редактор. */
      ()=>loadConflict(button.getAttribute('data-conflict')),
  );
  document.querySelectorAll('[data-resolve]').forEach(
    /** Подключает сохранение объединённого варианта. */
    button=>button.onclick=
      /** Создаёт новую редакцию из пользовательского решения. */
      ()=>resolveConflict(button.getAttribute('data-resolve')),
  );
}

/** Создаёт поля правила и показывает связанные наблюдения анализа. */
function ruleEditor(rule,index,analysis) {
  /** Наблюдения, непосредственно связанные с текущим правилом. */
  const evidence=(analysis?.observations||[]).filter(
    /** Сопоставляет наблюдения по ID правила или названию признака. */
    item=>item.ruleId===rule.id||rule.text.toLowerCase().includes(String(item.feature||'').toLowerCase()),
  );
  return '<div class="rule"><label>ID<input data-rule-id value="'+escapeHtml(rule.id)+'"></label><label>Область<select data-rule-scope>'+['all','symbol','character','environment','ui'].map(
    /** Создаёт вариант области правила. */
    scope=>'<option '+(rule.scope===scope?'selected':'')+'>'+scope+'</option>',
  ).join('')+'</select></label><label>Правило<textarea data-rule-text>'+escapeHtml(rule.text)+'</textarea></label>'+(evidence.length?evidence.map(
    /** Показывает свидетельство для этого правила. */
    item=>'<div class="evidence"><strong>'+escapeHtml(item.status)+'</strong> · '+escapeHtml(item.feature||'наблюдение')+': '+escapeHtml(item.value||item.text)+'<br>Референсы: '+escapeHtml((item.referenceIds||[]).join(', '))+' · метод: '+escapeHtml(item.method||'не указан')+'</div>',
  ).join(''):analysis?'<div class="evidence">Основание не установлено для этого правила.</div>':'')+'<button data-remove="'+index+'">Удалить правило</button></div>';
}

/** Формирует безопасный выпадающий список значений с текущим выбором. */
function briefOptions(values,selected) {
  return values.map(
    /** Экранирует значение пункта и отмечает сохранённый выбор. */
    value=>'<option value="'+escapeHtml(value)+'" '+(value===selected?'selected':'')+'>'+escapeHtml(value)+'</option>',
  ).join('');
}

/** Создаёт форму брифа, не показывая скрытые данные дополнительного 3D-профиля. */
function briefEditor(brief) {
  /** Сохранённый профиль изображения и необязательные SVG-поля. */
  const profile=brief.profile;
  return '<div class="evidence brief" data-brief-original="'+escapeHtml(brief.id)+'"><label>ID брифа<input data-brief-id readonly value="'+escapeHtml(brief.id)+'"></label>'+
    '<label>Категория<select data-brief-category>'+briefOptions(['symbol','character','environment','ui'],brief.category)+'</select></label>'+
    '<label>Объект<textarea data-brief-subject>'+escapeHtml(brief.subject)+'</textarea></label>'+
    '<label>Формат<select data-brief-format>'+briefOptions(['PNG','WebP','SVG'],profile.format)+'</select></label>'+
    '<label>Ширина<input data-brief-width type="number" min="1" step="1" value="'+escapeHtml(profile.width)+'"></label>'+
    '<label>Высота<input data-brief-height type="number" min="1" step="1" value="'+escapeHtml(profile.height)+'"></label>'+
    '<label>Фон<select data-brief-background>'+briefOptions(['transparent','opaque'],profile.background)+'</select></label>'+
    '<label>Критерии<textarea data-brief-acceptance>'+escapeHtml(brief.acceptance||'')+'</textarea></label>'+
    '<label>SVG viewBox<input data-brief-viewbox value="'+escapeHtml(profile.viewBox||'')+'"></label>'+
    '<label>Обязательные SVG-группы через запятую<input data-brief-groups value="'+escapeHtml((profile.requiredGroups||[]).join(', '))+'"></label>'+
    '<label>Начальная SVG-группа<input data-brief-default-group value="'+escapeHtml(profile.defaultVisibleGroup||'')+'"></label>'+
    '<label><input type="checkbox" data-brief-source-edit '+(brief.sourceEditAllowed?'checked':'')+'> Разрешить передачу зарегистрированного исходника для правки</label><button data-remove-brief>Удалить бриф</button></div>';
}

/** Подключает удаление только к формам брифов. */
function connectBriefRemoval() {
  document.querySelectorAll('[data-remove-brief]').forEach(
    /** Назначает кнопке удаление соответствующей строки формы. */
    button=>button.onclick=
      /** Удаляет бриф только из текущего несохранённого ввода. */
      ()=>button.closest('.brief').remove(),
  );
}

/** Добавляет новый локальный бриф с исходным PNG-профилем. */
function addBrief() {
  /** Контейнер брифов редактируемой формы. */
  const root=$('briefs');
  /** Элемент сообщения об отсутствии брифов, если он ещё виден. */
  const placeholder=root.querySelector('[data-no-briefs]'); if(placeholder)placeholder.remove();
  /** Новый бриф получает устойчивый уникальный ID до первого сохранения. */
  const brief={id:'brief-'+crypto.randomUUID(),category:'symbol',subject:'',profile:{format:'PNG',width:512,height:512,background:'transparent'}};
  root.insertAdjacentHTML('beforeend',briefEditor(brief)); connectBriefRemoval();
}

/** Собирает брифы из формы, сохраняя поля, отсутствующие в интерфейсе. */
function collectBriefs() {
  return [...document.querySelectorAll('#briefs .brief')].map(
    /** Накладывает введённые поля на исходный снимок конкретного брифа. */
    node=>{
      /** Неподвижный ID связывает форму с исходным дополнительным профилем. */
      const id=node.getAttribute('data-brief-original');
      /** Сохранённый бриф, если строка не была добавлена в текущем вводе. */
      const original=formPassport.briefs.find(
        /** Находит исходный бриф с тем же устойчивым ID. */
        item=>item.id===id,
      );
      /** Изменяемая копия профиля; скрытые поля сохраняются. */
      const profile={...(original?.profile||{})};
      profile.format=node.querySelector('[data-brief-format]').value;
      profile.width=Number(node.querySelector('[data-brief-width]').value);
      profile.height=Number(node.querySelector('[data-brief-height]').value);
      profile.background=node.querySelector('[data-brief-background]').value;
      if(!Number.isSafeInteger(profile.width)||profile.width<1||!Number.isSafeInteger(profile.height)||profile.height<1)throw new Error('Ширина и высота брифа должны быть положительными целыми числами');
      delete profile.viewBox; delete profile.requiredGroups; delete profile.defaultVisibleGroup;
      if(profile.format==='SVG') {
        /** Необязательные значения SVG-профиля из редактируемой формы. */
        const viewBox=node.querySelector('[data-brief-viewbox]').value.trim();
        /** Список обязательных групп с удалением пустых элементов. */
        const groups=node.querySelector('[data-brief-groups]').value.split(',').map(
          /** Удаляет пробелы вокруг имени группы. */
          value=>value.trim(),
        ).filter(Boolean);
        /** Начальная видимая SVG-группа, если задана. */
        const defaultGroup=node.querySelector('[data-brief-default-group]').value.trim();
        if(viewBox)profile.viewBox=viewBox;
        if(groups.length||original?.profile?.requiredGroups!==undefined)profile.requiredGroups=groups;
        if(defaultGroup)profile.defaultVisibleGroup=defaultGroup;
      }
      /** Собранная копия брифа сохраняет model3d и иные поддерживаемые поля. */
      const result={...original,id,category:node.querySelector('[data-brief-category]').value,subject:node.querySelector('[data-brief-subject]').value,profile,sourceEditAllowed:node.querySelector('[data-brief-source-edit]').checked};
      if(!result.subject.trim())throw new Error('Укажите объект в брифе');
      /** Необязательные критерии не добавляются при пустом вводе. */
      const acceptance=node.querySelector('[data-brief-acceptance]').value;
      if(acceptance||original?.acceptance!==undefined)result.acceptance=acceptance; else delete result.acceptance;
      return result;
    },
  );
}

/** Добавляет пустую форму нового правила. */
function addRule() {
  /** Контейнер формы правил. */
  const root=$('rules');
  /** Заглушка для пустого списка, которую нужно убрать перед вставкой правила. */
  const messageNode=root.querySelector('.muted'); if(messageNode) messageNode.remove();
  /** Индекс новой строки правила. */
  const index=root.querySelectorAll('.rule').length;
  root.insertAdjacentHTML('beforeend',ruleEditor({id:'R-'+crypto.randomUUID().slice(0,8),scope:'all',text:''},index,null));
  root.querySelectorAll('[data-remove]').forEach(
    /** Подключает удаление каждой строки правила. */
    button=>button.onclick=
      /** Удаляет выбранное правило из формы. */
      ()=>button.closest('.rule').remove(),
  );
}

/** Собирает паспорт из формы и сохраняет с проверкой базовой редакции. */
async function saveEditor() {
  /** Снимок паспорта до ввода правок. */
  const selected=currentDetail.revisions.find(
    /** Находит сохранённую редакцию, показанную при начале редактирования. */
    item=>item.revision===baseRevision,
  );
  /** Новое значение паспорта, собранное из полей формы. */
  const passport=structuredClone(selected.passport);
  passport.rules=[...document.querySelectorAll('.rule')].map(
    /** Собирает поля каждой формы правила в паспорт. */
    node=>({id:node.querySelector('[data-rule-id]').value.trim(),scope:node.querySelector('[data-rule-scope]').value,text:node.querySelector('[data-rule-text]').value.trim()}),
  );
  passport.briefs=collectBriefs();
  /** Результат сохранения или детектор конкурентного изменения. */
  const result=await api('/api/styles/'+encodeURIComponent(active),{method:'PUT',body:JSON.stringify({baseRevision,baseVersion,passport,basePassport})});
  if(result.kind==='conflict') { message('Обнаружен конфликт. Введённая правка сохранена как отдельный черновик; выберите сохранённое или объединённое значение ниже.',true); await openStyle(active); return; }
  message('Черновик сохранён.'); await refreshLibrary(); await openStyle(active,result.revision.revision);
}

/** Утверждает открытый черновик и создаёт неизменяемую редакцию. */
async function approve() {
  /** Утверждённая неизменяемая редакция, возвращённая сервером. */
  const result=await api('/api/styles/'+encodeURIComponent(active)+'/approve',{method:'POST',body:JSON.stringify({revision:baseRevision,baseVersion})});
  message('Редакция '+result.revision.revision+' утверждена.'); await refreshLibrary(); await openStyle(active,baseRevision);
}

/** Скачивает экспорт и одновременно сохраняет его в выбранном каталоге данных. */
async function downloadExport(format,revision) {
  /** Экспорт, сохранённый сервером в каталоге данных. */
  const result=await api('/api/styles/'+encodeURIComponent(active)+'/export?revision='+revision+'&format='+format);
  /** Файл для скачивания в браузере. */
  const blob=new Blob([result.content],{type:format==='json'?'application/json':'text/markdown'});
  /** Временная ссылка для сохранения файла пользователем. */
  const link=document.createElement('a'); link.href=URL.createObjectURL(blob); link.download=active+'-r'+revision+'.'+(format==='json'?'json':'md'); link.click(); URL.revokeObjectURL(link.href);
}

/** Создаёт задание из утверждённой редакции и выбранного брифа. */
async function createJob(revision,briefId,mode,operation) {
  if(!briefId){message('Добавьте бриф перед созданием задания.',true);return;}
  /** Сохранённый снимок задания с точной редакцией и хэшем. */
  const result=await api('/api/styles/'+encodeURIComponent(active)+'/jobs',{method:'POST',body:JSON.stringify({revision,briefId,mode,operation,sourceId:$('executionSourceId').value,editInstruction:$('executionEditInstruction').value,recipient:$('recipient').value,confirmTransfer:$('confirmTransfer').checked})});
  message('Задание сохранено. Попытка '+result.attempt.attemptId+' · '+result.attempt.status); await openStyle(active,revision);
}

/** Сравнивает два сохранённых снимка по ID и тексту правил. */
async function compareRevision(leftRevision,rightRevision) {
  /** Данные двух редакций, загруженные параллельно для сравнения. */
  const pair=await Promise.all([api('/api/styles/'+encodeURIComponent(active)+'/revision/'+leftRevision),api('/api/styles/'+encodeURIComponent(active)+'/revision/'+rightRevision)]);
  /** Индекс правил первой редакции по ID. */
  const left=new Map(pair[0].revision.passport.rules.map(
    /** Индексирует текст и область правила первой редакции. */
    rule=>[rule.id,{text:rule.text,scope:rule.scope}],
  ));
  /** Индекс правил второй редакции по ID. */
  const right=new Map(pair[1].revision.passport.rules.map(
    /** Индексирует текст и область правила второй редакции. */
    rule=>[rule.id,{text:rule.text,scope:rule.scope}],
  ));
  /** Все ID правил, присутствующие хотя бы в одной редакции. */
  const ids=new Set([...left.keys(),...right.keys()]);
  /** Правила, текст или область которых различаются между редакциями. */
  const changed=[...ids].filter(
    /** Находит добавленные, удалённые или изменённые правила. */
    id=>JSON.stringify(left.get(id))!==JSON.stringify(right.get(id)),
  );
  message(changed.length?'Изменены правила (текст или область): '+changed.join(', '):'Между этими редакциями нет изменений правил.');
}

/** Загружает конфликтующую форму в редактор для выбора или ручного объединения. */
async function loadConflict(conflictId) {
  /** Актуальные снимки стиля и список сохранённых конфликтов. */
  const detail=await api('/api/styles/'+encodeURIComponent(active));
  /** Три версии, сохранённые при конфликтующем сохранении. */
  const conflict=detail.conflicts.find(
    /** Находит сохранённый снимок выбранного конфликта. */
    item=>item.id===conflictId,
  );
  /** Последняя редакция, поверх которой пользователь разрешит конфликт. */
  const current=detail.revisions[0];
  if(!conflict||!current)throw new Error('Конфликт не найден');
  currentDetail=detail; baseRevision=current.revision; baseVersion=current.version; renderEditor({...current,passport:conflict.proposed},detail); editingConflictId=conflictId;
  $('approve').disabled=true;
  message('Сейчас показана предложенная правка. Измените поля для ручного объединения, затем нажмите «Сохранить объединённую форму как новую редакцию» в панели конфликта.');
  $('save').disabled=true;
}

/** Сохраняет выбранный или объединённый вариант новой редакцией. */
async function resolveConflict(conflictId) {
  if(editingConflictId!==conflictId){message('Сначала откройте предложенную правку этого конфликта.',true);return;}
  /** Редакция и счётчик версии, показанные пользователю перед разрешением. */
  const current=currentDetail.revisions[0];
  /** База итогового паспорта до наложения конфликтующих правил. */
  let passport=structuredClone(current.passport);
  /** Объединённые пользователем правила из формы. */
  const formRules=[...document.querySelectorAll('.rule')].map(
    /** Собирает объединённые пользователем правила из формы. */
    node=>({id:node.querySelector('[data-rule-id]').value.trim(),scope:node.querySelector('[data-rule-scope]').value,text:node.querySelector('[data-rule-text]').value.trim()}),
  );
  passport.rules=formRules;
  try {
    passport.briefs=collectBriefs();
    await api('/api/styles/'+encodeURIComponent(active)+'/conflicts/'+encodeURIComponent(conflictId)+'/resolve',{method:'POST',body:JSON.stringify({passport,baseRevision:current.revision,baseVersion:current.version})});
    message('Конфликт разрешён новой редакцией; исходные черновики остались в истории.'); await refreshLibrary(); await openStyle(active);
  } catch(error) {
    message(error.message+' Введённая форма сохранена на экране; проверьте конфликт перед повторным открытием.',true);
  }
}

/** Запускает анализ выбранного набора, запрашивая точное согласие для внешнего получателя. */
async function runAnalysis() {
  /** ID выбранного каталога референсов plan-2. */
  const catalogId=document.querySelector('input[name="catalog"]:checked')?.value;
  /** Выбранный режим локальной или внешней интерпретации. */
  const mode=$('analysisMode').value;
  /** Идентификатор получателя, если выбран внешний анализ. */
  const recipient=$('recipient').value.trim();
  if(!catalogId)throw new Error('Выберите набор изображений');
  /** Отметка подтверждения, которую передадим локальному сервису. */
  let confirmTransfer=false;
  if(mode==='http') {
    if(!recipient)throw new Error('Укажите конкретного получателя');
    /** Сводка набора с условиями передачи по каждому референсу. */
    const catalog=library.catalogs.find(
      /** Получает количество изображений для диалога согласия. */
      item=>item.id===catalogId,
    );
    /** Точный список условий, показанный пользователю до согласия. */
    const terms=(catalog?.references||[]).map(
      /** Готовит условия конкретного изображения для диалога согласия. */
      reference=>reference.id+': '+(reference.externalAnalysisAllowed?'РАЗРЕШЕНО — ':'ЗАПРЕЩЕНО — ')+reference.usageTerms,
    ).join('\\n');
    confirmTransfer=window.confirm('Разрешить отправку набора '+catalogId+' ('+(catalog?.count||0)+' изображений) получателю «'+recipient+'»?\\n\\nУсловия по каждому изображению:\\n'+terms);
    if(!confirmTransfer)return;
  }
  /** Сохранённый анализ и открытая редакция черновика. */
  const result=await api('/api/analyze',{method:'POST',body:JSON.stringify({catalogId,mode,recipient,confirmTransfer})});
  message('Анализ завершён. Открыт черновик редакции '+result.revision.revision+'.'); await refreshLibrary(); await openStyle(result.revision.passport.styleId);
}

/** Создаёт пустой паспорт выбранной категории. */
async function createStyle() {
  /** Устойчивый ID нового стиля, заданный владельцем. */
  const styleId=$('newStyleId').value.trim();
  /** Созданный паспорт с выбранной категорией. */
  const result=await api('/api/styles',{method:'POST',body:JSON.stringify({styleId,title:$('newTitle').value.trim(),category:$('newCategory').value})});
  await refreshLibrary(); await openStyle(result.revision.styleId);
}

/** Импортирует выбранный JSON как новый стиль без отправки пути файла. */
async function importPassport() {
  /** Выбранный пользователем локальный файл, доступный браузеру. */
  const file=$('passportFile').files[0];
  if(!file)throw new Error('Выберите JSON-паспорт');
  if(file.size>1024*1024)throw new Error('Размер паспорта не должен превышать 1 МиБ');
  /** Созданная сервером черновая редакция проверенного паспорта. */
  const result=await api('/api/styles/import',{method:'POST',body:await file.text()});
  $('passportFile').value=''; await refreshLibrary(); await openStyle(result.revision.styleId);
  message('Паспорт импортирован как черновик.');
}

$('importPassport').onclick=
  /** Показывает ошибку импорта и оставляет выбранный файл нетронутым. */
  ()=>importPassport().catch(
    /** Передаёт пользователю безопасное сообщение сервера. */
    error=>message(error.message,true),
  );

$('createStyle').onclick=
  /** Запускает создание паспорта и показывает диагностику формы. */
  ()=>createStyle().catch(
    /** Отображает ошибку создания паспорта. */
    error=>message(error.message,true),
  );
$('saveOpenAiKey').onclick=/** Сохраняет ключ и показывает ошибку без его содержимого. */ ()=>saveOpenAiKey().catch(
  /** Отображает безопасную диагностику Keychain. */ error=>message(error.message,true),
);
$('deleteOpenAiKey').onclick=/** Удаляет ключ и показывает безопасную диагностику. */ ()=>deleteOpenAiKey().catch(
  /** Отображает безопасную диагностику удаления. */ error=>message(error.message,true),
);
$('allowEnvironmentKey').onclick=/** Сохраняет согласие только в памяти сервера. */ ()=>allowEnvironmentKey().catch(
  /** Отображает безопасную диагностику согласия. */ error=>message(error.message,true),
);
$('analyze').onclick=
  /** Запускает анализ выбранного набора из браузера. */
  ()=>runAnalysis().catch(
    /** Отображает диагностику анализа без абсолютных путей. */
    error=>message(error.message,true),
  );
refreshLibrary().catch(
  /** Показывает ошибку начальной загрузки библиотеки. */
  error=>message(error.message,true),
);
refreshCredentialStatus().catch(
  /** Показывает ошибку недоступности настроек учётных данных. */
  error=>message(error.message,true),
);
</script>
</body>
</html>`;
