import { baseStyles, brandMark } from "./ui-kit.js";

/** Единая студия с постоянным маршрутом и библиотекой на стартовом экране. */
export const editorLayout = `
<style>
${baseStyles}
main,header>div{max-width:1060px}
main{display:block;padding-bottom:100px}
header button,header button:hover:enabled{color:white;background:transparent;border-color:#658b7b}
header button:first-child{border:0;display:flex;align-items:center;gap:12px;padding:0;font-size:1.15rem}
header button:last-child{margin-left:auto}
#path{margin-bottom:20px}
#path .flow{gap:14px}
#path [aria-current]{color:#14563e}
.hero{display:flex;align-items:center;justify-content:space-between;padding:34px 46px;gap:18px;background:linear-gradient(112deg,#eef6e9 20%,#cce8d9)}
.hero>div{max-width:520px}
.hero>svg{width:34%;filter:drop-shadow(0 10px 12px #16473420)}
h1{font-size:clamp(1.7rem,3.3vw,2.7rem);line-height:1.1;letter-spacing:-.04em;color:var(--forest)}
.hero p{font-size:1.07rem;color:#35594e}
.hero.over{outline:3px dashed var(--accent)}
#choose{font-size:1rem;padding:14px 22px}
#collection{margin-top:32px}
#shelf,.thumbs{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(224px,100%),1fr));gap:12px}
#shelf button{padding:18px;text-align:left;border-color:var(--line);border-radius:14px;display:grid;gap:9px}
#shelf strong{font-size:1.12rem}
.thumbs{grid-template-columns:repeat(auto-fit,minmax(96px,1fr))}
.thumbs img,figure img{width:100%;object-fit:contain;display:block;background:#f2f5f2;border-radius:10px;height:118px}
figure img{max-width:440px;height:auto;max-height:360px;background:repeating-conic-gradient(#eee 0 25%,#fff 0 50%) 0/16px 16px}
.thumbs button{min-height:32px}
.split{display:grid;grid-template-columns:minmax(0,1.08fr) minmax(0,1fr);gap:18px;align-items:start}
.palette{display:flex;gap:5px}
.palette i{height:36px;border-radius:7px;flex:1;max-width:95px;border:1px solid #163e3420}
.pills label{padding:9px 13px;border:1px solid var(--line);border-radius:24px;cursor:pointer;flex:0 1 auto}
.pills label:has(:checked){background:var(--surface);border-color:#538970}
.pills i{display:inline-block;width:17px;height:17px;border-radius:100%;vertical-align:-3px;margin-right:6px;border:1px solid #0002}
#history article,.rule{border-top:1px solid var(--line);padding-block:12px}
details>*+*,article>*+*{margin-top:10px}
#history pre{white-space:pre-wrap}
#notice,#progress{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:var(--forest);color:white;box-shadow:0 10px 30px #173f3520;width:max-content;max-width:94%;padding:12px 18px;border-radius:14px;z-index:5}
#notice.error{background:#832e20}
#notice span{flex:1}
#dismiss{border:none;background:none;color:white}
#settings{margin-bottom:20px}
@media(max-width:740px){
 .split{grid-template-columns:1fr}
 main{padding:18px 14px 90px}
 .hero,section{padding:20px}
 .hero{position:relative}
 .hero>svg{position:absolute;top:15px;right:10px;width:28%;margin:0}
 h1{max-width:72%;font-size:1.6rem;min-height:82px}
 #path .flow{gap:8px}
 .flow span{font-size:.8rem}
 header button:first-child{font-size:1rem}
 #path button{order:-1}
}
</style></head>
<body>
<header><div><button id="home" title="На главную">${brandMark} Ebb Style DNA</button><button id="preferences" aria-expanded="false">Ключ OpenAI</button></div></header>
<main>
<section id="settings" hidden>
  <div class="bar"><h2>Подключение OpenAI</h2><button id="closeSettings">Закрыть</button></div>
  <p>Ключ нужен для художественного разбора и генерации через OpenAI. Каждый запуск оплачивается отдельно по тарифам API.</p>
  <p class="muted" id="credentialStatus"></p>
  <div class="actions"><label>Ключ API<input type="password" id="openAiKey" autocomplete="off"></label>
  <button id="saveOpenAiKey" disabled>Сохранить</button><button id="deleteOpenAiKey" hidden>Удалить ключ</button><button id="allowEnvironmentKey" hidden></button></div>
</section>
<div id="path" class="bar">
 <div class="flow" aria-label="Этапы работы"><span aria-current="step"><b>1</b>Эталон</span><span><b>2</b>Игра</span><span><b>3</b>Изображения</span></div>
 <button class="link" id="back" hidden>← В библиотеку</button>
</div>
<div id="start">
<section id="drop" class="hero">
 <div class="stack">
  <h1>Стиль игры из скриншотов</h1>
  <p>Выберите 2–6 кадров из одной или разных игр. Студия найдёт общие приёмы и соберёт эталон. На его основе вы зададите стиль своей игры.</p>
  <div><button id="choose" class="primary">＋ Добавить скриншоты</button></div>
  <div class="muted">Или перетащите их сюда · PNG, JPEG, WebP<br>Сравнение на Mac бесплатно и работает без ключа.</div>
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
</section>
<div id="collection" class="stack">
 <div class="bar"><h2>Библиотека</h2><button id="importButton" class="link">Импорт паспорта</button></div>
 <div id="shelf"></div>
 <details class="muted"><summary>Как сохранить копию работы?</summary><p>Паспорт можно скачать в карточке игры или эталона. Для полной копии вместе с результатами закройте приложение и скопируйте папку данных целиком. В стандартной установке откройте в Finder через ⇧⌘G путь <code>~/Library/Application Support/Ebb Style DNA</code>.</p></details>
</div>
</div>
<input type="file" id="files" accept="image/png,image/jpeg,image/webp" multiple hidden>
<input type="file" id="importFile" accept=".json,application/json" hidden>
<div id="work" class="stack" hidden></div>
</main>
<div id="progress" role="status" hidden></div>
<div id="notice" role="alert" class="actions" hidden><span id="message"></span><button aria-label="Закрыть уведомление" id="dismiss">✕</button></div>
`;
