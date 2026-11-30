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

  function showLogin() {
    if (typeof window.showModalLogin === 'function') window.showModalLogin('login');
    else window.location.assign('/?auth=login');
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
      return {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      }[char];
    });
  }

  function notify(message, type) {
    if (typeof window.showMessageOnPage === 'function') {
      window.showMessageOnPage(message, type);
      return;
    }
    var toast = document.createElement('div');
    toast.className = 'toast toast-' + (type || 'info');
    toast.setAttribute('role', 'status');
    toast.textContent = message;
    document.body.appendChild(toast);
    window.setTimeout(function () { toast.remove(); }, 3500);
  }

  async function apiRequest(url, method, body) {
    var token = getToken();
    if (!token) {
      var authError = new Error('Войдите в аккаунт, чтобы управлять наборами.');
      authError.status = 401;
      throw authError;
    }

    var headers = { Authorization: 'Bearer ' + token };
    var requestBody = body;
    var isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    if (body !== undefined && !isFormData) {
      headers['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(body);
    }

    var response = await fetch(url, {
      method: method || 'GET',
      headers: headers,
      body: requestBody
    });
    var result = await response.json().catch(function () { return {}; });
    if (!response.ok) {
      var requestError = new Error(result.error || 'Не удалось выполнить запрос.');
      requestError.status = response.status;
      throw requestError;
    }
    return result;
  }

  var SiteStickers = {
    init: function () {
      if (!window.stickerStore) return function () {};

      var searchEl = document.getElementById('stickersSearch');
      var grid = document.getElementById('stickersGrid');
      var emptyEl = document.getElementById('stickersEmpty');
      var countEl = document.getElementById('stickersCountBadge');
      var statusLine = document.querySelector('.stickers-status-line');
      var mineGrid = document.getElementById('stickersMineGrid');
      var mineCount = document.getElementById('stickersMineCountBadge');
      var manageModal = document.getElementById('stickersManageModal');
      var filterChips = document.querySelectorAll('.stickers-filter-chip');
      var activeFilter = 'all';
      var ownPacks = [];
      var ownLoadSequence = 0;
      var manageLoadSequence = 0;
      var managedPack = null;
      var creatingPack = false;
      var selectedFile = null;
      var manageBusy = false;
      var searchTimer = null;

      function setManageError(message) {
        var errorEl = document.getElementById('stickersManageError');
        if (!errorEl) return;
        errorEl.textContent = message || '';
        errorEl.hidden = !message;
      }

      function closeManageModal() {
        manageLoadSequence += 1;
        managedPack = null;
        creatingPack = false;
        selectedFile = null;
        manageBusy = false;
        if (!manageModal) return;
        manageModal.hidden = true;
        manageModal.setAttribute('aria-hidden', 'true');
        document.getElementById('stickersHeroCreateBtn')?.focus();
      }

      function openNewPack() {
        if (!getToken()) {
          showLogin();
          return;
        }
        manageLoadSequence += 1;
        managedPack = null;
        creatingPack = true;
        selectedFile = null;
        setManageError('');
        manageModal.hidden = false;
        manageModal.setAttribute('aria-hidden', 'false');
        renderNewPack();
        document.getElementById('stickersManagePackTitle')?.focus();
      }

      function showApiError(error, messagePrefix, errorTarget) {
        if (error.status === 401) {
          closeManageModal();
          showLogin();
          return;
        }
        if (errorTarget) errorTarget(error.message || messagePrefix);
        else notify(messagePrefix + (error.message ? ': ' + error.message : ''), 'error');
      }

      function renderNewPack() {
        var title = document.getElementById('stickersManageTitle');
        var details = document.getElementById('stickersManageDetails');
        var packTitle = document.getElementById('stickersManagePackTitle');
        var description = document.getElementById('stickersManagePackDescription');
        var meta = document.getElementById('stickersManageMeta');
        var hint = document.getElementById('stickersManageHint');
        var rejection = document.getElementById('stickersManageRejection');
        var stickerGrid = document.getElementById('stickersManageGrid');
        var upload = document.getElementById('stickersManageUpload');
        var footer = document.getElementById('stickersManageFooter');
        if (title) title.textContent = 'Новый набор стикеров';
        if (details) details.hidden = false;
        if (packTitle) packTitle.value = '';
        if (description) description.value = '';
        if (meta) meta.innerHTML = '';
        if (hint) {
          hint.textContent = 'Сначала создайте черновик, затем в этом же окне добавьте к нему стикеры.';
          hint.hidden = false;
        }
        if (rejection) rejection.hidden = true;
        if (stickerGrid) stickerGrid.innerHTML = '';
        if (upload) upload.hidden = true;
        if (footer) footer.innerHTML = '<button type="button" class="btn btn-secondary" data-stickers-manage-close>Закрыть</button>';
        var saveButton = document.getElementById('stickersManageSaveDetails');
        if (saveButton) {
          saveButton.disabled = false;
          saveButton.innerHTML = '<i class="fas fa-plus" aria-hidden="true"></i> Создать набор';
        }
      }

      function renderOwnPacks(query) {
        if (!mineGrid) return;
        var term = String(query || '').trim().toLowerCase();
        var packs = ownPacks.filter(function (pack) {
          return !term || (String(pack.title || '') + ' ' + String(pack.description || '')).toLowerCase().includes(term);
        });
        if (mineCount) {
          mineCount.textContent = 'Мои наборы: ' + packs.length;
          mineCount.hidden = false;
        }
        if (!packs.length) {
          mineGrid.innerHTML = '<div class="stickers-manage-empty">' +
            (ownPacks.length ? 'По этому запросу наборы не найдены.' : 'У вас пока нет наборов. Создайте первый набор кнопкой выше.') +
            '</div>';
          return;
        }
        var labels = { draft: 'Черновик', pending: 'На модерации', approved: 'Опубликован', rejected: 'Отклонён' };
        mineGrid.innerHTML = packs.map(function (pack) {
          var preview = (pack.stickers || []).slice(0, 4).map(function (sticker) {
            return '<img src="' + escapeHtml(sticker.fileUrl) + '" alt="' + escapeHtml(sticker.alias) + '">';
          }).join('');
          return '<button type="button" class="sst-card stickers-owned-pack" data-open-own-pack="' + escapeHtml(pack.id) + '">' +
            '<span class="stickers-owned-head"><span class="stickers-owned-title">' + escapeHtml(pack.title) + '</span>' +
            '<span class="stickers-status-badge ' + escapeHtml(pack.status) + '">' + escapeHtml(labels[pack.status] || pack.status) + '</span></span>' +
            '<span class="stickers-owned-description">' + escapeHtml(pack.description || 'Без описания') + '</span>' +
            '<span class="stickers-owned-preview">' + (preview || '<span>Стикеров пока нет</span>') + '</span>' +
            '<span class="stickers-owned-meta"><span>' + Number(pack.stickersCount || 0) + ' стик.</span><span>Открыть управление <i class="fas fa-arrow-right" aria-hidden="true"></i></span></span>' +
            '</button>';
        }).join('');
      }

      async function loadOwnPacks() {
        if (!mineGrid) return;
        var sequence = ++ownLoadSequence;
        mineGrid.innerHTML = '<div class="stickers-manage-empty">Загружаем ваши наборы…</div>';
        try {
          var packs = await apiRequest('/api/stickers/mine');
          if (sequence !== ownLoadSequence) return;
          ownPacks = Array.isArray(packs) ? packs : [];
          renderOwnPacks(searchEl ? searchEl.value : '');
        } catch (error) {
          if (sequence !== ownLoadSequence) return;
          if (error.status === 401) {
            showLogin();
            mineGrid.innerHTML = '<div class="stickers-manage-empty">Войдите в аккаунт, чтобы увидеть свои наборы.</div>';
            return;
          }
          mineGrid.innerHTML = '<div class="stickers-manage-empty">Не удалось загрузить ваши наборы: ' + escapeHtml(error.message) + '</div>';
          if (mineCount) mineCount.hidden = true;
        }
      }

      function renderManagedPack(pack) {
        var title = document.getElementById('stickersManageTitle');
        var details = document.getElementById('stickersManageDetails');
        var packTitle = document.getElementById('stickersManagePackTitle');
        var description = document.getElementById('stickersManagePackDescription');
        var meta = document.getElementById('stickersManageMeta');
        var hint = document.getElementById('stickersManageHint');
        var rejection = document.getElementById('stickersManageRejection');
        var stickerGrid = document.getElementById('stickersManageGrid');
        var upload = document.getElementById('stickersManageUpload');
        var footer = document.getElementById('stickersManageFooter');
        if (!title || !meta || !stickerGrid || !footer) return;

        var labels = { draft: 'Черновик', pending: 'На модерации', approved: 'Опубликован', rejected: 'Отклонён' };
        title.textContent = pack.title;
        if (details) details.hidden = !pack.isOwn;
        if (packTitle) packTitle.value = pack.title || '';
        if (description) description.value = pack.description || '';
        var saveButton = document.getElementById('stickersManageSaveDetails');
        if (saveButton) {
          saveButton.disabled = false;
          saveButton.innerHTML = '<i class="fas fa-floppy-disk" aria-hidden="true"></i> Сохранить название и описание';
        }
        meta.innerHTML = '<span class="stickers-status-badge ' + escapeHtml(pack.status) + '">' +
          escapeHtml(labels[pack.status] || pack.status) + '</span><span>Автор: ' +
          escapeHtml(pack.authorName || '') + '</span><span>Стикеров: ' +
          Number((pack.stickers || []).length) + '</span>' +
          (pack.createdAt ? '<span>Создан: ' + escapeHtml(new Date(pack.createdAt).toLocaleDateString('ru-RU')) + '</span>' : '');

        var hints = {
          draft: 'Черновик виден только вам. Добавьте стикеры и нажмите «Опубликовать», чтобы отправить набор на проверку.',
          pending: 'Набор отправлен на проверку. Вы можете вернуть его в черновики, чтобы продолжить редактирование.',
          approved: 'Набор опубликован и доступен сообществу. Изменения вступят в силу сразу.',
          rejected: 'Исправьте набор с учётом причины отклонения и отправьте его повторно.'
        };
        hint.textContent = hints[pack.status] || '';
        hint.hidden = !hint.textContent;
        rejection.textContent = pack.status === 'rejected' && pack.rejectReason
          ? 'Причина отклонения: ' + pack.rejectReason
          : '';
        rejection.hidden = !rejection.textContent;

        var stickers = Array.isArray(pack.stickers) ? pack.stickers : [];
        stickerGrid.innerHTML = stickers.length ? stickers.map(function (sticker) {
          var shortcode = ':' + pack.slug + ':' + sticker.alias + ':';
          return '<div class="stickers-manage-tile" data-shortcode="' + escapeHtml(shortcode) + '" title="Нажмите, чтобы скопировать ' + escapeHtml(shortcode) + '">' +
            '<img src="' + escapeHtml(sticker.fileUrl) + '" alt="' + escapeHtml(sticker.alias) + '">' +
            '<span>' + escapeHtml(sticker.alias) + '</span>' +
            '<button type="button" class="stickers-manage-remove" data-remove-sticker="' + escapeHtml(sticker.id) + '" aria-label="Удалить стикер ' + escapeHtml(sticker.alias) + '">&times;</button>' +
            '</div>';
        }).join('') : '<div class="stickers-manage-empty">В наборе пока нет стикеров</div>';

        if (upload) upload.hidden = !pack.isOwn;
        var statusAction = '';
        if (pack.status === 'draft') {
          statusAction = '<button type="button" class="btn btn-primary" data-manage-action="publish"' +
            (stickers.length ? '' : ' disabled title="Добавьте хотя бы один стикер"') +
            '><i class="fas fa-paper-plane" aria-hidden="true"></i> Опубликовать</button>';
        } else if (pack.status === 'pending') {
          statusAction = '<button type="button" class="btn btn-secondary" data-manage-action="unpublish"><i class="fas fa-file-pen" aria-hidden="true"></i> Вернуть в черновики</button>';
        } else if (pack.status === 'rejected') {
          statusAction = '<button type="button" class="btn btn-primary" data-manage-action="resubmit"><i class="fas fa-rotate-right" aria-hidden="true"></i> Отправить повторно</button>';
        }
        footer.innerHTML = statusAction +
          '<button type="button" class="btn btn-danger" data-manage-action="delete-pack"><i class="fas fa-trash" aria-hidden="true"></i> Удалить набор</button>' +
          '<button type="button" class="btn btn-secondary" data-stickers-manage-close>Закрыть</button>';
        var fileInput = document.getElementById('stickersManageFile');
        var aliasInput = document.getElementById('stickersManageAlias');
        var fileName = document.getElementById('stickersManageFileName');
        if (fileInput) fileInput.value = '';
        if (aliasInput) aliasInput.value = '';
        if (fileName) fileName.textContent = 'Выбрать файл';
        selectedFile = null;
        setManageError('');
      }

      async function openManagedPack(packId) {
        if (!manageModal) return;
        var sequence = ++manageLoadSequence;
        managedPack = null;
        creatingPack = false;
        selectedFile = null;
        setManageError('');
        manageModal.hidden = false;
        manageModal.setAttribute('aria-hidden', 'false');
        var title = document.getElementById('stickersManageTitle');
        var meta = document.getElementById('stickersManageMeta');
        var stickerGrid = document.getElementById('stickersManageGrid');
        if (title) title.textContent = 'Загрузка набора…';
        if (meta) meta.textContent = '';
        if (stickerGrid) stickerGrid.innerHTML = '<div class="stickers-manage-empty">Загружаем стикеры…</div>';
        try {
          var pack = await apiRequest('/api/stickers/packs/' + encodeURIComponent(packId));
          if (sequence !== manageLoadSequence) return;
          if (!pack.isOwn) throw new Error('Управлять можно только собственными наборами.');
          managedPack = pack;
          renderManagedPack(pack);
          document.getElementById('stickersManageAlias')?.focus();
        } catch (error) {
          if (sequence !== manageLoadSequence) return;
          if (error.status === 401) {
            closeManageModal();
            showLogin();
            return;
          }
          setManageError('Не удалось открыть набор: ' + (error.message || 'ошибка запроса'));
          if (title) title.textContent = 'Ошибка загрузки';
        }
      }

      async function refreshManagedPack() {
        if (!managedPack) return;
        var packId = managedPack.id;
        var sequence = ++manageLoadSequence;
        try {
          var pack = await apiRequest('/api/stickers/packs/' + encodeURIComponent(packId));
          if (sequence !== manageLoadSequence) return;
          if (!pack.isOwn) throw new Error('Управлять можно только собственными наборами.');
          managedPack = pack;
          renderManagedPack(pack);
        } catch (error) {
          if (sequence !== manageLoadSequence) return;
          showApiError(error, 'Не удалось обновить набор', setManageError);
        }
      }

      async function uploadSticker() {
        if (!managedPack || manageBusy) return;
        var aliasInput = document.getElementById('stickersManageAlias');
        var alias = (aliasInput?.value || '').trim();
        if (!selectedFile) {
          setManageError('Выберите файл стикера.');
          return;
        }
        if (!alias) {
          setManageError('Укажите имя стикера латиницей или цифрами.');
          aliasInput?.focus();
          return;
        }
        if (selectedFile.size > 15 * 1024 * 1024) {
          setManageError('Размер файла не должен превышать 15 МБ.');
          return;
        }

        manageBusy = true;
        var button = document.getElementById('stickersManageUploadBtn');
        if (button) {
          button.disabled = true;
          button.textContent = 'Загружаем…';
        }
        setManageError('');
        try {
          var formData = new FormData();
          formData.append('sticker', selectedFile);
          formData.append('alias', alias);
          await apiRequest('/api/stickers/packs/' + encodeURIComponent(managedPack.id) + '/stickers', 'POST', formData);
          selectedFile = null;
          var fileInput = document.getElementById('stickersManageFile');
          var fileName = document.getElementById('stickersManageFileName');
          if (fileInput) fileInput.value = '';
          if (fileName) fileName.textContent = 'Выбрать файл';
          notify('Стикер добавлен в набор.', 'success');
          await refreshManagedPack();
          await loadOwnPacks();
        } catch (error) {
          showApiError(error, 'Не удалось загрузить стикер', setManageError);
        } finally {
          manageBusy = false;
          var uploadButton = document.getElementById('stickersManageUploadBtn');
          if (uploadButton) {
            uploadButton.disabled = false;
            uploadButton.innerHTML = '<i class="fas fa-upload" aria-hidden="true"></i> Добавить';
          }
        }
      }

      async function savePackDetails() {
        if (manageBusy) return;
        var titleInput = document.getElementById('stickersManagePackTitle');
        var descriptionInput = document.getElementById('stickersManagePackDescription');
        var title = (titleInput?.value || '').trim();
        var description = (descriptionInput?.value || '').trim();
        if (!title) {
          setManageError('Введите название набора.');
          titleInput?.focus();
          return;
        }

        manageBusy = true;
        var saveButton = document.getElementById('stickersManageSaveDetails');
        if (saveButton) {
          saveButton.disabled = true;
          saveButton.textContent = creatingPack ? 'Создаём…' : 'Сохраняем…';
        }
        setManageError('');
        try {
          if (creatingPack) {
            var created = await apiRequest('/api/stickers/packs', 'POST', {
              title: title,
              description: description
            });
            creatingPack = false;
            notify('Черновик создан. Теперь добавьте стикеры в этом окне.', 'success');
            await window.SiteStickers.showMineAndOpen(created.id);
          } else if (managedPack) {
            await apiRequest('/api/stickers/packs/' + encodeURIComponent(managedPack.id), 'PUT', {
              title: title,
              description: description
            });
            notify('Название и описание сохранены.', 'success');
            await refreshManagedPack();
            await loadOwnPacks();
          }
        } catch (error) {
          showApiError(error, 'Не удалось сохранить данные набора', setManageError);
        } finally {
          manageBusy = false;
          var button = document.getElementById('stickersManageSaveDetails');
          if (button && creatingPack) {
            button.disabled = false;
            button.innerHTML = '<i class="fas fa-plus" aria-hidden="true"></i> Создать набор';
          } else if (button) {
            button.disabled = false;
            button.innerHTML = '<i class="fas fa-floppy-disk" aria-hidden="true"></i> Сохранить название и описание';
          }
        }
      }

      async function runManageAction(action, stickerId) {
        if (!managedPack || manageBusy) return;
        var packId = managedPack.id;
        if (action === 'delete-sticker' || action === 'delete-pack') {
          var message = action === 'delete-pack'
            ? 'Удалить набор «' + managedPack.title + '» вместе со всеми стикерами? Это необратимо.'
            : 'Удалить этот стикер из набора?';
          var confirmed = typeof window.showConfirm === 'function'
            ? await window.showConfirm(message, {
              title: action === 'delete-pack' ? 'Удалить набор?' : 'Удалить стикер?',
              confirmLabel: 'Удалить',
              danger: true
            })
            : window.confirm(message);
          if (!confirmed) return;
        }

        var path = '/api/stickers/packs/' + encodeURIComponent(packId);
        var method = 'POST';
        if (action === 'delete-pack') {
          method = 'DELETE';
        } else if (action === 'delete-sticker') {
          path = '/api/stickers/stickers/' + encodeURIComponent(stickerId);
          method = 'DELETE';
        } else if (action === 'publish' || action === 'unpublish' || action === 'resubmit') {
          path += '/' + action;
        } else {
          return;
        }

        manageBusy = true;
        setManageError('');
        manageModal?.querySelectorAll('button').forEach(function (button) { button.disabled = true; });
        try {
          await apiRequest(path, method);
          if (action === 'delete-pack') {
            closeManageModal();
            notify('Набор удалён.', 'success');
            await loadOwnPacks();
            return;
          }
          var messages = {
            'delete-sticker': 'Стикер удалён.',
            publish: 'Набор отправлен на модерацию.',
            unpublish: 'Набор возвращён в черновики.',
            resubmit: 'Набор повторно отправлен на модерацию.'
          };
          notify(messages[action], 'success');
          await refreshManagedPack();
          await loadOwnPacks();
        } catch (error) {
          showApiError(error, 'Не удалось выполнить действие', setManageError);
        } finally {
          manageBusy = false;
          manageModal?.querySelectorAll('button').forEach(function (button) { button.disabled = false; });
        }
      }

      function onManageClick(event) {
        var target = event.target;
        var closeButton = target.closest && target.closest('[data-stickers-manage-close]');
        if (closeButton || target === manageModal) {
          closeManageModal();
          return;
        }
        var pickButton = target.closest && target.closest('[data-stickers-upload-pick]');
        if (pickButton) {
          document.getElementById('stickersManageFile')?.click();
          return;
        }
        var removeButton = target.closest && target.closest('[data-remove-sticker]');
        if (removeButton) {
          runManageAction('delete-sticker', removeButton.dataset.removeSticker);
          return;
        }
        var shortcodeTile = target.closest && target.closest('[data-shortcode]');
        if (shortcodeTile) {
          var shortcode = shortcodeTile.dataset.shortcode;
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(shortcode)
              .then(function () { notify('Шорткод ' + shortcode + ' скопирован.', 'success'); })
              .catch(function () { notify(shortcode, 'info'); });
          } else {
            notify(shortcode, 'info');
          }
          return;
        }
        var actionButton = target.closest && target.closest('[data-manage-action]');
        if (actionButton) runManageAction(actionButton.dataset.manageAction);
      }

      function onFileChange(event) {
        if (event.target.id !== 'stickersManageFile') return;
        selectedFile = event.target.files && event.target.files[0] || null;
        var fileName = document.getElementById('stickersManageFileName');
        if (fileName) fileName.textContent = selectedFile ? selectedFile.name : 'Выбрать файл';
        setManageError('');
      }

      function onMineGridClick(event) {
        var button = event.target.closest && event.target.closest('[data-open-own-pack]');
        if (button) openManagedPack(button.dataset.openOwnPack);
      }

      function onHeroCreateClick(event) {
        event.preventDefault();
        openNewPack();
      }

      function onChipClick(event) {
        var chip = event.currentTarget;
        var filter = chip.dataset.filter || 'all';
        if ((filter === 'subscribed' || filter === 'own') && !getToken()) {
          showLogin();
          return;
        }

        activeFilter = filter;
        filterChips.forEach(function (item) {
          item.classList.toggle('active', item === chip);
        });
        var showMine = filter === 'own';
        if (grid) grid.hidden = showMine;
        if (emptyEl) emptyEl.hidden = showMine;
        if (mineGrid) mineGrid.hidden = !showMine;
        if (mineCount) mineCount.hidden = !showMine;
        if (statusLine) statusLine.hidden = showMine;

        if (showMine) {
          window.stickerStore.setFilter('all');
          loadOwnPacks();
        } else {
          window.stickerStore.setFilter(filter);
        }
      }

      function onMineSearch() {
        if (activeFilter !== 'own') return;
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(function () {
          renderOwnPacks(searchEl ? searchEl.value : '');
        }, 120);
      }

      function onAuthChanged() {
        if (activeFilter === 'own' && getToken()) {
          loadOwnPacks();
          return;
        }
        if (activeFilter === 'own') {
          closeManageModal();
          activeFilter = 'all';
          ownPacks = [];
          if (grid) grid.hidden = false;
          if (emptyEl) emptyEl.hidden = false;
          if (mineGrid) mineGrid.hidden = true;
          if (mineCount) mineCount.hidden = true;
          if (statusLine) statusLine.hidden = false;
          filterChips.forEach(function (chip) { chip.classList.toggle('active', chip.dataset.filter === 'all'); });
        }
        if (window.stickerStore && typeof window.stickerStore.refresh === 'function') window.stickerStore.refresh();
      }

      filterChips.forEach(function (chip) { chip.addEventListener('click', onChipClick); });
      document.getElementById('stickersHeroCreateBtn')?.addEventListener('click', onHeroCreateClick);
      mineGrid?.addEventListener('click', onMineGridClick);
      manageModal?.addEventListener('click', onManageClick);
      manageModal?.addEventListener('change', onFileChange);
      document.getElementById('stickersManageUploadBtn')?.addEventListener('click', uploadSticker);
      document.getElementById('stickersManageSaveDetails')?.addEventListener('click', savePackDetails);
      searchEl?.addEventListener('input', onMineSearch);
      window.addEventListener('authChanged', onAuthChanged);

      var onStorage = function (event) {
        if (event.key === 'alltell_auth_token') onAuthChanged();
      };
      var onManageKeydown = function (event) {
        if (event.key === 'Escape' && manageModal && !manageModal.hidden) closeManageModal();
      };
      window.addEventListener('storage', onStorage);
      window.addEventListener('keydown', onManageKeydown);

      window.stickerStore.mountPage({
        grid: grid,
        searchEl: searchEl,
        emptyEl: emptyEl,
        countEl: countEl,
        filter: 'all'
      });

      this.showMineAndOpen = async function (packId) {
        if (!getToken()) {
          showLogin();
          return;
        }
        var ownChip = document.querySelector('.stickers-filter-chip[data-filter="own"]');
        if (ownChip) {
          activeFilter = 'own';
          filterChips.forEach(function (chip) { chip.classList.toggle('active', chip === ownChip); });
          if (grid) grid.hidden = true;
          if (emptyEl) emptyEl.hidden = true;
          if (mineGrid) mineGrid.hidden = false;
          if (mineCount) mineCount.hidden = false;
          if (statusLine) statusLine.hidden = true;
          window.stickerStore.setFilter('all');
          await loadOwnPacks();
        }
        if (packId != null) await openManagedPack(packId);
      };
      this.openNewPack = openNewPack;

      return function cleanup() {
        filterChips.forEach(function (chip) { chip.removeEventListener('click', onChipClick); });
        document.getElementById('stickersHeroCreateBtn')?.removeEventListener('click', onHeroCreateClick);
        mineGrid?.removeEventListener('click', onMineGridClick);
        manageModal?.removeEventListener('click', onManageClick);
        manageModal?.removeEventListener('change', onFileChange);
        document.getElementById('stickersManageUploadBtn')?.removeEventListener('click', uploadSticker);
        document.getElementById('stickersManageSaveDetails')?.removeEventListener('click', savePackDetails);
        searchEl?.removeEventListener('input', onMineSearch);
        window.removeEventListener('authChanged', onAuthChanged);
        window.removeEventListener('storage', onStorage);
        window.removeEventListener('keydown', onManageKeydown);
        window.clearTimeout(searchTimer);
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
