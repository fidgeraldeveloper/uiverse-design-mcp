'use strict';
const mode = document.documentElement.dataset.variant;
const stages = ['Сведение', 'Мастеринг', 'Готово'];
const icons = {
  logo: '<path d="M2 10v4m4-8v12M10 3v18m4-14v10m4-12v14m4-10v6" stroke-width="2.7"/>',
  library: '<path d="M4 5v14M9 5v14m5-13 5 13"/>',
  archive: '<path d="M4 9v11h16V9M3 4h18v5H3zM10 13h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  prev: '<path fill="currentColor" d="M6 5v14m13-14L9 12l10 7z"/>',
  next: '<path fill="currentColor" d="M18 5v14M5 5l10 7-10 7z"/>',
  sound: '<path d="M3 9h4l5-4v14l-5-4H3zM16 9a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12"/>',
  mute: '<path d="M3 9h4l5-4v14l-5-4H3zM16 10l5 5m0-5-5 5"/>',
  play: '<path d="M6 4v16l13-8z" fill="currentColor"/>',
  pause: '<path d="M8 5v14m8-14v14" stroke-width="4"/>',
  edit: '<path d="m15 6 3-3 3 3-3 3M15 6l3 3L7 20l-4 1 1-4z"/>',
  live: '<path d="M4 10v4M9 4v16m5-13v10m5-8v6" stroke-width="2.5"/>',
  search: '<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>'
};
function icon(key) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${icons[key]}</svg>`;
}
const primer = classes => mode === 'primer' ? classes : '';
const buttonClass = primer('btn');
const filterClass = primer('btn BtnGroup-item');
const primaryClass = primer('btn btn-primary');
const fieldClass = primer('form-control');
const transport = (id, label) => `<button type="button" class="listen ${buttonClass}" id="${id}" aria-label="${label}">${icon(id)}</button>`;

// Static markup. Track titles, artists and filenames only enter the DOM through textContent or value.
document.body.insertAdjacentHTML('beforeend', `
<header class="studio-head">
  <div class="wrap top">
    <strong class="wordmark">${icon('logo')}Амплитуда</strong>
    <nav aria-label="Разделы фонотеки">
      <button id="library" aria-current="page">${icon('library')}Фонотека</button>
      <button id="archive">${icon('archive')}Архив</button>
    </nav>
    <div class="identity"><span class="avatar" aria-hidden="true">В</span><span>Студия Вектор</span></div>
  </div>
</header>
<main class="wrap">
  <div class="heading">
    <h1><span id="heading">Треки</span> <span id="count"></span></h1>
    <button class="add ${primaryClass}" id="add" disabled>
      <span class="add-label">Добавить трек</span><span class="add-icon">${icon('plus')}</span>
    </button>
  </div>
  <div id="notice" role="status" hidden></div>
  <section class="deck ${primer('border rounded-2')}" aria-label="Плеер" hidden>
    <img id="art" alt="">
    <div class="record"><h2 id="title"></h2><p id="artist"></p></div>
    <div class="transport">
      ${transport('prev', 'Предыдущий трек')}
      <button type="button" id="play" class="listen ${buttonClass}" aria-label="Воспроизвести" aria-pressed="false">
        <span aria-hidden="true" class="play-icon"></span><span aria-hidden="true" class="pause-icon"></span>
      </button>
      ${transport('next', 'Следующий трек')}
    </div>
    <div class="volume">
      <button id="sound" aria-label="Отключить звук">${icon('sound')}</button>
      <input id="volume" type="range" min="0" max="1" step="0.05" value="0.65" aria-label="Громкость">
    </div>
    <div class="seek">
      <canvas id="wave" aria-hidden="true"></canvas>
      <input type="range" id="seek" min="0" max="1" step="0.1" value="0" aria-label="Позиция в записи">
      <span id="cursor"></span>
      <div class="clock"><span id="elapsed">0:00</span><span id="duration"></span></div>
    </div>
  </section>
  <div class="toolbar">
    <div role="group" aria-label="Этап" class="stages ${primer('BtnGroup')}">
      ${['Все','Сведение','Мастеринг','Готовые'].map((name,i) => `<button class="${filterClass}" aria-pressed="${!i}">${name}</button>`).join('')}
    </div>
    <label class="find">${icon('search')}<input class="${fieldClass}" type="search" id="query" placeholder="Трек или артист" aria-label="Поиск по треку или артисту"></label>
  </div>
  <p id="results" role="status" class="sr"></p>
  <div class="table-wrap ${primer('border rounded-2')}">
    <table aria-label="Треки">
      <thead><tr><th scope="col">Трек</th><th scope="col">Артист</th><th scope="col">Этап</th><th scope="col">Темп, BPM</th><th scope="col">Время</th><th scope="col"><span class="sr">Действия</span></th></tr></thead>
      <tbody id="tracks"></tbody>
    </table>
    <div id="empty" hidden><p></p><button class="${buttonClass}" id="clear">Сбросить фильтры</button></div>
  </div>
</main>
<dialog id="editor" aria-labelledby="modal-heading">
  <form id="form" novalidate>
    <div class="form-heading">
      <h2 id="modal-heading">Добавить трек</h2>
      <button type="button" id="close" aria-label="Закрыть">${icon('close')}</button>
    </div>
    <label>Название<input class="${fieldClass}" type="text" id="name" required maxlength="100" autofocus></label>
    <label>Артист<input class="${fieldClass}" type="text" id="performer" required maxlength="80"></label>
    <div class="pair">
      <label>Этап<select id="stage" class="${primer('form-select')}">${stages.map((s,i)=>`<option value="${i}">${s}</option>`).join('')}</select></label>
      <label>Темп, BPM<input class="${fieldClass}" type="number" id="tempo" value="100" min="30" max="240" required></label>
    </div>
    <label id="file-label"><span id="file-title">Аудиофайл</span>
      <span class="file-line"><span class="pick ${buttonClass}">Выбрать файл</span><span id="file-name">Файл не выбран</span>
        <input type="file" id="file" accept="audio/*" aria-labelledby="file-title" aria-describedby="hint">
      </span>
      <small id="hint">До 12 МБ и 5 минут. Без файла создадим короткую мелодию по темпу. Данные останутся в этом браузере.</small>
    </label>
    <p id="error" role="alert" hidden></p>
    <div class="actions">
      <button type="button" id="move" class="${buttonClass}"></button>
      <button type="button" id="cancel" class="${buttonClass}">Отмена</button>
      <button id="save" class="${primaryClass}">Сохранить</button>
    </div>
  </form>
</dialog>`);
