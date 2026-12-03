// settings.routes.js — общие настройки системы (вкладка "Настройки").
// Чтение/запись — только владелец (auth.checkRoot). Исключение —
// GET /api/maintenance-status намеренно публичный и возвращает только
// состояния публичных страниц, без остальных системных настроек.

const express = require('express');
const auth = require('../middleware/auth');
const articleStore = require('../services/articles-store');
const publicArticles = require('../services/public-articles');
const {
  readSettings,
  writeSettings,
  DEFAULT_SETTINGS,
  normalizeMaintenancePages,
  getEffectiveServerTime
} = require('../services/system-settings');
const {
  setMaintenanceBypassCookie,
  clearMaintenanceBypassCookie,
  MAINTENANCE_PAGE_KEYS
} = require('../middleware/maintenance');

const router = express.Router();

function clampInt(value, fallback, min, max) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizePublicArticleLinks(value, current) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Ссылки на статьи должны быть объектом');
  }

  const labels = { rules: 'Правила', help: 'Помощь' };
  const links = {};
  for (const key of ['rules', 'help']) {
    const candidate = value[key] === undefined ? current[key] : value[key];
    if (candidate === null || candidate === '') {
      links[key] = '';
    } else if (typeof candidate === 'string') {
      links[key] = candidate.trim();
    } else {
      throw new Error(`Некорректная ссылка для раздела «${labels[key]}»`);
    }
  }

  return links;
}

// GET /api/system-settings — текущие настройки (только владелец)
router.get('/system-settings', auth.authenticateToken, auth.checkApproved, auth.checkRoot, (req, res) => {
  try {
    res.json({ settings: readSettings() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/system-settings — сохранить настройки (только владелец).
//
// Клиент шлёт настройки тремя отдельными формами на этой странице
// (безопасность/сессия, техобслуживание, и т.д. — у каждой своя кнопка
// "Сохранить", см. public/spa-router.js и public/views/settings.html), а не
// одной большой — поэтому в req.body почти всегда есть только ЧАСТЬ полей.
// Раньше любое отсутствующее поле трактовалось как "сбросить к дефолту"
// (fallback на DEFAULT_SETTINGS), из-за чего сохранение "Максимальный размер
// файла" в одной форме тихо сбрасывало другие настройки,
// сохранённые из другой. Теперь отсутствующее поле = "не трогать", берём его
// из уже сохранённых настроек (current), а не из дефолта.
router.put('/system-settings', auth.authenticateToken, auth.checkApproved, auth.checkRoot, (req, res) => {
  try {
    const current = readSettings();
    const { maxFileSize, allowRegistration, autoApproveRegistration, sessionDurationHours, maintenancePages, maintenanceMessage, serverTimeOffsetMinutes, publicArticleLinks: requestedPublicArticleLinks } = req.body;
    let publicArticleLinks = current.publicArticleLinks;
    if (requestedPublicArticleLinks !== undefined) {
      try {
        publicArticleLinks = normalizePublicArticleLinks(requestedPublicArticleLinks, current.publicArticleLinks);
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }
      if (Object.values(publicArticleLinks).some(Boolean)) {
        const publicSlugs = new Set(publicArticles.listPublicIndex(articleStore.listArticles()).map((article) => article.slug));
        const labels = { rules: 'Правила', help: 'Помощь' };
        for (const [key, slug] of Object.entries(publicArticleLinks)) {
          if (slug && !publicSlugs.has(slug)) {
            return res.status(400).json({ error: `Выбранная статья для раздела «${labels[key]}» недоступна на публичной странице` });
          }
        }
      }
    }

    const settings = writeSettings({
      maxFileSize: maxFileSize !== undefined ? clampInt(maxFileSize, current.maxFileSize, 1, 20) : current.maxFileSize,
      allowRegistration: allowRegistration !== undefined ? !!allowRegistration : current.allowRegistration,
      autoApproveRegistration: autoApproveRegistration !== undefined ? !!autoApproveRegistration : current.autoApproveRegistration,
      // 1 час — 30 дней. Токены уже выданные это не меняет (см. комментарий
      // у generateToken в src/middleware/auth.js) — подействует со
      // следующего входа.
      sessionDurationHours: sessionDurationHours !== undefined
        ? clampInt(sessionDurationHours, current.sessionDurationHours, 1, 24 * 30)
        : current.sessionDurationHours,
      maintenancePages: maintenancePages !== undefined
        ? normalizeMaintenancePages(maintenancePages)
        : current.maintenancePages,
      maintenanceMessage: maintenanceMessage !== undefined
        ? (String(maintenanceMessage).trim().slice(0, 300) || DEFAULT_SETTINGS.maintenanceMessage)
        : current.maintenanceMessage,
      serverTimeOffsetMinutes: serverTimeOffsetMinutes !== undefined
        ? clampInt(serverTimeOffsetMinutes, current.serverTimeOffsetMinutes || 0, -24 * 60, 24 * 60)
        : (current.serverTimeOffsetMinutes || 0),
      publicArticleLinks
    });
    res.json({ message: 'Настройки сохранены', settings, effectiveServerTime: getEffectiveServerTime().toISOString() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Публичный статус отдельных страниц: не отдаёт остальные системные настройки.
router.get('/maintenance-status', (req, res) => {
  try {
    const settings = readSettings();
    res.json({ pages: settings.maintenancePages, message: settings.maintenanceMessage });
  } catch (error) {
    res.status(500).json({ error: 'Не удалось загрузить статус страниц' });
  }
});

// GET /api/system-settings/public — безопасные системные настройки для всех клиентов (лимиты загрузки и др.)
router.get('/system-settings/public', (req, res) => {
  try {
    const settings = readSettings();
    const publicSlugs = new Set(publicArticles.listPublicIndex(articleStore.listArticles()).map((article) => article.slug));
    const configuredLinks = settings.publicArticleLinks || {};
    res.json({
      maxFileSize: settings.maxFileSize,
      maxFileSizeBytes: settings.maxFileSize * 1024 * 1024,
      allowRegistration: settings.allowRegistration,
      autoApproveRegistration: !!settings.autoApproveRegistration,
      desktopPublicationIdempotency: true,
      publicArticleLinks: {
        rules: publicSlugs.has(configuredLinks.rules) ? configuredLinks.rules : '',
        help: publicSlugs.has(configuredLinks.help) ? configuredLinks.help : ''
      },
      serverTimeOffsetMinutes: settings.serverTimeOffsetMinutes || 0,
      serverTime: getEffectiveServerTime().toISOString()
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/system-settings/sync-time — калибровка смещения времени сервера (для мини-ПК с несинхронизированным RTC)
router.post('/system-settings/sync-time', auth.authenticateToken, auth.checkApproved, (req, res) => {
  try {
    const { clientTimeIso, offsetMinutes } = req.body || {};
    let finalOffsetMinutes = 0;

    if (offsetMinutes !== undefined && Number.isFinite(Number(offsetMinutes))) {
      finalOffsetMinutes = clampInt(offsetMinutes, 0, -24 * 60, 24 * 60);
    } else if (clientTimeIso) {
      const clientMs = new Date(clientTimeIso).getTime();
      if (!isNaN(clientMs)) {
        const diffMs = clientMs - Date.now();
        finalOffsetMinutes = clampInt(Math.round(diffMs / 60000), 0, -24 * 60, 24 * 60);
      }
    }

    const settings = writeSettings({ serverTimeOffsetMinutes: finalOffsetMinutes });
    res.json({
      success: true,
      message: 'Время синхронизировано',
      serverTimeOffsetMinutes: settings.serverTimeOffsetMinutes,
      effectiveServerTime: getEffectiveServerTime().toISOString()
    });
  } catch (error) {
    res.status(500).json({ error: 'Не удалось синхронизировать время: ' + error.message });
  }
});

router.post('/maintenance-continue', auth.authenticateToken, auth.checkApproved, (req, res) => {
  const { page } = req.body || {};
  if (!MAINTENANCE_PAGE_KEYS.includes(page)) {
    return res.status(400).json({ error: 'Неизвестная страница' });
  }
  if (!req.user.is_root && !(req.user.admin_level > 0)) {
    return res.status(403).json({ error: 'Продолжить могут только владелец или администратор' });
  }

  const settings = readSettings();
  if (!settings.maintenancePages[page]) {
    return res.json({ continued: true });
  }

  setMaintenanceBypassCookie(req, res, page);
  return res.json({ continued: true });
});

router.post('/maintenance-logout', (req, res) => {
  clearMaintenanceBypassCookie(req, res);
  return res.json({ cleared: true });
});

// GET /api/system-settings/join-log — журнал присоединившихся пользователей
router.get('/system-settings/join-log', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const allowed = req.user.is_root || (req.user.permissions && (req.user.permissions.view_users_tab || req.user.permissions.manage_pending_users));
    if (!allowed) {
      return res.status(403).json({ error: 'Недостаточно прав для просмотра журнала' });
    }
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const log = await auth.getUserJoinLog(limit);
    res.json({ log });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
