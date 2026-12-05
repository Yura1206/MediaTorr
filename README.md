# <img src="assets/icon.png" width="28" height="28" alt="MediaTorr" /> MediaTorr

[![Версия](https://img.shields.io/badge/Версия-v1.3.0-blue.svg)](https://github.com/Yura1206/MediaTorr/releases)
[![Платформа](https://img.shields.io/badge/Платформа-Windows%2010%20%7C%2011%20(64--bit)-0078D6.svg)](https://github.com/Yura1206/MediaTorr/releases)
[![VirusTotal](https://img.shields.io/badge/VirusTotal-0%2F61%20угроз-brightgreen.svg)](https://www.virustotal.com/gui/file/3f467320aa2641dd3c55ca9963a33c01a703c42216af7cb90142c36d1a7f574b)
[![Лицензия](https://img.shields.io/badge/Лицензия-MIT-yellow.svg)](LICENSE)

**MediaTorr** — настольное приложение для поиска видео — фильмов, сериалов и шоу — по RuTracker, RuTor, NNM-Club, MegaPeer и TorrentKino. Оно объединяет результаты, постеры и рейтинги в одном интерфейсе и поддерживает онлайн-просмотр видео через TorrServer.

## Скачать

| Вариант | Описание | Скачать |
| :--- | :--- | :--- |
| ⚡ **Portable** | Один файл `.exe`, установка не нужна. | [MediaTorr.exe](https://github.com/Yura1206/MediaTorr/releases/latest/download/MediaTorr.exe) |
| 📦 **Распакованная версия** | ZIP-архив с готовой папкой приложения. | [MediaTorr.zip](https://github.com/Yura1206/MediaTorr/releases/latest/download/MediaTorr.zip) |

Все версии доступны на [странице релизов](https://github.com/Yura1206/MediaTorr/releases).

## Проверка VirusTotal

Отчёт относится к portable-файлу MediaTorr.exe v1.3.0 (SHA-256: `3F467320AA2641DD3C55CA9963A33C01A703C42216AF7CB90142C36D1A7F574B`): 0 из 61 антивирусного движка отметили файл как вредоносный. [Открыть отчёт VirusTotal](https://www.virustotal.com/gui/file/3f467320aa2641dd3c55ca9963a33c01a703c42216af7cb90142c36d1a7f574b).

> При первом запуске Windows может показать предупреждение SmartScreen, поскольку приложение не подписано коммерческим сертификатом. Нажмите **Подробнее → Выполнить в любом случае**.

## Скриншоты

Нажмите на изображение, чтобы открыть оригинал в полном разрешении.

### 1. Стартовый экран поиска

Пустая стартовая страница, строка поиска, переключатель точного поиска и состояние доступности трекеров.

[![Стартовый экран MediaTorr](assets/screenshots/01_main_search.jpg)](https://raw.githubusercontent.com/Yura1206/MediaTorr/main/assets/screenshots/01_main_search.jpg)

### 2. Подсказка при исправлении названия

Предложение исправленного варианта запроса с выбором, какой текст искать.

[![Подсказка исправления запроса](assets/screenshots/03_did_you_mean_autocorrect.jpg)](https://raw.githubusercontent.com/Yura1206/MediaTorr/main/assets/screenshots/03_did_you_mean_autocorrect.jpg)

### 3. Голосовой ввод

Окно распознавания голосового запроса.

[![Голосовой ввод](assets/screenshots/02_voice_search.jpg)](https://raw.githubusercontent.com/Yura1206/MediaTorr/main/assets/screenshots/02_voice_search.jpg)

### 4. Поиск раздач

Индикатор процесса поиска и возможность отменить запрос.

[![Поиск раздач](assets/screenshots/09_search_progress.jpg)](https://raw.githubusercontent.com/Yura1206/MediaTorr/main/assets/screenshots/09_search_progress.jpg)

### 5. Результаты в табличном списке

Список раздач с качеством, диапазоном, сидами, размером, датой и источником.

[![Результаты поиска списком](assets/screenshots/07_results_list_hover_details.jpg)](https://raw.githubusercontent.com/Yura1206/MediaTorr/main/assets/screenshots/07_results_list_hover_details.jpg)

### 6. Сетка постеров и диапазоны видео

Карточки раздач с разрешением и пометками SDR, HDR и Dolby Vision.

[![Сетка постеров с диапазонами видео](assets/screenshots/04_results_grid_posters.jpg)](https://raw.githubusercontent.com/Yura1206/MediaTorr/main/assets/screenshots/04_results_grid_posters.jpg)

### 7. Выбор серии

Список видеофайлов раздачи сериала перед запуском просмотра.

[![Выбор серии сериала](assets/screenshots/10_series_episode_selection.jpg)](https://raw.githubusercontent.com/Yura1206/MediaTorr/main/assets/screenshots/10_series_episode_selection.jpg)

### 8. Выбор плеера для серии

Окно выбора плеера показывает выбранную серию и параметры раздачи.

[![Выбор плеера и выбранная серия](assets/screenshots/05_player_selection_streaming.jpg)](https://raw.githubusercontent.com/Yura1206/MediaTorr/main/assets/screenshots/05_player_selection_streaming.jpg)

### 9. Карточка раздачи

Сведения о релизе, постер, динамический диапазон, рейтинги и действия с раздачей.

[![Карточка раздачи с рейтингами](assets/screenshots/06_movie_details_reviews.jpg)](https://raw.githubusercontent.com/Yura1206/MediaTorr/main/assets/screenshots/06_movie_details_reviews.jpg)

### 10. Настройки трекеров и просмотра

Проверка доступности трекеров, настройка обхода блокировок и выбор приложения для magnet-ссылок и быстрого просмотра.

[![Настройки MediaTorr](assets/screenshots/08_settings_trackers_proxy.jpg)](https://raw.githubusercontent.com/Yura1206/MediaTorr/main/assets/screenshots/08_settings_trackers_proxy.jpg)

## Возможности

- Поиск видео по пяти источникам с объединением и чередованием результатов по релевантности.
- Фильтры видео по типу (фильм, сериал, шоу), разрешению, диапазону (SDR/HDR/Dolby Vision), источнику, году и сезону; дозагрузка с вариантами записи года и сезона.
- Определение качества видео и динамического диапазона по названию раздачи и именам видеофайлов.
- Авторизация RuTracker через шлюзы с повтором сетевых попыток.
- Выбор серии и плеера для сериалов, список просмотренных серий.
- Онлайн-просмотр видео через TorrServer, VLC, MPC-HC или встроенный веб-плеер.
- Рейтинги Кинопоиска и IMDb, карточка раздачи, magnet-ссылка и загрузка `.torrent`.
- Portable-сборка и распакованная версия для Windows 10/11 x64.

## История изменений

### v1.3.0

- Улучшен парсинг раздач и объединение результатов RuTracker, RuTor, NNM-Club, MegaPeer и TorrentKino; выдача по релевантности равномернее чередует источники.
- Дозагрузка по году и сезону учитывает распространённые форматы записи, а запросы фильтров не добавляются в историю ручного поиска.
- Точнее определяется разрешение и динамический диапазон по названиям раздач и файлов; HDR и Dolby Vision могут отображаться одновременно.
- Для сериалов добавлен выбор видеофайла/серии перед просмотром, отметки просмотренных серий и передача выбранной серии в окно выбора плеера.
- Полностью переделана авторизация RuTracker через шлюзы; улучшены повторы сетевых попыток, состояние поиска, уведомления, подсказки и пагинация.
- Исправлены ошибки запуска воспроизведения и завершения процесса TorrServer при закрытии приложения.

<details>
<summary>Предыдущие версии</summary>

### v1.2.0

- Улучшено распознавание составных названий при голосовом вводе, включая неточно произнесённые названия.
- Ускорена параллельная загрузка постеров для первого экрана результатов.
- Добавлены отдельные проверки доступности и задержки шлюзов и источников постеров.
- Переработаны фильтры типа контента и обработка результатов; исправлены сброс фильтров и состояние «Ничего не найдено».

### v1.1.0

- Добавлены фильтры видео по типу контента, году, сезону и источнику.
- Улучшены постеры, рейтинги и распознавание сериалов и шоу; в режиме списка добавлена подсказка с постером и сведениями о раздаче.
- Добавлены автокоррекция составных названий, сведения о рейтингах и ссылки на отзывы.
- Ускорены проверки трекеров и переключение зеркал при временных ошибках.

### v1.0.0

- Первый публичный выпуск приложения для Windows с поиском видео (фильмов, сериалов и шоу) по RuTracker, RuTor, NNM-Club, MegaPeer и TorrentKino.
- Результаты отображаются списком; постерная сетка и табличный режим с постерами в этой версии отсутствовали.
- Доступны голосовой поиск, фильтры качества и диапазона видео, рейтинги, magnet-ссылки и онлайн-просмотр видео через TorrServer.

</details>

## Системные требования

- Windows 10 или Windows 11, 64-разрядная версия.
- Подключение к интернету.
- Для онлайн-просмотра требуется TorrServer и совместимый видеоплеер.

## Лицензия и ответственность

Программа распространяется по лицензии [MIT](LICENSE). MediaTorr агрегирует публичные страницы каталогов и не хранит и не размещает видеофайлы. Пользователь отвечает за соблюдение правил источников и законодательства своей юрисдикции.
