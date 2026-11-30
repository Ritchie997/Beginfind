// system-settings.js — чтение/запись system-settings.json (общие настройки
// системы, вкладка "Настройки" в админ-панели). Тот же принцип единого
// источника правды, что и в backup-settings.js.
//
// Раньше здесь же хранились systemName/systemDescription/articlesPerPage/
// theme — все четыре сохранялись, но нигде в приложении не читались: ни
// название/описание системы никуда не выводились (ни в <title>, ни в
// шапке), ни лимит статей на странице не влиял на Antropedia (там жёсткий
// PAGE_SIZE в public/antropedia.js, к тому же не постраничная, а
// бесконечная лента), ни тема — никакой светлой темы в CSS попросту не
// существует. Поле выглядело как настройка, но нажатие "Сохранить" ничего
// не меняло нигде, кроме этого файла — по требованию "проверить на
// реальность функционала" эти четыре убраны совсем, а не оставлены
// притворяться рабочими. Остались только два поля, которые реально что-то
// делают — см. их использование ниже.

const fs = require('fs');
const path = require('path');
const { ROOT_DIR } = require('../config/paths');

const SETTINGS_PATH = path.join(ROOT_DIR, 'system-settings.json');
const MAINTENANCE_PAGE_KEYS = ['home', 'alltell', 'antropedia', 'gallery', 'radio'];

const DEFAULT_SETTINGS = {
  // МБ — реальный лимит на загрузку картинки через POST /api/upload-image
  // (см. src/routes/uploads.routes.js); многеровский жёсткий предел в
  // src/uploads/multer-config.js — это отдельный, более высокий технический
  // потолок, а не эта настройка.
  maxFileSize: 5,
  // Блокирует POST /api/register, когда выключено — см. src/routes/auth.routes.js.
  allowRegistration: true,
  // Автоматически одобрять регистрацию новых пользователей (без подтверждения заявки)
  autoApproveRegistration: false,
  // Часы жизни JWT — см. auth.generateToken в src/middleware/auth.js. Читается
  // заново на каждый логин (не кэшируется при старте сервера), поэтому смена
  // значения не требует перезапуска — подействует на СЛЕДУЮЩИЙ вход; уже
  // выданные токены живут до срока, с которым были подписаны.
  sessionDurationHours: 8,
  maintenancePages: { home: false, alltell: false, antropedia: false, gallery: false, radio: false },
  maintenanceMessage: 'Сайт временно на техническом обслуживании. Загляните чуть позже.',
  // Смещение системного времени сервера/мини-ПК относительно реального (в минутах).
  // Используется для синхронизации расписания эфира и дикторов, если на мини-ПК сбиты часы.
  serverTimeOffsetMinutes: 0,
  publicArticleLinks: { rules: '', help: '' }
};

function normalizePublicArticleLinks(value) {
  const links = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    rules: typeof links.rules === 'string' ? links.rules.trim() : '',
    help: typeof links.help === 'string' ? links.help.trim() : ''
  };
}

function getEffectiveServerTime() {
  const settings = readSettings();
  const offsetMs = (Number(settings.serverTimeOffsetMinutes) || 0) * 60 * 1000;
  return new Date(Date.now() + offsetMs);
}

function normalizeMaintenancePages(value, legacyMode = false) {
  const pages = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(MAINTENANCE_PAGE_KEYS.map((key) => [
    key,
    typeof pages[key] === 'boolean' ? pages[key] : legacyMode
  ]));
}

function readSettings() {
  if (!fs.existsSync(SETTINGS_PATH)) {
    return { ...DEFAULT_SETTINGS };
  }
  let stored = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      stored = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
      break;
    } catch (e) {
      if (attempt === 3) {
        console.error('[Settings] Не удалось прочитать system-settings.json, использую значения по умолчанию:', e.message);
        return { ...DEFAULT_SETTINGS };
      }
    }
  }
  if (!stored) return { ...DEFAULT_SETTINGS };
  try {
    const settings = {
      ...DEFAULT_SETTINGS,
      ...stored,
      publicArticleLinks: normalizePublicArticleLinks(stored.publicArticleLinks),
      maintenancePages: normalizeMaintenancePages(
        stored.maintenancePages,
        stored.maintenancePages === undefined && stored.maintenanceMode === true
      )
    };
    delete settings.maintenanceMode;
    return settings;
  } catch (e) {
    return { ...DEFAULT_SETTINGS };
  }
}

function writeSettings(settings) {
  const merged = { ...readSettings(), ...settings };
  merged.publicArticleLinks = normalizePublicArticleLinks(merged.publicArticleLinks);
  merged.maintenancePages = normalizeMaintenancePages(merged.maintenancePages);
  delete merged.maintenanceMode;
  const tmpPath = `${SETTINGS_PATH}.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2), 'utf8');
  try {
    fs.renameSync(tmpPath, SETTINGS_PATH);
  } catch (_) {
    try {
      fs.copyFileSync(tmpPath, SETTINGS_PATH);
      fs.unlinkSync(tmpPath);
    } catch (e) {
      fs.writeFileSync(SETTINGS_PATH, JSON.stringify(merged, null, 2), 'utf8');
    }
  }
  return merged;
}

module.exports = {
  SETTINGS_PATH,
  DEFAULT_SETTINGS,
  MAINTENANCE_PAGE_KEYS,
  normalizePublicArticleLinks,
  normalizeMaintenancePages,
  readSettings,
  writeSettings,
  getEffectiveServerTime
};
