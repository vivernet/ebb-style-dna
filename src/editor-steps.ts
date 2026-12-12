/** Встроенная навигация редактора. Все поля остаются в DOM при переключении шага. */
export const editorSteps: string = `
/** Переключает раздел без сохранения, подтверждения или смены текущей редакции. */
function showStage(id,focus=true) {
  for(const panel of document.querySelectorAll('[data-stage]'))panel.hidden=panel.id!==id;
  for(const button of document.querySelectorAll('.steps button')) {
    if(button.dataset.go===id)button.setAttribute('aria-current','step');
    else button.removeAttribute('aria-current');
  }
  if(id==='reviewPanel')renderRecap();
  if(focus) {
    /** После замены форма может быть временно заблокирована до завершения запроса. */
    const target=$(id);
    target.tabIndex=-1;
    target.focus({preventScroll:true});
    document.querySelector('.passport-head').scrollIntoView?.({block:'start'});
  }
}

/** Показывает фактический ввод, даже если его пока нельзя сохранить. */
function renderRecap() {
  /** Короткие строки вместо технических ID. */
  const rules=Array.from($('rules').querySelectorAll('.rule'),
    /** Область применения и текст одного правила. */
    node=>labelFor(node.querySelector('[data-rule-scope]').value)+' · '+(node.querySelector('[data-rule-text]').value.trim()||'Заполните текст правила'),
  );
  /** Список объектов с выбранным профилем. */
  const briefs=Array.from($('briefs').querySelectorAll('.brief'),
    /** Собирает поля одного брифа без валидации ещё не заполненной формы. */
    node=>{
      /** Читает поле из этой карточки. */
      const value=key=>node.querySelector('[data-brief-'+key+']').value.trim();
      return (value('subject')||'Укажите объект')+' · '+labelFor(value('category'))+' · '+value('format')+' · '+value('width')+' × '+value('height')+' · '+labelFor(value('background'))+(value('acceptance')?' — '+value('acceptance'):'');
    },
  );
  /** Выводит пользовательский текст только после экранирования. */
  function group(title,lines,empty,stage) {
    return '<div class="recap-line"><div><strong>'+title+' · '+lines.length+'</strong>'+
      (lines.length?lines.map(/** Выводит отдельную строку. */ line=>'<p>'+escapeHtml(line)+'</p>').join(''):'<p class="muted">'+empty+'</p>')+
      '</div><button data-go="'+stage+'">Изменить</button></div>';
  }
  $('recap').innerHTML=group('Правила',rules,'Без правил исполнитель получит только описание объекта.','rulesPanel')+
    group('Брифы',briefs,'Для задания понадобится хотя бы один бриф.','briefPanel');
}

/** Обрабатывает и динамические переходы из сводки и истории. */
function navigateStage(event) {
  /** Кнопка может содержать номер шага. */
  const link=event.target.closest('button[data-go]');
  if(link&&active&&!busy){hideNotice();showStage(link.dataset.go);}
}
$('workspace').addEventListener('click',navigateStage);

/** Возвращает стартовый экран и очищает только введённые в редакторе поля после согласия. */
function returnHome() {
  if(busy||changed()&&!window.confirm('Вернуться на главную и потерять несохранённые изменения?'))return;
  active=null;
  editingConflictId=null;
  $('editor').replaceChildren();
  $('details').replaceChildren();
  $('editor').classList.add('hide');
  $('details').classList.add('hide');
  $('homeButton').hidden=true;
  $('welcome').classList.remove('hide');
  markSelection();
  $('welcomeStudy').focus();
  $('welcome').scrollIntoView?.({block:'start'});
}
$('homeButton').onclick=returnHome;

/** Подсказывает, что делать с текущей попыткой, включая отсутствие внешнего исполнителя. */
function attemptHint(attempt) {
  if(attempt.status==='succeeded')return 'Результат сохранён. Проверьте его по брифу и правилам паспорта.';
  if(attempt.status==='failed'||attempt.status==='cancelled')return 'Для новой попытки вернитесь к шагу «Задание».';
  if(attempt.mode==='agent')return attempt.status==='queued'?
    'Скачайте задание и передайте файл исполнителю. Когда он приступит к работе, отметьте начало.':
    'Выберите JSON с ответом исполнителя и нажмите «Загрузить ответ».';
  if(attempt.status==='needs-reconciliation')return attempt.providerResponseId?
    'Сверьте ответ OpenAI без повторной генерации.':'Сохранённого номера ответа нет. Проверьте статус у провайдера перед повторной отправкой.';
  return 'Дождитесь ответа и обновите историю. Повторно создавать задание не нужно.';
}
`;
