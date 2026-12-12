import { assetPreviewScript } from "./asset-preview.js";
import { baseStyles, brandMark, paperArt } from "./ui-kit.js";

/** Формирует страницу сравнения для той же локальной сессии, что и редактор. */
export const assetStudyPage = (token: string): string => `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Сравнение вариантов · Ebb Style DNA</title>
<style>
${baseStyles}
main{display:grid;grid-template-columns:1fr;max-width:1060px;gap:18px;padding-block:28px 80px}
.hero>div{flex:1 1 420px}.hero p{max-width:58ch}
.flow{margin-top:20px}
summary{font-size:1rem}
#objects,.grid,#report{display:grid;gap:12px}
.case-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.card,.example{padding:16px;border:1px solid var(--line);border-radius:12px;background:#f7f9f6}
.example>*+*,.card>*+*,form>*+*,#report details>*+*,#series>*+*,#builder>*+*,#results>*+*{margin-top:12px}
.example .badge{background:#e2eee4}
textarea{min-height:84px}
textarea[data-short]{min-height:48px}
#cases,pre{font:13px/1.5 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
#cases{min-height:180px}
#noticeBox{position:sticky;bottom:16px;display:flex;align-items:center;justify-content:space-between;gap:12px;background:#133d34;color:white;border-radius:12px;padding:14px 18px;max-height:30vh;overflow:auto;box-shadow:0 6px 22px #143d3426}
#noticeBox.error{background:#812f24}
#dismiss{background:none;color:inherit;border:0;padding:4px 8px;font-size:1.2rem}
#launch{background:#fff5e3;border-radius:12px;padding:18px}
#launch button{margin-top:14px}
progress{width:100%;height:12px;accent-color:var(--accent)}
.preview-stage{max-height:480px;overflow:auto;background:white;border:1px solid var(--line);margin-block:12px}
.preview-stage.dark{background:#20242a}
.preview-image{display:block;max-width:none;height:auto}
.ratingrow{display:grid;grid-template-columns:1fr 92px 1.15fr;align-items:center;gap:12px}
.score{border-block-start:1px solid var(--line);padding-block:12px}
#launch p{margin-bottom:10px}
#series summary,#builder>summary{font-size:1.16rem}
@media(max-width:740px){
  main{padding:16px 14px 60px}.hero svg{display:none}
  .case-grid,.ratingrow{grid-template-columns:1fr}
  .ratingrow{gap:4px;padding-block:8px}
  section,.card,.example{padding:14px}
  .flow span{font-size:.8rem}
}
</style></head>
<body><header><div>${brandMark}<h1>Ebb Style DNA</h1><span>Слепое исследование</span><a href="/">← В редактор</a></div></header>
<main id="studyMain">
<div class="hero bar">
  <div><span class="eyebrow">Проверка стиля</span>
    <h2>Сравните варианты</h2>
    <p>Проверьте, как паспорт передаёт стиль по сравнению с кратким и подробным описаниями. Способ создания каждого варианта скрыт до конца оценки.</p>
    <div class="flow" id="path"><span><b>1</b>Подготовка</span><span><b>2</b>Запуск</span><span><b>3</b>Оценка</span><span><b>4</b>Отчёт</span></div>
  </div>${paperArt}
</div>
<section>
  <div class="row"><label>Стиль<select id="style"></select></label><label>Серия<select id="study"></select></label></div>
  <p class="hint" id="guide" role="status">Загружаем библиотеку…</p>
  <details id="builder" open>
    <summary>Подготовить серию</summary>
    <p class="muted">8 объектов × 3 способа описания × 2 повтора. Подготовка локальная и бесплатная. Запуск оплачивается отдельно.</p>
    <label>Утверждённая редакция<select id="revision"></select></label>
    <div id="requirements" hidden></div>
    <div id="objects"></div>
    <details id="advanced" hidden><summary>Обмен через JSON</summary>
      <p class="muted">Скопируйте текущие данные или вставьте готовый набор и примените его к форме.</p>
      <label>Восемь объектов<textarea id="cases" spellcheck="false"></textarea></label>
      <div class="actions"><button id="apply">Применить JSON</button><button id="template">Взять данные из формы</button></div>
    </details>
    <div class="bar"><span id="filled" class="muted"></span><button id="prepare" class="primary" disabled>Подготовить 48 вариантов →</button></div>
  </details>
</section>
<section id="series" hidden>
  <div class="bar"><h2 id="seriesTitle">Варианты</h2><button id="reload">Обновить статус</button></div>
  <div id="studyInfo" class="muted"></div>
  <div id="launch" hidden>
    <p>Для запуска нужен ключ OpenAI в настройках редактора. Проверьте стоимость по тарифу провайдера.</p>
    <label><input id="confirmRun" type="checkbox">Я подтверждаю расходы на 48 генераций для выбранной серии</label>
    <button class="primary" id="authorize" disabled>Запустить серию в OpenAI</button>
  </div>
  <div id="results" hidden>
    <progress id="progress" max="48" value="0" aria-label="Завершено вариантов"></progress>
    <div id="slots" class="grid"></div>
    <button id="reveal" class="primary" disabled>Раскрыть условия и открыть отчёт</button>
  </div>
  <div id="report"></div>
</section>
<div id="noticeBox" hidden><div role="status" id="notice"></div><button id="dismiss" aria-label="Закрыть сообщение">×</button></div>
</main>
<script>
${assetPreviewScript}
/** Сессионный токен локального API. */
const token=${JSON.stringify(token)};
/** Карточки текущей серии. */
let current=null;
/** Редакции открытого стиля. */
let versions=[];
/** Категории в неизменном порядке формы. */
const categories={symbol:'Символы',character:'Персонажи',environment:'Окружение',ui:'Интерфейс'};
/** Подписи статусов без раскрытия условия. */
const states={queued:'В очереди',running:'В работе',succeeded:'Готово',blocked:'Заблокировано',failed:'Ошибка',cancelled:'Отменено','needs-reconciliation':'Нужна сверка'};
/** Узел формы по устойчивому ID. */
const $=id=>document.getElementById(id);
/** Защищает текст и атрибуты при подстановке в HTML. */
const esc=value=>String(value??'').replace(/[&<>"']/g,/** Преобразует один служебный символ. */ char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
/** Запрашивает JSON с токеном в заголовке, сообщает диагностированную сервером ошибку. */
async function api(path,body) {
  /** Без тела читаем данные, с телом явно меняем состояние. */
  const response=await fetch(path,{headers:{'x-ebb-token':token,'content-type':'application/json'},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
  /** Ответ одного обращения к локальному редактору. */
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'Ошибка запроса');
  return data;
}
/** Таймер убирает подтверждение, ошибки закрываются явно. */
let noticeTimer;
$('dismiss').onclick=/** Освобождает место для элементов формы. */ ()=>notify('');
/** Сообщает о результате действия без переноса пользовательского текста в HTML. */
function notify(text,error=false){
  clearTimeout(noticeTimer);
  $('noticeBox').hidden=!text;
  $('noticeBox').classList.toggle('error',error);
  $('notice').textContent=text;
  if(text&&!error)noticeTimer=setTimeout(/** Убирает только последнее подтверждение. */ ()=>notify(''),4500);
}

/** На время загрузки блокирует смену контекста и повторное подтверждение расходов. */
async function run(action) {
  if($('studyMain').inert)return;
  $('studyMain').inert=true;
  notify('');
  try{await action();}catch(error){notify(error.message,true);}
  finally{$('studyMain').inert=false;}
}
/** Подключает к событию одну асинхронную операцию. */
function bind(id,event,action){$(id).addEventListener(event,/** Передаёт управление общей защите. */ ()=>run(action));}
/** Подсвечивает текущий этап и даёт ближайшее действие. */
function guide(number,description){
  for(const [index,step] of [...$('path').children].entries()){
    if(index+1===number)step.setAttribute('aria-current','step');
    else step.removeAttribute('aria-current');
  }
  $('guide').textContent=description;
}
/** Возвращает утверждённые растровые брифы из текущей редакции. */
function candidates(){
  return versions.find(/** Выбирает только активную редакцию. */ item=>item.revision===Number($('revision').value))?.passport.briefs.filter(
    /** Векторные объекты не входят в растровое исследование. */
    brief=>['PNG','WebP'].includes(brief.profile.format),
  )||[];
}
/** Выводит четыре пары описаний. Вставленный JSON полностью проверяется до замены формы. */
function buildCases(input=null){
  /** При изменении редакции нельзя сохранить старый набор. */
  const available=candidates();
  $('style').dataset.previous=$('style').value;
  $('revision').dataset.previous=$('revision').value;
  /** Требуется два отдельных объекта каждой категории. */
  const missing=[];
  /** Проверенная разметка четырёх категорий. */
  const groups=[];
  if(input&&(!Array.isArray(input)||input.length!==8||new Set(input.map(/** Проверяет повтор случая. */ item=>item?.caseId)).size!==8))throw new Error('В JSON нужны восемь объектов с разными ID.');
  for(const [key,name] of Object.entries(categories)){
    /** Полный список растровых брифов одной категории. */
    const choices=available.filter(/** Отбирает брифы текущей пары. */ brief=>brief.category===key);
    if(choices.length<2)missing.push(name+' ('+choices.length+' из 2)');
    if(choices.length<2)continue;
    /** Два объекта, включая возможный выбор из нескольких подходящих брифов. */
    const pair=input?input.filter(/** Сопоставляет входные данные с категорией. */ item=>choices.some(/** Находит бриф. */ b=>b.id===item?.briefId)):
      choices.slice(0,2).map(/** По умолчанию предлагаем первые два. */ (brief,index)=>({caseId:key+'-'+(index+1),briefId:brief.id,shortStylePrompt:'',freeStyleDescription:''}));
    if(pair.length!==2||pair[0].briefId===pair[1].briefId)throw new Error('Выберите два разных брифа для категории «'+name+'».');
    /** Карточки одной категории. */
    const cards=pair.map(/** Отображает описания только после проверки типа и длины. */ (item,index)=>{
      if(typeof item.caseId!=='string'||!/^[a-zA-Z0-9_.-]{1,80}$/.test(item.caseId)||typeof item.shortStylePrompt!=='string'||typeof item.freeStyleDescription!=='string'||item.shortStylePrompt.length>500||item.freeStyleDescription.length>4000)throw new Error('Проверьте ID и длину обоих описаний в JSON.');
      return '<div class="example" data-case="'+esc(item.caseId)+'"><label>Объект '+(index+1)+'<select data-object>'+
        choices.map(/** Показывает и объект, и различимый ID. */ brief=>'<option value="'+esc(brief.id)+'" '+(brief.id===item.briefId?'selected':'')+'>'+esc(brief.subject)+' · '+esc(brief.id)+'</option>').join('')+
        '</select></label><label>Краткое описание<textarea data-short rows="2" maxlength="500" placeholder="Например, плоские формы и тёплый свет"></textarea></label>'+
        '<label>Подробное описание<textarea data-long maxlength="4000" placeholder="Уточните цвета, освещение, фактуру и силуэт"></textarea></label></div>';
    });
    groups.push('<h3>'+name+'</h3><div class="case-grid">'+cards.join('')+'</div>');
  }
  $('objects').innerHTML=missing.length?'':groups.join('');
  if(input)for(const card of $('objects').querySelectorAll('[data-case]')){
    /** Сопоставление по ID сохраняет данные при перестановке категорий в JSON. */
    const row=input.find(/** Ищет набор именно этой карточки. */ item=>item.caseId===card.dataset.case);
    for(const [selector,key] of [['[data-short]','shortStylePrompt'],['[data-long]','freeStyleDescription']]){
      /** HTML нормализует переводы строк. До ручной правки сохраняем исходный текст. */
      const field=card.querySelector(selector);
      field.value=row[key];
      field.importedText=row[key];
      field.oninput=/** Ввод заменяет исходный текст только в этом поле. */ ()=>{delete field.importedText;};
    }
  }
  $('requirements').textContent=!versions.length?'Сначала утвердите паспорт в редакторе.':missing.length?'Добавьте по два брифа PNG или WebP в каждую категорию и утвердите редакцию. Не хватает — '+missing.join(', ')+'.':'Заполните два описания стиля для каждого объекта. Третьим вариантом будет сам паспорт.';
  $('advanced').hidden=Boolean(missing.length);
  delete $('cases').dataset.pending;
  updateCount();
  if(!current)guide(1,$('requirements').textContent);
}
/** Сохраняет переводы строк JSON при неизменённом тексте. */
function description(field){return field.importedText??field.value;}
/** Получает структуру cases для того же API, что и ручной JSON. */
function collect(){
  return Array.from(document.querySelectorAll('[data-case]'),/** Читает одну пару описаний. */ node=>({
    caseId:node.dataset.case,briefId:node.querySelector('[data-object]').value,
    shortStylePrompt:description(node.querySelector('[data-short]')),freeStyleDescription:description(node.querySelector('[data-long]')),
  }));
}
/** Обновляет прогресс и не допускает повтор брифа. */
function updateCount(){
  /** Текущие данные не отправляются до нажатия кнопки. */
  const rows=collect();
  /** Две строки на объект обязательны. */
  const ready=rows.filter(/** Считает целиком заполненные пары. */ row=>row.shortStylePrompt.trim()&&row.freeStyleDescription.trim()).length;
  /** Разные ID предотвращают дубли в одной категории. */
  const duplicate=new Set(rows.map(/** ID выбранного брифа. */ row=>row.briefId)).size!==rows.length;
  if(!$('cases').dataset.pending)$('cases').value=JSON.stringify(rows,null,2);
  $('filled').textContent=$('cases').dataset.pending?'Примените JSON или возьмите данные из формы.':duplicate?'Выберите разные брифы для двух объектов.':'Заполнено '+ready+' из 8';
  $('prepare').disabled=ready!==8||duplicate||Boolean($('cases').dataset.pending);
}
/** Показывает JSON по явному запросу, без отправки данных. */
function exportCases(){delete $('cases').dataset.pending;updateCount();}
/** Принимает вставленный набор только после успешного разбора. */
function applyCases(){
  /** Сначала разбираем текст. При ошибке исходные поля сохраняются. */
  let input;
  try{input=JSON.parse($('cases').value);}catch{throw new Error('Проверьте синтаксис JSON. Нужен массив из восьми объектов.');}
  if(!input)throw new Error('Нужны восемь объектов.');
  buildCases(input);
  $('builder').dataset.dirty='true';
  notify('Данные JSON перенесены в форму.');
}
/** Создаёт серию без обращения к платному провайдеру. */
async function prepare(){
  if($('prepare').disabled||!mayRefresh())return;
  /** Ответ сервера определяет ID новой серии. */
  const result=await api('/api/studies',{styleId:$('style').value,revision:Number($('revision').value),cases:collect()});
  delete $('builder').dataset.dirty;
  await listStudies(result.study.id);
  $('series').scrollIntoView?.({block:'nearest'});
}
/** При смене контекста исключает перенос согласия и старых результатов. */
function resetSeries(){
  current=null;
  $('series').hidden=true;
  $('reveal').disabled=true;
  $('confirmRun').checked=false;
  $('authorize').disabled=true;
  $('slots').replaceChildren();
  $('report').replaceChildren();
}
/** Загружает доступные образцы и серии в исходном порядке библиотеки. */
async function initialize(){
  /** Локальная библиотека без изображений. */
  const {styles}=await api('/api/library');
  $('style').replaceChildren(...styles.map(/** Создаёт пункт с текстовым заголовком. */ style=>new Option(style.title+' · '+style.styleId,style.styleId)));
  if(!styles.length){
    $('style').disabled=$('study').disabled=$('revision').disabled=true;
    $('builder').hidden=true;
    guide(1,'В библиотеке ещё нет стилей. Вернитесь в редактор, создайте паспорт и утвердите его.');
    return;
  }
  await loadStyle();
}
/** Очищает предыдущую редакцию до асинхронного запроса. */
async function loadStyle(){
  resetSeries();
  $('builder').hidden=false;
  versions=[];
  $('revision').replaceChildren();
  $('study').replaceChildren();
  buildCases();
  /** Получаем только сохранённые редакции данного паспорта. */
  const data=await api('/api/styles/'+encodeURIComponent($('style').value));
  versions=data.revisions.filter(/** Требуется утверждение до подготовки. */ r=>r.status==='approved');
  $('revision').replaceChildren(...versions.map(/** Номер текущей редакции. */ r=>new Option('Редакция '+r.revision,String(r.revision))));
  $('revision').disabled=!versions.length;
  buildCases();
  await listStudies();
}
/** Сохраняет выбор только внутри текущего стиля. */
async function listStudies(selected){
  /** Серии одного стиля могут принадлежать разным редакциям. */
  const {studies}=await api('/api/studies?styleId='+encodeURIComponent($('style').value));
  $('study').replaceChildren(new Option('Новая серия',''),...studies.map(/** Даёт возможность отличить серии одной даты. */ study=>new Option('Ред. '+study.revision+' · '+new Date(study.createdAt).toLocaleString('ru-RU')+' · '+study.id.slice(0,6),study.id)));
  $('study').value=selected||studies[0]?.id||'';
  await openStudy();
}
/** Формирует локальный адрес строго для отображаемой серии. */
function endpoint(action){return '/api/studies/'+encodeURIComponent(current.study.id)+'/'+action;}
/** Читает только слепую проекцию и открывает отчёт лишь при сделанном раскрытии. */
async function openStudy(){
  resetSeries();
  /** ID не берётся из предыдущего ответа при смене серии. */
  const id=$('study').value;
  $('builder').hidden=Boolean(id);
  $('builder').open=!id;
  if(!id){guide(1,$('requirements').textContent);return;}
  guide(2,'Загружаем выбранную серию…');
  try{current=await api('/api/studies/'+encodeURIComponent(id)+'/blind');}
  catch(error){
    $('study').value='';
    $('builder').hidden=false;
    $('builder').open=true;
    guide(1,'Не удалось загрузить серию. Выберите её ещё раз.');
    throw error;
  }
  $('series').hidden=false;
  $('seriesTitle').textContent='Серия · '+id.slice(0,6);
  $('launch').hidden=Boolean(current.study.authorizedAt||current.study.revealedAt);
  $('results').hidden=!current.study.authorizedAt&&!current.study.revealedAt;
  renderProgress();
  if(!$('results').hidden)renderSlots();
  if(current.study.revealedAt)await loadReport();
}
/** Обновляет счётчик решений без уничтожения остальных заполняемых форм. */
function renderProgress(){
  /** Завершены оценки с принятым решением и недоступные для оценки файлы. */
  const done=current.slots.filter(/** Согласуется с разрешением раскрытия на сервере. */ slot=>['failed','blocked'].includes(slot.status)||slot.rating&&slot.rating.artisticDecision!=='pending').length;
  $('progress').value=done;
  $('studyInfo').textContent=current.slots.length+' вариантов · завершено '+done+' из '+current.slots.length;
  $('reveal').hidden=Boolean(current.study.revealedAt);
  $('reveal').disabled=done!==48;
  if(current.study.revealedAt)guide(4,'Оценка завершена. Условия раскрыты в отчёте. Изменить решения уже нельзя.');
  else if(!current.study.authorizedAt)guide(2,'Серия подготовлена. Проверьте выбранную серию и подтвердите расходы, только если готовы запустить генерацию.');
  else guide(3,$('reveal').disabled?'Обновляйте статус и оценивайте готовые варианты. Для раскрытия условий сохраните решение по каждому доступному результату.':'Все решения приняты. Можно раскрыть условия и сравнить результаты.');
}
/** Формирует оценочную карточку по случайному ID без закрытой метки условия. */
function renderSlot(slot){
  /** Показывает сведения о каждом оригинале отдельно от его содержимого. */
  const image=slot.assets.map(/** Указывает закрытый путь без токена. */ asset=>'<figure data-preview><div class="row"><button type="button" data-zoom="100">100%</button><button type="button" data-zoom="400">400%</button><button type="button" data-bg="light">Светлый фон</button><button type="button" data-bg="dark">Тёмный фон</button></div><div class="preview-stage"><img class="preview-image" alt="Слепой вариант '+esc(slot.blindId)+'" data-asset="'+esc(asset.url)+'"></div><figcaption><details><summary>Сведения о файле</summary>'+esc(asset.mimeType)+' · '+asset.width+'×'+asset.height+' · SHA-256 '+esc(asset.sha256)+' · Alpha '+esc(JSON.stringify(asset.rasterMetrics||{}))+'</details></figcaption></figure>').join('');
  if(slot.status!=='succeeded'||!slot.assets.length){
    /** Действия нужны только для сохранённых вызовов с неопределённым исходом. */
    const recovery=slot.status==='needs-reconciliation'?'<button type="button" data-reconcile="'+esc(slot.blindId)+'">Сверить сохранённый вызов</button><button type="button" data-block="'+esc(slot.blindId)+'">Закрыть без результата</button>':'';
    return '<article class="card"><span class="pill">'+esc(slot.blindId)+'</span><h3>'+esc(categories[slot.category])+' · '+esc(slot.subject)+'</h3><p>'+esc(states[slot.status]||slot.status)+(slot.statusNote?' · '+esc(slot.statusNote):'')+'</p>'+recovery+'</article>';
  }
  /** Сначала оценивается сам объект, затем требования к нему. */
  const criteria=[{id:'subject',label:'Новый объект соответствует заданию'}].concat((slot.acceptanceCriteria||[]).map(/** Стабильный номер пункта брифа. */ (text,index)=>({id:'acceptance-'+(index+1),label:text})));
  /** Строка оценки с обоснованием и восстановлением сохранённого значения. */
  const scoreControl=(criterion,kind)=>{
    /** Значение для данного критерия или применимого правила паспорта. */
    const saved=(slot.rating&&slot.rating[kind]||[]).find(/** Сопоставляет ID. */ item=>item.criterionId===criterion.id||item.ruleId===criterion.id);
    return '<div class="ratingrow"><span>'+esc(criterion.label||criterion.text)+'</span><select aria-label="Оценка · '+esc(criterion.label||criterion.text)+'" name="'+kind+'-'+esc(criterion.id)+'"><option value="N/A" '+(saved&&saved.score==='N/A'?'selected':'')+'>N/A</option><option value="0" '+(saved&&saved.score===0?'selected':'')+'>0</option><option value="1" '+(saved&&saved.score===1?'selected':'')+'>1</option><option value="2" '+(saved&&saved.score===2?'selected':'')+'>2</option></select><input placeholder="Обоснование" aria-label="Обоснование · '+esc(criterion.label||criterion.text)+'" name="note-'+kind+'-'+esc(criterion.id)+'" value="'+esc(saved&&saved.note||'')+'"></div>';
  };
  /** Строки брифа. */
  const briefRows=criteria.map(/** Отображает пункт. */ item=>scoreControl(item,'briefScores')).join('');
  /** Применимые к категории правила. */
  const ruleRows=slot.rules.map(/** Отображает правило. */ item=>scoreControl(item,'ruleScores')).join('');
  /** Информация о преобразовании изображения. */
  const transformations=(slot.transformations||[]).map(/** Выводит отклонения после преобразования. */ item=>esc(item.description)+' · alpha mismatch '+item.alphaMismatchPixels+' · граница '+item.alphaBoundsDeltaPx+' px').join('; ');
  return '<article class="card"><span class="pill">'+esc(slot.blindId)+'</span><h3>'+esc(categories[slot.category])+' · '+esc(slot.subject)+'</h3>'+image+(transformations?'<p class="muted">Преобразование: '+transformations+'</p>':'')+'<p class="muted">Технический профиль: '+esc(slot.profile.format)+' · '+slot.profile.width+'×'+slot.profile.height+' · '+esc(slot.profile.background)+'</p><form data-rating="'+esc(slot.blindId)+'"><label>Технический статус<select name="technicalStatus"><option value="pass">Пригоден</option><option value="fail">Не пригоден</option></select></label><label>Край силуэта: оцените светлый и тёмный фон при масштабах 100% и 400%<input required maxlength="4000" name="edgeNote" placeholder="Что видно по краю"></label><p class="muted">2 — соответствует, 1 — частично, 0 — не соответствует, N/A — неприменимо. Для всех оценок кроме 2 добавьте пояснение.</p><div class="score"><strong>Бриф</strong>'+briefRows+'</div><div class="score"><strong>Правила паспорта</strong>'+ruleRows+'</div><label>Художественная пригодность<select name="artisticDecision"><option value="pending">Ожидает решения</option><option value="suitable">Пригоден</option><option value="unsuitable">Не пригоден</option></select></label><label>Пояснение<input name="artisticNote" placeholder="Решение владельца"></label><button class="primary" type="submit">Сохранить оценку</button></form></article>';
}
/** Подключает управление фоном и масштабом по фактическим пикселям файла. */
function attachPreviewControls(figure){
  /** Исходное изображение, которое загружает общий защищённый просмотрщик. */
  const image=figure.querySelector('.preview-image');
  /** Контейнер со сменным фоном. */
  const stage=figure.querySelector('.preview-stage');
  showLocalAsset(figure,image.dataset.asset);
  for(const button of figure.querySelectorAll('[data-zoom]')){
    button.onclick=/** Задаёт кратность от исходного размера. */ ()=>{
      image.style.width=(image.naturalWidth*Number(button.dataset.zoom)/100)+'px';
    };
    button.disabled=!image.naturalWidth;
  }
  image.onload=/** Не даёт задать нулевой масштаб до загрузки файла. */ ()=>{
    for(const button of figure.querySelectorAll('[data-zoom]'))button.disabled=false;
  };
  for(const button of figure.querySelectorAll('[data-bg]')){
    button.onclick=/** Переключает фон только для данного изображения. */ ()=>stage.classList.toggle('dark',button.dataset.bg==='dark');
  }
}
/** Открывает только нужную карточку. Остальные изображения не загружаются заранее. */
function renderSlots(){
  for(const [index,slot] of current.slots.entries()){
    /** Название не содержит скрытых условий и ID попытки. */
    const card=document.createElement('details');
    card.className='card';
    /** Сводка без обращения к файлам. */
    const summary=document.createElement('summary');
    summary.textContent=(index+1)+'. '+slot.subject+' · '+(slot.rating?(slot.rating.artisticDecision==='pending'?'Оценка без решения':'Оценено'):states[slot.status]||slot.status);
    card.append(summary);
    $('slots').append(card);
    /** Подключает масштабирование и проверку только по первому открытию. */
    card.ontoggle=function displaySlot(){
      if(!card.open||card.childElementCount>1)return;
      card.insertAdjacentHTML('beforeend',renderSlot(slot));
      for(const figure of card.querySelectorAll('[data-preview]'))attachPreviewControls(figure);
      /** Доступна только для принятых графических результатов. */
      const form=card.querySelector('form');
      if(form){
        if(slot.rating)for(const key of ['technicalStatus','edgeNote','artisticDecision','artisticNote'])form.elements[key].value=slot.rating[key]??'';
        if(current.study.revealedAt){
          for(const input of form.elements)input.disabled=true;
        }else{
          /** Не даёт потерять незавершённую оценку при обновлении. */
          form.oninput=()=>{form.dataset.edited='true';};
          /** Сохраняет выбранный результат без перерисовки остальных карточек. */
          form.onsubmit=function submitRating(event){
            event.preventDefault();
            run(/** Сохраняет поля текущей формы. */ async()=>{
              await saveRating(form,slot);
              summary.textContent=(index+1)+'. '+slot.subject+' · '+(slot.rating.artisticDecision==='pending'?'Оценка без решения':'Оценено');
              card.open=false;
            });
          };
        }
      }
      for(const button of card.querySelectorAll('[data-reconcile],[data-block]')){
        /** Отдельное подтверждение для ручного закрытия конкретного варианта. */
        button.onclick=()=>run(/** Обновляет результат по слепому ID. */ async()=>{
          if(!mayRefresh())return;
          /** Выбранное действие для проблемной попытки. */
          const block=button.hasAttribute('data-block');
          if(block&&!confirm('Завершить сверку без результата? Вернуться к этой попытке будет нельзя.'))return;
          await api(endpoint((block?'block/':'reconcile/')+encodeURIComponent(slot.blindId)),block?{confirmBlock:true}:{});
          await openStudy();
        });
      }
    };
  }
}
/** Сохраняет техническую и художественную оценки через закрытый маршрут слепого ID. */
async function saveRating(form,slot){
  /** Читает оценки из группы по стабильному имени поля. */
  function scores(group){
    return Array.from(form.querySelectorAll('select[name^="'+group+'-"]'),/** Собирает значение и пояснение одного критерия. */ select=>{
      /** Отбрасывается только имя массива, дефисы ID сохраняются. */
      const id=select.name.slice(group.length+1);
      return {[group==='briefScores'?'criterionId':'ruleId']:id,score:select.value==='N/A'?'N/A':Number(select.value),note:form.elements['note-'+select.name].value};
    });
  }
  /** Снимок для текущей карточки до фиксации на сервере. */
  const rating={technicalStatus:form.elements.technicalStatus.value,edgeNote:form.elements.edgeNote.value,briefScores:scores('briefScores'),ruleScores:scores('ruleScores'),artisticDecision:form.elements.artisticDecision.value,artisticNote:form.elements.artisticNote.value};
  await api(endpoint('ratings/'+encodeURIComponent(slot.blindId)),rating);
  slot.rating=rating;
  delete form.dataset.edited;
  renderProgress();
  notify('Оценка сохранена. Условия остаются скрытыми.');
}
/** Требует согласия именно на открытую серию и сбрасывает флажок до ожидания сети. */
async function authorizeRun(){
  if(!current||current.study.id!==$('study').value||!$('confirmRun').checked||current.study.authorizedAt)return;
  $('confirmRun').checked=false;
  $('authorize').disabled=true;
  if(!confirm('Запустить 48 платных генераций OpenAI для серии '+current.study.id.slice(0,6)+'?'))return;
  /** Сервер проверяет ключ и явное согласие. */
  const result=await api(endpoint('authorize'),{confirm48ImageRun:true});
  await openStudy();
  notify(result.message||'Запуск подтверждён. Обновляйте статус, чтобы увидеть готовые варианты.');
}
/** Предупреждает о необратимости раскрытия. */
async function reveal(){
  if(!mayRefresh()||!confirm('Раскрыть способы создания? После этого оценки нельзя изменить.'))return;
  await api(endpoint('reveal'),{confirmReveal:true});
  await openStudy();
}
/** Привязывает условия к порядковым номерам карточек только после решения владельца. */
async function loadReport(){
  /** Сервер отдельно проверяет допустимость раскрытия. */
  const data=await api(endpoint('report'));
  /** Названия трёх способов передачи стиля. */
  const labels={'short-prompt':'Краткое описание','free-description':'Подробное описание',passport:'Паспорт'};
  $('report').innerHTML='<h3>Отчёт по вариантам</h3>'+data.slots.map(/** Выводит оценку и скрываемые ранее условия. */ slot=>{
    /** Номер карточки в слепом представлении. */
    const number=current.slots.findIndex(/** Поиск по идентификатору без условия. */ item=>item.blindId===slot.blindId)+1;
    return '<details class="card"><summary>'+number+'. '+esc(slot.subject)+' · '+esc(labels[slot.condition])+' · повтор '+esc(slot.replicate)+'</summary><p>'+esc(states[slot.status]||slot.status)+'</p><pre>'+esc(slot.prompt)+'</pre><details><summary>Данные оценки и исполнения</summary><pre>'+esc(JSON.stringify(slot,null,2))+'</pre></details></details>';
  }).join('');
  $('series').insertBefore($('report'),$('results'));
}
/** Защищает ещё не отправленные формы. */
function mayRefresh(){return !document.querySelector('[data-edited]')||confirm('Несохранённые оценки будут сброшены. Продолжить?');}
/** При отказе от перехода возвращает выбор к открытой серии. */
function changeSeries(){
  if(!mayRefresh()){$('study').value=current?.study.id||'';return;}
  return openStudy();
}
/** Проверяет ввод перед сменой стиля или редакции. */
function changeSource(event){
  /** Список, из которого сделан новый выбор. */
  const select=event.currentTarget;
  if(($('builder').dataset.dirty||document.querySelector('[data-edited]'))&&!confirm('Сменить источник? Несохранённые описания или оценки могут быть потеряны.')){
    select.value=select.dataset.previous;
    return;
  }
  delete $('builder').dataset.dirty;
  run(select.id==='style'?loadStyle:/** Обновляет только пары брифов. */ ()=>buildCases());
}
$('style').onchange=$('revision').onchange=changeSource;
$('builder').oninput=/** Учитывает ручной ввод в том числе в JSON. */ event=>{if(event.target.id!=='revision')$('builder').dataset.dirty='true';};
$('objects').oninput=updateCount;
$('objects').onchange=updateCount;
$('cases').oninput=/** Не позволяет отправить форму с неприменённым JSON. */ ()=>{$('cases').dataset.pending='true';updateCount();};
window.addEventListener('beforeunload',/** Предупреждает о несохранённом вводе при уходе из исследования. */ event=>{
  if($('builder').dataset.dirty||document.querySelector('[data-edited]')){event.preventDefault();event.returnValue=true;}
});
$('confirmRun').onchange=/** Разрешает запуск после явного согласия. */ ()=>{$('authorize').disabled=!$('confirmRun').checked;};
bind('template','click',exportCases);
bind('apply','click',applyCases);
bind('prepare','click',prepare);
bind('study','change',changeSeries);
bind('reload','click',/** Подтверждает отказ от незавершённых оценок. */ ()=>mayRefresh()&&openStudy());
bind('authorize','click',authorizeRun);
bind('reveal','click',reveal);
run(initialize);
</script></body></html>`;
