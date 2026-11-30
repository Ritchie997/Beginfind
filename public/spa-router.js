// spa-router.js - Updated SPA router with proper partial loading

// Окна поверх страницы и кнопка «Назад» (браузерная и системная на
// телефоне). Открытое окно добавляет запись в историю (адрес тот же), и
// «Назад» закрывает его, а не уводит со страницы и не закрывает сайт.
//   const id = modalHistory.open(() => закрытьБезИстории());
//   …закрыли кнопкой/крестиком → modalHistory.close(id) (уберёт запись).
window.modalHistory = {
  stack: [],
  ignorePops: 0,
  _popWaiters: [],
  // url — адрес, который окно показывает в строке браузера (например,
  // /gallery/:id для просмотра работы); «Назад» вернёт прежний адрес.
  open(close, url) {
    const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    this.stack.push({ id, close });
    const push = () => {
      if (!this.stack.some((m) => m.id === id)) return; // окно уже закрыли
      history.pushState({ ...(history.state || {}), modalId: id }, '', url || window.location.href);
    };
    // Окно открыли, пока идёт переход (например, редактор карты при загрузке
    // спрашивает про черновик): адрес новой страницы роутер запишет только
    // в конце перехода — запись окна должна лечь поверх неё, а не под неё.
    if (spaRouter && spaRouter.loading) spaRouter.afterNavigate(push);
    else push();
    return id;
  },
  // Окно закрыли сами (не «Назад») — убираем его запись из истории.
  // Promise — когда history.back() уже отработал: кто сразу после закрытия
  // переходит на другую страницу (pushState), должен дождаться его, иначе
  // запоздалый back() откатит уже новую запись.
  close(id) {
    const i = this.stack.findIndex((m) => m.id === id);
    if (i < 0) return Promise.resolve();
    this.stack.splice(i, 1);
    if (!(history.state && history.state.modalId === id)) return Promise.resolve();
    this.ignorePops++;
    return new Promise((resolve) => {
      // Страховка: popstate может и не прийти (например, запись уже сняли).
      const timer = setTimeout(done, 500);
      function done() { clearTimeout(timer); resolve(); }
      this._popWaiters.push(done);
      history.back();
    });
  },
  // Из popstate: true — «Назад» обработано (закрыто окно или это наш же
  // history.back() из close()), навигацию делать не нужно.
  handlePop() {
    if (this.ignorePops > 0) {
      this.ignorePops--;
      const waiter = this._popWaiters.shift();
      if (waiter) waiter();
      return true;
    }
    const top = this.stack.pop();
    if (!top) return false;
    try { top.close(); } catch (e) { /* окно уже убрано со страницы */ }
    return true;
  }
};

class SPARouter {
  constructor() {
    this.routes = {
      '/': this.loadDashboard,
      '/dashboard': this.loadDashboard,
      '/antropedia': this.loadAntropedia,
      // /gallery/:id — та же страница + сразу открытый просмотр работы
      // (см. resolveRouteKey, id кладётся в this.galleryWorkId).
      '/gallery': this.loadGallery,
      '/articles': this.loadArticles,
      '/tags': this.loadTags,
      '/stickers': this.loadStickers,
      '/feedback': this.loadFeedback,
      '/servers': this.loadServers,
      '/pending-users': this.loadPendingUsers,
      '/users': this.loadUsersList,
      '/settings': this.loadSettings,
      '/profile': this.loadProfile,
      // Интерактивные карты (public/maps/*): /map/:id и /map/:id/edit —
      // см. resolveRouteKey, id кладётся в this.mapRouteId.
      '/maps': function () { return window.MapsUI.loadMapsIndex(this); },
      '/map': function () { return window.MapsUI.loadMapPage(this); },
      '/map-edit': function () { return window.MapEditor.loadMapEditor(this); }
    };
    this.mapRouteId = null;
    this.galleryWorkId = null;
    this.articleRouteSlug = null; // slug из "/antropedia/:slug" (см. resolveRouteKey)

    // id из "/profile/123" — единственный маршрут с динамическим сегментом,
    // поэтому отдельного mini-роутера не заводим (см. normalizePathForRouting
    // и navigateTo: /profile/:id сводится к ключу '/profile' + this.profileUserId).
    this.profileUserId = null;

    this.currentView = null;
    this.loading = false;
    this.templateCache = new Map(); // Cache for fetched templates
    this.currentDraftId = null; // Track the currently loaded draft ID
    this._editingArticleId = null;
    this._pendingEditArticleId = null;
    this.currentDraftRev = null; // Серверная rev открытого черновика (null — на сервере его ещё нет)
    // Догружаем офлайн-копии черновиков, оставшиеся с прошлого раза (см.
    // flushPendingDrafts) — не дожидаясь захода в редактор. setTimeout —
    // чтобы глобальный spaRouter уже указывал на этот экземпляр.
    this.bindDraftSyncListeners();
    setTimeout(() => this.flushPendingDrafts(), 0);

    // Экземпляры ChipField для формы статьи (Доступ для/Теги) —
    // создаются заново в initArticleChipFields() при каждом заходе на
    // страницу статей, т.к. разметка перезагружается через fetch партиала.
    this.rolesField = null;
    this.tagsField = null;

    // Состояние вкладки "Сервера": кэш списка (поиск/сортировка работают по
    // нему локально, без лишних запросов) и то, какой сервер сейчас открыт
    // в рабочей области (см. openServerWorkspace/closeServerWorkspace).
    this.serversCache = [];
    this.currentServerId = null;
    this.currentServerData = null; // { server, members, roles, isAdmin, isOwner, isRoot }
    this.currentServerWorkspaceTab = 'overview';
    this.currentFranchiseHubs = [];
    this.franchiseHubEditorId = null;
    this.franchiseHubPreviewCache = new Map();
    this.expandedFranchiseHubIds = new Set();
    this.assignRoleTargetUserId = null;
    this.roleEditorEditingId = null;
    this.channelEditorEditingId = null;
    this.currentAuditLog = [];

    this.init();
  }

  // Getter для editorManager, чтобы всегда получать актуальный экземпляр
  get editorManager() {
    return window.editorManager || null;
  }

  init() {
    // Check authentication before initializing router
    this.checkAuthBeforeInit();
  }

  // Check authentication before initialization
  async checkAuthBeforeInit() {
    // Check authentication immediately, but with protection against circular redirects
    if (!authManager || !authManager.isAuthenticated()) {
      // If user is not authenticated, show login form
      // and don't continue router initialization
      showModalLogin();
      return;
    }

    // If authenticated, continue initialization
    this.completeInit();
  }

  completeInit() {
    // Set up navigation handlers
    this.setupNavigation();
    this.setupHistoryHandling();

    // Load current route, then continue a public article's edit request.
    const requestedEditSlug = new URLSearchParams(window.location.search).get('editArticle');
    if (requestedEditSlug && /^[a-zA-Z0-9_-]{1,100}$/.test(requestedEditSlug)) {
      this._pendingEditArticleId = requestedEditSlug;
      this._editingArticleId = requestedEditSlug;
    }
    this.navigateTo(window.location.pathname).then(async () => {
      if (!requestedEditSlug || !/^[a-zA-Z0-9_-]{1,100}$/.test(requestedEditSlug)) return;
      await this.navigateTo('/articles');
      await this.editArticle(requestedEditSlug);
    });

    // Update user info display
    if (typeof updateUserInfo === 'function') updateUserInfo();
  }

  // Set up navigation handlers
  setupNavigation() {
    // Handler for clicks on navigation links/elements
    document.addEventListener('click', (e) => {
      // Check if click was on element with data-nav attribute (navigation)
      let navLink = e.target.closest('[data-nav]');
      if (navLink) {
        e.preventDefault();
        const route = navLink.getAttribute('data-nav');
        this.navigateTo(route);
        return;
      }

      // Also check sidebar menu items with onclick
      let sidebarItem = e.target.closest('.sidebar-item');
      if (sidebarItem) {
        e.preventDefault();

        // Get path from data-nav attribute or onclick
        let route = sidebarItem.getAttribute('data-nav');
        if (!route) {
          // Check onclick attribute if data-nav is not set
          const onclickAttr = sidebarItem.getAttribute('onclick');
          if (onclickAttr) {
            const match = onclickAttr.match(/window\.location\.href='([^']+)'/);
            if (match && match[1]) {
              route = match[1];
            }
          }
        }

        if (route) {
          this.navigateTo(route);
        }
      }
    });
  }

  // Set up browser history handling
  setupHistoryHandling() {
    // Handle browser back/forward buttons (и системная «Назад» на телефоне).
    // Сначала — открытое окно (см. window.modalHistory): «Назад» закрывает
    // его, а не уводит со страницы.
    window.addEventListener('popstate', (event) => {
      if (window.modalHistory && window.modalHistory.handlePop()) return;
      // Идёт загрузка другой страницы — не теряем нажатие, выполним после.
      if (this.loading) { this._pendingPopPath = window.location.pathname; return; }
      this.navigateTo(window.location.pathname, false);
    });
  }

  // Main navigation function
  async navigateTo(path, updateHistory = true) {
    // If already loading a view, skip
    if (this.loading) return;

    // Редактор галереи ещё грузит картинки — сначала спрашиваем, точно ли
    // уходить (до this.loading: окно вопроса заводит запись истории сразу).
    const galleryEditor = window.galleryEditor;
    if (galleryEditor && galleryEditor.saving) {
      if (!(await galleryEditor.confirmLeave())) {
        // «Назад»/«Вперёд» адрес уже сменили — возвращаем адрес страницы.
        if (!updateHistory && this.shownPath && window.location.pathname !== this.shownPath) {
          history.pushState({}, '', this.shownPath);
        }
        return;
      }
      await galleryEditor.finish(null, { fromHistory: true });
    }

    this.loading = true;

    try {
      // Check authentication
      if (!authManager || !authManager.isAuthenticated()) {
        // Show login modal but don't redirect
        showModalLogin();
        this.loading = false;
        return;
      }

      // Resolve an admin route first, then keep every internal URL under
      // /admin-panel so it cannot be confused with the public site.
      const requestedPath = this.normalizePathForRouting(path);
      const routeKey = this.resolveRouteKey(requestedPath);
      const normalizedPath = this.toAdminPath(requestedPath);

      // Remove articles page class if we're navigating away from articles
      if (routeKey !== '/articles' && document.body.classList.contains('articles-page')) {
        document.body.classList.remove('articles-page');
      }

      // Find corresponding route handler (resolveRouteKey сводит "/profile/123"
      // к ключу '/profile' и запоминает id в this.profileUserId).
      const routeHandler = this.routes[routeKey];

      // Уходим со страницы карты — гасим Leaflet/редактор (черновик
      // несохранённых правок редактор пишет сам, см. MapEditor.destroy).
      if (routeHandler) window.MapsUI?.cleanupPage();
      // Окна прошлой страницы при уходе с неё исчезают вместе с ней — их
      // записи в modalHistory больше не нужны («Назад» не должна «закрывать»
      // уже не существующее окно).
      // Окно подтверждения живёт не в разметке страницы, а в body — само оно
      // не исчезнет, закрываем явно (как отмену).
      if (routeHandler) window.confirmDialog?.dismiss();
      // Просмотр работы галереи тоже живёт в body, а не в разметке страницы.
      if (routeHandler) window.galleryViewer?.close({ fromHistory: true });
      if (routeHandler && window.modalHistory) window.modalHistory.stack = [];
      if (routeHandler) this._afterNavigate = [];

      if (routeHandler) {
        // Update active menu item
        this.updateActiveMenuItem(routeKey);

        // Call route handler
        await routeHandler.call(this);

        // Update URL if needed
        if (updateHistory) {
          // mapDepth — сколько записей подряд (включая эту) — страницы карт
          // (/map/:id и /map/:id/edit): по нему «Назад» карт уходит сразу на
          // страницу до них (см. MapsUI.goBack).
          const isMapRoute = routeKey === '/map' || routeKey === '/map-edit';
          // Тот же адрес (первая загрузка страницы, повторный клик по пункту
          // меню) — не новая запись истории: иначе «Назад» (особенно
          // системная на телефоне) сначала «возвращала» на ту же страницу, а
          // со второго раза закрывала сайт.
          if (window.location.pathname === normalizedPath) {
            history.replaceState(history.state || (isMapRoute ? { mapDepth: 1 } : {}), '', normalizedPath);
          } else {
            const prevDepth = (history.state && Number(history.state.mapDepth)) || 0;
            history.pushState(isMapRoute ? { mapDepth: prevDepth + 1 } : {}, '', normalizedPath);
          }
        } else if (window.location.pathname !== normalizedPath) {
          history.replaceState(history.state || {}, '', normalizedPath);
        }

        this.shownPath = normalizedPath;
        this.updatePublicSiteToggle();

        // Update page title
        this.updatePageTitle(routeKey);
      } else {
        // If route not found, redirect to dashboard
        this.navigateTo('/dashboard');
      }
    } catch (error) {
      console.error('Navigation error:', error);
      // On error, we can display a message to the user
      showMessage('Ошибка при загрузке страницы', 'error');
    } finally {
      this.loading = false;
      // «Назад», нажатая, пока грузилась страница: адрес уже сменился —
      // показываем его, иначе адрес и содержимое разъехались бы.
      const pending = this._pendingPopPath;
      this._pendingPopPath = null;
      if (pending && pending === window.location.pathname) this.navigateTo(pending, false);
      else {
        const queued = this._afterNavigate || [];
        this._afterNavigate = [];
        queued.forEach((fn) => fn());
      }
    }
  }

  // fn — после окончания текущего перехода (см. modalHistory.open). Если
  // сразу за ним начался следующий (отложенная «Назад»), очередь сбросит он
  // сам вместе с окнами прошлой страницы.
  afterNavigate(fn) {
    (this._afterNavigate || (this._afterNavigate = [])).push(fn);
  }

  updatePublicSiteToggle() {
    const toggle = document.getElementById('public-site-toggle');
    if (!toggle) return;
    const articleMatch = window.location.pathname.match(/^\/admin-panel\/antropedia\/([^/]+)\/?$/);
    toggle.href = articleMatch ? `/antropedia/${articleMatch[1]}` : '/';
  }

  // Helper function to normalize paths for routing
  normalizePathForRouting(path) {
    if (!path) return '/';

    // If it's a full URL, extract only the path
    if (path.startsWith('http')) {
      try {
        const url = new URL(path);
        path = url.pathname;
      } catch (e) {
        // If URL parsing fails, use as is
        console.warn('Could not parse URL for routing:', path);
      }
    }

    // Remove trailing slashes, except for root path
    if (path !== '/' && path.endsWith('/')) {
      path = path.slice(0, -1);
    }

    return path;
  }

  toAdminPath(path) {
    const separatorIndex = path.search(/[?#]/);
    const pathname = separatorIndex === -1 ? path : path.slice(0, separatorIndex);
    const suffix = separatorIndex === -1 ? '' : path.slice(separatorIndex);

    if (pathname === '/admin-panel' || pathname.startsWith('/admin-panel/')) return path;
    if (pathname === '/' || pathname === '/dashboard') return `/admin-panel${suffix}`;
    return `/admin-panel${path}`;
  }

  // "/profile/123" -> ключ маршрута '/profile' (this.routes хранит только
  // статические ключи), id сохраняется в this.profileUserId — loadProfile()
  // его читает. Без id (просто "/profile") — открываем свой профиль.
  // Маршруты с префиксом /admin-panel сводятся к тем же ключам обработчиков,
  // а id сохраняются для конкретного экрана.
  resolveRouteKey(normalizedPath) {
    const path = (normalizedPath || '').split(/[?#]/)[0];
    const isAdminPath = path === '/admin-panel' || path.startsWith('/admin-panel/');
    const cleanPath = path === '/admin-panel'
      ? '/'
      : (isAdminPath ? path.slice('/admin-panel'.length) : path);
    const mapMatch = cleanPath.match(/^\/map\/([a-z0-9_-]{1,40})(\/edit)?$/i);
    if (mapMatch) {
      this.mapRouteId = mapMatch[1];
      return mapMatch[2] ? '/map-edit' : '/map';
    }
    // /antropedia/:slug — та же страница Antropedia + сразу открытая статья
    // (ссылку на статью можно скопировать кнопкой «Поделиться»).
    const articleMatch = cleanPath.match(/^\/antropedia\/([^/]+)$/);
    if (articleMatch) {
      try { this.articleRouteSlug = decodeURIComponent(articleMatch[1]); }
      catch (e) { this.articleRouteSlug = articleMatch[1]; }
      return '/antropedia';
    }
    const galleryMatch = cleanPath.match(/^\/gallery(?:\/(\d+))?$/);
    if (galleryMatch) {
      this.galleryWorkId = galleryMatch[1] || null;
      return '/gallery';
    }
    const profileMatch = cleanPath.match(/^\/profile(?:\/(\d+))?$/);
    if (profileMatch) {
      this.profileUserId = profileMatch[1] || null;
      return '/profile';
    }
    return cleanPath;
  }

  // Update active menu item
  updateActiveMenuItem(path) {
    // Remove active class from all items
    const allSidebarItems = document.querySelectorAll('.sidebar-item');
    allSidebarItems.forEach(item => {
      item.classList.remove('active');
    });

    // Normalize current path for comparison
    const normalizedCurrentPath = this.normalizePathForMenu(path);

    // Add active class to corresponding item
    allSidebarItems.forEach(item => {
      // Check both data-nav attribute and onclick for compatibility
      let navPath = item.getAttribute('data-nav');
      if (!navPath) {
        navPath = this.getOnclickPath(item);
      }

      if (navPath) {
        const normalizedNavPath = this.normalizePathForMenu(navPath);

        // Compare paths with various options
        if (normalizedNavPath === normalizedCurrentPath) {
          item.classList.add('active');
        }
      }
    });
  }

  // Helper function to normalize paths for menu
  normalizePathForMenu(path) {
    if (!path) return '';

    // If it's a full URL, extract only the path
    if (path.startsWith('http')) {
      try {
        const url = new URL(path);
        path = url.pathname;
      } catch (e) {
        // If URL parsing fails, use as is
        console.warn('Could not parse URL:', path);
      }
    }

    // Remove trailing slashes for comparison
    if (path.endsWith('/') && path.length > 1) {
      path = path.slice(0, -1);
    }

    // Return normalized path
    return path;
  }

  // Helper function to extract path from onclick attribute for compatibility
  getOnclickPath(item) {
    const onclickAttr = item.getAttribute('onclick');
    if (onclickAttr) {
      const pathMatch = onclickAttr.match(/window\.location\.href='([^']+)'/);
      if (pathMatch && pathMatch[1]) {
        return pathMatch[1];
      }
    }
    return null;
  }

  // Update page title
  updatePageTitle(path) {
    const titles = {
      '/': 'Аналитика - Админ-панель AllTell',
      '/dashboard': 'Аналитика - Админ-панель AllTell',
      '/antropedia': 'Antropedia - Админ-панель AllTell',
      '/gallery': 'Галерея - Админ-панель AllTell',
      '/articles': 'Редактор - Админ-панель AllTell',
      '/tags': 'Теги - Админ-панель AllTell',
      '/servers': 'Франшизы - Админ-панель AllTell',
      '/pending-users': 'Заявки - Админ-панель AllTell',
      '/users': 'Пользователи - Админ-панель AllTell',
      '/settings': 'Настройки - Админ-панель AllTell',
      '/profile': 'Профиль - Админ-панель AllTell',
      '/maps': 'Карты - Админ-панель AllTell',
      '/map': 'Карта - Админ-панель AllTell',
      '/map-edit': 'Редактор карты - Админ-панель AllTell'
    };

    const titleElement = document.getElementById('page-title');
    if (titleElement) {
      titleElement.textContent = titles[path] || 'Админ-панель AllTell';
    }

    document.title = titles[path] || 'Админ-панель AllTell';
  }

  // Load dashboard content
  async loadDashboard() {
    this.showLoader();

    try {
      // Load partial HTML for dashboard with caching
      const html = await this.loadTemplate('/views/dashboard.html');

      // Set content to app container
      const appContent = document.getElementById('app-content');
      if (appContent) {
        appContent.innerHTML = html;

        // Update page title
        const titleElement = document.getElementById('page-title');
        if (titleElement) {
          titleElement.textContent = 'Дашборд';
        }
      }

      // Load dashboard stats
      await this.loadDashboardStats();

      // Note: Charts are now initialized in loadDashboardStats with real data

      // Граф связей статей — раньше был отдельной страницей /graph, теперь
      // живёт прямо на дашборде (initGraphPage универсален: ему достаточно
      // #graphContainer/#graphNodeCount в разметке, см. views/dashboard.html)
      await window.GraphView?.initGraphPage();
    } catch (error) {
      console.error('Error loading dashboard:', error);
      showMessage('Ошибка при загрузке дашборда', 'error');
    } finally {
      this.hideLoader();
    }
  }

  // Load Antropedia (article browsing/showcase page)
  async loadAntropedia() {
    this.showLoader();
    const articleSlug = this.articleRouteSlug;
    this.articleRouteSlug = null;

    try {
      const response = await fetch('/views/antropedia.html');
      const html = await response.text();

      const appContent = document.getElementById('app-content');
      if (appContent) {
        appContent.innerHTML = html;

        const titleElement = document.getElementById('page-title');
        if (titleElement) titleElement.textContent = 'Antropedia';
      }

      await window.antropediaManager?.init();
      // Статью открываем после перехода (адрес /antropedia/:slug уже
      // выставлен самим навигатором). Не удалось открыть (нет статьи или
      // доступа) — возвращаем адрес списка, чтобы он не врал.
      if (articleSlug) {
        this.afterNavigate(async () => {
          const opened = await window.antropediaManager?.openArticleView(articleSlug, { updateUrl: false });
          if (!opened) {
            history.replaceState(history.state || {}, '', '/admin-panel/antropedia');
            this.shownPath = '/admin-panel/antropedia';
          }
        });
      }
    } catch (error) {
      console.error('Error loading Antropedia:', error);
      showMessage('Ошибка при загрузке Antropedia', 'error');
    } finally {
      this.hideLoader();
    }
  }

  // Галерея (public/gallery.js): сетка работ; /gallery/:id — ещё и сразу
  // открытый просмотр работы (ссылка "Поделиться").
  async loadGallery() {
    this.showLoader();
    const workId = this.galleryWorkId;
    this.galleryWorkId = null;

    try {
      const html = await this.loadTemplate('/views/gallery.html');
      const appContent = document.getElementById('app-content');
      if (appContent) {
        appContent.innerHTML = html;
        const titleElement = document.getElementById('page-title');
        if (titleElement) titleElement.textContent = 'Галерея';
      }
      await window.galleryManager?.init();
      // Просмотр — после перехода: его запись в истории («Назад» закрывает
      // просмотр) должна лечь поверх адреса страницы (см. modalHistory.open).
      if (workId) {
        this.afterNavigate(async () => {
          const opened = await window.galleryViewer?.openWork(workId);
          // Работы нет или нет доступа — возвращаем адрес списка.
          if (!opened) {
            history.replaceState(history.state || {}, '', '/admin-panel/gallery');
            this.shownPath = '/admin-panel/gallery';
          }
        });
      }
    } catch (error) {
      console.error('Error loading gallery:', error);
      showMessage('Ошибка при загрузке галереи', 'error');
    } finally {
      this.hideLoader();
    }
  }

  // Load Stickers (sticker pack management: catalog/mine/moderation)
  async loadStickers() {
    this.showLoader();

    try {
      const response = await fetch('/views/stickers.html');
      const html = await response.text();

      const appContent = document.getElementById('app-content');
      if (appContent) {
        appContent.innerHTML = html;

        const titleElement = document.getElementById('page-title');
        if (titleElement) titleElement.textContent = 'Стикеры';
      }

      await window.stickersManager?.init();
    } catch (error) {
      console.error('Error loading stickers:', error);
      showMessage('Ошибка при загрузке стикеров', 'error');
    } finally {
      this.hideLoader();
    }
  }

  // Обращения: багрепорты/предложения и три линии их модерации (feedback-manager.js)
  async loadFeedback() {
    this.showLoader();

    try {
      const response = await fetch('/views/feedback.html');
      const html = await response.text();

      const appContent = document.getElementById('app-content');
      if (appContent) {
        appContent.innerHTML = html;

        const titleElement = document.getElementById('page-title');
        if (titleElement) titleElement.textContent = 'Обращения';
      }

      await window.feedbackManager?.init();
      window.markBadgeCategoryRead?.('sidebar-feedback');
    } catch (error) {
      console.error('Error loading feedback:', error);
      showMessage('Ошибка при загрузке обращений', 'error');
    } finally {
      this.hideLoader();
    }
  }

  // Load articles content
  async loadArticles() {
    this.showLoader();

    try {
      // Load partial HTML for articles
      const response = await fetch('/views/articles.html');
      const html = await response.text();

      // Set content to app container
      const appContent = document.getElementById('app-content');
      if (appContent) {
        appContent.innerHTML = html;

        // Update page title
        const titleElement = document.getElementById('page-title');
        if (titleElement) {
          titleElement.textContent = 'Редактор';
        }

        // Add specific class to body for article page styles
        document.body.classList.add('articles-page');
        
        // Force reflow to ensure styles are applied
        void appContent.offsetWidth;
      }

      // Initialize articles page functionality
      await this.initArticlesPage();
    } catch (error) {
      console.error('Error loading articles:', error);
      showMessage('Ошибка при загрузке статей', 'error');
    } finally {
      this.hideLoader();
    }
  }

  // Load tags content — вкладка "Теги" (глобальный список тегов)
  async loadTags() {
    this.showLoader();

    try {
      const response = await fetch('/views/tags.html');
      const html = await response.text();

      const appContent = document.getElementById('app-content');
      if (appContent) {
        appContent.innerHTML = html;

        const titleElement = document.getElementById('page-title');
        if (titleElement) {
          titleElement.textContent = 'Теги';
        }
      }

      await this.initTagsPage();
    } catch (error) {
      console.error('Error loading tags:', error);
      showMessage('Ошибка при загрузке тегов', 'error');
    } finally {
      this.hideLoader();
    }
  }

  // Load servers content
  async loadServers() {
    this.showLoader();

    try {
      // Load partial HTML for servers
      const response = await fetch('/views/servers.html');
      const html = await response.text();

      // Set content to app container
      const appContent = document.getElementById('app-content');
      if (appContent) {
        appContent.innerHTML = html;

        // Update page title
        const titleElement = document.getElementById('page-title');
        if (titleElement) {
          titleElement.textContent = 'Франшизы';
        }
      }

      // Initialize servers page functionality
      await this.initServersPage();
    } catch (error) {
      console.error('Error loading servers:', error);
      showMessage('Ошибка при загрузке серверов', 'error');
    } finally {
      this.hideLoader();
    }
  }

  // Load settings content
  async loadSettings() {
    // Настройки системы — только для владельца (см. auth.checkRoot на
    // соответствующих /api/system-settings маршрутах). Пункт меню и так
    // скрыт для остальных (см. initRootSidebarVisibility в app.js), но
    // прямой переход по /settings нужно перехватить и здесь.
    const currentUser = (typeof authManager !== 'undefined') ? authManager.getUser() : null;
    if (!currentUser || !currentUser.is_root) {
      showMessage('Настройки системы доступны только владельцу', 'error');
      this.navigateTo('/dashboard');
      return;
    }

    this.showLoader();

    try {
      // Load partial HTML for settings
      const response = await fetch('/views/settings.html');
      const html = await response.text();

      // Set content to app container
      const appContent = document.getElementById('app-content');
      if (appContent) {
        appContent.innerHTML = html;

        // Update page title
        const titleElement = document.getElementById('page-title');
        if (titleElement) {
          titleElement.textContent = 'Настройки';
        }
      }

      // Initialize settings page functionality
      await this.initSettingsPage();
    } catch (error) {
      console.error('Error loading settings:', error);
      showMessage('Ошибка при загрузке настроек', 'error');
    } finally {
      this.hideLoader();
    }
  }

  // Show loader with skeleton screens
  showLoader() {
    const appContent = document.getElementById('app-content');
    if (appContent) {
      // Use skeleton screens instead of plain "Loading..." text
      appContent.innerHTML = `
        <div style="padding: 20px;">
          <div class="skeleton" style="height: 30px; margin-bottom: 20px;"></div>
          <div class="skeleton" style="height: 100px; margin-bottom: 20px;"></div>
          <div class="skeleton" style="height: 100px; margin-bottom: 20px;"></div>
          <div class="skeleton" style="height: 100px;"></div>
        </div>
      `;
    }
  }

  // Hide loader
  hideLoader() {
    // Loading complete, nothing more to do
  }

  // Load template with caching
  async loadTemplate(templatePath) {
    const cacheKey = templatePath;
    const cached = this.templateCache.get(cacheKey);

    if (cached && Date.now() - cached.timestamp < 5 * 60 * 1000) { // 5 minutes cache
      return cached.data;
    }

    try {
      const response = await fetch(templatePath);
      const html = await response.text();

      // Cache the template
      this.templateCache.set(cacheKey, {
        data: html,
        timestamp: Date.now()
      });

      return html;
    } catch (error) {
      console.error(`Error loading template ${templatePath}:`, error);
      throw error;
    }
  }

  // Initialize articles page with all functionality
  async initArticlesPage() {
    // Чиповые поля должны существовать до загрузки серверов —
    // им передаются варианты выбора сразу после создания.
    this.initArticleChipFields();
    this.resetArticleAuthorInfo();
    this.setupArticleAuthorsAdmin();

    // Load all required data
    await this.loadServersForArticles();

    // Initialize editor
    const editorMgr = this.editorManager; // Use getter to get current editorManager
    if (editorMgr) {
      editorMgr.initializeEditor();

      // Set up improved editor events
      this.setupImprovedEditorEvents();
    } else {
      // Fallback: Initialize editor directly if editorManager is not available
      // This ensures editor events are set up even if editorManager fails to initialize
      if (typeof EditorManager !== 'undefined') {
        const localEditorManager = new EditorManager();
        localEditorManager.initializeEditor();
        this.setupImprovedEditorEvents();
      } else {
        // Last resort: Set up basic editor functionality directly
        this.setupBasicEditorEvents();
      }
    }

    // Set up event listeners for article form
    this.setupArticleFormEvents();
    this.startDraftAutosave();

    // Check for and offer to load draft only if NOT editing an article
    const searchParams = new URLSearchParams(window.location.search);
    const hasEditParam = !!(searchParams.get('editArticle') || searchParams.get('edit'));
    if (!this._editingArticleId && !this._pendingEditArticleId && !hasEditParam) {
      this.checkAndOfferDraft();
    }
  }

  // Создаёт экземпляры ChipField для Доступа/Тегов заново — вызывается
  // при каждом заходе на страницу статей, т.к. её разметка каждый раз
  // перезагружается через fetch партиала (см. loadTemplate/initArticlesPage),
  // поэтому старые DOM-узлы, на которые ссылались бы прежние экземпляры,
  // к этому моменту уже заменены новыми.
  initArticleChipFields() {
    const rolesRoot = document.getElementById('articleRolesField');
    this.rolesField = rolesRoot ? new ChipField(rolesRoot, {
      freeText: false,
      placeholder: 'Сначала выберите сервер...',
      emptyText: 'Нет ролей для этого сервера'
    }) : null;

    const tagsRoot = document.getElementById('articleTagsField');
    this.tagsField = tagsRoot ? new ChipField(tagsRoot, {
      freeText: true,
      placeholder: 'Введите тег и нажмите Enter...'
    }) : null;
    if (this.tagsField && window.apiClient) {
      window.apiClient.getTags().then((res) => {
        if (res && res.success && Array.isArray(res.data) && this.tagsField) {
          window.TagColors?.registerAll(res.data);
          this.tagsField.setOptions(res.data.map((t) => ({
            value: t.tag,
            label: t.tag.startsWith('#') ? t.tag : `#${t.tag}`,
            color: t.color,
            count: t.count,
            isTag: true
          })));
        }
      }).catch(() => {});
    }

    // Многослойность (см. article-layers.js на сервере) — значения ролей
    // здесь строки вида "system:7"/"server:3" (см. encodeRoleRef/decodeRoleRef),
    // объединяющие оба каталога сразу, не пересекается с this.rolesField
    // (тот — простой список id ролей сервера для обычного "закрыта/открыта").
    const layerRolesRoot = document.getElementById('articleLayerRolesField');
    this.layerRolesField = layerRolesRoot ? new ChipField(layerRolesRoot, {
      freeText: false,
      placeholder: 'Роли, которым виден слой...',
      emptyText: 'Сначала выберите сервер',
      onChange: () => this.updateLayerPublicRow()
    }) : null;

    // Состояние многослойности формы — см. setLayersMode/renderArticleLayersList.
    this.articleLayersEnabled = false;
    this.articleLayers = []; // [{ roles: [{scope,id}], title, content }]
    this.activeLayerIndex = 0;
    // true по умолчанию — свежая форма ("создать статью") без слоёв, это и
    // есть достоверное состояние. editArticle() сбрасывает в false на время
    // запроса /articles/:id/layers и не даёт (см. collectArticleFormData)
    // сохранить layers, пока не получит достоверный ответ — см. там же.
    this._layersStateKnown = true;
    const hint = document.getElementById('articleLayerEditingHint');
    if (hint) { hint.hidden = true; hint.textContent = ''; }
    const panel = document.getElementById('articleLayersPanel');
    if (panel) panel.hidden = true;
    const toggle = document.getElementById('articleLayersToggle');
    if (toggle) toggle.checked = false;
    document.getElementById('articleLegacyAccessRow')?.removeAttribute('hidden');
    document.getElementById('articleLegacyRolesRow')?.removeAttribute('hidden');
  }

  // "system:7" -> {scope:'system', id:7}; невалидное — null.
  decodeRoleRef(value) {
    const m = /^(system|server):(\d+)$/.exec(String(value || ''));
    return m ? { scope: m[1], id: parseInt(m[2], 10) } : null;
  }

  encodeRoleRef(ref) {
    return `${ref.scope}:${ref.id}`;
  }

  // Варианты для "Доступ к выбранному слою" — оба каталога сразу: 🌐 общие
  // роли платформы (admin_roles, не зависят от сервера) и 🏠 роли ВЫБРАННОГО
  // сервера статьи (server_roles). Без сервера — только общие.
  async loadRoleCatalogForLayers(serverId) {
    if (!this.layerRolesField) return;
    const options = [];
    try {
      const adminRes = await apiClient.makeAuthenticatedRequest('/api/admin-roles');
      // GET /api/admin-roles отдаёт { roles: [...], permission_keys: [...] },
      // а не голый массив (см. auth.routes.js) — тот же формат, что и в
      // управлении ролями админки.
      if (adminRes.success && Array.isArray(adminRes.data?.roles)) {
        adminRes.data.roles.forEach((r) => options.push({ value: `system:${r.id}`, label: `🌐 ${r.name}` }));
      }
    } catch (e) { /* общий каталог просто не подгрузится в список вариантов */ }

    if (serverId) {
      try {
        const serverRes = await apiClient.makeAuthenticatedRequest(`/api/servers/${serverId}/roles`);
        if (serverRes.success && Array.isArray(serverRes.data)) {
          serverRes.data.forEach((r) => options.push({ value: `server:${r.id}`, label: `🏠 ${r.name}` }));
        }
      } catch (e) { /* роли сервера просто не подгрузятся */ }
    }

    this.layerRolesField.setOptions(options);
    this.layerRolesField.setPlaceholder(options.length ? 'Роли, которым виден слой...' : 'Сначала выберите сервер...');
  }

  // Галочка "Открыть всем" имеет смысл только у слоя без ролей: с ролями
  // доступ определяют они (см. layerRolesMatch), и видимая галочка рядом
  // только сбивала с толку — непонятно, закрывает она слой или открывает.
  updateLayerPublicRow() {
    const row = document.getElementById('articleLayerPublicRow');
    if (!row) return;
    const hasRoles = (this.layerRolesField?.getValues() || []).length > 0;
    row.hidden = hasRoles;
    if (hasRoles) {
      const cb = document.getElementById('articleLayerPublicCheckbox');
      if (cb) cb.checked = false;
    }
  }

  // Снимает текущее состояние формы (заголовок/контент редактора/роли) в
  // this.articleLayers[this.activeLayerIndex] — вызывается ПЕРЕД тем, как
  // форма покажет другой слой (переключение/сохранение), иначе несохранённые
  // правки активного слоя потерялись бы молча.
  snapshotActiveLayer() {
    if (!this.articleLayersEnabled || !this.articleLayers[this.activeLayerIndex]) return;
    const editorMgr = this.editorManager;
    this.articleLayers[this.activeLayerIndex] = {
      roles: (this.layerRolesField?.getValues() || []).map((v) => this.decodeRoleRef(v)).filter(Boolean),
      public: !!document.getElementById('articleLayerPublicCheckbox')?.checked,
      title: document.getElementById('articleTitle')?.value || '',
      // Теги — свои у каждого слоя: их видит только тот, кому доступен слой.
      tags: this.tagsField ? this.tagsField.getValues() : [],
      content: editorMgr ? editorMgr.doc : { version: 1, blocks: [] }
    };
  }

  // Показывает слой с данным индексом в форме (заголовок/редактор/роли) —
  // обратная операция к snapshotActiveLayer.
  loadLayerIntoForm(index) {
    const layer = this.articleLayers[index];
    if (!layer) return;
    this.activeLayerIndex = index;

    const titleInput = document.getElementById('articleTitle');
    if (titleInput) titleInput.value = layer.title || '';
    if (this.tagsField) this.tagsField.setValues(Array.isArray(layer.tags) ? layer.tags : []);
    const tagsHint = document.getElementById('articleTagsLayerHint');
    if (tagsHint) tagsHint.textContent = `— теги слоя «${layer.title || 'без названия'}»: их видят только те, кому доступен этот слой`;

    const editorMgr = this.editorManager;
    if (editorMgr) {
      editorMgr.doc = layer.content || { version: 1, blocks: [] };
      if (editorMgr.container) { editorMgr.renderAll(); editorMgr.scheduleRenderPreview?.(); editorMgr.resetHistory?.(); }
    }

    this.layerRolesField?.setValues((layer.roles || []).map((r) => this.encodeRoleRef(r)));
    const publicCheckbox = document.getElementById('articleLayerPublicCheckbox');
    if (publicCheckbox) publicCheckbox.checked = !!layer.public;
    this.updateLayerPublicRow();

    const hint = document.getElementById('articleLayerEditingHint');
    if (hint) hint.textContent = `(слой: ${layer.title || 'без названия'})`;

    this.renderArticleLayersList();
  }

  renderArticleLayersList() {
    const listEl = document.getElementById('articleLayersList');
    if (!listEl) return;
    const lastIndex = this.articleLayers.length - 1;
    listEl.innerHTML = this.articleLayers.map((l, i) => `
      <span class="article-layer-pill${i === this.activeLayerIndex ? ' active' : ''}" data-index="${i}">
        <button type="button" class="article-layer-pill-move" data-move="-1" data-index="${i}" title="Сделать публичнее (на уровень ниже)"${i === 0 ? ' disabled' : ''}><i class="fas fa-chevron-left"></i></button>
        <span class="article-layer-pill-title">${this.escapeHtml(l.title || 'Без названия')}</span>
        <button type="button" class="article-layer-pill-move" data-move="1" data-index="${i}" title="Сделать закрытее (на уровень выше)"${i === lastIndex ? ' disabled' : ''}><i class="fas fa-chevron-right"></i></button>
        ${this.articleLayers.length > 1 ? `<button type="button" class="article-layer-pill-remove" data-index="${i}" title="Удалить слой">&times;</button>` : ''}
      </span>
    `).join('');
  }

  // Ручная перестановка слоёв (меняет глубину — позиция в массиве и есть
  // уровень, см. article-layers.js на сервере) — меняет местами слой с
  // соседом. Безопасно с точки зрения прав уже сегодня: сервер (см.
  // mergeLayersUpdate) проверяет роли каждого присланного слоя независимо от
  // его позиции, а не только "новых по номеру", так что переставлять можно
  // свободно в пределах своей же доступной глубины.
  moveArticleLayer(index, direction) {
    const swapWith = index + direction;
    if (swapWith < 0 || swapWith >= this.articleLayers.length) return;
    this.snapshotActiveLayer();
    [this.articleLayers[index], this.articleLayers[swapWith]] = [this.articleLayers[swapWith], this.articleLayers[index]];
    if (this.activeLayerIndex === index) this.activeLayerIndex = swapWith;
    else if (this.activeLayerIndex === swapWith) this.activeLayerIndex = index;
    this.renderArticleLayersList();
  }

  // Включает/выключает многослойный режим формы. enabled=true в первый раз —
  // текущий заголовок/контент становится слоем 0 (публичным), ничего не
  // теряется; enabled=false — легаси-поля ("Статус статьи"/"Доступ для")
  // показываются обратно, this.articleLayers остаются в памяти на случай,
  // если пользователь включит режим обратно, не сохраняя.
  setLayersMode(enabled) {
    this.articleLayersEnabled = enabled;
    document.getElementById('articleLayersPanel').hidden = !enabled;
    document.getElementById('articleLegacyAccessRow').hidden = enabled;
    document.getElementById('articleLegacyRolesRow').hidden = enabled;
    document.getElementById('articleLayerEditingHint').hidden = !enabled;
    const tagsHint = document.getElementById('articleTagsLayerHint');
    if (tagsHint) { tagsHint.hidden = !enabled; if (!enabled) tagsHint.textContent = ''; }

    if (enabled) {
      if (!this.articleLayers.length) {
        // public: false — намеренно не отмечаем автоматически, хотя это
        // единственный слой и сейчас это неважно (сервер не блокирует статьи
        // из одного слоя). Если позже добавят слой с ролями выше, не помечая
        // этот публичным, сохранение статьи будет заблокировано — и это
        // единственная защита от "забыли настроить доступ базовому слою"
        // (см. articleLayerPublicCheckbox/findAmbiguousPublicLayer).
        this.articleLayers = [{
          roles: [],
          public: false,
          title: document.getElementById('articleTitle')?.value || '',
          tags: this.tagsField ? this.tagsField.getValues() : [],
          content: this.editorManager ? this.editorManager.doc : { version: 1, blocks: [] }
        }];
        this.activeLayerIndex = 0;
      }
      // Слой показываем в форме сразу, не дожидаясь каталога ролей: пока
      // шёл запрос, форма показывала чужие поля (общие теги, пустые роли
      // слоя), и любой snapshotActiveLayer() за это время — например,
      // снимок формы в loadDraft() сразу после восстановления черновика
      // или автосохранение — затирал ими активный слой: теги, роли и
      // "Открыть всем" слоя пропадали из черновика/статьи.
      this.loadLayerIntoForm(this.activeLayerIndex);
      this.loadRoleCatalogForLayers(document.getElementById('articleServer')?.value).then(() => {
        // Варианты пришли — перерисовываем чипы ролей с названиями вместо id.
        this.layerRolesField?.setValues(this.layerRolesField.getValues());
      });
    } else {
      document.getElementById('articleLayerEditingHint').textContent = '';
    }
  }

  // Подгружает список ролей выбранного сервера в chip-field "Доступ для".
  // Возвращает промис — editArticle()/loadDraft() сначала дожидаются опций
  // (чтобы у чипов сразу были названия ролей, а не ID), и только потом
  // проставляют выбранные значения.
  async loadRolesForArticleField(serverId) {
    if (!this.rolesField) return;
    if (!serverId) {
      this.rolesField.setOptions([]);
      this.rolesField.setPlaceholder('Сначала выберите сервер...');
      return;
    }
    try {
      const result = await apiClient.makeAuthenticatedRequest(`/api/servers/${serverId}/roles`);
      if (result.success) {
        this.rolesField.setOptions(result.data.map((r) => ({ value: String(r.id), label: r.name })));
        this.rolesField.setPlaceholder('Выберите роли...');
      } else {
        showMessage(`Ошибка загрузки ролей сервера: ${result.error}`, 'error');
        this.rolesField.setOptions([]);
      }
    } catch (error) {
      showMessage(`Неожиданная ошибка загрузки ролей сервера: ${error.message}`, 'error');
      this.rolesField.setOptions([]);
    }
  }

  // Приводит блок "Автор" формы в состояние для создания новой статьи —
  // показывает текущего пользователя как будущего автора, скрывает
  // соавторов и галочку "добавить себя как соавтора" (она нужна только
  // при редактировании чужой статьи).
  resetArticleAuthorInfo() {
    const currentUser = authManager.getCurrentUser();
    const chip = document.getElementById('articleAuthorChip');
    if (chip) chip.textContent = currentUser?.display_name || currentUser?.username || 'Вы';

    const coAuthorsList = document.getElementById('coAuthorsList');
    if (coAuthorsList) {
      coAuthorsList.innerHTML = '';
      coAuthorsList.hidden = true;
    }

    const addAsCoauthorWrap = document.getElementById('addAsCoauthorWrap');
    if (addAsCoauthorWrap) addAsCoauthorWrap.hidden = true;

    // Создание новой статьи — управления авторами нет (автор — создатель).
    this.articleAuthorsAdmin = null;
    const authorsAdmin = document.getElementById('authorsAdmin');
    if (authorsAdmin) authorsAdmin.hidden = true;
  }

  // Заполняет блок "Автор" данными статьи при редактировании: имя автора
  // (не редактируется — см. комментарий у поля в articles.html), список
  // соавторов, и показывает галочку "добавить себя как соавтора", если
  // статью редактирует не её автор (см. PUT /api/articles/:id).
  // Владельцу (is_root) вместо этого открывается полноценное управление
  // авторами — см. initArticleAuthorsAdmin().
  renderArticleAuthorInfo(article) {
    const currentUser = authManager.getCurrentUser();
    if (currentUser && currentUser.is_root) {
      this.initArticleAuthorsAdmin(article);
      return;
    }

    const chip = document.getElementById('articleAuthorChip');
    if (chip) {
      chip.textContent = article.author ? article.author.display_name : (currentUser?.display_name || currentUser?.username || 'Вы');
    }

    const coAuthors = article.co_authors || [];
    const coAuthorsList = document.getElementById('coAuthorsList');
    if (coAuthorsList) {
      coAuthorsList.innerHTML = '';
      coAuthors.forEach((co) => {
        const chipEl = document.createElement('span');
        chipEl.className = 'author-chip';
        chipEl.textContent = co.display_name;
        coAuthorsList.appendChild(chipEl);
      });
      coAuthorsList.hidden = coAuthors.length === 0;
    }

    const isForeignArticle = !!(article.author && currentUser && article.author.id !== currentUser.id);
    const addAsCoauthorWrap = document.getElementById('addAsCoauthorWrap');
    if (addAsCoauthorWrap) addAsCoauthorWrap.hidden = !isForeignArticle;
    const checkbox = document.getElementById('addAsCoauthorCheckbox');
    if (checkbox) checkbox.checked = true;
  }

  // --- Управление авторами (только владелец) ---
  // Состояние — this.articleAuthorsAdmin = { author: {id, display_name}|null,
  // coAuthors: [{id, display_name}] }; null вне режима правки статьи
  // владельцем. Уходит на сервер вместе со статьёй (см. saveArticle →
  // collectArticleAuthorsPayload) и там принимается только от is_root
  // (parseOwnerAuthorFields в articles.routes.js).
  initArticleAuthorsAdmin(article) {
    this.articleAuthorsAdmin = {
      author: article.author ? { id: article.author.id, display_name: article.author.display_name } : null,
      coAuthors: (article.co_authors || []).map((c) => ({ id: c.id, display_name: c.display_name }))
    };

    // Автодобавление "себя как соавтора" тут не работает: владелец явно
    // задаёт итоговый список, сервер его берёт как есть.
    const addAsCoauthorWrap = document.getElementById('addAsCoauthorWrap');
    if (addAsCoauthorWrap) addAsCoauthorWrap.hidden = true;
    const authorsAdmin = document.getElementById('authorsAdmin');
    if (authorsAdmin) authorsAdmin.hidden = false;

    this.renderArticleAuthorsAdmin();
  }

  // Перерисовывает чипы автора/соавторов по состоянию. Основной автор — без
  // кнопок (его меняют через поиск, кнопка "Автор"), у соавторов — ↑ и ×.
  renderArticleAuthorsAdmin() {
    const state = this.articleAuthorsAdmin;
    if (!state) return;

    const chip = document.getElementById('articleAuthorChip');
    if (chip) chip.textContent = state.author ? state.author.display_name : '— (не назначен)';

    const list = document.getElementById('coAuthorsList');
    if (!list) return;
    list.innerHTML = '';
    state.coAuthors.forEach((co) => {
      const chipEl = document.createElement('span');
      chipEl.className = 'author-chip';
      chipEl.dataset.userId = String(co.id);
      chipEl.appendChild(document.createTextNode(co.display_name));

      const promoteBtn = document.createElement('button');
      promoteBtn.type = 'button';
      promoteBtn.className = 'author-chip-btn';
      promoteBtn.dataset.action = 'promote';
      promoteBtn.title = 'Сделать основным автором (прежний станет соавтором)';
      promoteBtn.textContent = '↑';

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'author-chip-btn';
      removeBtn.dataset.action = 'remove';
      removeBtn.title = 'Убрать из соавторов';
      removeBtn.textContent = '×';

      chipEl.append(promoteBtn, removeBtn);
      list.appendChild(chipEl);
    });
    list.hidden = state.coAuthors.length === 0;
  }

  setArticleAuthor(user) {
    const state = this.articleAuthorsAdmin;
    if (!state) return;
    state.coAuthors = state.coAuthors.filter((c) => c.id !== user.id);
    state.author = { id: user.id, display_name: user.display_name };
    this.renderArticleAuthorsAdmin();
  }

  addArticleCoAuthor(user) {
    const state = this.articleAuthorsAdmin;
    if (!state) return;
    if (state.author && state.author.id === user.id) {
      showMessage('Этот пользователь уже основной автор', 'warning');
      return;
    }
    if (state.coAuthors.some((c) => c.id === user.id)) return;
    state.coAuthors.push({ id: user.id, display_name: user.display_name });
    this.renderArticleAuthorsAdmin();
  }

  // ↑ на соавторе: он становится основным автором, прежний автор (если был)
  // переезжает в соавторы — обмен, а не потеря авторства.
  promoteArticleCoAuthor(userId) {
    const state = this.articleAuthorsAdmin;
    if (!state) return;
    const idx = state.coAuthors.findIndex((c) => c.id === userId);
    if (idx === -1) return;
    const [promoted] = state.coAuthors.splice(idx, 1);
    if (state.author && state.author.id) state.coAuthors.unshift(state.author);
    state.author = promoted;
    this.renderArticleAuthorsAdmin();
  }

  removeArticleCoAuthor(userId) {
    const state = this.articleAuthorsAdmin;
    if (!state) return;
    state.coAuthors = state.coAuthors.filter((c) => c.id !== userId);
    this.renderArticleAuthorsAdmin();
  }

  // Поле, отправляемое вместе со статьёй, — только пока владелец правит
  // существующую статью. author_id шлём, только если у статьи есть автор с
  // id (легаси без сопоставленного пользователя сервер "усыновит" сам).
  collectArticleAuthorsPayload() {
    const state = this.articleAuthorsAdmin;
    if (!state) return {};
    return {
      ...(state.author && state.author.id ? { author_id: state.author.id } : {}),
      co_author_ids: state.coAuthors.map((c) => c.id)
    };
  }

  hideArticleAuthorsDropdown() {
    const dropdown = document.getElementById('authorsAdminDropdown');
    if (dropdown) { dropdown.hidden = true; dropdown.innerHTML = ''; }
  }

  async runArticleAuthorsSearch() {
    const query = document.getElementById('authorsAdminSearch')?.value.trim() || '';
    const dropdown = document.getElementById('authorsAdminDropdown');
    if (!dropdown) return;
    if (!query) { this.hideArticleAuthorsDropdown(); return; }

    try {
      const result = await apiClient.searchUsers(query);
      // Пока запрос летел, поле могли очистить или уйти со страницы.
      if (!document.getElementById('authorsAdminSearch')?.value.trim()) return;
      const users = result.success && Array.isArray(result.data) ? result.data : [];

      dropdown.innerHTML = '';
      if (users.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'chip-field-dropdown-empty';
        empty.textContent = 'Никого не найдено';
        dropdown.appendChild(empty);
      } else {
        users.forEach((u) => {
          const name = u.display_name || u.username;
          const row = document.createElement('div');
          row.className = 'authors-admin-result';
          row.dataset.userId = String(u.id);
          row.dataset.name = name;

          const label = document.createElement('span');
          label.textContent = name;

          const actions = document.createElement('span');
          actions.className = 'authors-admin-result-actions';
          [['author', 'Автор', 'btn btn-primary btn-sm'], ['coauthor', 'Соавтор', 'btn btn-secondary btn-sm']].forEach(([action, text, cls]) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = cls;
            btn.dataset.action = action;
            btn.textContent = text;
            actions.appendChild(btn);
          });

          row.append(label, actions);
          dropdown.appendChild(row);
        });
      }
      dropdown.hidden = false;
    } catch (error) {
      this.hideArticleAuthorsDropdown();
    }
  }

  // Вешает обработчики управления авторами. Вызывается при каждой инициализации
  // страницы статей (партиал пересоздаётся), кроме клика вне выпадашки — он на
  // document и вешается один раз (по тому же приёму, что и у поиска участника).
  setupArticleAuthorsAdmin() {
    let debounce = null;
    document.getElementById('authorsAdminSearch')?.addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => this.runArticleAuthorsSearch(), 200);
    });

    document.getElementById('authorsAdminDropdown')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      const row = e.target.closest('.authors-admin-result');
      if (!btn || !row) return;
      const user = { id: parseInt(row.dataset.userId, 10), display_name: row.dataset.name };
      if (btn.dataset.action === 'author') this.setArticleAuthor(user);
      else this.addArticleCoAuthor(user);
      const input = document.getElementById('authorsAdminSearch');
      if (input) input.value = '';
      this.hideArticleAuthorsDropdown();
    });

    document.getElementById('coAuthorsList')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      const chipEl = e.target.closest('[data-user-id]');
      if (!btn || !chipEl || !this.articleAuthorsAdmin) return;
      const userId = parseInt(chipEl.dataset.userId, 10);
      if (btn.dataset.action === 'promote') this.promoteArticleCoAuthor(userId);
      else if (btn.dataset.action === 'remove') this.removeArticleCoAuthor(userId);
    });

    if (!this._articleAuthorsOutsideClickBound) {
      document.addEventListener('click', (e) => {
        const wrap = document.getElementById('authorsAdminSearch')?.closest('.authors-admin-search');
        if (wrap && !wrap.contains(e.target)) this.hideArticleAuthorsDropdown();
      });
      this._articleAuthorsOutsideClickBound = true;
    }
  }

  // Собирает данные формы статьи для отправки на сервер/сохранения черновика.
  // getValues() у чиповых полей сам "доливает" текст, набранный в поле, но
  // ещё не оформленный в чип явным действием — раньше такой текст молча
  // терялся при сохранении статьи (см. заголовок chip-field.js).
  collectArticleFormData() {
    const addAsCoauthorCheckbox = document.getElementById('addAsCoauthorCheckbox');
    // Многослойность — снимаем несохранённые правки активного слоя перед
    // сборкой (см. snapshotActiveLayer), иначе последний выбранный слой
    // ушёл бы на сервер со старым содержимым. layers шлём ТОЛЬКО массивом
    // {roles,title,content} — сервер сам сливает его со слоями выше
    // резолвнутого максимума текущего пользователя (см. mergeLayersUpdate
    // в src/services/article-layers.js), которых форма даже не видела.
    this.snapshotActiveLayer();
    const data = {
      title: document.getElementById('articleTitle').value,
      server: document.getElementById('articleServer').value,
      hub_id: document.getElementById('articleHub')?.value || null,
      content: document.getElementById('articleContent').innerHTML,
      image: document.getElementById('articleImageFile')?.value || '',
      locked: document.getElementById('articleLocked')?.value === 'true',
      roles: this.rolesField ? this.rolesField.getValues() : [],
      tags: this.tagsField ? this.tagsField.getValues() : [],
      add_as_coauthor: addAsCoauthorCheckbox ? addAsCoauthorCheckbox.checked : true
    };

    // layers добавляем в payload, только если ДОСТОВЕРНО знаем реальное
    // состояние слоёв редактируемой статьи (см. this._layersStateKnown в
    // editArticle/clearArticleForm) — иначе, если, например, запрос
    // GET /articles/:id/layers не долетел, отправка layers:[] тихо стёрла бы
    // все слои статьи до одного. Не зная — просто не трогаем это поле:
    // сервер (PUT /api/articles/:id) не меняет layers, если ключа нет вовсе.
    if (this._layersStateKnown) {
      if (this.articleLayersEnabled) this.snapshotActiveLayer(); // теги/текст активного слоя — в его запись
      data.layers = this.articleLayersEnabled
        ? this.articleLayers.map((l) => ({ roles: l.roles, public: !!l.public, title: l.title, image: l.image || null, tags: Array.isArray(l.tags) ? l.tags : [], content: l.content }))
        : [];
      // У многослойной статьи общих тегов нет — только теги слоёв (поле
      // «Теги» формы показывает теги активного слоя). Иначе общий список
      // видели бы все, кому открыт хоть один слой.
      if (this.articleLayersEnabled) data.tags = [];
      // Сервер эти два поля игнорирует (в PUT/POST /api/articles он читает
      // только известные ему поля) — они здесь только для черновика
      // (см. loadDraft), чтобы при восстановлении вернуть тот же слой
      // активным и правильное состояние переключателя "Многослойная статья",
      // а не только заголовок/текст ОДНОГО слоя, который был открыт в
      // момент "Черновик".
      data.layersEnabled = this.articleLayersEnabled;
      data.activeLayerIndex = this.activeLayerIndex;
    }
    return data;
  }

  // Set up basic editor events as a fallback
  setupBasicEditorEvents() {
    // Set up event listeners to update toolbar states when editor content changes
    const editor = document.getElementById('articleContent');
    if (editor) {
      // Add event listeners for updating toolbar states
      editor.addEventListener('keyup', this.updateToolbarUI.bind(this));
      editor.addEventListener('mouseup', this.updateToolbarUI.bind(this));
      editor.addEventListener('click', this.updateToolbarUI.bind(this));
      editor.addEventListener('input', this.updateToolbarUI.bind(this));
      editor.addEventListener('selectionchange', this.updateToolbarUI.bind(this));
    }
  }

  // Set up improved editor events
  setupImprovedEditorEvents() {
    // The editor manager handles all editor events now, so we don't need to set up our own
    // Just ensure the editor manager is properly initialized
    const editorMgr = this.editorManager; // Use getter
    if (editorMgr) {
      // The editor manager already handles toolbar events, formatting, and UI updates
      // We should only set up our own event listeners for editor content changes
      // but let editorManager handle toolbar button events
    }

    // Set up event listeners to update toolbar states when editor content changes
    // These will call our updateToolbarUI method which will use editorManager if available
    const editor = document.getElementById('articleContent');
    if (editor) {
      // Add event listeners for updating toolbar states
      editor.addEventListener('keyup', this.updateToolbarUI.bind(this));
      editor.addEventListener('mouseup', this.updateToolbarUI.bind(this));
      editor.addEventListener('click', this.updateToolbarUI.bind(this));
      editor.addEventListener('input', this.updateToolbarUI.bind(this));
      editor.addEventListener('selectionchange', this.updateToolbarUI.bind(this));
    }
  }

  // Setup toolbar event handlers

  // Apply formatting to editor content
  applyFormat(command) {
    // This method is now handled by editor-manager.js
    const editorMgr = this.editorManager; // Use getter
    if (editorMgr) {
      // Execute the command directly since formatText was removed
      document.execCommand(command, false, null);
      if (editorMgr.updateToolbarActiveStates) {
        editorMgr.updateToolbarActiveStates();
      }
      // Ensure editor has focus
      const editor = document.getElementById('articleContent');
      if (editor) {
        editor.focus();
      }
    } else {
      // Fallback implementation if editorManager is not available
      document.execCommand(command, false, null);
      this.updateToolbarUI(); // Use our own update method
      // Ensure editor has focus
      const editor = document.getElementById('articleContent');
      if (editor) {
        editor.focus();
      }
    }
  }

  // Update toolbar UI based on current selection
  updateToolbarUI() {
    // This method is now handled by editor-manager.js
    const editorMgr = this.editorManager; // Use getter
    if (editorMgr) {
      editorMgr.updateToolbarActiveStates();
    } else {
      // Fallback to direct implementation if editorManager is not available
      this.updateToolbarActiveStates();
    }
  }

  // Update toolbar active states based on current selection (for fallback implementation)
  updateToolbarActiveStates() {
    const toolbar = document.getElementById('toolbar');
    if (!toolbar) return;

    // Check formatting states using document.queryCommandState
    const boldActive = document.queryCommandState('bold');
    const italicActive = document.queryCommandState('italic');
    const underlineActive = document.queryCommandState('underline');
    const strikethroughActive = document.queryCommandState('strikeThrough');
    const unorderedListActive = document.queryCommandState('insertUnorderedList');
    const orderedListActive = document.queryCommandState('insertOrderedList');

    // Update buttons with data-command attributes based on current formatting state
    const boldBtn = toolbar.querySelector('[data-command="bold"]');
    const italicBtn = toolbar.querySelector('[data-command="italic"]');
    const underlineBtn = toolbar.querySelector('[data-command="underline"]');
    const strikethroughBtn = toolbar.querySelector('[data-command="strikeThrough"]');
    const listBtn = toolbar.querySelector('[data-command="insertUnorderedList"]');
    const orderedListBtn = toolbar.querySelector('[data-command="insertOrderedList"]');

    if (boldBtn) {
      boldBtn.classList.toggle('active', boldActive);
    }
    if (italicBtn) {
      italicBtn.classList.toggle('active', italicActive);
    }
    if (underlineBtn) {
      underlineBtn.classList.toggle('active', underlineActive);
    }
    if (strikethroughBtn) {
      strikethroughBtn.classList.toggle('active', strikethroughActive);
    }
    if (listBtn) {
      // Special handling for list buttons to ensure mutual exclusivity
      listBtn.classList.toggle('active', unorderedListActive && !orderedListActive);
    }
    if (orderedListBtn) {
      // Special handling for list buttons to ensure mutual exclusivity
      orderedListBtn.classList.toggle('active', orderedListActive && !unorderedListActive);
    }
  }

  // Set up article form events
  setupArticleFormEvents() {
    // Set up all button events using event delegation
    document.getElementById('add-tag-mobile-btn')?.addEventListener('click', () => this.tagsField?.commitTyped());
    document.getElementById('upload-image-btn')?.addEventListener('click', () => this.uploadImage());
    document.getElementById('saveArticleBtn')?.addEventListener('click', (e) => runExclusive(e.currentTarget, () => this.saveArticle()));
    document.getElementById('saveDraftBtn')?.addEventListener('click', (e) => runExclusive(e.currentTarget, () => this.saveDraft()));
    document.getElementById('loadDraftBtn')?.addEventListener('click', () => this.openDraftsModal());
    document.getElementById('resetArticleBtn')?.addEventListener('click', () => {
      this.resetArticle();
    });
    document.getElementById('clearArticleFormBtn')?.addEventListener('click', () => this.clearArticleForm());
    document.getElementById('previewArticleBtn')?.addEventListener('click', () => this.previewArticle());
    document.getElementById('closePreviewBtn')?.addEventListener('click', () => this.closePreview());

    // Роли привязаны к серверу — при смене сервера сбрасываем выбранные
    // роли (они относятся к старому серверу) и грузим варианты нового.
    document.getElementById('articleServer')?.addEventListener('change', (e) => {
      if (this.rolesField) this.rolesField.setValues([]);
      this.loadRolesForArticleField(e.target.value);
      this.loadArticleHubsForFranchise(e.target.value, { selectedHubId: null });
      if (this.articleLayersEnabled) {
        this.layerRolesField?.setValues([]);
        this.loadRoleCatalogForLayers(e.target.value);
      }
    });
    document.getElementById('articleHub')?.addEventListener('change', () => this.updateArticleFranchisePath());
    document.getElementById('articleHubStatusFilter')?.addEventListener('change', () => {
      const selectedHubId = document.getElementById('articleHub')?.value || null;
      this.loadArticleHubsForFranchise(document.getElementById('articleServer')?.value, { selectedHubId });
    });

    // Многослойность (см. setLayersMode/renderArticleLayersList выше).
    document.getElementById('articleLayersToggle')?.addEventListener('change', (e) => {
      this.setLayersMode(e.target.checked);
    });
    document.getElementById('articleLayersAddBtn')?.addEventListener('click', () => {
      this.snapshotActiveLayer();
      this.articleLayers.push({ roles: [], public: false, title: '', tags: [], content: { version: 1, blocks: [] } });
      this.loadLayerIntoForm(this.articleLayers.length - 1);
    });
    // Копия выбранного слоя (роли+заголовок+текст) как новый слой выше —
    // чтобы не набирать заново почти такой же текст следующего слоя.
    // Глубокая копия content (JSON.parse/stringify) — иначе оригинал и
    // дубликат делили бы один и тот же вложенный объект блоков, и правка
    // одного меняла бы другой молча.
    document.getElementById('articleLayersDuplicateBtn')?.addEventListener('click', () => {
      this.snapshotActiveLayer();
      const source = this.articleLayers[this.activeLayerIndex];
      if (!source) return;
      this.articleLayers.push({
        roles: source.roles.map((r) => ({ ...r })),
        public: !!source.public,
        title: source.title ? `${source.title} (копия)` : '',
        tags: [...(source.tags || [])],
        content: JSON.parse(JSON.stringify(source.content))
      });
      this.loadLayerIntoForm(this.articleLayers.length - 1);
    });
    document.getElementById('articleLayersList')?.addEventListener('click', (e) => {
      const moveBtn = e.target.closest('.article-layer-pill-move');
      if (moveBtn) {
        this.moveArticleLayer(parseInt(moveBtn.dataset.index, 10), parseInt(moveBtn.dataset.move, 10));
        return;
      }
      const removeBtn = e.target.closest('.article-layer-pill-remove');
      if (removeBtn) {
        const idx = parseInt(removeBtn.dataset.index, 10);
        if (this.articleLayers.length <= 1) return; // хотя бы один слой должен остаться
        this.articleLayers.splice(idx, 1);
        // Индекс активного слоя мог сместиться — выбираем ближайший.
        const nextIndex = Math.min(this.activeLayerIndex >= idx ? Math.max(0, this.activeLayerIndex - 1) : this.activeLayerIndex, this.articleLayers.length - 1);
        this.loadLayerIntoForm(nextIndex);
        return;
      }
      const pill = e.target.closest('.article-layer-pill');
      if (pill) {
        const idx = parseInt(pill.dataset.index, 10);
        if (idx === this.activeLayerIndex) return;
        this.snapshotActiveLayer();
        this.loadLayerIntoForm(idx);
      }
    });

    // Add beforeunload event listener to warn user about unsaved changes
    window.addEventListener('beforeunload', (e) => {
      // Слушатель живёт на window и переживает уход со страницы статей —
      // если формы в DOM уже нет, предупреждать и сохранять нечего.
      const titleEl = document.getElementById('articleTitle');
      const contentEl = document.getElementById('articleContent');
      if (!titleEl || !contentEl) return;

      // Check if there's content in the form that hasn't been saved
      const title = titleEl.value;
      const content = contentEl.innerHTML;

      // Открыта уже существующая статья (editArticle() пишет её id в
      // data-article-id кнопки сохранения). Черновик из неё не делаем: он не
      // помнит, что относится к статье, и после перезагрузки подставился бы
      // в режиме создания — "Опубликовать" породило бы дубликат статьи.
      // Сама статья на сервере при этом цела; несохранённые правки лишь
      // предупреждаем о потере.
      const isEditingExistingArticle = !!document.getElementById('saveArticleBtn')?.getAttribute('data-article-id');

      // If there's content, warn the user about potential data loss
      const hasContent = !this.isDraftContentEmpty(content);
      if (title.trim() || hasContent) {
        // Черновик автосохраняется на выход только если в редакторе реально
        // есть содержимое — один заголовок без единого блока в редакторе
        // черновиком не считается (см. требование "если содержание статьи
        // пустое, мы не отправляем её в черновик при выходе"): иначе
        // checkAndOfferDraft() при следующем заходе на страницу подставлял
        // бы пустую "статью" из одного заголовка.
        if (hasContent && !isEditingExistingArticle) {
          try {
            // Ответа на запрос при закрытии вкладки уже не дождаться,
            // поэтому копия ложится в офлайн-очередь (при следующем
            // заходе flushPendingDrafts() догрузит её сам), а параллельно
            // уходит keepalive-запрос — если он успеет, черновик сразу
            // появится и на других устройствах. keepalive ограничен ~64 КБ
            // тела; большой черновик доедет уже из очереди.
            const entry = {
              id: this.currentDraftId || this.newDraftId(),
              baseRev: this.currentDraftRev ?? null,
              updatedAt: Date.now(),
              data: this.collectArticleFormData(),
              offline: false
            };
            this.putPendingDraft(entry);
            this.currentDraftId = entry.id;

            const body = JSON.stringify({ data: entry.data, baseRev: entry.baseRev, updatedAt: entry.updatedAt });
            if (body.length < 60000) {
              fetch(`/api/drafts/${encodeURIComponent(entry.id)}`, {
                method: 'PUT',
                keepalive: true,
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${authManager.getToken()}` },
                body
              }).catch(() => {});
            }

            // Реальный черновик только что создан/обновлён — снимаем флаг
            // подавления автозагрузки (см. resetArticle()/suppressDraftAutoLoad()):
            // раз пользователь опять что-то пишет, следующий заход на
            // страницу снова должен предложить именно этот черновик.
            this.clearDraftAutoLoadSuppression();
          } catch (error) {
            console.error('Could not save draft before unload:', error);
          }
        }

        // Show a warning to the user
        e.preventDefault();
        e.returnValue = 'У вас есть несохраненные изменения. Вы уверены, что хотите покинуть страницу?';
      }
    });
  }

  // Initialize servers page
  async initServersPage() {
    this.setupServerFormEvents();
    await this.loadServersDirectory();
  }

  // makeAuthenticatedRequest всегда кладёт тело ответа сервера в result.data
  // (result.error существует только при сетевом сбое до получения ответа —
  // см. apiClient.makeAuthenticatedRequest в app.js), поэтому при
  // response.ok === false настоящий текст ошибки лежит в result.data.error.
  // Раньше весь блок "Сервера" читал именно result.error и почти всегда
  // показывал пользователю "undefined" вместо реальной причины отказа.
  serverApiError(result) {
    return (result && result.data && result.data.error) || (result && result.error) || 'Неизвестная ошибка';
  }

  // Аватар сервера — цвет и буква считаются на лету из названия, а не
  // хранятся в БД: в таблице servers нет колонки под иконку, так что поле
  // "Иконка" в старой форме создания сервера ничего не сохраняло — сервер
  // POST /api/servers всегда молча игнорировал его (см. src/routes/servers.routes.js).
  // Цвет привязан к названию (не к id), чтобы предпросмотр в модалке
  // "Создать сервер" — где id ещё не существует — совпадал с итоговым
  // цветом карточки после сохранения, без "прыжка" цвета при создании.
  serverAvatarPalette() {
    return ['#5865f2', '#eb459e', '#3ba55d', '#faa81a', '#00b0f4', '#ed4245', '#9b59b6', '#1abc9c'];
  }

  serverAvatarColorForName(name) {
    const str = (name || '').trim();
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = (hash * 31 + str.charCodeAt(i)) | 0;
    }
    const palette = this.serverAvatarPalette();
    return palette[Math.abs(hash) % palette.length];
  }

  serverAvatarInitial(name) {
    return ((name || '').trim().charAt(0) || '?').toUpperCase();
  }

  serverAvatarHtml(server) {
    return `<div class="server-avatar" style="background: ${this.serverAvatarColorForName(server.name)};">${this.escapeHtml(this.serverAvatarInitial(server.name))}</div>`;
  }

  applyServerAvatar(el, server) {
    if (!el) return;
    el.style.background = this.serverAvatarColorForName(server.name);
    el.textContent = this.serverAvatarInitial(server.name);
  }

  // Живой предпросмотр аватара в модалке "Создать сервер" — обновляется по
  // вводу названия тем же расчётом цвета/буквы, что и итоговая карточка.
  updateCreateServerAvatarPreview() {
    const el = document.getElementById('create-server-avatar-preview');
    if (!el) return;
    const name = document.getElementById('server-name')?.value || '';
    el.style.background = this.serverAvatarColorForName(name);
    el.textContent = this.serverAvatarInitial(name);
  }

  // Set up toolbar/modal events for the servers page — the fragment is
  // re-fetched from /views/servers.html every time /servers is opened, so
  // it's safe to always (re)bind here.
  setupServerFormEvents() {
    document.getElementById('create-server-btn')?.addEventListener('click', () => this.showCreateServerModal());
    document.getElementById('create-server-empty-btn')?.addEventListener('click', () => this.showCreateServerModal());
    document.getElementById('create-server-confirm-btn')?.addEventListener('click', (e) => runExclusive(e.currentTarget, () => this.createServer()));
    document.getElementById('cancel-create-server-btn')?.addEventListener('click', () => this.hideCreateServerModal());
    document.getElementById('create-server-close-btn')?.addEventListener('click', () => this.hideCreateServerModal());
    document.getElementById('create-server-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'create-server-modal') this.hideCreateServerModal();
    });
    document.getElementById('server-name')?.addEventListener('input', () => this.updateCreateServerAvatarPreview());
    // Автовысота описаний (настройки сервера, создание сервера, канал) —
    // один делегированный слушатель на фрагмент страницы: вкладки рабочей
    // области перерисовываются через innerHTML, а inline oninput на
    // мобильных срабатывал ненадёжно. focusin — пересчёт при открытии поля
    // (пока модалка была hidden, scrollHeight был 0).
    const serversRoot = document.getElementById('server-workspace')?.parentElement;
    if (serversRoot && !serversRoot.dataset.autogrowBound) {
      serversRoot.dataset.autogrowBound = '1';
      const grow = (e) => {
        if (e.target.matches?.('textarea[data-autogrow]')) this.autoGrowTextarea(e.target);
      };
      serversRoot.addEventListener('input', grow);
      serversRoot.addEventListener('focusin', grow);
      serversRoot.addEventListener('click', (e) => {
        const button = e.target.closest('[data-hub-action]');
        if (!button) return;
        e.preventDefault();
        e.stopPropagation();
        this.handleFranchiseHubAction(button.dataset.hubAction, button.dataset.hubId);
      });
      serversRoot.addEventListener('submit', (e) => {
        if (e.target.matches('[data-franchise-hub-form]')) {
          e.preventDefault();
          this.saveFranchiseHub(e.target);
        }
      });
      serversRoot.addEventListener('change', (e) => {
        if (e.target.matches('[data-hub-status]')) {
          this.changeFranchiseHubStatus(e.target.dataset.hubId, e.target.value);
        }
      });
    }

    // Поиск/сортировка каталога — работают локально по уже загруженному
    // списку (this.serversCache), без обращений к серверу.
    let serversSearchDebounce = null;
    document.getElementById('servers-search-input')?.addEventListener('input', () => {
      clearTimeout(serversSearchDebounce);
      serversSearchDebounce = setTimeout(() => this.renderServersGrid(), 150);
    });
    document.getElementById('servers-sort-select')?.addEventListener('change', () => this.renderServersGrid());
    document.getElementById('servers-hubs-filter')?.addEventListener('change', () => this.renderServersGrid());

    // Рабочая область открытого сервера
    document.getElementById('server-workspace-back-btn')?.addEventListener('click', () => this.closeServerWorkspace());
    document.getElementById('server-workspace-tabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-server-tab]');
      if (btn) this.switchServerWorkspaceTab(btn.dataset.serverTab);
    });

    // Модалка "Добавить участника"
    document.getElementById('add-member-confirm-btn')?.addEventListener('click', () => this.confirmAddMember());
    document.getElementById('add-member-cancel-btn')?.addEventListener('click', () => this.hideAddMemberModal());
    document.getElementById('add-member-close-btn')?.addEventListener('click', () => this.hideAddMemberModal());
    document.getElementById('add-member-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'add-member-modal') this.hideAddMemberModal();
    });
    let addMemberSearchDebounce = null;
    document.getElementById('add-member-search')?.addEventListener('input', () => {
      clearTimeout(addMemberSearchDebounce);
      addMemberSearchDebounce = setTimeout(() => this.runAddMemberSearch(), 200);
    });
    // На document, а не на сам инпут — чтобы клик мимо выпадашки её закрывал.
    // Вешается один раз за всё время жизни страницы (не при каждом заходе на
    // /servers, в отличие от остальных обработчиков этого метода): document
    // не пересоздаётся при повторной загрузке партиала, а add-member-search
    // внутри него ищем каждый раз заново через getElementById.
    if (!this._addMemberOutsideClickBound) {
      document.addEventListener('click', (e) => {
        const wrap = document.getElementById('add-member-search')?.closest('.servers-user-search');
        if (wrap && !wrap.contains(e.target)) this.hideAddMemberSearchDropdown();
      });
      this._addMemberOutsideClickBound = true;
    }

    // Модалка "Назначить роль" (id и методы с префиксом server- — см.
    // комментарий в servers.html про коллизию с users-list.html)
    document.getElementById('server-assign-role-confirm-btn')?.addEventListener('click', () => this.confirmServerAssignRole());
    document.getElementById('server-assign-role-cancel-btn')?.addEventListener('click', () => this.hideServerAssignRoleModal());
    document.getElementById('server-assign-role-close-btn')?.addEventListener('click', () => this.hideServerAssignRoleModal());
    document.getElementById('server-assign-role-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'server-assign-role-modal') this.hideServerAssignRoleModal();
    });

    // Модалка создания/редактирования роли
    document.getElementById('server-role-editor-save-btn')?.addEventListener('click', (e) => runExclusive(e.currentTarget, () => this.saveServerRoleEditor()));
    document.getElementById('server-role-editor-cancel-btn')?.addEventListener('click', () => this.hideServerRoleEditorModal());
    document.getElementById('server-role-editor-close-btn')?.addEventListener('click', () => this.hideServerRoleEditorModal());
    document.getElementById('server-role-editor-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'server-role-editor-modal') this.hideServerRoleEditorModal();
    });

    // Модалка смены владельца (root only)
    document.getElementById('change-owner-confirm-btn')?.addEventListener('click', () => this.confirmChangeOwner());
    document.getElementById('change-owner-cancel-btn')?.addEventListener('click', () => this.hideChangeOwnerModal());
    document.getElementById('change-owner-close-btn')?.addEventListener('click', () => this.hideChangeOwnerModal());
    document.getElementById('change-owner-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'change-owner-modal') this.hideChangeOwnerModal();
    });

    // Модалка создания/редактирования канала
    document.getElementById('channel-editor-save-btn')?.addEventListener('click', (e) => runExclusive(e.currentTarget, () => this.saveChannelEditor()));
    document.getElementById('channel-editor-cancel-btn')?.addEventListener('click', () => this.hideChannelEditorModal());
    document.getElementById('channel-editor-close-btn')?.addEventListener('click', () => this.hideChannelEditorModal());
    document.getElementById('channel-editor-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'channel-editor-modal') this.hideChannelEditorModal();
    });
  }

  // Show create server modal
  showCreateServerModal() {
    const modal = document.getElementById('create-server-modal');
    if (modal) modal.hidden = false;
    this.updateCreateServerAvatarPreview();
    document.getElementById('server-name')?.focus();
  }

  // Hide create server modal
  hideCreateServerModal() {
    const modal = document.getElementById('create-server-modal');
    if (modal) modal.hidden = true;
    document.getElementById('server-name').value = '';
    document.getElementById('server-description').value = '';
    this.updateCreateServerAvatarPreview();
  }

  // Create server
  async createServer() {
    const name = document.getElementById('server-name').value.trim();
    const description = document.getElementById('server-description').value.trim();

    if (!name) {
      showMessage('Название франшизы обязательно', 'error');
      return;
    }

    try {
      const result = await apiClient.createServer({ name, description });

      if (result.success) {
        showMessage('Франшиза успешно создана!', 'success');
        this.hideCreateServerModal();
        await this.loadServersDirectory();
      } else {
        showMessage(`Ошибка создания франшизы: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка при создании франшизы: ${error.message}`, 'error');
    }
  }

  // Initialize settings page
  async initSettingsPage() {
    await this.setupSettingsFormEvents();
    // Initialize backup/cleanup panels after DOM update
    setTimeout(() => {
      if (typeof initBackupPage === 'function') {
        console.log('[SPA] Вызов initBackupPage');
        initBackupPage();
      } else {
        console.warn('[SPA] initBackupPage не найден');
      }
      if (typeof initCleanupPage === 'function') {
        console.log('[SPA] Вызов initCleanupPage');
        initCleanupPage();
      } else {
        console.warn('[SPA] initCleanupPage не найден');
      }
      if (typeof initArticleMigrationPage === 'function') {
        initArticleMigrationPage();
      } else {
        console.warn('[SPA] initArticleMigrationPage не найден');
      }
    }, 100);
  }

  // Additional methods for handling articles functionality
  // (These would be implementations of the methods mentioned in setupArticleFormEvents)
  // Теги/роли теперь ведёт ChipField (см. public/chip-field.js,
  // this.tagsField/this.rolesField) — старые addTag/
  // removeTag и весь чекбоксовый UI ролей отсюда убраны.

  selectCoverFromFile() {
    // Trigger the hidden file input
    const fileInput = document.getElementById('articleImageFileInput');
    fileInput.click();
  }

  async handleCoverFileSelect(inputElement) {
    const file = inputElement.files[0];
    if (!file) {
      return;
    }

    // Validate file type
    if (!file.type.startsWith('image/')) {
      showMessage('Пожалуйста, выберите файл изображения', 'error');
      return;
    }

    // Проверяем размер файла по единым системным настройкам из админ-панели
    const limits = window.SystemLimits
      ? await window.SystemLimits.getMaxImageSize()
      : { mb: 20, bytes: 20 * 1024 * 1024 };
    if (file.size > limits.bytes) {
      showMessage(`Размер файла превышает допустимый лимит (${limits.mb}MB)`, 'error');
      return;
    }

    // Create a preview using object URL
    const previewImg = document.getElementById('articleCoverImagePreview');
    const previewContainer = document.getElementById('articleCoverPreview');
    const fileNameElement = document.getElementById('coverFileName');

    if (previewImg) {
        previewImg.src = URL.createObjectURL(file);
    }

    if (fileNameElement) {
        fileNameElement.textContent = file.name;
    }

    if (previewContainer) {
        previewContainer.style.display = 'flex';
    }

    // Upload the file
    this.uploadCoverFile(file);
  }

  async uploadCoverFile(file) {
    const formData = new FormData();
    formData.append('image', file); // Ключ 'image' должен совпадать с тем, что ждет сервер

    try {
        const response = await fetch('/api/upload-image', { // ИСПРАВЛЕНО: правильный URL для загрузки изображений
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${authManager.getToken()}`
            },
            body: formData
        });

        // Проверяем Content-Type ответа
        const contentType = response.headers.get('content-type');
        if (!contentType || !contentType.includes('application/json')) {
            const textResponse = await response.text();
            console.error('Server returned non-JSON response:', textResponse.substring(0, 500));
            throw new Error('Сервер вернул некорректный ответ (не JSON). Проверьте логи сервера.');
        }

        const result = await response.json();
        if (response.ok) {
            // Update the hidden input field with the uploaded URL
            document.getElementById('articleImageFile').value = result.url;

            // Update the image preview to use the uploaded URL
            document.getElementById('articleCoverImagePreview').src = result.url;

            showMessage('Обложка успешно загружена!', 'success');
        } else {
            throw new Error(result.error || 'Ошибка сервера');
        }
    } catch (error) {
        console.error('Upload error:', error);
        showMessage('Ошибка при загрузке изображения: ' + error.message, 'error');
    }
  }

  selectCoverFromUrl() {
    const url = prompt("Введите URL изображения для обложки:");
    if (!url) {
      return; // User cancelled
    }

    // Validate URL format
    try {
      new URL(url);
    } catch (e) {
      showMessage('Пожалуйста, введите корректный URL изображения', 'error');
      return;
    }

    // Show image preview
    const previewImg = document.getElementById('articleCoverImagePreview');
    const previewContainer = document.getElementById('articleCoverPreview');
    const fileNameElement = document.getElementById('coverFileName');

    previewImg.src = url;
    fileNameElement.textContent = 'URL: ' + url.substring(0, 30) + (url.length > 30 ? '...' : '');
    previewContainer.style.display = 'flex';

    // Set the URL in the hidden input field for saving
    document.getElementById('articleImageFile').value = url;

    showMessage('Обложка установлена из URL!', 'success');
  }

  removeArticleCover() {
    const previewContainer = document.getElementById('articleCoverPreview');
    const fileInput = document.getElementById('articleImageFileInput');
    const hiddenInput = document.getElementById('articleImageFile');
    const fileNameElement = document.getElementById('coverFileName');

    previewContainer.style.display = 'none';
    fileInput.value = ''; // Clear the file input
    hiddenInput.value = '';
    fileNameElement.textContent = '';

    showMessage('Обложка удалена', 'info');
  }

  async uploadImage() {
    const fileInput = document.getElementById('articleCoverInput');
    if (!fileInput || !fileInput.files[0]) return;

    const file = fileInput.files[0];
    const limits = window.SystemLimits
      ? await window.SystemLimits.getMaxImageSize()
      : { mb: 20, bytes: 20 * 1024 * 1024 };
    if (file.size > limits.bytes) {
      showMessage(`Размер файла превышает допустимый лимит (${limits.mb}MB)`, 'error');
      return;
    }

    const formData = new FormData();
    formData.append('image', file);

    try {
        // ИСПРАВЛЕНО: Используем правильный URL для загрузки изображений
        const response = await fetch('/api/upload-image', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${authManager.getToken()}`
            },
            body: formData
        });

        const text = await response.text(); // Сначала читаем как текст
        try {
            const result = JSON.parse(text); // Пытаемся превратить в JSON
            if (response.ok && result.url) {
                document.getElementById('articleImagePreview').src = result.url;
                showMessage('Обложка загружена!', 'success');
            } else {
                showMessage('Ошибка сервера: ' + (result.error || 'Неизвестно'), 'error');
            }
        } catch (jsonErr) {
            console.error("Сервер ответил HTML-кодом вместо JSON. Вот ответ:", text);
            showMessage("Критическая ошибка: сервер прислал HTML. Возможно, путь /api/upload-image не существует.", 'error');
        }
    } catch (error) {
        console.error('Upload catch:', error);
        showMessage('Ошибка загрузки: ' + error.message, 'error');
    }
  }

  async saveArticle() {
    // 1. Ищем кнопку именно в текущем контейнере
    const saveBtn = document.getElementById('saveArticleBtn');
    // ВАЖНО: берем ID, который туда записал ArticlesModule.editArticle
    const articleId = saveBtn ? saveBtn.getAttribute('data-article-id') : null;

    console.log("Пытаюсь сохранить статью. ID:", articleId); // Для отладки

    // Автор в тело запроса не входит — сервер сам проставляет его из токена
    // при создании и не даёт менять при редактировании (см. articleAuthor
    // в articles.html и PUT/POST /api/articles в articles.routes.js).
    // Исключение — владелец: его управление авторами (author_id/
    // co_author_ids) сервер принимает только от is_root; у остальных этого
    // состояния нет вовсе (см. collectArticleAuthorsPayload).
    const articleData = {
        ...this.collectArticleFormData(),
        ...(articleId ? this.collectArticleAuthorsPayload() : {}),
        description: ''
    };

    // 2. РЕШАЕМ: КУДА И КАК ШЛЕМ
    const method = articleId ? 'PUT' : 'POST';
    const url = articleId ? `/api/articles/${encodeURIComponent(articleId)}` : '/api/articles';

    try {
        const response = await fetch(url, {
            method: method,
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${authManager.getToken()}`
            },
            body: JSON.stringify(articleData)
        });

        // Проверяем, не прислал ли сервер HTML вместо JSON
        const contentType = response.headers.get("content-type");
        if (!contentType || !contentType.includes("application/json")) {
            const text = await response.text();
            console.error("Сервер прислал не JSON:", text);
            throw new Error("Сервер вернул ошибку (HTML). Проверьте путь /api/articles");
        }

        const result = await response.json();
        if (response.ok) {
            showMessage(articleId ? 'Статья успешно обновлена!' : 'Статья создана!', 'success');
            // Опубликованный черновик больше не нужен — удаляем именно его
            // (остальные черновики, в том числе с других устройств, не трогаем).
            if (this.currentDraftId) this.removeDraftEverywhere(this.currentDraftId);
            this.currentDraftId = null; // Clear current draft ID after successful save
            this.currentDraftRev = null;
            this.navigateTo('/articles');
        } else {
            showMessage(`Ошибка: ${result.error || 'Неизвестная ошибка'}`, 'error');
        }
    } catch (error) {
        console.error('Save error:', error);
        showMessage('Ошибка при сохранении: ' + error.message, 'error');
    }
  }

  clearArticleForm() {
    document.getElementById('articleTitle').value = '';
    document.getElementById('articleContent').innerHTML = '';
    if (this.tagsField) this.tagsField.setValues([]);
    document.getElementById('articleImageFile').value = '';
    document.getElementById('articleImageFileInput').value = '';
    document.getElementById('articleCoverPreview').style.display = 'none';
    document.getElementById('coverFileName').textContent = '';

    // Reset article status and trigger UI update
    const lockedSelect = document.getElementById('articleLocked');
    lockedSelect.value = 'false'; // Reset article status to unlocked (open)
    // Trigger change event to update UI
    const lockedChangeEvent = new Event('change', { bubbles: true });
    lockedSelect.dispatchEvent(lockedChangeEvent);

    // Reset server field and trigger any related UI updates (сбросит и роли —
    // см. обработчик 'change' в setupArticleFormEvents)
    const serverSelect = document.getElementById('articleServer');
    serverSelect.value = ''; // Reset server field to default (empty/"No server")
    const serverChangeEvent = new Event('change', { bubbles: true });
    serverSelect.dispatchEvent(serverChangeEvent);

    this.resetArticleAuthorInfo();

    // Многослойность — сброс к пустому одиночному состоянию (см.
    // initArticleChipFields, та же исходная форма).
    this.articleLayersEnabled = false;
    this.articleLayers = [];
    this.activeLayerIndex = 0;
    this._layersStateKnown = true;
    document.getElementById('articleLayersToggle').checked = false;
    document.getElementById('articleLayersPanel').hidden = true;
    document.getElementById('articleLegacyAccessRow').hidden = false;
    document.getElementById('articleLegacyRolesRow').hidden = false;
    const layerHint = document.getElementById('articleLayerEditingHint');
    if (layerHint) { layerHint.hidden = true; layerHint.textContent = ''; }
    this.layerRolesField?.setValues([]);
    const publicCheckboxReset = document.getElementById('articleLayerPublicCheckbox');
    if (publicCheckboxReset) publicCheckboxReset.checked = false;
    this.updateLayerPublicRow();

    this.closeDraftsModal();
    this.currentDraftId = null; // Clear current draft ID
    this.currentDraftRev = null;
    this._lastLoadedDraftData = null;
    const draftStatusEl = document.getElementById('draftSaveStatus');
    if (draftStatusEl) draftStatusEl.hidden = true;

    // Reset to create mode
    document.getElementById('article-form-title').textContent = 'Создать новую статью';
    document.getElementById('saveArticleBtn').textContent = 'Опубликовать';
    document.getElementById('saveArticleBtn').removeAttribute('data-article-id');
  }

  // ===== Черновики: сервер + офлайн-очередь =====
  //
  // Основное хранилище черновиков — сервер (GET/PUT/DELETE /api/drafts,
  // см. src/services/drafts-store.js): черновик привязан к профилю и
  // открывается с любого устройства. localStorage — только очередь
  // офлайн-копий (articleDraftsPending:<userId>): каждое сохранение сначала
  // пишется туда, потом уходит на сервер, и после успешного ответа копия
  // удаляется. Если сети нет (или вкладку закрыли раньше ответа), копия
  // остаётся в очереди и сама догружается при первой возможности —
  // flushPendingDrafts() на старте, при возвращении сети ('online') и при
  // возвращении во вкладку.
  //
  // Запись очереди: { id, baseRev, updatedAt, data, offline }. baseRev —
  // серверная rev, с которой начали правку (null — черновика на сервере
  // ещё нет); offline — копия хотя бы раз не смогла уйти из-за сети (тогда
  // о её загрузке стоит сказать пользователю отдельно).

  draftsStorageKey() {
    const user = typeof authManager !== 'undefined' ? authManager.getUser() : null;
    return `articleDraftsPending:${user && user.id != null ? user.id : 'anon'}`;
  }

  getPendingDrafts() {
    try {
      const raw = localStorage.getItem(this.draftsStorageKey());
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.filter((d) => d && d.id && d.data) : [];
    } catch (error) {
      console.error('Error reading pending drafts:', error);
      return [];
    }
  }

  setPendingDrafts(list) {
    localStorage.setItem(this.draftsStorageKey(), JSON.stringify(list));
  }

  putPendingDraft(entry) {
    const list = this.getPendingDrafts().filter((d) => d.id !== entry.id);
    list.unshift(entry);
    this.setPendingDrafts(list);
  }

  // onlyIfUpdatedAt — снять копию, только если в очереди всё ещё та самая
  // версия, что ушла на сервер: пока запрос летел, пользователь мог
  // сохранить черновик ещё раз, и эту более свежую копию терять нельзя.
  removePendingDraft(id, onlyIfUpdatedAt = null) {
    try {
      const list = this.getPendingDrafts();
      const next = list.filter((d) => !(d.id === id && (onlyIfUpdatedAt == null || d.updatedAt === onlyIfUpdatedAt)));
      if (next.length !== list.length) this.setPendingDrafts(next);
    } catch (error) {
      console.error('Error removing pending draft:', error);
    }
  }

  markPendingOffline(id) {
    try {
      const list = this.getPendingDrafts();
      const item = list.find((d) => d.id === id);
      if (item && !item.offline) {
        item.offline = true;
        this.setPendingDrafts(list);
      }
    } catch (error) { /* не критично */ }
  }

  // Старые черновики (до серверного хранения) лежали в общем для браузера
  // ключе articleDrafts — переносим их в очередь текущего пользователя,
  // откуда они уедут на сервер обычным путём.
  migrateLegacyDrafts() {
    try {
      const raw = localStorage.getItem('articleDrafts');
      if (!raw) return;
      const legacy = JSON.parse(raw);
      if (Array.isArray(legacy) && legacy.length) {
        const pending = this.getPendingDrafts();
        const known = new Set(pending.map((d) => d.id));
        legacy.forEach((d) => {
          if (!d || typeof d !== 'object') return;
          const { id, timestamp, description, ...data } = d;
          const safeId = /^[A-Za-z0-9_-]{1,64}$/.test(String(id || '')) ? id : this.newDraftId();
          if (known.has(safeId)) return;
          pending.push({ id: safeId, baseRev: null, updatedAt: Number(timestamp) || Date.now(), data, offline: true });
        });
        this.setPendingDrafts(pending);
      }
      localStorage.removeItem('articleDrafts');
    } catch (error) {
      console.error('Could not migrate legacy drafts:', error);
    }
  }

  newDraftId() {
    return `draft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  async draftsFetch(method, path, body, base = '/api/drafts') {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${authManager.getToken()}`
      },
      body: body ? JSON.stringify(body) : undefined
    });
    let json = null;
    try { json = await response.json(); } catch (e) { /* пустое/не-JSON тело */ }
    return { ok: response.ok, status: response.status, json };
  }

  // Все отправки черновиков идут строго по очереди: два быстрых
  // сохранения подряд иначе ушли бы с одной и той же baseRev, и второе
  // сервер принял бы за конфликт с первым.
  queueDraftPush(entry) {
    const run = () => this.pushDraft(entry);
    this._draftPushChain = (this._draftPushChain || Promise.resolve()).then(run, run);
    return this._draftPushChain;
  }

  // Отправить одну копию на сервер. Возвращает { status: 'ok' | 'offline'
  // | 'conflict' | 'error' }. Копия остаётся в очереди при 'offline' и
  // 'error'; при конфликте она пересохраняется отдельным черновиком.
  async pushDraft(entry) {
    // Пока запрос стоял в очереди, копию могли удалить ("Сбросить",
    // удаление из списка) или заменить более свежим сохранением — тогда
    // отправлять её уже нельзя/незачем.
    if (!this.getPendingDrafts().some((d) => d.id === entry.id && d.updatedAt === entry.updatedAt)) {
      return { status: 'skipped' };
    }
    this._draftRevs = this._draftRevs || {};
    const baseRev = this._draftRevs[entry.id] ?? entry.baseRev ?? null;
    let res;
    try {
      res = await this.draftsFetch('PUT', `/${encodeURIComponent(entry.id)}`, {
        data: entry.data, baseRev, updatedAt: entry.updatedAt
      });
    } catch (error) {
      this.markPendingOffline(entry.id);
      return { status: 'offline' };
    }

    if (res.ok && res.json) {
      this._draftRevs[entry.id] = res.json.rev;
      if (this.currentDraftId === entry.id) {
        this.currentDraftRev = res.json.rev;
        this._lastLoadedDraftData = entry.data; // см. hasUnsavedDraftChanges
      }
      this.removePendingDraft(entry.id, entry.updatedAt);
      return { status: 'ok', rev: res.json.rev };
    }

    if (res.status === 409) {
      // Черновик тем временем сохранили с другого устройства. Ни свою
      // версию, ни чужую не теряем — свою кладём рядом, новым черновиком
      // с пометкой в названии.
      const copy = {
        id: this.newDraftId(),
        baseRev: null,
        updatedAt: entry.updatedAt,
        offline: entry.offline,
        data: { ...entry.data, title: `${entry.data.title || 'Без названия'} (копия с этого устройства)` }
      };
      this.removePendingDraft(entry.id, entry.updatedAt);
      this.putPendingDraft(copy);
      if (this.currentDraftId === entry.id) {
        this.currentDraftId = copy.id;
        this.currentDraftRev = null;
        const titleEl = document.getElementById('articleTitle');
        if (titleEl) titleEl.value = copy.data.title;
      }
      await this.pushDraft(copy);
      return { status: 'conflict', newId: copy.id };
    }

    // 5xx — сервер временно недоступен: ведём себя как без сети.
    if (res.status >= 500) {
      this.markPendingOffline(entry.id);
      return { status: 'offline' };
    }
    return { status: 'error', error: (res.json && res.json.error) || `Ошибка ${res.status}` };
  }

  // Догрузить на сервер всё, что осталось в очереди. Параллельные вызовы
  // (старт + 'online' + возврат во вкладку) склеиваются в один.
  flushPendingDrafts() {
    if (this._flushingDrafts) return this._flushingDrafts;
    if (typeof authManager === 'undefined' || !authManager.isAuthenticated()) return Promise.resolve();

    this._flushingDrafts = (async () => {
      this.migrateLegacyDrafts();
      // Старые копии — первыми, чтобы более свежие правки не оказались
      // под ними.
      const pending = this.getPendingDrafts().sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
      let uploaded = 0;
      let conflicts = 0;
      for (const entry of pending) {
        const result = await this.queueDraftPush(entry);
        if (result.status === 'offline') break; // сети нет — дальше пробовать бессмысленно
        if (result.status === 'ok' && entry.offline) uploaded++;
        if (result.status === 'conflict') conflicts++;
      }
      if (uploaded) showMessage(`Офлайн-копии черновиков загружены на сервер: ${uploaded}`, 'success');
      if (conflicts) showMessage(`Черновик изменили на другом устройстве — офлайн-версия сохранена отдельным черновиком (${conflicts})`, 'warning');
      if (uploaded || conflicts) this.refreshDraftsModalIfOpen();
    })().catch((error) => {
      console.error('Error flushing pending drafts:', error);
    }).finally(() => {
      this._flushingDrafts = null;
    });
    return this._flushingDrafts;
  }

  // Один раз на страницу (роутер пересоздаётся при перелогине) —
  // обработчики зовут актуальный глобальный spaRouter.
  bindDraftSyncListeners() {
    if (window._draftSyncListenersBound) return;
    window._draftSyncListenersBound = true;
    const flush = () => { if (spaRouter) spaRouter.flushPendingDrafts(); };
    window.addEventListener('online', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') flush();
    });
  }

  async saveDraft() {
    // Check if form is empty before saving
    const title = document.getElementById('articleTitle').value;
    const content = document.getElementById('articleContent').innerHTML;

    // If form is empty, don't save a draft
    if (!title.trim() && this.isDraftContentEmpty(content)) {
      showMessage('Невозможно сохранить черновик: форма пуста', 'warning');
      return;
    }

    let entry;
    try {
      entry = {
        id: this.currentDraftId || this.newDraftId(),
        baseRev: this.currentDraftRev ?? null,
        updatedAt: Date.now(),
        data: this.collectArticleFormData(),
        offline: false
      };
      // Сначала — локальная копия: что бы ни случилось с запросом,
      // черновик уже не потеряется.
      this.putPendingDraft(entry);
      this.currentDraftId = entry.id;

      // Пользователь явно сохранил черновик — снимаем возможный флаг
      // подавления автозагрузки, оставшийся от "Сбросить" (см.
      // suppressDraftAutoLoad()/checkAndOfferDraft()).
      this.clearDraftAutoLoadSuppression();
    } catch (error) {
      console.error('Error saving draft:', error);
      showMessage('Ошибка при сохранении черновика: ' + error.message, 'error');
      return;
    }

    const result = await this.queueDraftPush(entry);
    this.updateDraftSaveStatus(result.status);
    if (result.status === 'ok' || result.status === 'skipped') {
      showMessage('Черновик сохранён', 'success');
    } else if (result.status === 'offline') {
      showMessage('Нет связи с сервером — черновик сохранён на этом устройстве и загрузится сам, когда связь вернётся', 'warning');
    } else if (result.status === 'conflict') {
      showMessage('Этот черновик уже изменили на другом устройстве — ваша версия сохранена отдельным черновиком', 'warning');
    } else {
      showMessage(`Черновик сохранён только на этом устройстве: ${result.error}`, 'error');
    }
    this.refreshDraftsModalIfOpen();
  }

  // ===== Автосохранение черновика =====
  //
  // Раз в минуту (не чаще — чтобы не грузить слабые машины) сравниваем
  // форму с последней сохранённой версией открытого черновика и, только
  // если что-то изменилось, тихо сохраняем её тем же путём, что и кнопка
  // "Черновик" (офлайн-очередь -> сервер). Нет правок — нет ни записи в
  // localStorage, ни запроса. Правила те же, что у автосохранения при
  // закрытии вкладки (beforeunload): открытую опубликованную статью в
  // черновик не превращаем, один заголовок без текста черновиком не считаем.
  startDraftAutosave() {
    clearInterval(this._draftAutosaveTimer);
    this._draftAutosaveTimer = setInterval(() => this.autosaveDraft(), 60 * 1000);
  }

  async autosaveDraft() {
    const titleEl = document.getElementById('articleTitle');
    const contentEl = document.getElementById('articleContent');
    // Ушли со страницы редактора — таймер больше не нужен.
    if (!titleEl || !contentEl) {
      clearInterval(this._draftAutosaveTimer);
      this._draftAutosaveTimer = null;
      return;
    }
    if (this._draftAutosaving) return;
    if (document.getElementById('saveArticleBtn')?.getAttribute('data-article-id')) return;
    if (this.isDraftContentEmpty(contentEl.innerHTML)) return;

    let data;
    let json;
    try {
      data = this.collectArticleFormData();
      json = JSON.stringify(data);
    } catch (error) {
      return;
    }

    if (this.currentDraftId) {
      const pending = this.getPendingDrafts().find((d) => d.id === this.currentDraftId);
      const saved = pending ? pending.data : this._lastLoadedDraftData;
      if (saved && JSON.stringify(saved) === json) return; // ничего не изменилось
    }

    this._draftAutosaving = true;
    try {
      const entry = {
        id: this.currentDraftId || this.newDraftId(),
        baseRev: this.currentDraftRev ?? null,
        updatedAt: Date.now(),
        data,
        offline: false
      };
      this.putPendingDraft(entry);
      this.currentDraftId = entry.id;
      this.clearDraftAutoLoadSuppression();

      const result = await this.queueDraftPush(entry);
      this.updateDraftSaveStatus(result.status, true);
      // Конфликт молча не проглатываем — пользователь должен знать, что
      // дальше он пишет уже в копию.
      if (result.status === 'conflict') {
        showMessage('Этот черновик изменили на другом устройстве — дальше правки сохраняются в отдельную копию', 'warning');
      }
      this.refreshDraftsModalIfOpen();
    } catch (error) {
      console.error('Draft autosave failed:', error);
    } finally {
      this._draftAutosaving = false;
    }
  }

  // Строка рядом с кнопками черновика: когда и куда сохранили последний раз.
  updateDraftSaveStatus(status, auto = false) {
    const el = document.getElementById('draftSaveStatus');
    if (!el) return;
    const time = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    const prefix = auto ? 'Автосохранение' : 'Сохранено';
    el.classList.remove('is-offline', 'is-error');
    if (status === 'ok' || status === 'skipped' || status === 'conflict') {
      el.innerHTML = `<i class="fas fa-cloud"></i> ${prefix} в ${time}`;
      el.title = 'Черновик сохранён в профиле — доступен с любого устройства';
    } else if (status === 'offline') {
      el.classList.add('is-offline');
      el.innerHTML = `<i class="fas fa-plug"></i> ${prefix} в ${time} — только на устройстве`;
      el.title = 'Нет связи с сервером — черновик загрузится сам, когда связь вернётся';
    } else {
      el.classList.add('is-error');
      el.innerHTML = `<i class="fas fa-exclamation-triangle"></i> Не удалось сохранить на сервер`;
      el.title = '';
    }
    el.hidden = false;
  }

  // Удалить черновик и из очереди, и с сервера. false — до сервера
  // достучаться не удалось (локальная копия при этом уже снята). Идёт
  // через ту же очередь, что и сохранения: иначе DELETE мог бы обогнать
  // ещё не ушедший PUT этого же черновика, и тот воскресил бы его.
  removeDraftEverywhere(draftId) {
    this.removePendingDraft(draftId);
    if (this._draftRevs) delete this._draftRevs[draftId];
    const run = async () => {
      try {
        const res = await this.draftsFetch('DELETE', `/${encodeURIComponent(draftId)}`);
        return res.ok;
      } catch (error) {
        return false;
      }
    };
    this._draftPushChain = (this._draftPushChain || Promise.resolve()).then(run, run);
    return this._draftPushChain;
  }

  // --- Флаг "не предлагать черновик автоматически" — выставляется
  // resetArticle() и снимается любым действием, означающим, что пользователь
  // снова осознанно работает с черновиком (saveDraft(), автосохранение на
  // выход с непустым контентом, ручная loadDraft()). Отдельный ключ в
  // localStorage, а не поле на this — должен пережить закрытие вкладки и
  // повторный заход на страницу, то же самое, ради чего сами черновики
  // лежат в localStorage, а не просто в памяти.
  isDraftAutoLoadSuppressed() {
    return localStorage.getItem('articleDraftAutoLoadSuppressed') === '1';
  }

  suppressDraftAutoLoad() {
    try {
      localStorage.setItem('articleDraftAutoLoadSuppressed', '1');
    } catch (error) {
      console.error('Could not set draft auto-load suppression flag:', error);
    }
  }

  clearDraftAutoLoadSuppression() {
    try {
      localStorage.removeItem('articleDraftAutoLoadSuppressed');
    } catch (error) {
      console.error('Could not clear draft auto-load suppression flag:', error);
    }
  }

  // Открыть черновик: несинхронизированная локальная копия (это самая
  // свежая правка на этом устройстве) важнее серверной версии; нет
  // копии — берём с сервера.
  async loadDraft(draftId, { silent = false, force = false } = {}) {
    if (!force) {
      if (this._editingArticleId || this._pendingEditArticleId) {
        console.warn('[Draft] loadDraft skipped because article edit is in progress');
        return false;
      }
      const currentEditing = !!document.getElementById('saveArticleBtn')?.getAttribute('data-article-id');
      if (currentEditing) {
        console.warn('[Draft] loadDraft skipped because an existing article is open for editing');
        return false;
      }
    } else {
      this._editingArticleId = null;
      this._pendingEditArticleId = null;
      const saveBtn = document.getElementById('saveArticleBtn');
      if (saveBtn) {
        saveBtn.removeAttribute('data-article-id');
        saveBtn.textContent = 'Опубликовать';
      }
      const formTitle = document.getElementById('article-form-title');
      if (formTitle) formTitle.textContent = 'Создать новую статью';
    }
    try {
      let draft = null;
      let rev = null;
      let updatedAt = null;
      const pending = this.getPendingDrafts().find((d) => d.id === draftId);
      if (pending) {
        draft = pending.data;
        rev = (this._draftRevs && this._draftRevs[draftId]) ?? pending.baseRev ?? null;
        updatedAt = pending.updatedAt;
      } else {
        let res;
        try {
          res = await this.draftsFetch('GET', `/${encodeURIComponent(draftId)}`);
        } catch (error) {
          showMessage('Нет связи с сервером — этот черновик сейчас недоступен', 'error');
          return false;
        }
        if (!res.ok || !res.json) {
          showMessage((res.json && res.json.error) || 'Черновик не найден', 'error');
          return false;
        }
        draft = res.json.data || {};
        rev = res.json.rev;
        updatedAt = res.json.updatedAt;
      }
      // Форма могла исчезнуть, пока шёл запрос (ушли на другую страницу).
      if (!document.getElementById('articleTitle')) return false;
      if (!force && (this._editingArticleId || this._pendingEditArticleId || !!document.getElementById('saveArticleBtn')?.getAttribute('data-article-id'))) {
        console.warn('[Draft] loadDraft aborted after fetch because article edit is active');
        return false;
      }

      if (draft) {
        // Из окна черновиков можно переключаться с одного черновика на
        // другой — сначала полностью очищаем форму, иначе обложка/сервер
        // предыдущего черновика остались бы, если в новом их нет.
        this.clearArticleForm();

        // Populate the form with draft data
        document.getElementById('articleTitle').value = draft.title || '';

        // Handle server selection
        if (draft.server) {
          document.getElementById('articleServer').value = draft.server;
        }
        await this.loadArticleHubsForFranchise(draft.server || '', { selectedHubId: draft.hub_id || null });

        document.getElementById('articleContent').innerHTML = draft.content || '';

        // Handle image
        if (draft.image) {
          document.getElementById('articleImageFile').value = draft.image;

          // Restore cover image preview
          const previewImg = document.getElementById('articleCoverImagePreview');
          const previewContainer = document.getElementById('articleCoverPreview');
          const fileNameElement = document.getElementById('coverFileName');

          if (previewImg) {
            previewImg.src = draft.image;
          }

          if (fileNameElement) {
            // Extract filename from image path for display
            try {
              const imageUrl = new URL(draft.image);
              const pathname = imageUrl.pathname;
              const filename = pathname.split('/').pop();
              if (filename && filename.length > 0) {
                fileNameElement.textContent = filename;
              } else {
                fileNameElement.textContent = 'URL: ' + draft.image.substring(0, 30) + (draft.image.length > 30 ? '...' : '');
              }
            } catch (e) {
              // If it's not a valid URL, just use the string
              fileNameElement.textContent = draft.image.substring(0, 30) + (draft.image.length > 30 ? '...' : '');
            }
          }

          if (previewContainer) {
            previewContainer.style.display = 'flex';
          }
        }

        // Handle locked status
        if (draft.locked !== undefined) {
          document.getElementById('articleLocked').value = draft.locked ? 'true' : 'false';
        }

        // Handle roles — сначала грузим варианты для сервера черновика (чтобы
        // чипы сразу показывали названия, а не ID), потом проставляем значения.
        if (this.rolesField) {
          const roleValues = Array.isArray(draft.roles) ? draft.roles.map(String) : [];
          if (draft.server) {
            this.loadRolesForArticleField(draft.server).then(() => this.rolesField.setValues(roleValues));
          } else {
            this.rolesField.setOptions([]);
            this.rolesField.setValues(roleValues);
          }
        }

        // Handle tags
        if (this.tagsField) this.tagsField.setValues(Array.isArray(draft.tags) ? draft.tags : []);

        // Многослойность — восстанавливаем весь стек слоёв и переключатель
        // (см. layersEnabled/activeLayerIndex в collectArticleFormData), а
        // не только заголовок/текст того одного слоя, что был открыт в
        // момент "Черновик" (раньше остальные слои молча терялись при
        // восстановлении черновика). Черновику доверяем полностью — это не
        // серверная статья, откуда что-то могло не долететь, а то, что сам
        // же пользователь сохранил как черновик.
        this.articleLayers = Array.isArray(draft.layers)
          ? draft.layers.map((l) => ({
              roles: Array.isArray(l.roles) ? l.roles : [],
              public: !!l.public,
              title: l.title || '',
              image: typeof l.image === 'string' && l.image ? l.image : null,
              tags: Array.isArray(l.tags) ? l.tags : [],
              content: l.content || { version: 1, blocks: [] }
            }))
          : [];
        this.activeLayerIndex = Number.isInteger(draft.activeLayerIndex)
          && draft.activeLayerIndex >= 0 && draft.activeLayerIndex < this.articleLayers.length
          ? draft.activeLayerIndex
          : 0;
        this._layersStateKnown = true;
        const layersEnabled = !!draft.layersEnabled && this.articleLayers.length > 0;
        document.getElementById('articleLayersToggle').checked = layersEnabled;
        this.setLayersMode(layersEnabled);

        this.resetArticleAuthorInfo();

        // Черновик не знает, к какой опубликованной статье относится, —
        // всегда открываем его в режиме создания, иначе "Обновить статью"
        // перезаписало бы статью, которая была открыта до этого.
        document.getElementById('article-form-title').textContent = 'Создать новую статью';
        document.getElementById('saveArticleBtn').textContent = 'Опубликовать';
        document.getElementById('saveArticleBtn').removeAttribute('data-article-id');

        // Set the current draft ID to enable overwriting
        this.currentDraftId = draftId;
        this.currentDraftRev = rev;
        this._draftRevs = this._draftRevs || {};
        if (rev != null) this._draftRevs[draftId] = rev;
        // Снимок формы сразу после загрузки — по нему окно черновиков
        // понимает, есть ли в редакторе несохранённые правки (см.
        // hasUnsavedDraftChanges).
        this._lastLoadedDraftData = this.collectArticleFormData();

        // Пользователь явно загрузил черновик (сам или через checkAndOfferDraft
        // при заходе на страницу) — снимаем возможный флаг подавления
        // автозагрузки, оставшийся от предыдущего "Сбросить".
        this.clearDraftAutoLoadSuppression();

        if (!silent) {
          const timestamp = updatedAt ? new Date(updatedAt).toLocaleString('ru-RU') : '';
          showMessage(`Загружен черновик "${draft.title || 'Без названия'}"${timestamp ? `, сохранённый ${timestamp}` : ''}`, 'info');
        }

        return true;
      }
      return false;
    } catch (error) {
      console.error('Error loading draft:', error);
      showMessage('Ошибка при загрузке черновика', 'error');
      return false;
    }
  }

  // Check for and load draft if form is empty
  async checkAndOfferDraft() {
    if (this._editingArticleId || this._pendingEditArticleId) {
      this.flushPendingDrafts();
      return;
    }
    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.get('editArticle') || searchParams.get('edit')) {
      this.flushPendingDrafts();
      return;
    }
    // Пользователь недавно нажал "Сбросить" — это осознанный выбор начать с
    // чистого листа, а не просто "форма сейчас пустая" (см. requirement
    // "если пользователь нажал сбросить статью... черновик не откроется,
    // даже если пользователь ничего не заполнял"). Флаг снимается сам, как
    // только появится новый реальный черновик (saveDraft()/beforeunload с
    // непустым контентом) или пользователь сам откроет черновик из списка
    // (loadDraft()) — до тех пор автоподстановка молчит.
    if (this.isDraftAutoLoadSuppressed()) {
      this.flushPendingDrafts();
      return;
    }

    const isFormEmpty = () => {
      const titleEl = document.getElementById('articleTitle');
      const contentEl = document.getElementById('articleContent');
      if (!titleEl || !contentEl) return false;
      const editingExisting = !!document.getElementById('saveArticleBtn')?.getAttribute('data-article-id') || !!this._editingArticleId || !!this._pendingEditArticleId;
      return !editingExisting && !titleEl.value.trim() && this.isDraftContentEmpty(contentEl.innerHTML);
    };
    if (!isFormEmpty()) {
      this.flushPendingDrafts();
      return;
    }

    try {
      await this.flushPendingDrafts();
      if (this._editingArticleId || this._pendingEditArticleId) return;
      const { items } = await this.fetchDraftList();
      if (this._editingArticleId || this._pendingEditArticleId) return;
      // Пока шли запросы, пользователь мог начать писать или открыть
      // статью — тогда ничего не подставляем.
      if (items.length && isFormEmpty() && !this.isDraftAutoLoadSuppressed() && !this._editingArticleId && !this._pendingEditArticleId) {
        await this.loadDraft(items[0].id); // Most recent draft
      }
    } catch (error) {
      console.error('Error checking draft:', error);
    }
  }

  // Reset article form to empty state (or revert to original loaded article if editing)
  async resetArticle() {
    const saveBtn = document.getElementById('saveArticleBtn');
    const articleId = saveBtn ? saveBtn.getAttribute('data-article-id') : null;
    if (articleId) {
      const ok = window.confirmDialog
        ? await window.confirmDialog.open({
            title: "Сбросить изменения?",
            message: "Сбросить все внесённые изменения к исходному варианту статьи?",
            confirmLabel: "Сбросить изменения",
            cancelLabel: "Отмена",
            danger: true
          })
        : confirm("Сбросить все внесённые изменения к исходному варианту статьи?");
      if (ok) {
        await this.editArticle(articleId);
        showMessage('Изменения сброшены к исходной статье', 'info');
      }
      return;
    }

    const ok = window.confirmDialog
      ? await window.confirmDialog.open({
          title: "Сбросить форму статьи?",
          message: "Вы уверены, что хотите сбросить все данные формы?",
          confirmLabel: "Сбросить",
          cancelLabel: "Отмена",
          danger: true
        })
      : confirm("Вы уверены, что хотите сбросить все данные формы?");
    if (ok) {
      this.clearArticleForm();

      // "Сбросить" лишь очищает форму и отвязывает её от открытого
      // черновика. Сами сохранённые черновики НЕ удаляются: ранее здесь
      // вызывался removeDraftEverywhere(currentDraftId), и только что
      // сохранённый черновик исчезал после нажатия "Сбросить". Удалить
      // черновик можно только вручную в окне "Мои черновики" (или он
      // удаляется при публикации статьи). Форма пустая, поэтому
      // автосохранение и сохранение при выходе её не запишут, а флаг ниже
      // не даёт автозагрузке молча подставить черновик заново.
      this.suppressDraftAutoLoad();

      showMessage('Форма сброшена до пустого состояния', 'info');
    }
  }

  // ===== Окно "Мои черновики" =====
  //
  // Мини-витрина в духе Ибрипедии (те же .antropedia-card*, только
  // компактнее — см. .drafts-modal в global-styles.css): обложка, название,
  // кусок текста, теги и время последней правки, плюс поиск по названию,
  // тексту и тегам. Модалка создаётся лениво один раз и живёт в body —
  // как confirm-dialog.js, — поэтому переживает перезагрузку партиала
  // редактора.

  // Список для окна: серверные черновики + несинхронизированные копии из
  // очереди (у копии — приоритет: это более свежая правка). offline — до
  // сервера не достучались, показаны только копии этого устройства.
  async fetchDraftList() {
    let serverItems = [];
    let folders = [];
    let offline = false;
    try {
      const [res, foldersRes] = await Promise.all([
        this.draftsFetch('GET', ''),
        this.draftsFetch('GET', '', null, '/api/draft-folders').catch(() => null)
      ]);
      if (res.ok && Array.isArray(res.json)) serverItems = res.json;
      else offline = true;
      if (foldersRes && foldersRes.ok && Array.isArray(foldersRes.json)) folders = foldersRes.json;
      else if (Array.isArray(this._draftsFolders)) folders = this._draftsFolders; // оставляем прежний список
    } catch (error) {
      offline = true;
      if (Array.isArray(this._draftsFolders)) folders = this._draftsFolders;
    }

    const byId = new Map(serverItems.map((d) => [d.id, { ...d, onServer: true, pending: false }]));
    this.getPendingDrafts().forEach((p) => {
      const data = p.data || {};
      const server = byId.get(p.id);
      byId.set(p.id, {
        id: p.id,
        folderId: server ? server.folderId || null : null,
        title: data.title || '',
        text: this.draftContentToText(data.content),
        image: data.image || '',
        tags: this.draftTags(data),
        locked: !!data.locked,
        createdAt: server ? server.createdAt : p.updatedAt,
        updatedAt: p.updatedAt,
        onServer: !!server,
        pending: true
      });
    });

    const items = [...byId.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return { items, folders, offline };
  }

  // Содержимое редактора — не HTML, а JSON документа блоков (см.
  // shimInnerHTML в editor-manager.js). Разбираем его в документ; старые
  // черновики из localStorage могли хранить просто текст — тогда это один
  // абзац.
  parseDraftContent(content) {
    if (content && typeof content === 'object') return content;
    const str = String(content || '').trim();
    if (!str) return { version: 1, blocks: [] };
    if (str[0] === '{') {
      try {
        const doc = JSON.parse(str);
        if (doc && Array.isArray(doc.blocks)) return doc;
      } catch (e) { /* не JSON — ниже как текст */ }
    }
    return { version: 1, blocks: [{ type: 'paragraph', data: { markdown: str } }] };
  }

  // Пустой редактор — это не только пустая строка: новая статья начинается
  // с одного пустого абзаца, и такой документ черновиком не считаем (иначе
  // автосохранение и закрытие вкладки плодили бы пустые черновики).
  // Любой другой блок (картинка, таблица, код...) — уже содержимое.
  isDraftContentEmpty(content) {
    const doc = this.parseDraftContent(content);
    return doc.blocks.every((b) => b && b.type === 'paragraph' && !String((b.data && b.data.markdown) || '').trim());
  }

  // Теги черновика для списка: у многослойного общих тегов нет (см.
  // collectArticleFormData) — показываем теги всех его слоёв. Тот же
  // расчёт на сервере — rowToSummary в src/services/drafts-store.js.
  draftTags(data) {
    const own = Array.isArray(data.tags) ? data.tags : [];
    const layerTags = Array.isArray(data.layers)
      ? data.layers.flatMap((l) => (l && Array.isArray(l.tags) ? l.tags : []))
      : [];
    return [...new Set([...own, ...layerTags].map(String))];
  }

  draftContentToText(content) {
    const doc = this.parseDraftContent(content);
    try {
      if (window.blocksToExcerptText) return window.blocksToExcerptText(doc, 5000);
    } catch (e) { /* ниже — запасной вариант */ }
    return doc.blocks.map((b) => (b && b.data && b.data.markdown) || '').join(' ').replace(/\s+/g, ' ').trim().slice(0, 5000);
  }

  ensureDraftsModal() {
    if (this._draftsModalEls && document.body.contains(this._draftsModalEls.overlay)) return this._draftsModalEls;

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay drafts-modal';
    overlay.id = 'draftsModal';
    overlay.hidden = true;
    overlay.innerHTML = `
      <div class="modal-box drafts-modal-box" role="dialog" aria-modal="true" aria-labelledby="draftsModalTitle">
        <div class="modal-header">
          <div>
            <h3 id="draftsModalTitle"><i class="fas fa-folder-open"></i> Мои черновики</h3>
            <p class="modal-subtitle" id="draftsModalSubtitle">Хранятся в профиле — доступны с любого устройства</p>
          </div>
          <button type="button" class="modal-close" data-action="close" aria-label="Закрыть">&times;</button>
        </div>
        <div class="drafts-modal-toolbar">
          <div class="drafts-modal-search">
            <i class="fas fa-search"></i>
            <input type="search" id="draftsModalSearch" placeholder="Поиск по названию, тексту и тегам..." autocomplete="off">
          </div>
          <select id="draftsModalSort" class="drafts-modal-sort" aria-label="Сортировка">
            <option value="updated">Недавно изменённые</option>
            <option value="created">Недавно созданные</option>
            <option value="title">По названию</option>
          </select>
          <button type="button" class="drafts-modal-select-btn" data-action="new-folder" title="Создать папку (внутри открытой сейчас папки)">
            <i class="fas fa-folder-plus"></i> <span>Папка</span>
          </button>
          <button type="button" class="drafts-modal-select-btn" data-action="toggle-select" title="Выбрать несколько черновиков — удалить или перенести в папку">
            <i class="far fa-check-square"></i> <span>Выбрать</span>
          </button>
        </div>
        <div class="drafts-modal-status" id="draftsModalStatus" hidden></div>
        <div class="drafts-modal-crumbs" id="draftsModalCrumbs" hidden></div>
        <div class="drafts-modal-body">
          <div class="drafts-modal-folders" id="draftsModalFolders" hidden></div>
          <div class="drafts-modal-grid" id="draftsModalGrid"></div>
          <div class="drafts-modal-empty" id="draftsModalEmpty" hidden></div>
        </div>
        <div class="modal-footer">
          <span class="drafts-modal-count" id="draftsModalCount"></span>
          <div class="drafts-modal-select-actions" hidden>
            <button type="button" class="btn btn-secondary" data-action="select-all"><i class="fas fa-check-double"></i> Все</button>
            <button type="button" class="btn btn-secondary" data-action="move-selected"><i class="fas fa-folder"></i> В папку</button>
            <button type="button" class="btn btn-danger" data-action="delete-selected"><i class="fas fa-trash"></i> Удалить</button>
          </div>
          <button type="button" class="btn btn-secondary" data-action="close">Закрыть</button>
        </div>
        <div class="drafts-move-menu" id="draftsMoveMenu" role="menu" hidden></div>
      </div>
    `;
    document.body.appendChild(overlay);

    const els = {
      overlay,
      search: overlay.querySelector('#draftsModalSearch'),
      sort: overlay.querySelector('#draftsModalSort'),
      status: overlay.querySelector('#draftsModalStatus'),
      grid: overlay.querySelector('#draftsModalGrid'),
      folders: overlay.querySelector('#draftsModalFolders'),
      crumbs: overlay.querySelector('#draftsModalCrumbs'),
      moveMenu: overlay.querySelector('#draftsMoveMenu'),
      empty: overlay.querySelector('#draftsModalEmpty'),
      count: overlay.querySelector('#draftsModalCount'),
      selectBtn: overlay.querySelector('[data-action="toggle-select"]'),
      selectActions: overlay.querySelector('.drafts-modal-select-actions'),
      deleteSelectedBtn: overlay.querySelector('[data-action="delete-selected"]'),
      moveSelectedBtn: overlay.querySelector('[data-action="move-selected"]')
    };
    this._draftsModalEls = els;

    try {
      const savedSort = localStorage.getItem('draftsModalSort');
      if (savedSort && els.sort.querySelector(`option[value="${savedSort}"]`)) els.sort.value = savedSort;
    } catch (e) { /* не критично */ }

    overlay.addEventListener('click', (e) => {
      // Меню "Перенести в папку": выбор пункта или клик мимо — закрывает его.
      const moveItem = e.target.closest('[data-action="move-to"]');
      if (moveItem) {
        const ids = this._draftsMoveIds || [];
        const movingFolder = this._draftsMoveFolderId;
        this.closeDraftsMoveMenu();
        if (movingFolder) this.moveDraftFolder(movingFolder, moveItem.dataset.folderId || null);
        else this.moveDraftsToFolder(ids, moveItem.dataset.folderId || null);
        return;
      }
      if (e.target.closest('[data-action="move-to-new"]')) {
        const ids = this._draftsMoveIds || [];
        this.closeDraftsMoveMenu();
        this.createDraftFolder(ids);
        return;
      }
      if (!els.moveMenu.hidden && !e.target.closest('#draftsMoveMenu')) {
        this.closeDraftsMoveMenu();
        return;
      }
      if (e.target === overlay || e.target.closest('[data-action="close"]')) {
        this.closeDraftsModal();
        return;
      }
      if (e.target.closest('[data-action="new-folder"]')) { this.createDraftFolder(); return; }
      const crumb = e.target.closest('[data-action="folder-open"]');
      if (crumb) { this.openDraftsFolder(crumb.dataset.folderId || null); return; }
      const moveFolderBtn = e.target.closest('[data-action="move-folder"]');
      if (moveFolderBtn) { this.openDraftsMoveMenu([], moveFolderBtn, this._draftsFolderId); return; }
      if (e.target.closest('[data-action="rename-folder"]')) { this.renameDraftFolder(this._draftsFolderId); return; }
      if (e.target.closest('[data-action="delete-folder"]')) { this.deleteDraftFolder(this._draftsFolderId); return; }
      if (e.target.closest('[data-action="toggle-select"]')) { this.setDraftsSelectMode(!this._draftsSelectMode); return; }
      if (e.target.closest('[data-action="select-all"]')) { this.selectAllVisibleDrafts(); return; }
      if (e.target.closest('[data-action="delete-selected"]')) { this.deleteSelectedDrafts(); return; }
      const moveSelected = e.target.closest('[data-action="move-selected"]');
      if (moveSelected) {
        if (this._draftsSelected && this._draftsSelected.size) this.openDraftsMoveMenu(Array.from(this._draftsSelected), moveSelected);
        return;
      }
      const folderTile = e.target.closest('.drafts-folder');
      if (folderTile) { this.openDraftsFolder(folderTile.dataset.folderId); return; }
      // Режим выбора: клик по карточке только отмечает её.
      if (this._draftsSelectMode) {
        const selCard = e.target.closest('.drafts-card');
        if (selCard) this.toggleDraftSelected(selCard.dataset.id);
        return;
      }
      const deleteBtn = e.target.closest('[data-action="delete-draft"]');
      if (deleteBtn) {
        e.stopPropagation();
        this.deleteDraft(deleteBtn.dataset.id);
        return;
      }
      const moveBtn = e.target.closest('[data-action="move-draft"]');
      if (moveBtn) {
        e.stopPropagation();
        this.openDraftsMoveMenu([moveBtn.dataset.id], moveBtn);
        return;
      }
      const tagPill = e.target.closest('[data-action="filter-tag"]');
      if (tagPill) {
        e.stopPropagation();
        els.search.value = tagPill.dataset.value;
        this.renderDraftsModal();
        return;
      }
      const card = e.target.closest('.drafts-card');
      if (card) this.openDraftFromModal(card.dataset.id);
    });
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!els.moveMenu.hidden) this.closeDraftsMoveMenu();
        else if (this._draftsSelectMode) this.setDraftsSelectMode(false);
        else this.closeDraftsModal();
      } else if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('drafts-folder')) {
        e.preventDefault();
        this.openDraftsFolder(e.target.dataset.folderId);
      } else if (this._draftsSelectMode && (e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('drafts-card')) {
        e.preventDefault();
        this.toggleDraftSelected(e.target.dataset.id);
      } else if (e.key === 'Enter' && e.target === els.search) {
        // Enter в поиске — открыть первый найденный черновик.
        const first = els.grid.querySelector('.drafts-card');
        if (first) this.openDraftFromModal(first.dataset.id);
      } else if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('drafts-card')) {
        e.preventDefault();
        this.openDraftFromModal(e.target.dataset.id);
      }
    });
    els.search.addEventListener('input', () => this.renderDraftsModal());

    // Перетаскивание карточки черновика или плитки папки на папку (или на
    // папку в строке пути, "Все черновики" — верхний уровень) — то же, что
    // кнопки "В папку"/"Переместить папку". На тач-экранах drag&drop нет —
    // там только кнопки.
    overlay.addEventListener('dragstart', (e) => {
      const card = e.target.closest?.('.drafts-card, .drafts-folder');
      if (!card || this._draftsSelectMode) return;
      const isFolder = card.classList.contains('drafts-folder');
      this._draftsDrag = isFolder ? { folderId: card.dataset.folderId } : { draftId: card.dataset.id };
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', isFolder ? card.dataset.folderId : card.dataset.id); } catch (err) { /* не критично */ }
      card.classList.add('is-dragging');
    });
    overlay.addEventListener('dragend', () => {
      overlay.querySelectorAll('.is-dragging, .is-drop-target').forEach((el) => el.classList.remove('is-dragging', 'is-drop-target'));
      this._draftsDrag = null;
    });
    const dropTarget = (e) => {
      const drag = this._draftsDrag;
      if (!drag) return null;
      const target = e.target.closest?.('.drafts-folder, [data-action="folder-open"]');
      // Папку нельзя бросить на саму себя.
      if (!target || (drag.folderId && target.dataset.folderId === drag.folderId)) return null;
      return target;
    };
    overlay.addEventListener('dragover', (e) => {
      const target = dropTarget(e);
      if (!target) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      target.classList.add('is-drop-target');
    });
    overlay.addEventListener('dragleave', (e) => {
      const target = dropTarget(e);
      if (target && !target.contains(e.relatedTarget)) target.classList.remove('is-drop-target');
    });
    overlay.addEventListener('drop', (e) => {
      const target = dropTarget(e);
      if (!target) return;
      e.preventDefault();
      target.classList.remove('is-drop-target');
      const drag = this._draftsDrag;
      this._draftsDrag = null;
      const folderId = target.dataset.folderId || null;
      if (drag.folderId) this.moveDraftFolder(drag.folderId, folderId);
      else if (drag.draftId) this.moveDraftsToFolder([drag.draftId], folderId);
    });
    els.sort.addEventListener('change', () => {
      try { localStorage.setItem('draftsModalSort', els.sort.value); } catch (e) { /* не критично */ }
      this.renderDraftsModal();
    });

    return els;
  }

  async openDraftsModal() {
    const els = this.ensureDraftsModal();
    els.overlay.hidden = false;
    // «Назад» (в том числе системная на телефоне) закрывает окно черновиков.
    if (!this._draftsModalHist) this._draftsModalHist = window.modalHistory.open(() => this.closeDraftsModal({ fromHistory: true }));
    els.search.value = '';
    this.setDraftsSelectMode(false);
    els.grid.innerHTML = '<div class="drafts-modal-loading"><i class="fas fa-spinner fa-spin"></i> Загрузка черновиков...</div>';
    els.empty.hidden = true;
    els.status.hidden = true;
    els.count.textContent = '';
    setTimeout(() => els.search.focus(), 0);

    // Сначала догружаем офлайн-копии — тогда список сразу показывает их
    // как обычные серверные черновики.
    await this.flushPendingDrafts();
    await this.refreshDraftsModalIfOpen();
  }

  // fromHistory — закрыто кнопкой «Назад» (запись истории уже снята).
  closeDraftsModal({ fromHistory = false } = {}) {
    this.closeDraftsMoveMenu();
    if (this._draftsModalEls) this._draftsModalEls.overlay.hidden = true;
    const hist = this._draftsModalHist;
    this._draftsModalHist = null;
    if (hist && !fromHistory) window.modalHistory.close(hist);
  }

  async refreshDraftsModalIfOpen() {
    const els = this._draftsModalEls;
    if (!els || els.overlay.hidden) return;
    const { items, folders, offline } = await this.fetchDraftList();
    this._draftsModalItems = items;
    this._draftsFolders = folders;
    this._draftsModalOffline = offline;
    this.renderDraftsModal();
  }

  normalizeDraftSearch(str) {
    return String(str || '').toLowerCase().replace(/ё/g, 'е');
  }

  renderDraftsModal() {
    const els = this._draftsModalEls;
    if (!els) return;
    const all = this._draftsModalItems || [];

    const pendingCount = all.filter((d) => d.pending).length;
    if (this._draftsModalOffline) {
      els.status.hidden = false;
      els.status.className = 'drafts-modal-status is-offline';
      els.status.innerHTML = '<i class="fas fa-plug"></i> Нет связи с сервером — показаны только копии, сохранённые на этом устройстве. Они загрузятся сами, когда связь вернётся.';
    } else if (pendingCount) {
      els.status.hidden = false;
      els.status.className = 'drafts-modal-status is-pending';
      els.status.innerHTML = `<i class="fas fa-cloud-upload-alt"></i> Ждут синхронизации: ${pendingCount}`;
    } else {
      els.status.hidden = true;
    }

    // Папки (вложенные): на каждом уровне — плитки дочерних папок и
    // черновики, лежащие прямо в текущей папке. Поиск идёт по текущей
    // папке вместе со всеми вложенными (из корня — по всем черновикам), у
    // карточки тогда подписан путь к её папке. Черновик/папка со ссылкой на
    // несуществующую папку (удалили с другого устройства) — в корне.
    const folders = this._draftsFolders || [];
    const tree = this.buildDraftFolderIndex(folders);
    if (this._draftsFolderId && !tree.byId.has(this._draftsFolderId)) this._draftsFolderId = null;
    const currentFolderId = this._draftsFolderId || null;
    const folderOf = (d) => (d.folderId && tree.byId.has(d.folderId) ? d.folderId : null);
    const subtree = currentFolderId ? tree.descendants(currentFolderId) : null; // папка + вложенные

    const query = this.normalizeDraftSearch(els.search.value.trim().replace(/^#/, ''));
    const terms = query.split(/\s+/).filter(Boolean);
    const scope = terms.length
      ? (subtree ? all.filter((d) => subtree.has(folderOf(d))) : all)
      : all.filter((d) => folderOf(d) === currentFolderId);
    let items = terms.length
      ? scope.filter((d) => {
        const haystack = this.normalizeDraftSearch(`${d.title} ${d.text} ${(d.tags || []).join(' ')}`);
        return terms.every((t) => haystack.includes(t));
      })
      : scope.slice();

    const esc = (v) => this.escapeDraftHtml(v);
    if (currentFolderId) {
      const path = tree.path(currentFolderId);
      const parents = path.slice(0, -1).map((f) => `
        <span class="drafts-crumb-sep">/</span>
        <button type="button" class="drafts-crumb-link" data-action="folder-open" data-folder-id="${esc(f.id)}" title="Открыть папку (сюда можно перетащить черновик или папку)">${esc(f.name)}</button>`).join('');
      els.crumbs.hidden = false;
      els.crumbs.innerHTML = `
        <button type="button" class="drafts-crumb-root" data-action="folder-open" data-folder-id="" title="Все черновики (сюда можно перетащить черновик или папку, чтобы вынести на верхний уровень)"><i class="fas fa-home"></i> Все черновики</button>
        ${parents}
        <span class="drafts-crumb-sep">/</span>
        <span class="drafts-crumb-current"><i class="fas fa-folder-open"></i> ${esc(path[path.length - 1].name)}</span>
        <button type="button" class="drafts-crumb-btn" data-action="rename-folder" title="Переименовать папку"><i class="fas fa-pen"></i></button>
        <button type="button" class="drafts-crumb-btn" data-action="move-folder" title="Переместить папку в другую папку"><i class="fas fa-share"></i></button>
        <button type="button" class="drafts-crumb-btn is-danger" data-action="delete-folder" title="Удалить папку (содержимое останется)"><i class="fas fa-trash"></i></button>
      `;
    } else {
      els.crumbs.hidden = true;
      els.crumbs.innerHTML = '';
    }

    const childFolders = terms.length ? [] : tree.children(currentFolderId);
    els.folders.hidden = !childFolders.length;
    if (childFolders.length) {
      // Счётчик — все черновики внутри, включая вложенные папки.
      els.folders.innerHTML = childFolders.map((f) => {
        const inside = tree.descendants(f.id);
        const count = all.filter((d) => inside.has(folderOf(d))).length;
        const subCount = inside.size - 1;
        return `
        <div class="drafts-folder" data-folder-id="${esc(f.id)}" tabindex="0" draggable="true" title="Открыть папку${subCount ? ` · вложенных папок: ${subCount}` : ''}">
          <i class="fas fa-folder"></i>
          <span class="drafts-folder-name">${esc(f.name)}</span>
          ${subCount ? '<i class="fas fa-layer-group drafts-folder-nested" aria-hidden="true"></i>' : ''}
          <span class="drafts-folder-count">${count}</span>
        </div>`;
      }).join('');
    } else {
      els.folders.innerHTML = '';
    }

    const sort = els.sort.value;
    if (sort === 'created') items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    else if (sort === 'title') items.sort((a, b) => (a.title || 'Без названия').localeCompare(b.title || 'Без названия', 'ru'));
    else items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    if (terms.length) els.count.textContent = `Найдено ${items.length} из ${scope.length}`;
    else if (currentFolderId) els.count.textContent = `В папке: ${all.filter((d) => subtree.has(folderOf(d))).length} · всего черновиков: ${all.length}`;
    else els.count.textContent = all.length ? `Всего черновиков: ${all.length}` : '';

    if (!items.length) {
      els.grid.innerHTML = '';
      if (terms.length) {
        els.empty.hidden = false;
        els.empty.innerHTML = `<i class="fas fa-search"></i><div>Ничего не найдено по запросу «${this.escapeDraftHtml(els.search.value.trim())}»</div>`;
      } else if (currentFolderId && !childFolders.length) {
        els.empty.hidden = false;
        els.empty.innerHTML = '<i class="fas fa-folder-open"></i><div>Папка пуста</div><div class="drafts-modal-empty-hint">Перенесите сюда черновик кнопкой <i class="fas fa-folder"></i> на его карточке или перетащите карточку на папку.</div>';
      } else if (!all.length && !folders.length) {
        els.empty.hidden = false;
        els.empty.innerHTML = '<i class="fas fa-file-alt"></i><div>Черновиков пока нет</div><div class="drafts-modal-empty-hint">Нажмите «💾 Черновик» в редакторе, чтобы сохранить статью и вернуться к ней позже — с этого или другого устройства.</div>';
      } else {
        // На этом уровне только папки — плиток достаточно.
        els.empty.hidden = true;
      }
      this.updateDraftsSelectUI();
      return;
    }

    els.empty.hidden = true;
    // Подпись папки на карточке — только когда в списке смешаны папки
    // (поиск): путь от текущей папки до папки черновика.
    const folderLabel = (d) => {
      const f = folderOf(d);
      if (!terms.length || f === currentFolderId) return null;
      const path = tree.path(f);
      const from = currentFolderId ? path.findIndex((x) => x.id === currentFolderId) + 1 : 0;
      return path.slice(from).map((x) => x.name).join(' / ');
    };
    els.grid.innerHTML = items.map((d) => this.buildDraftCardHtml(d, terms, folderLabel(d))).join('');
    this.updateDraftsSelectUI();
  }

  // ===== Выбор нескольких черновиков для удаления (только свои черновики,
  // поэтому доступно всем) =====

  setDraftsSelectMode(on) {
    this._draftsSelectMode = !!on;
    this._draftsSelected = new Set();
    this.renderDraftsModal();
    this.updateDraftsSelectUI();
  }

  toggleDraftSelected(id) {
    if (!id) return;
    if (!this._draftsSelected) this._draftsSelected = new Set();
    if (this._draftsSelected.has(id)) this._draftsSelected.delete(id);
    else this._draftsSelected.add(id);
    this.updateDraftsSelectUI();
  }

  // "Все" — только видимые сейчас карточки (с учётом поиска).
  selectAllVisibleDrafts() {
    const els = this._draftsModalEls;
    if (!els) return;
    els.grid.querySelectorAll('.drafts-card[data-id]').forEach((c) => this._draftsSelected.add(c.dataset.id));
    this.updateDraftsSelectUI();
  }

  updateDraftsSelectUI() {
    const els = this._draftsModalEls;
    if (!els) return;
    const on = !!this._draftsSelectMode;
    const selected = this._draftsSelected || new Set();
    // Отметки только на существующих черновиках (список мог обновиться).
    const ids = new Set((this._draftsModalItems || []).map((d) => d.id));
    selected.forEach((id) => { if (!ids.has(id)) selected.delete(id); });

    els.grid.classList.toggle('is-selecting', on);
    els.grid.querySelectorAll('.drafts-card[data-id]').forEach((c) => c.classList.toggle('is-selected', on && selected.has(c.dataset.id)));
    if (els.selectBtn) {
      els.selectBtn.classList.toggle('active', on);
      els.selectBtn.querySelector('span').textContent = on ? 'Отмена' : 'Выбрать';
    }
    if (els.selectActions) els.selectActions.hidden = !on;
    if (els.deleteSelectedBtn) {
      els.deleteSelectedBtn.disabled = !selected.size;
      els.deleteSelectedBtn.innerHTML = `<i class="fas fa-trash"></i> Удалить${selected.size ? ` (${selected.size})` : ''}`;
    }
    if (els.moveSelectedBtn) els.moveSelectedBtn.disabled = !selected.size;
    if (on) els.count.textContent = selected.size ? `Выбрано: ${selected.size}` : 'Нажмите на черновики для выбора';
  }

  async deleteSelectedDrafts() {
    const ids = Array.from(this._draftsSelected || []);
    if (!ids.length) return;
    const ok = window.confirmDialog
      ? await window.confirmDialog.open({ message: `Удалить выбранные черновики (${ids.length})? Они пропадут на всех устройствах.` })
      : confirm(`Удалить выбранные черновики (${ids.length})?`);
    if (!ok) return;

    const items = this._draftsModalItems || [];
    let offlineOnly = 0;
    for (const id of ids) {
      const item = items.find((d) => d.id === id);
      const removed = await this.removeDraftEverywhere(id);
      if (!removed && !(item && !item.onServer)) offlineOnly++;
      if (id === this.currentDraftId) {
        this.currentDraftId = null;
        this.currentDraftRev = null;
      }
    }
    if (offlineOnly) {
      showMessage(`Удалено: ${ids.length}. Нет связи с сервером — ${offlineOnly} удалены только на этом устройстве и могут снова появиться в списке`, 'warning');
    } else {
      showMessage(`Удалено черновиков: ${ids.length}`, 'success');
    }
    this._draftsSelectMode = false;
    this._draftsSelected = new Set();
    await this.refreshDraftsModalIfOpen();
    this.updateDraftsSelectUI();
  }

  // ===== Папки черновиков (см. drafts-store.js — listFolders/moveDrafts) =====
  //
  // Папки вложенные: у папки есть parentId (null — верхний уровень).
  // Папка со ссылкой на несуществующего родителя (удалили с другого
  // устройства) считается папкой верхнего уровня.

  buildDraftFolderIndex(folders) {
    const byId = new Map(folders.map((f) => [f.id, f]));
    const parentOf = (id) => {
      const f = byId.get(id);
      return f && f.parentId && byId.has(f.parentId) ? f.parentId : null;
    };
    const kids = new Map();
    folders.forEach((f) => {
      const p = parentOf(f.id);
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(f);
    });
    const byName = (a, b) => a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' });
    kids.forEach((list) => list.sort(byName));
    const children = (id) => kids.get(id || null) || [];
    // Путь от верхнего уровня до папки (сама папка — последней). guard —
    // защита от цикла в битых данных.
    const path = (id) => {
      const out = [];
      for (let cur = id, guard = 0; cur && byId.has(cur) && guard < 50; cur = parentOf(cur), guard++) out.unshift(byId.get(cur));
      return out;
    };
    // Папка и все вложенные в неё (Set id).
    const descendants = (id) => {
      const out = new Set();
      const walk = (cur) => {
        if (out.has(cur)) return;
        out.add(cur);
        children(cur).forEach((c) => walk(c.id));
      };
      walk(id);
      return out;
    };
    // Все папки в порядке дерева с глубиной — для меню переноса.
    const flat = () => {
      const out = [];
      const walk = (id, depth) => children(id).forEach((f) => {
        out.push({ folder: f, depth });
        walk(f.id, depth + 1);
      });
      walk(null, 0);
      return out;
    };
    return { byId, children, path, descendants, flat };
  }

  openDraftsFolder(folderId) {
    const els = this._draftsModalEls;
    this._draftsFolderId = folderId || null;
    if (els) els.search.value = '';
    this.renderDraftsModal();
    if (els) els.overlay.querySelector('.drafts-modal-body').scrollTop = 0;
  }

  // Меню "Перенести в папку" у кнопки anchor: для черновиков ids или —
  // если передан folderId — для самой папки (её и вложенные в неё папки
  // в списке не показываем: туда её переместить нельзя).
  openDraftsMoveMenu(ids, anchor, folderId = null) {
    const els = this._draftsModalEls;
    if (!els || (!ids.length && !folderId)) return;
    this._draftsMoveIds = ids;
    this._draftsMoveFolderId = folderId || null;
    const esc = (v) => this.escapeDraftHtml(v);
    const items = this._draftsModalItems || [];
    const tree = this.buildDraftFolderIndex(this._draftsFolders || []);

    let same;
    let excluded = new Set();
    if (folderId) {
      const f = tree.byId.get(folderId);
      same = (f && f.parentId && tree.byId.has(f.parentId)) ? f.parentId : '';
      excluded = tree.descendants(folderId);
    } else {
      // Если все переносимые уже в одной папке — её пункт помечаем.
      const current = new Set(ids.map((id) => {
        const fid = (items.find((d) => d.id === id) || {}).folderId;
        return fid && tree.byId.has(fid) ? fid : '';
      }));
      same = current.size === 1 ? [...current][0] : undefined;
    }

    const itemHtml = (fid, icon, label, depth = 0) => `
      <button type="button" class="drafts-move-item${same === fid ? ' is-current' : ''}" role="menuitem" data-action="move-to" data-folder-id="${esc(fid)}" style="padding-left: ${10 + depth * 16}px">
        <i class="${icon}"></i> <span>${esc(label)}</span>${same === fid ? ' <i class="fas fa-check drafts-move-check"></i>' : ''}
      </button>`;
    els.moveMenu.innerHTML = `
      <div class="drafts-move-title">${folderId ? 'Переместить папку в' : 'Перенести в папку'}</div>
      ${itemHtml('', 'fas fa-home', folderId ? 'Верхний уровень' : 'Без папки')}
      ${tree.flat().filter(({ folder }) => !excluded.has(folder.id)).map(({ folder, depth }) => itemHtml(folder.id, 'fas fa-folder', folder.name, depth + 1)).join('')}
      ${folderId ? '' : '<button type="button" class="drafts-move-item is-new" role="menuitem" data-action="move-to-new"><i class="fas fa-folder-plus"></i> <span>Новая папка…</span></button>'}
    `;
    els.moveMenu.hidden = false;

    // Позиционируем под кнопкой внутри окна (если снизу не влезает — над ней).
    const box = els.overlay.querySelector('.drafts-modal-box');
    const boxRect = box.getBoundingClientRect();
    const a = anchor.getBoundingClientRect();
    const menuW = els.moveMenu.offsetWidth;
    const menuH = els.moveMenu.offsetHeight;
    let top = a.bottom - boxRect.top + 4;
    if (top + menuH > boxRect.height - 8) top = Math.max(8, a.top - boxRect.top - menuH - 4);
    const left = Math.min(Math.max(8, a.right - boxRect.left - menuW), boxRect.width - menuW - 8);
    els.moveMenu.style.top = `${top}px`;
    els.moveMenu.style.left = `${Math.max(8, left)}px`;
    els.moveMenu.querySelector('.drafts-move-item')?.focus();
  }

  closeDraftsMoveMenu() {
    const els = this._draftsModalEls;
    if (els) els.moveMenu.hidden = true;
    this._draftsMoveIds = null;
    this._draftsMoveFolderId = null;
  }

  // Текст ошибки API папок. 404 без JSON — это не "папка не найдена", а
  // сервер, запущенный до появления папок (маршрута ещё нет).
  draftFolderApiError(res, action) {
    if (res.json && res.json.error) return res.json.error;
    if (res.status === 404) return `Не удалось ${action}: сервер не знает о папках — его нужно перезапустить после обновления`;
    return `Не удалось ${action}: ошибка ${res.status}`;
  }

  async moveDraftsToFolder(ids, folderId) {
    const items = this._draftsModalItems || [];
    const target = folderId || null;
    const toMove = ids.filter((id) => {
      const d = items.find((x) => x.id === id);
      return d && (d.folderId || null) !== target;
    });
    if (!toMove.length) return;
    // Черновики, которых ещё нет на сервере, перенести нельзя — папка
    // хранится только там.
    const localOnly = toMove.filter((id) => !(items.find((x) => x.id === id) || {}).onServer);
    const onServer = toMove.filter((id) => !localOnly.includes(id));
    if (!onServer.length) {
      showMessage('Черновик ещё не загружен на сервер — перенести его в папку можно будет, когда появится связь', 'warning');
      return;
    }

    let res;
    try {
      res = await this.draftsFetch('POST', '/move', { ids: onServer, folderId: target });
    } catch (error) {
      showMessage('Нет связи с сервером — не удалось перенести черновик', 'error');
      return;
    }
    if (!res.ok) {
      showMessage(this.draftFolderApiError(res, 'перенести'), 'error');
      await this.refreshDraftsModalIfOpen();
      return;
    }

    onServer.forEach((id) => {
      const d = items.find((x) => x.id === id);
      if (d) d.folderId = target;
    });
    const folderName = target ? ((this._draftsFolders || []).find((f) => f.id === target) || {}).name : null;
    const where = folderName ? `в папку «${folderName}»` : 'из папки';
    const moved = res.json && Number.isFinite(res.json.moved) ? res.json.moved : onServer.length;
    if (localOnly.length) {
      showMessage(`Перенесено ${where}: ${moved}. Ещё не загруженные на сервер черновики (${localOnly.length}) остались на месте`, 'warning');
    } else {
      showMessage(moved === 1 ? `Черновик перенесён ${where}` : `Перенесено ${where}: ${moved}`, 'success');
    }
    if (this._draftsSelectMode) {
      this._draftsSelectMode = false;
      this._draftsSelected = new Set();
    }
    this.renderDraftsModal();
  }

  // Переместить папку (со всем содержимым) в другую папку; parentId =
  // null — на верхний уровень.
  async moveDraftFolder(folderId, parentId) {
    const tree = this.buildDraftFolderIndex(this._draftsFolders || []);
    const folder = tree.byId.get(folderId);
    if (!folder) return;
    const target = parentId || null;
    const currentParent = folder.parentId && tree.byId.has(folder.parentId) ? folder.parentId : null;
    if (target === currentParent) return;
    if (target && tree.descendants(folderId).has(target)) {
      showMessage('Нельзя переместить папку в неё саму или во вложенную в неё папку', 'warning');
      return;
    }
    let res;
    try {
      res = await this.draftsFetch('PATCH', `/${encodeURIComponent(folderId)}`, { parentId: target }, '/api/draft-folders');
    } catch (error) {
      showMessage('Нет связи с сервером — папку переместить не удалось', 'error');
      return;
    }
    if (!res.ok) {
      showMessage(this.draftFolderApiError(res, 'переместить папку'), 'error');
      await this.refreshDraftsModalIfOpen();
      return;
    }
    folder.parentId = target;
    const where = target ? `в папку «${tree.byId.get(target).name}»` : 'на верхний уровень';
    showMessage(`Папка «${folder.name}» перемещена ${where}`, 'success');
    this.renderDraftsModal();
  }

  // Создать папку внутри открытой сейчас папки; moveIds — сразу перенести
  // в неё эти черновики (пункт "Новая папка…" в меню переноса).
  async createDraftFolder(moveIds = null) {
    const parentId = this._draftsFolderId || null;
    const parent = parentId ? (this._draftsFolders || []).find((f) => f.id === parentId) : null;
    const name = prompt(parent ? `Название новой папки внутри «${parent.name}»:` : 'Название новой папки:');
    if (name == null) return;
    if (!name.trim()) {
      showMessage('Название папки не может быть пустым', 'warning');
      return;
    }
    let res;
    try {
      res = await this.draftsFetch('POST', '', { name, parentId }, '/api/draft-folders');
    } catch (error) {
      showMessage('Нет связи с сервером — папку создать не удалось', 'error');
      return;
    }
    if (!res.ok || !res.json) {
      showMessage(this.draftFolderApiError(res, 'создать папку'), 'error');
      return;
    }
    this._draftsFolders = (this._draftsFolders || []).concat(res.json);
    if (moveIds && moveIds.length) {
      await this.moveDraftsToFolder(moveIds, res.json.id);
    } else {
      showMessage(`Папка «${res.json.name}» создана`, 'success');
      this.renderDraftsModal();
    }
  }

  async renameDraftFolder(folderId) {
    const folder = (this._draftsFolders || []).find((f) => f.id === folderId);
    if (!folder) return;
    const name = prompt('Новое название папки:', folder.name);
    if (name == null || name.trim() === folder.name) return;
    if (!name.trim()) {
      showMessage('Название папки не может быть пустым', 'warning');
      return;
    }
    let res;
    try {
      res = await this.draftsFetch('PATCH', `/${encodeURIComponent(folderId)}`, { name }, '/api/draft-folders');
    } catch (error) {
      showMessage('Нет связи с сервером — папку переименовать не удалось', 'error');
      return;
    }
    if (!res.ok || !res.json) {
      showMessage(this.draftFolderApiError(res, 'переименовать папку'), 'error');
      await this.refreshDraftsModalIfOpen();
      return;
    }
    folder.name = res.json.name;
    this.renderDraftsModal();
  }

  // Удаление папки ничего не теряет: черновики и вложенные папки
  // поднимаются в родительскую папку (как и на сервере).
  async deleteDraftFolder(folderId) {
    const tree = this.buildDraftFolderIndex(this._draftsFolders || []);
    const folder = tree.byId.get(folderId);
    if (!folder) return;
    const parentId = folder.parentId && tree.byId.has(folder.parentId) ? folder.parentId : null;
    const whereTo = parentId ? `в папку «${tree.byId.get(parentId).name}»` : 'в «Все черновики»';
    const drafts = (this._draftsModalItems || []).filter((d) => d.folderId === folderId).length;
    const subfolders = tree.children(folderId).length;
    const parts = [];
    if (drafts) parts.push(`черновики (${drafts})`);
    if (subfolders) parts.push(`вложенные папки (${subfolders})`);
    const ok = window.confirmDialog
      ? await window.confirmDialog.open({
        title: 'Удалить папку?',
        message: parts.length
          ? `Папка «${folder.name}» будет удалена. Её содержимое — ${parts.join(' и ')} — не удалится, а переместится ${whereTo}.`
          : `Удалить пустую папку «${folder.name}»?`
      })
      : confirm(`Удалить папку «${folder.name}»? Её содержимое останется.`);
    if (!ok) return;
    let res;
    try {
      res = await this.draftsFetch('DELETE', `/${encodeURIComponent(folderId)}`, null, '/api/draft-folders');
    } catch (error) {
      showMessage('Нет связи с сервером — папку удалить не удалось', 'error');
      return;
    }
    if (!res.ok) {
      showMessage(this.draftFolderApiError(res, 'удалить папку'), 'error');
      return;
    }
    this._draftsFolders = (this._draftsFolders || []).filter((f) => f.id !== folderId);
    this._draftsFolders.forEach((f) => { if (f.parentId === folderId) f.parentId = parentId; });
    (this._draftsModalItems || []).forEach((d) => { if (d.folderId === folderId) d.folderId = parentId; });
    if (this._draftsFolderId === folderId) this._draftsFolderId = parentId;
    showMessage(`Папка «${folder.name}» удалена`, 'success');
    this.renderDraftsModal();
  }

  escapeDraftHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  // Экранирует текст и подсвечивает найденные слова (<mark>). "е" в
  // запросе совпадает и с "ё" в тексте — как и в самом фильтре.
  highlightDraftText(text, terms) {
    const raw = String(text || '');
    if (!terms.length) return this.escapeDraftHtml(raw);
    const pattern = terms
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/е/g, '[её]'))
      .join('|');
    const re = new RegExp(`(${pattern})`, 'gi');
    return raw.split(re).map((part, i) => (i % 2 ? `<mark>${this.escapeDraftHtml(part)}</mark>` : this.escapeDraftHtml(part))).join('');
  }

  // Превью текста: при поиске — кусок вокруг первого совпадения, чтобы
  // было видно, почему черновик нашёлся, даже если слово далеко от начала.
  draftExcerpt(text, terms) {
    const raw = String(text || '');
    if (!raw) return '';
    if (terms.length) {
      const norm = this.normalizeDraftSearch(raw);
      const idx = terms.map((t) => norm.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
      if (idx > 80) return '…' + raw.slice(idx - 60, idx + 220);
    }
    return raw.slice(0, 280);
  }

  formatDraftTime(ts) {
    if (!ts) return '';
    const date = new Date(ts);
    const now = new Date();
    const time = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    const diffMin = Math.floor((now - date) / 60000);
    if (diffMin < 1) return 'только что';
    if (diffMin < 60) return `${diffMin} мин назад`;
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ts >= startOfToday) return `сегодня, ${time}`;
    if (ts >= startOfToday - 86400000) return `вчера, ${time}`;
    const sameYear = date.getFullYear() === now.getFullYear();
    return `${date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })}, ${time}`;
  }

  buildDraftCardHtml(d, terms, folderName = null) {
    const esc = (v) => this.escapeDraftHtml(v);
    const isCurrent = d.id === this.currentDraftId;
    const tags = d.tags || [];
    const shownTags = tags.slice(0, 4);
    const fullDate = (ts) => (ts ? new Date(ts).toLocaleString('ru-RU') : '');
    const excerpt = this.draftExcerpt(d.text, terms);

    let syncBadge = '';
    if (d.pending && !d.onServer) {
      syncBadge = '<span class="drafts-card-badge is-local" title="Сохранён только на этом устройстве — загрузится на сервер, когда будет связь"><i class="fas fa-mobile-alt"></i> Только здесь</span>';
    } else if (d.pending) {
      syncBadge = '<span class="drafts-card-badge is-pending" title="Есть правки, которые ещё не загружены на сервер"><i class="fas fa-cloud-upload-alt"></i> Не синхронизирован</span>';
    }

    return `
      <article class="antropedia-card drafts-card${isCurrent ? ' is-current' : ''}" data-id="${esc(d.id)}" tabindex="0" draggable="true" title="Открыть черновик">
        ${d.image
          ? `<div class="antropedia-card-cover"><img src="${esc(d.image)}" alt="" loading="lazy" onerror="this.parentElement.classList.add('antropedia-card-cover-empty');this.parentElement.innerHTML='<i class=&quot;fas fa-file-alt&quot;></i>'"></div>`
          : '<div class="antropedia-card-cover antropedia-card-cover-empty"><i class="fas fa-file-alt"></i></div>'}
        <div class="drafts-card-check" aria-hidden="true"><i class="fas fa-check"></i></div>
        <div class="drafts-card-badges">
          ${isCurrent ? '<span class="drafts-card-badge is-current"><i class="fas fa-pen"></i> Открыт</span>' : ''}
          ${d.locked ? '<span class="drafts-card-badge is-locked" title="Закрытая статья"><i class="fas fa-lock"></i></span>' : ''}
          ${syncBadge}
        </div>
        <button type="button" class="drafts-card-move" data-action="move-draft" data-id="${esc(d.id)}" title="Перенести в папку" aria-label="Перенести в папку">
          <i class="fas fa-folder"></i>
        </button>
        <button type="button" class="drafts-card-delete" data-action="delete-draft" data-id="${esc(d.id)}" title="Удалить черновик" aria-label="Удалить черновик">
          <i class="fas fa-trash"></i>
        </button>
        <div class="antropedia-card-body">
          <h3 class="antropedia-card-title">${d.title ? this.highlightDraftText(d.title, terms) : '<span class="drafts-card-untitled">Без названия</span>'}</h3>
          ${excerpt ? `<p class="antropedia-card-excerpt">${this.highlightDraftText(excerpt, terms)}</p>` : '<p class="antropedia-card-excerpt drafts-card-no-text">Текста пока нет</p>'}
          ${shownTags.length ? `<div class="antropedia-card-tags">${shownTags.map((t) =>
            `<span class="antropedia-tag-pill" data-action="filter-tag" data-value="${esc(t)}" title="Искать по тегу">#${this.highlightDraftText(t, terms)}</span>`
          ).join('')}${tags.length > shownTags.length ? `<span class="antropedia-tag-pill drafts-card-more-tags">+${tags.length - shownTags.length}</span>` : ''}</div>` : ''}
          <div class="antropedia-card-meta">
            <span title="Изменён ${esc(fullDate(d.updatedAt))}${d.createdAt ? ` · создан ${esc(fullDate(d.createdAt))}` : ''}"><i class="fas fa-clock"></i> ${esc(this.formatDraftTime(d.updatedAt))}</span>
            ${folderName ? `<span class="drafts-card-folder" title="Папка"><i class="fas fa-folder"></i> ${esc(folderName)}</span>` : ''}
          </div>
        </div>
      </article>
    `;
  }

  async openDraftFromModal(draftId) {
    if (!draftId) return;
    const titleEl = document.getElementById('articleTitle');
    const contentEl = document.getElementById('articleContent');
    const editingExisting = !!document.getElementById('saveArticleBtn')?.getAttribute('data-article-id');
    const hasUnsaved = titleEl && contentEl && (titleEl.value.trim() || !this.isDraftContentEmpty(contentEl.innerHTML));
    // В редакторе что-то написано и это не тот же черновик — предупреждаем,
    // что текущий текст будет заменён (сохранить его — кнопкой "Черновик").
    if (hasUnsaved && draftId !== this.currentDraftId && (editingExisting || !this.currentDraftId || this.hasUnsavedDraftChanges())) {
      const ok = window.confirmDialog
        ? await window.confirmDialog.open({
          title: 'Открыть черновик?',
          message: 'Текущее содержимое редактора будет заменено. Если оно нужно — сначала сохраните его как черновик.',
          confirmLabel: 'Открыть',
          danger: false
        })
        : confirm('Текущее содержимое редактора будет заменено. Продолжить?');
      if (!ok) return;
    }
    const loaded = await this.loadDraft(draftId, { force: true });
    if (loaded) this.closeDraftsModal();
  }

  // Есть ли в форме правки, которых нет в сохранённой версии открытого
  // черновика (ни в очереди, ни — насколько известно — на сервере).
  hasUnsavedDraftChanges() {
    if (!this.currentDraftId) return true;
    const pending = this.getPendingDrafts().find((d) => d.id === this.currentDraftId);
    const saved = pending ? pending.data : this._lastLoadedDraftData;
    if (!saved) return true;
    try {
      return JSON.stringify(this.collectArticleFormData()) !== JSON.stringify(saved);
    } catch (e) {
      return true;
    }
  }

  // Delete a specific draft
  async deleteDraft(draftId) {
    const item = (this._draftsModalItems || []).find((d) => d.id === draftId);
    const title = item && item.title ? `«${item.title}»` : 'этот черновик';
    const ok = window.confirmDialog
      ? await window.confirmDialog.open({ message: `Удалить ${title}? Он пропадёт на всех устройствах.` })
      : confirm('Вы уверены, что хотите удалить этот черновик?');
    if (!ok) return;

    const removed = await this.removeDraftEverywhere(draftId);
    if (draftId === this.currentDraftId) {
      this.currentDraftId = null;
      this.currentDraftRev = null;
    }
    if (removed || (item && !item.onServer)) {
      showMessage('Черновик удалён', 'success');
    } else {
      showMessage('Нет связи с сервером — черновик удалён только на этом устройстве и может снова появиться в списке', 'warning');
    }
    await this.refreshDraftsModalIfOpen();
  }

  previewArticle() {
    const title = document.getElementById('articleTitle').value;
    const author = document.getElementById('articleAuthorChip')?.textContent || '';
    const content = document.getElementById('articleContent').innerHTML;

    if (!title && !content) {
      showMessage('Пожалуйста, заполните заголовок и содержание статьи', 'error');
      return;
    }

    const previewContent = document.getElementById('previewContent');

    // Build preview content
    let previewHTML = '';

    // Add title
    if (title) {
      previewHTML += `<h1 style="color: #dcddde; margin: 10px 0;">${title}</h1>`;
    }

    // Add author if available
    if (author) {
      previewHTML += `<p style="color: #b9bbbe; margin: 8px 0; font-size: 0.9em;">Автор: ${author}</p>`;
    }

    // Add article preview image if available
    const articleImageValue = document.getElementById('articleImageFile')?.value;
    if (articleImageValue) {
      const imageUrl = this.getImageUrl(articleImageValue);
      if (imageUrl) {
        previewHTML += `<img src="${imageUrl}" alt="Превью статьи" style="max-width: 100%; border-radius: 4px; margin: 10px 0;">`;
      }
    }

    // Add content
    if (content) {
      previewHTML += `<div style="margin-top: 15px;">${content}</div>`;
    }

    previewContent.innerHTML = previewHTML;

    // Show the preview overlay
    const previewOverlay = document.getElementById('articlePreview');
    previewOverlay.classList.add('show');

    // Ensure spoiler functionality works in preview
    setTimeout(() => {
      // Initialize spoiler functionality for the preview content
      const spoilers = previewContent.querySelectorAll('mark[data-type="spoiler"]');
      spoilers.forEach(spoiler => {
        // Remove any existing event listeners to avoid duplicates
        spoiler.onclick = null;
        // Add click functionality to toggle revealed class
        spoiler.addEventListener('click', function(e) {
          e.stopPropagation();
          this.classList.toggle('revealed');
        });
      });
    }, 100); // Small delay to ensure DOM is updated
  }

  closePreview() {
    const previewOverlay = document.getElementById('articlePreview');
    previewOverlay.classList.remove('show');
  }

  // Edit article functionality
  async editArticle(articleId, { fallbackToView = false } = {}) {
    if (!articleId) return;
    this._editingArticleId = articleId;
    this._pendingEditArticleId = articleId;
    this.currentDraftId = null;
    this.currentDraftRev = null;

    // If editor form is not in the DOM, navigate to /articles first
    if (!document.getElementById('articleTitle') || !document.getElementById('saveArticleBtn')) {
      await this.navigateTo('/articles');
    }

    const saveBtn = document.getElementById('saveArticleBtn');
    const formTitle = document.getElementById('article-form-title');
    if (saveBtn) {
      saveBtn.setAttribute('data-article-id', articleId);
      saveBtn.textContent = 'Обновление...';
    }
    if (formTitle) {
      formTitle.textContent = 'Загрузка статьи…';
    }

    try {
      const result = await apiClient.getArticle(articleId);
      if (!result.success) {
        if (saveBtn) {
          saveBtn.removeAttribute('data-article-id');
          saveBtn.textContent = 'Опубликовать';
        }
        if (formTitle) formTitle.textContent = 'Создать новую статью';
        this._editingArticleId = null;
        this._pendingEditArticleId = null;
        showMessage(`Ошибка загрузки статьи: ${result.error}`, 'error');
        return;
      }
      const article = result.data;

      // Иерархия: нижестоящий не правит статьи вышестоящих (сервер всё равно
      // вернёт 403 на сохранение — см. canEditArticle в articles.routes.js).
      if (article.can_edit === false) {
        if (saveBtn) {
          saveBtn.removeAttribute('data-article-id');
          saveBtn.textContent = 'Опубликовать';
        }
        if (formTitle) formTitle.textContent = 'Создать новую статью';
        this._editingArticleId = null;
        this._pendingEditArticleId = null;
        if (fallbackToView) return this.openAntropediaArticle(article.slug || articleId);
        showMessage('Недостаточно прав для редактирования этой статьи: автор выше вас по иерархии', 'error');
        return;
      }

      // Populate the form with article data
      const titleInput = document.getElementById('articleTitle');
      const serverSelect = document.getElementById('articleServer');
      const lockedSelect = document.getElementById('articleLocked');
      const imageFileInput = document.getElementById('articleImageFile');

      if (titleInput) titleInput.value = article.title || '';

      // API отдаёт уже разрешённое имя сервера (см. formatArticleResponse в
      // articles.routes.js), а не его id — ищем совпадающий по подписи option,
      // чтобы восстановить id для <select> и для подгрузки ролей сервера.
      let serverForRoles = '';
      if (serverSelect) {
        if (article.server_id) {
          serverSelect.value = article.server_id;
          serverForRoles = String(article.server_id);
        } else if (article.server) {
          let found = false;
          for (let i = 0; i < serverSelect.options.length; i++) {
            if (serverSelect.options[i].textContent === article.server) {
              serverSelect.value = serverSelect.options[i].value;
              serverForRoles = serverSelect.options[i].value;
              found = true;
              break;
            }
          }
          if (!found) {
            serverSelect.value = article.server;
            serverForRoles = article.server;
          }
        } else {
          serverSelect.value = '';
        }
      }
      await this.loadArticleHubsForFranchise(serverForRoles, { selectedHubId: article.hub_id || null });

      if (lockedSelect) lockedSelect.value = article.locked ? 'true' : 'false';

      // Роли — сначала грузим варианты для сервера статьи, и только потом
      // проставляем значения, иначе чипы временно покажут ID вместо названий
      // (см. ChipField._labelFor в chip-field.js).
      if (this.rolesField) {
        if (serverForRoles) {
          await this.loadRolesForArticleField(serverForRoles);
        } else {
          this.rolesField.setOptions([]);
        }
        this.rolesField.setValues((article.roles || []).map(String));
      }

      if (this.tagsField) this.tagsField.setValues(article.tags || []);

      this.renderArticleAuthorInfo(article);

      if (imageFileInput) imageFileInput.value = article.image || '';

      // Show cover preview if image exists
      if (article.image) {
        const previewImg = document.getElementById('articleCoverImagePreview');
        const previewContainer = document.getElementById('articleCoverPreview');
        const fileNameElement = document.getElementById('coverFileName');

        if (previewImg) previewImg.src = article.image;
        // Показываем только имя файла или короткую версию URL
        if (fileNameElement) {
          try {
            const imageUrl = new URL(article.image);
            const pathname = imageUrl.pathname;
            const filename = pathname.split('/').pop();
            fileNameElement.textContent = (filename && filename.length > 0)
              ? filename
              : 'URL: ' + article.image.substring(0, 30) + (article.image.length > 30 ? '...' : '');
          } catch (e) {
            // Если URL некорректный, просто покажем начало строки
            fileNameElement.textContent = 'URL: ' + article.image.substring(0, 30) + (article.image.length > 30 ? '...' : '');
          }
        }
        if (previewContainer) previewContainer.style.display = 'flex';
      }

      // Set content in editor
      const editor = document.getElementById('articleContent');
      if (editor) editor.innerHTML = article.content || '';

      // Многослойность — грузим достоверное состояние слоёв ЭТОЙ статьи
      // отдельным запросом (GET /articles/:id уже отдал только резолвнутый
      // под нас слой, не весь стек). Пока запрос не завершился успешно,
      // collectArticleFormData() не станет трогать layers при сохранении
      // (см. this._layersStateKnown) — так правка статьи, слоёв которой мы
      // не увидели из-за сетевой ошибки, не сотрёт их молча.
      this._layersStateKnown = false;
      try {
        const layersRes = await apiClient.makeAuthenticatedRequest(`/api/articles/${articleId}/layers`);
        if (layersRes.success && layersRes.data) {
          this._layersStateKnown = true;
          const usingLayers = !!layersRes.data.usingLayers;
          this.articleLayers = (layersRes.data.layers || []).map((l) => ({
            roles: Array.isArray(l.roles) ? l.roles : [],
            public: !!l.public,
            title: l.title || '',
            image: typeof l.image === 'string' && l.image ? l.image : null,
            tags: Array.isArray(l.tags) ? l.tags : [],
            content: l.content || { version: 1, blocks: [] }
          }));
          this.activeLayerIndex = this.articleLayers.length ? this.articleLayers.length - 1 : 0;
          const toggle = document.getElementById('articleLayersToggle');
          if (toggle) toggle.checked = usingLayers;
          this.setLayersMode(usingLayers);
        } else {
          showMessage('Не удалось загрузить слои статьи — сохранение временно заблокирует их изменение', 'warning');
        }
      } catch (e) {
        showMessage('Не удалось загрузить слои статьи — сохранение временно заблокирует их изменение', 'warning');
      }

      // Update form title and save button text
      const formTitle = document.getElementById('article-form-title');
      const saveBtn = document.getElementById('saveArticleBtn');

      if (formTitle) formTitle.textContent = 'Редактировать статью';
      if (saveBtn) {
        saveBtn.textContent = 'Обновить статью';
        saveBtn.setAttribute('data-article-id', articleId);
      }

      // Hide the drafts manager and clear current draft ID when editing an article
      this.closeDraftsModal();
      this.currentDraftId = null; // Clear current draft ID when editing existing article
      this.currentDraftRev = null;
      this._editingArticleId = null;
      this._pendingEditArticleId = null;

      // Scroll to form
      const formContainer = document.querySelector('.form-container');
      if (formContainer) {
        formContainer.scrollIntoView({ behavior: 'smooth' });
      }
    } catch (error) {
      const sBtn = document.getElementById('saveArticleBtn');
      const fTitle = document.getElementById('article-form-title');
      if (sBtn && sBtn.getAttribute('data-article-id') === String(articleId)) {
        sBtn.removeAttribute('data-article-id');
        sBtn.textContent = 'Опубликовать';
      }
      if (fTitle) fTitle.textContent = 'Создать новую статью';
      this._editingArticleId = null;
      this._pendingEditArticleId = null;
      console.error('Error editing article:', error);
      showMessage('Ошибка при загрузке статьи для редактирования', 'error');
    }
  }

  // Additional helper methods...
  getImageUrl(imagePath) {
    if (!imagePath) return null;

    // If it's already a full URL (external image), return as is
    if (imagePath.startsWith('http')) {
      return imagePath;
    }

    // If path already includes /uploads/, form full URL
    if (imagePath.includes('uploads')) {
      if (imagePath.startsWith('/')) {
        return `${window.location.origin}${imagePath}`;
      } else {
        return `${window.location.origin}/${imagePath}`;
      }
    }

    // If it's just a filename or path without /uploads/, add /uploads/
    if (!imagePath.startsWith('/')) {
      return `${window.location.origin}/uploads/${imagePath}`;
    } else {
      // If starts with / but not with /uploads/, add uploads
      if (!imagePath.startsWith('/uploads/')) {
        return `${window.location.origin}/uploads${imagePath}`;
      } else {
        return `${window.location.origin}${imagePath}`;
      }
    }
  }

  // Methods for loading data for articles page
  async loadServersForArticles() {
    try {
      const result = await apiClient.makeAuthenticatedRequest('/api/servers');
      if (result.success) {
        const serverSelect = document.getElementById('articleServer');
        if (serverSelect) {
          const currentServerValue = serverSelect.value;

          // Clear list except first "None" option
          serverSelect.innerHTML = '<option value="">Нет франшизы</option>';

          // Add servers from API
          result.data.forEach(server => {
            const option = document.createElement('option');
            option.value = server.id;
            option.textContent = server.name;
            serverSelect.appendChild(option);
          });

          // Restore selected value
          serverSelect.value = currentServerValue;
          await this.loadArticleHubsForFranchise(currentServerValue, {
            selectedHubId: document.getElementById('articleHub')?.value || null
          });
        }
      } else {
        showMessage(`Ошибка загрузки серверов: ${result.error}`, 'error');
      }
    } catch (error) {
      showMessage(`Неожиданная ошибка загрузки серверов: ${error.message}`, 'error');
    }
  }

  async loadArticleHubsForFranchise(franchiseId, { selectedHubId = null } = {}) {
    const hubSelect = document.getElementById('articleHub');
    const statusFilter = document.getElementById('articleHubStatusFilter');
    if (!hubSelect || !statusFilter) return;
    const requestId = (this._articleHubsRequestId || 0) + 1;
    this._articleHubsRequestId = requestId;
    hubSelect.disabled = true;
    statusFilter.disabled = !franchiseId;
    hubSelect.innerHTML = `<option value="">${franchiseId ? 'Загрузка хабов…' : 'Сначала выберите франшизу'}</option>`;
    this.updateArticleFranchisePath();
    if (!franchiseId) return;

    const result = await apiClient.getFranchiseHubs(franchiseId);
    if (requestId !== this._articleHubsRequestId || !document.getElementById('articleHub')) return;
    if (!result.success) {
      hubSelect.innerHTML = selectedHubId
        ? `<option value="${this.escapeHtml(selectedHubId)}">Сохранённый хаб (${this.escapeHtml(selectedHubId)}) — список недоступен</option>`
        : '<option value="">Не удалось загрузить хабы</option>';
      if (selectedHubId) hubSelect.value = selectedHubId;
      showMessage(`Ошибка загрузки хабов: ${this.serverApiError(result)}`, 'error');
      return;
    }

    const hubs = Array.isArray(result.data) ? result.data : [];
    let filter = statusFilter.value || 'active';
    if (selectedHubId && !hubs.some(hub => String(hub.id) === String(selectedHubId) && (filter === 'all' || hub.status === 'active'))) {
      filter = 'all';
      statusFilter.value = 'all';
    }
    const visibleHubs = hubs.filter(hub => filter === 'all' || hub.status === 'active');
    hubSelect.innerHTML = '<option value="">Без хаба</option>';
    visibleHubs.forEach(hub => {
      const option = document.createElement('option');
      option.value = hub.id;
      option.dataset.hubName = hub.name;
      option.textContent = `${hub.name} — ${this.franchiseHubStatusLabel(hub.status)}`;
      hubSelect.appendChild(option);
    });
    if (selectedHubId && !visibleHubs.some(hub => String(hub.id) === String(selectedHubId))) {
      const unavailable = document.createElement('option');
      unavailable.value = selectedHubId;
      unavailable.textContent = `Хаб недоступен (${selectedHubId})`;
      hubSelect.appendChild(unavailable);
    }
    hubSelect.value = selectedHubId || '';
    hubSelect.disabled = false;
    this.updateArticleFranchisePath();
  }

  updateArticleFranchisePath() {
    const path = document.getElementById('articleFranchisePath');
    const franchiseSelect = document.getElementById('articleServer');
    const hubSelect = document.getElementById('articleHub');
    if (!path || !franchiseSelect) return;
    const franchise = franchiseSelect.selectedOptions[0]?.textContent;
    if (!franchiseSelect.value) {
      path.hidden = true;
      path.textContent = '';
      return;
    }
    const hub = hubSelect?.value
      ? (hubSelect.selectedOptions[0]?.dataset.hubName || hubSelect.selectedOptions[0]?.textContent)
      : '';
    path.textContent = hub ? `${franchise} → ${hub}` : franchise;
    path.hidden = false;
  }

  // === Вкладка "Теги" — глобальный список тегов ===

  async initTagsPage() {
    this.tagsSelected = new Set();
    this.tagsSortOrder = document.getElementById('tagsSortSelect')?.value || 'count_desc';
    this.currentFilteredTags = [];

    await this.loadTagsList();

    // Поиск по названию — фильтрация на клиенте: список уже целиком загружен.
    document.getElementById('tagsSearchInput')?.addEventListener('input', (e) => {
      this.renderTagsGrid(e.target.value);
    });

    // Сортировка (по количеству статей / по названию)
    document.getElementById('tagsSortSelect')?.addEventListener('change', (e) => {
      this.tagsSortOrder = e.target.value;
      this.renderTagsGrid(document.getElementById('tagsSearchInput')?.value || '');
    });

    // Массовые действия: Выбрать все / Снять выбор
    document.getElementById('tagsSelectAllBtn')?.addEventListener('click', () => {
      this.selectAllVisibleTags();
    });
    document.getElementById('tagsDeselectAllBtn')?.addEventListener('click', () => {
      this.clearSelectedTags();
    });
    document.getElementById('tagsBulkCancelBtn')?.addEventListener('click', () => {
      this.clearSelectedTags();
    });

    // Массовая смена цвета
    document.getElementById('tagsBulkColorBtn')?.addEventListener('click', () => {
      this.showBulkTagColorModal();
    });

    // Массовое удаление
    document.getElementById('tagsBulkDeleteBtn')?.addEventListener('click', () => {
      this.deleteSelectedTags();
    });

    // Отмена выбора по клавише Escape
    if (this._tagsKeyHandler) {
      document.removeEventListener('keydown', this._tagsKeyHandler);
      this._tagsKeyHandler = null;
    }
    this._tagsKeyHandler = (e) => {
      if (e.key === 'Escape' && this.tagsSelected && this.tagsSelected.size > 0) {
        const colorModal = document.getElementById('tag-color-modal');
        if (colorModal && !colorModal.hidden) return;
        this.clearSelectedTags();
      }
    };
    document.addEventListener('keydown', this._tagsKeyHandler);

    // Модалка "Цвет тега" — тот же паттерн close/cancel/overlay-click, что и
    // у модалок вкладки "Сервера" (см. setupServerFormEvents).
    document.getElementById('tag-color-modal-save-btn')?.addEventListener('click', () => this.saveTagColorModal());
    document.getElementById('tag-color-modal-cancel-btn')?.addEventListener('click', () => this.hideTagColorModal());
    document.getElementById('tag-color-modal-close-btn')?.addEventListener('click', () => this.hideTagColorModal());
    document.getElementById('tag-color-modal')?.addEventListener('click', (e) => {
      if (e.target.id === 'tag-color-modal') this.hideTagColorModal();
    });
    document.getElementById('tag-color-modal-picker')?.addEventListener('input', (e) => this.setTagColorModalValue(e.target.value));
    document.getElementById('tag-color-modal-hex')?.addEventListener('input', (e) => this.setTagColorModalValue(e.target.value, { fromHexField: true }));
    document.getElementById('tag-color-modal-hex')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.saveTagColorModal(); }
    });
  }

  async loadTagsList() {
    const loadingEl = document.getElementById('tagsLoading');
    const emptyEl = document.getElementById('tagsEmpty');
    const gridEl = document.getElementById('tagsContainer');
    if (loadingEl) loadingEl.hidden = false;
    if (emptyEl) emptyEl.hidden = true;
    if (gridEl) gridEl.hidden = true;

    try {
      const result = await apiClient.getTags();
      if (result.success) {
        // Дубли исключены уже на сервере (см. collectTags в articles-store.js);
        // повторная свёртка по нижнему регистру здесь — страховка на случай
        // рассинхрона, "строго без дублей" не должно зависеть от одного слоя.
        const seen = new Map();
        (Array.isArray(result.data) ? result.data : []).forEach((item) => {
          const key = String(item.tag).toLowerCase();
          if (!seen.has(key)) seen.set(key, { tag: item.tag, count: item.count || 0, color: item.color || '#5865f2' });
        });
        this.tagsCache = [...seen.values()];
        window.TagColors?.registerAll(this.tagsCache);
        this.renderTagsGrid(document.getElementById('tagsSearchInput')?.value || '');
      } else {
        if (loadingEl) loadingEl.hidden = true;
        showMessage(`Ошибка загрузки тегов: ${result.error}`, 'error');
      }
    } catch (error) {
      if (loadingEl) loadingEl.hidden = true;
      showMessage(`Неожиданная ошибка загрузки тегов: ${error.message}`, 'error');
    }
  }

  renderTagsGrid(filterText = '') {
    const loadingEl = document.getElementById('tagsLoading');
    const emptyEl = document.getElementById('tagsEmpty');
    const gridEl = document.getElementById('tagsContainer');
    const countEl = document.getElementById('tagsCount');
    if (!gridEl) return;

    const all = this.tagsCache || [];
    const plural = (n, one, few, many) => {
      const m10 = n % 10;
      const m100 = n % 100;
      if (m10 === 1 && m100 !== 11) return one;
      if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
      return many;
    };
    if (countEl) countEl.textContent = all.length === 0 ? '' : `Всего тегов: ${all.length}`;

    if (loadingEl) loadingEl.hidden = true;

    if (all.length === 0) {
      gridEl.hidden = true;
      gridEl.innerHTML = '';
      if (emptyEl) emptyEl.hidden = false;
      this.currentFilteredTags = [];
      this.updateTagsBulkBar();
      return;
    }
    if (emptyEl) emptyEl.hidden = true;

    const q = String(filterText || '').trim().toLowerCase().replace(/^#/, '');
    let filtered = q ? all.filter((t) => t.tag.toLowerCase().includes(q)) : all.slice();

    const sortOrder = this.tagsSortOrder || 'count_desc';
    if (sortOrder === 'count_desc') {
      filtered.sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag, 'ru'));
    } else if (sortOrder === 'count_asc') {
      filtered.sort((a, b) => (a.count - b.count) || a.tag.localeCompare(b.tag, 'ru'));
    } else if (sortOrder === 'name_asc') {
      filtered.sort((a, b) => a.tag.localeCompare(b.tag, 'ru'));
    } else if (sortOrder === 'name_desc') {
      filtered.sort((a, b) => b.tag.localeCompare(a.tag, 'ru'));
    }

    this.currentFilteredTags = filtered;

    gridEl.hidden = false;
    if (filtered.length === 0) {
      gridEl.innerHTML = `<div class="tags-no-results">Ничего не найдено по запросу «${this.escapeHtml(filterText)}»</div>`;
      this.updateTagsBulkBar();
      return;
    }

    // Плитка тега = кликабельная карточка (открытие статей или выбор) + круглый переключатель цвета
    // Выделение не висит постоянно: на ПК — через Ctrl+клик (Cmd+клик), на телефонах — через долгое нажатие.
    gridEl.innerHTML = filtered.map((t) => {
      const isSelected = this.tagsSelected && this.tagsSelected.has(t.tag);
      return `
        <div class="tag-card${isSelected ? ' is-selected' : ''}" data-tag="${this.escapeHtml(t.tag)}">
          <button type="button" class="tag-card-main" data-open-tag title="Показать статьи с тегом «${this.escapeHtml(t.tag)}»">
            <span class="tag-card-icon" style="background:${t.color}26;color:${t.color}"><i class="fas fa-hashtag"></i></span>
            <span class="tag-card-body">
              <span class="tag-card-name">${this.escapeHtml(t.tag)}</span>
              <span class="tag-card-meta">${t.count} ${plural(t.count, 'статья', 'статьи', 'статей')}</span>
            </span>
          </button>
          <button type="button" class="tag-card-color" data-open-tag-color="${this.escapeHtml(t.tag)}" title="Изменить цвет тега «${this.escapeHtml(t.tag)}»" aria-label="Изменить цвет тега «${this.escapeHtml(t.tag)}»">
            <span class="tag-card-swatch" style="background:${t.color}"></span>
          </button>
          <span class="tag-card-check" aria-hidden="true"><i class="fas fa-check"></i></span>
        </div>
      `;
    }).join('');

    gridEl.querySelectorAll('.tag-card').forEach((card) => {
      const tag = card.dataset.tag;
      let longPressTimer = null;
      let longPressTriggered = false;
      let touchStartX = 0;
      let touchStartY = 0;

      // Долгое нажатие (сенсорные устройства / телефоны) для включения выделения
      card.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) return;
        longPressTriggered = false;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        clearTimeout(longPressTimer);
        longPressTimer = setTimeout(() => {
          longPressTriggered = true;
          if (navigator.vibrate) {
            try { navigator.vibrate(40); } catch (_) {}
          }
          this.toggleTagSelection(tag);
        }, 450);
      }, { passive: true });

      card.addEventListener('touchmove', (e) => {
        if (!longPressTimer || !e.touches[0]) return;
        const dx = e.touches[0].clientX - touchStartX;
        const dy = e.touches[0].clientY - touchStartY;
        if (Math.hypot(dx, dy) > 10) {
          clearTimeout(longPressTimer);
          longPressTimer = null;
        }
      }, { passive: true });

      card.addEventListener('touchend', (e) => {
        clearTimeout(longPressTimer);
        longPressTimer = null;
        if (longPressTriggered) {
          e.preventDefault();
          setTimeout(() => { longPressTriggered = false; }, 120);
        }
      });

      card.addEventListener('touchcancel', () => {
        clearTimeout(longPressTimer);
        longPressTimer = null;
        longPressTriggered = false;
      });

      // Клик по основной области:
      // - Ctrl+клик / Cmd+клик или уже активный режим выбора -> переключение выделения
      // - Обычный клик без режима выбора -> открытие статей с тегом в Antropedia
      const mainBtn = card.querySelector('[data-open-tag]');
      if (mainBtn) {
        mainBtn.addEventListener('click', (e) => {
          if (longPressTriggered) {
            longPressTriggered = false;
            return;
          }
          const isSelectionActive = this.tagsSelected && this.tagsSelected.size > 0;
          if (e.ctrlKey || e.metaKey || isSelectionActive) {
            e.preventDefault();
            e.stopPropagation();
            this.toggleTagSelection(tag);
            return;
          }
          this.openTagInAntropedia(tag);
        });
      }

      const colorBtn = card.querySelector('[data-open-tag-color]');
      if (colorBtn) {
        colorBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.showTagColorModal(tag);
        });
      }
    });

    this.updateTagsBulkBar();
  }

  toggleTagSelection(tag, isSelected) {
    if (!this.tagsSelected) this.tagsSelected = new Set();
    const shouldSelect = typeof isSelected === 'boolean' ? isSelected : !this.tagsSelected.has(tag);
    if (shouldSelect) {
      this.tagsSelected.add(tag);
    } else {
      this.tagsSelected.delete(tag);
    }
    const safeTag = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(tag) : tag.replace(/"/g, '\\"');
    const card = document.getElementById('tagsContainer')?.querySelector(`.tag-card[data-tag="${safeTag}"]`);
    if (card) {
      card.classList.toggle('is-selected', shouldSelect);
    }
    this.updateTagsBulkBar();
  }

  selectAllVisibleTags() {
    if (!this.tagsSelected) this.tagsSelected = new Set();
    const visible = this.currentFilteredTags || [];
    visible.forEach((t) => this.tagsSelected.add(t.tag));
    this.renderTagsGrid(document.getElementById('tagsSearchInput')?.value || '');
  }

  clearSelectedTags() {
    if (this.tagsSelected) this.tagsSelected.clear();
    this.renderTagsGrid(document.getElementById('tagsSearchInput')?.value || '');
  }

  updateTagsBulkBar() {
    const bulkBar = document.getElementById('tagsBulkBar');
    const countText = document.getElementById('tagsBulkSelectedCount');
    const deselectBtn = document.getElementById('tagsDeselectAllBtn');
    const selectAllBtn = document.getElementById('tagsSelectAllBtn');
    const hintEl = document.getElementById('tagsSelectionHint');
    const count = this.tagsSelected ? this.tagsSelected.size : 0;
    const visible = this.currentFilteredTags || [];
    const allSelected = visible.length > 0 && visible.every((t) => this.tagsSelected && this.tagsSelected.has(t.tag));

    if (hintEl) {
      hintEl.hidden = count > 0;
    }
    if (countText) {
      const plural = (n, one, few, many) => {
        const m10 = n % 10;
        const m100 = n % 100;
        if (m10 === 1 && m100 !== 11) return one;
        if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
        return many;
      };
      countText.textContent = `Выбрано: ${count} ${plural(count, 'тег', 'тега', 'тегов')}`;
    }
    if (bulkBar) {
      bulkBar.hidden = count === 0;
    }
    if (deselectBtn) {
      deselectBtn.hidden = count === 0;
    }
    if (selectAllBtn) {
      selectAllBtn.hidden = visible.length === 0 || allSelected;
    }
  }

  async deleteSelectedTags() {
    const tags = Array.from(this.tagsSelected || []);
    if (!tags.length) return;

    const plural = (n, one, few, many) => {
      const m10 = n % 10;
      const m100 = n % 100;
      if (m10 === 1 && m100 !== 11) return one;
      if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
      return many;
    };

    const countStr = `${tags.length} ${plural(tags.length, 'тег', 'тега', 'тегов')}`;
    const msg = `Удалить выбранные ${countStr}? Они будут убраны из всех статей и из базы тегов.`;

    let confirmed = false;
    if (typeof window.showConfirm === 'function') {
      confirmed = await window.showConfirm(msg, {
        title: 'Удалить выбранные теги?',
        confirmLabel: 'Удалить',
        danger: true
      });
    } else {
      confirmed = window.confirm(msg);
    }
    if (!confirmed) return;

    try {
      const result = await apiClient.deleteTags(tags);
      if (!result.success) {
        throw new Error(result.error || result.data?.error || 'не удалось удалить теги');
      }

      const deletedKeys = new Set((result.deletedTags || tags).map((t) => String(t).toLowerCase().replace(/^#+/, '')));
      this.tagsCache = (this.tagsCache || []).filter((t) => !deletedKeys.has(String(t.tag).toLowerCase().replace(/^#+/, '')));
      this.tagsSelected.clear();

      this.renderTagsGrid(document.getElementById('tagsSearchInput')?.value || '');
      const affArticles = result.affectedArticles || 0;
      const affMsg = affArticles > 0 ? ` (затронуто статей: ${affArticles})` : '';
      showMessage(`Удалено тегов: ${tags.length}${affMsg}`, 'success');
    } catch (error) {
      console.error('Error deleting tags:', error);
      showMessage(`Ошибка при удалении тегов: ${error.message}`, 'error');
    }
  }

  paintTagCard(card, color) {
    if (!card) return;
    const icon = card.querySelector('.tag-card-icon');
    if (icon) { icon.style.background = `${color}26`; icon.style.color = color; }
    const swatch = card.querySelector('.tag-card-swatch');
    if (swatch) swatch.style.background = color;
  }

  // Клик по тегу — витрина Antropedia с уже включённым фильтром по нему.
  async openTagInAntropedia(tag) {
    await this.navigateTo('/admin-panel/antropedia');
    window.antropediaManager?.filterByTag(tag);
  }

  // === Модалка "Цвет тега" ===

  normalizeHexColor(value) {
    const v = String(value || '').trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(v)) return `#${v.toLowerCase()}`;
    if (/^[0-9a-fA-F]{3}$/.test(v)) return `#${v.toLowerCase().split('').map((c) => c + c).join('')}`;
    return null;
  }

  showTagColorModal(tag) {
    const item = (this.tagsCache || []).find((t) => t.tag === tag);
    if (!item) return;
    this._tagColorModalTag = tag;
    this._tagColorModalTags = null;

    const titleEl = document.getElementById('tag-color-modal-title');
    if (titleEl) titleEl.textContent = 'Цвет тега';
    const nameEl = document.getElementById('tag-color-modal-name');
    if (nameEl) nameEl.textContent = `#${item.tag}`;
    const descEl = document.getElementById('tag-color-modal-desc');
    if (descEl) descEl.hidden = true;

    this.renderTagColorModalPresets();
    this.setTagColorModalValue(item.color);

    const modal = document.getElementById('tag-color-modal');
    if (modal) modal.hidden = false;
    document.getElementById('tag-color-modal-hex')?.focus();
  }

  showBulkTagColorModal() {
    const tags = Array.from(this.tagsSelected || []);
    if (!tags.length) return;
    this._tagColorModalTag = null;
    this._tagColorModalTags = tags;

    const firstItem = (this.tagsCache || []).find((t) => t.tag === tags[0]);
    const initColor = firstItem ? firstItem.color : '#5865f2';

    const titleEl = document.getElementById('tag-color-modal-title');
    if (titleEl) titleEl.textContent = 'Цвет выбранных тегов';
    const nameEl = document.getElementById('tag-color-modal-name');
    if (nameEl) nameEl.textContent = `Выбрано тегов: ${tags.length}`;
    const descEl = document.getElementById('tag-color-modal-desc');
    if (descEl) {
      descEl.textContent = tags.slice(0, 6).map((t) => `#${t}`).join(', ') + (tags.length > 6 ? '…' : '');
      descEl.hidden = false;
    }

    this.renderTagColorModalPresets();
    this.setTagColorModalValue(initColor);

    const modal = document.getElementById('tag-color-modal');
    if (modal) modal.hidden = false;
    document.getElementById('tag-color-modal-hex')?.focus();
  }

  hideTagColorModal() {
    const modal = document.getElementById('tag-color-modal');
    if (modal) modal.hidden = true;
    this._tagColorModalTag = null;
    this._tagColorModalTags = null;
  }

  renderTagColorModalPresets() {
    const wrap = document.getElementById('tag-color-modal-presets');
    if (!wrap) return;
    wrap.innerHTML = this.serverAvatarPalette().map((c) =>
      `<button type="button" class="tag-color-modal-preset" data-preset-color="${c}" style="background:${c}" title="${c}" aria-label="${c}"></button>`
    ).join('');
    wrap.querySelectorAll('[data-preset-color]').forEach((btn) => {
      btn.addEventListener('click', () => this.setTagColorModalValue(btn.dataset.presetColor));
    });
  }

  setTagColorModalValue(color, { fromHexField = false } = {}) {
    const normalized = this.normalizeHexColor(color);
    const hexInput = document.getElementById('tag-color-modal-hex');
    const pickerInput = document.getElementById('tag-color-modal-picker');
    const icon = document.getElementById('tag-color-modal-icon');

    if (hexInput) {
      if (!fromHexField) hexInput.value = normalized || color || '';
      hexInput.classList.toggle('invalid', fromHexField && !normalized);
    }
    if (!normalized) return;
    if (pickerInput) pickerInput.value = normalized;
    if (icon) { icon.style.background = `${normalized}26`; icon.style.color = normalized; }
    document.querySelectorAll('.tag-color-modal-preset').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.presetColor.toLowerCase() === normalized);
    });
  }

  async saveTagColorModal() {
    const hexInput = document.getElementById('tag-color-modal-hex');
    const color = this.normalizeHexColor(hexInput?.value);
    if (!color) {
      hexInput?.classList.add('invalid');
      showMessage('Некорректный HEX-код цвета', 'error');
      return;
    }

    const isBulk = Array.isArray(this._tagColorModalTags) && this._tagColorModalTags.length > 0;
    const targetTags = isBulk
      ? this._tagColorModalTags
      : (this._tagColorModalTag ? [this._tagColorModalTag] : []);
    if (!targetTags.length) return;

    try {
      const result = isBulk
        ? await apiClient.setTagColor(targetTags, color)
        : await apiClient.setTagColor(targetTags[0], color);

      if (!result.success) throw new Error(result.data?.error || result.error || 'не удалось сохранить цвет');

      const finalColor = result.color || (result.data && result.data.color) || color;
      const keySet = new Set(targetTags.map((t) => String(t).toLowerCase().replace(/^#+/, '')));

      (this.tagsCache || []).forEach((t) => {
        if (keySet.has(String(t.tag).toLowerCase().replace(/^#+/, ''))) {
          t.color = finalColor;
        }
      });
      targetTags.forEach((tag) => window.TagColors?.set(tag, finalColor));

      const grid = document.getElementById('tagsContainer');
      if (grid) {
        targetTags.forEach((tag) => {
          const safeTag = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(tag) : tag.replace(/"/g, '\\"');
          const card = grid.querySelector(`.tag-card[data-tag="${safeTag}"]`);
          this.paintTagCard(card, finalColor);
        });
      }

      if (isBulk) {
        showMessage(`Цвет ${targetTags.length} тегов обновлён`, 'success');
        this.clearSelectedTags();
      } else {
        showMessage(`Цвет тега «${targetTags[0]}» обновлён`, 'success');
      }
      this.hideTagColorModal();
    } catch (error) {
      showMessage(`Ошибка смены цвета: ${error.message}`, 'error');
    }
  }

  // === Server management — каталог + рабочая область открытого сервера ===

  async loadServersDirectory() {
    const loadingEl = document.getElementById('servers-loading');
    const gridEl = document.getElementById('servers-grid');
    const emptyEl = document.getElementById('servers-empty');
    if (loadingEl) loadingEl.hidden = false;
    if (gridEl) gridEl.hidden = true;
    if (emptyEl) emptyEl.hidden = true;

    try {
      const result = await apiClient.getServers();
      if (result.success) {
        this.serversCache = Array.isArray(result.data) ? result.data : [];
        this.renderServersGrid();
      } else {
        showMessage(`Ошибка загрузки серверов: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка при загрузке серверов: ${error.message}`, 'error');
    } finally {
      if (loadingEl) loadingEl.hidden = true;
    }
  }

  renderServersGrid() {
    const gridEl = document.getElementById('servers-grid');
    const emptyEl = document.getElementById('servers-empty');
    const statsEl = document.getElementById('servers-stats');
    const countEl = document.getElementById('servers-count');
    if (!gridEl) return;

    const query = (document.getElementById('servers-search-input')?.value || '').trim().toLowerCase();
    const sort = document.getElementById('servers-sort-select')?.value || 'created_desc';
    const hubFilter = document.getElementById('servers-hubs-filter')?.value || 'all';

    let list = this.serversCache.slice();
    if (query) {
      list = list.filter(s =>
        (s.name || '').toLowerCase().includes(query) ||
        (s.description || '').toLowerCase().includes(query) ||
        (s.owner_username || '').toLowerCase().includes(query)
      );
    }
    if (hubFilter !== 'all') {
      list = list.filter(server => {
        const summary = server.hub_summary || {};
        if (hubFilter === 'with') return (summary.total || 0) > 0;
        if (hubFilter === 'without') return !(summary.total || 0);
        return (summary[hubFilter] || 0) > 0;
      });
    }

    list.sort((a, b) => {
      switch (sort) {
        case 'created_asc': return new Date(a.created_at) - new Date(b.created_at);
        case 'name_asc': return (a.name || '').localeCompare(b.name || '', 'ru');
        case 'members_desc': return (b.user_count || 0) - (a.user_count || 0);
        case 'created_desc':
        default: return new Date(b.created_at) - new Date(a.created_at);
      }
    });

    // Сводка — по полному списку (без учёта поиска), чтобы не прыгала при вводе
    if (statsEl) {
      const totalServers = this.serversCache.length;
      const totalMembers = this.serversCache.reduce((sum, s) => sum + (s.user_count || 0), 0);
      const totalHubs = this.serversCache.reduce((sum, s) => sum + (s.hub_summary?.total || 0), 0);
      statsEl.innerHTML = `
        <span class="servers-stat-chip"><i class="fas fa-layer-group"></i> Франшиз: <strong>${totalServers}</strong></span>
        <span class="servers-stat-chip"><i class="fas fa-cubes"></i> Хабов: <strong>${totalHubs}</strong></span>
        <span class="servers-stat-chip"><i class="fas fa-users"></i> Всего участников: <strong>${totalMembers}</strong></span>
      `;
    }
    if (countEl) {
      countEl.textContent = query || hubFilter !== 'all' ? `Найдено: ${list.length} из ${this.serversCache.length}` : '';
    }

    if (this.serversCache.length === 0) {
      gridEl.hidden = true;
      if (emptyEl) emptyEl.hidden = false;
      return;
    }
    if (emptyEl) emptyEl.hidden = true;
    gridEl.hidden = false;

    if (list.length === 0) {
      gridEl.innerHTML = `<div class="servers-empty" style="grid-column: 1 / -1;"><i class="fas fa-magnifying-glass"></i><h3>Ничего не найдено</h3><p>Попробуйте другой запрос.</p></div>`;
      return;
    }

    const me = authManager.getUser() || {};
    gridEl.innerHTML = list.map(server => {
      const isOwner = server.owner_id === me.id;
      const canDelete = isOwner || me.is_root;
      const summary = server.hub_summary || { total: 0, active: 0, paused: 0, finished: 0 };
      const statusParts = [
        summary.active ? `${summary.active} ${summary.active === 1 ? 'активный' : 'активных'}` : '',
        summary.paused ? `${summary.paused} на паузе` : '',
        summary.finished ? `${summary.finished} ${summary.finished === 1 ? 'завершён' : 'завершённых'}` : ''
      ].filter(Boolean).join(' · ') || 'Хабов пока нет';
      const statusSummary = summary.total ? `Хабов: ${summary.total} · ${statusParts}` : statusParts;
      const expanded = this.expandedFranchiseHubIds.has(server.id);
      const previewHubs = this.franchiseHubPreviewCache.get(server.id);
      return `
        <div class="servers-card" onclick="spaRouter.openServerWorkspace(${server.id})">
          <div class="servers-card-top">
            ${this.serverAvatarHtml(server)}
            <div class="servers-card-title-wrap">
              <h3 class="servers-card-title">${this.escapeHtml(server.name)}</h3>
              <div class="servers-card-owner">${isOwner ? '<span class="servers-card-owner-badge"><i class="fas fa-crown"></i> Вы владелец</span>' : `Владелец: ${this.escapeHtml(server.owner_username || 'N/A')}`}</div>
            </div>
          </div>
          <div class="servers-card-desc">${this.escapeHtml(server.description || 'Без описания')}</div>
          <div class="franchise-hub-summary"><i class="fas fa-layer-group"></i> ${this.escapeHtml(statusSummary)}</div>
          <div class="servers-card-meta">
            <span><i class="fas fa-users"></i> ${server.user_count || 0}</span>
            <span><i class="fas fa-calendar"></i> ${new Date(server.created_at).toLocaleDateString('ru-RU')}</span>
            <span><i class="fas fa-hashtag"></i> ${server.id}</span>
            ${canDelete ? `<button class="server-role-chip-remove servers-card-delete-btn" title="Удалить сервер" onclick="event.stopPropagation(); spaRouter.deleteServer(${server.id})"><i class="fas fa-trash"></i></button>` : ''}
          </div>
          <button type="button" class="franchise-hubs-toggle" onclick="event.stopPropagation(); spaRouter.toggleFranchiseHubPreview(${server.id})" aria-expanded="${expanded}">
            <i class="fas fa-chevron-${expanded ? 'up' : 'down'}"></i> ${expanded ? 'Скрыть хабы' : `Показать хабы (${summary.total || 0})`}
          </button>
          ${expanded ? `<div class="franchise-hubs-preview">${previewHubs
            ? (previewHubs.length ? previewHubs.map(hub => `<div><span>${this.escapeHtml(hub.name)}</span>${this.franchiseHubStatusBadge(hub.status)}</div>`).join('') : '<p>В этой франшизе пока нет хабов.</p>')
            : '<p>Загрузка хабов…</p>'}</div>` : ''}
        </div>
      `;
    }).join('');
  }

  franchiseHubStatusLabel(status) {
    return ({ active: 'Ведётся', paused: 'Приостановлено', finished: 'Завершено' })[status] || 'Неизвестный статус';
  }

  franchiseHubStatusBadge(status) {
    return `<span class="hub-status-badge hub-status-${this.escapeHtml(status)}">${this.escapeHtml(this.franchiseHubStatusLabel(status))}</span>`;
  }

  async toggleFranchiseHubPreview(franchiseId) {
    if (this.expandedFranchiseHubIds.has(franchiseId)) {
      this.expandedFranchiseHubIds.delete(franchiseId);
      this.renderServersGrid();
      return;
    }
    this.expandedFranchiseHubIds.add(franchiseId);
    this.renderServersGrid();
    const result = await apiClient.getFranchiseHubs(franchiseId);
    if (!result.success) {
      this.expandedFranchiseHubIds.delete(franchiseId);
      this.renderServersGrid();
      showMessage(`Ошибка загрузки хабов: ${this.serverApiError(result)}`, 'error');
      return;
    }
    this.franchiseHubPreviewCache.set(franchiseId, Array.isArray(result.data) ? result.data : []);
    this.renderServersGrid();
  }

  async loadAndRenderFranchiseHubs() {
    const body = document.getElementById('server-workspace-body');
    const franchiseId = this.currentServerId;
    if (!body || !franchiseId) return;
    body.innerHTML = '<p class="server-hubs-loading">Загрузка хабов…</p>';
    const result = await apiClient.getFranchiseHubs(franchiseId);
    if (this.currentServerId !== franchiseId || this.currentServerWorkspaceTab !== 'hubs' || !document.getElementById('server-workspace-body')) return;
    if (!result.success) {
      body.innerHTML = `<div class="server-permission-note"><i class="fas fa-triangle-exclamation"></i> ${this.escapeHtml(this.serverApiError(result))}</div>`;
      return;
    }
    this.currentFranchiseHubs = Array.isArray(result.data) ? result.data : [];
    this.franchiseHubPreviewCache.set(franchiseId, this.currentFranchiseHubs);
    body.innerHTML = this.renderFranchiseHubsTab();
  }

  renderFranchiseHubsTab() {
    const { isAdmin, server } = this.currentServerData || {};
    const canManage = !!isAdmin;
    const editing = this.franchiseHubEditorId === 'new'
      ? { name: '', description: '', is_public: false }
      : this.currentFranchiseHubs.find(hub => String(hub.id) === String(this.franchiseHubEditorId));
    const form = editing ? `
      <form class="franchise-hub-form" data-franchise-hub-form>
        <h3>${this.franchiseHubEditorId === 'new' ? 'Новый хаб' : 'Редактировать хаб'}</h3>
        <label class="form-label">Название
          <input class="form-input" name="name" maxlength="120" required value="${this.escapeHtml(editing.name || '')}">
        </label>
        <label class="form-label">Описание
          <textarea class="form-input" name="description" maxlength="1000" rows="3" data-autogrow>${this.escapeHtml(editing.description || '')}</textarea>
        </label>
        <label class="franchise-hub-public-toggle">
          <input type="checkbox" name="is_public" ${editing.is_public ? 'checked' : ''}>
          <span><strong>Показывать хаб в общем доступе</strong><small>Если выключено, хаб и связанные с ним публикации видны только создателю и администраторам.</small></span>
        </label>
        <div class="franchise-hub-form-actions">
          <button type="submit" class="btn btn-primary">${this.franchiseHubEditorId === 'new' ? 'Создать хаб' : 'Сохранить'}</button>
          <button type="button" class="btn btn-secondary" data-hub-action="cancel">Отмена</button>
        </div>
      </form>
    ` : '';
    const hubs = this.currentFranchiseHubs.map(hub => {
      const isEditing = String(this.franchiseHubEditorId) === String(hub.id);
      const statusControl = canManage ? `
        <label class="hub-status-control">Статус
          <select class="form-select" data-hub-status data-hub-id="${hub.id}">
            ${[['active', 'Ведётся'], ['paused', 'Приостановлено'], ['finished', 'Завершено']].map(([value, label]) => `<option value="${value}" ${hub.status === value ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </label>` : this.franchiseHubStatusBadge(hub.status);
      return `
        <article class="franchise-hub-card">
          <div class="franchise-hub-card-main">
            <div class="franchise-hub-card-heading">
              <h3>${this.escapeHtml(hub.name)}</h3>
              ${this.franchiseHubStatusBadge(hub.status)}
              <span class="franchise-hub-visibility ${hub.is_public ? 'is-public' : ''}">${hub.is_public ? 'Публичный' : 'Скрытый'}</span>
            </div>
            <p>${this.escapeHtml(hub.description || 'Без описания')}</p>
            <div class="franchise-hub-meta">
              <span>Создан: ${this.escapeHtml(new Date(hub.created_at).toLocaleString('ru-RU'))}</span>
              <span>Изменён: ${this.escapeHtml(new Date(hub.updated_at).toLocaleString('ru-RU'))}</span>
              <span>Создатель: ${this.escapeHtml(hub.created_by_name || `ID ${hub.created_by}`)}</span>
              ${hub.status_updated_by_name ? `<span>Статус изменил: ${this.escapeHtml(hub.status_updated_by_name)} · ${this.escapeHtml(new Date(hub.status_updated_at).toLocaleString('ru-RU'))}</span>` : ''}
            </div>
          </div>
          <div class="franchise-hub-card-actions">
            ${statusControl}
            ${canManage ? `<button type="button" class="btn btn-secondary btn-sm" data-hub-action="edit" data-hub-id="${hub.id}" ${isEditing ? 'disabled' : ''}><i class="fas fa-pen"></i> Изменить</button>
            <button type="button" class="btn btn-danger btn-sm" data-hub-action="delete" data-hub-id="${hub.id}"><i class="fas fa-trash"></i> Удалить</button>` : ''}
          </div>
        </article>
      `;
    }).join('');
    return `
      <div class="server-section-toolbar">
        <div>
          <h3 class="server-section-title">Хабы франшизы «${this.escapeHtml(server?.name || '')}»</h3>
          <p class="franchise-hubs-help">Франшиза сразу видна в AllTell. Каждый хаб публикуется отдельно; скрытый хаб и его публикации доступны только создателю и администраторам. Завершение не удаляет связанные данные.</p>
        </div>
        ${canManage ? '<button type="button" class="btn btn-primary" data-hub-action="create"><i class="fas fa-plus"></i> Создать хаб</button>' : ''}
      </div>
      ${form}
      ${hubs || (!canManage ? '<p class="franchise-hubs-empty">В этой франшизе пока нет хабов.</p>' : '')}
      ${!this.currentFranchiseHubs.length && canManage && !editing ? `
        <div class="franchise-hubs-empty">
          <i class="fas fa-layer-group"></i>
          <h3>Пока нет хабов</h3>
          <p>Создайте хаб, чтобы организовать отдельное направление внутри франшизы.</p>
          <button type="button" class="btn btn-primary" data-hub-action="create">Создать хаб</button>
        </div>` : ''}
    `;
  }

  async handleFranchiseHubAction(action, hubId) {
    if (action === 'create') this.franchiseHubEditorId = 'new';
    else if (action === 'edit') this.franchiseHubEditorId = hubId;
    else if (action === 'cancel') this.franchiseHubEditorId = null;
    else if (action === 'delete') return this.deleteFranchiseHub(hubId);
    else return;
    const body = document.getElementById('server-workspace-body');
    if (body) {
      body.innerHTML = this.renderFranchiseHubsTab();
      body.querySelectorAll('textarea[data-autogrow]').forEach(el => this.autoGrowTextarea(el));
    }
  }

  async saveFranchiseHub(form) {
    const submit = form.querySelector('[type="submit"]');
    if (submit) submit.disabled = true;
    const payload = {
      name: form.elements.name.value.trim(),
      description: form.elements.description.value.trim(),
      is_public: form.elements.is_public.checked
    };
    const isNew = this.franchiseHubEditorId === 'new';
    const result = isNew
      ? await apiClient.createFranchiseHub(this.currentServerId, payload)
      : await apiClient.updateFranchiseHub(this.currentServerId, this.franchiseHubEditorId, payload);
    if (!result.success) {
      if (submit) submit.disabled = false;
      showMessage(`Ошибка сохранения хаба: ${this.serverApiError(result)}`, 'error');
      return;
    }
    this.franchiseHubEditorId = null;
    showMessage(isNew ? 'Хаб создан' : 'Хаб обновлён', 'success');
    await this.loadAndRenderFranchiseHubs();
    await this.loadServersDirectory();
  }

  async changeFranchiseHubStatus(hubId, status) {
    if (status === 'finished') {
      const confirmed = window.confirmDialog
        ? await window.confirmDialog.open({
          title: 'Завершить хаб?',
          message: 'Хаб будет помечен как завершённый. Его данные и связанные статьи сохранятся.',
          confirmLabel: 'Завершить',
          danger: false
        })
        : window.confirm('Пометить хаб как завершённый? Его данные и связанные статьи сохранятся.');
      if (!confirmed) {
        this.loadAndRenderFranchiseHubs();
        return;
      }
    }
    const result = await apiClient.updateFranchiseHubStatus(this.currentServerId, hubId, status);
    if (!result.success) {
      showMessage(`Ошибка смены статуса: ${this.serverApiError(result)}`, 'error');
      await this.loadAndRenderFranchiseHubs();
      return;
    }
    showMessage('Статус хаба изменён', 'success');
    await this.loadAndRenderFranchiseHubs();
    await this.loadServersDirectory();
  }

  async deleteFranchiseHub(hubId) {
    const hub = this.currentFranchiseHubs.find(item => String(item.id) === String(hubId));
    const confirmed = window.confirmDialog
      ? await window.confirmDialog.open({
        title: 'Удалить хаб?',
        message: `Хаб «${hub?.name || ''}» будет удалён. Если к нему привязаны статьи, сначала переназначьте их.`,
        confirmLabel: 'Удалить'
      })
      : window.confirm(`Удалить хаб «${hub?.name || ''}»? Если к нему привязаны статьи, сначала переназначьте их.`);
    if (!confirmed) return;
    const result = await apiClient.deleteFranchiseHub(this.currentServerId, hubId);
    if (!result.success) {
      const linked = result.data?.linked_articles;
      showMessage(linked
        ? `Хаб связан со статьями (${linked}). Переназначьте хаб в редакторе перед удалением.`
        : `Ошибка удаления хаба: ${this.serverApiError(result)}`, 'error');
      return;
    }
    this.franchiseHubEditorId = null;
    showMessage('Хаб удалён', 'success');
    await this.loadAndRenderFranchiseHubs();
    await this.loadServersDirectory();
  }

  // Загружает сервер+участников+роли и обновляет и состояние, и шапку
  // рабочей области — общая часть открытия сервера (openServerWorkspace) и
  // обновления уже открытого (refreshServerWorkspace).
  async loadServerWorkspaceData(serverId) {
    const [serverResult, membersResult, rolesResult, channelsResult] = await Promise.all([
      apiClient.getServer(serverId),
      apiClient.getServerUsers(serverId),
      apiClient.getServerRoles(serverId),
      apiClient.getServerChannels(serverId)
    ]);

    if (!serverResult.success) {
      throw new Error(this.serverApiError(serverResult));
    }

    const server = serverResult.data;
    const members = membersResult.success ? membersResult.data : [];
    const roles = rolesResult.success ? rolesResult.data : [];
    const channels = channelsResult.success ? channelsResult.data : [];
    const me = authManager.getUser() || {};

    // "Администратор сервера" — владелец сервера, системная роль admin или
    // владелец системы (is_root). Владелец сервера сохраняет права независимо
    // от ролей и их иерархии; другие админ-роли системы (Ведущий и т.п.)
    // такого доступа не получают.
    const myMembership = members.find(m => m.id === me.id);
    const isOwner = Number(server.owner_id) === Number(me.id);
    const isAdmin = !!me.is_root || isOwner || !!(myMembership && myMembership.roles && myMembership.roles.some(r => r.name === 'admin' && r.type === 'system'));

    this.currentServerId = serverId;
    this.currentServerData = { server, members, roles, channels, isAdmin, isOwner, isRoot: !!me.is_root };
    this.currentFranchiseHubs = [];
    this.franchiseHubEditorId = null;

    this.applyServerAvatar(document.getElementById('server-workspace-avatar'), server);
    document.getElementById('server-workspace-name').textContent = server.name;
    document.getElementById('server-workspace-description').textContent = server.description || 'Без описания';
    document.getElementById('server-workspace-meta').innerHTML = `
      ${isOwner ? '<span class="servers-card-owner-badge"><i class="fas fa-crown"></i> Вы владелец</span>' : ''}
      <span class="servers-stat-chip"><i class="fas fa-user"></i> Владелец: ${this.escapeHtml(server.owner_username || 'N/A')}</span>
      <span class="servers-stat-chip"><i class="fas fa-users"></i> ${members.length} участников</span>
      <span class="servers-stat-chip"><i class="fas fa-calendar"></i> ${new Date(server.created_at).toLocaleString('ru-RU')}</span>
    `;
  }

  // ВАЖНО: здесь нельзя использовать this.showLoader()/hideLoader() — это
  // не локальный спиннер, а полная замена #app-content на скелетон-заглушку
  // (см. showLoader ниже в файле), рассчитанная на переход между вкладками
  // (сразу вслед за ней всегда идёт appContent.innerHTML = <новый партиал>).
  // Здесь партиал не перезагружается — сервер открывается ВНУТРИ уже
  // загруженной страницы /servers, так что showLoader() стирал разметку
  // рабочей области (#server-workspace-name и т.д.), из-за чего следующая
  // же строка падала с "Cannot set properties of null", а hideLoader()
  // ничего не делает — скелетон оставался висеть на экране навсегда.
  async openServerWorkspace(serverId) {
    document.getElementById('servers-directory').hidden = true;
    document.getElementById('server-workspace').hidden = false;
    document.getElementById('server-workspace-name').textContent = 'Загрузка…';
    document.getElementById('server-workspace-description').textContent = '';
    document.getElementById('server-workspace-meta').innerHTML = '';
    document.getElementById('server-workspace-body').innerHTML = '<p style="color: var(--text-muted); padding: 10px 0;">Загрузка данных сервера…</p>';
    window.scrollTo({ top: 0, behavior: 'smooth' });

    try {
      await this.loadServerWorkspaceData(serverId);
      this.currentServerWorkspaceTab = 'overview';
      document.querySelectorAll('#server-workspace-tabs [data-server-tab]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.serverTab === 'overview');
      });
      this.renderServerWorkspaceTab();
    } catch (error) {
      document.getElementById('server-workspace-name').textContent = 'Не удалось открыть сервер';
      document.getElementById('server-workspace-body').innerHTML = `<div class="server-permission-note"><i class="fas fa-triangle-exclamation"></i> ${this.escapeHtml(error.message)}</div>`;
      showMessage(`Ошибка загрузки сервера: ${error.message}`, 'error');
    }
  }

  closeServerWorkspace() {
    document.getElementById('server-workspace').hidden = true;
    document.getElementById('servers-directory').hidden = false;
    this.currentServerId = null;
    this.currentServerData = null;
    // Число участников на карточках могло измениться, пока сервер был открыт
    this.loadServersDirectory();
  }

  async refreshServerWorkspace() {
    if (!this.currentServerId) return;
    try {
      await this.loadServerWorkspaceData(this.currentServerId);
      this.renderServerWorkspaceTab();
    } catch (error) {
      showMessage(`Ошибка обновления: ${error.message}`, 'error');
    }
  }

  switchServerWorkspaceTab(tab) {
    this.currentServerWorkspaceTab = tab;
    document.querySelectorAll('#server-workspace-tabs [data-server-tab]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.serverTab === tab);
    });
    this.renderServerWorkspaceTab();
  }

  renderServerWorkspaceTab() {
    const body = document.getElementById('server-workspace-body');
    if (!body || !this.currentServerData) return;
    switch (this.currentServerWorkspaceTab) {
      case 'members': body.innerHTML = this.renderServerMembersTab(); break;
      case 'roles': body.innerHTML = this.renderServerRolesTab(); break;
      case 'channels': body.innerHTML = this.renderServerChannelsTab(); break;
      case 'hubs': this.loadAndRenderFranchiseHubs(); break;
      case 'log': this.loadAndRenderAuditLogTab(); break;
      case 'settings': body.innerHTML = this.renderServerSettingsTab(); break;
      case 'maps': window.MapsUI?.renderServerMapsTab(body, this.currentServerData); break;
      case 'overview':
      default: body.innerHTML = this.renderServerOverviewTab(); break;
    }
    body.querySelectorAll('textarea[data-autogrow]').forEach(el => this.autoGrowTextarea(el));
  }

  // --- Вкладка "Журнал" ---
  // В отличие от остальных вкладок, не рендерится синхронно из
  // this.currentServerData — журнал грузится отдельным запросом только когда
  // вкладку реально открыли (незачем тащить его при каждом открытии
  // сервера, если пользователь на неё может ни разу не зайти), и доступен
  // только администраторам сервера (см. GET /servers/:id/audit-log).
  async loadAndRenderAuditLogTab() {
    const body = document.getElementById('server-workspace-body');
    if (!body) return;
    body.innerHTML = '<p style="color: var(--text-muted); padding: 10px 0;">Загрузка журнала…</p>';

    try {
      const result = await apiClient.getServerAuditLog(this.currentServerId);
      // Пока запрос летал, могли уйти с вкладки или со страницы вовсе
      if (this.currentServerWorkspaceTab !== 'log' || !document.getElementById('server-workspace-body')) return;

      if (!result.success) {
        body.innerHTML = `<div class="server-permission-note"><i class="fas fa-circle-info"></i> ${this.escapeHtml(this.serverApiError(result))}</div>`;
        return;
      }
      this.currentAuditLog = Array.isArray(result.data) ? result.data : [];
      body.innerHTML = this.renderServerAuditLogTab();
    } catch (error) {
      if (this.currentServerWorkspaceTab !== 'log') return;
      body.innerHTML = `<div class="server-permission-note"><i class="fas fa-triangle-exclamation"></i> ${this.escapeHtml(error.message)}</div>`;
    }
  }

  auditActionLabel(action) {
    const labels = {
      server_created: 'создал сервер',
      server_updated: 'изменил настройки сервера',
      server_deleted: 'удалил сервер',
      role_created: 'создал роль',
      role_updated: 'изменил роль',
      role_deleted: 'удалил роль',
      member_added: 'добавил участника',
      member_removed: 'удалил участника',
      role_assigned: 'назначил роль',
      role_unassigned: 'снял роль',
      channel_created: 'создал канал',
      channel_updated: 'изменил канал',
      channel_deleted: 'удалил канал',
      hub_created: 'создал хаб',
      hub_updated: 'изменил хаб',
      hub_deleted: 'удалил хаб',
      hub_status_changed: 'изменил статус хаба',
      owner_changed: 'сменил владельца'
    };
    return labels[action] || action;
  }

  auditDetailsText(action, details) {
    if (!details) return '';
    switch (action) {
      case 'server_created':
      case 'server_updated':
      case 'server_deleted':
      case 'channel_created':
      case 'channel_updated':
      case 'channel_deleted':
      case 'role_created':
      case 'role_updated':
      case 'role_deleted':
      case 'hub_created':
      case 'hub_updated':
      case 'hub_deleted':
        return details.name ? `«${details.name}»` : '';
      case 'hub_status_changed':
        return `хаб ID ${details.hubId}: ${this.franchiseHubStatusLabel(details.from)} → ${this.franchiseHubStatusLabel(details.to)}`;
      case 'member_added':
      case 'member_removed':
        return details.self ? '(сам себя)' : `ID ${details.targetUserId}`;
      case 'role_assigned':
      case 'role_unassigned':
        return `пользователю ID ${details.targetUserId}`;
      case 'owner_changed':
        return details.newOwnerUsername ? `на ${details.newOwnerUsername}` : '';
      default:
        return '';
    }
  }

  renderServerAuditLogTab() {
    const entries = this.currentAuditLog || [];

    const rows = entries.length === 0
      ? `<tr class="server-empty-row"><td colspan="3">Журнал пуст — действия на сервере появятся здесь</td></tr>`
      : entries.map(entry => `
          <tr>
            <td data-label="Когда" style="white-space: nowrap; color: var(--text-muted); font-size: 12px;">${new Date(entry.created_at).toLocaleString('ru-RU')}</td>
            <td data-label="Кто" class="cell-primary"><strong>${this.escapeHtml(entry.actor_username || `ID ${entry.actor_id}`)}</strong></td>
            <td data-label="Действие">${this.escapeHtml(this.auditActionLabel(entry.action))} ${this.escapeHtml(this.auditDetailsText(entry.action, entry.details))}</td>
          </tr>
        `).join('');

    return `
      <div class="server-section-toolbar">
        <h3 class="server-section-title">Журнал действий (${entries.length})</h3>
      </div>
      <div class="table-container table-cards table-cards-list">
        <table>
          <thead><tr><th>Когда</th><th>Кто</th><th>Действие</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  // --- Вкладка "Обзор" ---
  renderServerOverviewTab() {
    const { members, roles, channels } = this.currentServerData;
    const customRoles = roles.filter(r => r.role_type === 'custom').length;
    const admins = members.filter(m => m.roles && m.roles.some(r => r.name === 'admin' && r.type === 'system')).length;
    return `
      <div class="server-stats-grid">
        <div class="server-stat-tile"><div class="server-stat-tile-value">${members.length}</div><div class="server-stat-tile-label">Участников</div></div>
        <div class="server-stat-tile"><div class="server-stat-tile-value">${roles.length}</div><div class="server-stat-tile-label">Ролей (${customRoles} своих)</div></div>
        <div class="server-stat-tile"><div class="server-stat-tile-value">${channels.length}</div><div class="server-stat-tile-label">Каналов</div></div>
        <div class="server-stat-tile"><div class="server-stat-tile-value">${admins}</div><div class="server-stat-tile-label">Администраторов</div></div>
      </div>
      <p style="color: var(--text-muted); font-size: 13px; line-height: 1.5; margin: 0;">
        Роли этого сервера используются в редакторе статей: поле «Доступ для» ограничивает закрытую статью выбранными ролями именно этого сервера.
      </p>
    `;
  }

  // --- Вкладка "Участники" ---
  renderServerMembersTab() {
    const { server, members, isAdmin } = this.currentServerData;
    const me = authManager.getUser() || {};
    const amMember = members.some(m => m.id === me.id);

    const rows = members.length === 0
      ? `<tr class="server-empty-row"><td colspan="4">Нет участников</td></tr>`
      : members.map(member => {
          const isMemberOwner = member.id === server.owner_id;
          const isSelf = member.id === me.id;
          const rolesHtml = (member.roles && member.roles.length > 0)
            ? member.roles.map(role => `
                <span class="server-role-chip" style="background: ${role.type === 'system' ? '#5865f2' : '#eb459e'};">
                  ${this.escapeHtml(role.name)}
                  ${isAdmin ? `<button class="server-role-chip-remove" title="Снять роль" onclick="spaRouter.removeMemberRole(${member.id}, ${role.id})"><i class="fas fa-xmark"></i></button>` : ''}
                </span>
              `).join('')
            : '<span style="color: var(--text-muted); font-size: 12px;">Нет ролей</span>';

          let actions = '<span style="color: var(--text-muted); font-size: 12px;">Владелец</span>';
          if (!isMemberOwner && isAdmin) {
            actions = `
              <button class="btn btn-secondary btn-sm" onclick="spaRouter.showServerAssignRoleModal(${member.id})">Роль</button>
              <button class="btn btn-danger btn-sm" onclick="spaRouter.removeMember(${member.id})">Удалить</button>
            `;
          } else if (!isMemberOwner && isSelf) {
            actions = `<button class="btn btn-danger btn-sm" onclick="spaRouter.removeMember(${member.id})">Покинуть</button>`;
          }

          return `
            <tr>
              <td data-label="ID">${member.id}</td>
              <td data-label="Пользователь" class="cell-primary"><strong>${this.escapeHtml(member.display_name)}</strong>${isSelf ? ' <span style="color: var(--text-muted); font-size: 11px;">(вы)</span>' : ''}</td>
              <td data-label="Роли"><div class="cell-chips">${rolesHtml}</div></td>
              <td data-label="Действия" class="cell-actions">${actions}</td>
            </tr>
          `;
        }).join('');

    return `
      ${!isAdmin ? `<div class="server-permission-note"><i class="fas fa-circle-info"></i> Добавлять участников, назначать и снимать роли может только администратор этого сервера — вы видите список в режиме просмотра.</div>` : ''}
      <div class="server-section-toolbar">
        <h3 class="server-section-title">Участники (${members.length})</h3>
        <div class="btn-group">
          ${isAdmin ? `<button class="btn btn-primary btn-sm" onclick="spaRouter.showAddMemberModal()"><i class="fas fa-user-plus"></i> Добавить по ID</button>` : ''}
          ${!amMember ? `<button class="btn btn-success btn-sm" onclick="spaRouter.joinCurrentServer()"><i class="fas fa-right-to-bracket"></i> Вступить</button>` : ''}
        </div>
      </div>
      <div class="table-container table-cards">
        <table>
          <thead><tr><th>ID</th><th>Пользователь</th><th>Роли</th><th>Действия</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  async joinCurrentServer() {
    const me = authManager.getUser() || {};
    if (!me.id || !this.currentServerId) return;
    try {
      const result = await apiClient.addServerUser(this.currentServerId, me.id);
      if (result.success) {
        showMessage('Вы вступили в сервер', 'success');
        await this.refreshServerWorkspace();
      } else {
        showMessage(`Не удалось вступить: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  showAddMemberModal() {
    document.getElementById('new-member-id').value = '';
    document.getElementById('add-member-search').value = '';
    this.hideAddMemberSearchDropdown();
    document.getElementById('add-member-modal').hidden = false;
    document.getElementById('add-member-search')?.focus();
  }
  hideAddMemberModal() {
    document.getElementById('add-member-modal').hidden = true;
  }

  // Поиск пользователя по имени (см. GET /api/users/search) — сначала
  // пробуем найти по имени, ручной ввод ID остаётся резервным вариантом на
  // случай, если поиск ничего не нашёл (например, для ещё не подтверждённых
  // пользователей — поиск ищет только среди approved).
  hideAddMemberSearchDropdown() {
    const dropdown = document.getElementById('add-member-search-dropdown');
    if (dropdown) { dropdown.hidden = true; dropdown.innerHTML = ''; }
  }
  async runAddMemberSearch() {
    const query = document.getElementById('add-member-search')?.value.trim() || '';
    const dropdown = document.getElementById('add-member-search-dropdown');
    if (!dropdown) return;

    if (!query) {
      this.hideAddMemberSearchDropdown();
      return;
    }

    try {
      const result = await apiClient.searchUsers(query);
      const users = result.success && Array.isArray(result.data) ? result.data : [];

      if (users.length === 0) {
        dropdown.innerHTML = `<div class="chip-field-dropdown-empty">Никого не найдено</div>`;
      } else {
        dropdown.innerHTML = users.map(u => `
          <div class="chip-field-dropdown-item" data-user-id="${u.id}" data-username="${this.escapeHtml(u.display_name)}">${this.escapeHtml(u.display_name)} <span style="color: var(--text-muted);">(ID ${u.id})</span></div>
        `).join('');
        dropdown.querySelectorAll('[data-user-id]').forEach(item => {
          item.addEventListener('click', () => {
            document.getElementById('new-member-id').value = item.dataset.userId;
            document.getElementById('add-member-search').value = item.dataset.username;
            this.hideAddMemberSearchDropdown();
          });
        });
      }
      dropdown.hidden = false;
    } catch (error) {
      this.hideAddMemberSearchDropdown();
    }
  }

  async confirmAddMember() {
    const userId = document.getElementById('new-member-id').value.trim();
    if (!userId) {
      showMessage('Введите ID пользователя', 'error');
      return;
    }
    try {
      const result = await apiClient.addServerUser(this.currentServerId, userId);
      if (result.success) {
        showMessage('Пользователь добавлен', 'success');
        this.hideAddMemberModal();
        await this.refreshServerWorkspace();
      } else {
        showMessage(`Ошибка добавления: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  async removeMember(userId) {
    const member = (this.currentServerData?.members || []).find(m => m.id === userId);
    const label = member ? member.display_name : `ID ${userId}`;
    const isSelf = (authManager.getUser() || {}).id === userId;
    const ok = await window.showConfirm(isSelf ? 'Покинуть этот сервер?' : `Удалить участника «${label}» с сервера?`, { title: isSelf ? 'Покинуть сервер?' : 'Удалить участника?', confirmLabel: isSelf ? 'Покинуть' : 'Удалить', danger: true });
    if (!ok) return;

    try {
      const result = await apiClient.removeServerUser(this.currentServerId, userId);
      if (result.success) {
        showMessage(isSelf ? 'Вы покинули сервер' : 'Участник удалён', 'success');
        await this.refreshServerWorkspace();
      } else {
        showMessage(`Ошибка удаления: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  // Названы с префиксом Server — SPARouter.prototype.showAssignRoleModal/
  // confirmAssignRole (без префикса) уже заняты каталогом АДМИНСКИХ ролей
  // (вкладка "Пользователи", см. ниже в этом файле) — при совпадении имени
  // метода в прототипе остаётся только объявленный позже, так что без
  // переименования кнопка "Роль" здесь тянула бы за собой чужую модалку
  // (#assign-role-modal из views/users-list.html), которой нет в DOM на
  // странице /servers.
  showServerAssignRoleModal(userId) {
    const member = (this.currentServerData?.members || []).find(m => m.id === userId);
    this.assignRoleTargetUserId = userId;
    document.getElementById('server-assign-role-target-hint').textContent = member ? `Пользователь: ${member.display_name} (ID ${userId})` : `ID пользователя: ${userId}`;

    const roles = this.currentServerData?.roles || [];
    const select = document.getElementById('server-assign-role-select');
    select.innerHTML = roles.map(r => `<option value="${r.id}">${this.escapeHtml(r.name)} (уровень ${r.hierarchy_level}${r.role_type === 'system' ? ', системная' : ''})</option>`).join('');
    document.getElementById('server-assign-role-modal').hidden = false;
  }
  hideServerAssignRoleModal() {
    document.getElementById('server-assign-role-modal').hidden = true;
    this.assignRoleTargetUserId = null;
  }
  async confirmServerAssignRole() {
    const roleId = document.getElementById('server-assign-role-select').value;
    if (!roleId || !this.assignRoleTargetUserId) return;
    try {
      const result = await apiClient.assignRoleToUser(this.currentServerId, this.assignRoleTargetUserId, roleId);
      if (result.success) {
        showMessage('Роль назначена', 'success');
        this.hideServerAssignRoleModal();
        await this.refreshServerWorkspace();
      } else {
        showMessage(`Ошибка назначения роли: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  async removeMemberRole(userId, roleId) {
    try {
      const result = await apiClient.removeRoleFromUser(this.currentServerId, userId, roleId);
      if (result.success) {
        showMessage('Роль снята', 'success');
        await this.refreshServerWorkspace();
      } else {
        showMessage(`Ошибка: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  // --- Вкладка "Роли" ---
  renderServerRolesTab() {
    const { roles, isAdmin } = this.currentServerData;
    const permLabels = {
      read_messages: 'Чтение сообщений',
      send_messages: 'Отправка сообщений',
      manage_channels: 'Управление каналами',
      manage_roles: 'Управление ролями',
      ban_users: 'Блокировка пользователей'
    };

    const rows = roles.length === 0 ? `<tr class="server-empty-row"><td colspan="5">Нет ролей</td></tr>` : roles.map(role => {
      const permsText = Object.entries(permLabels)
        .filter(([key]) => role.permissions && role.permissions[key])
        .map(([, label]) => label)
        .join(', ') || '—';

      const typeText = role.role_type === 'system' ? 'Системная' : 'Пользовательская';
      const typeColor = role.role_type === 'system' ? '#5865f2' : '#eb459e';

      let actions = '<span style="color: var(--text-muted); font-size: 12px;">Нельзя изменить</span>';
      if (role.role_type === 'custom' && isAdmin) {
        actions = `
          <button class="btn btn-secondary btn-sm" onclick="spaRouter.showServerRoleEditorModal(${role.id})">Изменить</button>
          <button class="btn btn-danger btn-sm" onclick="spaRouter.deleteServerRole(${role.id})">Удалить</button>
        `;
      }

      return `
        <tr>
          <td data-label="Название" class="cell-primary"><strong>${this.escapeHtml(role.name)}</strong></td>
          <td data-label="Тип"><span class="role-tag" style="background: ${typeColor};">${typeText}</span></td>
          <td data-label="Уровень">${role.hierarchy_level}</td>
          <td data-label="Права" style="font-size: 12px; color: var(--text-muted);">${permsText}</td>
          <td data-label="Действия" class="cell-actions">${actions}</td>
        </tr>
      `;
    }).join('');

    return `
      ${!isAdmin ? `<div class="server-permission-note"><i class="fas fa-circle-info"></i> Создавать и изменять роли может только администратор этого сервера.</div>` : ''}
      <div class="server-section-toolbar">
        <h3 class="server-section-title">Роли (${roles.length})</h3>
        ${isAdmin ? `<button class="btn btn-primary btn-sm" onclick="spaRouter.showServerRoleEditorModal()"><i class="fas fa-plus"></i> Создать роль</button>` : ''}
      </div>
      <div class="table-container table-cards">
        <table>
          <thead><tr><th>Название</th><th>Тип</th><th>Уровень</th><th>Права</th><th>Действия</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  // Названы с префиксом Server — то же обоснование, что и у
  // showServerAssignRoleModal выше: showRoleEditorModal/saveRoleEditor без
  // префикса уже заняты каталогом административных ролей.
  showServerRoleEditorModal(roleId) {
    const role = roleId ? (this.currentServerData?.roles || []).find(r => r.id === roleId) : null;
    this.roleEditorEditingId = role ? role.id : null;
    document.getElementById('server-role-editor-title').textContent = role ? 'Изменить роль' : 'Создать роль';
    document.getElementById('server-role-editor-name').value = role ? role.name : '';
    document.getElementById('server-role-editor-hierarchy').value = role ? role.hierarchy_level : 0;
    const perms = (role && role.permissions) || {};
    ['read_messages', 'send_messages', 'manage_channels', 'manage_roles', 'ban_users'].forEach(key => {
      const el = document.getElementById(`server-role-editor-perm-${key}`);
      if (el) el.checked = !!perms[key];
    });
    document.getElementById('server-role-editor-modal').hidden = false;
  }
  hideServerRoleEditorModal() {
    document.getElementById('server-role-editor-modal').hidden = true;
    this.roleEditorEditingId = null;
  }
  async saveServerRoleEditor() {
    const name = document.getElementById('server-role-editor-name').value.trim();
    const hierarchy_level = parseInt(document.getElementById('server-role-editor-hierarchy').value, 10) || 0;
    if (!name) {
      showMessage('Название роли обязательно', 'error');
      return;
    }
    const permissions = {};
    ['read_messages', 'send_messages', 'manage_channels', 'manage_roles', 'ban_users'].forEach(key => {
      permissions[key] = !!document.getElementById(`server-role-editor-perm-${key}`)?.checked;
    });

    try {
      const result = this.roleEditorEditingId
        ? await apiClient.updateServerRole(this.currentServerId, this.roleEditorEditingId, { name, hierarchy_level, permissions })
        : await apiClient.createServerRole(this.currentServerId, { name, hierarchy_level, permissions });

      if (result.success) {
        showMessage(this.roleEditorEditingId ? 'Роль обновлена' : 'Роль создана', 'success');
        this.hideServerRoleEditorModal();
        await this.refreshServerWorkspace();
      } else {
        showMessage(`Ошибка сохранения роли: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  // Переименован из deleteRole(serverId, roleId) — то же имя метода уже
  // занято каталогом административных ролей (SPARouter.prototype.deleteRole
  // ниже в этом файле, вкладка "Пользователи"): при одинаковом имени в
  // прототипе остаётся только объявленный позже, поэтому кнопка "Удалить"
  // у пользовательской роли сервера на самом деле вызывала DELETE
  // /api/admin-roles/:id с параметрами (serverId, roleName) вместо DELETE
  // /api/servers/:serverId/roles/:roleId — здесь эта путаница устранена.
  async deleteServerRole(roleId) {
    const role = (this.currentServerData?.roles || []).find(r => r.id === roleId);
    const roleName = role ? role.name : `#${roleId}`;
    const ok = await window.showConfirm(`Удалить роль «${roleName}»? Действие необратимо.`, { title: 'Удалить роль?', confirmLabel: 'Удалить', danger: true });
    if (!ok) return;

    try {
      const result = await apiClient.deleteServerRole(this.currentServerId, roleId);
      if (result.success) {
        showMessage('Роль удалена', 'success');
        await this.refreshServerWorkspace();
      } else {
        showMessage(`Ошибка удаления роли: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  // --- Вкладка "Каналы" ---
  // Таблица server_channels и её каскадное удаление вместе с сервером
  // существовали и раньше (см. deleteServer в server-system-logic.js), но
  // без единого маршрута/UI — управлять каналами было нечем. Сами
  // сообщения внутри канала (server_messages) в этой панели не выводятся —
  // канал здесь только именует раздел, честно об этом сказано в модалке.
  renderServerChannelsTab() {
    const { channels, isAdmin } = this.currentServerData;
    const typeIcon = (t) => t === 'voice' ? 'fa-volume-high' : 'fa-hashtag';
    const typeLabel = (t) => t === 'voice' ? 'Голосовой' : 'Текстовый';

    const rows = channels.length === 0 ? `<tr class="server-empty-row"><td colspan="4">Нет каналов</td></tr>` : channels.map(channel => `
      <tr>
        <td data-label="Название" class="cell-primary"><i class="fas ${typeIcon(channel.channel_type)}" style="color: var(--text-muted); margin-right: 6px;"></i><strong>${this.escapeHtml(channel.name)}</strong></td>
        <td data-label="Тип">${typeLabel(channel.channel_type)}</td>
        <td data-label="Описание" style="color: var(--text-muted); font-size: 13px;">${this.escapeHtml(channel.description || '—')}</td>
        <td data-label="Действия" class="cell-actions">
          ${isAdmin ? `
            <button class="btn btn-secondary btn-sm" onclick="spaRouter.showChannelEditorModal(${channel.id})">Изменить</button>
            <button class="btn btn-danger btn-sm" onclick="spaRouter.deleteServerChannel(${channel.id})">Удалить</button>
          ` : '<span style="color: var(--text-muted); font-size: 12px;">—</span>'}
        </td>
      </tr>
    `).join('');

    return `
      ${!isAdmin ? `<div class="server-permission-note"><i class="fas fa-circle-info"></i> Создавать и изменять каналы может только администратор этого сервера.</div>` : ''}
      <div class="server-section-toolbar">
        <h3 class="server-section-title">Каналы (${channels.length})</h3>
        ${isAdmin ? `<button class="btn btn-primary btn-sm" onclick="spaRouter.showChannelEditorModal()"><i class="fas fa-plus"></i> Создать канал</button>` : ''}
      </div>
      <div class="table-container table-cards">
        <table>
          <thead><tr><th>Название</th><th>Тип</th><th>Описание</th><th>Действия</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  showChannelEditorModal(channelId) {
    const channel = channelId ? (this.currentServerData?.channels || []).find(c => c.id === channelId) : null;
    this.channelEditorEditingId = channel ? channel.id : null;
    document.getElementById('channel-editor-title').textContent = channel ? 'Изменить канал' : 'Создать канал';
    document.getElementById('channel-editor-name').value = channel ? channel.name : '';
    document.getElementById('channel-editor-type').value = channel ? channel.channel_type : 'text';
    document.getElementById('channel-editor-description').value = channel ? (channel.description || '') : '';
    document.getElementById('channel-editor-modal').hidden = false;
  }
  hideChannelEditorModal() {
    document.getElementById('channel-editor-modal').hidden = true;
    this.channelEditorEditingId = null;
  }
  async saveChannelEditor() {
    const name = document.getElementById('channel-editor-name').value.trim();
    const channel_type = document.getElementById('channel-editor-type').value;
    const description = document.getElementById('channel-editor-description').value.trim();
    if (!name) {
      showMessage('Название канала обязательно', 'error');
      return;
    }

    try {
      const result = this.channelEditorEditingId
        ? await apiClient.updateServerChannel(this.currentServerId, this.channelEditorEditingId, { name, channel_type, description })
        : await apiClient.createServerChannel(this.currentServerId, { name, channel_type, description });

      if (result.success) {
        showMessage(this.channelEditorEditingId ? 'Канал обновлён' : 'Канал создан', 'success');
        this.hideChannelEditorModal();
        await this.refreshServerWorkspace();
      } else {
        showMessage(`Ошибка сохранения канала: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  async deleteServerChannel(channelId) {
    const channel = (this.currentServerData?.channels || []).find(c => c.id === channelId);
    const ok = await window.showConfirm(`Удалить канал «${channel ? channel.name : '#' + channelId}»?`, { title: 'Удалить канал?', confirmLabel: 'Удалить', danger: true });
    if (!ok) return;

    try {
      const result = await apiClient.deleteServerChannel(this.currentServerId, channelId);
      if (result.success) {
        showMessage('Канал удалён', 'success');
        await this.refreshServerWorkspace();
      } else {
        showMessage(`Ошибка удаления канала: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  // --- Вкладка "Настройки" ---
  renderServerSettingsTab() {
    const { server, isOwner, isRoot } = this.currentServerData;
    const canEdit = isOwner || isRoot; // PUT /servers/:id — владелец сервера или root (см. бэкенд)
    const canDelete = isOwner || isRoot; // DELETE /servers/:id — владелец или root

    return `
      <div class="server-settings">
      ${!canEdit ? `<div class="server-permission-note"><i class="fas fa-circle-info"></i> Изменять настройки сервера может только его владелец.</div>` : ''}
      <div class="form-group" style="margin-bottom: 18px;">
        <label class="form-label" for="server-settings-name">Название франшизы</label>
        <input type="text" id="server-settings-name" class="form-input" value="${this.escapeHtml(server.name)}" maxlength="100" ${canEdit ? '' : 'disabled'}>
      </div>
      <div class="form-group" style="margin-bottom: 18px;">
        <label class="form-label" for="server-settings-description">Описание</label>
        <textarea id="server-settings-description" class="form-input server-settings-textarea" rows="3" maxlength="500" data-autogrow ${canEdit ? '' : 'disabled'}>${this.escapeHtml(server.description || '')}</textarea>
      </div>
      ${canEdit ? `<div class="server-settings-actions"><button class="btn btn-primary" onclick="spaRouter.saveServerSettings()"><i class="fas fa-floppy-disk"></i> Сохранить изменения</button></div>` : ''}

      ${isRoot ? `
        <div style="margin-top: 24px; padding-top: 20px; border-top: 1px solid var(--background-accent);">
          <h4 class="server-section-title" style="margin-bottom: 10px;">Владение</h4>
          <p style="color: var(--text-muted); font-size: 13px; margin: 0 0 10px;">Доступно только владельцу системы.</p>
          <div class="server-settings-actions"><button class="btn btn-secondary btn-sm" onclick="spaRouter.showChangeOwnerModal()"><i class="fas fa-user-shield"></i> Передать другому пользователю</button></div>
        </div>
      ` : ''}

      ${canDelete ? `
        <div class="server-danger-zone">
          <h4>Опасная зона</h4>
          <p>Удаление франшизы безвозвратно сотрёт её роли, участников, каналы и публикации.</p>
          <button class="btn btn-danger" onclick="spaRouter.deleteServer(${server.id}, true)"><i class="fas fa-trash"></i> Удалить сервер</button>
        </div>
      ` : ''}
      </div>
    `;
  }

  // Подгоняет высоту textarea под текст — на мобильном у textarea нет
  // ручки resize, и описание сервера (до 500 символов) приходилось листать
  // внутри трёх строк. Вызывается на input/focus (делегированно, см.
  // setupServerFormEvents) и после рендера вкладки.
  autoGrowTextarea(el) {
    if (!el || !el.isConnected) return;
    // Где браузер растит поле сам (field-sizing: content, см.
    // textarea[data-autogrow] в servers.html), JS-подгонка не нужна.
    if (window.CSS?.supports?.('field-sizing', 'content')) return;
    el.style.height = 'auto';
    const h = el.scrollHeight;
    // Поле ещё скрыто (модалка/вкладка не показана) — scrollHeight 0:
    // высоту не фиксируем, пересчитаем при фокусе/вводе.
    if (!h) { el.style.height = ''; return; }
    el.style.height = `${h + 2}px`;
  }

  async saveServerSettings() {
    const name = document.getElementById('server-settings-name').value.trim();
    const description = document.getElementById('server-settings-description').value.trim();
    if (!name) {
      showMessage('Название сервера обязательно', 'error');
      return;
    }
    try {
      const result = await apiClient.updateServer(this.currentServerId, { name, description });
      if (result.success) {
        showMessage('Сервер обновлён', 'success');
        await this.refreshServerWorkspace();
      } else {
        showMessage(`Ошибка обновления: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  async deleteServer(serverId, fromWorkspace = false) {
    if (window.confirmDialog) {
      const ok = await window.confirmDialog.open({
        title: "Удалить сервер?",
        message: "Вы уверены, что хотите удалить этот сервер? Это действие нельзя отменить!",
        confirmLabel: "Удалить",
        cancelLabel: "Отмена",
        danger: true
      });
      if (!ok) return;
    } else if (!confirm("Вы уверены, что хотите удалить этот сервер? Это действие нельзя отменить!")) return;

    try {
      const result = await apiClient.deleteServer(serverId);
      if (result.success) {
        showMessage('Сервер удалён', 'success');
        if (fromWorkspace) {
          this.closeServerWorkspace(); // само перезагрузит каталог
        } else {
          await this.loadServersDirectory();
        }
      } else {
        showMessage(`Ошибка удаления: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  // --- Смена владельца сервера (root only) ---
  async showChangeOwnerModal() {
    try {
      const result = await apiClient.getAllUsersForOwnerTransfer();
      // GET /api/users (root only) сам оборачивает ответ в {success, data},
      // а makeAuthenticatedRequest оборачивает его ещё раз — поэтому список
      // пользователей лежит в result.data.data, а не в result.data.
      const users = (result.success && result.data && Array.isArray(result.data.data)) ? result.data.data : [];
      const select = document.getElementById('change-owner-select');
      select.innerHTML = users.map(u => `<option value="${u.id}">${this.escapeHtml(u.display_name || u.username)} (ID ${u.id})</option>`).join('');
      document.getElementById('change-owner-modal').hidden = false;
    } catch (error) {
      showMessage(`Ошибка загрузки пользователей: ${error.message}`, 'error');
    }
  }
  hideChangeOwnerModal() {
    document.getElementById('change-owner-modal').hidden = true;
  }
  async confirmChangeOwner() {
    const newOwnerId = document.getElementById('change-owner-select').value;
    if (!newOwnerId) return;
    try {
      const result = await apiClient.changeServerOwner(this.currentServerId, parseInt(newOwnerId, 10));
      if (result.success) {
        showMessage('Владелец сервера изменён', 'success');
        this.hideChangeOwnerModal();
        await this.refreshServerWorkspace();
      } else {
        showMessage(`Ошибка: ${this.serverApiError(result)}`, 'error');
      }
    } catch (error) {
      showMessage(`Ошибка: ${error.message}`, 'error');
    }
  }

  // Helper method to escape HTML
  escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  // Settings methods — сохраняются на сервере (GET/PUT /api/system-settings,
  // доступны только владельцу), а не в localStorage: раньше "Настройки" были
  // просто заглушкой, ничего не менявшей на сервере ни для кого, кроме
  // браузера того, кто их открыл.
  async saveSettings() {
    const settings = {
      maxFileSize: document.getElementById('maxFileSize')?.value,
      allowRegistration: document.getElementById('allowRegistration')?.checked,
      autoApproveRegistration: document.getElementById('autoApproveRegistration')?.checked,
      sessionDurationHours: document.getElementById('sessionDurationHours')?.value
    };

    try {
      const res = await fetch('/api/system-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка сохранения настроек');
      if (settings.maxFileSize != null) {
        window.SystemLimits?.setCache(settings.maxFileSize);
      }
      showMessage('Настройки успешно сохранены!', 'success');
    } catch (error) {
      showMessage(`Ошибка сохранения настроек: ${error.message}`, 'error');
    }
  }

  // Режим техобслуживания страниц сохраняется отдельной формой.
  async saveMaintenanceSettings() {
    const maintenancePages = {
      home: document.getElementById('maintenancePageHome')?.checked || false,
      alltell: document.getElementById('maintenancePageAlltell')?.checked || false,
      antropedia: document.getElementById('maintenancePageAntropedia')?.checked || false,
      gallery: document.getElementById('maintenancePageGallery')?.checked || false,
      radio: document.getElementById('maintenancePageRadio')?.checked || false
    };
    const maintenanceMessage = document.getElementById('maintenanceMessage')?.value;

    const enabledPages = Object.entries(maintenancePages)
      .filter(([, enabled]) => enabled)
      .map(([page]) => ({ home: 'Главная', alltell: 'AllTell', antropedia: 'Antropedia', gallery: 'Галерея', radio: 'Радио' }[page]));

    try {
      const res = await fetch('/api/system-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maintenancePages, maintenanceMessage })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка сохранения');
      showMessage(
        enabledPages.length ? 'Техобслуживание страниц сохранено' : 'Техобслуживание отключено для всех страниц',
        enabledPages.length ? 'error' : 'success'
      );
    } catch (error) {
      showMessage(`Ошибка сохранения: ${error.message}`, 'error');
    }
  }

  async resetSettings() {
    const ok = await window.showConfirm('Вы уверены, что хотите сбросить все настройки к значениям по умолчанию?', { title: 'Сбросить настройки?', confirmLabel: 'Сбросить', danger: true });
    if (!ok) return;

    try {
      const res = await fetch('/api/system-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          maxFileSize: 5,
          allowRegistration: true,
          autoApproveRegistration: false,
          sessionDurationHours: 8,
          maintenancePages: { home: false, alltell: false, antropedia: false, gallery: false, radio: false },
          publicArticleLinks: { rules: '', help: '' },
          maintenanceMessage: 'Сайт временно на техническом обслуживании. Загляните чуть позже.'
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка сброса настроек');
      window.SystemLimits?.setCache(5);
      await this.initSettingsForm();
      showMessage('Настройки сброшены к значениям по умолчанию!', 'success');
    } catch (error) {
      showMessage(`Ошибка сброса настроек: ${error.message}`, 'error');
    }
  }

  // Initialize settings form with values loaded from the server
  async initSettingsForm() {
    try {
      const res = await fetch('/api/system-settings');
      if (!res.ok) throw new Error('Не удалось загрузить настройки');
      const data = await res.json();
      const settings = data.settings || {};

      if (settings.maxFileSize != null) {
        document.getElementById('maxFileSize').value = settings.maxFileSize;
        window.SystemLimits?.setCache(settings.maxFileSize);
      }
      if (settings.allowRegistration !== undefined) document.getElementById('allowRegistration').checked = settings.allowRegistration;
      if (settings.autoApproveRegistration !== undefined) {
        const autoEl = document.getElementById('autoApproveRegistration');
        if (autoEl) autoEl.checked = !!settings.autoApproveRegistration;
      }
      if (settings.sessionDurationHours != null) document.getElementById('sessionDurationHours').value = settings.sessionDurationHours;
      const maintenancePages = settings.maintenancePages || {};
      if (maintenancePages.home !== undefined) document.getElementById('maintenancePageHome').checked = maintenancePages.home;
      if (maintenancePages.alltell !== undefined) document.getElementById('maintenancePageAlltell').checked = maintenancePages.alltell;
      if (maintenancePages.antropedia !== undefined) document.getElementById('maintenancePageAntropedia').checked = maintenancePages.antropedia;
      if (maintenancePages.gallery !== undefined) document.getElementById('maintenancePageGallery').checked = maintenancePages.gallery;
      if (maintenancePages.radio !== undefined) document.getElementById('maintenancePageRadio').checked = maintenancePages.radio;
      if (settings.maintenanceMessage != null) document.getElementById('maintenanceMessage').value = settings.maintenanceMessage;

      await this.initPublicArticleLinksForm(settings.publicArticleLinks || {});
      await this.loadJoinLog();
    } catch (error) {
      showMessage(`Ошибка загрузки настроек: ${error.message}`, 'error');
    }
  }

  async initPublicArticleLinksForm(links) {
    const response = await fetch('/api/public/articles-index');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Не удалось загрузить список открытых статей');
    if (!Array.isArray(data.data)) throw new Error('Сервер вернул некорректный список статей');

    const articles = data.data.filter((article) => article && typeof article.slug === 'string');
    const suggestions = document.getElementById('publicArticleOptions');
    if (suggestions) {
      suggestions.replaceChildren();
      articles.forEach((article) => {
        const option = document.createElement('option');
        option.value = article.slug;
        option.label = article.title || article.slug;
        suggestions.appendChild(option);
      });
    }

    [
      { key: 'rules', id: 'publicRulesArticle' },
      { key: 'help', id: 'publicHelpArticle' }
    ].forEach(({ key, id }) => {
      const input = document.getElementById(id);
      if (input) input.value = typeof links[key] === 'string' ? links[key] : '';
    });
  }

  async savePublicArticleLinks() {
    const publicArticleLinks = {
      rules: document.getElementById('publicRulesArticle')?.value.trim() || '',
      help: document.getElementById('publicHelpArticle')?.value.trim() || ''
    };
    try {
      const response = await fetch('/api/system-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicArticleLinks })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Не удалось сохранить ссылки');
      showMessage('Ссылки на «Правила» и «Помощь» сохранены', 'success');
    } catch (error) {
      showMessage(`Ошибка сохранения ссылок: ${error.message}`, 'error');
    }
  }

  // Загрузка журнала присоединившихся пользователей
  async loadJoinLog() {
    const container = document.getElementById('join-log-container');
    const countEl = document.getElementById('join-log-count');
    if (!container) return;

    try {
      const res = await fetch('/api/system-settings/join-log');
      if (!res.ok) throw new Error('Не удалось загрузить журнал присоединений');
      const data = await res.json();
      const log = Array.isArray(data.log) ? data.log : [];

      if (countEl) {
        countEl.textContent = log.length ? `Всего записей: ${log.length}` : '';
      }

      if (!log.length) {
        container.innerHTML = '<div style="padding: 20px; text-align: center; color: var(--text-muted); font-size: 14px;">Журнал присоединений пуст</div>';
        return;
      }

      container.innerHTML = `
        <table class="backup-table" style="width: 100%;">
          <thead>
            <tr>
              <th>Пользователь</th>
              <th>Логин</th>
              <th>Дата и время</th>
              <th>Статус одобрения</th>
            </tr>
          </thead>
          <tbody>
            ${log.map((item) => {
              const dateStr = item.joined_at ? new Date(item.joined_at.includes('Z') ? item.joined_at : item.joined_at + 'Z').toLocaleString('ru-RU') : '—';
              const isAuto = !!item.auto_approved;
              const badgeClass = isAuto ? 'status-badge enabled' : 'status-badge disabled';
              const badgeText = isAuto ? 'Автопринятие' : 'Одобрен вручную';
              return `
                <tr>
                  <td><strong>${this.escapeHtml(item.display_name || item.username)}</strong></td>
                  <td style="color: var(--text-muted);">@${this.escapeHtml(item.username)}</td>
                  <td style="font-size: 13px; color: var(--text-muted);">${dateStr}</td>
                  <td><span class="${badgeClass}">${badgeText}</span></td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    } catch (err) {
      container.innerHTML = `<div style="padding: 15px; color: var(--red); font-size: 14px;">Ошибка загрузки журнала: ${this.escapeHtml(err.message)}</div>`;
    }
  }

  // Set up settings form events with auto-save
  async setupSettingsFormEvents() {
    // Initialize form with values from the server
    await this.initSettingsForm();

    // Set up auto-save for simple settings
    const autoSaveInputs = ['maxFileSize', 'allowRegistration', 'autoApproveRegistration', 'sessionDurationHours'];

    autoSaveInputs.forEach(inputId => {
      const element = document.getElementById(inputId);
      if (element) {
        // For checkboxes, listen to change event
        if (element.type === 'checkbox') {
          element.addEventListener('change', debounce(() => {
            this.saveSettings();
          }, 500));
        } else {
          // For other inputs, use input event with debounce
          element.addEventListener('input', debounce(() => {
            this.saveSettings();
          }, 1000)); // Wait 1 second after user stops typing
        }
      }
    });

    // Explicit save button
    document.getElementById('save-settings-btn')?.addEventListener('click', () => this.saveSettings());
    document.getElementById('reset-settings-btn')?.addEventListener('click', () => this.resetSettings());
    document.getElementById('save-maintenance-settings-btn')?.addEventListener('click', () => this.saveMaintenanceSettings());
    document.getElementById('save-public-article-links-btn')?.addEventListener('click', () => this.savePublicArticleLinks());
    document.getElementById('refresh-join-log-btn')?.addEventListener('click', () => this.loadJoinLog());
  }

  // Dashboard stats with real data and weekly activity
  async loadDashboardStats() {
    try {
      // Статьи — только для ленты активности (она, в отличие от счётчиков,
      // показывает лишь доступное пользователю). Сами счётчики статей и
      // тегов приходят глобальными из сводки ниже: /api/articles и /api/tags
      // отфильтрованы по правам, и статистика отличалась бы у разных людей.
      const articlesResult = await apiClient.getArticles();
      let articlesData = [];
      if (articlesResult.success) {
        articlesData = articlesResult.data;
      } else {
        console.error('Error loading articles count:', articlesResult.error);
      }

      // Load servers count
      let serversData = [];
      try {
        const serversResult = await apiClient.makeAuthenticatedRequest('/api/servers');
        if (serversResult.success) {
          serversData = serversResult.data;
          const totalServers = document.getElementById('total-servers');
          if (totalServers) totalServers.textContent = serversData.length;
        } else {
          console.error('Error loading servers count:', serversResult.error);
        }
      } catch (error) {
        console.error('Error loading servers count:', error);
      }

      // Пользователи, сообщения мессенджера и комментарии статей Antropedia —
      // одной сводкой с сервера (см. dashboard-stats.js); заодно приходят
      // свежие события для ленты активности.
      let summary = null;
      try {
        const summaryResult = await apiClient.getDashboardSummary();
        if (summaryResult.success) {
          summary = summaryResult.data;
          const totalArticles = document.getElementById('total-articles');
          if (totalArticles) totalArticles.textContent = summary.articles.total;
          this.renderTrendBadge('trend-articles', summary.articles.trend);
          const totalTags = document.getElementById('total-tags');
          if (totalTags) totalTags.textContent = summary.tags.total;
          const totalUsers = document.getElementById('total-users');
          if (totalUsers) totalUsers.textContent = summary.users.total;
          this.renderTrendBadge('trend-users', summary.users.trend);
          const totalMessages = document.getElementById('total-messages');
          if (totalMessages) totalMessages.textContent = summary.messages.total;
          this.renderTrendBadge('trend-messages', summary.messages.trend);

          // Комментарии — своя статистика: всего, прирост и охват (в скольких статьях есть обсуждение)
          const totalComments = document.getElementById('total-comments');
          if (totalComments) totalComments.textContent = summary.comments.total;
          this.renderTrendBadge('trend-comments', summary.comments.trend);
          const commentsArticles = document.getElementById('comments-articles');
          if (commentsArticles) {
            const n = summary.comments.articles;
            const one = n % 10 === 1 && n % 100 !== 11;
            commentsArticles.textContent = n ? `в ${n} ${one ? 'статье' : 'статьях'}` : '';
          }

          const totalGallery = document.getElementById('total-gallery');
          if (totalGallery && summary.gallery && typeof summary.gallery.total === 'number') {
            totalGallery.textContent = summary.gallery.total;
          }
        } else {
          console.error('Error loading dashboard summary:', summaryResult.data?.error || summaryResult.error);
        }
      } catch (error) {
        console.error('Error loading dashboard summary:', error);
      }

      // Заполняем счётчик работ галереи, если он ещё не был заполнен из summary
      const totalGalleryEl = document.getElementById('total-gallery');
      if (totalGalleryEl && (!summary || !summary.gallery || typeof summary.gallery.total !== 'number')) {
        try {
          let count = null;
          try {
            const statsRes = await apiClient.getDashboardStats();
            if (statsRes?.success && statsRes.data?.gallery?.total != null) {
              count = statsRes.data.gallery.total;
            }
          } catch (_) {}

          if (count == null) {
            const pubRes = await fetch('/api/public/site-summary');
            if (pubRes.ok) {
              const pubData = await pubRes.json();
              if (pubData && typeof pubData.gallery === 'number') {
                count = pubData.gallery;
              }
            }
          }

          if (count != null) {
            totalGalleryEl.textContent = count;
          }
        } catch (galleryErr) {
          console.error('Error loading gallery count for dashboard:', galleryErr);
        }
      }

      // Load activity list with recent items
      this.loadActivityList({ articles: articlesData, servers: serversData, summary });

      // Initialize charts with real data
      this.initDashboardChartsWithData(summary);
    } catch (error) {
      console.error('Unexpected error loading dashboard stats:', error);
    }
  }

  // Рисует бейдж "+N" рядом со значением метрики; при отсутствии прироста бейдж не показываем
  renderTrendBadge(elementId, delta) {
    const el = document.getElementById(elementId);
    if (!el) return;
    if (!delta) {
      el.textContent = '';
      el.title = '';
      return;
    }
    el.textContent = `▲+${delta}`;
    el.classList.add('stat-chip-trend-up');
    el.title = `+${delta} за сегодня`;
  }

  // Значения из SQLite (CURRENT_TIMESTAMP, "2026-09-12 14:53:28") — это UTC без
  // указания зоны: new Date() разобрал бы их как локальное время и сдвинул
  // "N мин. назад" на величину часового пояса. ISO-строки (статьи, сводка
  // дашборда) уже с зоной и идут как есть.
  parseDbDate(value) {
    if (!value) return new Date(NaN);
    const s = String(value);
    return new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(s) ? `${s.replace(' ', 'T')}Z` : s);
  }

  // Лента "Последняя активность": новые статьи, серверы, регистрации,
  // комментарии в Antropedia и сообщения. Записи, у которых есть куда
  // перейти, кликабельны (см. openActivityTarget): статья/комментарий —
  // в Antropedia, сервер — во вкладку "Сервера", пользователь — в профиль.
  // Сообщение мессенджера открывать некуда — остаётся обычной строкой.
  loadActivityList({ articles = [], servers = [], summary = null } = {}) {
    const activityList = document.getElementById('activity-list');
    if (!activityList) return;

    const clip = (text, max = 100) => {
      const t = String(text || '').replace(/\s+/g, ' ').trim();
      return t.length > max ? `${t.slice(0, max)}...` : t;
    };
    const newest = (items, dateOf, limit) => items
      .map((item) => ({ item, time: dateOf(item) }))
      .filter(({ time }) => !Number.isNaN(time.getTime()))
      .sort((a, b) => b.time - a.time)
      .slice(0, limit);

    const activities = [];

    newest(articles, (a) => this.parseDbDate(a.created_at), 5).forEach(({ item: article, time }) => {
      activities.push({
        time,
        icon: '📝',
        title: `Добавлена статья: ${article.title}`,
        description: clip(article.excerpt) || 'Новая статья опубликована',
        target: { action: 'article', slug: article.slug || article.id },
        hint: 'Открыть статью в Antropedia'
      });
    });

    newest(servers, (s) => this.parseDbDate(s.created_at), 5).forEach(({ item: server, time }) => {
      activities.push({
        time,
        icon: '🌐',
        title: `Создан сервер: ${server.name}`,
        description: clip(server.description) || 'Новый сервер',
        target: { action: 'server', name: server.name },
        hint: 'Открыть во вкладке «Франшизы»'
      });
    });

    const recent = (summary && summary.recent) || {};

    (recent.users || []).forEach((user) => {
      activities.push({
        time: this.parseDbDate(user.createdAt),
        icon: '👤',
        title: `Зарегистрирован пользователь: ${user.name}`,
        description: '',
        target: { action: 'user', id: user.id },
        hint: 'Открыть профиль'
      });
    });

    (recent.comments || []).forEach((comment) => {
      activities.push({
        time: this.parseDbDate(comment.createdAt),
        icon: '🗨️',
        title: `${comment.authorName} прокомментировал(а) «${comment.articleTitle}»`,
        description: clip(comment.content),
        target: { action: 'article', slug: comment.slug, jumpToComments: '1' },
        hint: 'Открыть комментарии в Antropedia'
      });
    });

    (recent.messages || []).forEach((message) => {
      activities.push({
        time: this.parseDbDate(message.createdAt),
        icon: '💬',
        title: `Новое сообщение от ${message.sender}`,
        description: clip(message.content),
        target: null
      });
    });

    const shown = activities
      .filter((a) => !Number.isNaN(a.time.getTime()))
      .sort((a, b) => b.time - a.time)
      .slice(0, 10);

    if (shown.length === 0) {
      activityList.innerHTML = '<li class="activity-item"><div class="activity-description">Нет недавней активности</div></li>';
      return;
    }

    activityList.innerHTML = shown.map((activity) => {
      const clickable = activity.target
        ? ` activity-item-clickable" role="link" tabindex="0" title="${this.escapeHtml(activity.hint)}"`
          + Object.entries(activity.target).map(([k, v]) => ` data-${k === 'jumpToComments' ? 'jump-to-comments' : k}="${this.escapeHtml(String(v))}"`).join('')
        : '"';
      return `
        <li class="activity-item${clickable}>
          <div class="activity-header">
            <span class="activity-title-text">${activity.icon} ${this.escapeHtml(activity.title)}</span>
            <span class="activity-time">${this.getTimeAgo(activity.time)}</span>
          </div>
          ${activity.description ? `<div class="activity-description">${this.escapeHtml(activity.description)}</div>` : ''}
        </li>`;
    }).join('');

    // Делегирование: список перерисовывается целиком, а обработчик вешается
    // один раз на сам <ul> (он живёт, пока открыт дашборд).
    if (!activityList.dataset.bound) {
      activityList.dataset.bound = 'true';
      const open = (event) => {
        const item = event.target.closest('.activity-item-clickable');
        if (item) this.openActivityTarget(item.dataset);
      };
      activityList.addEventListener('click', open);
      activityList.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open(event);
        }
      });
    }
  }

  // Переход по клику на запись ленты (data-* атрибуты записи, см. loadActivityList)
  async openActivityTarget(data) {
    switch (data.action) {
      case 'article':
        return this.openAntropediaArticle(data.slug, { jumpToComments: data.jumpToComments === '1' });
      case 'server':
        return this.openServerByName(data.name);
      case 'user':
        return this.navigateTo(`/profile/${data.id}`);
      default:
        return undefined;
    }
  }

  // Открывает статью в Antropedia (опционально — сразу на комментариях).
  async openAntropediaArticle(slug, { jumpToComments = false } = {}) {
    if (!slug) return;
    await this.navigateTo('/admin-panel/antropedia');
    await window.antropediaManager?.openArticleView(slug, { jumpToComments });
  }

  // Открывает вкладку "Сервера" с названием сервера в строке поиска —
  // каталог сразу фильтруется до нужной карточки.
  async openServerByName(name) {
    await this.navigateTo('/servers');
    const input = document.getElementById('servers-search-input');
    if (input && name) {
      input.value = name;
      this.renderServersGrid();
    }
  }

  // Helper function to format time ago
  getTimeAgo(date) {
    const seconds = Math.floor((new Date() - date) / 1000);
    
    if (seconds < 60) return 'Только что';
    if (seconds < 3600) return `${Math.floor(seconds / 60)} мин. назад`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} ч. назад`;
    if (seconds < 604800) return `${Math.floor(seconds / 86400)} дн. назад`;
    
    return date.toLocaleDateString('ru-RU');
  }

  // Initialize dashboard charts with real data
  initDashboardChartsWithData(summary = null) {
    // Статьи — последние 7 суток, по дням (глобально, см. dashboard-summary)
    this.renderSparkline('articlesSparkline', summary?.articles?.daily || []);
    // Сообщения мессенджера — последние 7 суток, по дням
    this.renderSparkline('messagesSparkline', summary?.messages?.daily || []);
  }

  // Компактный спарклайн внутри плашки — без осей, легенды и точек
  renderSparkline(canvasId, data) {
    if (typeof Chart === 'undefined') return;
    const ctx = document.getElementById(canvasId);
    if (!ctx) return;

    // Destroy existing chart if it exists
    if (ctx.chartInstance) {
      ctx.chartInstance.destroy();
    }

    ctx.chartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels: data.map((_, i) => i + 1),
        datasets: [{
          data,
          borderColor: 'rgb(88, 101, 242)',
          backgroundColor: 'rgba(88, 101, 242, 0.15)',
          borderWidth: 1.5,
          pointRadius: 0,
          tension: 0.35,
          fill: true
        }]
      },
      options: {
        responsive: false,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: { enabled: false }
        },
        scales: {
          x: { display: false },
          y: { display: false, beginAtZero: true }
        }
      }
    });
  }

}

// Global router instance
let spaRouter = null;
let adminPanelInitializing = false;

function showAdminPanelMessage(title, message) {
  document.title = `${title} — AllTell`;

  const main = document.createElement('main');
  main.setAttribute('role', 'alert');
  main.style.cssText = 'min-height:100vh; display:grid; place-items:center; padding:24px; box-sizing:border-box; background:var(--background-primary, #202225); color:var(--text-normal, #fff);';

  const section = document.createElement('section');
  section.style.cssText = 'max-width:560px; padding:32px; border:1px solid var(--background-modifier-accent, #444); border-radius:12px; background:var(--background-secondary, #2f3136); text-align:center;';

  const heading = document.createElement('h1');
  heading.textContent = title;
  const description = document.createElement('p');
  description.textContent = message;
  const link = document.createElement('a');
  link.href = '/';
  link.className = 'btn btn-primary';
  link.textContent = 'Перейти на основную страницу';

  section.append(heading, description, link);
  main.appendChild(section);
  document.body.replaceChildren(main);
}

async function initializeAdminPanel() {
  if (spaRouter || adminPanelInitializing) return;
  if (!authManager || !authManager.isAuthenticated()) {
    showModalLogin();
    return;
  }

  adminPanelInitializing = true;
  try {
    const token = authManager.getToken();
    const response = await fetch('/api/profile', {
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await response.json().catch(() => ({}));

    if (response.status === 401) {
      authManager.logout();
      showModalLogin();
      return;
    }

    if (response.status === 403) {
      authManager.logout();
      if (data.status && data.status !== 'approved' && typeof window.showStatusBlocker === 'function') {
        window.showStatusBlocker(data.status, data.error);
      } else {
        showAdminPanelMessage('Доступ закрыт', 'Путь сюда закрыт. Админ-панель доступна только пользователям с правами администратора.');
      }
      return;
    }

    if (!response.ok) {
      throw new Error(data.error || `HTTP ${response.status}`);
    }

    const user = data.user;
    if (!user || typeof user !== 'object') {
      throw new Error('Профиль пользователя не получен');
    }
    authManager.setUser(user);

    if (!(user.is_root || user.admin_role_id || Number(user.admin_level) > 0)) {
      showAdminPanelMessage('Путь закрыт', 'Админ-панель доступна только пользователям с правами администратора.');
      return;
    }

    spaRouter = new SPARouter();
  } catch (error) {
    console.error('Не удалось проверить доступ к админ-панели:', error);
    showAdminPanelMessage('Не удалось проверить доступ', 'Проверьте подключение и обновите страницу.');
  } finally {
    adminPanelInitializing = false;
  }
}

// Initialize router after DOM is fully loaded
document.addEventListener('DOMContentLoaded', initializeAdminPanel);

// Check on auth status change
let authChangeInProgress = false;

window.addEventListener('authChanged', async () => {
  if (authChangeInProgress) return; // Prevent circular calls
  authChangeInProgress = true;

  try {
    // Small delay for full status change
    await new Promise(resolve => setTimeout(resolve, 100));

    if (authManager && authManager.isAuthenticated() && !spaRouter) {
      await initializeAdminPanel();
    } else if (authManager && !authManager.isAuthenticated() && spaRouter) {
      // If user logged out, remove router
      spaRouter = null;
      // Show login form
      showModalLogin();
    }
  } finally {
    authChangeInProgress = false;
  }
});

// Debounce function for auto-saving settings
function debounce(func, wait) {
  let timeout;
  return function executedFunction(...args) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

// Export methods for global use
window.spaRouter = {
  // Для интерактивных карт (public/maps/*): открытая вкладка рабочей
  // области сервера и переход в статью Ибрипедии из зоны карты.
  get currentServerWorkspaceTab() {
    return spaRouter ? spaRouter.currentServerWorkspaceTab : null;
  },

  // Антропедия сама меняет адрес при открытии/закрытии статьи — сообщаем
  // навигатору, какой адрес сейчас показан (см. navigateTo/shownPath).
  setShownPath: (path) => {
    if (spaRouter) spaRouter.shownPath = path;
  },

  openAntropediaArticle: async (slug, opts) => {
    if (spaRouter) {
      await spaRouter.openAntropediaArticle(slug, opts);
    }
  },

  // async + await (не просто "вызвать и забыть") — вызывающий код (graph-view.js,
  // antropedia.js) переходит на страницу редактора, а затем сразу открывает
  // конкретную статью через editArticle(); без ожидания реальной навигации
  // (fetch партиала, инициализация формы/редактора) editArticle() запускался
  // бы до того, как нужные элементы формы вообще появятся в DOM.
  navigateTo: async (path) => {
    if (spaRouter) {
      await spaRouter.navigateTo(path);
    }
  },

  saveArticle: () => {
    if (spaRouter) {
      spaRouter.saveArticle();
    }
  },

  previewArticle: () => {
    if (spaRouter) {
      spaRouter.previewArticle();
    }
  },

  closePreview: () => {
    if (spaRouter) {
      spaRouter.closePreview();
    }
  },

  clearArticleForm: () => {
    if (spaRouter) {
      spaRouter.clearArticleForm();
    }
  },

  resetArticleForm: () => {
    if (spaRouter) {
      spaRouter.clearArticleForm();
    }
  },

  uploadImage: async () => {
    if (spaRouter) {
      await spaRouter.uploadImage();
    }
  },

  selectCoverFromFile: () => {
    if (spaRouter) {
      spaRouter.selectCoverFromFile();
    }
  },

  handleCoverFileSelect: (inputElement) => {
    if (spaRouter) {
      spaRouter.handleCoverFileSelect(inputElement);
    }
  },

  selectCoverFromUrl: () => {
    if (spaRouter) {
      spaRouter.selectCoverFromUrl();
    }
  },

  removeArticleCover: () => {
    if (spaRouter) {
      spaRouter.removeArticleCover();
    }
  },

  editArticle: async (articleId) => {
    if (spaRouter) {
      await spaRouter.editArticle(articleId);
    }
  }
};

// ========================================
// ЗАЯВКИ НА ДОСТУП (root-only)
// ========================================

SPARouter.prototype.loadPendingUsers = async function() {
  this.showLoader();

  try {
    const response = await fetch('/views/pending-users.html');
    const html = await response.text();

    const appContent = document.getElementById('app-content');
    if (appContent) {
      appContent.innerHTML = html;
      const titleElement = document.getElementById('page-title');
      if (titleElement) titleElement.textContent = 'Заявки на доступ';
    }

    await this.renderPendingUsers();
    window.markBadgeCategoryRead?.('sidebar-pending-users');
  } catch (error) {
    console.error('Error loading pending users:', error);
    showMessage('Ошибка при загрузке заявок', 'error');
  } finally {
    this.hideLoader();
  }
};

SPARouter.prototype.renderPendingUsers = async function() {
  const loadingEl = document.getElementById('pending-loading');
  const emptyEl = document.getElementById('pending-empty');
  const tableEl = document.getElementById('pending-table');
  const tbodyEl = document.getElementById('pending-tbody');
  const statsEl = document.getElementById('pending-stats');
  const countEl = document.getElementById('pending-count');

  if (loadingEl) loadingEl.style.display = 'block';
  if (emptyEl) emptyEl.style.display = 'none';
  if (tableEl) tableEl.style.display = 'none';
  if (statsEl) statsEl.style.display = 'none';

  try {
    const res = await fetch('/api/pending-users');
    if (!res.ok) {
      throw new Error('Не удалось загрузить заявки');
    }
    const data = await res.json();
    const users = data.users || [];

    if (loadingEl) loadingEl.style.display = 'none';

    if (users.length === 0) {
      if (emptyEl) emptyEl.style.display = 'block';
    } else {
      if (statsEl) statsEl.style.display = 'block';
      if (countEl) countEl.textContent = users.length;
      if (tableEl) tableEl.style.display = 'block';

      // Карточка на строку — общий компонент .table-cards (см. "TABLE CARDS"
      // в global-styles.css): .cell-primary — заголовок карточки,
      // .cell-actions — ряд компактных кнопок внизу, data-label — подписи.
      tbodyEl.innerHTML = '';
      users.forEach(user => {
        const tr = document.createElement('tr');

        const date = user.created_at ? new Date(user.created_at).toLocaleString('ru-RU') : '—';
        const name = this.escapeHtml(user.display_name || user.username);
        const username = this.escapeHtml(user.username);

        tr.innerHTML = `
          <td class="cell-primary" data-label="Имя">${name}</td>
          <td data-label="Логин" style="font-family: monospace; color: var(--text-muted);">${username}</td>
          <td data-label="Дата заявки" style="color: var(--text-muted);">${date}</td>
          <td class="cell-actions">
            <button class="btn btn-success btn-sm btn-approve" data-id="${user.id}" data-name="${name}"><i class="fas fa-check"></i> Подтвердить</button>
            <button class="btn btn-danger btn-sm btn-reject" data-id="${user.id}" data-name="${name}"><i class="fas fa-xmark"></i> Отклонить</button>
          </td>
        `;
        tbodyEl.appendChild(tr);
      });

      // Обработчики кнопок
      tbodyEl.querySelectorAll('.btn-approve').forEach(btn => {
        btn.addEventListener('click', () => this.showApproveModal(btn.dataset.id, btn.dataset.name));
      });
      tbodyEl.querySelectorAll('.btn-reject').forEach(btn => {
        btn.addEventListener('click', () => this.showRejectModal(btn.dataset.id, btn.dataset.name));
      });
    }

    // Загрузка запросов на смену пароля
    const pwdBlock = document.getElementById('pending-pwd-resets-block');
    const pwdCountEl = document.getElementById('pending-pwd-count');
    const pwdTbodyEl = document.getElementById('pending-pwd-tbody');
    try {
      const pRes = await fetch('/api/password-reset-requests');
      if (pRes.ok) {
        const pData = await pRes.json();
        const pwdRequests = pData.requests || [];
        if (pwdBlock && pwdCountEl && pwdTbodyEl) {
          if (pwdRequests.length > 0) {
            pwdBlock.style.display = 'block';
            pwdCountEl.textContent = pwdRequests.length;
            pwdTbodyEl.innerHTML = '';
            pwdRequests.forEach(req => {
              const tr = document.createElement('tr');
              const date = req.created_at ? new Date(req.created_at).toLocaleString('ru-RU') : '—';
              const name = this.escapeHtml(req.display_name || req.username);
              const username = this.escapeHtml(req.username);
              const reason = this.escapeHtml(req.reason || '—');

              tr.innerHTML = `
                <td class="cell-primary" data-label="Имя">${name}</td>
                <td data-label="Логин" style="font-family: monospace; color: var(--text-muted);">${username}</td>
                <td data-label="Пояснение" style="color: var(--text-normal);">${reason}</td>
                <td data-label="Дата запроса" style="color: var(--text-muted);">${date}</td>
                <td class="cell-actions">
                  <button class="btn btn-success btn-sm btn-approve-pwd" data-id="${req.id}" data-name="${name}"><i class="fas fa-check"></i> Одобрить</button>
                  <button class="btn btn-danger btn-sm btn-reject-pwd" data-id="${req.id}" data-name="${name}"><i class="fas fa-xmark"></i> Отклонить</button>
                </td>
              `;
              pwdTbodyEl.appendChild(tr);
            });

            pwdTbodyEl.querySelectorAll('.btn-approve-pwd').forEach(btn => {
              btn.addEventListener('click', () => this.showApprovePwdModal(btn.dataset.id, btn.dataset.name));
            });
            pwdTbodyEl.querySelectorAll('.btn-reject-pwd').forEach(btn => {
              btn.addEventListener('click', () => this.rejectPwdRequest(btn.dataset.id, btn.dataset.name));
            });
          } else {
            pwdBlock.style.display = 'none';
          }
        }
      }
    } catch (pErr) {
      console.error('Error loading password reset requests:', pErr);
    }
  } catch (error) {
    if (loadingEl) loadingEl.style.display = 'none';
    showMessage(error.message || 'Ошибка загрузки заявок', 'error');
  }
};

SPARouter.prototype.showApprovePwdModal = function(requestId, userName) {
  const modal = document.getElementById('approve-pwd-modal');
  const textEl = document.getElementById('approve-pwd-modal-text');
  if (textEl) textEl.textContent = `Одобрить смену пароля для пользователя «${userName}»? Новый предложенный пароль будет активирован.`;
  if (modal) modal.style.display = 'flex';

  const cancelBtn = document.getElementById('approve-pwd-cancel-btn');
  const confirmBtn = document.getElementById('approve-pwd-confirm-btn');

  const closeModal = () => { if (modal) modal.style.display = 'none'; };
  if (cancelBtn) cancelBtn.onclick = closeModal;

  if (confirmBtn) {
    confirmBtn.onclick = async () => {
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Сохранение...';
      try {
        const res = await fetch(`/api/password-reset-requests/${requestId}/approve`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' }
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Ошибка одобрения');
        closeModal();
        showMessage(data.message || 'Пароль успешно обновлён', 'success');
        await this.renderPendingUsers();
      } catch (err) {
        showMessage(err.message, 'error');
      } finally {
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Подтвердить';
      }
    };
  }
};

SPARouter.prototype.rejectPwdRequest = async function(requestId, userName) {
  const ok = confirm(`Отклонить заявку на смену пароля для пользователя «${userName}»?`);
  if (!ok) return;

  try {
    const res = await fetch(`/api/password-reset-requests/${requestId}/reject`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' }
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Ошибка отклонения заявки');
    showMessage(data.message || 'Заявка отклонена', 'info');
    await this.renderPendingUsers();
  } catch (err) {
    showMessage(err.message, 'error');
  }
};

SPARouter.prototype.showApproveModal = function(userId, userName) {
  const modal = document.getElementById('approve-modal');
  const textEl = document.getElementById('approve-modal-text');
  if (textEl) textEl.textContent = `Пользователь «${userName}» получит полный доступ к админ-панели.`;
  if (modal) modal.style.display = 'flex';

  document.getElementById('approve-confirm-btn').onclick = async () => {
    const btn = document.getElementById('approve-confirm-btn');
    btn.disabled = true;
    btn.textContent = 'Обработка...';

    try {
      const res = await fetch(`/api/pending-users/${userId}/approve`, { method: 'PUT' });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Ошибка подтверждения');
      }
      modal.style.display = 'none';
      this.showPendingToast(`Пользователь «${userName}» одобрен`, 'success');
      await this.renderPendingUsers();
    } catch (error) {
      this.showPendingToast(error.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Подтвердить';
    }
  };

  document.getElementById('approve-cancel-btn').onclick = () => {
    modal.style.display = 'none';
  };
};

SPARouter.prototype.showRejectModal = function(userId, userName) {
  const modal = document.getElementById('reject-modal');
  const reasonInput = document.getElementById('reject-reason');
  if (reasonInput) reasonInput.value = '';
  if (modal) modal.style.display = 'flex';

  document.getElementById('reject-confirm-btn').onclick = async () => {
    const btn = document.getElementById('reject-confirm-btn');
    const reason = document.getElementById('reject-reason').value;
    btn.disabled = true;
    btn.textContent = 'Обработка...';

    try {
      const res = await fetch(`/api/pending-users/${userId}/reject`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason || undefined })
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Ошибка отклонения');
      }
      modal.style.display = 'none';
      this.showPendingToast(`Заявка «${userName}» отклонена`, 'success');
      await this.renderPendingUsers();
    } catch (error) {
      this.showPendingToast(error.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Отклонить';
    }
  };

  document.getElementById('reject-cancel-btn').onclick = () => {
    modal.style.display = 'none';
  };
};

SPARouter.prototype.showPendingToast = function(message, type = 'success') {
  const container = document.getElementById('pending-toast-container');
  if (!container) return;

  // Общий компонент тоста (.toast/.toast-success/.toast-error) — см. "TOAST
  // COMPONENT" в global-styles.css, тот же, что и showUsersToast.
  const toast = document.createElement('div');
  toast.className = `toast toast-${type === 'error' ? 'error' : 'success'}`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.3s';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
};

// ========================================
// ПОЛЬЗОВАТЕЛИ — вкладка "Пользователи". Список читает GET /api/all-users
// (уже отсортирован: владелец → админы по убыванию уровня роли → остальные
// — см. auth.getAllUsers на сервере). Роль назначается из каталога
// admin_roles (GET /api/admin-roles) — выпадающий список вместо голого
// числа, само число (level) задаётся при редактировании роли, не
// пользователя. Кнопки действий рендерятся по правам ТЕКУЩЕГО пользователя
// (authManager.getUser().permissions) — это только подсказка интерфейса,
// сервер каждое действие всё равно проверяет заново (см. checkPermission/
// assertCanManage в src/middleware/auth.js).
// ========================================

const PERMISSION_LABELS = {
  view_users_tab: 'Видеть вкладку «Пользователи»',
  manage_pending_users: 'Одобрять/отклонять заявки на регистрацию',
  manage_admin_roles: 'Выдавать/менять роли другим пользователям',
  block_users: 'Блокировать пользователей',
  rename_users: 'Переименовывать пользователей',
  mute_users: 'Временно мутить пользователей',
  moderate_stickers: 'Подтверждать/отклонять наборы стикеров',
  feedback_triage: 'Обращения, 1 линия: отсеивать спам и нерелевант',
  feedback_cases: 'Обращения, 2 линия: собирать кейсы и передавать на решение',
  feedback_decide: 'Обращения, 3 линия: принимать финальное решение по кейсу',
  feedback_self: 'Обращения: проверять на 1 линии свои собственные обращения'
};

SPARouter.prototype.loadUsersList = async function() {
  this.showLoader();

  try {
    const response = await fetch('/views/users-list.html');
    const html = await response.text();

    const appContent = document.getElementById('app-content');
    if (appContent) {
      appContent.innerHTML = html;
      const titleElement = document.getElementById('page-title');
      if (titleElement) titleElement.textContent = 'Пользователи';
    }

    const me = authManager.getUser() || {};
    const canManageRoleCatalog = !!(me.is_root || me.is_role_manager);
    document.getElementById('roles-panel').style.display = canManageRoleCatalog ? 'block' : 'none';
    document.getElementById('create-role-btn')?.addEventListener('click', () => this.showRoleEditorModal());

    await this.loadRolesCache();
    await this.renderUsersList();
    if (canManageRoleCatalog) await this.renderRolesPanel();
  } catch (error) {
    console.error('Error loading users list:', error);
    showMessage('Ошибка при загрузке списка пользователей', 'error');
  } finally {
    this.hideLoader();
  }
};

// Кэш каталога ролей — используется и списком пользователей (подписи),
// и модалкой назначения роли (выпадающий список).
SPARouter.prototype.loadRolesCache = async function() {
  try {
    const res = await fetch('/api/admin-roles');
    const data = await res.json();
    this.rolesCache = data.roles || [];
  } catch (error) {
    this.rolesCache = [];
  }
};

// Цвета — через уже существующие токены (var(--yellow)/--blurple/--green/
// --red из :root в global-styles.css), а не зашитые hex: тот же жёлтый, что
// и у .btn-warning, тот же blurple, что и у .btn-primary, и т.д. — раньше
// тут был свой набор чуть отличающихся оттенков (#f5b642 вместо --yellow,
// #f59e0b вместо тоже --yellow, и т.д.).
SPARouter.prototype.roleLabelForUser = function(user) {
  if (user.is_root) return { text: 'Владелец', color: 'var(--yellow)' };
  if (user.role_name) return { text: user.role_name, color: 'var(--blurple)' };
  return { text: 'Пользователь', color: 'var(--text-muted)' };
};

SPARouter.prototype.statusLabelForUser = function(user) {
  const map = {
    approved: { text: 'Подтверждён', color: 'var(--green)' },
    pending: { text: 'Ожидает', color: 'var(--yellow)' },
    rejected: { text: 'Отклонён', color: 'var(--red)' },
    blocked: { text: 'Заблокирован', color: 'var(--red)' }
  };
  const base = map[user.status] || { text: user.status || '—', color: 'var(--text-muted)' };
  if (this.isMuted(user)) {
    const until = new Date(user.muted_until).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    return { text: `${base.text} · 🔇 до ${until}`, color: 'var(--yellow)' };
  }
  return base;
};

SPARouter.prototype.isMuted = function(user) {
  return !!(user.muted_until && new Date(user.muted_until).getTime() > Date.now());
};

SPARouter.prototype.renderUsersList = async function() {
  const loadingEl = document.getElementById('users-loading');
  const emptyEl = document.getElementById('users-empty');
  const tableEl = document.getElementById('users-table');
  const tbodyEl = document.getElementById('users-tbody');
  const statsEl = document.getElementById('users-stats');
  const archiveToggle = document.getElementById('users-archive-toggle');
  const archivePanel = document.getElementById('users-archive-panel');

  if (loadingEl) loadingEl.style.display = 'block';
  if (emptyEl) emptyEl.style.display = 'none';
  if (tableEl) tableEl.style.display = 'none';
  if (statsEl) statsEl.style.display = 'none';

  const me = authManager.getUser() || {};
  const myPerms = me.permissions || {};
  const can = (key) => !!(me.is_root || myPerms[key]);
  if (archiveToggle) {
    archiveToggle.style.display = me.is_root ? '' : 'none';
    archiveToggle.onclick = () => {
      if (!archivePanel) return;
      archivePanel.style.display = archivePanel.style.display === 'none' ? '' : 'none';
      if (archivePanel.style.display !== 'none') this.renderArchivedUsersList();
    };
  }

  try {
    const res = await fetch('/api/all-users');
    if (!res.ok) throw new Error('Не удалось загрузить пользователей');
    const data = await res.json();
    const users = data.users || [];
    if (me.is_root) await this.renderArchivedUsersList();

    if (loadingEl) loadingEl.style.display = 'none';

    if (users.length === 0) {
      if (emptyEl) emptyEl.style.display = 'block';
      return;
    }

    if (statsEl) statsEl.style.display = 'grid';
    const totalEl = document.getElementById('users-count-total');
    const adminsEl = document.getElementById('users-count-admins');
    const blockedEl = document.getElementById('users-count-blocked');
    const mutedEl = document.getElementById('users-count-muted');
    if (totalEl) totalEl.textContent = users.length;
    if (adminsEl) adminsEl.textContent = users.filter(u => u.role_name && !u.is_root).length;
    if (blockedEl) blockedEl.textContent = users.filter(u => u.status === 'blocked').length;
    if (mutedEl) mutedEl.textContent = users.filter(u => this.isMuted(u)).length;

    if (tableEl) tableEl.style.display = 'block';
    tbodyEl.innerHTML = '';

    users.forEach(user => {
      const tr = document.createElement('tr');
      // Раньше подсветка строки при наведении делалась вручную (onmouseenter/
      // leave + инлайн-фон) — убрано в пользу глобального tr:hover
      // (global-styles.css), тот же эффект, что и в таблицах на вкладке
      // "Сервера", без лишнего JS на каждую строку.

      const role = this.roleLabelForUser(user);
      const status = this.statusLabelForUser(user);
      const date = user.created_at ? new Date(user.created_at).toLocaleString('ru-RU') : '—';
      const displayName = this.escapeHtml(user.display_name || user.username);
      const username = this.escapeHtml(user.username);
      const muted = this.isMuted(user);

      // Владельца через панель никто не трогает — действий для его строки нет
      // (роль назначается только через scripts/make-owner.js в терминале).
      let actionsHtml = '<span style="color: var(--text-muted);">—</span>';
      if (!user.is_root) {
        const buttons = [];
        if (can('manage_admin_roles')) {
          if (user.status === 'blocked') {
            if (user.admin_role_id) {
              buttons.push(`<button class="btn btn-secondary btn-sm btn-remove-blocked-role" data-id="${user.id}" data-name="${displayName}">Снять роль</button>`);
            }
          } else {
            buttons.push(`<button class="btn btn-primary btn-sm btn-assign-role" data-id="${user.id}" data-name="${displayName}" data-role-id="${user.admin_role_id || ''}">${user.role_name ? 'Изменить роль' : 'Сделать админом'}</button>`);
          }
        }
        if (can('rename_users')) {
          buttons.push(`<button class="btn btn-secondary btn-sm btn-rename-user" data-id="${user.id}" data-name="${displayName}" data-username="${username}">Переименовать</button>`);
        if (can('rename_users') || me.is_root) {
          buttons.push(`<button class="btn btn-secondary btn-sm btn-change-password-user" data-id="${user.id}" data-name="${displayName}" data-username="${username}">Сменить пароль</button>`);
        }
        }
        if (can('mute_users')) {
          buttons.push(muted
            ? `<button class="btn btn-success btn-sm btn-unmute-user" data-id="${user.id}" data-name="${displayName}">Снять мут</button>`
            : `<button class="btn btn-warning btn-sm btn-mute-user" data-id="${user.id}" data-name="${displayName}">Мут</button>`);
        }
        if (can('block_users')) {
          buttons.push(user.status === 'blocked'
            ? `<button class="btn btn-success btn-sm btn-unblock-user" data-id="${user.id}" data-name="${displayName}">Разблокировать</button>`
            : (user.status === 'approved'
              ? `<button class="btn btn-danger btn-sm btn-block-user" data-id="${user.id}" data-name="${displayName}">Заблокировать</button>`
              : ''));
        }
        if (me.is_root) {
          buttons.push(user.is_role_manager
            ? `<button class="users-btn-star btn-revoke-role-manager" data-id="${user.id}" data-name="${displayName}" title="Снять статус доверенного администратора">★ доверенный</button>`
            : `<button class="users-btn-ghost btn-grant-role-manager" data-id="${user.id}" data-name="${displayName}" title="Назначить доверенным администратором (право редактировать роли)">☆ сделать доверенным</button>`);
          buttons.push(`<button class="btn btn-danger btn-sm btn-delete-user" data-id="${user.id}" data-name="${displayName}" data-username="${username}">Удалить</button>`);
        }
        actionsHtml = buttons.join(' ') || '<span style="color: var(--text-muted);">—</span>';
      }

      // data-label на каждой ячейке — используется только на мобильной
      // раскладке (общий компонент .table-cards в global-styles.css), где
      // таблица превращается в список карточек и подписи колонок берутся
      // отсюда через CSS content: attr(data-label), т.к. <thead> скрыт.
      // cell-primary — заголовок карточки (без подписи), cell-actions —
      // строка кнопок внизу.
      tr.innerHTML = `
        <td data-label="Имя" class="cell-primary"><span class="users-name-link profile-link" data-id="${user.id}" title="Открыть профиль">${displayName}</span></td>
        <td data-label="Логин" style="color: var(--text-muted); font-family: monospace;">${username}</td>
        <td data-label="Роль"><span class="users-role-pill" style="background: ${role.color};">${role.text}</span></td>
        <td data-label="Статус"><span class="users-status-pill" style="background: ${status.color};">${status.text}</span></td>
        <td data-label="Регистрация" style="color: var(--text-muted); font-size: 13px;">${date}</td>
        <td data-label="Действия" class="cell-actions"><div class="users-actions-cell">${actionsHtml}</div></td>
      `;
      tbodyEl.appendChild(tr);
    });

    tbodyEl.querySelectorAll('.profile-link').forEach(el => {
      el.addEventListener('click', () => window.spaRouter.navigateTo(`/profile/${el.dataset.id}`));
    });
    tbodyEl.querySelectorAll('.btn-assign-role').forEach(btn => {
      btn.addEventListener('click', () => this.showAssignRoleModal(btn.dataset.id, btn.dataset.name, btn.dataset.roleId));
    });
    tbodyEl.querySelectorAll('.btn-remove-blocked-role').forEach(btn => {
      btn.addEventListener('click', () => this.removeBlockedUserRole(btn.dataset.id, btn.dataset.name));
    });
    tbodyEl.querySelectorAll('.btn-change-password-user').forEach(btn => {
      btn.addEventListener('click', () => this.showChangePasswordModal(btn.dataset.id, btn.dataset.name, btn.dataset.username));
    });
    tbodyEl.querySelectorAll('.btn-rename-user').forEach(btn => {
      btn.addEventListener('click', () => this.showRenameModal(btn.dataset.id, btn.dataset.name, btn.dataset.username));
    });
    tbodyEl.querySelectorAll('.btn-mute-user').forEach(btn => {
      btn.addEventListener('click', () => this.showMuteUserModal(btn.dataset.id, btn.dataset.name));
    });
    tbodyEl.querySelectorAll('.btn-unmute-user').forEach(btn => {
      btn.addEventListener('click', () => this.unmuteUser(btn.dataset.id, btn.dataset.name));
    });
    tbodyEl.querySelectorAll('.btn-block-user').forEach(btn => {
      btn.addEventListener('click', () => this.showBlockUserModal(btn.dataset.id, btn.dataset.name));
    });
    tbodyEl.querySelectorAll('.btn-unblock-user').forEach(btn => {
      btn.addEventListener('click', () => this.unblockUser(btn.dataset.id, btn.dataset.name));
    });
    tbodyEl.querySelectorAll('.btn-grant-role-manager').forEach(btn => {
      btn.addEventListener('click', () => this.setRoleManager(btn.dataset.id, btn.dataset.name, true));
    });
    tbodyEl.querySelectorAll('.btn-revoke-role-manager').forEach(btn => {
      btn.addEventListener('click', () => this.setRoleManager(btn.dataset.id, btn.dataset.name, false));
    });
    tbodyEl.querySelectorAll('.btn-delete-user').forEach(btn => {
      btn.addEventListener('click', () => this.showDeleteUserModal(btn.dataset.id, btn.dataset.name));
    });
  } catch (error) {
    if (loadingEl) loadingEl.style.display = 'none';
    this.showUsersToast(error.message || 'Ошибка загрузки пользователей', 'error');
  }
};

SPARouter.prototype.renderArchivedUsersList = async function() {
  const countEl = document.getElementById('users-archive-count');
  const emptyEl = document.getElementById('users-archive-empty');
  const tableEl = document.getElementById('users-archive-table-wrap');
  const tbodyEl = document.getElementById('users-archive-tbody');
  if (!tbodyEl) return;

  try {
    const res = await fetch('/api/archived-users');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Не удалось загрузить архив');
    const users = data.users || [];
    if (countEl) countEl.textContent = users.length;
    tbodyEl.replaceChildren();
    if (emptyEl) emptyEl.style.display = users.length ? 'none' : 'block';
    if (tableEl) tableEl.style.display = users.length ? 'block' : 'none';

    users.forEach((user) => {
      const tr = document.createElement('tr');
      const displayName = this.escapeHtml(user.display_name || user.username);
      const username = this.escapeHtml(user.username);
      const roleName = this.escapeHtml(user.role_name || 'Без роли');
      const deletedAt = user.deleted_at ? new Date(user.deleted_at).toLocaleString('ru-RU') : '—';
      const transferCell = user.transfer_status === 'transferred'
        ? `Передано: ${this.escapeHtml(user.transferred_to || 'пользователь')}`
        : user.transfer_status === 'transferring'
          ? 'Передача выполняется…'
          : `<div class="users-archive-transfer"><input class="form-input" data-archive-recipient="${user.id}" aria-label="Логин получателя для ${displayName}" placeholder="Логин получателя"><button class="btn btn-primary btn-sm btn-archive-transfer" data-id="${user.id}">Передать</button></div>`;
      tr.innerHTML = `
        <td data-label="Имя" class="cell-primary">${displayName}</td>
        <td data-label="Логин" style="font-family: monospace;">${username}</td>
        <td data-label="Роль при удалении">${roleName}</td>
        <td data-label="Дата удаления">${this.escapeHtml(deletedAt)}</td>
        <td data-label="Передача данных">${transferCell}</td>
      `;
      tbodyEl.appendChild(tr);
    });

    tbodyEl.querySelectorAll('.btn-archive-transfer').forEach((button) => {
      button.addEventListener('click', () => {
        const input = tbodyEl.querySelector(`[data-archive-recipient="${button.dataset.id}"]`);
        this.transferArchivedUser(button.dataset.id, input && input.value);
      });
    });
  } catch (error) {
    this.showUsersToast(error.message || 'Ошибка загрузки архива', 'error');
  }
};

SPARouter.prototype.transferArchivedUser = async function(archiveId, recipientUsername) {
  const username = String(recipientUsername || '').trim();
  if (!username) {
    this.showUsersToast('Введите логин пользователя-получателя', 'error');
    return;
  }
  try {
    const res = await fetch(`/api/archived-users/${archiveId}/transfer-content`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Не удалось передать данные');
    this.showUsersToast(
      `Данные переданы пользователю «${data.recipient}»: статей — ${data.transferredArticles}, работ галереи — ${data.transferredWorks}`,
      'success'
    );
    await this.renderArchivedUsersList();
  } catch (error) {
    this.showUsersToast(error.message, 'error');
  }
};

SPARouter.prototype.showAssignRoleModal = function(userId, userName, currentRoleId) {
  const modal = document.getElementById('assign-role-modal');
  const titleEl = document.getElementById('assign-role-modal-title');
  const select = document.getElementById('assign-role-select');
  if (titleEl) titleEl.textContent = `Роль администратора — «${userName}»`;

  select.innerHTML = '<option value="">— Без роли (обычный пользователь) —</option>';
  (this.rolesCache || [])
    // Автомигрированные роли-заглушки ("Мигрированный ранг N", см.
    // migrateLegacyAdminLevels) не предлагаем при выборе — они не для
    // назначения новым людям, только чтобы не потерять прежний ранг тех,
    // кому он уже был выдан. Текущую роль пользователя всё равно
    // показываем, даже если это заглушка — иначе список выглядел бы так,
    // будто у него роли нет вовсе.
    .filter(role => !role.name.startsWith('Мигрированный ранг') || String(role.id) === String(currentRoleId))
    .forEach(role => {
      const opt = document.createElement('option');
      opt.value = role.id;
      opt.textContent = role.name;
      select.appendChild(opt);
    });
  select.value = currentRoleId || '';
  if (modal) modal.style.display = 'flex';

  document.getElementById('assign-role-confirm-btn').onclick = async () => {
    const btn = document.getElementById('assign-role-confirm-btn');
    const roleId = select.value || null;
    btn.disabled = true;
    btn.textContent = 'Сохранение...';
    try {
      const res = await fetch(`/api/users/${userId}/role`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roleId: roleId ? Number(roleId) : null })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка сохранения роли');
      modal.style.display = 'none';
      this.showUsersToast(roleId ? `«${userName}»: роль обновлена` : `«${userName}»: роль снята`, 'success');
      await this.renderUsersList();
    } catch (error) {
      this.showUsersToast(error.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Сохранить';
    }
  };

  document.getElementById('assign-role-cancel-btn').onclick = () => {
    modal.style.display = 'none';
  };
  document.getElementById('assign-role-close-btn').onclick = () => {
    modal.style.display = 'none';
  };
};

SPARouter.prototype.showChangePasswordModal = function(userId, userName, username) {
  const modal = document.getElementById('change-password-modal');
  const targetNameEl = document.getElementById('change-password-target-name');
  const newPassInput = document.getElementById('change-password-new-input');
  const confirmPassInput = document.getElementById('change-password-confirm-input');
  const confirmBtn = document.getElementById('change-password-confirm-btn');
  const cancelBtn = document.getElementById('change-password-cancel-btn');
  const closeBtn = document.getElementById('change-password-close-btn');

  if (targetNameEl) targetNameEl.textContent = `${userName} (@${username})`;
  if (newPassInput) newPassInput.value = '';
  if (confirmPassInput) confirmPassInput.value = '';
  if (modal) modal.style.display = 'flex';

  const closeModal = () => {
    if (modal) modal.style.display = 'none';
  };

  if (cancelBtn) cancelBtn.onclick = closeModal;
  if (closeBtn) closeBtn.onclick = closeModal;

  if (confirmBtn) {
    confirmBtn.onclick = async () => {
      const newPassword = (newPassInput?.value || '').trim();
      const confirmPassword = (confirmPassInput?.value || '').trim();
      if (!newPassword || newPassword.length < 6) {
        this.showUsersToast('Пароль должен быть не короче 6 символов', 'error');
        return;
      }
      if (newPassword !== confirmPassword) {
        this.showUsersToast('Пароли не совпадают', 'error');
        return;
      }

      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Сохранение...';
      try {
        const res = await fetch(`/api/users/${userId}/password`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + authManager.getToken()
          },
          body: JSON.stringify({ newPassword, confirmPassword })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Ошибка смены пароля');

        closeModal();
        this.showUsersToast(data.message || `Пароль пользователя ${userName} успешно изменён`, 'success');
      } catch (err) {
        this.showUsersToast(err.message || 'Ошибка смены пароля', 'error');
      } finally {
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Сохранить пароль';
      }
    };
  }
};

SPARouter.prototype.showRenameModal = function(userId, userName, username) {
  const modal = document.getElementById('rename-modal');
  const nameInput = document.getElementById('rename-display-name-input');
  const usernameInput = document.getElementById('rename-username-input');
  if (nameInput) nameInput.value = userName;
  if (usernameInput) usernameInput.value = username;
  if (modal) modal.style.display = 'flex';

  document.getElementById('rename-confirm-btn').onclick = async () => {
    const btn = document.getElementById('rename-confirm-btn');
    const display_name = nameInput.value.trim();
    const newUsername = usernameInput.value.trim();
    if (!display_name) {
      this.showUsersToast('Имя не может быть пустым', 'error');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Сохранение...';
    try {
      const res = await fetch(`/api/users/${userId}/rename`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name, username: newUsername })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка переименования');
      modal.style.display = 'none';
      this.showUsersToast('Пользователь переименован', 'success');
      await this.renderUsersList();
    } catch (error) {
      this.showUsersToast(error.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Сохранить';
    }
  };

  document.getElementById('rename-cancel-btn').onclick = () => {
    modal.style.display = 'none';
  };
  document.getElementById('rename-close-btn').onclick = () => {
    modal.style.display = 'none';
  };
};

SPARouter.prototype.showBlockUserModal = function(userId, userName) {
  const modal = document.getElementById('block-user-modal');
  const reasonInput = document.getElementById('block-user-reason');
  if (reasonInput) reasonInput.value = '';
  if (modal) modal.style.display = 'flex';

  document.getElementById('block-user-confirm-btn').onclick = async () => {
    const btn = document.getElementById('block-user-confirm-btn');
    const reason = reasonInput.value.trim();
    btn.disabled = true;
    btn.textContent = 'Обработка...';
    try {
      const res = await fetch(`/api/users/${userId}/block`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason || undefined })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка блокировки');
      modal.style.display = 'none';
      this.showUsersToast(`«${userName}» заблокирован`, 'success');
      await this.renderUsersList();
    } catch (error) {
      this.showUsersToast(error.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Заблокировать';
    }
  };

  document.getElementById('block-user-cancel-btn').onclick = () => {
    modal.style.display = 'none';
  };
  document.getElementById('block-user-close-btn').onclick = () => {
    modal.style.display = 'none';
  };
};

SPARouter.prototype.unblockUser = async function(userId, userName) {
  try {
    const res = await fetch(`/api/users/${userId}/unblock`, { method: 'PUT' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Ошибка разблокировки');
    this.showUsersToast(`«${userName}» разблокирован`, 'success');
    await this.renderUsersList();
  } catch (error) {
    this.showUsersToast(error.message, 'error');
  }
};

SPARouter.prototype.removeBlockedUserRole = async function(userId, userName) {
  try {
    const res = await fetch(`/api/users/${userId}/role`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roleId: null })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Не удалось снять роль');
    this.showUsersToast(`Роль пользователя «${userName}» снята`, 'success');
    await this.renderUsersList();
  } catch (error) {
    this.showUsersToast(error.message, 'error');
  }
};

SPARouter.prototype.showDeleteUserModal = function(userId, userName) {
  const modal = document.getElementById('delete-user-modal');
  const choice = document.getElementById('delete-user-choice');
  const success = document.getElementById('delete-user-success');
  const choiceActions = document.getElementById('delete-user-choice-actions');
  const successActions = document.getElementById('delete-user-success-actions');
  const transfer = document.getElementById('delete-user-transfer');
  const transferInput = document.getElementById('delete-user-transfer-login');
  const transferButton = document.getElementById('delete-user-transfer-btn');
  const confirmButton = document.getElementById('delete-user-confirm-btn');
  let archiveId = null;
  const finish = () => { modal.style.display = 'none'; };

  document.getElementById('delete-user-modal-title').textContent = `Удалить пользователя «${userName}»?`;
  document.getElementById('delete-user-result').textContent = '';
  document.querySelector('input[name="delete-user-mode"][value="keep"]').checked = true;
  choice.hidden = false;
  success.hidden = true;
  transfer.hidden = true;
  choiceActions.hidden = false;
  successActions.hidden = true;
  transferInput.value = '';
  transferInput.disabled = false;
  transferButton.disabled = false;
  transferButton.textContent = 'Передать данные';
  if (modal) modal.style.display = 'flex';

  confirmButton.onclick = async () => {
    const mode = document.querySelector('input[name="delete-user-mode"]:checked').value;
    confirmButton.disabled = true;
    confirmButton.textContent = 'Удаление...';
    try {
      const res = await fetch(`/api/users/${userId}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Не удалось удалить пользователя');
      archiveId = data.archiveId || null;

      choice.hidden = true;
      success.hidden = false;
      choiceActions.hidden = true;
      successActions.hidden = false;
      if (mode === 'keep') {
        document.getElementById('delete-user-result').textContent = `Аккаунт «${userName}» удалён. Его данные сохранены.`;
        transfer.hidden = false;
      } else {
        const details = data.cleanup || {};
        const summary = [
          `статей: ${details.deletedArticles || 0}`,
          `работ галереи: ${details.deletedGalleryWorks || 0}`,
          `сообщений: ${details.deletedMessages || 0}`,
          `карт: ${details.deletedMaps || 0}`,
          `наборов стикеров: ${details.deletedStickerPacks || 0}`
        ].join(', ');
        const warnings = Array.isArray(details.warnings) && details.warnings.length
          ? ` ${details.warnings.join(' ')}`
          : '';
        document.getElementById('delete-user-result').textContent = `Аккаунт и связанные данные удалены (${summary}).${warnings}`;
      }
      await this.renderUsersList();
    } catch (error) {
      this.showUsersToast(error.message, 'error');
    } finally {
      confirmButton.disabled = false;
      confirmButton.textContent = 'Удалить';
    }
  };

  transferButton.onclick = async () => {
    const recipientLogin = transferInput.value.trim();
    if (!recipientLogin) {
      this.showUsersToast('Введите логин пользователя-получателя', 'error');
      return;
    }
    transferButton.disabled = true;
    transferButton.textContent = 'Передача...';
    try {
      if (!archiveId) throw new Error('Архивная запись не найдена. Передайте данные из окна архива пользователей.');
      const res = await fetch(`/api/archived-users/${archiveId}/transfer-content`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: recipientLogin })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Не удалось передать данные');
      document.getElementById('delete-user-result').textContent =
        `Данные переданы пользователю «${data.recipient}»: статей — ${data.transferredArticles}, работ галереи — ${data.transferredWorks}.`;
      transferInput.disabled = true;
      transferButton.textContent = 'Передано';
      await this.renderUsersList();
      await this.renderArchivedUsersList();
    } catch (error) {
      this.showUsersToast(error.message, 'error');
      transferButton.disabled = false;
      transferButton.textContent = 'Передать данные';
    }
  };

  document.getElementById('delete-user-cancel-btn').onclick = finish;
  document.getElementById('delete-user-close-btn').onclick = finish;
  document.getElementById('delete-user-done-btn').onclick = finish;
};

SPARouter.prototype.showMuteUserModal = function(userId, userName) {
  const modal = document.getElementById('mute-user-modal');
  const minutesInput = document.getElementById('mute-user-minutes');
  const reasonInput = document.getElementById('mute-user-reason');
  if (minutesInput) minutesInput.value = 60;
  if (reasonInput) reasonInput.value = '';
  if (modal) modal.style.display = 'flex';

  document.getElementById('mute-user-confirm-btn').onclick = async () => {
    const btn = document.getElementById('mute-user-confirm-btn');
    const minutes = Number(minutesInput.value);
    const reason = reasonInput.value.trim();
    if (!Number.isFinite(minutes) || minutes <= 0) {
      this.showUsersToast('Длительность должна быть положительным числом минут', 'error');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Обработка...';
    try {
      const res = await fetch(`/api/users/${userId}/mute`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minutes, reason: reason || undefined })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка мута');
      modal.style.display = 'none';
      this.showUsersToast(`«${userName}» замучен на ${minutes} мин.`, 'success');
      await this.renderUsersList();
    } catch (error) {
      this.showUsersToast(error.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Замутить';
    }
  };

  document.getElementById('mute-user-cancel-btn').onclick = () => {
    modal.style.display = 'none';
  };
  document.getElementById('mute-user-close-btn').onclick = () => {
    modal.style.display = 'none';
  };
};

SPARouter.prototype.unmuteUser = async function(userId, userName) {
  try {
    const res = await fetch(`/api/users/${userId}/unmute`, { method: 'PUT' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Ошибка снятия мута');
    this.showUsersToast(`Мут «${userName}» снят`, 'success');
    await this.renderUsersList();
  } catch (error) {
    this.showUsersToast(error.message, 'error');
  }
};

SPARouter.prototype.setRoleManager = async function(userId, userName, enabled) {
  if (enabled) {
    const ok = await window.showConfirm(`Сделать «${userName}» доверенным администратором? Он сможет редактировать каталог ролей (создавать/переименовывать роли, включать/выключать им права). Этот статус уникален — если он уже был у кого-то другого, тот его потеряет.`, { title: 'Назначить администратором?', confirmLabel: 'Назначить', danger: false });
    if (!ok) return;
  }
  try {
    const res = await fetch(`/api/users/${userId}/role-manager`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Ошибка изменения статуса');
    this.showUsersToast(enabled ? `«${userName}» теперь доверенный администратор` : `«${userName}»: статус доверенного администратора снят`, 'success');
    await this.renderUsersList();
  } catch (error) {
    this.showUsersToast(error.message, 'error');
  }
};

// ========================================
// РОЛИ АДМИНОВ — каталог (admin_roles). Видно и редактируемо только
// владельцу и "доверенному админу" (is_role_manager) — см. checkRoleManager.
// ========================================

SPARouter.prototype.renderRolesPanel = async function() {
  const listEl = document.getElementById('roles-list');
  if (!listEl) return;
  listEl.innerHTML = '';

  (this.rolesCache || []).forEach(role => {
    const card = document.createElement('div');
    card.className = 'users-role-card';

    const enabledPerms = Object.entries(role.permissions || {}).filter(([, v]) => v).map(([k]) => PERMISSION_LABELS[k] || k);

    card.innerHTML = `
      <div>
        <div class="users-role-card-name">${this.escapeHtml(role.name)}</div>
        <div class="users-role-card-perms">${enabledPerms.length ? enabledPerms.join(', ') : 'Без дополнительных прав'}</div>
      </div>
      <div class="users-role-card-actions">
        <button class="btn btn-secondary btn-sm btn-edit-role" data-id="${role.id}">Изменить</button>
        <button class="btn btn-danger btn-sm btn-delete-role" data-id="${role.id}" data-name="${this.escapeHtml(role.name)}">Удалить</button>
      </div>
    `;
    listEl.appendChild(card);
  });

  listEl.querySelectorAll('.btn-edit-role').forEach(btn => {
    btn.addEventListener('click', () => {
      const role = (this.rolesCache || []).find(r => String(r.id) === btn.dataset.id);
      if (role) this.showRoleEditorModal(role);
    });
  });
  listEl.querySelectorAll('.btn-delete-role').forEach(btn => {
    btn.addEventListener('click', () => this.deleteRole(btn.dataset.id, btn.dataset.name));
  });
};

SPARouter.prototype.showRoleEditorModal = function(role) {
  const modal = document.getElementById('role-editor-modal');
  const titleEl = document.getElementById('role-editor-title');
  const nameInput = document.getElementById('role-editor-name');
  const levelInput = document.getElementById('role-editor-level');
  const permsContainer = document.getElementById('role-editor-permissions');

  titleEl.textContent = role ? `Роль: ${role.name}` : 'Новая роль';
  nameInput.value = role ? role.name : '';
  levelInput.value = role ? role.level : 10;

  permsContainer.innerHTML = '';
  Object.entries(PERMISSION_LABELS).forEach(([key, label]) => {
    const id = `role-perm-${key}`;
    const checked = role && role.permissions && role.permissions[key];
    const row = document.createElement('label');
    row.innerHTML = `<input type="checkbox" id="${id}" data-perm-key="${key}" ${checked ? 'checked' : ''}> ${label}`;
    permsContainer.appendChild(row);
  });

  if (modal) modal.style.display = 'flex';

  document.getElementById('role-editor-confirm-btn').onclick = async () => {
    const btn = document.getElementById('role-editor-confirm-btn');
    const name = nameInput.value.trim();
    const level = Number(levelInput.value);
    if (!name) { this.showUsersToast('Название роли обязательно', 'error'); return; }
    if (!Number.isInteger(level) || level < 0) { this.showUsersToast('Уровень должен быть целым числом ≥ 0', 'error'); return; }

    const permissions = {};
    permsContainer.querySelectorAll('input[type="checkbox"]').forEach(cb => {
      permissions[cb.dataset.permKey] = cb.checked;
    });

    btn.disabled = true;
    btn.textContent = 'Сохранение...';
    try {
      const url = role ? `/api/admin-roles/${role.id}` : '/api/admin-roles';
      const res = await fetch(url, {
        method: role ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, level, permissions })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка сохранения роли');
      modal.style.display = 'none';
      this.showUsersToast(role ? 'Роль обновлена' : 'Роль создана', 'success');
      await this.loadRolesCache();
      await this.renderRolesPanel();
      await this.renderUsersList();
    } catch (error) {
      this.showUsersToast(error.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Сохранить';
    }
  };

  document.getElementById('role-editor-cancel-btn').onclick = () => {
    modal.style.display = 'none';
  };
  document.getElementById('role-editor-close-btn').onclick = () => {
    modal.style.display = 'none';
  };
};

SPARouter.prototype.deleteRole = async function(roleId, roleName) {
  const ok = await window.showConfirm(`Удалить роль «${roleName}»? Действие необратимо. Роль нельзя удалить, пока она кому-то назначена.`, { title: 'Удалить роль?', confirmLabel: 'Удалить', danger: true });
  if (!ok) return;
  try {
    const res = await fetch(`/api/admin-roles/${roleId}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Ошибка удаления роли');
    this.showUsersToast(`Роль «${roleName}» удалена`, 'success');
    await this.loadRolesCache();
    await this.renderRolesPanel();
  } catch (error) {
    this.showUsersToast(error.message, 'error');
  }
};

SPARouter.prototype.showUsersToast = function(message, type = 'success') {
  const container = document.getElementById('users-toast-container');
  if (!container) return;

  // Общий компонент тоста (.toast/.toast-success/.toast-error) — см. "TOAST
  // COMPONENT" в global-styles.css. Раньше цвет собирался через
  // style.cssText с зашитым hex (#28a745/#dc3545).
  const toast = document.createElement('div');
  toast.className = `toast toast-${type === 'error' ? 'error' : 'success'}`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.3s';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
};

// ========================================
// ПРОФИЛЬ ПОЛЬЗОВАТЕЛЯ (/profile/:id) — свой (из шапки, "Мой профиль") или
// чужой (клик по имени в списке пользователей / по автору статьи).
// this.profileUserId выставляется в resolveRouteKey() из URL; без него —
// профиль текущего пользователя.
// ========================================

SPARouter.prototype.loadProfile = async function() {
  this.showLoader();

  try {
    const html = await this.loadTemplate('/views/profile.html');
    const appContent = document.getElementById('app-content');
    if (appContent) appContent.innerHTML = html;

    const me = authManager.getUser() || {};
    const targetId = this.profileUserId || me.id;

    document.querySelectorAll('.profile-media-tab').forEach((btn) => {
      btn.addEventListener('click', () => this.switchProfileMediaTab(btn.dataset.tab));
    });

    await this.renderProfile(targetId);
  } catch (error) {
    console.error('Error loading profile:', error);
    showMessage('Ошибка при загрузке профиля', 'error');
  } finally {
    this.hideLoader();
  }
};

SPARouter.prototype.switchProfileMediaTab = function(tab) {
  document.querySelectorAll('.profile-media-tab').forEach((btn) => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('active', active);
    btn.style.color = active ? 'var(--text-normal, #dcddde)' : 'var(--text-muted, #b9bbbe)';
    btn.style.borderBottomColor = active ? '#5865f2' : 'transparent';
  });
  document.querySelectorAll('.profile-media-panel').forEach((panel) => {
    panel.style.display = panel.id === `profile-media-${tab}` ? '' : 'none';
  });
};

SPARouter.prototype.renderProfile = async function(targetId) {
  const loadingEl = document.getElementById('profile-loading');
  const errorEl = document.getElementById('profile-error');
  const contentEl = document.getElementById('profile-content');

  try {
    const res = await fetch(`/api/users/${targetId}/profile`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'Профиль не найден');
    }
    const { profile } = await res.json();

    loadingEl.style.display = 'none';
    contentEl.style.display = 'block';

    const displayName = profile.display_name || profile.username || '?';
    const avatarEl = document.getElementById('profile-avatar');
    window.applyAvatarTo(avatarEl, { name: displayName, avatar: profile.avatar });
    if (avatarEl) {
      if (profile.avatar) {
        avatarEl.style.cursor = 'pointer';
        avatarEl.title = 'Нажмите для полноэкранного просмотра';
        avatarEl.onclick = () => { if (window.imageLightbox) window.imageLightbox.open([profile.avatar], 0); };
      } else {
        avatarEl.style.cursor = '';
        avatarEl.title = '';
        avatarEl.onclick = null;
      }
    }
    document.getElementById('profile-display-name').textContent = displayName;

    // Логин приходит только самому пользователю и админам (см.
    // auth.getUserProfile) — у остальных блок просто не показывается.
    const loginEl = document.getElementById('profile-username');
    if (profile.username) {
      loginEl.textContent = `Логин: ${profile.username}`;
      loginEl.style.display = '';
    } else {
      loginEl.style.display = 'none';
    }

    const role = this.roleLabelForUser(profile);
    const roleBadge = document.getElementById('profile-role-badge');
    roleBadge.textContent = role.text;
    roleBadge.style.color = role.color;
    roleBadge.style.background = 'rgba(255,255,255,0.08)';

    // Статус (approved/pending/...) — деталь для админов, самому пользователю
    // и так очевидно, что он вошёл в систему.
    if (profile.can_edit_note) {
      const status = this.statusLabelForUser(profile);
      const statusBadge = document.getElementById('profile-status-badge');
      statusBadge.style.display = 'inline-block';
      statusBadge.textContent = status.text;
      statusBadge.style.color = status.color;
      statusBadge.style.background = 'rgba(255,255,255,0.08)';
    }

    document.getElementById('profile-created-at').textContent = profile.created_at
      ? `На платформе с ${new Date(profile.created_at).toLocaleDateString('ru-RU')}`
      : '';

    // Сервера
    const serversEl = document.getElementById('profile-servers');
    const serversEmptyEl = document.getElementById('profile-servers-empty');
    serversEl.innerHTML = '';
    if ((profile.servers || []).length === 0) {
      serversEmptyEl.style.display = 'block';
    } else {
      serversEmptyEl.style.display = 'none';
      profile.servers.forEach((server) => {
        const row = document.createElement('div');
        row.style.cssText = 'padding: 10px 14px; background: var(--background-secondary, #2f3136); border: 1px solid var(--background-accent, #4f545c); border-radius: 6px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;';
        const roles = server.roles.length ? server.roles.map((r) => this.escapeHtml(r)).join(', ') : 'без роли';
        row.innerHTML = `
          <span style="color: var(--text-normal, #dcddde); font-weight: 500;">${this.escapeHtml(server.name)}</span>
          <span style="color: var(--text-muted, #b9bbbe); font-size: 12px;">${roles}</span>
        `;
        serversEl.appendChild(row);
      });
    }

    this.setupProfileAvatar(profile);
    this.setupProfileName(profile);
    this.setupProfileBio(targetId, profile);
    this.setupProfileNote(targetId, profile);
    await this.renderProfileArticles(targetId);
    await this.renderProfileArts(targetId);
    await this.renderProfileStickers(targetId);

    const me = authManager.getUser() || {};
    this.setupProfileBookmarks(String(targetId) === String(me.id));
    this.setupProfilePassword(String(targetId) === String(me.id));
  } catch (error) {
    loadingEl.style.display = 'none';
    errorEl.style.display = 'block';
    document.getElementById('profile-error-text').textContent = error.message || '';
  }
};

// Аватарка своего профиля: загрузка/удаление (файл на сервере —
// uploads/avatar/<id>.<ext>). Кнопки только у себя (can_edit_name — тот же
// признак "это мой профиль").
SPARouter.prototype.setupProfileAvatar = function(profile) {
  const actions = document.getElementById('profile-avatar-actions');
  const uploadBtn = document.getElementById('profile-avatar-upload-btn');
  const removeBtn = document.getElementById('profile-avatar-remove-btn');
  const input = document.getElementById('profile-avatar-input');
  const avatarEl = document.getElementById('profile-avatar');
  if (!actions || !uploadBtn || !removeBtn || !input) return;

  actions.hidden = !profile.can_edit_name;
  if (!profile.can_edit_name) return;

  const apply = (avatar) => {
    profile.avatar = avatar || null;
    window.applyAvatarTo(avatarEl, { name: profile.display_name, avatar: profile.avatar });
    if (avatarEl) {
      if (profile.avatar) {
        avatarEl.style.cursor = 'pointer';
        avatarEl.title = 'Нажмите для полноэкранного просмотра';
        avatarEl.onclick = () => { if (window.imageLightbox) window.imageLightbox.open([profile.avatar], 0); };
      } else {
        avatarEl.style.cursor = '';
        avatarEl.title = '';
        avatarEl.onclick = null;
      }
    }
    removeBtn.hidden = !profile.avatar;
    // Шапка берёт аватарку из закэшированного пользователя — обновляем.
    const me = authManager.getUser();
    if (me) authManager.setUser({ ...me, avatar: profile.avatar });
    if (typeof window.updateUserInfo === 'function') window.updateUserInfo();
  };
  removeBtn.hidden = !profile.avatar;

  uploadBtn.onclick = () => input.click();
  input.onchange = async () => {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    uploadBtn.disabled = true;
    try {
      const result = await apiClient.uploadAvatar(file);
      if (!result.success) throw new Error(result.error || 'Не удалось загрузить аватарку');
      apply(result.data.avatar);
      showMessage('Аватарка обновлена', 'success');
    } catch (error) {
      showMessage(error.message, 'error');
    } finally {
      uploadBtn.disabled = false;
    }
  };
  removeBtn.onclick = async () => {
    const ok = await window.showConfirm('Убрать аватарку?', { title: 'Убрать аватарку?', confirmLabel: 'Убрать', danger: true });
    if (!ok) return;
    const result = await apiClient.deleteAvatar();
    if (!result.success) {
      showMessage(result.data?.error || result.error || 'Не удалось убрать аватарку', 'error');
      return;
    }
    apply(null);
    showMessage('Аватарка убрана', 'success');
  };
};

// Смена своего имени (никнейма) в личном профиле. Логин не меняется — вход
// продолжает работать по нему; на сервере смена идёт через PUT /api/profile.
SPARouter.prototype.setupProfileName = function(profile) {
  const editBtn = document.getElementById('profile-name-edit-btn');
  const editBlock = document.getElementById('profile-name-edit');
  const nameEl = document.getElementById('profile-display-name');
  const input = document.getElementById('profile-name-input');
  if (!editBtn || !editBlock || !input) return;

  editBtn.style.display = 'none';
  editBlock.style.display = 'none';
  if (!profile.can_edit_name) return;
  editBtn.style.display = 'inline-block';

  const startEdit = () => {
    input.value = profile.display_name || '';
    editBtn.style.display = 'none';
    editBlock.style.display = 'flex';
    input.focus();
    input.select();
  };
  const stopEdit = () => {
    editBlock.style.display = 'none';
    editBtn.style.display = 'inline-block';
  };
  const save = async () => {
    const name = input.value.trim();
    if (!name) {
      showMessage('Имя не может быть пустым', 'error');
      return;
    }
    try {
      const res = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: name })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Не удалось сохранить имя');

      profile.display_name = data.display_name;
      nameEl.textContent = data.display_name;
      window.applyAvatarTo(document.getElementById('profile-avatar'), { name: data.display_name, avatar: profile.avatar });

      // Имя закэшировано в браузере (шапка/аватар) — обновляем и там.
      const me = authManager.getUser();
      if (me) authManager.setUser({ ...me, display_name: data.display_name });
      if (typeof window.updateUserInfo === 'function') window.updateUserInfo();

      stopEdit();
      showMessage('Имя обновлено', 'success');
    } catch (error) {
      showMessage(error.message, 'error');
    }
  };

  editBtn.onclick = startEdit;
  document.getElementById('profile-name-cancel-btn').onclick = stopEdit;
  document.getElementById('profile-name-save-btn').onclick = save;
  input.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); save(); }
    if (e.key === 'Escape') stopEdit();
  };
};

SPARouter.prototype.setupProfileBio = function(targetId, profile) {
  const textEl = document.getElementById('profile-bio-text');
  const editBtn = document.getElementById('profile-bio-edit-btn');
  const editBlock = document.getElementById('profile-bio-edit');
  const input = document.getElementById('profile-bio-input');

  textEl.textContent = profile.bio || (profile.can_edit_bio ? 'Вы ещё ничего не написали о себе' : 'Пользователь ничего не написал о себе');

  if (!profile.can_edit_bio) return;
  editBtn.style.display = 'inline-block';

  const startEdit = () => {
    input.value = profile.bio || '';
    textEl.style.display = 'none';
    editBtn.style.display = 'none';
    editBlock.style.display = 'block';
    input.focus();
  };
  const stopEdit = () => {
    textEl.style.display = 'block';
    editBtn.style.display = 'inline-block';
    editBlock.style.display = 'none';
  };

  editBtn.onclick = startEdit;
  document.getElementById('profile-bio-cancel-btn').onclick = stopEdit;
  document.getElementById('profile-bio-save-btn').onclick = async () => {
    try {
      const res = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bio: input.value })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Не удалось сохранить');
      profile.bio = data.bio;
      textEl.textContent = data.bio || 'Вы ещё ничего не написали о себе';
      stopEdit();
      showMessage('Профиль обновлён', 'success');
    } catch (error) {
      showMessage(error.message, 'error');
    }
  };
};

SPARouter.prototype.setupProfileNote = function(targetId, profile) {
  const block = document.getElementById('profile-note-block');
  if (!profile.can_edit_note) return;
  block.style.display = 'block';

  const textEl = document.getElementById('profile-note-text');
  const editBtn = document.getElementById('profile-note-edit-btn');
  const editBlock = document.getElementById('profile-note-edit');
  const input = document.getElementById('profile-note-input');

  textEl.textContent = profile.admin_note || 'Заметок пока нет';

  const startEdit = () => {
    input.value = profile.admin_note || '';
    textEl.style.display = 'none';
    editBtn.style.display = 'none';
    editBlock.style.display = 'block';
    input.focus();
  };
  const stopEdit = () => {
    textEl.style.display = 'block';
    editBtn.style.display = 'inline-block';
    editBlock.style.display = 'none';
  };

  editBtn.onclick = startEdit;
  document.getElementById('profile-note-cancel-btn').onclick = stopEdit;
  document.getElementById('profile-note-save-btn').onclick = async () => {
    try {
      const res = await fetch(`/api/users/${targetId}/note`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: input.value })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Не удалось сохранить');
      profile.admin_note = data.admin_note;
      textEl.textContent = data.admin_note || 'Заметок пока нет';
      stopEdit();
      showMessage('Заметка сохранена', 'success');
    } catch (error) {
      showMessage(error.message, 'error');
    }
  };
};

// Арты пользователя — его работы в Галерее (GET /api/gallery/works?author=,
// сервер сам отбрасывает работы, закрытые от смотрящего по ролям). Карточки —
// те же, что на /gallery (window.galleryCardHtml), клик — просмотр работы.
// На своём профиле — кнопка «Выложить работу»; подгрузка по PROFILE_ARTS_PAGE.
const PROFILE_ARTS_PAGE = 24;
SPARouter.prototype.renderProfileArts = async function(targetId) {
  const loadingEl = document.getElementById('profile-arts-loading');
  const emptyEl = document.getElementById('profile-arts-empty');
  const gridEl = document.getElementById('profile-arts-grid');
  const moreBtn = document.getElementById('profile-arts-more');
  const countEl = document.getElementById('profile-arts-count');
  if (!gridEl) return;

  const me = authManager.getUser() || {};
  const isSelf = String(targetId) === String(me.id);
  document.getElementById('profile-arts-toolbar').style.display = isSelf ? 'flex' : 'none';
  document.getElementById('profile-arts-empty-text').textContent = isSelf
    ? 'Вы ещё не выкладывали работ в галерею'
    : 'Пока нет ни одной работы в галерее';

  let offset = 0;
  let total = 0;
  const loadPage = async () => {
    moreBtn.disabled = true;
    try {
      const res = await apiClient.getGalleryWorks({ author: targetId, sort: 'newest' }, PROFILE_ARTS_PAGE, offset);
      if (!res.success) throw new Error(res.data?.error || res.error || 'Не удалось загрузить арты');
      const items = res.data.data || [];
      total = res.data.total || 0;
      offset += items.length;
      gridEl.insertAdjacentHTML('beforeend', items.map((w) => window.galleryCardHtml(w)).join(''));
      loadingEl.style.display = 'none';
      emptyEl.style.display = total ? 'none' : 'block';
      countEl.textContent = total ? `(${total})` : '';
      moreBtn.style.display = offset < total ? '' : 'none';
    } catch (error) {
      loadingEl.style.display = 'none';
      showMessage(error.message, 'error');
    } finally {
      moreBtn.disabled = false;
    }
  };

  const reload = () => {
    offset = 0;
    gridEl.innerHTML = '';
    return loadPage();
  };

  gridEl.addEventListener('click', (e) => {
    const card = e.target.closest('[data-work-id]');
    if (card) window.galleryViewer?.openWork(card.dataset.workId);
  });
  gridEl.addEventListener('keydown', (e) => {
    const card = e.target.closest('[data-work-id]');
    if (card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); window.galleryViewer?.openWork(card.dataset.workId); }
  });
  moreBtn.addEventListener('click', loadPage);
  document.getElementById('profile-arts-upload')?.addEventListener('click', async () => {
    const saved = await window.galleryEditor?.open(null);
    if (!saved) return;
    await reload();
    window.galleryViewer?.openWork(saved.id);
  });

  await loadPage();
};

// Статьи пользователя (авторство/соавторство уже есть в articles-store).
// "Наборы стикеров" — см. renderProfileStickers ниже.
SPARouter.prototype.renderProfileArticles = async function(targetId) {
  const loadingEl = document.getElementById('profile-articles-loading');
  const emptyEl = document.getElementById('profile-articles-empty');
  const listEl = document.getElementById('profile-articles-list');

  try {
    const res = await fetch(`/api/articles?author=${encodeURIComponent(targetId)}`);
    if (!res.ok) throw new Error('Не удалось загрузить статьи');
    const articles = await res.json();

    loadingEl.style.display = 'none';

    if (!articles.length) {
      emptyEl.style.display = 'block';
      return;
    }

    articles.sort((a, b) => new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at));

    listEl.innerHTML = '';
    articles.forEach((article) => {
      const row = document.createElement('div');
      row.style.cssText = 'padding: 12px 14px; background: var(--background-secondary, #2f3136); border: 1px solid var(--background-accent, #4f545c); border-radius: 6px; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;';
      const date = article.created_at ? new Date(article.created_at).toLocaleDateString('ru-RU') : '';
      const isCoAuthor = String(article.author?.id) !== String(targetId);
      row.innerHTML = `
        <div style="min-width: 0;">
          <div style="color: var(--text-normal, #dcddde); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${this.escapeHtml(article.title || article.id)}${isCoAuthor ? ' <span style="color: var(--text-muted, #b9bbbe); font-weight: 400; font-size: 12px;">(соавтор)</span>' : ''}</div>
          <div style="color: var(--text-muted, #b9bbbe); font-size: 12px;">${this.escapeHtml(article.server || 'без сервера')}${date ? ' · ' + date : ''}</div>
        </div>
      `;
      row.addEventListener('mouseenter', () => { row.style.background = 'rgba(255,255,255,0.03)'; });
      row.addEventListener('mouseleave', () => { row.style.background = 'var(--background-secondary, #2f3136)'; });
      row.addEventListener('click', () => { window.spaRouter.editArticle(article.id); });
      listEl.appendChild(row);
    });
  } catch (error) {
    loadingEl.style.display = 'none';
    showMessage(error.message || 'Ошибка загрузки статей профиля', 'error');
  }
};

// Наборы стикеров пользователя (см. src/routes/stickers.routes.js) — себе
// видны все статусы (включая "на модерации"/"отклонён", чтобы понимать, что
// происходит с заявкой), в чужом профиле — только одобренные (публичная
// витрина не должна светить чужие черновики). Клик по карточке открывает
// набор целиком в общей модалке просмотра — там же можно добавить набор
// себе или убрать (см. public/sticker-pack-view.js).
SPARouter.prototype.renderProfileStickers = async function(targetId) {
  const loadingEl = document.getElementById('profile-stickers-loading');
  const emptyEl = document.getElementById('profile-stickers-empty');
  const emptyHintEl = document.getElementById('profile-stickers-empty-hint');
  const gridEl = document.getElementById('profile-stickers-grid');
  if (!loadingEl || !gridEl) return;

  const me = authManager.getUser() || {};
  const isSelf = String(targetId) === String(me.id);
  const statusLabels = { draft: 'Черновик', pending: 'На модерации', approved: 'Подтверждён', rejected: 'Отклонён' };

  try {
    const result = await window.apiClient.getStickerPacksByUser(targetId);
    const packs = result.success ? (result.data || []) : [];

    loadingEl.style.display = 'none';

    // "Добавленные наборы" (чужого авторства, чтобы не дублировать "созданные
    // вами" выше) — только на своём профиле, с быстрым "Убрать" на карточке
    // (задача "нет возможности убрать набор" — см. renderProfileAddedStickers).
    if (isSelf) await this.renderProfileAddedStickers(targetId);

    if (!packs.length) {
      emptyEl.style.display = 'block';
      if (emptyHintEl) {
        emptyHintEl.textContent = isSelf
          ? 'Создать свой набор или добавить чужой можно во вкладке «Стикеры»'
          : 'Пользователь пока не создал и не подтвердил ни одного набора';
      }
      return;
    }

    gridEl.style.display = 'grid';
    gridEl.innerHTML = '';
    packs.forEach((pack) => {
      const preview = (pack.stickers || []).slice(0, 3);
      const count = pack.stickersCount ?? preview.length;
      const card = document.createElement('div');
      card.style.cssText = 'padding: 12px 14px; background: var(--background-secondary, #2f3136); border: 1px solid var(--background-accent, #4f545c); border-radius: 6px; cursor: pointer; display: flex; flex-direction: column; gap: 8px;';
      card.innerHTML = `
        <div style="display: flex; gap: 6px; height: 40px; align-items: center;">
          ${preview.length
            ? preview.map((s) => `<img src="${this.escapeHtml(s.fileUrl)}" alt="" style="width: 36px; height: 36px; object-fit: contain; background: var(--background-tertiary, #36393f); border-radius: 6px;">`).join('')
            : `<span style="color: var(--text-muted, #b9bbbe); font-size: 12px; font-style: italic;">Пусто</span>`}
        </div>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
          <span style="color: var(--text-normal, #dcddde); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${this.escapeHtml(pack.title)}</span>
          ${isSelf && pack.status !== 'approved'
            ? `<span style="flex-shrink: 0; padding: 2px 8px; border-radius: 10px; font-size: 11px; font-weight: 600; color: ${pack.status === 'rejected' ? 'var(--red)' : pack.status === 'draft' ? 'var(--text-muted)' : 'var(--yellow)'}; background: rgba(255,255,255,0.06);">${statusLabels[pack.status] || pack.status}</span>`
            : ''}
        </div>
        <div style="color: var(--text-muted, #b9bbbe); font-size: 12px;">${count} шт.${pack.isCoAuthor ? ' · соавтор' : ''}</div>
      `;
      card.addEventListener('mouseenter', () => { card.style.background = 'rgba(255,255,255,0.03)'; });
      card.addEventListener('mouseleave', () => { card.style.background = 'var(--background-secondary, #2f3136)'; });
      card.addEventListener('click', () => { window.stickerPackView?.open(pack.id); });
      gridEl.appendChild(card);
    });
  } catch (error) {
    loadingEl.style.display = 'none';
    showMessage(error.message || 'Ошибка загрузки наборов стикеров', 'error');
  }
};

// Наборы, добавленные пользователем себе (см. GET /api/stickers/subscribed),
// ЗА ВЫЧЕТОМ собственных (те уже показаны в основной сетке выше — автор
// автоматически подписан на свой же набор, см. createPack в
// stickers-store.js). У каждой карточки — крестик "Убрать" прямо тут, без
// похода в модалку просмотра набора (там переключатель тоже есть, но раньше
// сюда попасть было нельзя — эти наборы вообще не отображались в профиле).
SPARouter.prototype.renderProfileAddedStickers = async function(targetId) {
  const sectionEl = document.getElementById('profile-stickers-added-section');
  const emptyEl = document.getElementById('profile-stickers-added-empty');
  const gridEl = document.getElementById('profile-stickers-added-grid');
  if (!sectionEl || !gridEl) return;

  sectionEl.style.display = 'block';
  try {
    const result = await window.apiClient.getSubscribedStickerPacks();
    const packs = (result.success ? (result.data || []) : []).filter((p) => String(p.authorId) !== String(targetId));

    if (!packs.length) {
      emptyEl.style.display = 'block';
      gridEl.style.display = 'none';
      gridEl.innerHTML = '';
      return;
    }

    emptyEl.style.display = 'none';
    gridEl.style.display = 'grid';
    gridEl.innerHTML = '';
    packs.forEach((pack) => {
      const preview = (pack.stickers || []).slice(0, 3);
      const card = document.createElement('div');
      card.style.cssText = 'position: relative; padding: 12px 14px; background: var(--background-secondary, #2f3136); border: 1px solid var(--background-accent, #4f545c); border-radius: 6px; cursor: pointer; display: flex; flex-direction: column; gap: 8px;';
      card.innerHTML = `
        <button type="button" title="Убрать набор" style="position: absolute; top: -6px; right: -6px; width: 20px; height: 20px; border-radius: 50%; background: var(--red); color: #fff; border: none; font-size: 12px; line-height: 20px; cursor: pointer;">&times;</button>
        <div style="display: flex; gap: 6px; height: 40px; align-items: center;">
          ${preview.length
            ? preview.map((s) => `<img src="${this.escapeHtml(s.fileUrl)}" alt="" style="width: 36px; height: 36px; object-fit: contain; background: var(--background-tertiary, #36393f); border-radius: 6px;">`).join('')
            : `<span style="color: var(--text-muted, #b9bbbe); font-size: 12px; font-style: italic;">Пусто</span>`}
        </div>
        <span style="color: var(--text-normal, #dcddde); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${this.escapeHtml(pack.title)}</span>
        <div style="color: var(--text-muted, #b9bbbe); font-size: 12px;">от ${this.escapeHtml(pack.authorName)} · ${pack.stickers.length} шт.</div>
      `;
      card.addEventListener('mouseenter', () => { card.style.background = 'rgba(255,255,255,0.03)'; });
      card.addEventListener('mouseleave', () => { card.style.background = 'var(--background-secondary, #2f3136)'; });
      card.querySelector('button').addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await window.apiClient.unsubscribeStickerPack(pack.id);
          await this.renderProfileAddedStickers(targetId);
        } catch (err) {
          showMessage('Не удалось убрать набор', 'error');
        }
      });
      card.addEventListener('click', () => { window.stickerPackView?.open(pack.id); });
      gridEl.appendChild(card);
    });
  } catch (error) {
    showMessage(error.message || 'Ошибка загрузки добавленных наборов', 'error');
  }
};

// Закладки Antropedia (см. public/antropedia.js) — личные, поэтому вкладка
// видна только на СВОЁМ профиле (isSelf), не в чужом просмотре.
SPARouter.prototype.setupProfileBookmarks = function(isSelf) {
  const tabBtn = document.getElementById('profile-bookmarks-tab-btn');
  if (!isSelf) {
    if (tabBtn) tabBtn.style.display = 'none';
    return;
  }
  if (tabBtn) tabBtn.style.display = '';
  this.renderProfileBookmarks();
};

// Список закладок текущего пользователя по ВСЕМ статьям, сгруппированный
// по статье — клик открывает статью в Antropedia и скроллит к блоку
// закладки (см. antropediaManager.openArticleView/scrollToBlock).
SPARouter.prototype.setupProfilePassword = function(isSelf) {
  const section = document.getElementById('profile-password-section');
  if (!section) return;
  if (!isSelf) {
    section.style.display = 'none';
    return;
  }
  section.style.display = 'block';

  const form = document.getElementById('profile-password-form');
  const oldInput = document.getElementById('profile-old-password');
  const newInput = document.getElementById('profile-new-password');
  const confirmInput = document.getElementById('profile-confirm-password');
  const submitBtn = document.getElementById('profile-password-submit-btn');

  if (!form || form._hasPasswordHandler) return;
  form._hasPasswordHandler = true;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const oldPassword = (oldInput?.value || '').trim();
    const newPassword = (newInput?.value || '').trim();
    const confirmPassword = (confirmInput?.value || '').trim();

    if (!oldPassword) {
      this.showProfilePasswordMsg('Введите текущий пароль', 'error');
      return;
    }
    if (newPassword.length < 6) {
      this.showProfilePasswordMsg('Новый пароль должен быть не короче 6 символов', 'error');
      return;
    }
    if (newPassword !== confirmPassword) {
      this.showProfilePasswordMsg('Новые пароли не совпадают', 'error');
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Обновление...';
    }

    try {
      const res = await fetch('/api/profile/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + authManager.getToken()
        },
        body: JSON.stringify({ oldPassword, newPassword, confirmPassword })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка смены пароля');

      if (oldInput) oldInput.value = '';
      if (newInput) newInput.value = '';
      if (confirmInput) confirmInput.value = '';
      this.showProfilePasswordMsg('Пароль успешно обновлён', 'success');
      showMessage('Пароль успешно обновлён', 'success');
    } catch (err) {
      this.showProfilePasswordMsg(err.message, 'error');
      showMessage(err.message, 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Обновить пароль';
      }
    }
  });
};

SPARouter.prototype.showProfilePasswordMsg = function(text, type) {
  const el = document.getElementById('profile-password-msg');
  if (!el) return;
  el.style.display = 'block';
  el.style.color = type === 'success' ? 'var(--green, #57f287)' : 'var(--red, #ed4245)';
  el.textContent = text;
};

SPARouter.prototype.renderProfileBookmarks = async function() {
  const loadingEl = document.getElementById('profile-bookmarks-loading');
  const emptyEl = document.getElementById('profile-bookmarks-empty');
  const listEl = document.getElementById('profile-bookmarks-list');
  if (!loadingEl || !listEl) return;

  try {
    const result = await window.apiClient.getBookmarks();
    if (!result.success) throw new Error(result.data?.error || result.error || 'Не удалось загрузить закладки');
    const bookmarks = Array.isArray(result.data) ? result.data : [];

    loadingEl.style.display = 'none';

    if (!bookmarks.length) {
      emptyEl.style.display = 'block';
      return;
    }

    const bySlug = new Map();
    bookmarks.forEach((b) => {
      if (!bySlug.has(b.slug)) bySlug.set(b.slug, { title: b.title || b.slug, items: [] });
      bySlug.get(b.slug).items.push(b);
    });

    listEl.innerHTML = '';
    bySlug.forEach((group, slug) => {
      const groupEl = document.createElement('div');
      groupEl.style.cssText = 'background: var(--background-secondary, #2f3136); border: 1px solid var(--background-accent, #4f545c); border-radius: 6px; padding: 12px 14px;';
      groupEl.innerHTML = `
        <div class="profile-bookmark-open" data-slug="${this.escapeHtml(slug)}" style="color: var(--text-normal, #dcddde); font-weight: 600; margin-bottom: 8px; cursor: pointer;">
          <i class="fas fa-file-alt"></i> ${this.escapeHtml(group.title)}
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
          ${group.items.map((b) => `
            <div class="profile-bookmark-open" data-slug="${this.escapeHtml(slug)}" data-block-id="${this.escapeHtml(b.blockId || '')}" style="display: flex; align-items: flex-start; gap: 8px; cursor: pointer; padding: 4px 6px; border-radius: 4px;">
              <span style="flex: 0 0 auto; width: 9px; height: 9px; margin-top: 4px; border-radius: 50%; background: ${this.escapeHtml(b.color)};"></span>
              <div style="min-width: 0;">
                <div style="color: var(--text-normal, #dcddde); font-size: 13px; font-weight: 500;">${this.escapeHtml(b.name)}</div>
                ${b.quote ? `<div style="color: var(--text-muted, #b9bbbe); font-size: 12px; font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${this.escapeHtml(b.quote)}</div>` : ''}
              </div>
            </div>
          `).join('')}
        </div>
      `;
      groupEl.querySelectorAll('.profile-bookmark-open').forEach((el) => {
        el.addEventListener('mouseenter', () => { el.style.background = 'rgba(255,255,255,0.04)'; });
        el.addEventListener('mouseleave', () => { el.style.background = 'transparent'; });
        el.addEventListener('click', () => this.openBookmarkedArticle(el.getAttribute('data-slug'), el.getAttribute('data-block-id')));
      });
      listEl.appendChild(groupEl);
    });
  } catch (error) {
    loadingEl.style.display = 'none';
    showMessage(error.message || 'Ошибка загрузки закладок', 'error');
  }
};

SPARouter.prototype.openBookmarkedArticle = async function(slug, blockId) {
  if (!slug) return;
  await this.navigateTo('/admin-panel/antropedia');
  await window.antropediaManager?.openArticleView(slug);
  if (blockId) {
    // Панель/контент статьи дорисовываются асинхронно (блоки, закладки,
    // оглавление) — небольшая задержка перед скроллом надёжнее, чем гонка
    // с ещё не отрисованными data-block-id.
    setTimeout(() => window.antropediaManager?.scrollToBlock(blockId), 350);
  }
};
