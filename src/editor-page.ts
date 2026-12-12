import { editorSteps } from "./editor-steps.js";
import { assetPreviewScript } from "./asset-preview.js";
import { editorLayout } from "./editor-layout.js";
import { referenceStudyDialog, referenceStudyScript } from "./reference-study-page.js";

/** Возвращает браузерный интерфейс редактора с одноразовым локальным токеном сессии. */
export const editorPage = (token: string): string => `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23133d34'/%3E%3Cpath fill='%23bde5ca' d='M4 11l12-6 12 6-12 6zM4 15l12 6 12-6v3l-12 6-12-6z'/%3E%3C/svg%3E">
  <title>Ebb Style DNA — локальный редактор</title>
${editorLayout}
${referenceStudyDialog}
<script>
${assetPreviewScript}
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
  const confirm=$('allowEnvironmentKey').dataset.consent!=='true';
  if(confirm&&!window.confirm('Разрешить использовать OPENAI_API_KEY из окружения этого процесса для запросов OpenAI до перезапуска редактора?'))return;
  await api('/api/credentials/environment-consent',{method:'POST',body:JSON.stringify({confirm})});
  await refreshCredentialStatus(); message(confirm?'Согласие действует только в этой сессии редактора.':'Согласие на env-ключ отозвано.');
}

/** Снимок значений после загрузки формы, включая ещё не проверенные поля. */
let initialFields = '';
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

/** Собирает поля правил и брифов в порядке строк независимо от валидности значений. */
function fieldSnapshot() {
  return JSON.stringify(Array.from(document.querySelectorAll('#rules :is(input,textarea,select), #briefs :is(input,textarea,select)'),
    /** Для согласия важно состояние флажка, у остальных полей учитывается текст. */
    field=>field.type==='checkbox'?field.checked:field.value,
  ));
}

/** Определяет, отличается ли текущий ввод от исходного состояния формы. */
function changed() { return active!==null && fieldSnapshot()!==initialFields; }

/** Просит браузер предупредить об уходе только при несохранённом вводе. */
function warnOnLeave(event) {
  if(!changed()&&!studyInProgress())return;
  event.preventDefault();
  event.returnValue=true;
}
window.addEventListener('beforeunload',warnOnLeave);

/**
 * Выполняет одно действие пользователя, обрабатывает ошибки и исключает повторные клики.
 * @param action Асинхронная операция с текущим стилем.
 * @param replace Требуется заблокировать ввод на время замены формы.
 * @param discard Перед операцией нужно согласие на сброс несохранённой правки.
 */
async function perform(action,{replace=false,discard=false}={}) {
  if(busy)return;
  if(discard && changed() && !window.confirm('В паспорте есть несохранённые изменения. Продолжить и потерять эти правки?'))return;
  /** Переход к новому паспорту требует перемещения фокуса после снятия блокировки. */
  const previousStyle=active;
  busy=true;
  $('workspace').setAttribute('aria-busy','true');
  if(replace)$('workspace').inert=true;
  if(replace)$('studyForm').inert=true;
  try {
    await action();
  } catch(error) {
    if($('studyDialog').open)studyError(error.message);
    else message(error.message,true);
  } finally {
    busy=false;
    $('workspace').inert=false;
    $('studyForm').inert=false;
    $('workspace').removeAttribute('aria-busy');
    if(replace && active && active!==previousStyle && !$('studyDialog').open) {
      /** При узком окне форма открывается под всей библиотекой. */
      const heading=$('styleTitle');
      heading.focus({preventScroll:true});
      if(heading.getBoundingClientRect().top<0 || heading.getBoundingClientRect().top>window.innerHeight/3)
        heading.scrollIntoView?.({block:'start'});
    }
  }
}

/** Возвращает название статуса сохранённого снимка для библиотеки и формы. */
function revisionStatus(status) { return status==='approved'?'Утверждена':'Черновик'; }

/** Отмечает в библиотеке реально открытый стиль, включая выбор с клавиатуры. */
function markSelection() {
  for(const node of document.querySelectorAll('[data-style]')) {
    if(node.dataset.style===active) node.setAttribute('aria-current','true');
    else node.removeAttribute('aria-current');
  }
}

/** Загружает библиотеку и доступные локальные каталоги. */
async function refreshLibrary() {
  library=await api('/api/library');
  $('library').innerHTML=library.styles.map(
    /** Формирует доступную с клавиатуры кнопку сохранённого стиля. */
    item=>'<button class="item" data-style="'+escapeHtml(item.styleId)+'"><strong>'+escapeHtml(item.title)+'</strong><br><span>'+escapeHtml(item.styleId)+' · '+item.latest.revision+' · '+revisionStatus(item.latest.status)+'</span></button>',
  ).join('')||'<p class="muted">Здесь появятся сохранённые стили.</p>';
  markSelection();
  for(const node of document.querySelectorAll('[data-style]')) {
    /** Загружает актуальную редакцию после подтверждения перехода. */
    node.onclick=function selectStyle() {
      perform(
        /** Передаёт ID с кнопки без построения динамического селектора. */
        ()=>openStyle(node.dataset.style),
        {replace:true,discard:true},
      );
    };
  }
  $('catalogs').innerHTML=library.catalogs.map(
    /** Формирует строку импортированного набора изображений. */
    (catalog,index)=>'<div class="item"><label><input type="radio" name="catalog" value="'+escapeHtml(catalog.id)+'" '+(index===0?'checked':'')+'>'+escapeHtml(catalog.styleId)+' · '+catalog.count+' изображ.</label><span class="muted">'+escapeHtml(catalog.reservedSubject)+'</span></div>',
  ).join('')||'Сначала импортируйте набор изображений через команду references import.';
  $('analyze').disabled=library.catalogs.length===0;
}

/** Экранирует текст перед выводом в разметку интерфейса. */
function escapeHtml(value) { return String(value).replace(/[&<>"']/g,
  /** Преобразует управляющие символы HTML в безопасные сущности. */
  char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]),
); }

/** Загружает стиль прежде, чем менять активную базу формы и подсветку библиотеки. */
async function openStyle(styleId,revision=null) {
  /** Все сохранённые снимки нового стиля. */
  const detail=await api('/api/styles/'+encodeURIComponent(styleId));
  /** Запрошенный снимок или последняя редакция. */
  const selected=revision ? detail.revisions.find(
    /** Выбирает запрошенную редакцию из истории стиля. */
    item=>item.revision===revision,
  ) : detail.revisions[0];
  if(!selected)throw new Error('Редакция не найдена');
  editingConflictId=null;
  active=styleId;
  currentDetail=detail;
  baseRevision=selected.revision;
  baseVersion=selected.version;
  basePassport=structuredClone(selected.passport);
  markSelection();
  renderEditor(selected,detail);
}

/** Показывает допуск к действиям по содержимому формы и статусу редакции. */
function updateActions() {
  /** Наличие правки, включая возврат к исходным значениям без сохранения. */
  const dirty=changed();
  /** Во время объединения нужен специальный маршрут сохранения. */
  const merging=editingConflictId!==null;
  /** Статус открытой сохранённой редакции без учёта правок на экране. */
  const approved=currentDetail.revisions.find(
    /** Ищет статус текущего номера редакции. */
    item=>item.revision===baseRevision,
  ).status==='approved';
  $('save').classList.toggle('primary',dirty&&!merging);
  $('approve').classList.toggle('primary',!dirty&&!merging&&!approved);
  $('toJob').classList.toggle('primary',!dirty&&!merging&&approved&&basePassport.briefs.length>0);
  $('rulesHint').textContent=$('rules').querySelector('.rule')?'Бриф задаст объект для этих правил.':'Правила можно добавить позже.';
  $('formState').textContent=merging?'Объединение правок':dirty?'Есть несохранённые изменения':approved?'Утверждена':'Черновик';
  $('formState').toggleAttribute('data-changed',dirty||merging);
  $('save').disabled=merging;
  $('approve').disabled=dirty||merging||approved;
  $('exportJson').disabled=$('exportMarkdown').disabled=dirty||merging;
  $('createJob').disabled=dirty||merging||!approved||!basePassport.briefs.length;
  $('actionHint').textContent=merging?'Перейдите в «Результаты» и подтвердите объединение нужного конфликта.':
    dirty?'Сохраните изменения в черновике. После сохранения станут доступны утверждение и экспорт.':
    approved?'Редакция утверждена. Если сохранить правки, они попадут в новый черновик.':
    'Проверьте правила и брифы перед утверждением. Утверждённая редакция останется в истории.';
  $('jobHint').textContent=merging?'Сначала завершите объединение правок.':
    dirty?'Сохраните правки и утвердите редакцию, чтобы использовать обновлённый паспорт.':
    !basePassport.briefs.length?'Добавьте бриф, сохраните и утвердите редакцию.':
    !approved?'Для создания задания утвердите редакцию.':
    $('executionMode').value==='agent'?'После создания скачайте задание из истории и передайте его исполнителю.':
    'Задание будет отправлено в OpenAI. Потребуется ключ, возможна оплата по тарифу провайдера.';
}

/** Скрывает поля, не относящиеся к выбранной операции, и сбрасывает согласие при смене условий. */
function updateJobFields() {
  /** Тип задания определяет, требуется ли передача исходников. */
  const operation=$('executionOperation').value;
  $('editInputs').hidden=operation!=='edit';
  $('transferInputs').hidden=operation==='generation';
  $('confirmTransfer').checked=false;
  updateActions();
}

/** Не допускает действие по старому снимку даже при программном изменении значения без события. */
function useSaved(buttonId,action,replace=false) {
  updateActions();
  if(!$(buttonId).disabled)perform(action,{replace});
}

/** Строит форму редактирования и панель оснований рядом с правилами. */
function renderEditor(record,detail) {
  $('homeButton').hidden=false;
  $('welcome').classList.add('hide'); $('editor').classList.remove('hide'); $('details').classList.remove('hide');
  /** Проверенная модель паспорта открытой редакции. */
  const passport=record.passport;
  formPassport=structuredClone(passport);
  $('editor').replaceChildren($('passportForm').content.cloneNode(true));
  /** Название стиля из библиотеки и неизменяемый ID паспорта. */
  const title=library.styles.find(
    /** Сопоставляет карточку с открытой редакцией. */
    item=>item.styleId===active,
  )?.title;
  $('styleTitle').textContent=title||active;
  $('styleMeta').textContent=(title&&title!==active?active+' · ':'')+'Редакция '+record.revision;
  $('compareLabel').hidden=detail.revisions.length<2;
  $('compareRevision').innerHTML='<option value="">Выберите редакцию</option>'+detail.revisions.map(
    /** Формирует пункт списка сохранённых редакций. */
    item=>'<option value="'+item.revision+'">'+item.revision+' · '+revisionStatus(item.status)+'</option>',
  ).join('');
  $('jobBrief').innerHTML=basePassport.briefs.map(
    /** Для задания доступны исключительно сохранённые брифы. */
    brief=>'<option value="'+escapeHtml(brief.id)+'">'+escapeHtml(brief.subject)+' · '+escapeHtml(brief.id)+'</option>',
  ).join('');
  $('rules').innerHTML=passport.rules.map(
    /** Строит редактируемое правило вместе с основаниями. */
    (rule,index)=>ruleEditor(rule,index,record.analysis),
  ).join('');
  $('briefs').innerHTML=passport.briefs.map(
    /** Строит форму редактирования каждого сохранённого брифа. */
    brief=>briefEditor(brief),
  ).join('');
  for(const node of $('briefs').querySelectorAll('.brief'))updateFormat(node);
  showEmptyLists();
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
  $('addRule').onclick=addRule;
  $('addBrief').onclick=addBrief;
  $('editor').oninput=editField;
  $('editor').onchange=editField;
  $('editor').onclick=removeRow;
  $('save').onclick=/** Сохраняет правки в текущий или новый черновик. */ ()=>perform(saveEditor,{replace:true});
  $('approve').onclick=/** Утверждает только показанный снимок. */ ()=>useSaved('approve',approve,true);
  $('exportJson').onclick=/** Скачивает данные паспорта. */ ()=>useSaved('exportJson',
    /** Экспортирует JSON открытой редакции. */
    ()=>downloadExport('json',record.revision),
  );
  $('exportMarkdown').onclick=/** Скачивает текстовое описание. */ ()=>useSaved('exportMarkdown',
    /** Экспортирует описание открытой редакции. */
    ()=>downloadExport('md',record.revision),
  );
  $('createJob').onclick=/** Создаёт задание по выбранному сохранённому брифу. */ ()=>useSaved('createJob',
    /** Берёт текущие параметры исполнения. */
    ()=>createJob(record.revision,$('jobBrief').value,$('executionMode').value,$('executionOperation').value),
  );
  $('compareRevision').onchange=compareRevision;
  initialFields=fieldSnapshot();
  updateJobFields();
  renderDetails(record,detail);
  showStage(record.status==='approved'&&!editingConflictId?'jobPanel':'rulesPanel',false);
}

/** Обрабатывает изменение полей паспорта и параметров исполнения независимо. */
function editField(event) {
  /** Изменённый элемент открытой формы. */
  const target=event.target;
  if(target.matches('[data-brief-format]'))updateFormat(target.closest('.brief'));
  if(target.closest('#jobPanel')) {
    if(target.id!=='confirmTransfer')updateJobFields();
  } else updateActions();
}

/** Удаляет одну строку формы и немедленно пересчитывает доступные действия. */
function removeRow(event) {
  /** Кнопка удаления правила или брифа, если нажата именно она. */
  const button=event.target.closest('[data-remove],[data-remove-brief]');
  if(!button)return;
  button.closest('.brief,.rule').remove();
  showEmptyLists();
  updateActions();
}

/** Объясняет назначение пустого раздела и первый шаг заполнения. */
function showEmptyLists() {
  if(!$('rules').querySelector('.rule'))$('rules').innerHTML='<p class="muted" data-no-rules>Опишите приёмы, которые нужно повторить. Например, «Мягкая тень падает вниз и вправо».</p>';
  if(!$('briefs').querySelector('.brief,[data-no-briefs]'))$('briefs').insertAdjacentHTML('afterbegin','<p class="muted" data-no-briefs>Добавьте бриф, чтобы задать объект и размеры результата.</p>');
}

/** Показывает параметры вектора и учитывает обязательную прозрачность SVG. */
function updateFormat(node) {
  /** Признак векторного формата открытого брифа. */
  const vector=node.querySelector('[data-brief-format]').value==='SVG';
  /** Для SVG схема допускает только прозрачный холст. */
  const background=node.querySelector('[data-brief-background]');
  node.querySelector('[data-svg-fields]').hidden=!vector;
  if(vector && !background.disabled) {
    background.dataset.previous=background.value;
    background.value='transparent';
  } else if(!vector && background.disabled)background.value=background.dataset.previous;
  background.disabled=vector;
}

/** Обновляет только нижнюю панель, сохраняя ввод, базу сравнения и раскрытые задания. */
async function refreshHistory() {
  /** Состояние истории для текущего стиля без изменения базовой версии редактирования. */
  const detail=await api('/api/styles/'+encodeURIComponent(active));
  /** Сохранённая редакция с основаниями, к которым относится открытая форма. */
  const record=currentDetail.revisions.find(
    /** Находит исходное состояние формы. */
    item=>item.revision===baseRevision,
  );
  renderDetails(record,detail);
}

/** Показывает основания, попытки и конфликты без пересоздания полей паспорта. */
function renderDetails(record,detail) {
  /** Сохраняет раскрытые пользователем задания между обновлениями истории. */
  const expanded=new Set(Array.from($('details').querySelectorAll('[data-job][open]'),
    /** Возвращает стабильный ID открытого задания. */
    node=>node.dataset.job,
  ));
  /** Все локальные наблюдения, в том числе не породившие правило. */
  const observations=record.analysis?.observations||[];
  /** Панель evidence для проверки черновика. */
  const observationPanel=observations.length?'<details><summary>Наблюдения анализа ('+observations.length+')</summary>'+observations.map(
    /** Показывает наблюдение независимо от наличия соответствующего правила. */
    item=>'<div class="evidence"><strong>'+escapeHtml(item.id?.startsWith('measurement-')?'Измерено':labelFor(item.status))+'</strong> · '+escapeHtml(item.feature||'наблюдение')+': '+escapeHtml(item.value||item.text)+'<br>Референсы: '+escapeHtml((item.referenceIds||[]).join(', '))+' · метод: '+escapeHtml(item.method||'не указан')+(item.conflictIds?.length?'<br><span class="error">Конфликтует с: '+escapeHtml(item.conflictIds.join(', '))+'</span>':'')+'</div>',
  ).join('')+'</details>':'';
  /** Список неизменяемых заданий из истории стиля. */
  const jobsPanel='<div class="bar"><h3>История заданий</h3><button id="refreshHistory">Обновить историю</button></div>'+(detail.jobs.length?detail.jobs.map(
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
        const parentHtml=parentAsset?'<figure><img alt="Оригинал для правки" width="180" data-asset="/api/executions/'+escapeHtml(attempt.attemptId)+'/assets/'+escapeHtml(parentAsset.filename)+'"><figcaption>Оригинал для правки · '+escapeHtml(parentAsset.mimeType||'')+' · SHA-256 '+escapeHtml(parentAsset.sha256||'')+'</figcaption></figure>':'';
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
          const groupControls=svg&&requiredGroups.length?'<div class="row">'+requiredGroups.filter(function knownGroup(group){return svg.groups.includes(group);}).map(function groupButton(group){return '<button disabled data-svg-group="'+escapeHtml(group)+'">Показать '+escapeHtml(group)+'</button>';}).join('')+'</div>':'';
          /** Просмотр исходного SVG с безопасным внешним img-запросом. */
          const preview=svg?'<div class="row"><figure><img data-svg-preview alt="SVG в целевом размере 64 × 64" width="64" height="64" data-asset="'+assetUrl+'" style="background: repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50% / 16px 16px"><figcaption>64 × 64 · 100%</figcaption></figure><figure><img data-svg-preview alt="SVG при увеличении 400%" width="256" height="256" data-asset="'+assetUrl+'" style="background: repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50% / 16px 16px"><figcaption>256 × 256 · 400%</figcaption></figure></div>': '<img alt="Результат попытки '+escapeHtml(asset.mimeType||'')+'" width="180" data-asset="'+assetUrl+'">';
          /** Ссылка скачивает именно сохранённые байты результата. */
          const download='<a hidden download="'+escapeHtml(asset.filename)+'">Скачать исходный файл</a>';
          /** Сведения о размере и проверенной структуре вектора или растра. */
          const details=svg?'SVG · '+svg.width+'×'+svg.height+' · viewBox '+escapeHtml(svg.viewBox)+' · ID '+svg.ids.length+' · группы '+escapeHtml(svg.groups.join(', ')||'нет')+' · SHA-256 '+escapeHtml(asset.sha256||''):escapeHtml(asset.mimeType||'')+' · '+escapeHtml(String(asset.width||''))+'×'+escapeHtml(String(asset.height||''))+' · SHA-256 '+escapeHtml(asset.sha256||'');
          /** Связь производной версии с родителем и записанной цветовой операцией. */
          const provenance=asset.derivedFrom?'<br>Производная от '+escapeHtml(asset.derivedFrom.filename)+' · SHA-256 исходника '+escapeHtml(asset.derivedFrom.sha256||'')+(asset.editOperation?' · изменён '+escapeHtml(asset.editOperation.elementId)+'.'+escapeHtml(asset.editOperation.attribute)+' на '+escapeHtml(asset.editOperation.color):''):'';
          return '<figure data-svg-editor="'+(svg?escapeHtml(asset.filename):'')+'" data-svg-attempt="'+(svg?escapeHtml(attempt.attemptId):'')+'">'+preview+'<figcaption>'+download+'<details><summary>Формат и контрольная сумма</summary>'+details+provenance+'</details></figcaption>'+groupControls+editControls+'</figure>';
        }).join('')+sourceAssets.filter(function omitParentSource(asset){return !parentAsset||asset.filename!==parentAsset.filename;}).map(function renderSourceAsset(asset){return '<figure><img alt="Исходный ответ провайдера" width="180" data-asset="/api/executions/'+escapeHtml(attempt.attemptId)+'/assets/'+escapeHtml(asset.filename)+'"><figcaption>Исходный ответ · '+escapeHtml(asset.mimeType||'')+' · SHA-256 '+escapeHtml(asset.sha256||'')+'</figcaption></figure>';}).join('');
        /** Текстовые наблюдения анализа или описание результата. */
        const textHtml=attempt.result&&attempt.result.text?'<pre>'+escapeHtml(attempt.result.text)+'</pre>':'';
        /** Действия конкретной попытки с учётом способа исполнения и статуса. */
        const controls=attemptControls(attempt);
        return '<div class="stack" data-status="'+escapeHtml(attempt.status)+'"><p class="hint">'+attemptHint(attempt)+'</p><details class="muted"><summary>Сведения о попытке</summary><p>Попытка '+escapeHtml(attempt.attemptId)+' · '+escapeHtml(attempt.mode)+(attempt.providerResponseId?' · OpenAI '+escapeHtml(attempt.providerResponseId):'')+'</p></details>'+
          (attempt.errorMessage?'<p class="error">'+escapeHtml(attempt.errorMessage)+'</p>':'')+textHtml+assetHtml+controls+'</div>';
      }).join('');
      /** Краткое состояние видно и у свёрнутого задания. */
      const status=attempts.map(
        /** Возвращает читаемое состояние одной попытки. */
        attempt=>'<span class="badge">'+escapeHtml(attemptStatus(attempt.status))+'</span>',
      ).join(' ');
      return '<details class="evidence" data-job="'+escapeHtml(job.id)+'" '+(expanded.has(job.id)?'open':'')+'><summary>'+escapeHtml(job.briefId)+' · ред. '+job.revision+' '+status+'</summary><div class="muted">Задание '+escapeHtml(job.id)+' · '+escapeHtml(new Date(job.createdAt).toLocaleString('ru-RU'))+'</div>'+(attemptsHtml||'<p class="muted">Попыток пока нет.</p>')+'<details><summary>Текст задания</summary><pre>'+escapeHtml(job.content)+'</pre></details></details>';
    },
  ).join(''):'<p class="muted">Здесь появятся задания и файлы исполнителей.</p>');
  /** Список конфликтов с тремя сохранёнными состояниями. */
  const conflictPanel='<h3>Конфликтующие черновики</h3>'+(detail.conflicts.length?detail.conflicts.map(
    /** Показывает базовую, сохранённую и предложенную версии рядом. */
    conflict=>'<div class="conflict"><strong>Конфликт от редакции '+conflict.baseRevision+'</strong><div class="row"><details><summary>База</summary><pre>'+escapeHtml(JSON.stringify(conflict.base,null,2))+'</pre></details><details><summary>Сохранено в первом окне</summary><pre>'+escapeHtml(JSON.stringify(conflict.current,null,2))+'</pre></details><details><summary>Ввод второго окна</summary><pre>'+escapeHtml(JSON.stringify(conflict.proposed,null,2))+'</pre></details></div><button data-conflict="'+conflict.id+'">Открыть предложенную правку</button><button data-resolve="'+conflict.id+'">Сохранить объединённую форму как новую редакцию</button></div>',
  ).join(''):'<p class="muted">Конфликтов нет.</p>');
  $('details').innerHTML='<span class="eyebrow">Шаг 5 из 5 · Результаты</span>'+(detail.conflicts.length?conflictPanel:'')+jobsPanel+observationPanel+
    '<div class="bar separator"><button class="link" data-go="jobPanel">← К заданию</button><button data-go="reviewPanel">К паспорту</button></div>';
  for(const job of $('details').querySelectorAll('[data-job]')) {
    /** Читаем файлы только у открытых заданий и только один раз до обновления истории. */
    function previewJob() {
      if(!job.open)return;
      for(const panel of job.querySelectorAll('[data-status] > figure')) {
        /** Оба масштаба SVG используют один исходник. */
        const image=panel.querySelector('img[data-asset]');
        if(image&&!panel.previewRequest)showLocalAsset(panel,image.dataset.asset);
      }
    }
    job.ontoggle=previewJob;
    previewJob();
  }
  $('refreshHistory').onclick=/** Обновляет все попытки открытого стиля. */ ()=>perform(refreshHistory);
  for(const button of $('details').querySelectorAll('[data-execution]')) {
    /** Передаёт действие явной попытке и блокирует повторный запуск. */
    button.onclick=/** Обрабатывает передачу задания или приём ответа. */ ()=>perform(
      /** Использует ID только из нажатой кнопки. */
      ()=>handleAttempt(button),
    );
  }
  document.querySelectorAll('[data-svg-editor]').forEach(function connectSvgControls(panel) {
    /** Имя исходного векторного файла для всех действий панели. */
    const filename=panel.getAttribute('data-svg-editor');
    /** Идентификатор попытки, которому принадлежит SVG-панель. */
    const attemptId=panel.getAttribute('data-svg-attempt');
    panel.querySelectorAll('[data-svg-group]').forEach(function connectGroupToggle(button) {
      /** Обновляет предпросмотр, не изменяя сохранённый SVG. */
      button.onclick=function showSvgGroup(){
        /** Общий URL выбранного состояния для двух масштабов. */
        const previewUrl='/api/executions/'+encodeURIComponent(attemptId)+'/assets/'+encodeURIComponent(filename)+'?visibleGroup='+encodeURIComponent(button.getAttribute('data-svg-group'));
        showLocalAsset(panel,previewUrl,false);
      };
    });
    /** Кнопка сохранения новой версии SVG после перекраски. */
    const recolorButton=panel.querySelector('[data-svg-recolor]');
    if(recolorButton) recolorButton.onclick=/** Сохраняет правку и обновляет только историю. */ ()=>perform(async function saveSvgRecolor(){
        /** Выбранный элемент и единственный редактируемый атрибут. */
        const selection=panel.querySelector('[data-svg-element]').value.split('|');
        await api('/api/executions/'+encodeURIComponent(attemptId)+'/assets/'+encodeURIComponent(filename)+'/recolor',{method:'POST',body:JSON.stringify({elementId:selection[0],attribute:selection[1],color:panel.querySelector('[data-svg-color]').value})});
        message('Сохранена отдельная SVG-версия; оригинал не изменён.');
        await refreshHistory();
    });
  });
  document.querySelectorAll('[data-conflict]').forEach(
    /** Подключает открытие конфликтующего варианта. */
    button=>button.onclick=
      /** Загружает предложенную форму в редактор. */
      ()=>perform(/** Переходит к предложению после подтверждения. */ ()=>loadConflict(button.dataset.conflict),{replace:true,discard:true}),
  );
  document.querySelectorAll('[data-resolve]').forEach(
    /** Подключает сохранение объединённого варианта. */
    button=>button.onclick=
      /** Создаёт новую редакцию из пользовательского решения. */
      ()=>perform(/** Фиксирует решение пользователя. */ ()=>resolveConflict(button.dataset.resolve),{replace:true}),
  );
}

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

/** Создаёт поля правила и показывает связанные наблюдения анализа. */
function ruleEditor(rule,index,analysis) {
  /** Наблюдения, непосредственно связанные с текущим правилом. */
  const evidence=(analysis?.observations||[]).filter(
    /** Сопоставляет наблюдения по ID правила или названию признака. */
    item=>item.ruleId===rule.id||(!item.ruleId&&item.feature&&rule.text.toLowerCase().includes(item.feature.toLowerCase())),
  );
  return '<div class="rule"><label>Где применять<select data-rule-scope>'+['all','symbol','character','environment','ui'].map(
    /** Создаёт вариант области правила. */
    scope=>'<option value="'+scope+'" '+(rule.scope===scope?'selected':'')+'>'+labelFor(scope)+'</option>',
  ).join('')+'</select></label><label>Правило<textarea data-rule-text placeholder="Например, используйте мягкие тени и скруглённые края">'+escapeHtml(rule.text)+'</textarea></label>'+(evidence.length?'<details class="muted"><summary>Основания правила · '+escapeHtml(labelFor(evidence[0].status))+'</summary>'+evidence.map(
    /** Показывает свидетельство для этого правила. */
    item=>'<div class="evidence"><strong>'+escapeHtml(item.id?.startsWith('measurement-')?'Измерено':labelFor(item.status))+'</strong> · '+escapeHtml(item.feature||'наблюдение')+': '+escapeHtml(item.value||item.text)+'<br>Референсы: '+escapeHtml((item.referenceIds||[]).join(', '))+' · метод: '+escapeHtml(item.method||'не указан')+'</div>',
  ).join('')+'</details>':analysis?'<p class="muted">Основание по данным анализа не установлено.</p>':'')+'<div class="row-title"><details><summary>ID правила</summary><label>Идентификатор<input data-rule-id value="'+escapeHtml(rule.id)+'"></label></details><button class="link remove" data-remove="'+index+'">Удалить правило</button></div></div>';
}

/** Показывает русские подписи полей, сохраняя исходные значения схемы. */
function labelFor(value) {
  return ({symbol:'Символ',character:'Персонаж',environment:'Окружение',ui:'Интерфейс',all:'Все категории',transparent:'Прозрачный',opaque:'Непрозрачный',established:'Повторяется',hypothesis:'Гипотеза',conflict:'Расхождение',measured:'Измерено'})[value]||value;
}

/** Формирует безопасный выпадающий список значений с текущим выбором. */
function briefOptions(values,selected) {
  return values.map(
    /** Экранирует значение пункта и отмечает сохранённый выбор. */
    value=>'<option value="'+escapeHtml(value)+'" '+(value===selected?'selected':'')+'>'+escapeHtml(labelFor(value))+'</option>',
  ).join('');
}

/** Создаёт форму брифа, не показывая скрытые данные дополнительного 3D-профиля. */
function briefEditor(brief) {
  /** Сохранённый профиль изображения и необязательные SVG-поля. */
  const profile=brief.profile;
  return '<div class="evidence brief" data-brief-original="'+escapeHtml(brief.id)+'"><div class="row">'+
    '<label>Категория<select data-brief-category>'+briefOptions(['symbol','character','environment','ui'],brief.category)+'</select></label></div>'+
    '<label>Что нужно создать<textarea data-brief-subject placeholder="Например, иконку компаса с красной стрелкой">'+escapeHtml(brief.subject)+'</textarea></label>'+
    '<div class="row"><label>Формат<select data-brief-format>'+briefOptions(['PNG','WebP','SVG'],profile.format)+'</select></label>'+
    '<label>Ширина, px<input data-brief-width type="number" min="1" step="1" value="'+escapeHtml(profile.width)+'"></label>'+
    '<label>Высота, px<input data-brief-height type="number" min="1" step="1" value="'+escapeHtml(profile.height)+'"></label>'+
    '<label>Фон<select data-brief-background>'+briefOptions(['transparent','opaque'],profile.background)+'</select></label></div>'+
    '<label>Как проверить результат<textarea data-brief-acceptance placeholder="Например, стрелка различима даже при размере 32 × 32 px">'+escapeHtml(brief.acceptance||'')+'</textarea></label>'+
    '<div class="fields" data-svg-fields><label>SVG viewBox<input data-brief-viewbox value="'+escapeHtml(profile.viewBox||'')+'"></label>'+
    '<label>Обязательные SVG-группы через запятую<input data-brief-groups value="'+escapeHtml((profile.requiredGroups||[]).join(', '))+'"></label>'+
    '<label>Начальная SVG-группа<input data-brief-default-group value="'+escapeHtml(profile.defaultVisibleGroup||'')+'"></label></div>'+
    '<details><summary>Исходник и ID брифа</summary><label>ID брифа<input data-brief-id readonly value="'+escapeHtml(brief.id)+'"></label><label><input type="checkbox" data-brief-source-edit '+(brief.sourceEditAllowed?'checked':'')+'> Разрешить передачу зарегистрированного исходника для правки</label></details><button class="link remove" data-remove-brief>Удалить бриф</button></div>';
}

/** Добавляет новый локальный бриф с исходным PNG-профилем. */
function addBrief() {
  /** Контейнер брифов редактируемой формы. */
  const root=$('briefs');
  /** Элемент сообщения об отсутствии брифов, если он ещё виден. */
  const placeholder=root.querySelector('[data-no-briefs]'); if(placeholder)placeholder.remove();
  /** Новый бриф получает устойчивый уникальный ID до первого сохранения. */
  const brief={id:'brief-'+crypto.randomUUID(),category:'symbol',subject:'',profile:{format:'PNG',width:512,height:512,background:'transparent'}};
  root.insertAdjacentHTML('beforeend',briefEditor(brief));
  updateFormat(root.lastElementChild);
  updateActions();
  root.lastElementChild.querySelector('[data-brief-subject]').focus();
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
  const placeholder=root.querySelector('[data-no-rules]'); if(placeholder)placeholder.remove();
  /** Индекс новой строки правила. */
  const index=root.querySelectorAll('.rule').length;
  root.insertAdjacentHTML('beforeend',ruleEditor({id:'R-'+crypto.randomUUID().slice(0,8),scope:'all',text:''},index,null));
  updateActions();
  root.lastElementChild.querySelector('[data-rule-text]').focus();
}

/** Читает редактируемые правила и брифы из обычной либо конфликтной формы. */
function readPassport() {
  /** Копия основы с сохранением полей, которые не редактируются в форме. */
  const passport=structuredClone(basePassport);
  passport.rules=[...document.querySelectorAll('#rules .rule')].map(
    /** Проверяет обязательные поля до отправки на локальный сервер. */
    node=>{
      /** Стабильный идентификатор правила в этой редакции. */
      const id=node.querySelector('[data-rule-id]').value.trim();
      /** Формулировка правила для исполнителя. */
      const text=node.querySelector('[data-rule-text]').value.trim();
      if(!id||!text)throw new Error('Заполните ID и текст каждого правила или удалите пустое правило.');
      return {id,scope:node.querySelector('[data-rule-scope]').value,text};
    },
  );
  passport.briefs=collectBriefs();
  return passport;
}

/** Собирает паспорт из формы и сохраняет с проверкой базовой редакции. */
async function saveEditor() {
  /** Проверенный ввод без локальных данных анализа. */
  const passport=readPassport();
  /** Результат сохранения или детектор конкурентного изменения. */
  const result=await api('/api/styles/'+encodeURIComponent(active),{method:'PUT',body:JSON.stringify({baseRevision,baseVersion,passport,basePassport})});
  if(result.kind==='conflict') { message('Обнаружен конфликт. Введённая правка сохранена как отдельный черновик; выберите сохранённое или объединённое значение ниже.',true); await openStyle(active); showStage('details'); return; }
  await refreshLibrary(); await openStyle(active,result.revision.revision); showStage('reviewPanel'); message('Черновик сохранён.');
}

/** Утверждает открытый черновик и создаёт неизменяемую редакцию. */
async function approve() {
  /** Утверждённая неизменяемая редакция, возвращённая сервером. */
  const result=await api('/api/styles/'+encodeURIComponent(active)+'/approve',{method:'POST',body:JSON.stringify({revision:baseRevision,baseVersion})});
  await refreshLibrary(); await openStyle(active,baseRevision); showStage('reviewPanel'); message('Редакция '+result.revision.revision+' утверждена.');
}

/** Скачивает экспорт и одновременно сохраняет его в выбранном каталоге данных. */
async function downloadExport(format,revision) {
  /** Экспорт, сохранённый сервером в каталоге данных. */
  const result=await api('/api/styles/'+encodeURIComponent(active)+'/export?revision='+revision+'&format='+format);
  downloadText(result.content,format==='json'?'application/json':'text/markdown',result.filename);
}

/** Создаёт задание из утверждённой редакции и выбранного брифа. */
async function createJob(revision,briefId,mode,operation) {
  if(!briefId){message('Добавьте бриф перед созданием задания.',true);return;}
  /** Сохранённый снимок задания с точной редакцией и хэшем. */
  const result=await api('/api/styles/'+encodeURIComponent(active)+'/jobs',{method:'POST',body:JSON.stringify({revision,briefId,mode,operation,sourceId:$('executionSourceId').value,editInstruction:$('executionEditInstruction').value,recipient:$('jobRecipient').value,confirmTransfer:$('confirmTransfer').checked})});
  $('confirmTransfer').checked=false;
  await refreshHistory();
  showStage('details');
  for(const node of $('details').querySelectorAll('[data-job]')) {
    if(node.dataset.job===result.job.id) {
      node.open=true;
      node.scrollIntoView?.({block:'nearest'});
    }
  }
  message('Задание сохранено. Попытка '+result.attempt.attemptId+' · '+attemptStatus(result.attempt.status));
}

/** Возвращает читаемое описание полей правила или брифа для сравнения. */
function describeItem(item) {
  if(!item)return '—';
  if(!item.profile)return labelFor(item.scope)+' · '+item.text;
  /** Технические параметры брифа, включая необязательные поля вектора. */
  const profile=item.profile;
  return [item.subject,labelFor(item.category)+' · '+profile.format+' · '+profile.width+' × '+profile.height+' · '+labelFor(profile.background),
    item.acceptance?'Критерии — '+item.acceptance:'',
    'Правка исходника — '+(item.sourceEditAllowed?'разрешена':'запрещена'),
    profile.viewBox?'viewBox '+profile.viewBox:'',
    profile.requiredGroups?'Группы — '+profile.requiredGroups.join(', '):'',
    profile.defaultVisibleGroup?'Начальная группа — '+profile.defaultVisibleGroup:'',
    item.model3d?JSON.stringify(item.model3d,null,2):'',
  ].filter(Boolean).join('\\n');
}

/** Сравнивает правила и брифы двух сохранённых редакций независимо от порядка их строк. */
function compareRevision() {
  /** Выбранная сохранённая редакция для сравнения. */
  const left=currentDetail.revisions.find(
    /** Берёт сохранённую версию, не затрагивая ввод на экране. */
    item=>item.revision===Number($('compareRevision').value),
  );
  /** Область расположена рядом с выбором редакции. */
  const result=$('comparison');
  result.hidden=!left;
  if(!left)return;
  /** Список пар, составленных по стабильному ID в пределах одного вида записей. */
  let changes='';
  for(const key of ['rules','briefs']) {
    /** Строит отображение записей одного вида по их ID. */
    const index=items=>new Map(items.map(
      /** Возвращает пару идентификатора и содержимого. */
      item=>[item.id,item],
    ));
    /** Записи редакции до изменения. */
    const before=index(left.passport[key]);
    /** Записи текущего сохранённого снимка. */
    const after=index(basePassport[key]);
    for(const id of new Set([...before.keys(),...after.keys()])) {
      /** Прежнее содержимое записи или признак её отсутствия. */
      const oldValue=before.get(id);
      /** Сохранённое содержимое записи на момент открытия формы. */
      const newValue=after.get(id);
      if(JSON.stringify(oldValue)===JSON.stringify(newValue))continue;
      /** Вид изменения относительно выбранной редакции. */
      const kind=!oldValue?'Добавлено':!newValue?'Удалено':'Изменено';
      changes+='<h3>'+kind+' · '+(key==='rules'?'правило ':'бриф ')+escapeHtml(id)+'</h3>'+
        '<div class="row"><pre>Редакция '+left.revision+'\\n'+escapeHtml(describeItem(oldValue))+'</pre>'+
        '<pre>Редакция '+baseRevision+'\\n'+escapeHtml(describeItem(newValue))+'</pre></div>';
    }
  }
  result.innerHTML=changes||'<p class="muted">Правила и брифы совпадают.</p>';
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
  currentDetail=detail;
  baseRevision=current.revision;
  baseVersion=current.version;
  basePassport=structuredClone(current.passport);
  editingConflictId=conflictId;
  renderEditor({...current,passport:conflict.proposed},detail);
  message('Сейчас показана предложенная правка. Измените поля для ручного объединения, затем нажмите «Сохранить объединённую форму как новую редакцию» на шаге «Результаты».');
}

/** Сохраняет выбранный или объединённый вариант новой редакцией. */
async function resolveConflict(conflictId) {
  if(editingConflictId!==conflictId){message('Сначала откройте предложенную правку этого конфликта.',true);return;}
  /** Редакция и счётчик версии, показанные пользователю перед разрешением. */
  const current=currentDetail.revisions[0];
  try {
    /** Форма с сохранёнными скрытыми полями предложенных брифов. */
    const passport=readPassport();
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
  const styleId=$('newStyleId').value.trim()||($('newTitle').value.trim()?'style-'+crypto.randomUUID().slice(0,8):'');
  if(!styleId)throw new Error('Укажите название стиля или ID.');
  /** Созданный паспорт с выбранной категорией. */
  const result=await api('/api/styles',{method:'POST',body:JSON.stringify({styleId,title:$('newTitle').value.trim(),category:$('newCategory').value})});
  await refreshLibrary(); await openStyle(result.revision.styleId);
  $('createPanel').open=false;
  $('newStyleId').value=''; $('newTitle').value='';
}

/** Импортирует выбранный JSON как новый стиль без отправки пути файла. */
async function importPassport() {
  /** Выбранный пользователем локальный файл, доступный браузеру. */
  const file=$('passportFile').files[0];
  if(!file)throw new Error('Выберите JSON-паспорт');
  if(file.size>1024*1024)throw new Error('Размер паспорта не должен превышать 1 МиБ');
  /** Созданная сервером черновая редакция проверенного паспорта. */
  const result=await api('/api/styles/import',{method:'POST',body:await file.text()});
  await refreshLibrary(); await openStyle(result.revision.styleId);
  $('passportFile').value=''; $('importPanel').open=false;
  message('Паспорт импортирован как черновик.');
}

/** Раскрывает нужный раздел библиотеки и сразу переводит фокус в первое поле. */
function showPanel(panel) {
  $('createPanel').open=panel==='createPanel';
  $('importPanel').open=panel==='importPanel';
  $(panel).querySelector('input').focus();
}
$('analysisMode').onchange=/** Получатель нужен только при внешней передаче. */ ()=>{$('recipientField').hidden=$('analysisMode').value!=='http';};
$('welcomeCreate').onclick=/** Открывает создание стиля. */ ()=>showPanel('createPanel');
$('welcomeImport').onclick=/** Показывает выбор готового JSON-паспорта. */ ()=>showPanel('importPanel');
$('importPassport').onclick=/** Проверяет несохранённый ввод до импорта. */ ()=>perform(importPassport,{replace:true,discard:true});
$('createStyle').onclick=/** Проверяет несохранённый ввод до создания. */ ()=>perform(createStyle,{replace:true,discard:true});
$('analyze').onclick=/** Проверяет несохранённый ввод до анализа. */ ()=>perform(runAnalysis,{replace:true,discard:true});
$('saveOpenAiKey').onclick=/** Сохраняет ключ. */ ()=>perform(saveOpenAiKey);
$('deleteOpenAiKey').onclick=/** Удаляет ключ после подтверждения. */ ()=>perform(deleteOpenAiKey);
$('allowEnvironmentKey').onclick=/** Запрашивает согласие на ключ из окружения. */ ()=>perform(allowEnvironmentKey);
refreshLibrary().catch(
  /** Показывает ошибку начальной загрузки библиотеки. */
  error=>message(error.message,true),
);
refreshCredentialStatus().catch(
  /** Показывает ошибку недоступности настроек учётных данных. */
  error=>message(error.message,true),
);
${referenceStudyScript}
${editorSteps}
</script>
</body>
</html>`;
