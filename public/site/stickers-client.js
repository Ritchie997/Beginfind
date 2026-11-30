// stickers-client.js — клиентский контроллер публичной витрины стикеров AllTell (/stickers).

(function () {
  'use strict';

  function getToken() {
    try {
      return (window.authManager && typeof window.authManager.getToken === 'function')
        ? (window.authManager.getToken() || '')
        : (localStorage.getItem('alltell_auth_token') || '');
    } catch (_) {
      return '';
    }
  }

  var createSubmitting = false;

  function showLogin() {
    if (typeof window.showModalLogin === 'function') window.showModalLogin('login');
    else window.location.assign('/?auth=login');
  }

  function setCreateError(message) {
    var errorEl = document.getElementById('stickersCreateError');
    if (!errorEl) return;
    errorEl.textContent = message || '';
    errorEl.hidden = !message;
  }

  function closeCreateModal() {
    var modal = document.getElementById('stickersCreateModal');
    if (!modal) return;
    modal.hidden = true;
    modal.setAttribute('aria-hidden', 'true');
    document.getElementById('stickersHeroCreateBtn')?.focus();
  }

  function openCreateModal() {
    if (!getToken()) {
      showLogin();
      return;
    }
    var modal = document.getElementById('stickersCreateModal');
    var form = document.getElementById('stickersCreateForm');
    if (!modal || !form) return;
    form.reset();
    setCreateError('');
    modal.hidden = false;
    modal.setAttribute('aria-hidden', 'false');
    document.getElementById('stickersCreateTitle')?.focus();
  }

  function onCreateClick(event) {
    var target = event.target;
    var createButton = target.closest && target.closest('#stickersHeroCreateBtn');
    if (createButton) {
      event.preventDefault();
      openCreateModal();
      return;
    }

    var closeButton = target.closest && target.closest('[data-stickers-create-close]');
    if (closeButton || target.id === 'stickersCreateModal') {
      event.preventDefault();
      closeCreateModal();
    }
  }

  async function onCreateSubmit(event) {
    var form = event.target;
    if (!form || form.id !== 'stickersCreateForm') return;
    event.preventDefault();
    if (createSubmitting) return;

    var titleInput = document.getElementById('stickersCreateTitle');
    var descriptionInput = document.getElementById('stickersCreateDescription');
    var submitButton = document.getElementById('stickersCreateSubmitBtn');
    var title = (titleInput?.value || '').trim();
    var description = (descriptionInput?.value || '').trim();
    var token = getToken();

    if (!token) {
      closeCreateModal();
      showLogin();
      return;
    }
    if (!title) {
      setCreateError('Введите название набора.');
      titleInput?.focus();
      return;
    }

    createSubmitting = true;
    setCreateError('');
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.textContent = 'Создаём…';
    }

    try {
      var response = await fetch('/api/stickers/packs', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ title: title, description: description })
      });
      var result = await response.json().catch(function () { return {}; });
      if (response.status === 401) {
        closeCreateModal();
        showLogin();
        return;
      }
      if (!response.ok) {
        throw new Error(result.error || 'Не удалось создать набор.');
      }

      closeCreateModal();
      if (typeof window.showMessageOnPage === 'function') {
        window.showMessageOnPage('Черновик набора создан.', 'success');
      } else {
        var toast = document.createElement('div');
        toast.className = 'toast toast-success';
        toast.setAttribute('role', 'status');
        toast.textContent = 'Черновик набора создан.';
        document.body.appendChild(toast);
        window.setTimeout(function () { toast.remove(); }, 3500);
      }
    } catch (error) {
      setCreateError(error.message || 'Не удалось создать набор.');
    } finally {
      createSubmitting = false;
      if (submitButton) {
        submitButton.disabled = false;
        submitButton.textContent = 'Создать';
      }
    }
  }

  function onCreateKeydown(event) {
    var modal = document.getElementById('stickersCreateModal');
    if (event.key === 'Escape' && modal && !modal.hidden) closeCreateModal();
  }

  document.addEventListener('click', onCreateClick);
  document.addEventListener('submit', onCreateSubmit);
  document.addEventListener('keydown', onCreateKeydown);

  var SiteStickers = {
    init: function () {
      if (!window.stickerStore) return function () {};

      var searchEl = document.getElementById('stickersSearch');
      var grid = document.getElementById('stickersGrid');
      var emptyEl = document.getElementById('stickersEmpty');
      var countEl = document.getElementById('stickersCountBadge');
      var filterChips = document.querySelectorAll('.stickers-filter-chip');

      function onChipClick(e) {
        var chip = e.currentTarget;
        var filter = chip.dataset.filter || 'all';

        if ((filter === 'subscribed' || filter === 'own') && !getToken()) {
          showLogin();
          return;
        }

        filterChips.forEach(function (c) {
          c.classList.toggle('active', c === chip);
        });
        window.stickerStore.setFilter(filter);
      }

      filterChips.forEach(function (chip) {
        chip.addEventListener('click', onChipClick);
      });

      window.stickerStore.mountPage({
        grid: grid,
        searchEl: searchEl,
        emptyEl: emptyEl,
        countEl: countEl,
        filter: 'all'
      });

      var onAuthChanged = function () {
        if (window.stickerStore && typeof window.stickerStore.refresh === 'function') {
          window.stickerStore.refresh();
        }
      };
      window.addEventListener('authChanged', onAuthChanged);
      window.addEventListener('storage', function (e) {
        if (e.key === 'alltell_auth_token') onAuthChanged();
      });

      return function cleanup() {
        filterChips.forEach(function (chip) {
          chip.removeEventListener('click', onChipClick);
        });
        window.removeEventListener('authChanged', onAuthChanged);
      };
    }
  };

  window.SiteStickers = SiteStickers;

  if (document.readyState !== 'loading') {
    if (document.body.dataset.page === 'stickers') {
      SiteStickers.init();
    }
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      if (document.body.dataset.page === 'stickers') {
        SiteStickers.init();
      }
    });
  }
})();
