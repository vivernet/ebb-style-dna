import { moods } from "./studio.js";
import { assetPreviewScript } from "./asset-preview.js";
import { editorLayout } from "./editor-layout.js";

/** Возвращает браузерный интерфейс редактора с одноразовым локальным токеном сессии. */
export const editorPage = (token: string): string => `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23133d34'/%3E%3Cpath fill='%23bde5ca' d='M4 11l12-6 12 6-12 6zM4 15l12 6 12-6v3l-12 6-12-6z'/%3E%3C/svg%3E">
  <title>Ebb Style DNA — студия стиля</title>
${editorLayout}
<script>
${assetPreviewScript}
/** Одноразовый токен, подтверждающий same-origin запросы интерфейса. */
const token = ${JSON.stringify(token)};
/** Данные стилей и доступных каталогов из локального сервиса. */
let library = {styles:[],catalogs:[]};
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
  if(!response.ok){
    if(value.error==='openai-key-not-configured')throw new Error('Откройте «Ключ OpenAI» и добавьте ключ API. Задание можно передать исполнителю без ключа.');
    if(value.error==='environment-key-consent-required')throw new Error('В разделе «Ключ OpenAI» разрешите доступ к ключу окружения на эту сессию.');
    throw new Error(value.error||value||'Ошибка запроса');
  }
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
  $('allowEnvironmentKey').hidden=!status.environmentKeyAvailable;
  $('allowEnvironmentKey').dataset.consent=String(status.environmentKeyConsent);
  $('allowEnvironmentKey').textContent=status.environmentKeyConsent?'Отозвать доступ к ключу окружения':'Разрешить ключ из окружения на эту сессию';
  $('deleteOpenAiKey').hidden=!status.keychainConfigured;
  $('saveOpenAiKey').disabled=!status.keychainAvailable;
  $('credentialStatus').textContent=state+env+(status.environmentKeyConsent?' Согласие на env-ключ действует до закрытия приложения.':'');
}

/** Сохраняет введённый секрет в системный Keychain и сразу очищает поле. */
async function saveOpenAiKey() {
  /** Поле ввода, содержимое которого не сохраняется в браузерном хранилище. */
  const input=$('openAiKey');
  /** Введённый владельцем ключ для передачи по локальному same-origin каналу. */
  const key=input.value;
  if(!key)throw new Error('Введите ключ API.');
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
  const confirm=$('allowEnvironmentKey').dataset.consent!=='true';
  if(confirm&&!window.confirm('Разрешить использовать OPENAI_API_KEY из окружения этого процесса для запросов OpenAI до перезапуска редактора?'))return;
  await api('/api/credentials/environment-consent',{method:'POST',body:JSON.stringify({confirm})});
  await refreshCredentialStatus(); message(confirm?'Согласие действует только в этой сессии редактора.':'Согласие на env-ключ отозвано.');
}

/** Флаг сериализации действий, изменяющих открытую страницу. */
let busy = false;
/** Таймер скрытия последнего уведомления об успехе. */
let noticeTimer;

/** Показывает сообщение в пределах экрана до закрытия или нового результата. */
function message(text,error=false) {
  clearTimeout(noticeTimer);
  $('notice').hidden=false;
  $('notice').classList.toggle('error',error);
  $('message').textContent=text;
  if(!error) noticeTimer=setTimeout(hideNotice,6500);
}

/** Закрывает уведомление, оставляя сообщение доступным для последующей замены. */
function hideNotice() { $('notice').hidden=true; }
$('dismiss').onclick=hideNotice;
/** Экранирует текст перед выводом в разметку интерфейса. */
function escapeHtml(value) { return String(value).replace(/[&<>"']/g,
  /** Преобразует управляющие символы HTML в безопасные сущности. */
  char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]),
); }

/** Сопоставляет состояние попытки с подсказкой в истории. */
function attemptStatus(status) {
  return ({queued:'Ожидает запуска',running:'В работе',succeeded:'Готово',failed:'Ошибка',cancelled:'Отменено','needs-reconciliation':'Нужна сверка'})[status]||status;
}

/** Возвращает только действия, допустимые для способа исполнения и текущего статуса. */
function attemptControls(attempt) {
  /** Стабильный ID попытки во всех кнопках одной группы. */
  const id=escapeHtml(attempt.attemptId);
  /** Признак ручного обмена с внешним исполнителем. */
  const agent=attempt.mode==='agent';
  /** Разметка действий в порядке обычного пути пользователя. */
  let html='';
  if(agent && ['queued','running','needs-reconciliation'].includes(attempt.status))
    html+='<button data-execution="download" data-download-manifest="'+id+'">Скачать задание</button>';
  if(attempt.status==='queued') {
    if(agent)html+='<button class="primary" data-execution="start" data-start-attempt="'+id+'">Отметить начало</button>';
    html+='<button data-execution="cancel" data-cancel-attempt="'+id+'">Отменить</button>';
  }
  if(agent && ['running','needs-reconciliation'].includes(attempt.status))
    html+='<label>Ответ исполнителя · JSON до 32 МиБ<input type="file" accept=".json,application/json" data-response-file></label><button class="primary" data-execution="import" data-import-response="'+id+'">Загрузить ответ</button>';
  if(!agent && attempt.status==='needs-reconciliation' && attempt.providerResponseId)
    html+='<button data-execution="reconcile" data-reconcile-attempt="'+id+'">Сверить OpenAI</button>';
  return html?'<div class="actions" data-attempt="'+id+'">'+html+'</div>':'';
}

/** Сохраняет точный текст в локальный файл без передачи сторонним сервисам. */
function downloadText(content,type,name) {
  /** Временная ссылка на содержимое файла в памяти браузера. */
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([content],{type}));
  link.download=name;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** Загружает полный манифест по явному запросу и проверяет условия передачи изображений. */
async function downloadManifest(path,id) {
  /** В истории байты изображений скрыты, для экспорта нужен исходный манифест. */
  const {attempt}=await api(path);
  if(attempt.mode!=='agent'||attempt.attemptId!==id||attempt.manifest.attemptId!==id)throw new Error('Проверьте выбранную попытку внешнего агента.');
  /** Разрешённые изображения и получатели из сохранённого манифеста. */
  const inputs=attempt.manifest.inputs;
  if(inputs.length) {
    /** Уникальные получатели, которым разрешена передача. */
    const recipients=[...new Set(inputs.map(
      /** Выбирает подтверждённого получателя конкретного изображения. */
      input=>input.recipient,
    ))].join(', ');
    if(!window.confirm('В задании есть изображения ('+inputs.length+'). Передавайте файл только получателю «'+recipients+'». Скачать задание?'))return;
  }
  downloadText(JSON.stringify(attempt.manifest,null,2)+'\\n','application/json','ebb-task-'+id+'.json');
}

/** Выполняет выбранное действие истории, сохраняя редактируемый паспорт. */
async function handleAttempt(button) {
  /** Панель одной попытки и связанное поле ответа. */
  const panel=button.closest('[data-attempt]');
  /** ID исполнения, к которому должен относиться файл. */
  const id=panel.dataset.attempt;
  /** Защищённый адрес исполнителя внутри локального сервиса. */
  const path='/api/executions/'+encodeURIComponent(id);
  /** Выбранное действие определяет метод и допустимое содержимое тела запроса. */
  const action=button.dataset.execution;
  if(action==='download')return downloadManifest(path,id);
  /** Для импорта передаём только текст, без пути и имени файла. */
  let body='{}';
  if(action==='import') {
    /** Выбранный пользователем конверт ответа. */
    const file=panel.querySelector('[data-response-file]').files[0];
    if(!file)throw new Error('Выберите JSON-файл ответа исполнителя.');
    if(file.size>32*1024*1024)throw new Error('Размер ответа превышает 32 МиБ.');
    body=await file.text();
    if(!body.trim())throw new Error('Файл ответа пуст. Выберите JSON-файл исполнителя.');
  }
  await api(path+'/'+action,{method:'POST',body});
  await refreshHistory();
  message(({start:'Начало отмечено. Когда исполнитель закончит, загрузите его JSON-ответ.',import:'Ответ проверен и сохранён.',cancel:'Попытка отменена.',reconcile:'Сверка завершена.'})[action]);
}

/** Общий словарь паспорта и предпросмотра. */
const moods=${JSON.stringify(moods)};
/** Названия типов в списках и истории. */
const categories={symbol:'Символ',character:'Персонаж',environment:'Окружение',ui:'Интерфейс'};
/** Файлы текущей подборки хранятся до ухода с первого этапа. */
let frames=[];
/** Снимок для однократного сохранения. */
let preview;
/** Общая подпись и условия сохраняются при возврате к кадрам. */
let collectionDefaults;
/** Открытая запись и адрес в локальном хранилище. */
let current, path;
/** Есть несохранённые решения. */
let dirty=false;
/** Сокращение для безопасного вывода пользовательских значений. */
const esc=escapeHtml;
/** Отправляет подтверждённое действие локальной сессии. */
function post(url,data){return api(url,{method:'POST',body:JSON.stringify(data)});}
/** Предотвращает двойные нажатия и подмену полей во время запроса. */
async function run(action,label='Загружаем…'){
  if(busy)return;
  busy=true;
  hideNotice();
  $('progress').textContent=label;
  $('progress').hidden=false;
  for(const area of document.querySelectorAll('header,main'))area.inert=true;
  try{await action();}
  catch(error){message(error.message,true);}
  finally{
    busy=false;
    $('progress').hidden=true;
    for(const area of document.querySelectorAll('header,main'))area.inert=false;
  }
}
/** Подсветка текущего шага и перенос фокуса на новый экран. */
function screen(step,html){
  $('work').innerHTML=html;
  $('work').hidden=!html;
  $('back').hidden=!html;
  $('start').hidden=!!html;
  for(const [i,el] of document.querySelectorAll('#path span').entries()){
    if(i===step-1)el.setAttribute('aria-current','step');
    else el.removeAttribute('aria-current');
  }
  document.documentElement.scrollTop=0;
}
/** Общие цвета прошли проверку формата на сервере. */
function palette(colors=[]){
  return colors.length?'<div class="palette">'+colors.map(function swatch(c){
    return '<i title="'+esc(c)+'" style="background:'+esc(c)+'"></i>';
  }).join('')+'</div>':'';
}
/** Обновляет список без подмены открытого паспорта. */
async function loadShelf(){
  library=await api('/api/library');
  $('shelf').innerHTML=library.styles.map(function card(style){
    /** Эталон открывает создание игры, игра открывает список изображений. */
    const info=style.latest.studio;
    return '<button data-open="'+esc(style.styleId)+'"><span class="eyebrow">'+
      (info?.kind==='base'?'Эталон':info?.kind==='game'?'Игра':'Паспорт')+'</span><strong>'+esc(style.title)+'</strong>'+
      palette(info?.colors)+'<span class="muted">'+(info?.kind==='base'?'Создать игру':info?.kind==='game'?'К изображениям':'Открыть')+' →</span></button>';
  }).join('')||'<p class="muted">Здесь появятся ваши эталоны и игры. Каждый эталон можно использовать несколько раз.</p>';
}
/** Запрашивает подтверждение только при потере незавершённой работы. */
async function home(){
  if(dirty&&!window.confirm('Выйти в библиотеку? Несохранённые изменения пропадут.'))return;
  await loadShelf();
  dirty=false;
  frames=[];
  collectionDefaults=preview=current=path=null;
  screen(1,'');
}
/** Читает изображение без имени и пути. */
function readFrame(file){
  return new Promise(function read(resolve,reject){
    /** Одно чтение в память браузера. */
    const reader=new FileReader();
    reader.onerror=function failed(){reject(new Error('Не удалось открыть изображение.'));};
    reader.onload=function loaded(){resolve({dataBase64:reader.result.split(',')[1],size:file.size,type:file.type});};
    reader.readAsDataURL(file);
  });
}
/** Сохраняет уточнения при добавлении и удалении соседних кадров. */
function remember(){
  for(const [i,f] of frames.entries()){
    if(!$('origin'+i))continue;
    f.origin=$('origin'+i).value.trim();
    f.terms=$('terms'+i).value.trim();
    f.local=$('local'+i).checked;
  }
}
/** Добавляет файлы только после проверки лимита всей новой подборки. */
async function add(files){
  if(!files.length)return;
  if(frames.length+files.length>6)throw new Error('В подборку помещается до шести кадров.');
  if(files.some(function invalid(f){return !['image/png','image/jpeg','image/webp'].includes(f.type)||f.size>8388608;}))
    throw new Error('Подойдут PNG, JPEG и WebP до 8 МиБ каждый.');
  if([...frames,...files].reduce(function sum(total,f){return total+f.size;},0)>20971520)throw new Error('Подборка должна занимать до 20 МиБ.');
  remember();
  frames.push(...await Promise.all(files.map(readFrame)));
  selection();
}
/** Пронумерованные образцы служат ссылками из сводки. */
function thumbnails(edit){
  return '<div class="thumbs">'+frames.map(function thumb(f,i){
    return '<div><img alt="Кадр '+(i+1)+'" src="data:'+f.type+';base64,'+f.dataBase64+'"><div class="bar">№ '+(i+1)+
      (edit?'<button class="link" data-remove="'+i+'" aria-label="Убрать кадр '+(i+1)+'">Убрать</button>':'')+'</div></div>';
  }).join('')+'</div>';
}
/** Любое изменение состава сбрасывает согласия на анализ и передачу. */
function selection(){
  preview=null;
  dirty=!!frames.length;
  if(!dirty){collectionDefaults=null;screen(1,'');return;}
  /** Источник и условия можно уточнить для конкретных игр. */
  const origin=$('origin')?.value??collectionDefaults?.origin??'Игровые скриншоты';
  /** Ограничение на способы использования. */
  const terms=$('terms')?.value??collectionDefaults?.usageTerms??'Только для изучения стиля';
  screen(1,'<section><div class="bar"><h2>Скриншоты · '+frames.length+' из 6</h2>'+
    (frames.length<6?'<button id="more">＋ Добавить</button>':'')+'</div>'+thumbnails(true)+
    '<p class="muted">'+(frames.length<2?'Добавьте ещё один кадр. ':'')+'Лучше всего подходят разные предметы в похожем стиле. До 8 МиБ на кадр и 20 МиБ на подборку.</p>'+
    '<details><summary>Источник и условия использования</summary><div class="row"><label>Общий источник<input id="origin" maxlength="400" value="'+esc(origin)+'"></label><label>Общие условия<input id="terms" maxlength="400" value="'+esc(terms)+'"></label></div>'+
    frames.map(function rights(f,i){
      return '<div class="row"><label>Источник № '+(i+1)+'<input id="origin'+i+'" maxlength="400" placeholder="Общий" value="'+esc(f.origin||'')+'"></label><label>Условия № '+(i+1)+'<input id="terms'+i+'" maxlength="400" placeholder="Общие" value="'+esc(f.terms||'')+'"></label><label><input id="local'+i+'" type="checkbox" '+(f.local?'checked':'')+'>Только на Mac</label></div>';
    }).join('')+'</details></section>'+
    '<section><h2>Что сравнить?</h2><label><input type="radio" name="depth" checked>Цвет, тон, контраст и частоту границ · бесплатно на Mac</label>'+
    '<label><input type="radio" name="depth" id="deep">Также форму, свет, материалы и композицию · платно через OpenAI</label>'+
    '<p class="muted">Оригиналы останутся на Mac. Для художественного разбора понадобится ключ и разрешение отправить уменьшенные копии всех кадров.</p>'+
    '<label><input type="checkbox" id="consent">У меня есть право анализировать эти скриншоты на Mac</label>'+
    '<button class="primary" id="inspect" disabled>Найти общие приёмы →</button></section>');
}
/** Сравнивает на Mac, при отдельном разрешении запрашивает один художественный разбор. */
async function inspect(){
  remember();
  /** Согласие на внешний анализ независимо от локального. */
  const deep=$('deep').checked;
  if(deep&&frames.some(function restricted(f){return f.local;}))throw new Error('Для части кадров разрешён только локальный анализ. Выберите бесплатное сравнение на Mac.');
  collectionDefaults={origin:$('origin').value,usageTerms:$('terms').value};
  preview=await post('/api/studio/inspect',{...collectionDefaults,consent:$('consent').checked,
    references:frames.map(function input(f){return {dataBase64:f.dataBase64,origin:f.origin||undefined,usageTerms:f.terms||undefined,external:deep&&!f.local};})});
  if(deep&&preview.external&&window.confirm('Разрешаете передать все выбранные кадры ('+frames.length+') в OpenAI и оплатить один художественный разбор по тарифам API? При отмене останется локальный результат.')){
    $('progress').textContent='OpenAI сравнивает художественные приёмы…';
    try{
      /** Оригинальные байты сверяются сервером с просмотром до очистки и отправки. */
      const result=await post('/api/studio/vision',{id:preview.id,confirmTransfer:true,confirmCost:true,images:frames.map(function bytes(f){return f.dataBase64;})});
      preview.findings=result.findings;
      preview.visual=true;
    }catch(error){message(error.message,true);}
  }
  summary();
}
/** Предлагает только общие правила, сохраняя расхождения отдельно. */
function summary(){
  /** Группы выводов и их границы применимости. */
  const labels={metric:'Измерения на Mac',visual:'Художественные приёмы · OpenAI',conflict:'Расхождения',hypothesis:'Гипотезы',unknown:'Недостаточно данных'};
  /** Общие цвета без усреднения расхождений. */
  const colors=preview.findings.find(function color(f){return f.id==='study-palette'&&f.kind==='metric';})?.text.match(/#[a-f0-9]{6}/gi);
  /** Сводка со ссылками на опорные кадры. */
  function group(kind){
    /** Отдельная секция для каждого уровня уверенности. */
    const items=preview.findings.filter(function match(f){return f.kind===kind;});
    return items.length?'<h3>'+labels[kind]+'</h3>'+items.map(function row(f){
      return '<div class="rule"><strong>'+esc(f.feature)+'</strong> <span class="muted">'+(f.frames.length?'· кадры '+f.frames.join(', '):'')+'</span><p>'+esc(f.text)+'</p></div>';
    }).join(''):'';
  }
  /** Сохранять можно только непустую основу. */
  const common=group('visual')+group('metric');
  /** Непереносимые наблюдения остаются локальными. */
  const other=group('conflict')+group('hypothesis')+group('unknown');
  screen(1,'<section><div class="bar"><h2>Общий стиль</h2><button id="replace">Изменить подборку</button></div>'+thumbnails(false)+palette(colors)+
    (common?'<label>Название эталона<input id="title" maxlength="100" value="Эталон '+(1+library.styles.length)+'"></label><p class="hint">Эти правила перейдут во все игры на основе эталона.</p>'+common:
      '<p class="hint">Общих приёмов пока нет. Попробуйте кадры с похожим освещением, фоном и масштабом.</p>')+
    (other?'<details><summary>Что не вошло в эталон</summary>'+other+'</details>':'')+
    (common?'<button class="primary" id="base">Утвердить эталон и перейти к игре →</button>':'')+'</section>');
}


/** Сводка сохраняемых инструкций. */
function rules(items){
  return items.map(function rule(r){return '<div class="rule">'+esc(r.text)+'</div>';}).join('');
}
/** Общие действия со снимком паспорта. */
function downloads(){
  return '<div class="actions"><button data-format="md">Скачать текст</button><button data-format="json">Скачать JSON</button></div>';
}
/** Раскрывает связь с признаками и номерами исходных кадров. */
function evidence(){
  /** Направления анализа, в том числе не включённые в эталон. */
  const analysis=current.analysis;
  if(!analysis?.observations?.length)return '';
  /** Общие классы новых и прежних локальных наблюдений. */
  const labels={metric:'Измерено',visual:'Художественный приём',established:'Подтверждено',hypothesis:'Гипотеза',unknown:'Не установлено',conflict:'Расхождение'};
  /** Пояснения к правилам и отдельным наблюдениям. */
  const observations=analysis.observations.map(function basis(item){
    /** Отображаем оба конца ссылок на противоречия и фактические значения признака. */
    const conflicts=analysis.observations.filter(function opposite(other){
      return item!==other&&(item.conflictIds?.includes(other.id)||other.conflictIds?.includes(item.id));
    });
    /** Метки наблюдений студии сохраняются отдельно от переносимых инструкций. */
    const status=conflicts.length?'Расхождение':labels[item.kind]||labels[item.status]||(item.id?.startsWith('measurement-')?'Измерено':'Не установлено');
    /** Правило связывается по ID, не по похожему тексту. */
    const rule=current.passport.rules.find(function related(r){return r.id===item.ruleId;});
    /** Позиции в исходной подборке и идентификаторы прежних референсов. */
    const ids=item.referenceIds.map(function source(id){
      /** Нумерация с единицы совпадает с просмотром. */
      const n=1+analysis.references.findIndex(function ref(x){return x.id===id;});
      return current.studio?.kind==='base'&&n?String(n):id;
    });
    return '<div class="rule"><strong>'+esc(item.feature||'Наблюдение')+' · '+esc(status)+'</strong>'+
      '<p>'+esc(item.text)+'</p>'+(item.value?'<p>'+esc(item.value)+'</p>':'')+
      (rule&&rule.text!==item.text?'<p>Правило — '+esc(rule.text)+'</p>':'')+
      (conflicts.length?'<p>Расходится с наблюдением «'+esc(conflicts.map(function contrary(other){return other.value||other.text;}).join(', '))+'».</p>':'')+
      '<span class="muted">'+esc(item.method||'')+(ids.length?' · № '+esc(ids.join(', ')):'')+(rule?'':' · вне правил')+'</span></div>';
  }).join('');
  /** Правила без зарегистрированных свидетельств не объявляются установленными. */
  const missing=current.passport.rules.filter(function without(rule){
    return !analysis.observations.some(function matches(item){return item.ruleId===rule.id;});
  }).map(function explain(rule){return '<p>'+esc(rule.text)+' · основание не установлено</p>';}).join('');
  return '<details><summary>Основания и расхождения</summary>'+observations+missing+'</details>';
}
/** Читаемая история изменений без возврата ручных операций. */
function versions(detail){
  if(detail.revisions.length<2)return '';
  return '<details><summary>История паспорта</summary>'+detail.revisions.map(function version(r,i){
    /** Сравниваем со снимком непосредственно перед этим сохранением. */
    const last=detail.revisions[i+1]?.passport;
    /** Поясняет различия с сохранением прежних значений. */
    function changes(key,field){
      /** Идентификаторы стабильны между редакциями. */
      const previous=new Map((last?.[key]||[]).map(function pair(item){return [item.id,item];}));
      /** Выводим только новые, удалённые и изменённые строки. */
      const rows=[];
      for(const item of r.passport[key]){
        /** Ранее сохранённое значение. */
        const before=previous.get(item.id);
        previous.delete(item.id);
        if(!before)rows.push('+ '+item[field]);
        else if(JSON.stringify(before)!==JSON.stringify(item))rows.push(before[field]+' → '+item[field]);
      }
      for(const item of previous.values())rows.push('− '+item[field]);
      return rows.map(function line(value){return '<p>'+esc(value)+'</p>';}).join('');
    }
    return '<details><summary>Версия '+r.revision+(last?' · изменения':' · начало')+'</summary>'+
      (changes('rules','text')+changes('briefs','subject')||'<p>Состав не изменился.</p>')+
      '<button data-format="json" data-revision="'+r.revision+'">Скачать эту версию</button></details>';
  }).join('')+'</details>';
}
/** Сохраняет доступ к сведениям о старых результатах без форм редактирования. */
function pictures(attempt){
  /** Исходник правки хранится среди исходных файлов и показывается один раз. */
  const result=attempt.result, parent=result?.parentAsset;
  /** Принятые и исходные изображения с фактическими метриками. */
  const assets=[...(result?.assets||[]),...(result?.sourceAssets||[])];
  if(parent&&!assets.some(function same(asset){return asset.filename===parent.filename;}))assets.push(parent);
  return assets.map(function picture(asset){
    /** Защищённый маршрут не содержит ключа сессии. */
    const url='/api/executions/'+encodeURIComponent(attempt.attemptId)+'/assets/'+encodeURIComponent(asset.filename);
    /** Подпись различает оригинал правки и ответ до нормализации. */
    const caption=parent&&parent.filename===asset.filename?'Оригинал для правки':result.sourceAssets?.includes(asset)?'Исходный ответ':'Изображение';
    /** Только фактически проверенные метрики сохранённого файла. */
    const raster=asset.rasterMetrics, svg=asset.svgMetrics;
    /** Формат, структура и происхождение в свёрнутом блоке. */
    const facts=[
      (svg?'SVG':raster?.format?.toUpperCase()||'')+' · '+(asset.mimeType||''),
      (asset.width||svg?.width||'?')+' × '+(asset.height||svg?.height||'?'),
      svg?'viewBox '+svg.viewBox:'',
      asset.pages===1?'Статичный кадр':'',
      raster?'Альфа-канал — '+(raster.hasAlpha?'есть':'нет')+'. Прозрачных пикселей — '+raster.transparentPixels+'. Пикселей с альфа-каналом ниже 255 — '+raster.nonOpaquePixels+'. Альфа в углах — '+(raster.cornerAlpha||[]).join(', '):'',
      'SHA-256 '+(asset.sha256||''),
      parent?'Исходник '+parent.id+' · SHA-256 '+parent.sha256:'',
      asset.derivedFrom?'Производная от '+asset.derivedFrom.filename+' · SHA-256 '+asset.derivedFrom.sha256:'',
    ];
    return '<figure data-asset="'+esc(url)+'"><img alt="'+caption+'"><figcaption>'+caption+' · <a hidden download="'+esc(asset.filename)+'">Скачать</a>'+
      '<details><summary>Сведения о файле</summary>'+facts.filter(Boolean).map(function line(value){return '<p>'+esc(value)+'</p>';}).join('')+'</details></figcaption></figure>';
  }).join('');
}
/** Интерактивный выбор одного из вариантов. */
function options(name,items){
  return '<div class="actions pills">'+Object.entries(items).map(function option([value,title],i){
    return '<label><input type="radio" name="'+name+'" value="'+esc(value)+'" '+(i?'':'checked')+'>'+
      (value.startsWith('#')?'<i style="background:'+esc(value)+'"></i>':'')+esc(title)+'</label>';
  }).join('')+'</div>';
}
/** Выбранное значение группы. */
function selected(name){return document.querySelector('input[name="'+name+'"]:checked').value;}
/** Итог меняется при каждом ответе. */
function showChoices(){
  /** Настроение и акцент игры. */
  const mood=selected('mood'), accent=selected('accent');
  $('decisions').textContent=[$('world').value.trim()?'Мир игры — '+$('world').value.trim():'Опишите мир игры, чтобы увидеть его здесь.',
    mood==='inherit'?'':moods[mood],accent?'Дополнительный акцент — '+accent+'. Используйте его только на ключевых деталях.':''].filter(Boolean).join(' ');
  $('game').disabled=!$('title').value.trim()||!$('world').value.trim();
}
/** Утверждённая основа переиспользуется без редактирования оригинала. */
function gameScreen(title,detail){
  screen(2,'<div class="split"><section><div class="eyebrow">Новая игра</div><h2>В каком мире вы играете?</h2>'+
    '<label>Название игры<input id="title" maxlength="100" placeholder="Например, Лесная почта"></label>'+
    '<label>Мир игры<textarea id="world" maxlength="1000" placeholder="Лисы разносят письма между домиками на деревьях. Вечером тропы освещают светлячки."></textarea></label>'+
    '<h3>Настроение</h3>'+options('mood',{inherit:'Как в эталоне',cozy:'Уют',mystery:'Тайна',adventure:'Приключение',calm:'Покой'})+
    '<h3>Акцентный цвет</h3>'+options('accent',{'':'Без изменений','#ed885b':'Коралл','#e4b342':'Мёд','#329983':'Нефрит','#588ed1':'Лазурь','#a574bc':'Сирень'})+
    '</section><section><div class="eyebrow">Паспорт игры</div><p id="decisions" class="hint"></p><h3>Из эталона «'+esc(title)+'»</h3>'+
    palette(current.studio.colors)+rules(current.passport.rules)+
    '<button id="game" class="primary">Утвердить стиль игры →</button><p class="muted">У игры будет свой паспорт. Эталон останется в библиотеке.</p>'+
    evidence()+versions(detail)+'<details><summary>Скачать эталон</summary>'+downloads()+'</details></section></div>');
  showChoices();
}
/** Открывает результат без вывода служебного идентификатора. */
function gallery(detail){
  $('history').innerHTML=detail.jobs.map(function jobRow(job){
    /** Находим название в соответствующей версии игры. */
    const brief=detail.revisions.find(function version(r){return r.revision===job.revision;})?.passport.briefs.find(function match(b){return b.id===job.briefId;});
    return '<article><h3>'+esc(brief?.subject||'Задание')+'</h3><div class="muted">'+esc(new Date(job.createdAt).toLocaleString('ru-RU'))+'</div>'+
      detail.executionAttempts.filter(function related(a){return a.jobId===job.id;}).map(function attemptRow(a){
        return '<div class="stack" data-status="'+esc(a.status)+'"><div><span class="badge">'+esc(attemptStatus(a.status))+'</span> · '+(a.mode==='agent'?'Внешний исполнитель':'OpenAI')+'</div>'+
        (a.errorMessage?'<p class="error">'+esc(a.errorMessage)+'</p>':'')+
        (a.mode==='agent'&&a.status==='queued'?'<p>Скачайте задание и передайте его исполнителю. Отметьте начало, чтобы загрузить ответ.</p>':'')+
        (a.result?.text?'<pre>'+esc(a.result.text)+'</pre>':'')+
        pictures(a)+'<details><summary>Сведения о задании</summary><p>Версия паспорта '+esc(job.revision)+'</p><p>Задание '+esc(job.id)+'</p><p>Попытка '+esc(a.attemptId)+'</p>'+
        (a.providerResponseId?'<p>Ответ OpenAI '+esc(a.providerResponseId)+'</p>':'')+'</details>'+attemptControls(a)+'</div>';
      }).join('')+'<details><summary>Текст задания</summary><pre>'+esc(job.content)+'</pre></details></article>';
  }).join('')||'<p class="muted">Здесь появятся задания и готовые изображения.</p>';
  for(const panel of document.querySelectorAll('[data-asset]'))showLocalAsset(panel,panel.dataset.asset);
}
/** Не сбрасывает введённый перечень при проверке статуса. */
async function refreshHistory(){gallery(await api(path));}
/** Готовые параметры подбираются по категории на сервере. */
function imageScreen(title,detail,first){
  /** Утверждение необходимо до генерации. */
  const approved=current.status==='approved';
  /** Новые списки доступны только у игры. */
  const game=approved&&current.studio?.kind==='game';
  /** Понятное имя родительского эталона. */
  const parent=game&&library.styles.find(function base(s){return s.styleId===current.studio.parent;});
  /** Варианты выбора одной картинки. */
  const choices=current.passport.briefs.map(function choice(b){
    return '<option value="'+esc(b.id)+'" '+(b.id===first?'selected':'')+'>'+esc(categories[b.category])+' · '+esc(b.subject)+'</option>';
  }).join('');
  screen(3,'<section><div class="eyebrow">'+(game?'Игра':'Паспорт')+'</div><h2>'+esc(title)+'</h2>'+
    '<details '+(approved?'':'open')+'><summary>Правила стиля</summary>'+(parent?'<p>Эталон «'+esc(parent.title)+'» · версия '+current.studio.revision+'</p>':'')+
    rules(current.passport.rules)+evidence()+versions(detail)+downloads()+'</details>'+
    (approved?'':'<p>Проверьте правила и список перед подтверждением.</p><ul>'+current.passport.briefs.map(function object(b){return '<li>'+esc(b.subject)+'</li>';}).join('')+'</ul><button id="approve">Утвердить паспорт</button>')+'</section>'+
    '<div class="split"><div class="stack">'+
    (game?'<section><h2>Что нарисовать?</h2><p class="muted">Выберите тип и перечислите объекты по одному на строке. Студия сама подберёт размер и фон.</p>'+
      options('category',categories)+'<label>До 40 объектов<textarea id="objects" placeholder="Почтовая сумка&#10;Бронзовый колокольчик"></textarea></label>'+
      '<button class="'+(choices?'':'primary')+'" id="images">Сохранить список</button></section>':'')+
    (approved&&choices?'<section><h2>Создать изображение</h2><label>Один объект<select id="brief">'+choices+'</select></label>'+
      '<p class="muted">Для каждого объекта применим правила игры. Скриншоты останутся на Mac.</p>'+
      '<div class="actions"><button id="generate" class="primary">Создать в OpenAI · платно</button><button id="agent">Задание для исполнителя</button></div></section>':'')+
    '</div><section><div class="bar"><h2>Результаты</h2><button class="link" id="refresh">Обновить</button></div><div id="history"></div></section></div>');
  gallery(detail);
}
/** Загрузка после перезапуска и после сохранения. */
async function openStyle(id,first){
  /** Не сбрасываем экран до успешного ответа. */
  const url='/api/styles/'+encodeURIComponent(id);
  /** Снимки правил и история. */
  const detail=await api(url);
  /** Название не раскрывает локального источника. */
  const title=library.styles.find(function named(s){return s.styleId===id;})?.title||id;
  current=detail.revisions[0];
  path=url;
  frames=[];
  collectionDefaults=preview=null;
  dirty=false;
  if(current.studio?.kind==='base'&&current.status==='approved')gameScreen(title,detail);
  else imageScreen(title,detail,first);
}
/** Записывает показанный вариант и переходит к следующему шагу. */
async function save(action,data){
  /** Сохранённая запись в библиотеке. */
  const result=await post('/api/studio/'+action,{...data,approve:true});
  dirty=false;
  await loadShelf();
  await openStyle(result.styleId,result.first);
}
/** Создаёт ровно одно задание без автоматического запуска серии. */
async function generate(mode){
  if(mode==='openai'&&!window.confirm('Передать правила игры и объект «'+$('brief').selectedOptions[0].textContent+'» в OpenAI и оплатить генерацию одного изображения по тарифам API?'))return;
  await post(path+'/jobs',{revision:current.revision,briefId:$('brief').value,operation:'generation',mode});
  await refreshHistory();
  $('history').scrollIntoView?.({block:'start'});
  message(mode==='agent'?'Задание готово к скачиванию в результатах.':'Запрос отправлен. Обновите результаты через некоторое время.');
}
/** Окно ключа открывается поверх текущего шага без потери ввода. */
async function settings(){
  $('settings').hidden=!$('settings').hidden;
  $('preferences').setAttribute('aria-expanded',String(!$('settings').hidden));
  $('openAiKey').value='';
  if(!$('settings').hidden){document.documentElement.scrollTop=0;await refreshCredentialStatus();}
}
/** Единая диспетчеризация кликов сохраняет блокировку и обработку ошибок. */
document.addEventListener('click',function click(event){
  /** Ближайшая кнопка для клика по вложенному значку или подписи. */
  const button=event.target.closest('button');
  if(!button||button.disabled||busy||button.id==='dismiss')return;
  /** Параметры переключения без чтения пользовательского HTML. */
  const data=button.dataset;
  if(button.id==='choose'||button.id==='more')return $('files').click();
  if(button.id==='importButton')return $('importFile').click();
  run(async function dispatch(){
    if(data.open)return openStyle(data.open);
    if(data.remove!==undefined){remember();frames.splice(Number(data.remove),1);return selection();}
    if(data.execution)return handleAttempt(button);
    if(data.format){
      /** Только переносимый паспорт. */
      const file=await api(path+'/export?revision='+(data.revision||current.revision)+'&format='+data.format);
      return downloadText(file.content,data.format==='json'?'application/json':'text/markdown',file.filename);
    }
    /** Точный снимок исходного утверждённого паспорта. */
    const source={styleId:current?.passport.styleId,revision:current?.revision};
    switch(button.id){
      case 'home':case 'back':return home();
      case 'preferences':case 'closeSettings':return settings();
      case 'saveOpenAiKey':return saveOpenAiKey();
      case 'deleteOpenAiKey':return deleteOpenAiKey();
      case 'allowEnvironmentKey':return allowEnvironmentKey();
      case 'replace':return selection();
      case 'inspect':return inspect();
      case 'base':return save('base',{id:preview.id,title:$('title').value,visual:!!preview.visual});
      case 'game':return save('game',{...source,title:$('title').value,world:$('world').value,mood:selected('mood'),accent:selected('accent')});
      case 'images':
        if(!$('objects').value.trim())throw new Error('Введите хотя бы одно название.');
        if($('objects').value.split('\\n').some(function long(line){return line.trim().length>500;}))throw new Error('Сократите каждое описание до 500 символов.');
        return save('images',{...source,category:selected('category'),objects:$('objects').value.split(/\\r?\\n/).map(function trim(x){return x.trim();}).filter(Boolean)});
      case 'agent':return generate('agent');
      case 'generate':return generate('openai');
      case 'refresh':return refreshHistory();
      case 'approve':
        await post(path+'/approve',{revision:current.revision,baseVersion:current.version});
        return openStyle(source.styleId);
    }
  },button.id==='inspect'?'Ищем общие приёмы…':'Загружаем…');
});
$('work').addEventListener('input',function changed(event){
  if(event.target.id!=='brief'&&event.target.type!=='file')dirty=true;
  if($('game'))showChoices();
  if($('objects'))dirty=!!$('objects').value.trim();
  if($('inspect'))$('inspect').disabled=!$('consent').checked||frames.length<2;
});
$('files').onchange=function choose(){
  /** Выбранные изображения удерживаются до чтения. */
  const files=Array.from(this.files);
  this.value='';
  run(function load(){return add(files);});
};
$('importFile').onchange=function importPassport(){
  /** В локальный сервис передаётся только JSON. */
  const file=this.files[0];
  this.value='';
  if(file)run(async function read(){
    if(file.size>1024*1024)throw new Error('Паспорт слишком большой.');
    /** Импорт создаёт самостоятельный черновик. */
    const result=await api('/api/styles/import',{method:'POST',body:await file.text()});
    await loadShelf();
    await openStyle(result.revision.passport.styleId);
  });
};
document.addEventListener('dragover',function drag(event){
  event.preventDefault();
  if(!$('start').hidden)$('drop').classList.add('over');
});
document.addEventListener('dragleave',function leave(){$('drop').classList.remove('over');});
document.addEventListener('drop',function drop(event){
  event.preventDefault();
  $('drop').classList.remove('over');
  if(!$('start').hidden||$('inspect')){
    /** Удерживаем список до освобождения браузером. */
    const files=Array.from(event.dataTransfer.files);
    run(function load(){return add(files);});
  }
});
window.addEventListener('beforeunload',function protect(event){
  if(dirty||busy){event.preventDefault();event.returnValue='';}
});
run(loadShelf);
</script></body></html>`;
