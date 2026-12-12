/** Общий загрузчик закрытых результатов редактора и слепого исследования. */
export const assetPreviewScript: string = `
/**
 * Браузер не передаёт заголовок сессии из обычного img или ссылки.
 * Получает байты один раз через same-origin fetch, оставляя токен вне URL.
 * Данные изображения открываются в изолированном контексте data URL.
 * @param panel Карточка одного исходника с одним или несколькими масштабами.
 * @param path Путь к оригиналу или состоянию одной из групп SVG.
 * @param original Только исходные байты допускаются в ссылке для скачивания.
 */
async function showLocalAsset(panel,path,original=true) {
  /** Более позднее переключение группы имеет приоритет над медленным ответом. */
  const requestId=Symbol();
  panel.previewRequest=requestId;
  try {
    /** Не следуем перенаправлениям и передаём токен только локальному серверу. */
    const response=await fetch(path,{mode:'same-origin',redirect:'error',headers:{'x-ebb-token':token}});
    /** Разрешены только графические форматы результата. */
    const type=response.headers.get('content-type');
    if(!response.ok||!['image/png','image/webp','image/jpeg','image/svg+xml'].includes(type))throw new Error('Файл недоступен');
    /** Явный MIME сохраняет тип при открытии и скачивании. */
    const file=new Blob([await response.arrayBuffer()],{type});
    /** Одна ссылка для обоих масштабов без долговременного хранения Blob в браузере. */
    const url=await new Promise(/** Читает файл в памяти страницы. */ (resolve,reject)=>{
      /** Одноразовый преобразователь проверенных байтов. */
      const reader=new FileReader();
      reader.onload=/** Передаёт безопасный адрес изображения. */ ()=>resolve(reader.result);
      reader.onerror=/** Оставляет ссылку на недоступный файл выключенной. */ ()=>reject(reader.error);
      reader.readAsDataURL(file);
    });
    if(!panel.isConnected||panel.previewRequest!==requestId)return;
    for(const image of panel.querySelectorAll('img'))image.src=url;
    /** Переключение групп меняет только видимый SVG. */
    const link=panel.querySelector('a[download]');
    if(original&&link){link.href=url;link.hidden=false;}
    for(const button of panel.querySelectorAll('[data-svg-group]'))button.disabled=false;
    panel.querySelector('[data-preview-error]')?.remove();
  } catch {
    if(!panel.isConnected||panel.previewRequest!==requestId||panel.querySelector('[data-preview-error]'))return;
    /** Не показываем системные пути, внутренние коды или служебный токен. */
    const hint=document.createElement('p');
    hint.dataset.previewError='';
    hint.className='error';
    hint.setAttribute('role','alert');
    hint.textContent='Не удалось открыть изображение. Обновите страницу и проверьте наличие файла.';
    panel.append(hint);
  }
}
`;
