import { baseStyles, brandMark, paperArt } from "./ui-kit.js";

/** Статическая разметка и оформление редактора. Все пользовательские данные подставляются при открытии формы. */
export const editorLayout: string = `  <style>
    ${baseStyles}
    .item{display:block;text-align:left;width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:9px}
    .item+.item{margin-top:6px}
    .item strong{font-size:.97rem}
    #library{max-height:42vh;overflow:auto;padding:4px;margin-inline:-4px}
    .item span{color:var(--muted);font-size:.9rem;font-weight:400}
    .unknown,.badge[data-changed]{color:#84460f;background:#fff2dc}
    .unknown{padding:8px;border-radius:6px}
    #notice{position:fixed;inset:auto auto 18px 18px;max-width:min(470px,calc(100% - 36px));padding:14px 18px;background:#183c32;color:#fff;box-shadow:0 4px 16px #16332430;border-radius:12px;display:flex;gap:12px;align-items:start;z-index:3}
    #notice.error{background:#892f28}
    #notice button{border:0;background:none;color:white;padding:0 3px;font-size:1.2rem}
    #message{max-height:30vh;overflow:auto}
    #styleTitle{scroll-margin-top:32px}
    details>.evidence{margin-top:12px}
    #welcome p{max-width:34em;font-size:1.03rem;color:var(--muted)}
    .rule,.evidence,.conflict{background:#f7f9f6;padding:16px;border:1px solid var(--line);border-radius:12px}
    .rule+.rule,.evidence+.evidence,.conflict+.conflict{margin-top:12px}
    .conflict{border-left:4px solid #be711e}
    .rule>*+*,.evidence>*+*,.conflict>*+*,figure>*+*{margin-top:12px}
    #compareRevision{min-width:144px}
    #comparison .row{align-items:stretch}
    #comparison pre{flex-basis:230px}
    #comparison h3{margin:16px 0 8px;font-size:1rem}
    .separator{border-top:1px solid var(--line);padding-top:18px}
    [id]{scroll-margin-top:16px}
    img{max-width:100%;object-fit:contain}
    pre{white-space:pre-wrap;font-size:.89rem;background:#edf1ed;padding:12px;border-radius:8px}
    @media(max-width:850px){
      main{grid-template-columns:minmax(0,1fr);gap:16px;padding:16px 14px 80px}
      header>div{padding-inline:16px;gap:8px}
      section,.card,nav section,nav .card{padding:15px}
      .rule,.evidence,.conflict{padding:12px}
      .row>*{flex-basis:140px}
      .bar{gap:8px}
      header a{font-size:.84rem}
    }
    nav details[open]>*+*{margin-top:12px}
    #welcome{padding:0;background:#fff;overflow:hidden}
    .cover{display:grid;grid-template-columns:1.2fr 1fr;align-items:center;gap:12px;background:linear-gradient(112deg,#eef5ea,#d8eadc);padding:clamp(24px,3vw,48px)}
    .cover svg{width:100%;max-width:320px;justify-self:center;filter:drop-shadow(0 10px 12px #16413220)}
    #welcome h2{margin:12px 0 16px;font-weight:650;line-height:1.1;letter-spacing:-.04em;font-size:clamp(1.9rem,3.4vw,3.25rem)}
    .eyebrow{font-size:.77rem;letter-spacing:.13em;text-transform:uppercase;font-weight:650;color:#386b57}
    #welcome .primary{padding:14px 18px;font-size:.98rem;margin-top:24px}
    .start-options{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:0;padding:24px}
    .start-options button{text-align:left;padding:18px;border-color:var(--line);border-radius:12px}
    .start-options strong{display:block;font-size:1.05rem;margin-bottom:6px}
    .start-options span{color:var(--muted);font-weight:400}
    .study-shortcut{width:100%;background:#eef6ef;color:var(--accent)}
    main:has(#welcome:not(.hide)) .study-shortcut{display:none}
    #workspace[aria-busy=true]{cursor:progress}
    #ruleHelp:has(+ #rules [data-no-rules]){display:none}
    @media(max-width:1060px){.cover{grid-template-columns:1.5fr 1fr}}
    @media(max-width:850px){main:has(#welcome:not(.hide)) .stack{grid-row:1}}
    @media(max-width:580px){
      .cover,.start-options{grid-template-columns:1fr}
      .cover svg{grid-row:1;width:155px}
      .start-options{padding:16px;gap:10px}
      #welcome .primary{width:100%}
    }
    dialog{border:0;border-radius:20px;max-height:90dvh;color:inherit;width:min(912px,94vw);padding:clamp(16px,3vw,34px);box-shadow:0 20px 70px #112c2930}
    dialog::backdrop{background:#0d25238a;backdrop-filter:blur(4px)}
    body:has(dialog[open]){overflow:hidden}
    dialog h2{margin-top:5px;font-size:1.55rem}
    #studyForm,#studyError{margin-top:20px}
    #studyError{background:#fff0eb;padding:12px;border-radius:8px;color:#8f2f25}
    #dropZone{cursor:pointer;display:grid;gap:8px;background:#f0f7ef;border:1.5px dashed #7da08b;border-radius:12px;padding:24px;text-align:center;justify-items:center}
    #dropZone span{max-width:38em}
    #studyFiles{width:230px;background:white}
    .image-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:16px}
    .picture,.suggestion{background:#f6f8f6;padding:14px;border:1px solid var(--line);border-radius:12px}
    .picture img{width:100%;height:164px;display:block;margin-bottom:12px;object-fit:contain;background:#e6ece8;border-radius:8px}
    .colors{display:flex;flex-wrap:wrap;gap:6px;margin:12px 0}
    .colors span{font-size:.77rem;flex:1 1 50px;font-variant-numeric:tabular-nums}
    .colors i{display:block;height:30px;border-radius:5px;box-shadow:inset 0 0 0 1px #0001}
    .colors small{display:block;color:var(--muted);font-size:.76rem}
    .metric{display:grid;grid-template-columns:112px 1fr 54px;font-variant-numeric:tabular-nums;align-items:center;font-size:.88rem;margin-top:3px}
    .metric span{text-align:right}
    meter{width:100%}
    .suggestion{display:block;font-size:.97rem;font-weight:400}
    label.suggestion{cursor:pointer}
    .suggestion:has(:checked){background:#eaf5e9;border-color:#629476}
    .suggestion>span:last-child{display:block;color:#43554e;margin-top:5px}
    .start-path{margin-top:20px}
    #editor .passport-head{padding:0;overflow:hidden}
    .passport-head .hero{border:0;border-radius:0;padding:16px 24px;flex-wrap:nowrap}
    .passport-head .badge{background:white}
    .passport-head svg{filter:drop-shadow(0 5px 6px #143d3420)}
    .steps{display:flex;margin:0;padding:10px;gap:6px}
    .steps button{display:flex;align-items:center;justify-content:center;gap:8px;flex:1;background:transparent;color:var(--muted);border:0;padding:9px 5px}
    .steps b{display:grid;place-items:center;width:25px;height:25px;background:#edf2ed;color:#47675a;border-radius:50%}
    .steps [aria-current=step]{background:#e8f4ec;color:#104e38}
    .steps [aria-current=step] b{background:#176647;color:white}
    .steps [data-done] b{background:#dcefe1;color:#176647}
    [data-stage] h3{font-size:1.35rem}
    [data-stage]:focus,#styleTitle:focus{outline:none}
    [data-stage] .bar{margin-top:8px}
    #rules,#briefs{counter-reset:entry}
    .rule,.brief{counter-increment:entry}
    .rule:before,.brief:before{font-weight:650;font-size:.85rem;color:var(--accent);display:block;margin-bottom:12px}
    .rule:before{content:"Правило " counter(entry)}
    .brief:before{content:"Бриф " counter(entry)}
    .row-title{display:flex;gap:12px;align-items:center;justify-content:space-between}
    .rule details,.brief details{font-size:.9rem;color:var(--muted)}
    .recap-line{display:flex;align-items:start;gap:14px;padding-block:12px;border-bottom:1px solid var(--line)}
    .recap-line>div{flex:1}
    .recap-line p{white-space:pre-wrap}
    .recap-line p+p{margin-top:9px}
    .recap-line button{padding-inline:10px}
    .recap-line strong{display:block;color:var(--accent);margin-bottom:6px}
    #studyDialog{padding:0}
    #studyDialog>.bar{padding:22px 28px;background:linear-gradient(112deg,#eef5ea,#d8eadc)}
    #studyForm{padding:0 28px 24px}
    #studyError{margin-inline:24px}
    #studyResults h3{font-size:1.17rem}
    .study-path{height:5px;background:#dce9df}
    .study-path:after{content:"";display:block;width:50%;background:#297958;height:100%}
    #studyDialog:has(#studyResults:not([hidden])) .study-path:after{width:100%}
    .suggestion:has(:checked){background:#e2f3e8;border-color:#76aa8a}
    #details .badge{margin:4px}
    #details summary{line-height:1.8}
    #details .stack{margin-top:14px}
    #details figure{padding:14px;background:white;border-radius:12px}
    #details figure figure{padding:0}
    #details img:not([data-svg-preview]){width:min(320px,100%);display:block;margin:auto}
    #details figcaption{line-height:1.7}
    @media(max-width:1050px){
      .steps button{flex-direction:column;gap:3px;font-size:.8rem}
      .passport-head svg{display:none}
    }
    @media(max-width:580px){
      #studyDialog>.bar{padding:16px}
      #studyForm{padding:0 16px 16px}
      .passport-head .hero{padding:18px 14px;flex-wrap:wrap}
      .steps{padding:6px;gap:0}
      .steps button{font-size:clamp(10px,2.85vw,13px);padding-inline:0}
      .steps button:last-child{flex:1.25}
      .start-path span{font-size:.79rem}
      .rule,.brief{padding:12px}
      .recap-line{flex-wrap:wrap}
    }
  </style>
</head>
<body>
<header><div>
  ${brandMark}
  <h1>Ebb Style DNA</h1><span>Локальный редактор</span><a href="/studies" title="Оценка 48 вариантов по утверждённому паспорту">Сравнить варианты →</a>
</div></header>
<main id="workspace">
  <nav aria-label="Библиотека и настройки">
    <section>
      <div class="bar"><h2>Библиотека стилей</h2><button class="link" id="homeButton" hidden>На главную</button></div>
      <div id="library"></div>
      <button class="study-shortcut" id="libraryStudy">Изучить стиль по референсам</button>
      <details id="createPanel">
        <summary>Создать с нуля</summary><p class="muted">Начните с названия и категории. Правила добавите в редакторе.</p>
        <div class="fields">
          <label>Название<input id="newTitle" placeholder="Лесные знаки"></label>
          <label>ID стиля · необязательно<input id="newStyleId" placeholder="forest-icons"></label><p class="muted">Оставьте пустым для автоматического ID или задайте свой латиницей.</p>
          <label>Категория<select id="newCategory"><option value="symbol">Символ</option><option value="character">Персонаж</option><option value="environment">Окружение</option><option value="ui">Интерфейс</option></select></label>
          <button class="primary" id="createStyle">Создать пустой паспорт</button>
        </div>
      </details>
      <details id="importPanel">
        <summary>Импорт паспорта</summary><p class="muted">Выберите ранее экспортированный JSON. В библиотеке появится новый черновик.</p>
        <label>JSON-паспорт до 1 МиБ<input id="passportFile" type="file" accept=".json,application/json"></label>
        <button id="importPassport">Импортировать паспорт</button>
      </details>
    </section>
    <details class="card">
      <summary>Каталоги референсов</summary>
      <p class="muted">Для наборов из терминала. Если у вас обычные скриншоты, используйте разбор по референсам.</p>
      <div id="catalogs" class="muted">Каталоги не найдены</div>
      <label>Анализ<select id="analysisMode"><option value="local">Локальные измерения</option><option value="fixture">Синтетический анализатор</option><option value="http">Внешний анализатор HTTP</option></select></label>
      <label id="recipientField" hidden>Получатель<input id="recipient" placeholder="Для OpenAI — openai:responses"></label>
      <button id="analyze" class="primary" disabled>Запустить анализ</button>
    </details>
    <details class="card">
      <summary>Настройки OpenAI</summary><p class="muted">Необязательно. Для разбора скриншотов и работы с паспортом ключ не нужен.</p><p id="credentialStatus" class="muted">Проверка локального хранилища…</p>
      <label>Ключ API<input id="openAiKey" type="password" autocomplete="new-password" spellcheck="false" placeholder="sk-…"></label>
      <button id="saveOpenAiKey" class="primary">Сохранить в macOS Keychain</button>
      <button id="deleteOpenAiKey">Удалить ключ</button>
      <button id="allowEnvironmentKey">Доступ к ключу из окружения</button>
      <p class="muted">Ключ из окружения используется только после отдельного согласия и только до перезапуска редактора.</p>
    </details>
  </nav>
  <div class="stack">
    <section id="welcome">
      <div class="cover">
        <div>
          <span class="eyebrow">Работа со стилем</span>
          <h2>Создайте свой паспорт стиля</h2>
          <p>Сравните скриншоты, выберите общие приёмы и примените их к новому объекту.</p>
          <div class="flow start-path" aria-label="С чего начать"><span><b>1</b>Примеры</span><span><b>2</b>Паспорт</span><span><b>3</b>Задание</span></div>
          <button id="welcomeStudy" class="primary">Изучить стиль по референсам →</button>
        </div>
        <svg viewBox="0 0 310 300" aria-hidden="true">
          <defs>
            <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#f6af75"/><stop offset="1" stop-color="#fbe8b6"/></linearGradient>
            <clipPath id="frame"><rect x="36" y="12" width="238" height="236" rx="18"/></clipPath>
            <path id="pine" d="M0 -47 -10 -23 -6 -24 -15 -10 -9 -12 -20 4 20 4 9 -12 15 -10 6 -24 10 -23Z"/>
          </defs>
          <g transform="rotate(6,150,140)">
            <rect x="29" y="5" width="252" height="250" rx="24" fill="white"/>
            <g clip-path="url(#frame)">
              <path fill="url(#sky)" d="M30 0H280V248H30Z"/>
              <circle fill="#fff3c8" cx="187" cy="90" r="44"/>
              <path fill="#d77c5b" d="M27 109 66 64 91 97 111 80 165 136 227 91 240 102 284 63V250H25Z"/>
              <path fill="#8d6d5f" d="M30 150 115 108 146 140 258 111 288 121V260H30Z"/>
              <path fill="#518776" d="M30 107 92 126 142 175 232 130 289 128V252H30Z"/>
              <path fill="#f3d09a" d="m161 164 30 3-44 12 48 10-24 22-82 21 68-38-38-16Z"/>
              <path fill="#236257" d="M25 136 83 152 134 206 151 213 250 156 284 161V255H25Z"/>
              <g fill="#133d34"><path d="M20 175 146 242 291 174 290 260H20Z"/>
              <use href="#pine" x="75" y="212" transform="translate(-60 -157) scale(1.8)"/>
              <use href="#pine" x="106" y="222"/><use href="#pine" x="226" y="208"/>
              <use href="#pine" x="258" y="204" transform="translate(-232 -190) scale(1.9)"/></g>
              <path d="M104 55q9 -1 13 5 4 -8 12 -9M131 73q6 0 9 4 2 -6 9 -6" fill="none" stroke="#674d43" stroke-width="2.6" stroke-linecap="round"/>
            </g>
          </g>
          <g transform="rotate(-5,145,250)">
            <rect x="14" y="211" width="241" height="65" rx="15" fill="white"/>
            <rect x="25" y="222" width="39" height="43" rx="7" fill="#133d34"/><rect x="70" y="222" width="39" height="43" rx="7" fill="#518776"/>
            <rect x="115" y="222" width="39" height="43" rx="7" fill="#f1d29e"/><rect x="160" y="222" width="39" height="43" rx="7" fill="#eea26b"/><rect x="205" y="222" width="39" height="43" rx="7" fill="#d77c5b"/>
          </g>
        </svg>
      </div>
      <div class="start-options">
        <button id="welcomeCreate"><strong>Создать с нуля</strong><span>Задайте правила и бриф вручную</span></button>
        <button id="welcomeImport"><strong>Импортировать JSON</strong><span>Откройте готовый паспорт стиля</span></button>
      </div>
    </section>
    <div id="editor" class="hide"></div>
    <section id="details" class="hide" data-stage></section>
  </div>
</main>
<div id="notice" hidden><div id="message" role="status" aria-live="polite"></div><button id="dismiss" aria-label="Закрыть сообщение">×</button></div>
<template id="passportForm">
  <section class="passport-head">
    <div class="hero bar">
      <div><span class="eyebrow">Паспорт стиля</span><h2 id="styleTitle" tabindex="-1"></h2><span class="muted" id="styleMeta"></span></div>
      <div class="actions"><span class="badge" id="formState" role="status"></span>${paperArt}</div>
    </div>
    <div class="steps" role="group" aria-label="Шаги работы с паспортом">
      <button data-go="rulesPanel"><b>1</b>Правила</button>
      <button data-go="briefPanel"><b>2</b>Брифы</button>
      <button data-go="reviewPanel"><b>3</b>Проверка</button>
      <button data-go="jobPanel"><b>4</b>Задание</button>
      <button data-go="details"><b>5</b>Результаты</button>
    </div>
  </section>
  <section id="rulesPanel" data-stage>
    <span class="eyebrow">Шаг 1 из 5</span>
    <div class="bar"><h3 id="ruleHeading">Как выглядит ваш стиль?</h3><button id="addRule">+ Добавить правило</button></div>
    <p class="muted" id="ruleHelp">Опишите форму, цвет и свет. Следом выберите объект, на котором проверите стиль.</p>
    <div id="rules"></div>
    <div class="bar separator"><span class="muted" id="rulesHint"></span><button class="primary" data-go="briefPanel">К брифам →</button></div>
  </section>
  <section id="briefPanel" data-stage>
    <span class="eyebrow">Шаг 2 из 5</span>
    <div class="bar"><h3 id="briefHeading">Что нужно создать?</h3><button id="addBrief">+ Добавить бриф</button></div>
    <p class="muted">Бриф описывает один результат. Задайте объект и формат. Для другого объекта добавьте ещё один бриф.</p>
    <div id="briefs"></div>
    <div class="bar separator"><button class="link" data-go="rulesPanel">← Правила</button><button class="primary" data-go="reviewPanel">К проверке →</button></div>
  </section>
  <section id="reviewPanel" data-stage>
    <span class="eyebrow">Шаг 3 из 5</span>
    <h3>Проверьте паспорт</h3>
    <div id="recap"></div>
    <label id="compareLabel">Сравнить с сохранённой редакцией<select id="compareRevision"></select></label>
    <div id="comparison" aria-live="polite" hidden></div>
    <p id="actionHint" class="hint" aria-live="polite"></p>
    <div class="bar"><div class="actions"><button id="save">Сохранить черновик</button><button id="approve">Утвердить редакцию</button></div><div class="actions"><button id="exportJson">Экспорт JSON</button><button id="exportMarkdown">Экспорт Markdown</button></div></div>
    <div class="bar separator"><button class="link" data-go="briefPanel">← Брифы</button><button data-go="jobPanel" id="toJob">К заданию →</button></div>
  </section>
  <section id="jobPanel" data-stage>
    <span class="eyebrow">Шаг 4 из 5</span>
    <h3>Подготовьте задание</h3>
    <p class="muted">Выберите один бриф и способ исполнения. Внешнему агенту вы передадите файл самостоятельно.</p>
    <label>Бриф сохранённой редакции<select id="jobBrief"></select></label>
    <div class="row">
      <label>Операция<select id="executionOperation"><option value="generation">Генерация</option><option value="analysis">Анализ референсов</option><option value="edit">Правка исходника</option></select></label>
      <label>Исполнение<select id="executionMode"><option value="agent">Внешний агент</option><option value="openai">OpenAI Responses API</option></select></label>
    </div>
    <div class="fields" id="editInputs" hidden>
      <label>ID исходника для правки<input id="executionSourceId"></label>
      <label>Что изменить в исходнике<textarea id="executionEditInstruction" rows="3"></textarea></label>
    </div>
    <div class="fields" id="transferInputs" hidden>
      <label>Получатель изображений<input id="jobRecipient" placeholder="Для OpenAI — openai:responses"></label>
      <label><input id="confirmTransfer" type="checkbox">Подтверждаю отправку изображений выбранному получателю</label>
    </div>
    <p id="jobHint" class="hint"></p>
    <div class="bar separator"><button class="link" data-go="reviewPanel">← Проверка</button>
    <button class="primary" id="createJob">Создать задание</button></div>
  </section>
</template>
`;
