// articles.routes.js — CRUD и поиск статей (Antropedia).
//
// С Этапа 3 статьи хранятся как Markdown-файлы в content/ (см.
// src/services/articles-store.js) вместо articles.db. id статьи теперь —
// строковый slug (например "moya-statya"), а не число.

const express = require('express');
const os = require('os');
const sqlite3 = require('sqlite3').verbose();
const auth = require('../middleware/auth');
const store = require('../services/articles-store');
const social = require('../services/social-store');
const stickers = require('../services/stickers-store');
const tagColors = require('../services/tag-colors');
const dashboardStats = require('../services/dashboard-stats');
const { serversDb } = require('../db/connections');
const articleLayers = require('../services/article-layers');
const mapAccess = require('../services/map-access');
const gallery = require('../services/gallery-store');
const userNotifications = require('../services/user-notifications');
const articleCollabStore = require('../services/article-collab-store');
const mentions = require('../services/mentions');
const searchService = require('../services/article-search');
const articlesFts = require('../services/articles-fts');
const blocks = require('../services/blocks');
const { PORT, HOST } = require('../config/env');
const { dbPath, UPLOADS_DIR } = require('../config/paths');
const { getAvatarUrl } = require('../services/avatars');
const fs = require('fs');
const path = require('path');
const { convertToMp3 } = require('../services/audio-converter');

const router = express.Router();

// Отдельное соединение с users.db — по тому же принципу, что и другие
// модули, которым нужны пользователи (см. src/db/connections.js: общего
// usersDb там намеренно нет). Нужно для резолва author_id/co_author_ids
// статьи в отображаемое имя (см. getUsersByIds/formatArticleResponse ниже).
const usersDb = new sqlite3.Database(dbPath('users.db'));

function getUsersByIds(ids) {
  const uniqueIds = [...new Set((ids || []).filter((id) => id != null))];
  if (!uniqueIds.length) return Promise.resolve(new Map());
  return new Promise((resolve) => {
    const placeholders = uniqueIds.map(() => '?').join(',');
    usersDb.all(
      `SELECT id, display_name, username FROM users WHERE id IN (${placeholders})`,
      uniqueIds,
      (err, rows) => {
        if (err || !rows) return resolve(new Map());
        resolve(new Map(rows.map((r) => [r.id, r.display_name || r.username])));
      }
    );
  });
}

// Статьи, созданные до появления author_id, хранят автора текстом в
// article.legacyAuthorName (см. store.readArticleFile) — пытаемся
// сопоставить это имя реальному пользователю по username/display_name
// (регистронезависимо). Возвращает Map<legacyAuthorName, userId> только
// для имён, которые действительно на кого-то сматчились.
function resolveLegacyAuthorIds(names) {
  const uniqueNames = [...new Set((names || []).filter(Boolean))];
  if (!uniqueNames.length) return Promise.resolve(new Map());
  return new Promise((resolve) => {
    const placeholders = uniqueNames.map(() => '(LOWER(username) = LOWER(?) OR LOWER(display_name) = LOWER(?))').join(' OR ');
    const params = uniqueNames.flatMap((name) => [name, name]);
    usersDb.all(
      `SELECT id, display_name, username FROM users WHERE ${placeholders}`,
      params,
      (err, rows) => {
        if (err || !rows) return resolve(new Map());
        const byLowerName = new Map();
        rows.forEach((r) => {
          byLowerName.set(r.username.toLowerCase(), r.id);
          if (r.display_name) byLowerName.set(r.display_name.toLowerCase(), r.id);
        });
        const result = new Map();
        uniqueNames.forEach((name) => {
          const id = byLowerName.get(name.toLowerCase());
          if (id) result.set(name, id);
        });
        resolve(result);
      }
    );
  });
}

function findUserIdsByAuthorTerms(terms) {
  if (!terms || !terms.length) return Promise.resolve(new Set());
  return new Promise((resolve) => {
    const conditions = [];
    const params = [];
    terms.forEach((term) => {
      const clean = String(term || '').trim().toLowerCase();
      if (!clean) return;
      conditions.push('(LOWER(username) LIKE ? OR LOWER(display_name) LIKE ?)');
      params.push(`%${clean}%`, `%${clean}%`);
      const words = clean.split(/\s+/).filter(Boolean);
      if (words.length > 1) {
        const subConds = words.map(() => '(LOWER(username) LIKE ? OR LOWER(display_name) LIKE ?)').join(' AND ');
        conditions.push(`(${subConds})`);
        words.forEach((w) => params.push(`%${w}%`, `%${w}%`));
      }
    });
    if (!conditions.length) return resolve(new Set());
    usersDb.all(
      `SELECT id FROM users WHERE ${conditions.join(' OR ')}`,
      params,
      (err, rows) => {
        if (err || !rows) return resolve(new Set());
        resolve(new Set(rows.map((r) => r.id)));
      }
    );
  });
}

// Эффективный id автора статьи: собственный author_id, либо — если его нет —
// id, на который удалось сопоставить legacyAuthorName (см. выше). Используется
// и фильтром ?author=, и formatArticleResponse, чтобы старые статьи с
// текстовым автором вели себя так же, как новые.
function effectiveAuthorId(article, legacyNameToId) {
  if (article.author_id) return article.author_id;
  if (article.legacyAuthorName && legacyNameToId && legacyNameToId.has(article.legacyAuthorName)) {
    return legacyNameToId.get(article.legacyAuthorName);
  }
  return null;
}

// Функция для получения имени сервера по ID
function getServerNameById(serverId) {
  return new Promise((resolve) => {
    serversDb.get('SELECT name FROM servers WHERE id = ?', [serverId], (err, row) => {
      if (err) {
        console.error('Error getting server name by ID:', err);
        resolve(null);
      } else {
        resolve(row ? row.name : null);
      }
    });
  });
}

function validateArticleHub(serverId, hubId) {
  if (hubId == null || hubId === '') return Promise.resolve(null);
  const parsedHubId = Number(hubId);
  const parsedServerId = Number(serverId);
  if (!Number.isInteger(parsedHubId) || parsedHubId < 1 || !Number.isInteger(parsedServerId) || parsedServerId < 1) {
    return Promise.resolve('Выберите франшизу и корректный хаб');
  }
  return new Promise((resolve, reject) => {
    serversDb.get('SELECT server_id FROM franchise_hubs WHERE id = ?', [parsedHubId], (err, row) => {
      if (err) return reject(err);
      resolve(row && Number(row.server_id) === parsedServerId ? null : 'Выбранный хаб не принадлежит выбранной франшизе');
    });
  });
}

// Проверяет, может ли пользователь просматривать статью хотя бы на каком-то
// уровне — обёртка над article-layers.hasArticleAccess (см. там же). Раньше
// это была самостоятельная проверка article.locked/article.roles — теперь
// это частный случай резолва слоёв (нелойерная статья = один виртуальный
// слой, см. articleLayers.getEffectiveLayers), поведение для таких статей не
// изменилось.
async function canAccessArticle(user, article) {
  return articleLayers.hasArticleAccess(article, user);
}

function optionalAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header) return next();
  let continued = false;
  const publicFallback = {
    status() { return this; },
    json() {
      if (continued) return;
      continued = true;
      delete req.user;
      next();
    }
  };
  return auth.authenticateToken(req, publicFallback, () => auth.checkApproved(req, publicFallback, () => {
    if (continued) return;
    continued = true;
    next();
  }));
}

// "Закрытая" обычная (не многослойная) статья без единой роли — раньше
// такая тихо сохранялась и становилась публичной (см. legacyLayers в
// article-layers.js). Теперь сохранить её нельзя: это почти наверняка
// потерянный на клиенте выбор роли, а не намерение автора.
const LOCKED_WITHOUT_ROLES_ERROR = 'Статья помечена закрытой, но не выбрано ни одной роли в «Доступ для» — выберите роль или сделайте статью открытой';
function isLockedWithoutRoles({ locked, roles, layers }) {
  if (!locked) return false;
  if (Array.isArray(layers) && layers.length > 0) return false;
  const valid = (Array.isArray(roles) ? roles : [])
    .map((id) => parseInt(id, 10))
    .filter((id) => Number.isInteger(id) && id > 0);
  return valid.length === 0;
}

// Возвращает { is_root, admin_level } автора статьи (0/false, если id не
// задан или пользователь не найден — например, автор был удалён).
// admin_level читается через JOIN на admin_roles (актуальный level роли),
// а не из кэш-столбца users.admin_level — иначе правка level существующей
// роли владельцем не отражалась бы здесь до переназначения роли.
// rankCache — опциональная Map<authorId, Promise<rank>> на время одного
// запроса: при сборке списка статей у многих один и тот же автор.
function getAuthorRank(authorId, rankCache) {
  if (!authorId) return Promise.resolve({ is_root: false, admin_level: 0 });
  if (rankCache && rankCache.has(authorId)) return rankCache.get(authorId);
  const promise = new Promise((resolve) => {
    usersDb.get(
      `SELECT u.is_root, r.level as role_level
       FROM users u LEFT JOIN admin_roles r ON u.admin_role_id = r.id
       WHERE u.id = ?`,
      [authorId],
      (err, row) => {
      if (err || !row) {
        resolve({ is_root: false, admin_level: 0 });
      } else {
        resolve({ is_root: !!row.is_root, admin_level: row.role_level || 0 });
      }
    });
  });
  if (rankCache) rankCache.set(authorId, promise);
  return promise;
}

// Иерархия админов при удалении статьи: владелец может удалить всё; автор
// может удалить свою же статью; админ может удалить статью, написанную
// не-админом или админом со строго меньшим рангом, но не статью владельца
// или админа выше себя по иерархии. Обычный пользователь может удалить
// только свою статью.
async function canDeleteArticle(user, article, rankCache) {
  if (user.is_root) return true;
  if (article.author_id && article.author_id === user.id) return true;

  const myLevel = user.admin_level || 0;
  if (myLevel <= 0) return false; // не админ и не автор — удалять нечем

  const authorRank = await getAuthorRank(article.author_id, rankCache);
  if (authorRank.is_root) return false; // статьи владельца неприкосновенны
  return authorRank.admin_level < myLevel;
}

// Иерархия при редактировании (и переименовании): пользователь, стоящий ниже
// автора статьи, править её не может. Владелец (is_root) выше любого админа,
// админ с ролью — выше не-админа (level 0); при РАВНОМ ранге правка разрешена
// (обычные пользователи по-прежнему могут дополнять статьи друг друга, а
// редактор становится соавтором — см. PUT /articles/:id). Автор всегда может
// править свою статью. Статья без определимого автора (легаси) — level 0.
// effectiveAuthorId — id из effectiveAuthorId(article, nameToId), а не голый
// article.author_id, чтобы легаси-статьи с автором по имени тоже защищались.
async function canEditArticle(user, article, effectiveAuthorId, rankCache) {
  if (user.is_root) return true;
  if (effectiveAuthorId && effectiveAuthorId === user.id) return true;

  const authorRank = await getAuthorRank(effectiveAuthorId, rankCache);
  if (authorRank.is_root) return false; // статьи владельца — только владельцу
  return (user.admin_level || 0) >= authorRank.admin_level;
}

// Права текущего пользователя на статью для фронта (can_edit/can_delete в
// ответе API) — чтобы UI не показывал кнопки, которые сервер всё равно
// отклонит. Сами маршруты PUT/DELETE/rename перепроверяют права независимо.
async function getArticlePermissions(user, article, legacyNameToId, rankCache) {
  const effId = effectiveAuthorId(article, legacyNameToId);
  const [can_edit, can_delete] = await Promise.all([
    canEditArticle(user, article, effId, rankCache),
    canDeleteArticle(user, { author_id: effId }, rankCache)
  ]);
  return { can_edit, can_delete };
}

// Разбирает и валидирует поля авторства из тела PUT /articles/:id — только
// для владельца (вызывается лишь при req.user.is_root). Возвращает null, если
// владелец авторство не трогал (нет ни author_id, ни co_author_ids); иначе
// { author_id, co_author_ids }: author_id — новый основной автор либо null
// ("не менять"), co_author_ids — итоговый список соавторов (без дублей и без
// самого автора; если список не прислан — текущий, за вычетом нового автора).
// Кидает Error с текстом для 400, если id некорректны или пользователей нет.
async function parseOwnerAuthorFields(body, currentAuthorId, currentCoAuthorIds) {
  const hasAuthor = body.author_id !== undefined && body.author_id !== null && body.author_id !== '';
  const hasCoAuthors = Array.isArray(body.co_author_ids);
  if (!hasAuthor && !hasCoAuthors) return null;

  const toId = (value) => {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) throw new Error('Некорректный id пользователя в списке авторов');
    return id;
  };

  const authorId = hasAuthor ? toId(body.author_id) : null;
  const finalAuthorId = authorId ?? currentAuthorId;
  const rawCoAuthors = hasCoAuthors ? body.co_author_ids : (currentCoAuthorIds || []);
  const coAuthorIds = [...new Set(rawCoAuthors.map(toId))].filter((id) => id !== finalAuthorId);

  const known = await getUsersByIds([authorId, ...coAuthorIds]);
  const missing = [authorId, ...coAuthorIds].filter((id) => id !== null && !known.has(id));
  if (missing.length) throw new Error(`Пользователь не найден: ${missing.join(', ')}`);

  return { author_id: authorId, co_author_ids: coAuthorIds };
}

// Функция для определения IP-адреса сервера
function getServerIP() {
  if (HOST !== '0.0.0.0' && HOST !== 'localhost' && HOST !== '127.0.0.1') {
    return HOST;
  }

  const networkInterfaces = os.networkInterfaces();
  let serverIP = 'localhost';

  for (const interfaceName in networkInterfaces) {
    const networkInterface = networkInterfaces[interfaceName];
    for (const network of networkInterface) {
      if (!network.internal && network.family === 'IPv4') {
        serverIP = network.address;
        break;
      }
    }
    if (serverIP !== 'localhost') {
      break;
    }
  }

  return serverIP;
}

// Функция для форматирования URL изображения (та же логика, что была в
// SQLite-версии — не менялась при переезде на Markdown)
function formatImageUrl(imagePath, req = null) {
  if (!imagePath) return null;
  // Старые статьи могли сохранить картинку с хостом, на котором их правили
  // ("http://старый-хост/uploads/x.png"). Для своих /uploads/ хост отбрасываем
  // и строим адрес под текущий запрос — иначе после переезда/восстановления
  // бэкапа на другом адресе такие картинки не открываются.
  imagePath = store.blocks.toRelativeUploadPath(imagePath);
  if (imagePath.startsWith('http')) {
    return imagePath;
  }

  let normalizedPath = imagePath;
  if (!imagePath.startsWith('/')) {
    normalizedPath = '/' + imagePath;
  }

  if (req && req.get('X-Forwarded-Host')) {
    const protocol = req.get('X-Forwarded-Proto') || 'http';
    return `${protocol}://${req.get('X-Forwarded-Host')}${normalizedPath}`;
  }

  if (req && req.get('Host')) {
    const host = req.get('Host');
    if (host.includes('duckdns.org')) {
      return `http://${host}${normalizedPath}`;
    }
  }

  if (req && req.get('Host')) {
    const host = req.get('Host');
    return `http://${host}${normalizedPath}`;
  }

  const serverIP = getServerIP();
  return `http://${serverIP}:${PORT}${normalizedPath}`;
}

// Обновляет относительные пути картинок (image-блоки и обложка infobox) на
// абсолютные — чтобы статьи корректно открывались с других устройств в
// локальной сети или через внешний домен. Раньше это была regex-замена по
// markdown ![alt](src) в сыром тексте; теперь картинки — это структурные
// блоки (см. src/services/blocks.js), поэтому проходим по дереву блоков.
function updateImageUrlsInContent(content, req = null) {
  if (!content) return content;
  return store.blocks.mapImages(content, (src) => formatImageUrl(src, req) || src);
}

// Ключи тегов (store.tagKey), которые видит читатель у статьи — поле
// «Теги» и #хэштеги, только с доступных ему слоёв (см. readerTags).
function readerTagKeys(resolved) {
  const t = articleLayers.readerTags(resolved);
  return new Set([...t.own, ...t.hash].map((x) => store.tagKey(x)).filter(Boolean));
}

// Преобразует статью из хранилища в объект ответа клиенту (резолвит имя
// сервера по id, абсолютизирует пути картинок, резолвит author_id/
// co_author_ids в {id, display_name}). usersMap/legacyNameToId — опциональные
// заранее собранные карты (см. GET /articles и /articles/browse ниже, где
// они собираются один раз на весь список вместо запроса на статью); если не
// переданы — резолвятся здесь же, для одиночного GET /articles/:id.
//
// requestedLayerIndex — читатель явно попросил более нижний слой, чем ему
// резолвится по умолчанию (переключатель слоя, см. обсуждение "многослойные
// статьи", пункт D) — учитывается только если он действительно ≤ того, что
// пользователю доступно; иначе (по умолчанию) отдаётся самый верхний
// доступный слой. title/excerpt/image/content ответа — всегда С ЭТОГО слоя,
// а не верхнеуровневые поля статьи. Сырое article.layers (все слои,
// в т.ч. недоступные читателю) в ответ НИКОГДА не попадает — см. articleSafe.
async function formatArticleResponse(article, req, usersMap, legacyNameToId, rankCache, requestedLayerIndex) {
  let serverName = article.server;
  const serverId = article.server && !isNaN(article.server) && parseInt(article.server) > 0
    ? parseInt(article.server)
    : null;
  if (article.server && !isNaN(article.server) && parseInt(article.server) > 0) {
    const serverFromDb = await getServerNameById(serverId);
    if (serverFromDb) {
      serverName = serverFromDb;
    }
  }

  const nameToId = legacyNameToId || await resolveLegacyAuthorIds([article.legacyAuthorName]);
  const resolvedAuthorId = effectiveAuthorId(article, nameToId);
  const map = usersMap || await getUsersByIds([resolvedAuthorId, ...(article.co_author_ids || [])]);

  let author = null;
  if (resolvedAuthorId) {
    author = { id: resolvedAuthorId, display_name: map.get(resolvedAuthorId) || article.legacyAuthorName || 'Неизвестный автор', avatar: getAvatarUrl(resolvedAuthorId) };
  } else if (article.legacyAuthorName) {
    // Текстовое имя есть, но ни с одним пользователем не сопоставилось —
    // показываем как есть, без id (фронт не сделает из него ссылку на профиль).
    author = { id: null, display_name: article.legacyAuthorName };
  }

  const permissions = req && req.user
    ? await getArticlePermissions(req.user, article, nameToId, rankCache)
    : { can_edit: false, can_delete: false };

  // Резолв слоя для текущего читателя (см. src/services/article-layers.js).
  // Без req.user (не должно происходить — маршруты все за authenticateToken)
  // остаётся пустой фоллбэк на верхнеуровневые поля статьи.
  const resolved = req && req.user ? await articleLayers.resolveArticleLayer(article, req.user) : null;
  let viewLayer = { title: article.title, excerpt: article.excerpt, image: article.image, content: article.content };
  let layerIndex = null;
  let layerCount = 1;
  let layerOptions = [];
  if (resolved) {
    let index = resolved.index;
    const requested = Number(requestedLayerIndex);
    if (Number.isInteger(requested) && resolved.accessible.includes(requested)) {
      index = requested;
    }
    viewLayer = resolved.layers[index];
    layerIndex = index;
    layerCount = resolved.accessible.length;
    // Варианты для переключателя слоя на клиенте — только слои, доступные
    // читателю (см. resolveArticleLayer) — остальные сюда не попадают.
    layerOptions = resolved.accessible.map((i) => ({
      index: i,
      title: resolved.layers[i].title || article.title || article.slug
    }));
  }

  // layers: не пробрасываем сырое article.layers дальше — там могут лежать
  // слои выше того, что резолвился читателю (см. viewLayer/layerOptions).
  const { layers: _rawLayers, _desktop_publication_id: _desktopPublicationId, ...articleSafe } = article;

  return {
    ...articleSafe,
    title: viewLayer.title || article.title || article.slug,
    // Теги — того слоя, что показан читателю (у обычной статьи — её теги):
    // теги закрытых слоёв в ответ не попадают.
    tags: resolved ? (viewLayer.tags || []) : [],
    excerpt: viewLayer.excerpt ?? article.excerpt,
    search_snippet: article.search_snippet || '',
    // Арты, пересланные из галереи (image-блок с data.gallery): src — из
    // самой работы, закрытая для читателя работа не показывается.
    content: updateImageUrlsInContent(req && req.user ? await gallery.resolveEmbedsInDocument(viewLayer.content, req.user) : viewLayer.content, req),
    // Обложка слоя; если у слоя своей нет — обложка самой статьи. Редактор
    // задаёт ОДНУ обложку на статью (поле article.image), а у слоёв image
    // обычно пуст — без этого запасного значения у многослойной статьи
    // обложки не было совсем.
    image: formatImageUrl(viewLayer.image || article.image, req),
    layerIndex,
    layerCount,
    layerOptions,
    server: serverName,
    server_id: serverId,
    author,
    co_authors: (article.co_author_ids || []).map((id) => ({ id, display_name: map.get(id) || 'Неизвестный', avatar: getAvatarUrl(id) })),
    pending_collab_requests: (req && req.user && resolvedAuthorId && Number(resolvedAuthorId) === Number(req.user.id))
      ? await articleCollabStore.listPendingForArticle(article.slug)
      : [],
    ...permissions
  };
}

// === API маршруты для статей ===

router.get('/articles', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const { since, server: serverFilter, tag, author } = req.query;
    let articles = store.listArticles();

    if (since) {
      const sinceDate = new Date(since);
      articles = articles.filter(a => new Date(a.created_at) > sinceDate);
    }
    if (serverFilter) {
      articles = articles.filter(a => String(a.server) === String(serverFilter));
    }
    // Легаси-статьи (до author_id) хранят автора текстом — резолвим все
    // такие имена разом, до фильтра по author и до сборки usersMap ниже
    // (см. resolveLegacyAuthorIds/effectiveAuthorId).
    const legacyNameToId = await resolveLegacyAuthorIds(articles.map((a) => a.legacyAuthorName).filter(Boolean));

    if (author) {
      // Профиль пользователя (/profile/:id, вкладка "Медиа") — статьи, где
      // он автор (в т.ч. сматченный по legacy-имени) или соавтор.
      articles = articles.filter(a =>
        String(effectiveAuthorId(a, legacyNameToId)) === String(author) ||
        (a.co_author_ids || []).some((id) => String(id) === String(author))
      );
    }
    // Клик по #тегу в редакторе/просмотре — статьи с этим тегом (поле «Теги»
    // или #тег в тексте) — только из слоёв, доступных этому читателю
    // (см. readerTagKeys), иначе фильтр выдавал бы теги закрытых слоёв.
    const tagKeys = tag ? [store.tagKey(tag)] : null;

    // Один запрос к users.db на весь список вместо одного на статью —
    // см. formatArticleResponse.
    const allUserIds = [];
    articles.forEach((a) => {
      const effId = effectiveAuthorId(a, legacyNameToId);
      if (effId) allUserIds.push(effId);
      (a.co_author_ids || []).forEach((id) => allUserIds.push(id));
    });
    const usersMap = await getUsersByIds(allUserIds);

    const rankCache = new Map();
    const result = [];
    for (const article of articles) {
      const resolved = await articleLayers.resolveArticleLayer(article, req.user);
      if (!resolved) continue;
      if (tagKeys && !tagKeys.some((k) => readerTagKeys(resolved).has(k))) continue;
      result.push(await formatArticleResponse(article, req, usersMap, legacyNameToId, rankCache));
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Витрина статей (Antropedia) — комбинация текстового поиска, фильтров
// (теги/сервер/статус/диапазон дат) и сортировки, с постраничной
// подгрузкой. Зарегистрирован ДО "/articles/:id" — иначе Express принял бы
// "browse" за значение :id и сюда бы запрос вообще не долетал.
router.get('/articles/browse', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const {
      q = '', tag = '', server = '', locked, dateFrom = '', dateTo = '',
      sort = '', limit = 30, offset = 0
    } = req.query;

    const tags = tag ? String(tag).split(',').map((s) => s.trim()).filter(Boolean) : [];
    const lockedFilter = locked === 'true' ? true : locked === 'false' ? false : undefined;

    // Разбор поискового запроса: фразы в кавычках "...", @авторы, #теги и слова
    const parsedQuery = searchService.parseSearchQuery(q);
    const hashKeys = [...parsedQuery.hashKeys];
    const authorTerms = [...parsedQuery.authorTerms];

    let ftsMatches = null;
    if (parsedQuery.hasTextCriteria || authorTerms.length || hashKeys.length) {
      try {
        ftsMatches = await articlesFts.searchFts(parsedQuery);
      } catch (ftsErr) {
        console.error('[articles.routes] Ошибка поиска FTS5:', ftsErr);
      }
    }

    const viewCounts = sort === 'views' ? await social.getAllViewCounts() : null;
    // Теги фильтруем здесь, а не в filterArticles: у каждого читателя свои
    // видимые теги (только с доступных ему слоёв, см. readerTagKeys).
    const targetServer = server || req.query.serverId || '';
    const filtered = store.filterArticles({ parsedQuery, ftsMatches, server: targetServer, locked: lockedFilter, dateFrom, dateTo, sort, viewCounts });
    const tagKeys = tags.map((t) => store.tagKey(t));

    const matchedAuthorIds = authorTerms.length ? await findUserIdsByAuthorTerms(authorTerms) : null;
    const legacyNameToId = await resolveLegacyAuthorIds(filtered.map((a) => a.legacyAuthorName).filter(Boolean));

    // Доступ проверяется ДО среза страницы — иначе total и фактический
    // размер страницы врали бы из-за статей, закрытых по ролям для этого
    // конкретного пользователя (см. комментарий у store.filterArticles).
    const accessible = [];
    for (const article of filtered) {
      const resolved = await articleLayers.resolveArticleLayer(article, req.user);
      if (!resolved) continue;
      if (tagKeys.length && !tagKeys.some((k) => readerTagKeys(resolved).has(k))) continue;
      if (hashKeys.length) {
        const own = [...readerTagKeys(resolved)];
        if (!hashKeys.every((k) => own.some((t) => t.startsWith(k)))) continue;
      }
      if (authorTerms.length) {
        const effId = effectiveAuthorId(article, legacyNameToId);
        const isAuthorMatch = (effId && matchedAuthorIds && matchedAuthorIds.has(effId))
          || (Array.isArray(article.co_author_ids) && matchedAuthorIds && article.co_author_ids.some((id) => matchedAuthorIds.has(id)))
          || (article.legacyAuthorName && authorTerms.some((t) => article.legacyAuthorName.toLowerCase().includes(t)))
          || (resolved.content && authorTerms.some((t) => searchService.textContainsAuthorMention(blocks.documentSearchText(resolved.content), t)));
        if (!isAuthorMatch) continue;
      }
      accessible.push(article);
    }

    const total = accessible.length;
    const limitNum = Math.max(1, Math.min(100, parseInt(limit, 10) || 30));
    const offsetNum = Math.max(0, parseInt(offset, 10) || 0);
    const page = accessible.slice(offsetNum, offsetNum + limitNum);
    const allUserIds = [];
    page.forEach((a) => {
      const effId = effectiveAuthorId(a, legacyNameToId);
      if (effId) allUserIds.push(effId);
      (a.co_author_ids || []).forEach((id) => allUserIds.push(id));
    });
    const usersMap = await getUsersByIds(allUserIds);

    // Лайки/комментарии/просмотры — счётчики на карточках витрины (см.
    // buildCard в public/antropedia.js), одним батч-запросом на всю страницу,
    // а не по одному на статью (см. social.getCountsForSlugs). Реакции —
    // отдельным батчем по той же причине (см. getArticleReactionsForSlugs).
    const slugs = page.map((a) => a.slug);
    const socialCounts = await social.getCountsForSlugs(req.user.id, slugs);
    const reactionsBySlug = await getArticleReactionsForSlugs(slugs, req.user.id);

    const rankCache = new Map();
    const data = [];
    for (const article of page) {
      const formatted = await formatArticleResponse(article, req, usersMap, legacyNameToId, rankCache);
      const counts = socialCounts.get(article.slug) || { likes: 0, comments: 0, liked: false, views: 0 };
      data.push({
        ...formatted,
        likesCount: counts.likes,
        commentsCount: counts.comments,
        liked: counts.liked,
        viewsCount: counts.views,
        reactions: reactionsBySlug.get(article.slug) || []
      });
    }

    res.json({ success: true, data, total, limit: limitNum, offset: offsetNum });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/articles/:id', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, article))) {
      return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
    }
    // ?layer=N — переключатель слоя (см. обсуждение "многослойные статьи",
    // пункт D): читатель просит более нижний слой, чем ему резолвится по
    // умолчанию; formatArticleResponse сам игнорирует значение выше его
    // фактического доступа.
    const requestedLayer = req.query.layer !== undefined ? parseInt(req.query.layer, 10) : undefined;
    const formatted = await formatArticleResponse(article, req, undefined, undefined, undefined, requestedLayer);
    // Реальный счётчик просмотров (см. article_views в connections.js) —
    // сам просмотр этим запросом НЕ засчитывается (см. POST .../view ниже):
    // этот GET дёргает и читалка Antropedia, и редактор при открытии статьи
    // на правку, а редактирование не должно накручивать статистику.
    formatted.viewsCount = await social.getViewCount(article.slug);
    res.json(formatted);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Полный доступный пользователю "стек" слоёв статьи разом — для панели
// "Слои" в редакторе (в отличие от GET /articles/:id?layer=N, который отдаёт
// ОДИН слой за раз для читалки). Недоступные пользователю слои в ответ не
// попадают — тот же принцип, что и в formatArticleResponse/layerOptions.
router.get('/articles/:id/layers', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    const resolved = await articleLayers.resolveArticleLayer(article, req.user);
    if (!resolved) {
      return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
    }
    const reachable = await Promise.all(resolved.accessible.map((i) => resolved.layers[i]).map(async (l) => ({
      ...l,
      content: updateImageUrlsInContent(await gallery.resolveEmbedsInDocument(l.content, req.user), req),
      image: formatImageUrl(l.image, req)
    })));
    res.json({
      usingLayers: Array.isArray(article.layers) && article.layers.length > 0,
      maxIndex: resolved.index,
      layers: reachable
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Засчитать просмотр статьи текущим пользователем — один просмотр на
// пользователя (повторные заходы того же не увеличивают счётчик, см.
// social.recordView), вызывается явно из читалки Antropedia (см.
// openArticleView в public/antropedia.js) сразу после открытия статьи, а не
// автоматически при GET /articles/:id (см. комментарий там же).
router.post('/articles/:id/view', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, article))) {
      return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
    }
    await social.recordView(req.user.id, article.slug);
    res.json({ viewsCount: await social.getViewCount(article.slug) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function ensureContentAudioConvertedToMp3(content) {
  if (!content) return content;
  let doc = content;
  let isStr = false;
  if (typeof doc === 'string') {
    isStr = true;
    try { doc = JSON.parse(doc); } catch (e) { return content; }
  }
  if (!doc || !Array.isArray(doc.blocks)) return content;

  async function checkBlock(b) {
    if (!b) return;
    if (b.type === 'audio' && b.data && typeof b.data.src === 'string') {
      const src = b.data.src.trim();
      if (src.startsWith('/uploads/')) {
        const audioName = src.slice('/uploads/'.length);
        const audioPath = path.join(UPLOADS_DIR, audioName);
        if (fs.existsSync(audioPath)) {
          const conv = await convertToMp3(audioPath);
          b.data.src = `/uploads/${conv.filename}`;
          b.data.format = conv.format;
          b.data.size = conv.size;
        }
      }
    }
    if (b.type === 'columns' && Array.isArray(b.data?.columns)) {
      for (const col of b.data.columns) {
        if (Array.isArray(col.blocks)) {
          for (const cb of col.blocks) await checkBlock(cb);
        }
      }
    }
    if (b.type === 'spoiler-section' && Array.isArray(b.data?.blocks)) {
      for (const sb of b.data.blocks) await checkBlock(sb);
    }
  }

  for (const b of doc.blocks) {
    await checkBlock(b);
  }
  return isStr ? JSON.stringify(doc) : doc;
}

router.post('/articles', auth.authenticateToken, auth.checkApproved, auth.checkNotMuted, async (req, res) => {
  try {
    const { title, content, views, locked, role, roles, tags, image, attachments, server, hub_id, layers } = req.body;
    const desktopPublicationId = req.body.desktop_publication_id;
    if (desktopPublicationId !== undefined && desktopPublicationId !== null
      && (typeof desktopPublicationId !== 'string'
        || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(desktopPublicationId))) {
      return res.status(400).json({ error: 'Некорректный идентификатор публикации Desktop' });
    }

    const returnExistingPublication = () => {
      if (!desktopPublicationId) return false;
      const existing = store.findByDesktopPublicationId(desktopPublicationId);
      if (!existing) return false;
      if (Number(existing.author_id) !== Number(req.user.id)) {
        res.status(409).json({ error: 'Этот идентификатор публикации уже используется другим аккаунтом.' });
        return true;
      }
      res.json({
        id: existing.slug,
        slug: existing.slug,
        updated_at: existing.updated_at,
        existing: true
      });
      return true;
    };

    if (returnExistingPublication()) return;
    if (!title || !String(title).trim()) {
      return res.status(400).json({ error: 'Заголовок статьи обязателен' });
    }
    const hubError = await validateArticleHub(server, hub_id);
    if (hubError) return res.status(400).json({ error: hubError });

    // Слои у совсем новой статьи — своей "уже сохранённой" версии для
    // сравнения нет, поэтому просто каждый присланный слой должен быть под
    // ролью, которая есть у самого создателя (см. canCreateLayerWithRoles).
    let createLayers;
    if (Array.isArray(layers) && layers.length) {
      for (const l of layers) {
        if (!(await articleLayers.canCreateLayerWithRoles({ server: server || null }, req.user, l && l.roles))) {
          return res.status(403).json({ error: 'Нельзя создать слой с ролью, которой у вас нет' });
        }
      }
      // Слой без ролей рядом со слоем с ролями обязан быть явно помечен
      // публичным (см. findAmbiguousPublicLayer) — иначе он тихо открывал бы
      // всю статью любому читателю, несмотря на роль на другом слое.
      const normalized = articleLayers.normalizeLayers(layers);
      const ambiguous = articleLayers.findAmbiguousPublicLayer(normalized);
      if (ambiguous) {
        return res.status(400).json({ error: `Слой "${ambiguous.title || 'без названия'}" без ролей соседствует со слоем, у которого роли есть — отметьте его публичным или задайте ему роли` });
      }
      createLayers = layers;
    }

    if (isLockedWithoutRoles({ locked, roles: roles !== undefined ? roles : role, layers: createLayers })) {
      return res.status(400).json({ error: LOCKED_WITHOUT_ROLES_ERROR });
    }

    const finalContent = await ensureContentAudioConvertedToMp3(content);
    if (returnExistingPublication()) return;

    const article = store.createArticle({
      title, content: finalContent, views, locked, role, roles, tags, image, attachments,
      layers: createLayers,
      _desktop_publication_id: desktopPublicationId || null,
      // Автор — всегда реальный создатель (из токена), а не то, что прислал
      // клиент — поле "Автор" в форме вырезано именно поэтому.
      author_id: req.user.id,
      // Сервер статьи берём только из тела запроса — без фоллбэка на заголовок Host.
      server: server || null,
      hub_id: hub_id || null
    });
    await assignColorsForArticle(article);
    res.json({ id: article.slug, slug: article.slug, updated_at: article.updated_at, existing: false });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/articles/:id', auth.authenticateToken, auth.checkApproved, auth.checkNotMuted, async (req, res) => {
  try {
    const existing = store.getArticle(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, existing))) {
      return res.status(403).json({ error: 'Недостаточно прав для редактирования этой статьи' });
    }
    const legacyNameToId = await resolveLegacyAuthorIds([existing.legacyAuthorName]);
    if (!(await canEditArticle(req.user, existing, effectiveAuthorId(existing, legacyNameToId)))) {
      return res.status(403).json({ error: 'Недостаточно прав для редактирования этой статьи: автор выше вас по иерархии' });
    }

    // Управление авторством — ТОЛЬКО владелец (is_root): он может назначить
    // основного автора и задать полный список соавторов. Для всех остальных
    // author_id/co_author_ids из тела запроса игнорируются (см. ниже).
    let ownerAuthors = null;
    if (req.user.is_root) {
      try {
        ownerAuthors = await parseOwnerAuthorFields(req.body, effectiveAuthorId(existing, legacyNameToId), existing.co_author_ids);
      } catch (e) {
        return res.status(400).json({ error: e.message });
      }
    }

    const effAuthorId = effectiveAuthorId(existing, legacyNameToId);
    const isForeignArticle = !!(effAuthorId && Number(effAuthorId) !== Number(req.user.id) && !req.user.is_root);

    // Если редактируется чужая статья и включена опция "добавить себя как соавтора" —
    // не перезаписываем статью сразу, а создаём заявку на подтверждение автору статьи
    if (isForeignArticle && req.body.add_as_coauthor !== false) {
      const {
        author_id: _ignoredAuthorId,
        desktop_publication_id: _ignoredDesktopPublicationId,
        _desktop_publication_id: _ignoredPrivateDesktopPublicationId,
        ...foreignBodyFields
      } = req.body;
      const srvChanged = Object.prototype.hasOwnProperty.call(foreignBodyFields, 'server') &&
        String(foreignBodyFields.server || '') !== String(existing.server || '');
      const nxtHubId = Object.prototype.hasOwnProperty.call(foreignBodyFields, 'hub_id')
        ? foreignBodyFields.hub_id
        : (srvChanged ? null : existing.hub_id);
      const nxtServerId = Object.prototype.hasOwnProperty.call(foreignBodyFields, 'server') ? foreignBodyFields.server : existing.server;
      const hubErr = await validateArticleHub(nxtServerId, nxtHubId);
      if (hubErr) return res.status(400).json({ error: hubErr });

      const collabReq = await articleCollabStore.createOrUpdateRequest({
        articleSlug: existing.slug,
        articleTitle: foreignBodyFields.title || existing.title || existing.slug,
        authorId: effAuthorId,
        proposerId: req.user.id,
        proposerName: req.user.display_name || req.user.username,
        proposedData: {
          ...foreignBodyFields,
          server: nxtServerId,
          hub_id: nxtHubId
        },
        comment: req.body.collab_comment || null
      });

      try {
        await userNotifications.create(effAuthorId, {
          type: 'collab_request',
          actorId: req.user.id,
          actorName: req.user.display_name || req.user.username,
          targetType: 'article',
          targetId: existing.slug,
          targetTitle: existing.title || existing.slug,
          excerpt: 'Предложил обновление статьи и добавление себя в соавторы'
        });
      } catch (err) {
        console.error('Ошибка отправки уведомления автору:', err);
      }

      return res.json({
        status: 'pending_approval',
        pending_approval: true,
        message: 'Правки и заявка на соавторство отправлены автору статьи на подтверждение',
        slug: existing.slug,
        requestId: collabReq.id
      });
    }

    let coAuthorIds = existing.co_author_ids || [];
    if (ownerAuthors) {
      coAuthorIds = ownerAuthors.co_author_ids;
    } else if (existing.author_id && req.user.id !== existing.author_id && req.body.add_as_coauthor !== false) {
      if (!coAuthorIds.includes(req.user.id)) {
        coAuthorIds = [...coAuthorIds, req.user.id];
      }
    }

    // Статья без автора (легаси — до появления author_id, или без резолвящегося
    // legacyAuthorName): "усыновляем" её при первом же сохранении, иначе
    // author_id остался бы null навсегда (store.updateArticle обычно его не
    // трогает). Если legacy-имя всё же сматчилось на реального пользователя —
    // восстанавливаем историческое авторство, а не переписываем на текущего
    // редактора. author_id берётся из req.body только для владельца (см.
    // ownerAuthors выше) — иначе единственный источник здесь этот
    // вычисленный claimedAuthorId.
    let claimedAuthorId;
    if (ownerAuthors && ownerAuthors.author_id !== null) {
      claimedAuthorId = ownerAuthors.author_id;
    } else if (!existing.author_id) {
      if (existing.legacyAuthorName) {
        claimedAuthorId = legacyNameToId.get(existing.legacyAuthorName) || req.user.id;
      } else {
        claimedAuthorId = req.user.id;
      }
    }

    const {
      author_id: _ignoredAuthorId,
      desktop_publication_id: _ignoredDesktopPublicationId,
      _desktop_publication_id: _ignoredPrivateDesktopPublicationId,
      ...bodyFields
    } = req.body;
    const serverChanged = Object.prototype.hasOwnProperty.call(bodyFields, 'server') &&
      String(bodyFields.server || '') !== String(existing.server || '');
    const nextHubId = Object.prototype.hasOwnProperty.call(bodyFields, 'hub_id')
      ? bodyFields.hub_id
      : (serverChanged ? null : existing.hub_id);
    const nextServerId = Object.prototype.hasOwnProperty.call(bodyFields, 'server') ? bodyFields.server : existing.server;
    const hubError = await validateArticleHub(nextServerId, nextHubId);
    if (hubError) return res.status(400).json({ error: hubError });

    // Многослойность (см. src/services/article-layers.js): клиент присылает
    // только слои от 0 до своего резолвнутого максимума (ровно то, что сам
    // видел через GET) — что физически лежит ВЫШЕ, он никогда не получал и
    // прислать не мог; mergeLayersUpdate сохраняет это как есть, а не
    // затирает. Новые слои сверх своего максимума разрешены, только если
    // их роли — те, что есть у самого запросившего (см. canCreateLayerWithRoles).
    if (Array.isArray(bodyFields.layers)) {
      const merge = await articleLayers.mergeLayersUpdate(existing, req.user, bodyFields.layers);
      if (merge.error) {
        return res.status(403).json({ error: merge.error });
      }
      bodyFields.layers = merge.layers;
    }

    const rolesAfter = bodyFields.roles !== undefined ? bodyFields.roles
      : bodyFields.role !== undefined ? bodyFields.role
      : existing.roles;
    if (isLockedWithoutRoles({
      locked: bodyFields.locked !== undefined ? !!bodyFields.locked : existing.locked,
      roles: Array.isArray(rolesAfter) ? rolesAfter : (rolesAfter ? [rolesAfter] : []),
      layers: bodyFields.layers !== undefined ? bodyFields.layers : existing.layers
    })) {
      return res.status(400).json({ error: LOCKED_WITHOUT_ROLES_ERROR });
    }

    if (bodyFields.content !== undefined) {
      bodyFields.content = await ensureContentAudioConvertedToMp3(bodyFields.content);
    }

    const updated = store.updateArticle(req.params.id, {
      ...bodyFields,
      hub_id: nextHubId,
      co_author_ids: coAuthorIds,
      ...(claimedAuthorId !== undefined ? { author_id: claimedAuthorId } : {})
    });
    await assignColorsForArticle(updated);
    res.json({ updated: 1, slug: updated.slug, updated_at: updated.updated_at });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/articles/:id', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const existing = store.getArticle(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, existing))) {
      return res.status(403).json({ error: 'Недостаточно прав для удаления этой статьи' });
    }
    const legacyNameToId = await resolveLegacyAuthorIds([existing.legacyAuthorName]);
    if (!(await canDeleteArticle(req.user, { author_id: effectiveAuthorId(existing, legacyNameToId) }))) {
      return res.status(403).json({ error: 'Недостаточно прав для удаления этой статьи: автор выше вас по иерархии админов' });
    }

    // Файл перемещается в content/.trash/, а не удаляется безвозвратно.
    const deleted = store.deleteArticle(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Article not found' });
    }
    res.json({ deleted: 1 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// === Заявки на соавторство и обновление статей ===

// GET /api/articles/:slug/collab-requests
router.get('/articles/:slug/collab-requests', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const existing = store.getArticle(req.params.slug);
    if (!existing) return res.status(404).json({ error: 'Article not found' });
    const legacyNameToId = await resolveLegacyAuthorIds([existing.legacyAuthorName]);
    const effAuthorId = effectiveAuthorId(existing, legacyNameToId);

    const isAuthor = effAuthorId && Number(effAuthorId) === Number(req.user.id);
    const isRoot = !!req.user.is_root;
    const allReqs = await articleCollabStore.listPendingForArticle(existing.slug);

    if (!isAuthor && !isRoot) {
      return res.json({ requests: allReqs.filter((r) => r.proposer_id === req.user.id) });
    }
    res.json({ requests: allReqs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/articles/:slug/collab-requests/:id/approve
router.post('/articles/:slug/collab-requests/:id/approve', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const result = await articleCollabStore.approveRequest(req.params.id, req.user);
    await assignColorsForArticle(result.article);
    res.json({ success: true, message: 'Обновление статьи утверждено, соавтор добавлен' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// POST /api/articles/:slug/collab-requests/:id/decline
router.post('/articles/:slug/collab-requests/:id/decline', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    await articleCollabStore.declineRequest(req.params.id, req.user, req.body.comment || null);
    res.json({ success: true, message: 'Заявка отклонена' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Маршрут для поиска статей
router.get('/search-articles', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const { q, limit = 50, offset = 0 } = req.query;
    if (!q || q.trim().length === 0) {
      return res.status(400).json({ error: 'Search query is required' });
    }

    const { rows, total } = store.searchArticles(q, { limit: parseInt(limit), offset: parseInt(offset) });

    const data = [];
    for (const article of rows) {
      // Закрытые по ролям статьи не должны находиться поиском для тех, у кого нет доступа
      if (!(await canAccessArticle(req.user, article))) continue;
      data.push(await formatArticleResponse(article, req));
    }

    res.json({
      success: true,
      data,
      total,
      limit: parseInt(limit),
      offset: parseInt(offset),
      query: q
    });
  } catch (error) {
    console.error('Search error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Backlinks — статьи, ссылающиеся на данную через wiki-ссылку [подпись]((slug)) (используется
// панелью обратных ссылок редактора, см. Этап 4).
// Источники фильтруются по доступу ТЕКУЩЕГО читателя (раньше — не
// фильтровались: заголовок статьи, которую самому читателю видеть не
// положено, мог засветиться в панели бэклинков; см. обсуждение "многослойные
// статьи"), а заголовок каждого источника — с его резолвнутого для этого
// читателя слоя, а не верхнеуровневый.
router.get('/articles/:id/backlinks', optionalAuth, async (req, res) => {
  try {
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (req.user) {
      if (!(await canAccessArticle(req.user, article))) {
        return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
      }
    } else {
      const publicResolved = articleLayers.resolvePublicArticleLayers(article);
      if (!publicResolved) {
        return res.status(404).json({ error: 'Article not found' });
      }
    }
    const sources = store.getBacklinks(req.params.id);
    const result = [];
    for (const source of sources) {
      const resolved = req.user
        ? await articleLayers.resolveArticleLayer(source, req.user)
        : articleLayers.resolvePublicArticleLayers(source);
      if (!resolved) continue;
      result.push({ slug: source.slug, title: resolved.layer.title || source.title || source.slug });
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Зоны и метки интерактивных карт, ведущие в эту статью («зона на карте X
// ведёт сюда») — рядом с обычными backlinks. Только то, что видно этому
// читателю (см. mapAccess.articleRefsFor).
router.get('/articles/:id/map-refs', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, article))) {
      return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
    }
    const all = await mapAccess.articleRefsFor(req.user);
    const result = [];
    for (const { map, refs } of all) {
      const items = refs.get(article.slug);
      if (!items) continue;
      result.push({ mapId: map.id, mapTitle: map.title, serverName: await mapAccess.getServerName(map.serverId), items });
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- Реакции (эмодзи/стикером) — общая логика для статьи целиком и
// для отдельных комментариев, см. таблицу reactions в src/db/connections.js
// и toggleReaction/getReactionsForTargets в social-store.js. ----------

// Довешивает картинку/имя набора (см. stickers.resolveCodes) на "голые"
// {shortcode, count, reacted} из social-store и отбрасывает реакции на
// шорткод, который с тех пор перестал существовать/подтверждаться (набор
// удалили или разжаловали из approved уже после того, как реакцию
// поставили) — показывать их как картинку нечем.
async function resolveReactions(raw) {
  const stickerMeta = await stickers.resolveCodes(raw.map((r) => r.shortcode));
  return raw
    .map((r) => ({ ...r, ...stickerMeta.get(r.shortcode) }))
    .filter((r) => r.url);
}

async function getArticleReactions(slug, userId) {
  const map = await social.getReactionsForTargets('article', [slug], userId);
  return resolveReactions(map.get(String(slug)) || []);
}

// Батчем на всю страницу витрины (см. GET /articles/browse) — та же
// экономия походов в БД, что и attachCommentReactions ниже, просто по
// article_slug вместо id комментария. Возвращает Map<slug, reactions[]>.
async function getArticleReactionsForSlugs(slugs, userId) {
  const result = new Map();
  if (!slugs.length) return result;
  const map = await social.getReactionsForTargets('article', slugs, userId);
  const stickerMeta = await stickers.resolveCodes([...map.values()].flat().map((r) => r.shortcode));
  slugs.forEach((slug) => {
    const raw = map.get(String(slug)) || [];
    result.set(slug, raw.map((r) => ({ ...r, ...stickerMeta.get(r.shortcode) })).filter((r) => r.url));
  });
  return result;
}

// Батчем на весь список комментариев страницы — та же экономия походов в
// БД, что и attachStickersToItems: одним запросом реакции на все id сразу,
// одним resolveCodes — картинки на все встретившиеся шорткоды сразу.
async function attachCommentReactions(comments, userId) {
  if (!comments.length) return comments;
  const map = await social.getReactionsForTargets('comment', comments.map((c) => c.id), userId);
  const stickerMeta = await stickers.resolveCodes([...map.values()].flat().map((r) => r.shortcode));
  return comments.map((c) => {
    const raw = map.get(String(c.id)) || [];
    const reactions = raw.map((r) => ({ ...r, ...stickerMeta.get(r.shortcode) })).filter((r) => r.url);
    return { ...c, reactions, authorAvatar: getAvatarUrl(c.userId) };
  });
}

// Упоминания @пользователь в комментариях -> {имя: id} (см. mentions.js) —
// клиент делает из них ссылки на профиль.
async function attachCommentExtras(comments, userId) {
  return mentions.attachMentions(await attachCommentReactions(comments, userId));
}

// Лайки статьи — count + "лайкнул ли её я" одним ответом (см. панель
// лайка/комментариев под статьёй в public/antropedia.js).
router.get('/articles/:id/likes', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, article))) {
      return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
    }
    res.json(await social.getLikeSummary(req.params.id, req.user.id));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Поставить/снять лайк — один лайк на пользователя на статью (см.
// social-store.toggleLike).
router.post('/articles/:id/likes/toggle', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, article))) {
      return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
    }
    res.json(await social.toggleLike(req.user.id, req.params.id));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Реакции на статью целиком — рядом с лайком, но эмодзи/стикером из
// добавленных себе наборов (см. панель реакций в public/antropedia.js).
router.get('/articles/:id/reactions', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, article))) {
      return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
    }
    res.json({ reactions: await getArticleReactions(req.params.id, req.user.id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/articles/:id/reactions/toggle', auth.authenticateToken, auth.checkApproved, auth.checkNotMuted, async (req, res) => {
  try {
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, article))) {
      return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
    }
    const shortcode = String(req.body.shortcode || '');
    if (!(await stickers.canUseShortcode(req.user.id, shortcode))) {
      return res.status(400).json({ error: 'Этот стикер недоступен — набор не найден или ещё не подтверждён модератором' });
    }
    await social.toggleReaction(req.user.id, 'article', req.params.id, shortcode);
    res.json({ reactions: await getArticleReactions(req.params.id, req.user.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Комментарии статьи — видит любой, кому доступна сама статья.
router.get('/articles/:id/comments', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, article))) {
      return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
    }
    // attachStickersToItems достраивает поле `.stickers` на каждый
    // комментарий (URL картинок для использованных в тексте шорткодов
    // ":slug:alias:") — см. комментарий в начале stickers-store.js.
    // parentId (см. rowToComment в social-store.js) группируется в дерево
    // "комментарий + ответы" уже на клиенте (см. renderComments в
    // public/antropedia.js) — плоский список проще было бы разбить пополам,
    // чем удобно постранично подгружать вложенные ответы, а их пока и так
    // мало на статью.
    const comments = await social.listComments(req.params.id);
    const withStickers = await stickers.attachStickersToItems(comments);
    res.json(await attachCommentExtras(withStickers, req.user.id));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Добавить комментарий — автор берётся из токена (req.user), а не из тела
// запроса, тем же приёмом, что sender в messages.routes.js.
router.post('/articles/:id/comments', auth.authenticateToken, auth.checkApproved, auth.checkNotMuted, async (req, res) => {
  try {
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, article))) {
      return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
    }
    // Проверяем шорткоды стикеров ДО сохранения — иначе можно было бы
    // руками вписать шорткод чужого/неподтверждённого набора мимо пикера.
    await stickers.validateContentForPosting(req.user.id, req.body.content);

    // parentId — ответ на комментарий (см. "Ответить" в public/antropedia.js).
    // Один уровень вложенности, как в YouTube: ответ на чужой ОТВЕТ
    // подшивается к тому же родителю, а не плодит цепочку — иначе пришлось
    // бы рекурсивно отрисовывать сколь угодно глубокое дерево.
    let parentId = req.body.parentId ? Number(req.body.parentId) : null;
    const parentAuthorIds = [];
    if (parentId) {
      const parent = await social.getComment(parentId);
      if (!parent || parent.slug !== req.params.id) {
        return res.status(400).json({ error: 'Комментарий, на который вы отвечаете, не найден' });
      }
      parentAuthorIds.push(parent.userId);
      if (parent.parentId) {
        const top = await social.getComment(parent.parentId);
        if (top) parentAuthorIds.push(top.userId);
        parentId = parent.parentId;
      }
    }

    const authorName = req.user.display_name || req.user.username;
    const comment = await social.addComment(req.user.id, authorName, req.params.id, req.body.content, parentId);
    const [withStickers] = await stickers.attachStickersToItems([comment]);
    const [withReactions] = await attachCommentExtras([withStickers], req.user.id);
    res.status(201).json(withReactions);

    // Ответ автору ветки, автору ответа и @упоминания — после ответа клиенту, не задерживая его.
    userNotifications.notifyAboutComment({
      actor: req.user,
      comment,
      parentAuthorIds,
      targetType: 'article',
      targetId: article.slug || req.params.id,
      titleFor: async (user) => {
        const resolved = await articleLayers.resolveArticleLayer(article, user);
        return resolved ? (resolved.layer.title || article.title || article.slug) : null;
      }
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Поставить/снять реакцию на комментарий — тот же shortcode/toggle, что и
// на статью целиком, но target_type='comment' (см. toggleReaction в
// social-store.js).
router.post('/articles/:id/comments/:commentId/reactions/toggle', auth.authenticateToken, auth.checkApproved, auth.checkNotMuted, async (req, res) => {
  try {
    const comment = await social.getComment(req.params.commentId);
    if (!comment || comment.slug !== req.params.id) {
      return res.status(404).json({ error: 'Комментарий не найден' });
    }
    const article = store.getArticle(req.params.id);
    if (!article) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, article))) {
      return res.status(403).json({ error: 'Доступ к этой статье ограничен' });
    }
    const shortcode = String(req.body.shortcode || '');
    if (!(await stickers.canUseShortcode(req.user.id, shortcode))) {
      return res.status(400).json({ error: 'Этот стикер недоступен — набор не найден или ещё не подтверждён модератором' });
    }
    await social.toggleReaction(req.user.id, 'comment', req.params.commentId, shortcode);
    const map = await social.getReactionsForTargets('comment', [req.params.commentId], req.user.id);
    res.json({ reactions: await resolveReactions(map.get(String(req.params.commentId)) || []) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Удалить комментарий — свой собственный, либо (как и удаление самой
// статьи) модератор выше автора комментария по иерархии, либо владелец —
// переиспользуем canDeleteArticle, подставив автора комментария вместо
// автора статьи.
router.delete('/articles/:id/comments/:commentId', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const comment = await social.getComment(req.params.commentId);
    if (!comment || comment.slug !== req.params.id) {
      return res.status(404).json({ error: 'Комментарий не найден' });
    }

    const isOwn = comment.userId === req.user.id;
    if (!isOwn && !(await canDeleteArticle(req.user, { author_id: comment.userId }))) {
      return res.status(403).json({ error: 'Недостаточно прав для удаления этого комментария' });
    }

    const removed = await social.deleteCommentCascade(req.params.commentId);
    if (!removed) {
      return res.status(404).json({ error: 'Комментарий не найден' });
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Облегчённый индекс статей (без содержимого) — для автодополнения
// wiki-ссылок, проверки "существует ли статья" в редакторе и авто-подписи
// пустых wiki-ссылок ("[]((slug))" — см. blocks-renderer.js) заголовком,
// резолвнутым под конкретного читателя (title здесь — с ЕГО слоя, а не
// верхнеуровневый article.title, см. src/services/article-layers.js).
//
// Раньше отдавался плоский список только доступных статей — недоступная
// статья и вовсе не существующая выглядели на клиенте одинаково ("статьи
// ещё нет"). Теперь отдельно перечисляются slug'и статей, которые
// существуют, но не открыты ни на одном слое ЭТОМУ читателю — сами по себе,
// без заголовка (иначе он утёк бы в подпись "[не доступно]"), чтобы клиент
// мог отличить [не доступно] от настоящего "статьи не существует".
router.get('/articles-index', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const accessible = [];
    const restrictedSlugs = [];
    for (const article of store.listArticles()) {
      const resolved = await articleLayers.resolveArticleLayer(article, req.user);
      if (!resolved) {
        restrictedSlugs.push(article.slug);
        continue;
      }
      accessible.push({
        slug: article.slug,
        title: resolved.layer.title || article.title || article.slug,
        tags: articleLayers.readerTags(resolved).own
      });
    }
    res.json({ accessible, restrictedSlugs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Список тегов доступных статей + цвет каждого. Теги, у которых цвета ещё нет
// (в том числе все уже существовавшие до появления цветов), получают
// случайный и сохраняют его — см. src/services/tag-colors.js.
async function collectTagsWithColors(articles, tagsOf) {
  const list = store.collectTags(articles, tagsOf);
  const colors = await tagColors.ensureColors(list.map((t) => ({ key: t.key, name: t.tag })));
  return list.map((t) => ({ tag: t.tag, count: t.count, color: (colors.get(t.key) || {}).color || null }));
}

// Доступные читателю статьи и функция «какие теги у статьи видит этот
// читатель» (только с его слоёв, см. articleLayers.readerTags) — для списка
// тегов и смены цвета тега.
async function readerTagIndex(user) {
  const articles = [];
  const bySlug = new Map();
  for (const article of store.listArticles()) {
    const resolved = await articleLayers.resolveArticleLayer(article, user);
    if (!resolved) continue;
    articles.push(article);
    bySlug.set(article.slug, articleLayers.readerTags(resolved));
  }
  return { articles, tagsOf: (a) => bySlug.get(a.slug) || { own: [], hash: [] } };
}

// Новому тегу статьи цвет выдаётся сразу при сохранении: тег, впервые
// появившийся в этой статье ("тег-родитель"), получает случайный цвет, а все
// последующие теги с тем же названием — уже выданный. Ошибка здесь не должна
// ронять сохранение самой статьи.
async function assignColorsForArticle(article) {
  try {
    const list = store.collectTags([article]);
    await tagColors.ensureColors(list.map((t) => ({ key: t.key, name: t.tag })));
  } catch (err) {
    console.error('[tags] Не удалось выдать цвет тегам статьи:', err.message);
  }
}

// Глобальный список всех тегов — без дублей (регистр и ведущий "#" не
// различаются), с числом статей и цветом у каждого тега. Учитываются и теги из поля
// "Теги", и #хэштеги в тексте статей; берутся только статьи, доступные
// текущему пользователю (так же, как в articles-index и графе), чтобы список
// не выдавал теги закрытых от него статей. Используется вкладкой "Теги".
router.get('/tags', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const { articles: accessible, tagsOf } = await readerTagIndex(req.user);
    res.json(await collectTagsWithColors(accessible, tagsOf));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/tags/color { tag, color } или { tags: [...], color } — сменить цвет одного
// или нескольких тегов на собственный (#rrggbb). Цвет один на тег во всей системе:
// граф и вкладка "Теги" сразу показывают новый цвет всем.
router.put('/tags/color', auth.authenticateToken, auth.checkApproved, auth.checkNotMuted, async (req, res) => {
  try {
    const { tag, tags, color } = req.body || {};
    if (!tagColors.HEX_RE.test(String(color || ''))) {
      return res.status(400).json({ error: 'Цвет должен быть в формате #rrggbb' });
    }

    const targetTags = Array.isArray(tags) ? tags : (tag != null ? [tag] : []);
    if (!targetTags.length) return res.status(400).json({ error: 'Не указан тег' });

    const { articles: accessible, tagsOf } = await readerTagIndex(req.user);
    const existingTags = store.collectTags(accessible, tagsOf);
    const existingByKey = new Map(existingTags.map((t) => [t.key, t]));

    const updated = [];
    for (const raw of targetTags) {
      const key = store.tagKey(raw);
      if (!key) continue;
      const existing = existingByKey.get(key);
      const name = existing ? existing.tag : String(raw).replace(/^#+/, '').trim();
      const saved = await tagColors.setColor(key, name, color);
      updated.push({ tag: name, color: saved });
    }

    if (!updated.length) {
      return res.status(404).json({ error: 'Таких тегов не найдено' });
    }

    // Обратная совместимость для одиночного запроса { tag, color }
    if (tag && !Array.isArray(tags)) {
      return res.json({ tag: updated[0].tag, color: updated[0].color });
    }

    res.json({ success: true, tags: updated, color });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/tags { tags: [...] } или POST /api/tags/delete { tags: [...] } —
// удалить тег(и) из всех статей и удалить их записи цветов из базы данных.
async function handleDeleteTags(req, res) {
  try {
    const rawTags = Array.isArray(req.body?.tags)
      ? req.body.tags
      : (req.body?.tag ? [req.body.tag] : []);
    if (!rawTags.length) {
      return res.status(400).json({ error: 'Не указаны теги для удаления' });
    }

    const keys = rawTags.map((t) => store.tagKey(t)).filter(Boolean);
    if (!keys.length) {
      return res.status(400).json({ error: 'Некорректные названия тегов' });
    }

    const result = store.deleteTags(keys);
    await tagColors.deleteColors(keys);

    res.json({
      success: true,
      affectedArticles: result.affectedArticles,
      affectedSlugs: result.affectedSlugs,
      deletedTags: result.removedTags
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

router.delete('/tags', auth.authenticateToken, auth.checkApproved, auth.checkNotMuted, handleDeleteTags);
router.post('/tags/delete', auth.authenticateToken, auth.checkApproved, auth.checkNotMuted, handleDeleteTags);

// Данные для графа связей: статьи (узлы) + wiki-ссылки между ними (рёбра).
//
// Статья, которая СУЩЕСТВУЕТ, но не открыта этому читателю ни на одном
// слое, теперь не пропадает из графа молча (как было раньше), а появляется
// узлом-заглушкой (locked:true, без title/server/tags — сам факт связи
// видно, содержание и даже название — нет, см. обсуждение "многослойные
// статьи", пункт C). Ссылка на статью, которой вообще не существует,
// по-прежнему не создаёт ни узла, ни ребра.
router.get('/articles-graph', auth.authenticateToken, auth.checkApproved, async (req, res) => {
  try {
    const all = store.listArticles();
    const allSlugs = new Set(all.map((a) => a.slug));

    const accessible = [];
    const resolvedBySlug = new Map();
    for (const article of all) {
      const resolved = await articleLayers.resolveArticleLayer(article, req.user);
      if (!resolved) continue;
      accessible.push(article);
      resolvedBySlug.set(article.slug, resolved);
    }
    const slugs = new Set(accessible.map(a => a.slug));

    // server — для клиентского фильтра графа (выбор сервера), см.
    // public/graph-view.js.
    // tags — для поиска по #тегу в графе: объединяем теги из поля «Теги» и
    // #хэштеги прямо в тексте (Obsidian-стиль) — только со слоёв, доступных
    // этому читателю (см. articleLayers.readerTags), иначе теги закрытых
    // слоёв были бы спойлером.
    // Теги узла нормализованы (store.tagKey) и идут в порядке: сначала из поля
    // "Теги", затем #хэштеги из текста — ПЕРВЫЙ из них определяет цвет узла на
    // клиенте (tagColors ниже, см. renderGraph в public/graph-view.js).
    // title — с резолвнутого ДЛЯ ЭТОГО читателя слоя, а не верхнеуровневый.
    // Теги узла — только с доступных читателю слоёв (см. readerTags).
    const tagsBySlug = new Map(accessible.map((a) => [a.slug, articleLayers.readerTags(resolvedBySlug.get(a.slug))]));
    const nodes = accessible.map(a => {
      const t = tagsBySlug.get(a.slug);
      const ownTags = t.own.map(x => store.tagKey(x));
      const hashtags = t.hash.map(x => store.tagKey(x));
      return {
        slug: a.slug,
        title: resolvedBySlug.get(a.slug).layer.title || a.title || a.slug,
        server: a.server ?? null,
        tags: [...new Set([...ownTags, ...hashtags])].filter(Boolean)
      };
    });
    const tagList = store.collectTags(accessible, (a) => tagsBySlug.get(a.slug));
    const colorMap = await tagColors.ensureColors(tagList.map((t) => ({ key: t.key, name: t.tag })));
    const tagColorsOut = {};
    colorMap.forEach((v, key) => { tagColorsOut[key] = { name: v.name, color: v.color }; });

    const edges = [];
    const ghostSlugs = new Set();
    for (const article of accessible) {
      for (const target of store.extractWikiLinks(article)) {
        if (target === article.slug) continue;
        if (slugs.has(target)) {
          edges.push({ from: article.slug, to: target });
        } else if (allSlugs.has(target)) {
          edges.push({ from: article.slug, to: target });
          ghostSlugs.add(target);
        }
        // иначе — ссылка на несуществующую статью: ни узла, ни ребра, как и раньше.
      }
    }
    ghostSlugs.forEach((slug) => {
      nodes.push({ slug, title: null, server: null, tags: [], locked: true });
    });

    // Карты — отдельные узлы (kind 'map'), связанные со статьями, в которые
    // ведут их видимые читателю зоны и метки. slug узла — "map:<id>", чтобы
    // не пересечься со slug статьи; клиент по kind открывает карту.
    for (const { map, refs } of await mapAccess.articleRefsFor(req.user)) {
      const targets = [...refs.keys()].filter((s) => slugs.has(s));
      if (!targets.length) continue;
      const mapSlug = `map:${map.id}`;
      nodes.push({ slug: mapSlug, kind: 'map', mapId: map.id, title: map.title, server: map.serverId ?? null, tags: [] });
      targets.forEach((to) => edges.push({ from: mapSlug, to }));
    }

    res.json({ nodes, edges, tagColors: tagColorsOut });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Сводка для дашборда: пользователи, сообщения мессенджера, комментарии
// статей Antropedia (отдельная статистика) и свежие события для ленты
// "Последняя активность". Здесь
// (рядом с articles-graph), а не в отдельном роутере, потому что комментарии
// нужно отфильтровать по canAccessArticle — иначе текст комментариев к
// закрытым статьям утёк бы на дашборд тем, кому сама статья недоступна.
async function handleDashboardSummary(req, res) {
  try {
    const [users, messenger, comments, galleryWorks] = await Promise.all([
      dashboardStats.getUsersSummary(5),
      dashboardStats.getMessengerSummary(3),
      dashboardStats.getCommentsSummary(50),
      gallery.listWorks(null, { limit: 1 }).catch(() => ({ total: 0 }))
    ]);

    const allArticles = store.listArticles();
    const articlesBySlug = new Map(allArticles.map((a) => [a.slug, a]));

    // Счётчики статей и тегов — по ВСЕМ статьям и слоям, без учёта прав
    // читателя: это статистика, и она должна быть одинаковой у всех (раньше
    // клиент считал их по /api/articles и /api/tags, уже отфильтрованным по
    // доступу, и у пользователя без доступа к статье цифры были меньше).
    // Наружу уходят только числа — ни названий, ни тегов закрытых статей.
    // Дни — по UTC, как у сообщений (см. getMessengerSummary).
    const todayUtc = new Date().toISOString().slice(0, 10);
    const articleDays = [];
    for (let i = 6; i >= 0; i--) {
      articleDays.push(new Date(Date.now() - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
    }
    const articlesDaily = articleDays.map(() => 0);
    let articlesTrend = 0;
    for (const a of allArticles) {
      const d = new Date(a.created_at);
      if (Number.isNaN(d.getTime())) continue;
      const day = d.toISOString().slice(0, 10);
      if (day === todayUtc) articlesTrend += 1;
      const idx = articleDays.indexOf(day);
      if (idx >= 0) articlesDaily[idx] += 1;
    }
    const tagsTotal = store.collectTags(allArticles, (a) => {
      const layers = articleLayers.getEffectiveLayers(a);
      return articleLayers.readerTags({ layers, accessible: layers.map((_, i) => i) });
    }).length;

    // Комментарии удалённых статей остаются в БД — в счётчик не берём.
    let commentsTotal = 0;
    let commentsTrend = 0;
    let commentedArticles = 0;
    for (const row of comments.perArticle) {
      if (!articlesBySlug.has(row.slug)) continue;
      commentsTotal += row.total;
      commentsTrend += row.today;
      commentedArticles += 1;
    }

    const recentComments = [];
    const accessBySlug = new Map();
    for (const c of comments.recent) {
      if (recentComments.length >= 5) break;
      const article = articlesBySlug.get(c.slug);
      if (!article) continue;
      if (!accessBySlug.has(c.slug)) accessBySlug.set(c.slug, await canAccessArticle(req.user, article));
      if (!accessBySlug.get(c.slug)) continue;
      recentComments.push({ ...c, articleTitle: article.title });
    }

    res.json({
      articles: { total: allArticles.length, trend: articlesTrend, daily: articlesDaily },
      tags: { total: tagsTotal },
      users: { total: users.total, trend: users.trend },
      messages: {
        total: messenger.total,
        trend: messenger.trend,
        daily: messenger.daily
      },
      comments: {
        total: commentsTotal,
        trend: commentsTrend,
        articles: commentedArticles
      },
      gallery: {
        total: (galleryWorks && typeof galleryWorks.total === 'number') ? galleryWorks.total : 0
      },
      recent: {
        users: users.recent,
        messages: messenger.recent,
        comments: recentComments
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

router.get('/dashboard-summary', auth.authenticateToken, auth.checkApproved, handleDashboardSummary);
router.get('/dashboard/stats', auth.authenticateToken, auth.checkApproved, handleDashboardSummary);

// Переименование статьи: меняет заголовок и slug, автоматически обновляет
// wiki-ссылки на неё в остальных статьях.
router.put('/articles/:id/rename', auth.authenticateToken, auth.checkApproved, auth.checkNotMuted, async (req, res) => {
  try {
    const { title } = req.body;
    if (!title || !String(title).trim()) {
      return res.status(400).json({ error: 'Новый заголовок обязателен' });
    }

    const existing = store.getArticle(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Article not found' });
    }
    if (!(await canAccessArticle(req.user, existing))) {
      return res.status(403).json({ error: 'Недостаточно прав для переименования этой статьи' });
    }
    const legacyNameToId = await resolveLegacyAuthorIds([existing.legacyAuthorName]);
    if (!(await canEditArticle(req.user, existing, effectiveAuthorId(existing, legacyNameToId)))) {
      return res.status(403).json({ error: 'Недостаточно прав для переименования этой статьи: автор выше вас по иерархии' });
    }

    const result = store.renameArticle(req.params.id, title);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
