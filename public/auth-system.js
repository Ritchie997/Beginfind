// auth-system.js - Система аутентификации AllTell Admin Panel

const authMemoryStorage = new Map();
let authStorageUnavailable = false;
let authStorageWarningLogged = false;
let authStorageWarningShown = false;
let authStorageFailure = null;

function reportAuthStorageFailure(error) {
  authStorageUnavailable = true;
  if (!authStorageFailure) authStorageFailure = error;
  if (!authStorageWarningLogged) {
    console.warn('Браузерное хранилище авторизации недоступно; сессия будет временной.', authStorageFailure);
    authStorageWarningLogged = true;
  }
  if (!authStorageWarningShown && typeof window.showMessageOnPage === 'function') {
    window.showMessageOnPage('Браузер не позволяет сохранить вход. Вы останетесь авторизованы до закрытия страницы.', 'warning');
    authStorageWarningShown = true;
  }
}

function getAuthStorageValue(key) {
  if (authStorageUnavailable) {
    reportAuthStorageFailure(authStorageFailure);
    return authMemoryStorage.get(key) || null;
  }
  try {
    const value = window.localStorage.getItem(key);
    if (value == null) authMemoryStorage.delete(key);
    else authMemoryStorage.set(key, value);
    return value;
  } catch (error) {
    reportAuthStorageFailure(error);
    return authMemoryStorage.get(key) || null;
  }
}

function setAuthStorageValue(key, value) {
  authMemoryStorage.set(key, value);
  if (authStorageUnavailable) {
    reportAuthStorageFailure(authStorageFailure);
    return;
  }
  try {
    window.localStorage.setItem(key, value);
  } catch (error) {
    reportAuthStorageFailure(error);
  }
}

function removeAuthStorageValue(key) {
  authMemoryStorage.delete(key);
  if (authStorageUnavailable) {
    reportAuthStorageFailure(authStorageFailure);
    return;
  }
  try {
    window.localStorage.removeItem(key);
  } catch (error) {
    reportAuthStorageFailure(error);
  }
}

class AuthManager {
  constructor() {
    this.token = null;
    this.user = null;
    this.tokenKey = 'alltell_auth_token';
    this.userKey = 'alltell_user_info';
    this.init();
  }

  init() {
    this.loadToken();
    this.loadUser();
    setInterval(() => { this.validateToken(); }, 5 * 60 * 1000);

    // Пока вкладка открыта, сессия продлевается (keepSessionAlive):
    // пользователя в сети не выкидывает посреди работы. После сна компьютера
    // или возврата сети — продлеваем сразу, не дожидаясь интервала.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.keepSessionAlive();
    });
    window.addEventListener('online', () => this.keepSessionAlive());
    // Токен продлили в другой вкладке — берём его и здесь, иначе эта вкладка
    // досидела бы на старом токене до истечения и разлогинила бы все вкладки.
    window.addEventListener('storage', (e) => {
      if (e.key === this.tokenKey && e.newValue && this.tokenExp(e.newValue) > this.tokenExp(this.token)) {
        this.token = e.newValue;
      }
    });

    if (this.isAuthenticated()) {
      this.keepSessionAlive();
      this.refreshProfile();
    }
  }

  // exp токена (секунды) или 0, если токена нет/он нечитаем.
  tokenExp(token) {
    try { return (token && this.decodeTokenPayload(token).exp) || 0; } catch (e) { return 0; }
  }

  // Меняет ещё действующий токен на свежий, когда прожита половина его
  // срока (POST /api/refresh-token). Истёкший не продлевается — только вход.
  async keepSessionAlive() {
    if (this._refreshing) return this._refreshing;
    const token = this.getToken();
    if (!token || !this.isAuthenticated()) return false;
    let payload;
    try { payload = this.decodeTokenPayload(token); } catch (e) { return false; }
    if (!payload.exp || !payload.iat) return true;
    const now = Math.floor(Date.now() / 1000);
    if (now < payload.iat + (payload.exp - payload.iat) / 2) return true;

    this._refreshing = (async () => {
      try {
        const response = await (window.originalFetch || window.fetch)('/api/refresh-token', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (!response.ok) return false; // решение о выходе — за validateToken/401
        const data = await response.json();
        if (!data.token) return false;
        // Без setToken: это не смена пользователя, событие authChanged не нужно.
        this.token = data.token;
        setAuthStorageValue(this.tokenKey, data.token);
        if (data.user) this.setUser(data.user);
        return true;
      } catch (e) {
        return false; // нет сети — попробуем в следующий раз, пока токен жив
      } finally {
        this._refreshing = null;
      }
    })();
    return this._refreshing;
  }

  async refreshProfile() {
    try {
      const response = await fetch('/api/profile', {
        headers: { 'Authorization': `Bearer ${this.getToken()}` }
      });
      if (response.ok) {
        const data = await response.json();
        if (data.user) {
          this.setUser(data.user);
          if (typeof window.updateUserInfo === 'function') window.updateUserInfo();
        }
      }
    } catch (error) {
      console.error('Error refreshing profile:', error);
    }
  }

  setToken(token) {
    this.token = token;
    if (token) {
      setAuthStorageValue(this.tokenKey, token);
      this.setAuthHeader(token);
    } else {
      removeAuthStorageValue(this.tokenKey);
      this.removeAuthHeader();
    }
    this.dispatchAuthEvent('token_set');
  }

  getToken() {
    return this.token || getAuthStorageValue(this.tokenKey);
  }

  loadToken() {
    const token = getAuthStorageValue(this.tokenKey);
    if (token) { this.token = token; this.setAuthHeader(token); }
  }

  setUser(user) {
    this.user = user;
    if (user) {
      setAuthStorageValue(this.userKey, JSON.stringify(user));
    } else {
      removeAuthStorageValue(this.userKey);
    }
  }

  getUser() {
    if (this.user) return this.user;
    const userStr = getAuthStorageValue(this.userKey);
    if (userStr) {
      try { this.user = JSON.parse(userStr); return this.user; } catch (e) { return null; }
    }
    return null;
  }

  loadUser() {
    const userStr = getAuthStorageValue(this.userKey);
    if (userStr) { try { this.user = JSON.parse(userStr); } catch (e) { this.user = null; } }
  }

  setAuthHeader(token) {
    if (!window.originalFetch) {
      window.originalFetch = window.fetch;
      // Токен берём в момент запроса, а не замыкаем при установке обёртки:
      // после продления сессии (keepSessionAlive) должен уходить уже новый.
      window.fetch = (url, options = {}) => {
        const current = this.getToken();
        const hasAuth = options.headers && (options.headers.Authorization || options.headers.authorization);
        if (!hasAuth && current) {
          if (!options.headers) options.headers = {};
          options.headers.Authorization = `Bearer ${current}`;
        }
        return window.originalFetch(url, options);
      };
    }
  }

  removeAuthHeader() {
    if (window.originalFetch) {
      window.fetch = window.originalFetch;
      window.originalFetch = null;
    }
  }

  isAuthenticated() {
    const token = this.getToken();
    if (!token) return false;
    try {
      const payload = this.decodeTokenPayload(token);
      if (payload && payload.exp) return payload.exp > Math.floor(Date.now() / 1000);
      return true;
    } catch (e) { return false; }
  }

  decodeTokenPayload(token) {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('Invalid token format');
    return JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
  }

  async validateToken() {
    if (!this.isAuthenticated()) { this.logout(); return false; }
    await this.keepSessionAlive();
    try {
      const response = await fetch('/api/profile', {
        headers: { 'Authorization': `Bearer ${this.getToken()}` }
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          // Аккаунт мог быть заблокирован/отклонён владельцем уже после
          // логина — checkApproved на сервере проверяет статус живьём при
          // каждом запросе, поэтому это обнаруживается здесь, без ожидания
          // истечения токена. Показываем причину, а не просто тихий выход.
          let data = null;
          try { data = await response.json(); } catch (e) { /* тело не JSON — игнорируем */ }
          this.logout();
          if (data && data.status && data.status !== 'approved' && typeof window.showStatusBlocker === 'function') {
            window.showStatusBlocker(data.status, data.error);
          }
          return false;
        }
      }
      const data = await response.json();
      if (data.user) this.setUser(data.user);
      return true;
    } catch (error) { return false; }
  }

  async login(username, password) {
    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await response.json();
      if (response.ok && data.token) {
        this.setToken(data.token);
        this.setUser(data.user);
        this.dispatchAuthEvent('login', { user: data.user });
        return { success: true, message: data.message };
      } else {
        return { success: false, error: data.error, status: data.status };
      }
    } catch (error) {
      return { success: false, error: 'Ошибка сети' };
    }
  }

  logout() {
    fetch('/api/maintenance-logout', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true
    }).catch((error) => {
      console.error('Не удалось завершить обход техобслуживания:', error);
    });
    this.setToken(null);
    this.setUser(null);
    this.dispatchAuthEvent('logout');
  }

  // username — логин (для входа), displayName — имя (никнейм, его видят все).
  async register(username, displayName, password, passwordConfirm) {
    try {
      const response = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          display_name: displayName,
          password: password,
          password_confirm: passwordConfirm,
          username: username
        })
      });
      const data = await response.json();
      if (response.ok) {
        this.dispatchAuthEvent('register', { user: data.user });
        return { success: true, message: data.message, user: data.user };
      } else {
        return { success: false, error: data.error };
      }
    } catch (error) {
      return { success: false, error: 'Ошибка сети' };
    }
  }

  dispatchAuthEvent(eventType, data = {}) {
    window.dispatchEvent(new CustomEvent('authChanged', {
      detail: { type: eventType, ...data }
    }));
  }

  getCurrentUser() {
    return this.isAuthenticated() ? this.getUser() : null;
  }
}

const authManager = new AuthManager();

// ========================================
// МОДАЛЬНОЕ ОКНО АВТОРИЗАЦИИ / РЕГИСТРАЦИИ
// ========================================

function showModalLogin(initialTab = 'login') {
  if (document.getElementById('auth-modal')) {
    if (initialTab === 'register') document.getElementById('auth-register-link')?.click();
    return;
  }

  const modal = document.createElement('div');
  modal.id = 'auth-modal';
  modal.style.cssText = `
    position: fixed; top: 0; left: 0; width: 100%; height: 100%;
    background: rgba(0, 0, 0, 0.85); display: flex; align-items: center;
    justify-content: center; z-index: 10000; backdrop-filter: blur(8px);
    user-select: none;
  `;

  modal.innerHTML = `
    <div style="
      background: var(--background-secondary, #2f3136); padding: 30px;
      border-radius: 8px; width: 90%; max-width: 420px;
      box-shadow: 0 10px 20px rgba(0,0,0,0.3);
      border: 1px solid var(--background-accent, #4f545c);
      user-select: auto;
    ">
      <!-- Форма входа -->
      <form id="auth-form" style="display: flex; flex-direction: column;">
        <div style="margin-bottom: 15px;">
          <label for="auth-username" style="display:block; margin-bottom:8px; color:var(--text-muted, #b9bbbe); font-weight:500;">Логин:</label>
          <input type="text" id="auth-username" autocomplete="username" required style="
            width:100%; padding:12px; box-sizing:border-box;
            background:var(--background-tertiary, #36393f); border:1px solid var(--background-accent, #4f545c);
            border-radius:4px; color:var(--text-normal, #dcddde); font-size:15px;
          ">
        </div>
        <div style="margin-bottom: 20px;">
          <label for="auth-password" style="display:block; margin-bottom:8px; color:var(--text-muted, #b9bbbe); font-weight:500;">Пароль:</label>
          <input type="password" id="auth-password" autocomplete="current-password" required style="
            width:100%; padding:12px; box-sizing:border-box;
            background:var(--background-tertiary, #36393f); border:1px solid var(--background-accent, #4f545c);
            border-radius:4px; color:var(--text-normal, #dcddde); font-size:15px;
          ">
        </div>
        <div id="auth-message" style="display:none; margin-bottom:12px; padding:10px; border-radius:4px; font-size:14px;"></div>
        <button type="submit" id="auth-submit" style="
          background:#5865f2; color:white; padding:12px; border:none; border-radius:4px;
          cursor:pointer; font-size:15px; font-weight:500; transition:background-color 0.2s;
        ">Войти</button>
      </form>
      <div id="auth-links-row" style="display: flex; justify-content: space-between; align-items: center; margin-top: 14px; gap: 8px;">
        <button id="auth-forgot-link" type="button" style="
          background: transparent; border: none; color: #aeb5ff;
          font-size: 13px; cursor: pointer; padding: 4px 0;
        ">Забыли пароль?</button>
        <button id="auth-register-link" type="button" style="
          background: transparent; border: none; color: #aeb5ff;
          font-size: 13px; cursor: pointer; padding: 4px 0;
        ">Регистрация</button>
      </div>

      <!-- Форма сброса / смены забытого пароля -->
      <form id="forgot-form" style="display:none; flex-direction:column;">
        <div style="margin-bottom: 14px;">
          <h3 style="color:var(--header-primary, #fff); margin:0 0 6px 0; font-size:17px; font-weight:600;">Сброс пароля</h3>
          <p style="color:var(--text-muted, #b9bbbe); margin:0; font-size:12.5px; line-height:1.45;">Введите логин или имя вашего профиля и укажите новый желаемый пароль. Запрос будет направлен администраторам в раздел заявок.</p>
        </div>
        <div style="margin-bottom: 13px;">
          <label for="forgot-username" style="display:block; margin-bottom:6px; color:var(--text-muted, #b9bbbe); font-weight:500;">Имя профиля или логин:</label>
          <input type="text" id="forgot-username" autocomplete="username" required placeholder="Например: admin" style="
            width:100%; padding:11px; box-sizing:border-box;
            background:var(--background-tertiary, #36393f); border:1px solid var(--background-accent, #4f545c);
            border-radius:4px; color:var(--text-normal, #dcddde); font-size:14px;
          ">
        </div>
        <div style="margin-bottom: 13px;">
          <label for="forgot-password" style="display:block; margin-bottom:6px; color:var(--text-muted, #b9bbbe); font-weight:500;">Желаемый новый пароль:</label>
          <input type="password" id="forgot-password" autocomplete="new-password" required minlength="6" placeholder="Минимум 6 символов" style="
            width:100%; padding:11px; box-sizing:border-box;
            background:var(--background-tertiary, #36393f); border:1px solid var(--background-accent, #4f545c);
            border-radius:4px; color:var(--text-normal, #dcddde); font-size:14px;
          ">
        </div>
        <div style="margin-bottom: 13px;">
          <label for="forgot-password-confirm" style="display:block; margin-bottom:6px; color:var(--text-muted, #b9bbbe); font-weight:500;">Повтор нового пароля:</label>
          <input type="password" id="forgot-password-confirm" autocomplete="new-password" required minlength="6" placeholder="Повторите новый пароль" style="
            width:100%; padding:11px; box-sizing:border-box;
            background:var(--background-tertiary, #36393f); border:1px solid var(--background-accent, #4f545c);
            border-radius:4px; color:var(--text-normal, #dcddde); font-size:14px;
          ">
        </div>
        <div style="margin-bottom: 15px;">
          <label for="forgot-reason" style="display:block; margin-bottom:6px; color:var(--text-muted, #b9bbbe); font-weight:500;">Причина / комментарий (необязательно):</label>
          <input type="text" id="forgot-reason" maxlength="200" placeholder="Например: забыл пароль от старого аккаунта" style="
            width:100%; padding:11px; box-sizing:border-box;
            background:var(--background-tertiary, #36393f); border:1px solid var(--background-accent, #4f545c);
            border-radius:4px; color:var(--text-normal, #dcddde); font-size:14px;
          ">
        </div>
        <div id="forgot-message" style="display:none; margin-bottom:12px; padding:10px; border-radius:4px; font-size:14px;"></div>
        <button type="submit" id="forgot-submit" style="
          background:#5865f2; color:white; padding:12px; border:none; border-radius:4px;
          cursor:pointer; font-size:15px; font-weight:500; transition:background-color 0.2s;
        ">Отправить заявку на смену</button>
      </form>
      <button id="forgot-login-link" type="button" style="
        display: none; margin: 16px auto 0; padding: 4px 0;
        background: transparent; border: none; color: #aeb5ff;
        font-size: 13px; cursor: pointer;
      ">Вспомнили пароль? Войти</button>

      <!-- Статус после отправки заявки на сброс -->
      <div id="forgot-pending" style="display:none; text-align:center; padding:20px 0;">
        <div style="font-size:40px; margin-bottom:12px;">🔑</div>
        <h3 style="color:var(--header-primary, #fff); margin-bottom:8px;">Заявка на смену пароля отправлена</h3>
        <p style="color:var(--text-muted, #b9bbbe); margin-bottom:20px; line-height:1.5;">Администратор проверит запрос в разделе заявок.<br>После одобрения новый пароль вступит в силу.</p>
        <button id="forgot-pending-back" type="button" style="
          background:#5865f2; color:white; padding:12px 24px; border:none; border-radius:4px;
          cursor:pointer; font-size:15px; font-weight:500;
        ">Вернуться ко входу</button>
      </div>

      <!-- Форма регистрации (скрыта по умолчанию) -->
      <form id="register-form" style="display:none; flex-direction:column;">
        <div style="margin-bottom: 15px;">
          <label for="reg-username" style="display:block; margin-bottom:8px; color:var(--text-muted, #b9bbbe); font-weight:500;">Логин:</label>
          <input type="text" id="reg-username" autocomplete="username" required minlength="3" maxlength="32" pattern="\\S{3,32}" title="От 3 до 32 символов, без пробелов" style="
            width:100%; padding:12px; box-sizing:border-box;
            background:var(--background-tertiary, #36393f); border:1px solid var(--background-accent, #4f545c);
            border-radius:4px; color:var(--text-normal, #dcddde); font-size:15px;
          ">
          <div style="margin-top:6px; color:var(--text-muted, #b9bbbe); font-size:12px;">Нужен для входа. Другим пользователям не показывается.</div>
        </div>
        <div style="margin-bottom: 15px;">
          <label for="reg-displayname" style="display:block; margin-bottom:8px; color:var(--text-muted, #b9bbbe); font-weight:500;">Имя:</label>
          <input type="text" id="reg-displayname" autocomplete="nickname" required maxlength="32" style="
            width:100%; padding:12px; box-sizing:border-box;
            background:var(--background-tertiary, #36393f); border:1px solid var(--background-accent, #4f545c);
            border-radius:4px; color:var(--text-normal, #dcddde); font-size:15px;
          ">
          <div style="margin-top:6px; color:var(--text-muted, #b9bbbe); font-size:12px;">Так вас увидят другие. Позже его можно сменить в профиле.</div>
        </div>
        <div style="margin-bottom: 15px;">
          <label for="reg-password" style="display:block; margin-bottom:8px; color:var(--text-muted, #b9bbbe); font-weight:500;">Пароль:</label>
          <input type="password" id="reg-password" autocomplete="new-password" required minlength="6" style="
            width:100%; padding:12px; box-sizing:border-box;
            background:var(--background-tertiary, #36393f); border:1px solid var(--background-accent, #4f545c);
            border-radius:4px; color:var(--text-normal, #dcddde); font-size:15px;
          ">
        </div>
        <div style="margin-bottom: 20px;">
          <label for="reg-password-confirm" style="display:block; margin-bottom:8px; color:var(--text-muted, #b9bbbe); font-weight:500;">Повтор пароля:</label>
          <input type="password" id="reg-password-confirm" autocomplete="new-password" required minlength="6" style="
            width:100%; padding:12px; box-sizing:border-box;
            background:var(--background-tertiary, #36393f); border:1px solid var(--background-accent, #4f545c);
            border-radius:4px; color:var(--text-normal, #dcddde); font-size:15px;
          ">
        </div>
        <div id="reg-message" style="display:none; margin-bottom:12px; padding:10px; border-radius:4px; font-size:14px;"></div>
        <button type="submit" id="reg-submit" style="
          background:#5865f2; color:white; padding:12px; border:none; border-radius:4px;
          cursor:pointer; font-size:15px; font-weight:500; transition:background-color 0.2s;
        ">Отправить заявку</button>
      </form>
      <button id="register-login-link" type="button" style="
        display: none; margin: 16px auto 0; padding: 4px 0;
        background: transparent; border: none; color: #aeb5ff;
        font-size: 13px; cursor: pointer;
      ">Уже есть профиль? Войти</button>

      <!-- Статус после регистрации -->
      <div id="reg-pending" style="display:none; text-align:center; padding:20px 0;">
        <div style="font-size:40px; margin-bottom:12px;">⏳</div>
        <h3 style="color:var(--header-primary, #fff); margin-bottom:8px;">Заявка отправлена</h3>
        <p style="color:var(--text-muted, #b9bbbe); margin-bottom:20px; line-height:1.5;">Ваша заявка ожидает подтверждения администратором.<br>Вы получите доступ после одобрения.</p>
        <button id="reg-pending-back" type="button" style="
          background:#5865f2; color:white; padding:12px 24px; border:none; border-radius:4px;
          cursor:pointer; font-size:15px; font-weight:500;
        ">Вернуться ко входу</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  // Переключение между входом, регистрацией и запросом сброса пароля
  const authForm = document.getElementById('auth-form');
  const registerForm = document.getElementById('register-form');
  const forgotForm = document.getElementById('forgot-form');
  const authLinksRow = document.getElementById('auth-links-row');
  const registerLink = document.getElementById('auth-register-link');
  const forgotLink = document.getElementById('auth-forgot-link');
  const loginLink = document.getElementById('register-login-link');
  const forgotLoginLink = document.getElementById('forgot-login-link');
  const regPending = document.getElementById('reg-pending');
  const forgotPending = document.getElementById('forgot-pending');

  function showTab(tab) {
    if (regPending) regPending.style.display = 'none';
    if (forgotPending) forgotPending.style.display = 'none';
    if (tab === 'login') {
      authForm.style.display = 'flex';
      if (authLinksRow) authLinksRow.style.display = 'flex';
      registerForm.style.display = 'none';
      forgotForm.style.display = 'none';
      loginLink.style.display = 'none';
      forgotLoginLink.style.display = 'none';
    } else if (tab === 'register') {
      authForm.style.display = 'none';
      if (authLinksRow) authLinksRow.style.display = 'none';
      registerForm.style.display = 'flex';
      forgotForm.style.display = 'none';
      loginLink.style.display = 'block';
      forgotLoginLink.style.display = 'none';
    } else if (tab === 'forgot') {
      authForm.style.display = 'none';
      if (authLinksRow) authLinksRow.style.display = 'none';
      registerForm.style.display = 'none';
      forgotForm.style.display = 'flex';
      loginLink.style.display = 'none';
      forgotLoginLink.style.display = 'block';
    }
  }

  registerLink?.addEventListener('click', () => showTab('register'));
  loginLink?.addEventListener('click', () => showTab('login'));
  forgotLink?.addEventListener('click', () => showTab('forgot'));
  forgotLoginLink?.addEventListener('click', () => showTab('login'));
  document.getElementById('forgot-pending-back')?.addEventListener('click', () => showTab('login'));

  // ВХОД
  const loginForm = document.getElementById('auth-form');
  const loginSubmit = document.getElementById('auth-submit');
  const loginUsername = document.getElementById('auth-username');
  const loginPassword = document.getElementById('auth-password');
  const authMessage = document.getElementById('auth-message');
  let isSubmitting = false;

  function showFieldMessage(element, text, type) {
    element.style.display = 'block';
    element.textContent = text;
    element.style.background = type === 'error' ? 'rgba(220,53,69,0.15)' : 'rgba(40,167,69,0.15)';
    element.style.color = type === 'error' ? '#f87171' : '#4ade80';
    element.style.border = `1px solid ${type === 'error' ? 'rgba(220,53,69,0.3)' : 'rgba(40,167,69,0.3)'}`;
  }

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    isSubmitting = true;
    loginSubmit.disabled = true;
    loginSubmit.textContent = 'Вход...';
    authMessage.style.display = 'none';

    try {
      const result = await authManager.login(loginUsername.value, loginPassword.value);
      if (result.success) {
        modal.remove();
        showMessageOnPage(result.message, 'success');
        if (typeof updateUserInfo === 'function') updateUserInfo();
        if (window.location.pathname === '/' || window.location.pathname === '/index.html' || window.location.pathname.startsWith('/admin-panel')) {
          setTimeout(() => { window.location.reload(); }, 800);
        }
      } else {
        showFieldMessage(authMessage, result.error || 'Ошибка входа', 'error');
      }
    } catch (error) {
      showFieldMessage(authMessage, 'Ошибка при попытке входа', 'error');
    } finally {
      isSubmitting = false;
      loginSubmit.disabled = false;
      loginSubmit.textContent = 'Войти';
    }
  });

  // РЕГИСТРАЦИЯ
  const regForm = document.getElementById('register-form');
  const regSubmit = document.getElementById('reg-submit');
  const regUsername = document.getElementById('reg-username');
  const regDisplayname = document.getElementById('reg-displayname');
  const regPassword = document.getElementById('reg-password');
  const regPasswordConfirm = document.getElementById('reg-password-confirm');
  const regMessage = document.getElementById('reg-message');

  regForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (regPassword.value !== regPasswordConfirm.value) {
      showFieldMessage(regMessage, 'Пароли не совпадают', 'error');
      return;
    }

    isSubmitting = true;
    regSubmit.disabled = true;
    regSubmit.textContent = 'Отправка...';
    regMessage.style.display = 'none';

    try {
      const result = await authManager.register(
        regUsername.value.trim(),
        regDisplayname.value.trim(),
        regPassword.value,
        regPasswordConfirm.value
      );

      if (result.success) {
        regForm.style.display = 'none';
        regPending.style.display = 'block';
        if (result.user && result.user.status === 'approved') {
          const icon = regPending.querySelector('div');
          const title = regPending.querySelector('h3');
          const desc = regPending.querySelector('p');
          const btn = regPending.querySelector('button');
          if (icon) icon.textContent = '🎉';
          if (title) title.textContent = 'Регистрация завершена!';
          if (desc) desc.innerHTML = 'Ваш аккаунт активирован автоматически.<br>Теперь вы можете войти.';
          if (btn) btn.textContent = 'Войти в аккаунт';
          const loginUsername = document.getElementById('login-username');
          if (loginUsername && regUsername?.value) {
            loginUsername.value = regUsername.value.trim();
          }
        }
      } else {
        showFieldMessage(regMessage, result.error || 'Ошибка регистрации', 'error');
      }
    } catch (error) {
      showFieldMessage(regMessage, 'Ошибка при отправке заявки', 'error');
    } finally {
      isSubmitting = false;
      regSubmit.disabled = false;
      regSubmit.textContent = 'Отправить заявку';
    }
  });

  // ЗАПРОС СМЕНЫ / СБРОСА ПАРОЛЯ
  const forgotUsername = document.getElementById('forgot-username');
  const forgotPassword = document.getElementById('forgot-password');
  const forgotPasswordConfirm = document.getElementById('forgot-password-confirm');
  const forgotReason = document.getElementById('forgot-reason');
  const forgotMessage = document.getElementById('forgot-message');
  const forgotSubmit = document.getElementById('forgot-submit');

  forgotForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    const username = (forgotUsername.value || '').trim();
    const newPassword = forgotPassword.value || '';
    const confirmPassword = forgotPasswordConfirm.value || '';
    const reason = (forgotReason.value || '').trim();

    if (!username) {
      showFieldMessage(forgotMessage, 'Укажите логин или имя профиля', 'error');
      return;
    }
    if (!newPassword || newPassword.length < 6) {
      showFieldMessage(forgotMessage, 'Пароль должен быть не короче 6 символов', 'error');
      return;
    }
    if (newPassword !== confirmPassword) {
      showFieldMessage(forgotMessage, 'Пароли не совпадают', 'error');
      return;
    }

    isSubmitting = true;
    forgotSubmit.disabled = true;
    forgotSubmit.textContent = 'Отправка...';
    forgotMessage.style.display = 'none';

    try {
      const res = await fetch('/api/password-reset-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          proposedPassword: newPassword,
          confirmPassword,
          reason
        })
      });
      const data = await res.json();
      if (!res.ok) {
        showFieldMessage(forgotMessage, data.error || 'Ошибка при отправке заявки', 'error');
      } else {
        forgotForm.style.display = 'none';
        forgotPending.style.display = 'block';
        forgotUsername.value = '';
        forgotPassword.value = '';
        forgotPasswordConfirm.value = '';
        forgotReason.value = '';
      }
    } catch (err) {
      showFieldMessage(forgotMessage, err.message || 'Ошибка сети', 'error');
    } finally {
      isSubmitting = false;
      forgotSubmit.disabled = false;
      forgotSubmit.textContent = 'Отправить заявку на смену';
    }
  });

  document.getElementById('reg-pending-back').addEventListener('click', () => {
    showTab('login');
  });

  if (initialTab === 'register') showTab('register');
  else if (initialTab === 'forgot') showTab('forgot');

  // Нет кнопки закрытия — модалка остаётся пока пользователь не войдёт
}

// Показ сообщения на основной странице — общий компонент тоста
// (.toast/.toast-success/.toast-error/.toast-info), см. "TOAST COMPONENT" в
// global-styles.css, тот же, что и у window.showMessage (app.js).
function showMessageOnPage(text, type = 'info') {
  const existing = document.getElementById('message-container');
  if (existing) existing.remove();

  const container = document.createElement('div');
  container.id = 'message-container';
  container.className = `toast toast-${type === 'error' ? 'error' : type === 'success' ? 'success' : 'info'}`;
  container.style.cssText = `position: fixed; top: 20px; right: 20px; z-index: 10001;`;
  container.textContent = text;
  document.body.appendChild(container);
  setTimeout(() => { if (container.parentNode) container.remove(); }, 5000);
}

function checkAuthStatus() {
  if (!authManager.isAuthenticated()) {
    showModalLogin();
  }
}

// Блокировка для pending/rejected пользователей
function showStatusBlocker(status, reason) {
  if (status === 'approved') return;

  const blocker = document.createElement('div');
  blocker.id = 'status-blocker';
  blocker.style.cssText = `
    position: fixed; top: 0; left: 0; width: 100%; height: 100%;
    background: rgba(0,0,0,0.85); display: flex; align-items: center;
    justify-content: center; z-index: 9999; backdrop-filter: blur(8px);
  `;

  const icon = status === 'pending' ? '⏳' : status === 'blocked' ? '🚫' : '❌';
  const title = status === 'pending' ? 'Аккаунт ожидает подтверждения' : status === 'blocked' ? 'Аккаунт заблокирован' : 'Доступ отклонён';
  const message = status === 'pending'
    ? 'Ваша заявка ещё не одобрена администратором.<br>Пожалуйста, обратитесь к владельцу.'
    : `Причина: ${reason || (status === 'blocked' ? 'Заблокирован владельцем.' : 'Заявка отклонена администратором.')}<br>Обратитесь к владельцу.`;

  blocker.innerHTML = `
    <div style="
      background: var(--background-secondary, #2f3136); padding: 40px; border-radius: 12px;
      width: 90%; max-width: 480px; text-align: center;
      box-shadow: 0 20px 40px rgba(0,0,0,0.4); border: 1px solid var(--background-accent, #4f545c);
    ">
      <div style="font-size:56px; margin-bottom:16px;">${icon}</div>
      <h2 style="color:var(--header-primary, #fff); margin-bottom:12px;">${title}</h2>
      <p style="color:var(--text-muted, #b9bbbe); margin-bottom:24px; line-height:1.6;">${message}</p>
      <button id="status-blocker-logout" class="btn btn-danger">Выйти</button>
    </div>
  `;

  document.body.appendChild(blocker);
  document.getElementById('status-blocker-logout').addEventListener('click', () => {
    authManager.logout();
    blocker.remove();
    showModalLogin();
  });
}

// ===== Единая система системных лимитов (синхронизирована с настройками админ-панели) =====
window.SystemLimits = {
  _cache: null,
  _promise: null,
  async getMaxImageSize() {
    if (this._cache) return this._cache;
    if (this._promise) return this._promise;
    this._promise = (async () => {
      try {
        const fetcher = window.originalFetch || window.fetch;
        const res = await fetcher('/api/upload-limits');
        if (res.ok) {
          const data = await res.json();
          const mb = Number(data.maxImageSizeMb || data.maxFileSize);
          if (mb && mb > 0) {
            this._cache = {
              mb,
              bytes: data.maxImageSizeBytes || data.maxFileSizeBytes || (mb * 1024 * 1024)
            };
            return this._cache;
          }
        }
      } catch (e) {}
      // При ошибке связи используем 20 МБ потолок, чтобы клиент не блокировал файл раньше времени
      return { mb: 20, bytes: 20 * 1024 * 1024 };
    })();
    try {
      return await this._promise;
    } finally {
      this._promise = null;
    }
  },
  getMaxImageSizeMbSync() {
    return this._cache ? this._cache.mb : 20;
  },
  getMaxImageSizeBytesSync() {
    return this._cache ? this._cache.bytes : 20 * 1024 * 1024;
  },
  setCache(mb) {
    const num = Number(mb);
    if (num > 0) {
      this._cache = { mb: num, bytes: num * 1024 * 1024 };
    }
  }
};

// Экспорт
window.authManager = authManager;
window.showModalLogin = showModalLogin;
window.openPublicLogin = function (initialTab = 'login') {
  if (typeof window.showModalLogin === 'function') {
    window.showModalLogin(initialTab);
    return;
  }
  window.location.assign('/?auth=' + encodeURIComponent(initialTab));
};
window.showMessageOnPage = showMessageOnPage;
window.checkAuthStatus = checkAuthStatus;
window.showStatusBlocker = showStatusBlocker;

const requestedAuth = new URLSearchParams(window.location.search).get('auth');
if (window.location.pathname === '/' && (requestedAuth === 'login' || requestedAuth === 'register')) {
  const url = new URL(window.location.href);
  url.searchParams.delete('auth');
  window.history.replaceState(window.history.state, '', url.href);
  window.openPublicLogin(requestedAuth);
}
