# Шпаргалка по командам

Все команды выполняются из корневой папки `Eva/`.

## Активный проект

Установи один раз — и больше не нужно передавать путь к конфигу:

```bash
pnpm run project me/videos/new-video/config.json
```

Проверить текущий:
```bash
pnpm run project
```

## Основная команда

```bash
pnpm start [config.json] [параметры]
```

Если конфиг не указан — используется активный проект.

**Пример:**
```bash
clear && pnpm start --preview --scenes 1
```

## Параметры

| Параметр | Описание |
|---|---|
| `--new` | Новое видео: переименовать файлы → сбросить parts → перегенерировать субтитры |
| `--scenes 1,3,5` | Рендерить только указанные сцены (для дебага) |
| `--subtitles off` | Без субтитров |
| `--subtitles auto` | *(по умолчанию)* Генерировать, если ещё нет в конфиге |
| `--subtitles force` | Перегенерировать субтитры заново |
| `--redetect` | Сбросить все parts в primary/audios на auto и переобнаружить речь |
| `--preview` | Быстрый рендер без blur-эффектов, низкое качество — для проверки компоновки |

## Типичные сценарии

**Начинаю новое видео (скопировал конфиг от прошлого):**
```bash
pnpm start me/videos/new-video/config.json --new
```

**Дебажу одну сцену:**
```bash
pnpm start me/videos/my-video/config.json --scenes 3
```

**Перегенерировать субтитры без пересчёта parts:**
```bash
pnpm start me/videos/my-video/config.json --subtitles force
```

**Быстрый превью (без blur, низкое качество):**
```bash
pnpm start me/videos/my-video/config.json --preview --scenes 1
```

**Переименовать файлы с телефона (IMG_* → a1, a2, ...):**
```bash
pnpm run rename me/videos/my-video/config.json
```

**Только обнаружить речь (без рендера видео):**
```bash
pnpm run detect me/videos/my-video/config.json
```

**Передать файлы между телефоном и компьютером:**
```bash
pnpm run transfer me/videos/my-video/config.json
```
Открой URL на телефоне (он показан в терминале). Загрузи видео — они автоматически переименуются в a1, a2, ... Скачай финальное видео одним тапом.

**Выровнять громкость под эталон (me/example.mp4):**
```bash
pnpm run loudnorm
```
Создаёт `final-normalized.mp4` в `output/` с нормализованной громкостью.
