/** Диалог разбора скриншотов. Встроен в страницу редактора и работает без внешних ресурсов. */
export const referenceStudyDialog: string = `
<dialog id="studyDialog" aria-labelledby="studyTitle">
  <div class="bar">
    <div><span class="eyebrow" id="studyStep"></span><h2 id="studyTitle">Референсы стиля</h2></div>
    <button id="closeStudy" aria-label="Закрыть разбор">Закрыть</button>
  </div>
  <div aria-hidden="true" class="study-path"></div>
  <div role="alert" id="studyError" hidden></div>
  <form id="studyForm" class="stack">
    <div class="stack" id="studySources">
      <p>Добавьте скриншоты одной категории и подпишите каждый предмет. Два разных предмета помогут отличить повторяющийся приём от детали одного объекта.</p>
      <label id="dropZone">Выберите файлы или перетащите их сюда
        <input id="studyFiles" type="file" accept="image/png,image/jpeg,image/webp" multiple>
        <span class="muted">До 6 PNG, JPEG или WebP без анимации. До 8 МиБ и 24 млн пикселей на кадр, 20 МиБ на набор.</span>
      </label>
      <div id="studyPreviews" class="image-grid" hidden></div>
      <div class="row">
        <label>Категория<select id="studyCategory"><option value="symbol">Символ</option><option value="character">Персонаж</option><option value="environment">Окружение</option><option value="ui">Интерфейс</option></select></label>
        <label>Источник<input id="studyOrigin" required placeholder="Название игры или автор"></label>
      </div>
      <label>Условия использования<input id="studyTerms" required placeholder="Например, свои работы для локального анализа"></label>
      <label><input id="studyConsent" type="checkbox" required>Я имею право анализировать эти изображения локально</label>
      <p class="muted">Разбор проходит на вашем компьютере без ключа OpenAI. Файлы и их имена не сохраняются. В библиотеку попадут только черновик и отдельная запись об источниках и измерениях.</p>
    </div>
    <div class="stack" id="studyResults" hidden>
      <p>Сравните общие цвета и тон. Шкала от 0 до 100 показывает, насколько кадр светлый, насыщенный и контрастный. Фон тоже влияет на измерения.</p>
      <div id="studyMetrics" class="image-grid"></div>
      <details class="evidence">
        <summary>Как читать измерения</summary>
        <p>Цвета сгруппированы по близким оттенкам. Доля показывает, какую часть видимых пикселей занимает группа. Яркость и насыщенность усреднены по кадру. Контраст показывает разницу между светлыми и тёмными областями без крайних 10% с каждой стороны.</p>
      </details>
      <h3>Какие правила взять в паспорт</h3>
      <p class="muted">Отметьте подходящие приёмы. Сходство на разных предметах отмечено как повторение. Вывод по одному предмету остаётся гипотезой.</p>
      <div id="studySuggestions" class="fields"></div>
      <label>Ваши наблюдения · по одному правилу на строку
        <textarea id="studyRules" rows="3" placeholder="Например, скруглите углы силуэта.&#10;Добавьте узкий блик вдоль верхнего края."></textarea>
      </label>
      <p class="muted">Сравните силуэт, направление света, материалы и композицию. Опишите, как применить приём к новому объекту, без названий игр и персонажей.</p>
      <h3 class="separator">Собственный паспорт</h3>
      <div class="row">
        <label>Название стиля<input id="studyName" required disabled placeholder="Лесные знаки"></label>
        <label>ID для экспорта · можно изменить<input id="studyId" required disabled maxlength="120" pattern="[A-Za-z0-9_\\-]+" title="Латинские буквы, цифры, дефис или подчёркивание" placeholder="forest-icons"></label>
      </div>
      <label>Новый объект для брифа<input id="studyTarget" required disabled placeholder="Например, компас со стрелкой в форме листа"></label>
      <p class="muted">Выберите объект, которого нет на скриншотах. Правила и размеры можно изменить в черновике перед утверждением.</p>
    </div>
    <div class="bar">
      <button id="studyBack" type="button" hidden>← К изображениям</button>
      <button id="studyNext" type="submit" class="primary">Сравнить изображения</button>
      <span class="muted" role="status" id="studyProgress"></span>
    </div>
  </form>
</dialog>`;

/** Локальные действия диалога. Используют общие функции страницы для HTTP, сообщений и обновления библиотеки. */
export const referenceStudyScript: string = String.raw`
/** Оригиналы находятся в памяти вкладки только на время работы с набором. */
let pictures=[];
/** Снимок ввода, по которому пользователь просматривает предложения. */
let previewRequest=null;

/** Учитывает незавершённый ввод в диалоге при выходе со страницы. */
function studyInProgress() {
  return $('studyDialog').open && Boolean(pictures.length||$('studyOrigin').value||$('studyTerms').value||$('studyRules').value);
}

/** Показывает ошибку внутри модального окна, не перекрывая её фоном страницы. */
function studyError(text) {
  $('studyError').textContent=text;
  $('studyError').hidden=!text;
  if(text)$('studyError').scrollIntoView?.({block:'nearest'});
}

/** Переключает шаг и исключает скрытые обязательные поля из проверки браузера. */
function studyPage(results) {
  $('studyStep').textContent=results?'Шаг 2 из 2 · Правила стиля':'Шаг 1 из 2 · Изображения';
  $('studyTitle').textContent=results?'Сравнение референсов':'Референсы стиля';
  $('studySources').hidden=results;
  $('studyResults').hidden=$('studyBack').hidden=!results;
  for(const field of $('studyResults').querySelectorAll('[required]'))field.disabled=!results;
  if(results&&!$('studyId').value)$('studyId').value='style-'+crypto.randomUUID().slice(0,8);
  $('studyNext').textContent=results?'Создать черновик':'Сравнить изображения';
  $('studyDialog').scrollTop=0;
  studyError('');
}

/** Открывает сценарий с главной страницы или из библиотеки. */
function startStudy() {
  if(busy)return;
  studyPage(false);
  $('studyDialog').showModal();
  $('studyFiles').focus();
}

/** Освобождает адреса превью и очищает форму после успешного создания или отмены. */
function resetStudy() {
  for(const picture of pictures)URL.revokeObjectURL(picture.url);
  pictures=[];
  previewRequest=null;
  $('studyForm').reset();
  for(const id of ['studyPreviews','studyMetrics','studySuggestions'])$(id).replaceChildren();
  $('studyPreviews').hidden=true;
  $('studyDialog').close();
}

/** Подтверждает отказ от ещё не записанного набора изображений. */
function cancelStudy() {
  if(!busy && (!studyInProgress()||window.confirm('Закрыть разбор? Выбранные изображения и введённые заметки будут сброшены.')))resetStudy();
}

/** Обновляет список кадров с полями предметов, сохраняя ввод в оставшихся строках. */
function displayPictures() {
  $('studyPreviews').hidden=!pictures.length;
  $('studyPreviews').innerHTML=pictures.map(
    /** Каждое описание относится к одному исходному файлу, имя файла не используется. */
    (picture,index)=>'<div class="picture"><img src="'+escapeHtml(picture.url)+'" alt="Референс '+(index+1)+'">'+
      '<label>Что на кадре '+(index+1)+'<input data-subject required placeholder="Например, походный фонарь" value="'+escapeHtml(picture.subject)+'"></label>'+
      '<button class="link remove" type="button" data-remove-picture="'+index+'">Убрать</button></div>',
  ).join('');
  for(const [index,node] of $('studyPreviews').querySelectorAll('.picture').entries()) {
    /** Синхронизирует описание перед добавлением и удалением соседних картинок. */
    node.querySelector('input').oninput=function describeSubject(event) { pictures[index].subject=event.target.value; };
    /** При любом изменении набора подтверждение потребуется снова. */
    node.querySelector('button').onclick=function removePicture() {
      URL.revokeObjectURL(pictures[index].url);
      pictures.splice(index,1);
      displayPictures();
    };
  }
  $('studyConsent').checked=false;
  studyError('');
}

/** Отклоняет неподходящее дополнение целиком до выделения памяти для чтения. */
function addPictures(files) {
  /** Копии ссылок на файлы сохраняются независимо от поля выбора. */
  const added=Array.from(files);
  if(!added.length)return;
  /** Текущие и новые файлы для проверки общего ограничения. */
  const all=pictures.map(/** Берёт ранее выбранный файл. */ item=>item.file).concat(added);
  if(all.length>6)return studyError('Можно сравнить до 6 изображений за один раз.');
  /** Общий размер выбранных оригиналов до преобразования в base64. */
  let bytes=0;
  for(const file of all) {
    if(!['image/png','image/jpeg','image/webp'].includes(file.type))return studyError('Выберите PNG, JPEG или WebP.');
    if(!file.size||file.size>8*1024*1024)return studyError('Нужны непустые изображения до 8 МиБ каждое.');
    bytes+=file.size;
  }
  if(bytes>20*1024*1024)return studyError('Общий размер изображений превышает 20 МиБ.');
  for(const file of added)pictures.push({file,url:URL.createObjectURL(file),subject:''});
  displayPictures();
}

/** Читает изображение только после согласия, исключая путь и имя из локального запроса. */
function pictureBytes(file) {
  return new Promise(
    /** Обрабатывает отказ браузера при чтении локального файла. */
    (resolve,reject)=>{
      /** Одноразовый читатель исходного изображения. */
      const reader=new FileReader();
      reader.onload=/** Убирает заголовок data URL. */ ()=>resolve(reader.result.split(',')[1]);
      reader.onerror=/** Не выводит путь из сообщения браузера. */ ()=>reject(new Error('Не удалось прочитать изображение. Выберите его заново.'));
      reader.readAsDataURL(file);
    },
  );
}

/** Показывает палитру и измерения конкретного скриншота без исходного имени. */
function showMetrics(image,index) {
  /** Карточка исходного изображения и описания, которое ввёл пользователь. */
  const picture=pictures[index];
  /** Цвет представлен и образцом, и доступным для копирования кодом. */
  const colors=image.colors.map(
    /** Печатает только проверенные числовые цвета и доли. */
    color=>'<span><i style="background:'+escapeHtml(color.hex)+'"></i>'+escapeHtml(color.hex)+'<small>'+color.percentage+'%</small></span>',
  ).join('');
  /** Полоса каждого признака имеет одинаковый диапазон от 0 до 100. */
  const scales=[['Яркость',image.brightness],['Насыщенность',image.saturation],['Контраст',image.contrast]].map(
    /** Дополняет шкалу численным значением. */
    ([name,value])=>'<div class="metric">'+name+'<meter aria-label="'+name+'" value="'+value+'" max="100"></meter><span>'+value+'</span></div>',
  ).join('');
  return '<div class="picture"><img src="'+escapeHtml(picture.url)+'" alt=""><strong>'+escapeHtml(picture.subject)+'</strong><span class="muted"> · '+image.width+' × '+image.height+'</span><div class="colors">'+colors+'</div>'+scales+'</div>';
}

/** Разделяет выбираемые правила и различия, по которым решение принимает сам автор. */
function showSuggestion(item) {
  /** Расходящиеся наблюдения служат подсказками и не переносятся автоматически. */
  const conflict=item.status==='conflict';
  /** Метка достаточности наблюдений рядом с названием признака. */
  const heading='<strong>'+escapeHtml(item.feature)+'</strong> <span class="badge" '+(item.status==='established'?'':'data-changed')+'>'+escapeHtml(labelFor(item.status))+'</span>';
  /** Формулировка из ответа сервера, экранированная перед выводом. */
  const text='<span>'+escapeHtml(item.text)+'</span>';
  return conflict?'<div class="suggestion">'+heading+text+'</div>':
    '<label class="suggestion"><input type="checkbox" data-choice value="'+escapeHtml(item.id)+'">'+heading+text+'</label>';
}

/** Отправляет подтверждённый набор локальному серверу, не создавая запись стиля. */
async function comparePictures() {
  if(!pictures.length)throw new Error('Сначала выберите изображения.');
  if(!$('studyConsent').checked)throw new Error('Подтвердите право локального анализа.');
  /** Одно описание и байты на каждый источник без имени и локального пути. */
  const references=[];
  for(const [index,field] of $('studyPreviews').querySelectorAll('[data-subject]').entries()) {
    pictures[index].subject=field.value.trim();
    references.push({subject:pictures[index].subject,dataBase64:await pictureBytes(pictures[index].file)});
  }
  /** Снимок сохраняется в памяти до возврата на первый шаг или выхода из диалога. */
  const input={category:$('studyCategory').value,origin:$('studyOrigin').value,usageTerms:$('studyTerms').value,consent:true,references};
  /** Проверенные показатели и список предложений не содержат исходных байтов. */
  const {preview}=await api('/api/reference-study',{method:'POST',body:JSON.stringify(input)});
  previewRequest=input;
  $('studyMetrics').innerHTML=preview.images.map(showMetrics).join('');
  $('studySuggestions').innerHTML=preview.suggestions.map(showSuggestion).join('');
  studyPage(true);
}

/** Создаёт обычный редактируемый черновик по выбранным предложениям и авторским строкам. */
async function createStudyDraft() {
  /** ID правил привязаны к неизменившемуся набору, сервер проверяет их повторно. */
  const selectedRuleIds=Array.from($('studySuggestions').querySelectorAll('[data-choice]:checked'),
    /** Извлекает только отмеченные элементы. */
    item=>item.value,
  );
  /** Каждая непустая строка становится независимым авторским правилом. */
  const customRules=$('studyRules').value.split(/\r?\n/u).map(/** Очищает отступы. */ line=>line.trim()).filter(Boolean);
  if(!selectedRuleIds.length&&!customRules.length&&!window.confirm('Правила пока не выбраны. Создать черновик только с брифом и добавить правила позже?'))return;
  /** Формулировки предложений сервер пересчитывает по оригиналам. */
  const input={...previewRequest,selectedRuleIds,customRules,styleId:$('studyId').value,title:$('studyName').value,subject:$('studyTarget').value};
  /** Атомарно созданный стиль после проверки всего набора. */
  const {revision}=await api('/api/reference-study/create',{method:'POST',body:JSON.stringify(input)});
  resetStudy();
  await refreshLibrary();
  await openStyle(revision.styleId);
  message('Черновик создан. Проверьте правила и бриф перед утверждением.');
}

/** Выбирает операцию шага и сообщает о ходе локальных измерений. */
async function processStudy() {
  studyError('');
  $('studyProgress').textContent=previewRequest?'Создаём черновик…':'Измеряем цвета и тон…';
  try {
    if(previewRequest)await createStudyDraft();
    else await comparePictures();
  } finally {
    $('studyProgress').textContent='';
  }
}
/** Запрашивает подтверждение сброса правок только перед заменой паспорта. */
$('studyForm').onsubmit=function submitStudy(event) {
  event.preventDefault();
  perform(processStudy,{replace:true,discard:Boolean(previewRequest)});
};
$('welcomeStudy').onclick=$('libraryStudy').onclick=startStudy;
$('closeStudy').onclick=cancelStudy;
/** При Escape учитывает незавершённый ввод и текущий запрос. */
$('studyDialog').oncancel=function escapeStudy(event) { event.preventDefault(); cancelStudy(); };
/** Добавляет выбранные файлы и разрешает повторный выбор после удаления. */
$('studyFiles').onchange=function selectPictures(event) {
  addPictures(event.target.files);
  event.target.value='';
};
/** Разрешает перетаскивание в область выбора. */
$('dropZone').ondragover=function allowPictures(event) { event.preventDefault(); };
/** Принимает файлы без перехода браузера к изображению. */
$('dropZone').ondrop=function dropPictures(event) { event.preventDefault(); addPictures(event.dataTransfer.files); };
/** Сбрасывает выводы перед изменением набора, сохраняя собственный текст. */
$('studyBack').onclick=function reviseSelection() {
  previewRequest=null;
  $('studyMetrics').replaceChildren();
  $('studySuggestions').replaceChildren();
  studyPage(false);
};
`;
