/**
 * WeKeepIt - Main Application Controller
 */

(function () {
  'use strict';

  // State
  let cards = [];
  let currentTab = 'all'; // 'all', 'pinned', 'reminders', 'checklist'
  let currentDensity = 'normal'; // 'normal', 'compact', 'free'
  // Free Canvas Mode State & Card Positions (Posisi bebas & acak)
  let cardPositions = {};
  try {
    const savedPos = localStorage.getItem('wekeepit_canvas_positions');
    if (savedPos) cardPositions = JSON.parse(savedPos);
  } catch (e) { cardPositions = {}; }

  function saveCardPositions() {
    localStorage.setItem('wekeepit_canvas_positions', JSON.stringify(cardPositions));
  }

  let highestZIndex = 20;

  let searchQuery = '';
  let isServerAvailable = false;
  let activeAlertCard = null;

  // V2 Domain & Search State
  let currentDomain = 'board'; // 'board', 'myboard', 'kanban', 'documents', 'search'
  let myCards = []; // Private per-user board cards (/api/my-cards)
  let editingIsPersonal = false;
  let searchScope = 'all'; // 'all', 'board', 'documents'
  let searchMode = 'all_terms'; // 'all_terms', 'exact'
  let searchResults = { items: [], total: 0, page: 1, limit: 10, totalPages: 1 };
  let searchDebounceTimer = null;
  let foldersList = [];
  let indexedDocsList = [];
  let currentVaultSubPath = '';
  let currentVaultListing = { folders: [], files: [] };

  // --- FILE EXPLORER STATE (Detail, Tree, Card) ---
  let explorerViewMode = 'detail'; // 'detail', 'tree', 'card'
  let explorerSearchQuery = '';
  let explorerSortKey = 'name'; // 'name', 'type', 'size', 'chunks'
  let explorerSortAsc = true;
  let explorerCurrentPath = '';

  let statusPollTimer = null;

  // Instances
  const metaEngine = new MetadataEngine();
  const docEngine = new DocumentEngine();
  const reminderService = new ReminderService(
    handleReminderTriggered,
    handleCardUpdated
  );

  // DOM Elements
  const searchInput = document.getElementById('searchInput');
  const clearSearchBtn = document.getElementById('clearSearchBtn');
  const tidyUpBtn = document.getElementById('tidyUpBtn');
  const tagChipsContainer = document.getElementById('tagChipsContainer');
  const cardsGrid = document.getElementById('cardsGrid');
  const pinnedGrid = document.getElementById('pinnedGrid');
  const pinnedSection = document.getElementById('pinnedSection');
  const cardsSection = document.getElementById('cardsSection');
  const cardsSectionTitle = document.getElementById('cardsSectionTitle');
  const filterNotice = document.getElementById('filterNotice');
  const filterQueryDisplay = document.getElementById('filterQueryDisplay');
  const resetFilterBtn = document.getElementById('resetFilterBtn');
  const emptyState = document.getElementById('emptyState');
  const emptyDesc = document.getElementById('emptyDesc');
  const syncStatus = document.getElementById('syncStatus');

  // Tab counts
  const countAll = document.getElementById('countAll');
  const countPinned = document.getElementById('countPinned');
  const countDocuments = document.getElementById('countDocuments');
  const countReminders = document.getElementById('countReminders');
  const countChecklist = document.getElementById('countChecklist');
  const pinnedBadge = document.getElementById('pinnedBadge');
  const cardsBadge = document.getElementById('cardsBadge');

  // Kanban DOM Elements & Schema
  const tabDomainKanban = document.getElementById('tabDomainKanban');
  const kanbanView = document.getElementById('kanbanView');
  const kanbanBoardContainer = document.getElementById('kanbanBoardContainer');
  const countKanbanFlow = document.getElementById('countKanbanFlow');
  const kanbanTotalBadge = document.getElementById('kanbanTotalBadge');
  const newKanbanTaskBtn = document.getElementById('newKanbanTaskBtn');
  const emptyKanbanActionBtn = document.getElementById('emptyKanbanActionBtn');
  const kanbanEmptyState = document.getElementById('kanbanEmptyState');
  const targetBoardNoticeBtn = document.getElementById('targetBoardNoticeBtn');
  const targetBoardKanbanBtn = document.getElementById('targetBoardKanbanBtn');
  const formStatusRow = document.getElementById('formStatusRow');
  const formStatus = document.getElementById('formStatus');
  const formPriority = document.getElementById('formPriority');

  const PRIORITY_LEVELS = {
    urgent: { id: 'urgent', key: 'Urgent', label: '🔥 Urgent (P0)', shortLabel: '🔥 Urgent', color: '#ef4444' },
    high: { id: 'high', key: 'High', label: '⚡ High (P1)', shortLabel: '⚡ High', color: '#f97316' },
    medium: { id: 'medium', key: 'Medium', label: '📌 Medium (P2)', shortLabel: '📌 Medium', color: '#f59e0b' },
    low: { id: 'low', key: 'Low', label: '☕ Low (P3)', shortLabel: '☕ Low', color: '#94a3b8' }
  };

  function getCardPriority(card) {
    if (!card) return null;
    const raw = card.priority || (card.metadata && (card.metadata.priority || card.metadata.prioritas));
    if (!raw) return null;
    const str = String(raw).trim().toLowerCase();
    if (/urgent|critical|kritis|p0/i.test(str)) return PRIORITY_LEVELS.urgent;
    if (/high|tinggi|p1/i.test(str)) return PRIORITY_LEVELS.high;
    if (/medium|sedang|p2/i.test(str)) return PRIORITY_LEVELS.medium;
    if (/low|rendah|p3/i.test(str)) return PRIORITY_LEVELS.low;
    return null;
  }

  // Workflow Sub-Views State & Elements (Kanban / Timeline / Calendar / Table)
  let currentWorkflowView = 'kanban'; // 'kanban', 'timeline', 'calendar', 'table'
  let timelineWindowStart = new Date();
  timelineWindowStart.setDate(timelineWindowStart.getDate() - 3);
  let calendarCurrentDate = new Date();
  let tableSortKey = 'title';
  let tableSortDirection = 'asc';
  let tableFilterText = '';

  const workflowViewToggle = document.getElementById('workflowViewToggle');
  const kanbanSectionWrap = document.getElementById('kanbanSectionWrap');
  const timelineSectionWrap = document.getElementById('timelineSectionWrap');
  const calendarSectionWrap = document.getElementById('calendarSectionWrap');
  const tableSectionWrap = document.getElementById('tableSectionWrap');
  const tableTotalCount = document.getElementById('tableTotalCount');
  const tableQuickFilter = document.getElementById('tableQuickFilter');
  const flowTableBody = document.getElementById('flowTableBody');
  const timelineGanttWrapper = document.getElementById('timelineGanttWrapper');
  const timelineRangeLabel = document.getElementById('timelineRangeLabel');
  const timelinePrevBtn = document.getElementById('timelinePrevBtn');
  const timelineTodayBtn = document.getElementById('timelineTodayBtn');
  const timelineNextBtn = document.getElementById('timelineNextBtn');
  const calendarGridContainer = document.getElementById('calendarGridContainer');
  const calendarMonthLabel = document.getElementById('calendarMonthLabel');
  const calendarPrevMonthBtn = document.getElementById('calendarPrevMonthBtn');
  const calendarTodayBtn = document.getElementById('calendarTodayBtn');
  const calendarNextMonthBtn = document.getElementById('calendarNextMonthBtn');
  const formDateRangeRow = document.getElementById('formDateRangeRow');
  const formStartDate = document.getElementById('formStartDate');
  const formDueDate = document.getElementById('formDueDate');

  const KANBAN_COLUMNS = [
    { id: 'backlog', label: 'Backlog', icon: '📥', color: '#64748b' },
    { id: 'todo', label: 'To Do', icon: '📋', color: '#f59e0b' },
    { id: 'in_progress', label: 'In Progress', icon: '⚡', color: '#3b82f6' },
    { id: 'review', label: 'Review', icon: '🔍', color: '#8b5cf6' },
    { id: 'done', label: 'Selesai', icon: '✅', color: '#10b981' }
  ];

  function isKanbanTask(card) {
    return Boolean(card && card.status && ['backlog', 'todo', 'in_progress', 'review', 'done'].includes(card.status));
  }

  // V2 Domain & Navigation DOM Elements
  const tabDomainBoard = document.getElementById('tabDomainBoard');
  const tabDomainDocs = document.getElementById('tabDomainDocs');
  const tabDomainSearch = document.getElementById('tabDomainSearch');
  const countSearchResults = document.getElementById('countSearchResults');
  const boardView = document.getElementById('boardView');
  const documentsView = document.getElementById('documentsView');
  const searchResultsView = document.getElementById('searchResultsView');
  const searchScopeSelect = document.getElementById('searchScopeSelect');
  const searchModeSelect = document.getElementById('searchModeSelect');
  const boardFilterTabs = document.getElementById('boardFilterTabs');
  const viewDensityToggle = document.getElementById('viewDensityToggle');

  // Documents View DOM Elements
  const statFoldersCount = document.getElementById('statFoldersCount');
  const statDocsCount = document.getElementById('statDocsCount');
  const statChunksCount = document.getElementById('statChunksCount');
  const statIndexerBadge = document.getElementById('statIndexerBadge');
  const statIndexerStatusText = document.getElementById('statIndexerStatusText');
  const indexingProgressBanner = document.getElementById('indexingProgressBanner');
  const progressCounterText = document.getElementById('progressCounterText');
  const progressBarFill = document.getElementById('progressBarFill');
  const progressFilenameText = document.getElementById('progressFilenameText');
  const foldersGrid = document.getElementById('foldersGrid');
  const foldersEmptyNotice = document.getElementById('foldersEmptyNotice');
  const indexedFilesTableBody = document.getElementById('indexedFilesTableBody');
  const indexedFilesBadge = document.getElementById('indexedFilesBadge');
  const addFolderBtn = document.getElementById('addFolderBtn');
  const reindexAllBtn = document.getElementById('reindexAllBtn');

  // Folder Modal DOM Elements
  const folderModal = document.getElementById('folderModal');
  const addFolderForm = document.getElementById('addFolderForm');
  const folderPathInput = document.getElementById('folderPathInput');
  const folderRecursiveCheck = document.getElementById('folderRecursiveCheck');
  const folderExclusionsInput = document.getElementById('folderExclusionsInput');
  const closeFolderModal = document.getElementById('closeFolderModal');
  const cancelFolderModal = document.getElementById('cancelFolderModal');

  // Search Results DOM Elements
  const searchSummaryText = document.getElementById('searchSummaryText');
  const searchResultsList = document.getElementById('searchResultsList');
  const searchPaginationBar = document.getElementById('searchPaginationBar');
  const prevPageBtn = document.getElementById('prevPageBtn');
  const nextPageBtn = document.getElementById('nextPageBtn');
  const paginationInfo = document.getElementById('paginationInfo');

  // Modals
  const cardModal = document.getElementById('cardModal');
  const cardModalTitle = document.getElementById('cardModalTitle');
  const cardForm = document.getElementById('cardForm');
  const cardTypeSelect = document.getElementById('cardTypeSelect');
  const editCardId = document.getElementById('editCardId');
  const formTitle = document.getElementById('formTitle');
  const formPinned = document.getElementById('formPinned');
  const formContent = document.getElementById('formContent');
  const formTags = document.getElementById('formTags');
  const tagSuggestions = document.getElementById('tagSuggestions');
  const colorPickerPalette = document.getElementById('colorPickerPalette');
  const metadataFieldsContainer = document.getElementById('metadataFieldsContainer');
  const checklistItemsList = document.getElementById('checklistItemsList');
  const newChecklistText = document.getElementById('newChecklistText');
  const addChecklistBtn = document.getElementById('addChecklistBtn');
  const checklistCountPreview = document.getElementById('checklistCountPreview');
  const reminderDateTime = document.getElementById('reminderDateTime');
  const reminderRepeat = document.getElementById('reminderRepeat');

  // Document Vault DOM Elements
  const toggleAttachments = document.getElementById('toggleAttachments');
  const attachmentsCountPreview = document.getElementById('attachmentsCountPreview');
  const attachmentDropZone = document.getElementById('attachmentDropZone');
  const documentFileInput = document.getElementById('documentFileInput');
  const triggerDocUploadBtn = document.getElementById('triggerDocUploadBtn');
  const attachmentExtractingIndicator = document.getElementById('attachmentExtractingIndicator');
  const extractingStatusText = document.getElementById('extractingStatusText');
  const attachmentsEditorList = document.getElementById('attachmentsEditorList');

  // Document Viewer Modal DOM Elements
  const docViewerModal = document.getElementById('docViewerModal');
  const docViewerTitle = document.getElementById('docViewerTitle');
  const docViewerIcon = document.getElementById('docViewerIcon');
  const docViewerMeta = document.getElementById('docViewerMeta');
  const docViewerContent = document.getElementById('docViewerContent');
  const closeDocViewerModal = document.getElementById('closeDocViewerModal');
  const closeDocViewerModalBtn = document.getElementById('closeDocViewerModalBtn');
  const copyDocTextBtn = document.getElementById('copyDocTextBtn');
  const downloadDocFileBtn = document.getElementById('downloadDocFileBtn');
  let activeViewerDoc = null;

  const schemaModal = document.getElementById('schemaModal');

  // Archive & Trash Bin Modal DOM Elements (Soft Delete)
  const archiveModal = document.getElementById('archiveModal');
  const archiveModalBtn = document.getElementById('archiveModalBtn');
  const closeArchiveModal = document.getElementById('closeArchiveModal');
  const closeArchiveModalBtn = document.getElementById('closeArchiveModalBtn');
  const archiveCountBadge = document.getElementById('archiveCountBadge');
  const archiveTotalBadge = document.getElementById('archiveTotalBadge');
  const archiveListContainer = document.getElementById('archiveListContainer');
  const emptyArchiveBtn = document.getElementById('emptyArchiveBtn');
  const schemaFieldsList = document.getElementById('schemaFieldsList');
  const dataModal = document.getElementById('dataModal');
  const reminderToast = document.getElementById('reminderToast');

  // --- MODAL OVERLAY HELPERS ---
  function showModalOverlay(modalEl) {
    if (!modalEl) return;
    modalEl.style.display = 'flex';
    modalEl.scrollTop = 0;
    const mb = modalEl.querySelector('.modal-body');
    if (mb) mb.scrollTop = 0;
    document.body.classList.add('modal-open');
  }

  function hideModalOverlay(modalEl) {
    if (!modalEl) return;
    modalEl.style.display = 'none';
    const anyOpen = document.querySelector('.modal-overlay[style*="display: flex"]');
    if (!anyOpen) {
      document.body.classList.remove('modal-open');
    }
  }

  function triggerStaticModal(modalEl) {
    if (!modalEl) return;
    const dialog = modalEl.querySelector('.modal-dialog');
    if (!dialog) return;
    dialog.classList.remove('modal-dialog-static-nudge');
    void dialog.offsetWidth;
    dialog.classList.add('modal-dialog-static-nudge');
  }

  // Form State
  let editingChecklist = [];
  let editingAttachments = [];
  let editingComments = [];
  let editingActivity = [];
  let editingImages = [];
  let selectedColor = '#6366f1';

  // --- SERVER & API HELPERS ---
  const API_BASE = (window.location.protocol.startsWith('http') && window.location.hostname !== 'wekeepit.local')
    ? window.location.origin
    : 'http://127.0.0.1:4321';

  function apiUrl(endpoint) {
    return API_BASE + endpoint;
  }

  // --- DYNAMIC METADATA LABELS HELPER ---
  function updateMetadataLabels() {
    const schema = metaEngine.getSchema();
    const fields = schema && Array.isArray(schema.fields) ? schema.fields : [];
    const fieldNames = fields.map(f => f.label || f.key).filter(Boolean);
    const suffix = fieldNames.length > 0 ? ` (${fieldNames.slice(0, 3).join(', ')}${fieldNames.length > 3 ? '...' : ''})` : '';

    const collapsibleTitle = document.querySelector('#toggleMetadataFields span');
    if (collapsibleTitle) {
      collapsibleTitle.textContent = `🔗 Metadata Kustom${suffix}`;
    }

    const linkOption = document.querySelector('#cardTypeSelect option[value="link"]');
    if (linkOption) {
      linkOption.textContent = `🔗 Metadata & Akses${suffix}`;
    }
  }

  // --- AUTHENTICATION & RBAC STATE (V2.4.0) ---
  let currentUser = null;
  let authEnabled = false;

  // --- MULTI-ASSIGNEE: TEAM ROSTER CACHE (V2.5.0) ---
  let teamRoster = []; // [{ username, displayName, role }]
  let myTasksFilterActive = false;

  async function loadTeamRoster() {
    if (!isServerAvailable) return;
    try {
      const res = await fetch(apiUrl('/api/auth/users'), { cache: 'no-store' });
      if (res.ok) {
        teamRoster = await res.json();
      }
    } catch (e) {
      // offline / no auth
    }
    updateMyTasksFilterBtn();
  }

  function updateMyTasksFilterBtn() {
    const btn = document.getElementById('myTasksFilterBtn');
    if (!btn) return;
    const shouldShow = authEnabled && currentUser && isServerAvailable && teamRoster.length > 1;
    btn.style.display = shouldShow ? 'flex' : 'none';
    btn.classList.toggle('btn-active-filter', myTasksFilterActive);
    btn.textContent = myTasksFilterActive ? '👤 Tugas Saya ✕' : '👤 Tugas Saya';
  }

  async function checkAuthStatus() {
    try {
      const res = await fetch(apiUrl('/api/auth/me'), { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        authEnabled = Boolean(data.authEnabled);
        if (authEnabled) {
          if (data.authenticated && data.user) {
            currentUser = data.user;
            applyUserSession(currentUser, true);
            hideAuthModal();
            return true;
          } else {
            currentUser = null;
            applyUserSession(null, false);
            showAuthModal();
            return false;
          }
        } else {
          // Desktop mode: zero-friction
          currentUser = data.user || { role: 'admin', username: 'local-owner', displayName: 'Pemilik Lokal' };
          applyUserSession(currentUser, false);
          hideAuthModal();
          return true;
        }
      }
    } catch (e) {
      console.warn('Auth check error (offline fallback):', e);
    }
    return true;
  }

  const UAM_TAB_META = [
    { key: 'board', label: 'Notice' },
    { key: 'myboard', label: 'MyBoard' },
    { key: 'kanban', label: 'Kanban' },
    { key: 'documents', label: 'Dokumen' },
    { key: 'search', label: 'Cari' },
    { key: 'wedocit', label: 'WeDocIt' },
    { key: 'werecordit', label: 'WeRecordIt' }
  ];

  const UAM_ROLE_DEFAULT_TABS = {
    admin: UAM_TAB_META.map(t => t.key),
    lead: UAM_TAB_META.map(t => t.key),
    editor: ['board', 'myboard', 'kanban', 'documents', 'search'],
    viewer: ['board', 'kanban', 'documents', 'search']
  };

  function getRoleDisplayLabel(role) {
    if (role === 'admin') return 'Admin';
    if (role === 'lead') return 'Lead / QA';
    if (role === 'editor') return 'Editor';
    return 'Viewer';
  }

  const DEFAULT_PROJECTS = ['General', 'AMS', 'WATCH', 'RMIS', 'CIMS', 'WIC'];
  let activeProjectFilter = 'all';

  function getAllowedProjectsForUser(user) {
    const raw = (user && Array.isArray(user.projects) && user.projects.length > 0) ? user.projects : ['*'];
    if (raw.includes('*') || (user && user.role === 'admin')) {
      const fromCards = cards.map(c => String(c.project || '').trim()).filter(Boolean);
      return Array.from(new Set([...DEFAULT_PROJECTS, ...fromCards]));
    }
    return Array.from(new Set(['General', ...raw]));
  }

  function populateProjectSelectors(user) {
    const allowed = getAllowedProjectsForUser(user);
    const filterEl = document.getElementById('projectFilterSelect');
    if (filterEl) {
      const prev = filterEl.value || activeProjectFilter || 'all';
      filterEl.innerHTML = `<option value="all">📂 Semua Projek</option>` +
        allowed.map(p => `<option value="${escapeHtml(p)}">📂 ${escapeHtml(p)}</option>`).join('');
      filterEl.value = (prev === 'all' || allowed.includes(prev)) ? prev : 'all';
      activeProjectFilter = filterEl.value;
    }
    const formProjEl = document.getElementById('formProject');
    if (formProjEl) {
      const prevForm = formProjEl.value || 'General';
      formProjEl.innerHTML = allowed.map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');
      formProjEl.value = allowed.includes(prevForm) ? prevForm : 'General';
    }
  }

  function applyUamTabAccess(user) {
    const allowed = (user && Array.isArray(user.allowedTabs))
      ? user.allowedTabs
      : (UAM_ROLE_DEFAULT_TABS[(user && user.role) || 'viewer'] || UAM_ROLE_DEFAULT_TABS.viewer);

    document.querySelectorAll('.domain-tab[data-domain]').forEach(tab => {
      const domain = tab.getAttribute('data-domain');
      if (domain === 'myboard') {
        tab.style.display = (authEnabled && user && allowed.includes('myboard')) ? 'inline-flex' : 'none';
        return;
      }
      if (!authEnabled) {
        tab.style.display = 'inline-flex';
        return;
      }
      tab.style.display = allowed.includes(domain) ? 'inline-flex' : 'none';
    });

    if (authEnabled && currentDomain && !allowed.includes(currentDomain)) {
      const fallback = allowed.find(t => t !== 'myboard') || 'board';
      switchDomain(fallback);
    }
  }

  function applyUserSession(user, showPill = true) {
    const pill = document.getElementById('authUserPill');
    const roleBadge = document.getElementById('authUserRoleBadge');
    const nameEl = document.getElementById('authUserName');
    const banner = document.getElementById('viewerBanner');

    document.body.classList.remove('role-admin', 'role-lead', 'role-editor', 'role-viewer');

    if (!user) {
      if (pill) pill.style.display = 'none';
      if (banner) banner.style.display = 'none';
      return;
    }

    const role = (user.role || 'viewer').toLowerCase();
    document.body.classList.add(`role-${role}`);

    if (pill) {
      if (showPill && authEnabled) {
        pill.style.display = 'inline-flex';
        if (roleBadge) {
          roleBadge.textContent = getRoleDisplayLabel(role);
          roleBadge.className = `auth-role-badge role-${role}`;
        }
        if (nameEl) {
          nameEl.textContent = user.displayName || user.username || 'Pengguna';
        }
        const mgmtBtn = document.getElementById('btnManageUsers');
        if (mgmtBtn) {
          mgmtBtn.style.display = role === 'admin' ? 'inline-block' : 'none';
        }
      } else {
        pill.style.display = 'none';
      }
    }

    if (banner) {
      banner.style.display = (authEnabled && role === 'viewer') ? 'flex' : 'none';
    }
    // Refresh roster & UAM tab visibility after session change
    loadTeamRoster();
    applyUamTabAccess(user);
    populateProjectSelectors(user);
    if (user && isServerAvailable) {
      initRealtimeSync();
      if (authEnabled) loadMyCards().then(() => renderMyBoard());
    } else if (!user && realtimeEventSource) {
      try { realtimeEventSource.close(); } catch (_) {}
      realtimeEventSource = null;
      myCards = [];
    }
  }

  function showAuthModal() {
    const modal = document.getElementById('authLoginModal');
    if (modal) {
      modal.style.display = 'flex';
      const userInput = document.getElementById('loginUsername');
      if (userInput) setTimeout(() => userInput.focus(), 100);
    }
  }

  function hideAuthModal() {
    const modal = document.getElementById('authLoginModal');
    if (modal) {
      modal.style.display = 'none';
    }
    const alertBox = document.getElementById('authLoginAlert');
    if (alertBox) {
      alertBox.style.display = 'none';
      alertBox.textContent = '';
    }
  }

  async function handleLogin(e) {
    if (e) e.preventDefault();
    const userInput = document.getElementById('loginUsername');
    const passInput = document.getElementById('loginPassword');
    const alertBox = document.getElementById('authLoginAlert');
    const submitBtn = document.getElementById('btnLoginSubmit');

    const username = (userInput ? userInput.value : '').trim();
    const password = passInput ? passInput.value : '';

    if (!username || !password) {
      if (alertBox) {
        alertBox.textContent = 'Harap masukkan username dan password.';
        alertBox.style.display = 'block';
      }
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Memverifikasi...';
    }

    try {
      const res = await fetch(apiUrl('/api/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        currentUser = data.user;
        applyUserSession(currentUser, true);
        hideAuthModal();
        if (passInput) passInput.value = '';
        await loadCards();
        renderAll();
      } else {
        if (alertBox) {
          alertBox.textContent = data.error || 'Username atau password salah.';
          alertBox.style.display = 'block';
        }
      }
    } catch (err) {
      if (alertBox) {
        alertBox.textContent = 'Gagal terhubung ke server autentikasi: ' + err.message;
        alertBox.style.display = 'block';
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>Masuk Sekarang ➔</span>';
      }
    }
  }

  async function handleLogout() {
    if (!confirm('Apakah Anda yakin ingin keluar dari akun ini?')) return;
    try {
      await fetch(apiUrl('/api/auth/logout'), { method: 'POST' });
    } catch {}
    currentUser = null;
    applyUserSession(null, false);
    showAuthModal();
  }

  // --- USER MANAGEMENT (ADMIN ONLY) ---
  function openUserMgmtModal() {
    const modal = document.getElementById('userManagementModal');
    if (modal) {
      modal.style.display = 'flex';
      loadUserList();
    }
  }

  function closeUserMgmtModal() {
    const modal = document.getElementById('userManagementModal');
    if (modal) {
      modal.style.display = 'none';
    }
    const alertBox = document.getElementById('addUserAlert');
    if (alertBox) {
      alertBox.style.display = 'none';
      alertBox.textContent = '';
    }
  }

  async function loadUserList() {
    const tbody = document.getElementById('userListTbody');
    const badge = document.getElementById('userCountBadge');
    if (!tbody) return;

    try {
      const res = await fetch(apiUrl('/api/auth/users'));
      if (res.ok) {
        const users = await res.json();
        if (badge) badge.textContent = `${users.length} Pengguna`;
        if (users.length === 0) {
          tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-muted); padding: 1.5rem;">Belum ada pengguna.</td></tr>`;
          return;
        }

        tbody.innerHTML = users.map(u => {
          const roleClass = `role-${u.role || 'viewer'}`;
          const roleLabel = u.role === 'admin'
            ? '👑 Admin'
            : (u.role === 'lead' ? '🛡️ Lead / QA' : (u.role === 'editor' ? '✏️ Editor' : '👁️ Viewer'));
          const isSelf = currentUser && currentUser.username === u.username;
          const userTabs = Array.isArray(u.allowedTabs)
            ? u.allowedTabs
            : (UAM_ROLE_DEFAULT_TABS[u.role] || UAM_ROLE_DEFAULT_TABS.viewer);
          const tabsHtml = UAM_TAB_META.map(t => {
            const active = userTabs.includes(t.key);
            const locked = u.role === 'admin';
            return `<button type="button" class="uam-tab-chip ${active ? 'active' : ''} ${locked ? 'locked' : ''}" data-username="${escapeHtml(u.username)}" data-tab="${t.key}" ${locked ? 'disabled title="Admin selalu memiliki akses penuh"' : 'title="Klik untuk toggle akses tab"'}>${active ? '✓ ' : ''}${t.label}</button>`;
          }).join('') + (u.hasCustomTabs && u.role !== 'admin'
            ? `<button type="button" class="uam-tab-chip uam-tab-reset" data-username="${escapeHtml(u.username)}" title="Kembalikan ke default role">↺ Default</button>`
            : '');

          const userProjects = Array.isArray(u.projects) && u.projects.length > 0 ? u.projects : ['*'];
          const isAllProjects = u.role === 'admin' || userProjects.includes('*');
          const projectsHtml = (u.role === 'admin'
            ? `<span class="uam-tab-chip active locked">★ Semua Projek</span>`
            : `<button type="button" class="uam-tab-chip uam-proj-all ${isAllProjects ? 'active' : ''}" data-username="${escapeHtml(u.username)}" title="Izinkan semua projek">${isAllProjects ? '✓ ' : ''}★ Semua</button>` +
              DEFAULT_PROJECTS.map(proj => {
                const active = !isAllProjects && userProjects.some(p => p.toLowerCase() === proj.toLowerCase());
                return `<button type="button" class="uam-tab-chip uam-proj-chip ${active ? 'active' : ''}" data-username="${escapeHtml(u.username)}" data-project="${escapeHtml(proj)}" title="Klik untuk toggle akses projek ${escapeHtml(proj)}">${active ? '✓ ' : ''}${escapeHtml(proj)}</button>`;
              }).join(''));

          return `
            <tr>
              <td style="font-weight: 600; color: var(--text-primary);">${escapeHtml(u.username)}</td>
              <td>${escapeHtml(u.displayName || '-')}</td>
              <td>
                ${isSelf ? `<span class="auth-role-badge ${roleClass}">${roleLabel}</span>` : `
                  <select class="form-select user-role-select" data-username="${escapeHtml(u.username)}" style="padding: 3px 8px; font-size: 0.76rem; min-width: 130px;">
                    <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>👑 Admin</option>
                    <option value="lead" ${u.role === 'lead' ? 'selected' : ''}>🛡️ Lead / QA</option>
                    <option value="editor" ${u.role === 'editor' ? 'selected' : ''}>✏️ Editor</option>
                    <option value="viewer" ${u.role === 'viewer' ? 'selected' : ''}>👁️ Viewer</option>
                  </select>
                `}
              </td>
              <td>
                <div class="uam-tabs-cell" data-username="${escapeHtml(u.username)}">${tabsHtml}</div>
              </td>
              <td>
                <div class="uam-tabs-cell" data-username="${escapeHtml(u.username)}">${projectsHtml}</div>
              </td>
              <td style="text-align: center;">
                ${isSelf ? '<span style="font-size: 0.74rem; color: var(--text-muted);">(Akun Anda)</span>' : `
                  <div style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: center;">
                    <button type="button" class="btn btn-sm btn-secondary btn-change-password" data-username="${escapeHtml(u.username)}" style="padding: 2px 8px; font-size: 0.74rem;" title="Reset password jika pengguna lupa">
                      🔑 Reset
                    </button>
                    <button type="button" class="btn btn-sm btn-secondary btn-delete-user" data-username="${escapeHtml(u.username)}" style="padding: 2px 8px; font-size: 0.74rem; color: #ef4444;" title="Hapus akun pengguna">
                      🗑️ Hapus
                    </button>
                  </div>
                `}
              </td>
            </tr>
          `;
        }).join('');

        tbody.querySelectorAll('.uam-tab-chip:not(.locked):not(.uam-tab-reset)').forEach(btn => {
          btn.addEventListener('click', () => {
            const username = btn.getAttribute('data-username');
            const tabKey = btn.getAttribute('data-tab');
            const targetUser = users.find(x => x.username === username);
            const currentTabs = Array.isArray(targetUser?.allowedTabs)
              ? [...targetUser.allowedTabs]
              : [...(UAM_ROLE_DEFAULT_TABS[targetUser?.role || 'viewer'] || [])];
            const nextTabs = currentTabs.includes(tabKey)
              ? currentTabs.filter(k => k !== tabKey)
              : [...currentTabs, tabKey];
            if (nextTabs.length === 0) {
              alertToast('Minimal 1 tab harus tetap aktif.');
              return;
            }
            handleUpdateUserTabs(username, nextTabs);
          });
        });

        tbody.querySelectorAll('.uam-tab-reset').forEach(btn => {
          btn.addEventListener('click', () => {
            const username = btn.getAttribute('data-username');
            handleUpdateUserTabs(username, null);
          });
        });

        tbody.querySelectorAll('.uam-proj-all').forEach(btn => {
          btn.addEventListener('click', () => {
            const username = btn.getAttribute('data-username');
            handleUpdateUserProjects(username, ['*']);
          });
        });

        tbody.querySelectorAll('.uam-proj-chip').forEach(btn => {
          btn.addEventListener('click', () => {
            const username = btn.getAttribute('data-username');
            const proj = btn.getAttribute('data-project');
            const targetUser = users.find(x => x.username === username);
            const cur = (Array.isArray(targetUser?.projects) && !targetUser.projects.includes('*'))
              ? [...targetUser.projects]
              : ['General'];
            const next = cur.some(p => p.toLowerCase() === proj.toLowerCase())
              ? cur.filter(p => p.toLowerCase() !== proj.toLowerCase())
              : [...cur, proj];
            handleUpdateUserProjects(username, next.length > 0 ? next : ['General']);
          });
        });

        tbody.querySelectorAll('.user-role-select').forEach(sel => {
          sel.addEventListener('change', () => {
            const username = sel.getAttribute('data-username');
            handleChangeUserRole(username, sel.value);
          });
        });

        tbody.querySelectorAll('.btn-change-password').forEach(btn => {
          btn.addEventListener('click', () => {
            const username = btn.getAttribute('data-username');
            handleChangeUserPassword(username);
          });
        });

        tbody.querySelectorAll('.btn-delete-user').forEach(btn => {
          btn.addEventListener('click', () => {
            const username = btn.getAttribute('data-username');
            handleDeleteUser(username);
          });
        });
      }
    } catch (e) {
      console.warn('Gagal memuat daftar pengguna:', e);
    }
  }

  async function handleAddUser(e) {
    if (e) e.preventDefault();
    const userInput = document.getElementById('newUsername');
    const passInput = document.getElementById('newPassword');
    const nameInput = document.getElementById('newDisplayName');
    const roleSelect = document.getElementById('newRole');
    const alertBox = document.getElementById('addUserAlert');
    const submitBtn = document.getElementById('btnSubmitNewUser');

    const username = (userInput ? userInput.value : '').trim();
    const password = passInput ? passInput.value : '';
    const displayName = (nameInput ? nameInput.value : '').trim();
    const role = roleSelect ? roleSelect.value : 'editor';

    if (!username || !password) {
      if (alertBox) {
        alertBox.textContent = 'Harap isi username dan password.';
        alertBox.style.display = 'block';
      }
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Menyimpan...';
    }

    try {
      const res = await fetch(apiUrl('/api/auth/users'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ username, password, displayName, role })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (userInput) userInput.value = '';
        if (passInput) passInput.value = '';
        if (nameInput) nameInput.value = '';
        if (alertBox) {
          alertBox.style.display = 'none';
        }
        await loadUserList();
      } else {
        if (alertBox) {
          alertBox.textContent = data.error || 'Gagal menambahkan pengguna.';
          alertBox.style.display = 'block';
        }
      }
    } catch (err) {
      if (alertBox) {
        alertBox.textContent = 'Terjadi kesalahan: ' + err.message;
        alertBox.style.display = 'block';
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>Simpan Pengguna</span>';
      }
    }
  }

  async function handleUpdateUserProjects(username, projects) {
    if (!username) return;
    try {
      const res = await fetch(apiUrl('/api/auth/users/' + encodeURIComponent(username)), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ projects })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        alertToast(`Akses projek '${username}' diperbarui.`);
        await loadUserList();
      } else {
        alertToast(data.error || 'Gagal memperbarui akses projek.');
      }
    } catch (err) {
      alertToast('Gagal memperbarui akses projek: ' + err.message);
    }
  }

  async function handleUpdateUserTabs(username, allowedTabs) {
    if (!username) return;
    try {
      const res = await fetch(apiUrl('/api/auth/users/' + encodeURIComponent(username)), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ allowedTabs })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        alertToast(allowedTabs === null
          ? `Akses tab '${username}' dikembalikan ke default role.`
          : `Akses tab '${username}' diperbarui.`);
        await loadUserList();
      } else {
        alertToast(data.error || 'Gagal memperbarui akses tab.');
      }
    } catch (err) {
      alertToast('Gagal memperbarui akses tab: ' + err.message);
    }
  }

  async function handleChangeUserRole(username, newRole) {
    if (!username || !newRole) return;
    try {
      const res = await fetch(apiUrl('/api/auth/users/' + encodeURIComponent(username)), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ role: newRole })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        alertToast(`Peran '${username}' diubah menjadi ${newRole.toUpperCase()}.`);
        await loadUserList();
        await loadTeamRoster();
      } else {
        alert(data.error || 'Gagal mengubah peran pengguna.');
        await loadUserList();
      }
    } catch (e) {
      alert('Terjadi kesalahan saat mengubah peran: ' + e.message);
      await loadUserList();
    }
  }

  async function handleChangeUserPassword(username) {
    if (!username) return;
    const newPassword = prompt(`Masukkan password baru untuk '${username}' (minimal 6 karakter):`);
    if (newPassword === null) return;
    if (newPassword.length < 6) {
      alert('Password baru minimal 6 karakter.');
      return;
    }

    try {
      const res = await fetch(apiUrl('/api/auth/users/' + encodeURIComponent(username)), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ password: newPassword })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        alertToast(`Password untuk '${username}' berhasil diperbarui.`);
      } else {
        alert(data.error || 'Gagal memperbarui password.');
      }
    } catch (e) {
      alert('Terjadi kesalahan saat memperbarui password: ' + e.message);
    }
  }

  async function handleDeleteUser(username) {
    if (!username) return;
    if (!confirm(`Apakah Anda yakin ingin menghapus akun '${username}'?`)) return;

    try {
      const res = await fetch(apiUrl('/api/auth/users/' + encodeURIComponent(username)), {
        method: 'DELETE'
      });
      const data = await res.json();
      if (res.ok && data.success) {
        await loadUserList();
      } else {
        alert(data.error || 'Gagal menghapus pengguna.');
      }
    } catch (e) {
      alert('Terjadi kesalahan saat menghapus pengguna: ' + e.message);
    }
  }

  function openProfileModal() {
    if (!authEnabled || !currentUser) return;
    const modal = document.getElementById('userProfileModal');
    if (!modal) return;
    const unameEl = document.getElementById('profileUsernameLabel');
    const roleBadge = document.getElementById('profileRoleBadge');
    const nameInput = document.getElementById('profileDisplayName');
    const statusInput = document.getElementById('profileStatusText');
    const curPass = document.getElementById('profileCurrentPassword');
    const newPass = document.getElementById('profileNewPassword');
    const alertBox = document.getElementById('profileModalAlert');

    if (unameEl) unameEl.textContent = currentUser.username || '';
    const role = (currentUser.role || 'viewer').toLowerCase();
    if (roleBadge) {
      roleBadge.textContent = role === 'admin' ? 'Admin' : (role === 'editor' ? 'Editor' : 'Viewer');
      roleBadge.className = `auth-role-badge role-${role}`;
    }
    if (nameInput) nameInput.value = currentUser.displayName || currentUser.username || '';
    if (statusInput) statusInput.value = currentUser.statusText || '';
    if (curPass) curPass.value = '';
    if (newPass) newPass.value = '';
    if (alertBox) {
      alertBox.style.display = 'none';
      alertBox.textContent = '';
    }
    modal.style.display = 'flex';
  }

  async function copyUserMcpConfig() {
    try {
      const res = await fetch(apiUrl('/api/auth/mcp-config'));
      if (!res.ok) {
        alertToast('Gagal mengambil konfigurasi MCP.');
        return;
      }
      const cfg = await res.json();
      await navigator.clipboard.writeText(JSON.stringify(cfg, null, 2));
      alertToast('Config MCP berhasil disalin ke clipboard!');
    } catch (err) {
      alertToast('Gagal menyalin config MCP: ' + err.message);
    }
  }

  async function copyAntigravitySkillCommand() {
    try {
      const res = await fetch(apiUrl('/api/auth/antigravity-skill-install'));
      if (!res.ok) {
        alertToast('Gagal membuat perintah setup PowerShell.');
        return;
      }
      const data = await res.json();
      await navigator.clipboard.writeText(data.installCommand || '');
      alertToast('Perintah setup PS disalin! Buka PowerShell lalu Paste & Enter.');
    } catch (err) {
      alertToast('Gagal menyalin perintah setup PS: ' + err.message);
    }
  }

  async function copyStdioMcpCommand() {
    try {
      const target = document.getElementById('mcpClientTarget')?.value || 'all';
      const res = await fetch(apiUrl(`/api/auth/mcp-stdio-install?target=${encodeURIComponent(target)}`));
      if (!res.ok) {
        alertToast('Gagal membuat perintah setup MCP Stdio.');
        return;
      }
      const data = await res.json();
      await navigator.clipboard.writeText(data.installCommand || '');
      alertToast('Perintah setup MCP Stdio disalin! Buka PowerShell lalu Paste & Enter.');
    } catch (err) {
      alertToast('Gagal menyalin perintah setup MCP: ' + err.message);
    }
  }

  async function downloadStdioMcpInstaller() {
    try {
      const target = document.getElementById('mcpClientTarget')?.value || 'all';
      const res = await fetch(apiUrl(`/api/auth/mcp-stdio-download?target=${encodeURIComponent(target)}`));
      if (!res.ok) {
        alertToast('Gagal mengunduh installer MCP.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'install-wekeepit-mcp.ps1';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      alertToast('Installer install-wekeepit-mcp.ps1 berhasil diunduh!');
    } catch (err) {
      alertToast('Gagal mengunduh installer MCP: ' + err.message);
    }
  }

  function closeProfileModal() {
    const modal = document.getElementById('userProfileModal');
    if (modal) modal.style.display = 'none';
  }

  async function handleProfileSubmit(e) {
    if (e) e.preventDefault();
    const nameInput = document.getElementById('profileDisplayName');
    const statusInput = document.getElementById('profileStatusText');
    const curPass = document.getElementById('profileCurrentPassword');
    const newPass = document.getElementById('profileNewPassword');
    const alertBox = document.getElementById('profileModalAlert');
    const submitBtn = document.getElementById('btnSaveProfile');

    const displayName = nameInput ? nameInput.value.trim() : '';
    const statusText = statusInput ? statusInput.value.trim() : '';
    const currentPassword = curPass ? curPass.value : '';
    const newPassword = newPass ? newPass.value : '';

    if (newPassword && !currentPassword) {
      if (alertBox) {
        alertBox.textContent = 'Masukkan password lama untuk mengganti password.';
        alertBox.style.display = 'block';
      }
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Menyimpan...';
    }

    try {
      const payload = { displayName, statusText };
      if (newPassword) {
        payload.currentPassword = currentPassword;
        payload.newPassword = newPassword;
      }
      const res = await fetch(apiUrl('/api/auth/profile'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (res.ok && data.success && data.user) {
        currentUser = { ...currentUser, ...data.user };
        applyUserSession(currentUser, true);
        closeProfileModal();
        alertToast('Profil berhasil diperbarui.');
      } else if (alertBox) {
        alertBox.textContent = data.error || 'Gagal menyimpan profil.';
        alertBox.style.display = 'block';
      }
    } catch (err) {
      if (alertBox) {
        alertBox.textContent = 'Terjadi kesalahan: ' + err.message;
        alertBox.style.display = 'block';
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Simpan Profil';
      }
    }
  }

  // --- INITIALIZATION ---
  async function init() {
    if (!(window.chrome && window.chrome.webview)) {
      document.documentElement.classList.add('is-web-browser');
    }
    setupNativeBridge();
    setupEventListeners();
    await checkAuthStatus();
    await checkServer();
    await loadTeamRoster();
    await loadSchema();
    await loadCards();
    reminderService.init();
    renderAll();
    if (isServerAvailable) {
      pollIndexerStatus();
      initRealtimeSync();
    }
    // Auto-reconnect polling if server was started after page loaded
    setInterval(async () => {
      if (!isServerAvailable) {
        await checkServer();
      }
    }, 2000);
  }

  // --- REAL-TIME MULTI-USER SYNC (SSE) ---
  let realtimeEventSource = null;
  let pendingRemoteCardsSync = false;

  function isUserInteractingWithBoard() {
    const activeModals = document.querySelectorAll('.modal-overlay.active, #cardModal[style*="flex"], #schemaModal[style*="flex"], #userManagementModal[style*="flex"]');
    if (activeModals.length > 0) return true;
    if (document.querySelector('.kanban-card-dragging, .dragging')) return true;
    return false;
  }

  async function syncCardsFromServer() {
    if (!isServerAvailable) return;
    if (authEnabled && !currentUser) return;
    if (isUserInteractingWithBoard()) {
      pendingRemoteCardsSync = true;
      return;
    }
    try {
      const res = await fetch(apiUrl('/api/cards?_t=') + Date.now(), { cache: 'no-store' });
      if (!res.ok) return;
      const loaded = await res.json();
      if (!Array.isArray(loaded)) return;
      if (JSON.stringify(loaded) === JSON.stringify(cards)) return;
      cards = loaded;
      localStorage.setItem('wekeepit_cards_backup', JSON.stringify(cards));
      reminderService.setCards(cards);
      renderAll();
    } catch (_) {}
  }

  function flushPendingRemoteSync() {
    if (pendingRemoteCardsSync) {
      pendingRemoteCardsSync = false;
      syncCardsFromServer();
    }
  }

  const PRESENCE_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#f97316'];

  function getPresenceColor(username) {
    let hash = 0;
    for (let i = 0; i < username.length; i++) {
      hash = ((hash << 5) - hash) + username.charCodeAt(i);
      hash |= 0;
    }
    return PRESENCE_COLORS[Math.abs(hash) % PRESENCE_COLORS.length];
  }

  function getDomainLabel(domain) {
    if (domain === 'myboard') return 'My Board';
    if (domain === 'kanban') return 'Kanban Flow';
    if (domain === 'documents') return 'Dokumen Lokal';
    if (domain === 'search') return 'Hasil Pencarian';
    if (domain === 'wedocit') return 'WeDocIt';
    if (domain === 'werecordit') return 'WeRecordIt';
    return 'Notice Board';
  }

  function renderOnlinePresence(users = []) {
    const bar = document.getElementById('onlinePresenceBar');
    if (!bar) return;
    if (!authEnabled || !Array.isArray(users) || users.length === 0) {
      bar.style.display = 'none';
      bar.innerHTML = '';
      return;
    }

    // Show other online users first (or all online users, capped at 5 + overflow)
    const maxVisible = 5;
    const visible = users.slice(0, maxVisible);
    const overflow = users.length - visible.length;

    bar.innerHTML = visible.map(u => {
      const name = u.displayName || u.username || 'User';
      const initial = name.charAt(0).toUpperCase();
      const color = getPresenceColor(u.username || name);
      const isSelf = currentUser && currentUser.username === u.username;
      const roleLabel = u.role === 'admin' ? 'Admin' : (u.role === 'editor' ? 'Editor' : 'Viewer');
      const statusText = u.editingTitle
        ? `Sedang mengedit: ${u.editingTitle}`
        : (u.view || 'Notice Board');
      const customStatus = u.statusText ? `\n💬 ${u.statusText}` : '';
      const title = `${name}${isSelf ? ' (Anda)' : ''} • ${roleLabel}${customStatus}\n📍 ${statusText}`;
      return `
        <span class="presence-avatar${u.editingTitle ? ' is-editing' : ''}" style="background:${color};" title="${escapeHtml(title)}">
          ${escapeHtml(initial)}
          <span class="presence-dot"></span>
        </span>
      `;
    }).join('') + (overflow > 0 ? `<span class="presence-overflow" title="${overflow} pengguna online lainnya">+${overflow}</span>` : '');

    bar.style.display = 'inline-flex';
  }

  function reportPresence(extra = {}) {
    if (!isServerAvailable || !authEnabled || !currentUser) return;
    const payload = {
      view: getDomainLabel(currentDomain),
      ...extra
    };
    fetch(apiUrl('/api/presence'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload)
    }).catch(() => {});
  }

  let realtimeReconnectTimer = null;
  let realtimeReconnectDelayMs = 3000;

  function initRealtimeSync() {
    if (!isServerAvailable || typeof EventSource === 'undefined') return;
    if (authEnabled && !currentUser) return;
    if (realtimeReconnectTimer) {
      clearTimeout(realtimeReconnectTimer);
      realtimeReconnectTimer = null;
    }
    if (realtimeEventSource) {
      try { realtimeEventSource.close(); } catch (_) {}
      realtimeEventSource = null;
    }

    try {
      const viewQuery = encodeURIComponent(getDomainLabel(currentDomain));
      realtimeEventSource = new EventSource(apiUrl(`/api/events?view=${viewQuery}`));
      realtimeEventSource.onopen = () => {
        realtimeReconnectDelayMs = 3000;
        // Catch up any changes missed while disconnected
        syncCardsFromServer();
      };
      realtimeEventSource.onerror = () => {
        if (!realtimeEventSource || realtimeEventSource.readyState === EventSource.CLOSED) {
          if (realtimeEventSource) {
            try { realtimeEventSource.close(); } catch (_) {}
            realtimeEventSource = null;
          }
          if (!realtimeReconnectTimer && isServerAvailable) {
            const delay = realtimeReconnectDelayMs;
            realtimeReconnectDelayMs = Math.min(realtimeReconnectDelayMs * 2, 30000);
            realtimeReconnectTimer = setTimeout(() => {
              realtimeReconnectTimer = null;
              initRealtimeSync();
            }, delay);
          }
        }
      };
      realtimeEventSource.addEventListener('presence_updated', (e) => {
        try {
          const data = JSON.parse(e.data || '{}');
          renderOnlinePresence(data.users || []);
        } catch (_) {}
      });
      realtimeEventSource.addEventListener('cards_updated', () => {
        syncCardsFromServer();
      });
      realtimeEventSource.addEventListener('my_cards_updated', async () => {
        await loadMyCards();
        renderMyBoard();
      });
      realtimeEventSource.addEventListener('schema_updated', async () => {
        if (!isUserInteractingWithBoard()) {
          await loadSchema();
          renderAll();
        }
      });
      realtimeEventSource.addEventListener('vault_updated', async () => {
        if (currentDomain === 'documents') {
          await loadFoldersAndDocuments();
        }
      });
      realtimeEventSource.addEventListener('uam_updated', async (e) => {
        try {
          const data = JSON.parse(e.data || '{}');
          if (data.user) {
            currentUser = { ...currentUser, ...data.user };
            applyUserSession(currentUser, true);
            await syncCardsFromServer();
            alertToast('Hak akses / peran Anda diperbarui oleh Admin.');
          }
        } catch (_) {}
      });
    } catch (_) {}
  }

  async function checkServer() {
    try {
      const res = await fetch(apiUrl('/api/ping'), { cache: 'no-store' });
      if (res.ok) {
        const wasOffline = !isServerAvailable;
        isServerAvailable = true;
        updateSyncStatus(true, 'Tersinkron ke Disk (wekeepit-data.json)');
        if (wasOffline) {
          if (currentDomain === 'documents') {
            loadFoldersAndDocuments();
          }
          pollIndexerStatus();
          initRealtimeSync();
        }
        return true;
      }
    } catch (e) {
      // Offline / standalone
    }
    isServerAvailable = false;
    updateSyncStatus(false, 'Mode Lokal (Browser Storage)');
    return false;
  }

  function updateSyncStatus(online, text) {
    if (!syncStatus) return;
    const dot = syncStatus.querySelector('.status-dot');
    const label = syncStatus.querySelector('.status-text');
    if (dot) {
      dot.className = online ? 'status-dot online' : 'status-dot offline';
    }
    if (label) {
      label.textContent = text;
    }
  }

  // --- DATA SYNC & NATIVE BRIDGE ---
  function setupNativeBridge() {
    if (window.chrome && window.chrome.webview) {
      window.chrome.webview.addEventListener('message', (event) => {
        try {
          const msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
          if (msg && msg.type === 'INIT_DATA_RESPONSE') {
            if (msg.cardsJson) {
              const loadedCards = JSON.parse(msg.cardsJson);
              if (Array.isArray(loadedCards) && loadedCards.length > 0) {
                cards = loadedCards;
                localStorage.setItem('wekeepit_cards_backup', JSON.stringify(cards));
                reminderService.setCards(cards);
                renderAll();
              }
            }
            if (msg.schemaJson) {
              const loadedSchema = JSON.parse(msg.schemaJson);
              if (loadedSchema && loadedSchema.fields) {
                metaEngine.setSchema(loadedSchema);
                localStorage.setItem('wekeepit_schema_backup', JSON.stringify(loadedSchema));
              }
            }
          } else if (msg && msg.type === 'FOLDER_PICKED' && msg.path) {
            const folderInput = document.getElementById('folderPathInput');
            if (folderInput) {
              folderInput.value = msg.path;
              folderInput.focus();
            }
          }
        } catch (err) {
          console.warn('Native message handling error:', err);
        }
      });

      // Request latest data immediately
      try {
        window.chrome.webview.postMessage(JSON.stringify({ type: 'REQUEST_INIT_DATA' }));
      } catch (e) {}
    }
  }

  async function loadCards() {
    // 1. Try local server API if running via server.js
    if (isServerAvailable) {
      try {
        const res = await fetch(apiUrl('/api/cards?_t=') + Date.now());
        if (res.ok) {
          const loaded = await res.json();
          if (Array.isArray(loaded) && loaded.length > 0) {
            cards = loaded;
            localStorage.setItem('wekeepit_cards_backup', JSON.stringify(cards));
            reminderService.setCards(cards);
            return;
          }
        }
      } catch (err) {}
    }

    // 2. Try direct local JSON file with cache buster (works in WebView2 desktop app mode!)
    try {
      const res = await fetch('wekeepit-data.json?_t=' + Date.now(), { cache: 'no-store' });
      if (res.ok) {
        const loaded = await res.json();
        if (Array.isArray(loaded) && loaded.length > 0) {
          cards = loaded;
          localStorage.setItem('wekeepit_cards_backup', JSON.stringify(cards));
          reminderService.setCards(cards);
          return;
        }
      }
    } catch (err) {}

    // 3. Fallback to localStorage backup
    const local = localStorage.getItem('wekeepit_cards_backup');
    if (local) {
      try {
        const parsed = JSON.parse(local);
        if (Array.isArray(parsed) && parsed.length > 0) {
          cards = parsed;
          reminderService.setCards(cards);
          return;
        }
      } catch (e) {}
    }

    // Fallback: request from native host
    if (window.chrome && window.chrome.webview) {
      try {
        window.chrome.webview.postMessage(JSON.stringify({ type: 'REQUEST_INIT_DATA' }));
      } catch (e) {}
    }

    if (!cards || !Array.isArray(cards)) cards = [];
    reminderService.setCards(cards);
  }

  function getMyBoardUserKey() {
    return (currentUser && currentUser.username) ? currentUser.username.toLowerCase() : 'local';
  }

  function getMyBoardStorageMode() {
    return localStorage.getItem('wekeepit_myboard_mode_' + getMyBoardUserKey()) || 'server';
  }

  function getMyBoardLocalKey() {
    return 'wekeepit_myboard_local_' + getMyBoardUserKey();
  }

  function syncMyBoardStorageSelect() {
    const sel = document.getElementById('myBoardStorageMode');
    if (sel) sel.value = getMyBoardStorageMode();
  }

  async function loadMyCards() {
    if (!authEnabled || !currentUser) {
      myCards = [];
      return;
    }
    syncMyBoardStorageSelect();
    if (getMyBoardStorageMode() === 'local') {
      try {
        const raw = localStorage.getItem(getMyBoardLocalKey());
        const parsed = raw ? JSON.parse(raw) : [];
        myCards = Array.isArray(parsed) ? parsed : [];
      } catch (_) {
        myCards = [];
      }
      return;
    }
    if (!isServerAvailable) {
      myCards = [];
      return;
    }
    try {
      const res = await fetch(apiUrl('/api/my-cards?_t=') + Date.now(), { cache: 'no-store' });
      if (res.ok) {
        const loaded = await res.json();
        myCards = Array.isArray(loaded) ? loaded : [];
      }
    } catch (_) {}
  }

  async function saveMyCards() {
    if (!authEnabled || !currentUser) return;
    if (getMyBoardStorageMode() === 'local') {
      localStorage.setItem(getMyBoardLocalKey(), JSON.stringify(myCards));
      return;
    }
    if (!isServerAvailable) return;
    try {
      await fetch(apiUrl('/api/my-cards'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(myCards)
      });
    } catch (e) {
      console.warn('Gagal menyimpan My Board:', e);
    }
  }

  function renderMyBoard() {
    const grid = document.getElementById('myBoardCardsGrid');
    const emptyEl = document.getElementById('myBoardEmptyState');
    const badgeEl = document.getElementById('myBoardBadge');
    const totalBadgeEl = document.getElementById('myBoardTotalBadge');
    if (!grid) return;

    const active = myCards.filter(c => !c.archived);
    if (badgeEl) {
      badgeEl.textContent = active.length;
      badgeEl.style.display = active.length > 0 ? 'inline-block' : 'none';
    }
    if (totalBadgeEl) totalBadgeEl.textContent = `${active.length} Catatan`;

    grid.innerHTML = '';
    if (active.length === 0) {
      grid.style.display = 'none';
      if (emptyEl) emptyEl.style.display = 'flex';
      return;
    }

    grid.style.display = 'grid';
    if (emptyEl) emptyEl.style.display = 'none';

    const sorted = [...active].sort((a, b) => {
      if (a.pinned && !b.pinned) return -1;
      if (!a.pinned && b.pinned) return 1;
      return new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0);
    });
    sorted.forEach(c => grid.appendChild(createCardElement(c)));
  }

  async function saveCards() {
    localStorage.setItem('wekeepit_cards_backup', JSON.stringify(cards));
    reminderService.setCards(cards);

    // Native Desktop App Bridge (C# WebView2)
    if (window.chrome && window.chrome.webview) {
      try {
        window.chrome.webview.postMessage(JSON.stringify({
          type: 'SAVE_CARDS',
          data: cards
        }));
      } catch (e) {
        console.warn('Native desktop bridge error:', e);
      }
    }

    // Node Server API
    if (isServerAvailable) {
      try {
        const res = await fetch(apiUrl('/api/cards'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cards)
        });
        if (res.status === 401 && authEnabled) {
          showAuthModal();
        } else if (res.status === 403) {
          alert('Aksi ditolak: Peran akun Anda (Viewer) tidak memiliki izin mengubah data kartu.');
        }
      } catch (err) {
        console.warn('Gagal sinkron ke server:', err);
      }
    }
  }

  async function saveSingleCard(cardPayload) {
    if (!cardPayload || !cardPayload.id) return saveCards();
    localStorage.setItem('wekeepit_cards_backup', JSON.stringify(cards));
    reminderService.setCards(cards);

    if (window.chrome && window.chrome.webview) {
      try {
        window.chrome.webview.postMessage(JSON.stringify({ type: 'SAVE_CARDS', data: cards }));
      } catch (_) {}
    }

    if (isServerAvailable) {
      try {
        const res = await fetch(apiUrl('/api/cards/' + encodeURIComponent(cardPayload.id)), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cardPayload)
        });
        if (res.status === 401 && authEnabled) {
          showAuthModal();
          return;
        }
        if (res.status === 403) {
          alert('Aksi ditolak: Peran akun Anda (Viewer) tidak memiliki izin mengubah data kartu.');
          return;
        }
        if (res.ok) return;
      } catch (_) {}
      await saveCards();
    }
  }

  async function deleteSingleCardFromServer(cardId) {
    localStorage.setItem('wekeepit_cards_backup', JSON.stringify(cards));
    reminderService.setCards(cards);

    if (window.chrome && window.chrome.webview) {
      try {
        window.chrome.webview.postMessage(JSON.stringify({ type: 'SAVE_CARDS', data: cards }));
      } catch (_) {}
    }

    if (isServerAvailable) {
      try {
        const res = await fetch(apiUrl('/api/cards/' + encodeURIComponent(cardId)), {
          method: 'DELETE'
        });
        if (res.status === 401 && authEnabled) {
          showAuthModal();
          return;
        }
        if (res.status === 403) {
          alert('Aksi ditolak: Peran akun Anda (Viewer) tidak memiliki izin menghapus data kartu.');
          return;
        }
        if (res.ok) return;
      } catch (_) {}
      await saveCards();
    }
  }

  async function loadSchema() {
    if (isServerAvailable) {
      try {
        const res = await fetch(apiUrl('/api/schema?_t=') + Date.now());
        if (res.ok) {
          const schema = await res.json();
          metaEngine.setSchema(schema);
          localStorage.setItem('wekeepit_schema_backup', JSON.stringify(schema));
          updateMetadataLabels();
          return;
        }
      } catch (err) {}
    }

    // Direct local schema fetch with cache buster
    try {
      const res = await fetch('metadata-schema.json?_t=' + Date.now(), { cache: 'no-store' });
      if (res.ok) {
        const schema = await res.json();
        metaEngine.setSchema(schema);
        localStorage.setItem('wekeepit_schema_backup', JSON.stringify(schema));
        return;
      }
    } catch (err) {}

    const local = localStorage.getItem('wekeepit_schema_backup');
    if (local) {
      try {
        metaEngine.setSchema(JSON.parse(local));
        return;
      } catch (e) {}
    }

    // Default schema
    metaEngine.setSchema({
      fields: [
        { key: 'url', label: 'Link / URL', type: 'url', icon: '🔗' },
        { key: 'role', label: 'Role / Akses', type: 'badge', icon: '👤' },
        { key: 'environment', label: 'Environment', type: 'select', icon: '🌐', options: ['Development', 'Staging', 'Production', 'UAT', 'Local'] },
        { key: 'priority', label: 'Prioritas', type: 'select', icon: '🔥', options: ['Low', 'Medium', 'High', 'Critical'] },
        { key: 'pic', label: 'PIC', type: 'text', icon: '🏷️' }
      ],
      tagPalette: {
        link: '#3b82f6',
        role: '#8b5cf6',
        harian: '#10b981',
        reminder: '#f59e0b',
        pengumuman: '#ef4444'
      }
    });
  }

  async function saveSchema() {
    const schema = metaEngine.getSchema();
    localStorage.setItem('wekeepit_schema_backup', JSON.stringify(schema));

    // Native Desktop App Bridge
    if (window.chrome && window.chrome.webview) {
      try {
        window.chrome.webview.postMessage(JSON.stringify({
          type: 'SAVE_SCHEMA',
          data: schema
        }));
      } catch (e) {}
    }

    if (isServerAvailable) {
      try {
        await fetch(apiUrl('/api/schema'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(schema)
        });
      } catch (err) {}
    }
  }

  // --- EVENT LISTENERS ---
  function setupEventListeners() {
    // Auth login & logout
    const loginForm = document.getElementById('authLoginForm');
    if (loginForm) {
      loginForm.addEventListener('submit', handleLogin);
    }
    const logoutBtn = document.getElementById('btnLogout');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', handleLogout);
    }

    // User management modal listeners
    const manageUsersBtn = document.getElementById('btnManageUsers');
    if (manageUsersBtn) {
      manageUsersBtn.addEventListener('click', openUserMgmtModal);
    }

    const authUserNameEl = document.getElementById('authUserName');
    if (authUserNameEl) {
      authUserNameEl.addEventListener('click', openProfileModal);
    }
    const closeProfileModalBtn = document.getElementById('closeProfileModal');
    if (closeProfileModalBtn) closeProfileModalBtn.addEventListener('click', closeProfileModal);
    const cancelProfileModalBtn = document.getElementById('cancelProfileModalBtn');
    if (cancelProfileModalBtn) cancelProfileModalBtn.addEventListener('click', closeProfileModal);
    const userProfileForm = document.getElementById('userProfileForm');
    if (userProfileForm) userProfileForm.addEventListener('submit', handleProfileSubmit);
    const copyStdioMcpBtn = document.getElementById('copyStdioMcpBtn');
    if (copyStdioMcpBtn) copyStdioMcpBtn.addEventListener('click', copyStdioMcpCommand);
    const downloadStdioMcpBtn = document.getElementById('downloadStdioMcpBtn');
    if (downloadStdioMcpBtn) downloadStdioMcpBtn.addEventListener('click', downloadStdioMcpInstaller);
    const copyMcpConfigBtn = document.getElementById('copyMcpConfigBtn');
    if (copyMcpConfigBtn) copyMcpConfigBtn.addEventListener('click', copyUserMcpConfig);
    const copyAntigravitySkillBtn = document.getElementById('copyAntigravitySkillBtn');
    if (copyAntigravitySkillBtn) copyAntigravitySkillBtn.addEventListener('click', copyAntigravitySkillCommand);
    document.querySelectorAll('.profile-status-preset').forEach(btn => {
      btn.addEventListener('click', () => {
        const statusInput = document.getElementById('profileStatusText');
        if (statusInput) statusInput.value = btn.getAttribute('data-status') || '';
      });
    });
    const closeUserMgmtModalBtn = document.getElementById('closeUserMgmtModal');
    if (closeUserMgmtModalBtn) {
      closeUserMgmtModalBtn.addEventListener('click', closeUserMgmtModal);
    }
    const closeUserMgmtBtn = document.getElementById('closeUserMgmtBtn');
    if (closeUserMgmtBtn) {
      closeUserMgmtBtn.addEventListener('click', closeUserMgmtModal);
    }
    const addUserForm = document.getElementById('addUserForm');
    if (addUserForm) {
      addUserForm.addEventListener('submit', handleAddUser);
    }

    // V2 Domain navigation tabs
    document.querySelectorAll('.domain-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        const domain = tab.getAttribute('data-domain');
        switchDomain(domain);
      });
    });

    // Search input
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value.trim();
      clearSearchBtn.style.display = searchQuery ? 'inline-block' : 'none';
      if (searchScope !== 'documents') {
        renderAll();
      }
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      if (searchScope !== 'board' && searchQuery) {
        searchDebounceTimer = setTimeout(() => {
          performDocumentSearch(1);
        }, 300);
      } else if (!searchQuery) {
        if (countSearchResults) countSearchResults.style.display = 'none';
        if (currentDomain === 'search') renderSearchEmptyPrompt();
      }
    });

    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (searchQuery && searchScope !== 'board') {
          if (currentDomain !== 'search') {
            switchDomain('search');
          }
          performDocumentSearch(1);
        }
      }
    });

    clearSearchBtn.addEventListener('click', () => {
      searchInput.value = '';
      searchQuery = '';
      clearSearchBtn.style.display = 'none';
      if (countSearchResults) countSearchResults.style.display = 'none';
      renderAll();
      if (currentDomain === 'search') renderSearchEmptyPrompt();
      searchInput.focus();
    });

    resetFilterBtn.addEventListener('click', () => {
      searchInput.value = '';
      searchQuery = '';
      clearSearchBtn.style.display = 'none';
      if (countSearchResults) countSearchResults.style.display = 'none';
      renderAll();
      if (currentDomain === 'search') renderSearchEmptyPrompt();
    });

    // V2 Search Scope & Mode
    if (searchScopeSelect) {
      searchScopeSelect.addEventListener('change', () => {
        searchScope = searchScopeSelect.value;
        if (searchScope === 'documents' && currentDomain !== 'search') {
          switchDomain('search');
        } else if (searchScope === 'board' && currentDomain === 'search') {
          switchDomain('board');
        }
        if (searchQuery) {
          if (searchScope !== 'documents') renderAll();
          if (searchScope !== 'board') performDocumentSearch(1);
        }
      });
    }

    if (searchModeSelect) {
      searchModeSelect.addEventListener('change', () => {
        searchMode = searchModeSelect.value;
        if (searchQuery && searchScope !== 'board') {
          performDocumentSearch(1);
        }
      });
    }

    // Work Board Navigation tabs
    document.querySelectorAll('.nav-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        currentTab = tab.getAttribute('data-tab');
        renderAll();
      });
    });


    // File Explorer View Mode Buttons
    document.querySelectorAll('.explorer-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.explorer-mode-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        explorerViewMode = btn.getAttribute('data-mode');
        switchExplorerView(explorerViewMode);
      });
    });

    // File Explorer Search Filter
    const explorerSearchInput = document.getElementById('explorerSearchInput');
    const explorerClearSearchBtn = document.getElementById('explorerClearSearchBtn');
    if (explorerSearchInput) {
      explorerSearchInput.addEventListener('input', (e) => {
        explorerSearchQuery = e.target.value.trim().toLowerCase();
        if (explorerClearSearchBtn) {
          explorerClearSearchBtn.style.display = explorerSearchQuery ? 'block' : 'none';
        }
        renderFileExplorer();
      });
    }

    if (explorerClearSearchBtn) {
      explorerClearSearchBtn.addEventListener('click', () => {
        if (explorerSearchInput) explorerSearchInput.value = '';
        explorerSearchQuery = '';
        explorerClearSearchBtn.style.display = 'none';
        renderFileExplorer();
      });
    }

    // Table Header Sorting
    document.querySelectorAll('.indexed-files-table th.sortable').forEach(th => {
      th.addEventListener('click', () => {
        const key = th.getAttribute('data-sort');
        if (explorerSortKey === key) {
          explorerSortAsc = !explorerSortAsc;
        } else {
          explorerSortKey = key;
          explorerSortAsc = true;
        }
        renderFileExplorer();
      });
    });

    // Density & Free Canvas Toggle
    document.querySelectorAll('.density-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.density-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentDensity = btn.getAttribute('data-density');

        if (currentDensity === 'free') {
          cardsGrid.classList.remove('compact');
          pinnedGrid.classList.remove('compact');
          cardsGrid.classList.add('free-canvas');
          pinnedGrid.classList.add('free-canvas');
          if (tidyUpBtn) tidyUpBtn.style.display = 'inline-flex';
        } else if (currentDensity === 'compact') {
          cardsGrid.classList.remove('free-canvas');
          pinnedGrid.classList.remove('free-canvas');
          cardsGrid.classList.add('compact');
          pinnedGrid.classList.add('compact');
          if (tidyUpBtn) tidyUpBtn.style.display = 'none';
        } else {
          cardsGrid.classList.remove('free-canvas', 'compact');
          pinnedGrid.classList.remove('free-canvas', 'compact');
          if (tidyUpBtn) tidyUpBtn.style.display = 'none';
        }

        renderAll();
      });
    });

    if (targetBoardNoticeBtn) {
      targetBoardNoticeBtn.addEventListener('click', () => {
        targetBoardNoticeBtn.classList.add('active');
        if (targetBoardKanbanBtn) targetBoardKanbanBtn.classList.remove('active');
        if (formStatusRow) formStatusRow.style.display = 'none';
        if (formDateRangeRow) formDateRangeRow.style.display = 'none';
      });
    }

    if (targetBoardKanbanBtn) {
      targetBoardKanbanBtn.addEventListener('click', () => {
        targetBoardKanbanBtn.classList.add('active');
        if (targetBoardNoticeBtn) targetBoardNoticeBtn.classList.remove('active');
        if (formStatusRow) formStatusRow.style.display = 'flex';
        if (formDateRangeRow) formDateRangeRow.style.display = 'flex';
        if (formStatus && !formStatus.value) formStatus.value = 'todo';
      });
    }

    // Workflow View Switcher (Kanban vs Timeline vs Calendar vs Table)
    document.querySelectorAll('.workflow-view-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.workflow-view-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentWorkflowView = btn.getAttribute('data-flow-view') || 'kanban';

        if (kanbanSectionWrap) kanbanSectionWrap.style.display = (currentWorkflowView === 'kanban') ? 'block' : 'none';
        if (timelineSectionWrap) timelineSectionWrap.style.display = (currentWorkflowView === 'timeline') ? 'block' : 'none';
        if (calendarSectionWrap) calendarSectionWrap.style.display = (currentWorkflowView === 'calendar') ? 'block' : 'none';
        if (tableSectionWrap) tableSectionWrap.style.display = (currentWorkflowView === 'table') ? 'block' : 'none';

        renderWorkflowActiveView();
      });
    });

    // Table Column Sorting Listeners
    document.querySelectorAll('.flow-database-table th.sortable-th').forEach(th => {
      th.addEventListener('click', () => {
        const sortKey = th.getAttribute('data-sort-key');
        if (tableSortKey === sortKey) {
          tableSortDirection = (tableSortDirection === 'asc') ? 'desc' : 'asc';
        } else {
          tableSortKey = sortKey;
          tableSortDirection = 'asc';
        }
        renderTableView();
      });
    });

    if (tableQuickFilter) {
      tableQuickFilter.addEventListener('input', (e) => {
        tableFilterText = e.target.value.trim().toLowerCase();
        renderTableView();
      });
    }

    if (timelinePrevBtn) {
      timelinePrevBtn.addEventListener('click', () => {
        timelineWindowStart.setDate(timelineWindowStart.getDate() - 7);
        renderTimelineView();
      });
    }
    if (timelineTodayBtn) {
      timelineTodayBtn.addEventListener('click', () => {
        timelineWindowStart = new Date();
        timelineWindowStart.setDate(timelineWindowStart.getDate() - 3);
        renderTimelineView();
      });
    }
    if (timelineNextBtn) {
      timelineNextBtn.addEventListener('click', () => {
        timelineWindowStart.setDate(timelineWindowStart.getDate() + 7);
        renderTimelineView();
      });
    }

    if (calendarPrevMonthBtn) {
      calendarPrevMonthBtn.addEventListener('click', () => {
        calendarCurrentDate.setMonth(calendarCurrentDate.getMonth() - 1);
        renderCalendarView();
      });
    }
    if (calendarTodayBtn) {
      calendarTodayBtn.addEventListener('click', () => {
        calendarCurrentDate = new Date();
        renderCalendarView();
      });
    }
    if (calendarNextMonthBtn) {
      calendarNextMonthBtn.addEventListener('click', () => {
        calendarCurrentDate.setMonth(calendarCurrentDate.getMonth() + 1);
        renderCalendarView();
      });
    }

    if (newKanbanTaskBtn) {
      newKanbanTaskBtn.addEventListener('click', () => openCardModal(null, 'kanban', 'todo'));
    }

    // My Tasks filter button
    const myTasksFilterBtn = document.getElementById('myTasksFilterBtn');
    if (myTasksFilterBtn) {
      myTasksFilterBtn.addEventListener('click', () => {
        myTasksFilterActive = !myTasksFilterActive;
        updateMyTasksFilterBtn();
        renderAll();
      });
    }

    if (emptyKanbanActionBtn) {
      emptyKanbanActionBtn.addEventListener('click', () => openCardModal(null, 'kanban', 'todo'));
    }

    if (tidyUpBtn) {
      tidyUpBtn.addEventListener('click', tidyUpCanvasCards);
    }

    // Theme & Appearance Manager
    const THEMES = [
      { id: 'bulletin-board', name: 'Buletin', isLight: false, headerHex: '#442a17', dot: 'linear-gradient(135deg, #d8a46b 50%, #fef08a 50%)' },
      { id: 'light-snow', name: 'Daylight Snow', isLight: true, headerHex: '#ffffff', dot: 'linear-gradient(135deg, #f6f8fa 50%, #4f46e5 50%)' },
      { id: 'light-cream', name: 'Warm Cream', isLight: true, headerHex: '#f7f3e8', dot: 'linear-gradient(135deg, #fcf9f2 50%, #b45309 50%)' },
      { id: 'obsidian', name: 'Obsidian', isLight: false, headerHex: '#161b22', dot: 'linear-gradient(135deg, #0e1117 50%, #6366f1 50%)' },
      { id: 'ocean', name: 'Deep Ocean', isLight: false, headerHex: '#081a33', dot: 'linear-gradient(135deg, #071b35 50%, #0284c7 50%)' },
      { id: 'forest', name: 'Nord Forest', isLight: false, headerHex: '#0d2017', dot: 'linear-gradient(135deg, #07140e 50%, #059669 50%)' },
      { id: 'amethyst', name: 'Amethyst', isLight: false, headerHex: '#181128', dot: 'linear-gradient(135deg, #0f0a1a 50%, #9333ea 50%)' },
      { id: 'amber', name: 'Sunset Amber', isLight: false, headerHex: '#1c150e', dot: 'linear-gradient(135deg, #120d08 50%, #d97706 50%)' },
      { id: 'cyberpunk', name: 'Cyberpunk', isLight: false, headerHex: '#0c0d14', dot: 'linear-gradient(135deg, #050508 50%, #00f0ff 50%)' },
      { id: 'crimson', name: 'Crimson Rose', isLight: false, headerHex: '#1c0c10', dot: 'linear-gradient(135deg, #120709 50%, #e11d48 50%)' }
    ];

    const themeToggleBtn = document.getElementById('themeToggleBtn');
    const themeMenuDropdown = document.getElementById('themeMenuDropdown');
    const themeLabel = document.getElementById('themeLabel');
    const themePaletteGrid = document.getElementById('themePaletteGrid');
    const themeOptAcrylic = document.getElementById('themeOptAcrylic');
    const themeOptGlow = document.getElementById('themeOptGlow');
    const themeOptMono = document.getElementById('themeOptMono');

    let currentThemeId = localStorage.getItem('wekeepit_theme_palette') || 'obsidian';
    let isAcrylic = localStorage.getItem('wekeepit_theme') !== 'solid'; // default true
    let isGlow = localStorage.getItem('wekeepit_theme_glow') === 'true';
    let isMono = localStorage.getItem('wekeepit_theme_mono') === 'true';

    function renderThemeChips() {
      if (!themePaletteGrid) return;
      themePaletteGrid.innerHTML = '';
      THEMES.forEach(t => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `theme-chip-btn ${t.id === currentThemeId ? 'active' : ''}`;
        btn.dataset.themeId = t.id;
        btn.innerHTML = `
          <span class="theme-dot" style="background: ${t.dot}"></span>
          <span class="theme-chip-name">${t.name}</span>
          <span class="theme-chip-check">✓</span>
        `;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          setThemePalette(t.id);
        });
        themePaletteGrid.appendChild(btn);
      });
    }

    function setThemePalette(themeId) {
      currentThemeId = themeId;
      document.documentElement.setAttribute('data-theme', themeId);
      localStorage.setItem('wekeepit_theme_palette', themeId);

      const themeObj = THEMES.find(t => t.id === themeId);
      if (themeLabel && themeObj) {
        themeLabel.textContent = themeObj.name;
      }

      renderThemeChips();
      notifyNativeTheme();
    }

    function applyCosmetics() {
      document.body.classList.toggle('theme-acrylic', isAcrylic);
      document.body.classList.toggle('effect-glow', isGlow);
      document.body.classList.toggle('font-mono', isMono);

      if (themeOptAcrylic) themeOptAcrylic.checked = isAcrylic;
      if (themeOptGlow) themeOptGlow.checked = isGlow;
      if (themeOptMono) themeOptMono.checked = isMono;

      localStorage.setItem('wekeepit_theme', isAcrylic ? 'acrylic' : 'solid');
      localStorage.setItem('wekeepit_theme_glow', isGlow ? 'true' : 'false');
      localStorage.setItem('wekeepit_theme_mono', isMono ? 'true' : 'false');

      notifyNativeTheme();
    }

    function notifyNativeTheme() {
      if (window.chrome && window.chrome.webview) {
        try {
          const themeObj = THEMES.find(t => t.id === currentThemeId);
          window.chrome.webview.postMessage(JSON.stringify({
            type: 'SET_THEME',
            transparent: isAcrylic,
            headerColor: themeObj ? themeObj.headerHex : '#161b22',
            isLight: themeObj ? !!themeObj.isLight : false
          }));
        } catch (e) {}
      }
    }

    if (themeToggleBtn && themeMenuDropdown) {
      themeToggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        themeMenuDropdown.classList.toggle('hidden');
      });

      document.addEventListener('click', (e) => {
        if (!themeMenuDropdown.contains(e.target) && e.target !== themeToggleBtn && !themeToggleBtn.contains(e.target)) {
          themeMenuDropdown.classList.add('hidden');
        }
      });
    }

    if (themeOptAcrylic) {
      themeOptAcrylic.addEventListener('change', (e) => {
        isAcrylic = e.target.checked;
        applyCosmetics();
      });
    }

    if (themeOptGlow) {
      themeOptGlow.addEventListener('change', (e) => {
        isGlow = e.target.checked;
        applyCosmetics();
      });
    }

    if (themeOptMono) {
      themeOptMono.addEventListener('change', (e) => {
        isMono = e.target.checked;
        applyCosmetics();
      });
    }

    setThemePalette(currentThemeId);
    applyCosmetics();

    // Widget mode toggle
    const widgetModeBtn = document.getElementById('widgetModeBtn');
    widgetModeBtn.addEventListener('click', () => {
      document.body.classList.toggle('widget-mode');
      const isWidget = document.body.classList.contains('widget-mode');
      widgetModeBtn.querySelector('.btn-label').textContent = isWidget ? 'Mode Penuh' : 'Mode Widget';
    });



    // Modals open/close
    document.getElementById('newCardBtn').addEventListener('click', () => openCardModal());
    document.getElementById('emptyActionBtn').addEventListener('click', () => openCardModal());
    const newMyBoardBtn = document.getElementById('newMyBoardCardBtn');
    const emptyMyBoardBtn = document.getElementById('emptyMyBoardActionBtn');
    if (newMyBoardBtn) newMyBoardBtn.addEventListener('click', () => openCardModal(null, 'myboard'));
    if (emptyMyBoardBtn) emptyMyBoardBtn.addEventListener('click', () => openCardModal(null, 'myboard'));

    const myBoardStorageModeEl = document.getElementById('myBoardStorageMode');
    if (myBoardStorageModeEl) {
      myBoardStorageModeEl.addEventListener('change', async () => {
        const nextMode = myBoardStorageModeEl.value === 'local' ? 'local' : 'server';
        const prevCards = [...myCards];
        localStorage.setItem('wekeepit_myboard_mode_' + getMyBoardUserKey(), nextMode);
        await loadMyCards();
        if (prevCards.length > 0 && myCards.length === 0) {
          if (confirm(`Pindahkan ${prevCards.length} catatan My Board Anda ke mode ${nextMode === 'local' ? 'Lokal PC Ini' : 'Server'}?`)) {
            myCards = prevCards;
            await saveMyCards();
          }
        }
        renderMyBoard();
        alertToast(`Penyimpanan My Board diubah ke: ${nextMode === 'local' ? '💻 Lokal PC Ini' : '☁️ Server'}`);
      });
    }

    const exportMyBoardBtn = document.getElementById('exportMyBoardBtn');
    if (exportMyBoardBtn) {
      exportMyBoardBtn.addEventListener('click', () => {
        const uname = getMyBoardUserKey();
        const dateStr = new Date().toISOString().slice(0, 10);
        downloadBlobFile(`myboard-${uname}-${dateStr}.json`, JSON.stringify(myCards, null, 2), 'application/json;charset=utf-8');
        alertToast('📥 Cadangan My Board berhasil diunduh.');
      });
    }

    const importMyBoardBtn = document.getElementById('importMyBoardBtn');
    const importMyBoardInput = document.getElementById('importMyBoardInput');
    if (importMyBoardBtn && importMyBoardInput) {
      importMyBoardBtn.addEventListener('click', () => {
        importMyBoardInput.value = '';
        importMyBoardInput.click();
      });
      importMyBoardInput.addEventListener('change', (e) => {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = async (ev) => {
          try {
            const parsed = JSON.parse(ev.target.result);
            const imported = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.cards) ? parsed.cards : null);
            if (!imported) throw new Error('Format JSON My Board tidak valid.');
            myCards = imported;
            await saveMyCards();
            renderMyBoard();
            alertToast(`📤 ${imported.length} catatan My Board berhasil diimpor.`);
          } catch (err) {
            alert('Gagal mengimpor My Board: ' + err.message);
          }
        };
        reader.readAsText(f);
      });
    }

    // Global Ctrl+V Smart Pre-fill (opens Card Modal pre-populated from clipboard)
    document.addEventListener('paste', async (e) => {
      if (document.body.classList.contains('role-viewer')) return;
      if (authEnabled && !currentUser) return;
      if (isUserInteractingWithBoard()) return;
      const target = e.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      const cd = e.clipboardData;
      if (!cd) return;

      const files = Array.from(cd.files || []);
      const imageFiles = files.filter(f => (f.type || '').startsWith('image/'));
      const docFiles = files.filter(f => !(f.type || '').startsWith('image/'));
      const text = (cd.getData('text/plain') || '').trim();
      if (files.length === 0 && !text) return;

      e.preventDefault();

      // 0. Pasted screenshot / image
      if (imageFiles.length > 0 && isServerAvailable) {
        openCardModal(null);
        const nowStr = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
        formTitle.value = `Screenshot (${nowStr})`;
        if (!formTags.value.trim()) formTags.value = 'ss';
        for (const imgFile of imageFiles) {
          await uploadCardImageFile(imgFile);
        }
        alertToast('🖼️ Screenshot diunggah — tambah tag lalu klik Simpan.');
        return;
      }

      // 1. Pasted files (e.g. .md/.pdf/.docx/.xlsx)
      if (docFiles.length > 0 && typeof docEngine !== 'undefined' && typeof docEngine.processFile === 'function') {
        openCardModal(null);
        if (cardTypeSelect) {
          cardTypeSelect.value = 'document';
          updateCardTypeView('document');
        }
        formTitle.value = docFiles[0].name.replace(/\.[^.]+$/, '') || 'Lampiran Dokumen';
        for (const f of docFiles) {
          try {
            const parsed = await docEngine.processFile(f);
            if (parsed) editingAttachments.push(parsed);
          } catch (_) {}
        }
        renderAttachmentsEditor();
        alertToast('📋 Berkas clipboard disiapkan — periksa lalu klik Simpan.');
        return;
      }

      // 2. Pasted URL or Text
      const urlOnlyMatch = /^https?:\/\/\S+$/i.test(text);
      const embeddedUrlMatch = text.match(/https?:\/\/[^\s]+/i);

      openCardModal(null);

      if (urlOnlyMatch) {
        let hostTitle = 'Tautan Referensi';
        try { hostTitle = `Referensi: ${new URL(text).hostname}`; } catch (_) {}
        formTitle.value = hostTitle;
        if (cardTypeSelect) {
          cardTypeSelect.value = 'link';
          updateCardTypeView('link');
        }
        const urlInput = metadataFieldsContainer.querySelector('[name="meta_url"]');
        if (urlInput) urlInput.value = text;
        alertToast('🔗 Link terdeteksi dari clipboard — periksa lalu klik Simpan.');
      } else {
        const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        const firstLine = (lines[0] || 'Catatan Baru').slice(0, 72);
        formTitle.value = firstLine;
        formContent.value = text;

        const targetType = embeddedUrlMatch ? 'all' : 'note';
        if (cardTypeSelect) {
          cardTypeSelect.value = targetType;
          updateCardTypeView(targetType);
        }
        if (embeddedUrlMatch) {
          const urlInput = metadataFieldsContainer.querySelector('[name="meta_url"]');
          if (urlInput) urlInput.value = embeddedUrlMatch[0];
        }
        formContent.style.height = 'auto';
        formContent.style.height = Math.max(64, Math.min(160, formContent.scrollHeight)) + 'px';
        alertToast('📋 Teks clipboard disiapkan — periksa lalu klik Simpan.');
      }
    });
    document.getElementById('closeCardModal').addEventListener('click', closeCardModal);
    document.getElementById('cancelCardModal').addEventListener('click', closeCardModal);
    cardModal.addEventListener('click', (e) => {
      if (e.target === cardModal) triggerStaticModal(cardModal);
    });

    // Manage Schema modal
    document.getElementById('manageSchemaBtn').addEventListener('click', openSchemaModal);
    document.getElementById('closeSchemaModal').addEventListener('click', () => hideModalOverlay(schemaModal));
    document.getElementById('cancelSchemaModal').addEventListener('click', () => hideModalOverlay(schemaModal));
    schemaModal.addEventListener('click', (e) => {
      if (e.target === schemaModal) triggerStaticModal(schemaModal);
    });

    // Data Export / Import modal
    document.getElementById('exportImportBtn').addEventListener('click', () => showModalOverlay(dataModal));
    document.getElementById('closeDataModal').addEventListener('click', () => hideModalOverlay(dataModal));
    document.getElementById('closeDataModalBtn').addEventListener('click', () => hideModalOverlay(dataModal));
    dataModal.addEventListener('click', (e) => {
      if (e.target === dataModal) triggerStaticModal(dataModal);
    });

    // Archive / Soft Delete modal
    if (archiveModalBtn) {
      archiveModalBtn.addEventListener('click', openArchiveModal);
    }
    if (closeArchiveModal) {
      closeArchiveModal.addEventListener('click', () => hideModalOverlay(archiveModal));
    }
    if (closeArchiveModalBtn) {
      closeArchiveModalBtn.addEventListener('click', () => hideModalOverlay(archiveModal));
    }
    if (emptyArchiveBtn) {
      emptyArchiveBtn.addEventListener('click', emptyArchive);
    }
    if (archiveModal) {
      archiveModal.addEventListener('click', (e) => {
        if (e.target === archiveModal) triggerStaticModal(archiveModal);
      });
    }

    // About modal
    const aboutModal = document.getElementById('aboutModal');
    const aboutModalBtn = document.getElementById('aboutModalBtn');
    const closeAboutModalBtn = document.getElementById('closeAboutModalBtn');
    const okAboutModalBtn = document.getElementById('okAboutModalBtn');
    const openAboutModal = () => {
      if (!aboutModal) return;
      const serverEl = document.getElementById('aboutServerStatus');
      const authEl = document.getElementById('aboutAuthStatus');
      const statsEl = document.getElementById('aboutCardStats');
      const mcpEl = document.getElementById('aboutMcpEndpoint');
      if (serverEl) serverEl.textContent = isServerAvailable ? 'Online' : 'Offline (Lokal)';
      if (authEl) authEl.textContent = authEnabled ? 'Aktif (Multi-User)' : 'Nonaktif (Single User)';
      if (statsEl) {
        const activeCount = cards.filter(c => !c.archived).length;
        const archivedCount = cards.filter(c => c.archived).length;
        statsEl.textContent = `${activeCount} / ${archivedCount}`;
      }
      if (mcpEl) mcpEl.textContent = `${window.location.origin}/mcp`;
      showModalOverlay(aboutModal);
    };
    if (aboutModalBtn) aboutModalBtn.addEventListener('click', openAboutModal);
    if (closeAboutModalBtn) closeAboutModalBtn.addEventListener('click', () => hideModalOverlay(aboutModal));
    if (okAboutModalBtn) okAboutModalBtn.addEventListener('click', () => hideModalOverlay(aboutModal));
    if (aboutModal) {
      aboutModal.addEventListener('click', (e) => {
        if (e.target === aboutModal) hideModalOverlay(aboutModal);
      });
    }

    document.getElementById('downloadJsonBtn').addEventListener('click', exportDataJson);
    const exportMdBtn = document.getElementById('exportMarkdownBtn');
    const exportExcelBtn = document.getElementById('exportExcelBtn');
    const exportWordBtn = document.getElementById('exportWordBtn');
    if (exportMdBtn) exportMdBtn.addEventListener('click', exportDataMarkdown);
    if (exportExcelBtn) exportExcelBtn.addEventListener('click', exportDataExcelCsv);
    if (exportWordBtn) exportWordBtn.addEventListener('click', exportDataWordDoc);
    document.getElementById('triggerImportBtn').addEventListener('click', () => {
      document.getElementById('importFileInput').click();
    });
    document.getElementById('importFileInput').addEventListener('change', importDataJson);

    // Selective Server -> Local Sync
    const syncPreviewBtn = document.getElementById('syncPreviewBtn');
    const syncPullBtn = document.getElementById('syncPullBtn');
    const syncSelectAllBtn = document.getElementById('syncSelectAllBtn');
    const syncDeselectAllBtn = document.getElementById('syncDeselectAllBtn');
    const syncStatusMsg = document.getElementById('syncStatusMsg');
    const syncPreviewContainer = document.getElementById('syncPreviewContainer');
    const syncListContainer = document.getElementById('syncListContainer');
    const syncSelectionSummary = document.getElementById('syncSelectionSummary');
    let lastSyncPreviewData = null;

    function formatSyncBytes(bytes) {
      const n = Number(bytes) || 0;
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    }

    function updateSyncSummary() {
      if (!syncListContainer || !syncSelectionSummary) return;
      const checked = Array.from(syncListContainer.querySelectorAll('input.sync-item-cb:checked'));
      let totalBytes = 0;
      for (const cb of checked) {
        totalBytes += Number(cb.getAttribute('data-size')) || 0;
      }
      syncSelectionSummary.textContent = `Terpilih: ${checked.length} item (${formatSyncBytes(totalBytes)})`;
    }

    function renderSyncPreviewList(data) {
      if (!syncListContainer || !syncPreviewContainer) return;
      const cardsList = Array.isArray(data.cards) ? data.cards : [];
      const myCardsList = Array.isArray(data.myCards) ? data.myCards : [];
      const vaultList = Array.isArray(data.vaultFiles) ? data.vaultFiles : [];

      if (cardsList.length === 0 && myCardsList.length === 0 && vaultList.length === 0) {
        syncListContainer.innerHTML = '<div style="font-size:12px; color:var(--text-muted); padding:8px;">Tidak ada data yang ditemukan di server.</div>';
        syncPreviewContainer.style.display = 'block';
        updateSyncSummary();
        return;
      }

      const renderGroup = (title, itemsHtml) => `
        <div class="sync-group">
          <div class="sync-group-header"><span>${title}</span></div>
          ${itemsHtml}
        </div>
      `;

      let html = '';
      if (vaultList.length > 0) {
        const rows = vaultList.map((vf, idx) => {
          const label = vf.subPath ? `${vf.subPath}/${vf.fileName}` : vf.fileName;
          const disabledAttr = vf.id ? '' : 'disabled title="Belum terindeks di server"';
          return `
            <label class="sync-item-row">
              <span class="sync-item-left">
                <input type="checkbox" class="sync-item-cb" data-kind="vault" data-idx="${idx}" data-size="${vf.size || 0}" ${vf.id ? 'checked' : ''} ${disabledAttr}>
                <span class="sync-item-title" title="${escapeHtml(label)}">📄 ${escapeHtml(label)}</span>
              </span>
              <span class="sync-item-size">${formatSyncBytes(vf.size)}</span>
            </label>
          `;
        }).join('');
        html += renderGroup(`📁 Berkas Dokumen Vault (${vaultList.length})`, rows);
      }

      if (cardsList.length > 0) {
        const rows = cardsList.map(c => {
          const prefix = c.isKanban ? '📋' : '📌';
          return `
            <label class="sync-item-row">
              <span class="sync-item-left">
                <input type="checkbox" class="sync-item-cb" data-kind="card" data-id="${escapeHtml(c.id)}" data-size="${c.size || 0}" checked>
                <span class="sync-item-title" title="${escapeHtml(c.title)}">${prefix} ${escapeHtml(c.title)}</span>
              </span>
              <span class="sync-item-size">${formatSyncBytes(c.size)}</span>
            </label>
          `;
        }).join('');
        html += renderGroup(`📌 Notice Board & Kanban (${cardsList.length})`, rows);
      }

      if (myCardsList.length > 0) {
        const rows = myCardsList.map(c => `
          <label class="sync-item-row">
            <span class="sync-item-left">
              <input type="checkbox" class="sync-item-cb" data-kind="mycard" data-id="${escapeHtml(c.id)}" data-size="${c.size || 0}" checked>
              <span class="sync-item-title" title="${escapeHtml(c.title)}">🔒 ${escapeHtml(c.title)}</span>
            </span>
            <span class="sync-item-size">${formatSyncBytes(c.size)}</span>
          </label>
        `).join('');
        html += renderGroup(`🔒 My Board (${myCardsList.length})`, rows);
      }

      syncListContainer.innerHTML = html;
      syncListContainer.querySelectorAll('input.sync-item-cb').forEach(cb => {
        cb.addEventListener('change', updateSyncSummary);
      });
      syncPreviewContainer.style.display = 'block';
      updateSyncSummary();
    }

    if (syncPreviewBtn) {
      syncPreviewBtn.addEventListener('click', async () => {
        const serverUrl = (document.getElementById('syncServerUrl')?.value || '').trim();
        const username = (document.getElementById('syncUsername')?.value || '').trim();
        const password = document.getElementById('syncPassword')?.value || '';
        const allowSelfSigned = Boolean(document.getElementById('syncAllowSelfSigned')?.checked);
        if (!serverUrl) {
          showToast('Masukkan URL server terlebih dahulu.', 'error');
          return;
        }
        syncPreviewBtn.disabled = true;
        syncPreviewBtn.textContent = 'Memuat...';
        if (syncStatusMsg) {
          syncStatusMsg.style.display = 'block';
          syncStatusMsg.innerHTML = '<span style="color: var(--accent-color);">⏳ Menghubungi server...</span>';
        }
        try {
          const res = await fetch(apiUrl('/api/sync/preview'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ serverUrl, username, password, allowSelfSigned })
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
          lastSyncPreviewData = data;
          renderSyncPreviewList(data);
          if (syncStatusMsg) {
            syncStatusMsg.innerHTML = '<span style="color: var(--success-color, #22c55e);">✅ Daftar item berhasil dimuat. Pilih item yang ingin dipindahkan.</span>';
          }
        } catch (err) {
          if (syncStatusMsg) {
            syncStatusMsg.innerHTML = `<span style="color: var(--danger-color, #ef4444);">❌ ${escapeHtml(err.message)}</span>`;
          }
        } finally {
          syncPreviewBtn.disabled = false;
          syncPreviewBtn.textContent = '🔍 Muat Daftar Server';
        }
      });
    }

    if (syncSelectAllBtn) {
      syncSelectAllBtn.addEventListener('click', () => {
        if (!syncListContainer) return;
        syncListContainer.querySelectorAll('input.sync-item-cb:not(:disabled)').forEach(cb => { cb.checked = true; });
        updateSyncSummary();
      });
    }

    if (syncDeselectAllBtn) {
      syncDeselectAllBtn.addEventListener('click', () => {
        if (!syncListContainer) return;
        syncListContainer.querySelectorAll('input.sync-item-cb:not(:disabled)').forEach(cb => { cb.checked = false; });
        updateSyncSummary();
      });
    }

    if (syncPullBtn) {
      syncPullBtn.addEventListener('click', async () => {
        if (!lastSyncPreviewData || !syncListContainer) return;
        const serverUrl = (document.getElementById('syncServerUrl')?.value || '').trim();
        const username = (document.getElementById('syncUsername')?.value || '').trim();
        const password = document.getElementById('syncPassword')?.value || '';
        const allowSelfSigned = Boolean(document.getElementById('syncAllowSelfSigned')?.checked);

        const selectedCardIds = [];
        const selectedMyCardIds = [];
        const selectedVaultFiles = [];
        syncListContainer.querySelectorAll('input.sync-item-cb:checked').forEach(cb => {
          const kind = cb.getAttribute('data-kind');
          if (kind === 'card') selectedCardIds.push(cb.getAttribute('data-id'));
          else if (kind === 'mycard') selectedMyCardIds.push(cb.getAttribute('data-id'));
          else if (kind === 'vault') {
            const idx = Number(cb.getAttribute('data-idx'));
            const vf = lastSyncPreviewData.vaultFiles && lastSyncPreviewData.vaultFiles[idx];
            if (vf) selectedVaultFiles.push({ id: vf.id, fileName: vf.fileName, subPath: vf.subPath });
          }
        });

        if (selectedCardIds.length === 0 && selectedMyCardIds.length === 0 && selectedVaultFiles.length === 0) {
          showToast('Pilih minimal 1 item untuk disinkronkan.', 'error');
          return;
        }

        syncPullBtn.disabled = true;
        syncPullBtn.textContent = '⏳ Menyinkronkan...';
        try {
          const res = await fetch(apiUrl('/api/sync/pull'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              serverUrl,
              username,
              password,
              allowSelfSigned,
              selectedCardIds,
              selectedMyCardIds,
              selectedVaultFiles
            })
          });
          const result = await res.json();
          if (!res.ok) throw new Error(result.error || `HTTP ${res.status}`);

          await loadCards();
          await loadMyCards();
          await loadFoldersAndDocuments();
          renderAll();
          renderMyBoard();

          const msg = `Sinkronisasi selesai: ${result.syncedCards} kartu, ${result.syncedMyCards} My Board, ${result.syncedVaultFiles} berkas Vault (${formatSyncBytes(result.totalBytes)}).`;
          if (syncStatusMsg) {
            syncStatusMsg.style.display = 'block';
            syncStatusMsg.innerHTML = `<span style="color: var(--success-color, #22c55e);">✅ ${escapeHtml(msg)}</span>`;
          }
          showToast(msg, 'success');
        } catch (err) {
          if (syncStatusMsg) {
            syncStatusMsg.style.display = 'block';
            syncStatusMsg.innerHTML = `<span style="color: var(--danger-color, #ef4444);">❌ ${escapeHtml(err.message)}</span>`;
          }
          showToast(`Gagal sinkronisasi: ${err.message}`, 'error');
        } finally {
          syncPullBtn.disabled = false;
          syncPullBtn.textContent = '⬇️ Sinkronkan Item Terpilih ke Lokal';
        }
      });
    }

    // GitHub Release Update Checker
    const checkUpdateBtn = document.getElementById('checkUpdateBtn');
    const updateCheckStatus = document.getElementById('updateCheckStatus');
    if (checkUpdateBtn && updateCheckStatus) {
      checkUpdateBtn.addEventListener('click', async () => {
        checkUpdateBtn.disabled = true;
        checkUpdateBtn.textContent = 'Memeriksa...';
        updateCheckStatus.style.display = 'block';
        updateCheckStatus.innerHTML = '<span style="color: var(--accent-color);">⏳ Menghubungi GitHub Releases...</span>';

        try {
          const res = await fetch('https://api.github.com/repos/rvmdn/wekeepit/releases/latest', {
            headers: { 'Accept': 'application/vnd.github.v3+json' }
          });
          if (!res.ok) {
            throw new Error(`Status ${res.status}`);
          }
          const data = await res.json();
          const latestTag = (data.tag_name || data.name || '').trim();
          const currentVersion = (document.getElementById('currentAppVersion')?.textContent.trim()) || 'v2.1.1';

          if (latestTag && latestTag !== currentVersion) {
            const installerAsset = data.assets?.find(a => typeof a.name === 'string' && a.name.endsWith('-Setup.exe'));
            const downloadUrl = installerAsset ? installerAsset.browser_download_url : data.html_url;

            updateCheckStatus.innerHTML = `
              <div style="margin-top: 6px; padding: 10px; border-radius: 6px; background: rgba(34, 197, 94, 0.12); border: 1px solid rgba(34, 197, 94, 0.35); color: #4ade80;">
                <div>🎉 <strong>Versi Baru Tersedia: ${latestTag}</strong></div>
                <div style="font-size: 11px; margin-top: 3px; color: var(--text-primary);">${data.name || ''}</div>
                <div style="margin-top: 8px; display: flex; gap: 8px; flex-wrap: wrap;">
                  <a href="${downloadUrl}" target="_blank" class="btn btn-primary" style="font-size: 11px; padding: 4px 10px; text-decoration: none;">⬇️ Unduh Installer</a>
                  <a href="${data.html_url}" target="_blank" class="btn btn-secondary" style="font-size: 11px; padding: 4px 10px; text-decoration: none;">Lihat Catatan Rilis</a>
                </div>
              </div>
            `;
          } else {
            updateCheckStatus.innerHTML = `
              <div style="margin-top: 6px; color: #4ade80;">
                ✅ Anda sudah menggunakan versi terbaru (v2.0.0).
              </div>
            `;
          }
        } catch (err) {
          updateCheckStatus.innerHTML = `
            <div style="margin-top: 6px; color: var(--text-muted);">
              ℹ️ Kunjungi <a href="https://github.com/rvmdn/wekeepit/releases" target="_blank" style="color: var(--accent-color); text-decoration: underline;">GitHub Releases</a> untuk mengunduh rilis installer terbaru.
            </div>
          `;
        } finally {
          checkUpdateBtn.disabled = false;
          checkUpdateBtn.textContent = 'Periksa Pembaruan';
        }
      });
    }

    // Card Type Selector (Mau Simpan Apa?)
    if (cardTypeSelect) {
      cardTypeSelect.addEventListener('change', () => {
        updateCardTypeView(cardTypeSelect.value);
      });
    }

    // Collapsibles in card editor
    setupCollapsible('toggleMetadataFields');
    setupCollapsible('toggleChecklist');
    setupCollapsible('toggleAttachments');
    setupCollapsible('toggleReminder');
    setupCollapsible('toggleCommentsActivity');

    // Document Upload & Drop Zone
    if (triggerDocUploadBtn && documentFileInput) {
      triggerDocUploadBtn.addEventListener('click', () => documentFileInput.click());
      documentFileInput.addEventListener('change', handleDocumentFileInputChange);
    }

    if (attachmentDropZone) {
      attachmentDropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        attachmentDropZone.classList.add('dragover');
      });
      attachmentDropZone.addEventListener('dragleave', () => {
        attachmentDropZone.classList.remove('dragover');
      });
      attachmentDropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        attachmentDropZone.classList.remove('dragover');
        if (e.dataTransfer && e.dataTransfer.files) {
          handleDocumentFiles(Array.from(e.dataTransfer.files));
        }
      });
    }

    // Document Viewer Modal Actions
    if (closeDocViewerModal) closeDocViewerModal.addEventListener('click', () => { hideModalOverlay(docViewerModal); });
    if (closeDocViewerModalBtn) closeDocViewerModalBtn.addEventListener('click', () => { hideModalOverlay(docViewerModal); });
    if (docViewerModal) {
      docViewerModal.addEventListener('click', (e) => {
        if (e.target === docViewerModal) triggerStaticModal(docViewerModal);
      });
    }
    if (copyDocTextBtn) copyDocTextBtn.addEventListener('click', copyActiveViewerDocText);
    if (downloadDocFileBtn) downloadDocFileBtn.addEventListener('click', downloadActiveViewerDocFile);

    // Card Detail Preview Modal Actions
    const cardPreviewModal = document.getElementById('cardPreviewModal');
    const closeCardPreviewModal = document.getElementById('closeCardPreviewModal');
    const closeCardPreviewModalBtn = document.getElementById('closeCardPreviewModalBtn');
    const toggleCardPreviewSizeBtn = document.getElementById('toggleCardPreviewSizeBtn');
    if (toggleCardPreviewSizeBtn && cardPreviewModal) {
      toggleCardPreviewSizeBtn.addEventListener('click', () => {
        const dialog = cardPreviewModal.querySelector('.modal-card-preview');
        if (!dialog) return;
        const maximized = dialog.classList.toggle('is-maximized');
        if (maximized) {
          dialog.style.width = '';
          dialog.style.height = '';
        }
        toggleCardPreviewSizeBtn.textContent = maximized ? '🗗' : '⛶';
      });
    }
    if (closeCardPreviewModal) closeCardPreviewModal.addEventListener('click', () => hideModalOverlay(cardPreviewModal));
    if (closeCardPreviewModalBtn) closeCardPreviewModalBtn.addEventListener('click', () => hideModalOverlay(cardPreviewModal));
    if (cardPreviewModal) {
      cardPreviewModal.addEventListener('click', (e) => {
        if (e.target === cardPreviewModal) hideModalOverlay(cardPreviewModal);
      });
    }

    // Re-layout masonry grid on window resize
    let masonryResizeTimer = null;
    window.addEventListener('resize', () => {
      if (currentDensity === 'free') return;
      clearTimeout(masonryResizeTimer);
      masonryResizeTimer = setTimeout(() => {
        if (pinnedGrid) layoutMasonryGrid(pinnedGrid);
        if (cardsGrid) layoutMasonryGrid(cardsGrid);
      }, 90);
    });

    // Dynamic auto-grow for formContent editor
    if (formContent) {
      formContent.addEventListener('input', () => {
        formContent.style.height = 'auto';
        formContent.style.height = Math.max(68, Math.min(180, formContent.scrollHeight)) + 'px';
      });
    }

    // Visual Table / Excel-like Editor wiring
    const toggleTableEditorBtn = document.getElementById('toggleTableEditorBtn');
    const tableEditorAddRowBtn = document.getElementById('tableEditorAddRowBtn');
    const tableEditorAddColBtn = document.getElementById('tableEditorAddColBtn');
    if (toggleTableEditorBtn) {
      toggleTableEditorBtn.addEventListener('click', () => {
        const container = document.getElementById('tableEditorContainer');
        const isActive = container && container.style.display !== 'none';
        setTableEditorMode(!isActive);
      });
    }
    if (tableEditorAddRowBtn) {
      tableEditorAddRowBtn.addEventListener('click', () => {
        tableEditorState.rows.push(new Array(tableEditorState.headers.length).fill(''));
        renderTableEditorGrid();
        syncTableEditorToFormContent();
      });
    }
    if (tableEditorAddColBtn) {
      tableEditorAddColBtn.addEventListener('click', () => {
        tableEditorState.headers.push(`Kolom ${tableEditorState.headers.length + 1}`);
        tableEditorState.rows.forEach(r => r.push(''));
        renderTableEditorGrid();
        syncTableEditorToFormContent();
      });
    }

    // Color swatches selection
    colorPickerPalette.querySelectorAll('.color-swatch').forEach(swatch => {
      swatch.addEventListener('click', () => {
        colorPickerPalette.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('active'));
        swatch.classList.add('active');
        selectedColor = swatch.getAttribute('data-color');
      });
    });

    // Checklist add button
    addChecklistBtn.addEventListener('click', addChecklistItem);
    const addCardImageBtn = document.getElementById('addCardImageBtn');
    const cardImageInput = document.getElementById('cardImageInput');
    if (addCardImageBtn && cardImageInput) {
      addCardImageBtn.addEventListener('click', () => {
        cardImageInput.value = '';
        cardImageInput.click();
      });
      cardImageInput.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        for (const f of files) {
          await uploadCardImageFile(f);
        }
      });
    }
    if (cardModal) {
      cardModal.addEventListener('paste', async (e) => {
        const files = Array.from((e.clipboardData && e.clipboardData.files) || []).filter(f => (f.type || '').startsWith('image/'));
        if (files.length === 0) return;
        e.preventDefault();
        for (const f of files) {
          await uploadCardImageFile(f);
        }
        alertToast('🖼️ Screenshot ditambahkan ke kartu.');
      });
    }
    const closeLightboxBtn = document.getElementById('closeImageLightbox');
    const lightboxModal = document.getElementById('imageLightboxModal');
    if (closeLightboxBtn && lightboxModal) {
      closeLightboxBtn.addEventListener('click', () => { lightboxModal.style.display = 'none'; });
      lightboxModal.addEventListener('click', (e) => {
        if (e.target === lightboxModal) lightboxModal.style.display = 'none';
      });
    }
    const addCommentBtn = document.getElementById('addCommentBtn');
    const newCommentInput = document.getElementById('newCommentInput');
    if (addCommentBtn) addCommentBtn.addEventListener('click', addCardComment);
    if (newCommentInput) {
      newCommentInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          addCardComment();
        }
      });
    }
    newChecklistText.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addChecklistItem();
      }
    });

    // Reminder presets
    document.querySelectorAll('.preset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        applyReminderPreset(btn.getAttribute('data-preset'));
      });
    });

    // Card Form Submit
    const projectFilterSelect = document.getElementById('projectFilterSelect');
    if (projectFilterSelect) {
      projectFilterSelect.addEventListener('change', () => {
        activeProjectFilter = projectFilterSelect.value || 'all';
        renderAll();
      });
    }

    cardForm.addEventListener('submit', handleCardFormSubmit);

    // Tag autocomplete in modal
    formTags.addEventListener('input', updateTagSuggestions);

    // Schema Add Field
    const newFieldType = document.getElementById('newFieldType');
    const newFieldOptionsGroup = document.getElementById('newFieldOptionsGroup');
    newFieldType.addEventListener('change', () => {
      newFieldOptionsGroup.style.display = newFieldType.value === 'select' ? 'flex' : 'none';
    });
    document.getElementById('addFieldBtn').addEventListener('click', handleAddNewSchemaField);
    document.getElementById('saveSchemaBtn').addEventListener('click', () => {
      saveSchema();
      schemaModal.style.display = 'none';
      renderAll();
    });

    // In-app Reminder Toast
    document.getElementById('toastCloseBtn').addEventListener('click', () => {
      reminderToast.style.display = 'none';
    });
    document.getElementById('toastSnoozeBtn').addEventListener('click', () => {
      if (activeAlertCard) reminderService.snooze(activeAlertCard.id, 10);
      reminderToast.style.display = 'none';
      renderAll();
    });
    document.getElementById('toastDismissBtn').addEventListener('click', () => {
      if (activeAlertCard) reminderService.dismiss(activeAlertCard.id);
      reminderToast.style.display = 'none';
      renderAll();
    });

    // V2 Folder management & Indexer actions
    if (addFolderBtn) addFolderBtn.addEventListener('click', openFolderModal);

    // Vault Document Upload (Client -> Server Storage)
    const uploadVaultDocBtn = document.getElementById('uploadVaultDocBtn');
    const vaultUploadInput = document.getElementById('vaultUploadInput');
    if (uploadVaultDocBtn && vaultUploadInput) {
      uploadVaultDocBtn.addEventListener('click', () => {
        vaultUploadInput.value = '';
        vaultUploadInput.click();
      });
      vaultUploadInput.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        if (files.length === 0) return;

        uploadVaultDocBtn.disabled = true;
        const origHtml = uploadVaultDocBtn.innerHTML;
        uploadVaultDocBtn.innerHTML = '<span>⏳</span> Mengunggah...';

        let successCount = 0;
        let lastError = '';
        for (const file of files) {
          try {
            const base64 = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => {
                const res = String(reader.result || '');
                const idx = res.indexOf(',');
                resolve(idx !== -1 ? res.slice(idx + 1) : res);
              };
              reader.onerror = () => reject(new Error('Gagal membaca berkas lokal'));
              reader.readAsDataURL(file);
            });

            const res = await fetch(apiUrl('/api/vault/upload'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json; charset=utf-8' },
              body: JSON.stringify({
                fileName: file.name,
                contentBase64: base64,
                subPath: currentVaultSubPath
              })
            });
            const data = await res.json();
            if (res.ok && data.success) {
              successCount++;
            } else {
              lastError = data.error || `Gagal mengunggah ${file.name}`;
            }
          } catch (err) {
            lastError = err.message;
          }
        }

        uploadVaultDocBtn.disabled = false;
        uploadVaultDocBtn.innerHTML = origHtml;

        if (successCount > 0) {
          alertToast(`✅ ${successCount} dokumen diunggah ke server dan sedang diindeks.`);
          await loadFoldersAndDocuments();
        }
        if (lastError) {
          alert(lastError);
        }
      });
    }

    const newVaultFolderBtn = document.getElementById('newVaultFolderBtn');
    if (newVaultFolderBtn) {
      newVaultFolderBtn.addEventListener('click', async () => {
        const folderName = prompt('Masukkan nama folder baru di dalam WeKeepIt Vault:');
        if (!folderName || !folderName.trim()) return;
        try {
          const res = await fetch(apiUrl('/api/vault/mkdir'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({
              parentSubPath: currentVaultSubPath,
              folderName: folderName.trim()
            })
          });
          const data = await res.json();
          if (res.ok && data.success) {
            alertToast(`📁 Folder "${data.folderName}" berhasil dibuat.`);
            await loadFoldersAndDocuments();
          } else {
            alert(data.error || 'Gagal membuat folder.');
          }
        } catch (err) {
          alert('Terjadi kesalahan: ' + err.message);
        }
      });
    }
    if (closeFolderModal) closeFolderModal.addEventListener('click', closeFolderModalFn);
    if (cancelFolderModal) cancelFolderModal.addEventListener('click', closeFolderModalFn);
    if (folderModal) {
      folderModal.addEventListener('click', (e) => {
        if (e.target === folderModal) triggerStaticModal(folderModal);
      });
    }
    if (addFolderForm) addFolderForm.addEventListener('submit', handleAddFolderSubmit);
    if (reindexAllBtn) reindexAllBtn.addEventListener('click', handleReindexAll);

    // Browse Folder Explorer Button
    const browseFolderBtn = document.getElementById('browseFolderBtn');
    if (browseFolderBtn) {
      browseFolderBtn.addEventListener('click', async () => {
        // 1. Native Desktop App (WebView2)
        if (window.chrome && window.chrome.webview) {
          try {
            window.chrome.webview.postMessage(JSON.stringify({ type: 'PICK_FOLDER' }));
            return;
          } catch (e) {
            console.warn('Native picker bridge error, falling back:', e);
          }
        }

        // 2. Web Browser via local Node.js endpoint
        try {
          browseFolderBtn.disabled = true;
          const origText = browseFolderBtn.textContent;
          browseFolderBtn.textContent = '⏳ Membuka...';
          const res = await fetch(apiUrl('/api/browse-folder'));
          if (res.ok) {
            const data = await res.json();
            if (data && data.path && folderPathInput) {
              folderPathInput.value = data.path;
              folderPathInput.focus();
            }
          }
          browseFolderBtn.textContent = origText;
        } catch (err) {
          console.warn('API folder picker error:', err);
        } finally {
          browseFolderBtn.disabled = false;
          browseFolderBtn.textContent = '📂 Telusuri...';
        }
      });
    }

    // V2 Document Search Pagination
    if (prevPageBtn) {
      prevPageBtn.addEventListener('click', () => {
        if (searchResults && searchResults.page > 1) {
          performDocumentSearch(searchResults.page - 1);
        }
      });
    }
    if (nextPageBtn) {
      nextPageBtn.addEventListener('click', () => {
        if (searchResults && searchResults.page < searchResults.totalPages) {
          performDocumentSearch(searchResults.page + 1);
        }
      });
    }
  }

  // ==========================================================================
  // V2 DOMAIN & DOCUMENT CONTROLLERS
  // ==========================================================================

  function switchDomain(domain) {
    currentDomain = domain;
    reportPresence({ view: getDomainLabel(domain) });

    // Update active tab buttons
    document.querySelectorAll('.domain-tab').forEach(tab => {
      tab.classList.toggle('active', tab.getAttribute('data-domain') === domain);
    });

    // Toggle view panels
    const myBoardView = document.getElementById('myBoardView');
    const studioCollabView = document.getElementById('studioCollabView');
    if (boardView) boardView.style.display = (domain === 'board') ? 'block' : 'none';
    if (myBoardView) myBoardView.style.display = (domain === 'myboard') ? 'block' : 'none';
    if (kanbanView) kanbanView.style.display = (domain === 'kanban') ? 'block' : 'none';
    if (documentsView) documentsView.style.display = (domain === 'documents') ? 'block' : 'none';
    if (searchResultsView) searchResultsView.style.display = (domain === 'search') ? 'block' : 'none';
    if (studioCollabView) {
      const isStudio = domain === 'wedocit' || domain === 'werecordit';
      studioCollabView.style.display = isStudio ? 'block' : 'none';
      if (isStudio) {
        const titleEl = document.getElementById('studioCollabTitle');
        const openLink = document.getElementById('studioCollabOpenLink');
        const reloadBtn = document.getElementById('studioCollabReloadBtn');
        const frame = document.getElementById('studioCollabFrame');
        const targetUrl = domain === 'wedocit' ? '/wedocit/' : '/werecordit/';
        if (titleEl) titleEl.textContent = domain === 'wedocit' ? '🧪 WeDocIt Studio (Playwright & EDV Docs)' : '🎬 WeRecordIt Studio (Demo & Snipping)';
        if (openLink) openLink.setAttribute('href', targetUrl);
        if (frame && frame.getAttribute('data-studio') !== domain) {
          frame.setAttribute('data-studio', domain);
          frame.src = apiUrl(targetUrl);
        }
        if (reloadBtn && !reloadBtn.dataset.bound) {
          reloadBtn.dataset.bound = '1';
          reloadBtn.addEventListener('click', () => {
            if (frame) frame.src = apiUrl(frame.getAttribute('data-studio') === 'werecordit' ? '/werecordit/' : '/wedocit/');
          });
        }
      }
    }
    if (domain === 'myboard') renderMyBoard();

    // Toggle Work Board header controls (only visible on Notice Board)
    if (boardFilterTabs) boardFilterTabs.style.display = (domain === 'board') ? 'flex' : 'none';
    if (viewDensityToggle) viewDensityToggle.style.display = (domain === 'board') ? 'flex' : 'none';
    if (tidyUpBtn && domain !== 'board') tidyUpBtn.style.display = 'none';

    const tagBarSection = document.getElementById('tagBarSection');
    if (tagBarSection) {
      if (domain === 'board' || domain === 'kanban') {
        renderTagChips();
      } else {
        tagBarSection.style.display = 'none';
      }
    }

    if (domain === 'board') {
      renderAll();
    } else if (domain === 'kanban') {
      renderWorkflowActiveView();
      updateTabCounts();
    } else if (domain === 'documents') {
      checkServer().then(() => loadFoldersAndDocuments());
    } else if (domain === 'search') {
      if (searchQuery.trim()) {
        performDocumentSearch(searchResults.page || 1);
      } else {
        renderSearchEmptyPrompt();
      }
    }
  }

  // --- FOLDER MANAGEMENT ---
  function openFolderModal() {
    if (folderPathInput) folderPathInput.value = '';
    if (folderRecursiveCheck) folderRecursiveCheck.checked = true;
    if (folderExclusionsInput) folderExclusionsInput.value = '.git, node_modules, bin, obj, temp';
    if (folderModal) showModalOverlay(folderModal);
    if (folderPathInput) folderPathInput.focus({ preventScroll: true });
  }

  function closeFolderModalFn() {
    if (folderModal) hideModalOverlay(folderModal);
  }

  async function handleAddFolderSubmit(e) {
    e.preventDefault();
    if (!folderPathInput) return;
    const folderPath = folderPathInput.value.trim();
    if (!folderPath) {
      alert('Path folder wajib diisi!');
      return;
    }

    const recursive = folderRecursiveCheck ? folderRecursiveCheck.checked : true;
    const exclusions = folderExclusionsInput
      ? folderExclusionsInput.value.split(',').map(s => s.trim()).filter(Boolean)
      : [];

    try {
      const res = await fetch(apiUrl('/api/folders'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: folderPath, recursive, exclusions })
      });
      const result = await res.json();
      if (!res.ok) {
        throw new Error(result.error || 'Gagal menambahkan folder');
      }

      closeFolderModalFn();
      alertToast('Folder berhasil didaftarkan! Memulai pemindaian berkas...');
      await loadFoldersAndDocuments();

      // Trigger automatic scan for the new folder
      if (result.folder && result.folder.id) {
        await fetch(apiUrl('/api/indexer/scan'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folderId: result.folder.id })
        });
      }
      pollIndexerStatus();
    } catch (err) {
      alert('Gagal menambah folder: ' + err.message);
    }
  }

  async function handleReindexAll() {
    if (!isServerAvailable) {
      alert('Server lokal tidak tersedia.');
      return;
    }
    try {
      const res = await fetch(apiUrl('/api/indexer/scan'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      if (res.ok) {
        alertToast('Memulai pemindaian rekonsiliasi folder...');
        pollIndexerStatus();
      }
    } catch (err) {
      alert('Gagal memulai pemindaian: ' + err.message);
    }
  }

  function pollIndexerStatus() {
    if (statusPollTimer) clearTimeout(statusPollTimer);

    async function check() {
      if (!isServerAvailable) return;
      try {
        const res = await fetch(apiUrl('/api/indexer/status?_t=') + Date.now());
        if (res.ok) {
          const data = await res.json();
          updateIndexerStatusUI(data);

          if (data.status === 'scanning' || data.status === 'indexing') {
            statusPollTimer = setTimeout(check, 1200);
          } else {
            // Idle: if in documents view, refresh documents table
            if (currentDomain === 'documents') {
              const docsRes = await fetch(apiUrl('/api/documents?_t=') + Date.now());
              if (docsRes.ok) {
                indexedDocsList = await docsRes.json();
                renderFileExplorer();
              }
            }
          }
        }
      } catch (e) {}
    }
    check();
  }

  function updateIndexerStatusUI(data) {
    if (!data) return;
    if (statFoldersCount) statFoldersCount.textContent = data.foldersCount !== undefined ? data.foldersCount : foldersList.length;
    if (statDocsCount) statDocsCount.textContent = data.documentsCount !== undefined ? data.documentsCount : indexedDocsList.length;
    if (statChunksCount) statChunksCount.textContent = (data.chunksCount || 0).toLocaleString();

    const isBusy = data.status === 'scanning' || data.status === 'indexing';
    if (statIndexerStatusText) {
      statIndexerStatusText.textContent = isBusy
        ? (data.status === 'scanning' ? 'Memindai Berkas...' : 'Mengindeks Teks...')
        : 'Siap (Idle)';
    }

    if (indexingProgressBanner) {
      if (isBusy) {
        indexingProgressBanner.style.display = 'flex';
        const progress = data.progress || {};
        const current = progress.current || 0;
        const total = progress.total || 0;
        const percent = total > 0 ? Math.round((current / total) * 100) : 0;

        if (progressCounterText) progressCounterText.textContent = `${current}/${total} (${percent}%)`;
        if (progressBarFill) progressBarFill.style.width = `${percent}%`;
        if (progressFilenameText) {
          progressFilenameText.textContent = progress.file ? `Sedang memproses: ${progress.file}` : 'Memeriksa berkas...';
        }
      } else {
        indexingProgressBanner.style.display = 'none';
      }
    }
  }

  async function loadFoldersAndDocuments() {
    if (!isServerAvailable) {
      await checkServer();
    }
    if (!isServerAvailable) {
      renderOfflineDocsNotice();
      return;
    }
    try {
      const [foldersRes, docsRes, statusRes, vaultRes] = await Promise.all([
        fetch(apiUrl('/api/folders?_t=') + Date.now()),
        fetch(apiUrl('/api/documents?_t=') + Date.now()),
        fetch(apiUrl('/api/indexer/status?_t=') + Date.now()),
        fetch(apiUrl('/api/vault/list?subPath=' + encodeURIComponent(currentVaultSubPath) + '&_t=' + Date.now()))
      ]);

      if (foldersRes.ok) {
        foldersList = await foldersRes.json();
        renderFoldersList();
      }
      if (vaultRes.ok) {
        currentVaultListing = await vaultRes.json();
      }
      if (docsRes.ok) {
        indexedDocsList = await docsRes.json();
        renderIndexedDocsTable();
      } else if (vaultRes.ok) {
        renderIndexedDocsTable();
      }
      if (statusRes.ok) {
        const statusData = await statusRes.json();
        updateIndexerStatusUI(statusData);
      }
    } catch (err) {
      console.error('Gagal memuat pustaka dokumen:', err);
    }
  }

  function renderOfflineDocsNotice() {
    if (foldersGrid) {
      foldersGrid.innerHTML = `
        <div class="folders-empty-notice" style="grid-column: 1 / -1; border-color: #ef4444; color: #f87171;">
          <h4>⚠️ Server Backend WeKeepIt Tidak Aktif</h4>
          <p style="margin-top: 0.5rem; color: #cbd5e1;">
            Fitur pengindeksan dokumen lokal (.md, .pdf, .docx, .xlsx) dan SQLite FTS5 memerlukan server lokal Node.js.<br>
            Jalankan <code>npm start</code> pada direktori aplikasi untuk mengaktifkannya.
          </p>
        </div>
      `;
    }
  }

  function renderFoldersList() {
    if (!foldersGrid) return;
    foldersGrid.innerHTML = '';

    if (!Array.isArray(foldersList) || foldersList.length === 0) {
      if (foldersEmptyNotice) foldersEmptyNotice.style.display = 'block';
      return;
    }
    if (foldersEmptyNotice) foldersEmptyNotice.style.display = 'none';

    foldersList.forEach(folder => {
      const card = document.createElement('div');
      card.className = 'folder-card';
      const isEnabled = folder.enabled !== 0 && folder.enabled !== false;
      const exclusions = Array.isArray(folder.exclusions)
        ? folder.exclusions.join(', ')
        : (folder.exclusions || '-');

      card.innerHTML = `
        <div class="folder-card-header">
          <div class="folder-card-path" title="${escapeHtml(folder.path)}">
            📂 ${escapeHtml(folder.path)}
          </div>
          <span class="badge ${isEnabled ? 'badge-success' : 'badge-warning'}">
            ${isEnabled ? 'Aktif' : 'Nonaktif'}
          </span>
        </div>
        <div class="folder-card-meta">
          <span>🔄 Rekursif: ${folder.recursive ? 'Ya' : 'Tidak'}</span>
          <span>•</span>
          <span>🚫 Kecualikan: <code>${escapeHtml(exclusions)}</code></span>
        </div>
        <div class="folder-card-actions">
          <button type="button" class="btn btn-secondary btn-sm btn-toggle-folder">
            ${isEnabled ? 'Jeda' : 'Aktifkan'}
          </button>
          <button type="button" class="btn btn-secondary btn-sm btn-scan-folder" title="Pindai folder ini">
            🔄 Pindai
          </button>
          <button type="button" class="btn btn-danger btn-sm btn-delete-folder" title="Hapus dari daftar indeks">
            🗑️ Hapus
          </button>
        </div>
      `;

      card.querySelector('.btn-toggle-folder').addEventListener('click', async () => {
        try {
          const res = await fetch(apiUrl(`/api/folders/${folder.id}`), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: !isEnabled })
          });
          if (res.ok) {
            alertToast(`Folder ${!isEnabled ? 'diaktifkan' : 'dinonaktifkan'}`);
            loadFoldersAndDocuments();
          }
        } catch (err) {
          alert('Gagal mengubah status: ' + err.message);
        }
      });

      card.querySelector('.btn-scan-folder').addEventListener('click', async () => {
        try {
          const res = await fetch(apiUrl('/api/indexer/scan'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folderId: folder.id })
          });
          if (res.ok) {
            alertToast('Pemindaian folder dimulai...');
            pollIndexerStatus();
          }
        } catch (err) {
          alert('Gagal memindai: ' + err.message);
        }
      });

      card.querySelector('.btn-delete-folder').addEventListener('click', async () => {
        if (!confirm(`Hapus folder ini dari daftar indeks?\n(File asli di disk TIDAK akan dihapus)\n\n${folder.path}`)) {
          return;
        }
        try {
          const res = await fetch(apiUrl(`/api/folders/${folder.id}`), {
            method: 'DELETE'
          });
          if (res.ok) {
            alertToast('Folder dan indeksnya berhasil dihapus');
            loadFoldersAndDocuments();
          }
        } catch (err) {
          alert('Gagal menghapus folder: ' + err.message);
        }
      });

      foldersGrid.appendChild(card);
    });
  }

  function renderVaultBreadcrumb() {
    const bar = document.getElementById('explorerBreadcrumbBar');
    if (!bar) return;
    const parts = currentVaultSubPath ? currentVaultSubPath.split('/').filter(Boolean) : [];
    let html = `<span class="breadcrumb-item ${parts.length === 0 ? 'active' : ''}" data-subpath="">🏠 Vault Root</span>`;
    let acc = [];
    parts.forEach((p, idx) => {
      acc.push(p);
      const sub = acc.join('/');
      const isLast = idx === parts.length - 1;
      html += ` <span style="opacity:0.5;">/</span> <span class="breadcrumb-item ${isLast ? 'active' : ''}" data-subpath="${escapeHtml(sub)}">📁 ${escapeHtml(p)}</span>`;
    });
    bar.innerHTML = html;
    bar.querySelectorAll('.breadcrumb-item:not(.active)').forEach(el => {
      el.addEventListener('click', () => {
        currentVaultSubPath = el.getAttribute('data-subpath') || '';
        loadFoldersAndDocuments();
      });
    });
  }

  function renderIndexedDocsTable() {
    if (!indexedFilesTableBody) return;
    indexedFilesTableBody.innerHTML = '';
    renderVaultBreadcrumb();

    const vaultFolders = Array.isArray(currentVaultListing.folders) ? currentVaultListing.folders : [];
    const vaultFiles = Array.isArray(currentVaultListing.files) ? currentVaultListing.files : [];
    const useVaultExplorer = isServerAvailable && (vaultFolders.length > 0 || vaultFiles.length > 0 || currentVaultSubPath !== '');
    const docsToDisplay = useVaultExplorer ? vaultFiles : indexedDocsList;

    if (indexedFilesBadge) {
      const totalItems = vaultFolders.length + docsToDisplay.length;
      indexedFilesBadge.textContent = `${docsToDisplay.length} berkas${vaultFolders.length ? `, ${vaultFolders.length} folder` : ''}`;
      if (!useVaultExplorer) indexedFilesBadge.textContent = `${indexedDocsList.length} berkas`;
    }

    if (vaultFolders.length === 0 && (!Array.isArray(docsToDisplay) || docsToDisplay.length === 0)) {
      indexedFilesTableBody.innerHTML = `
        <tr>
          <td colspan="6" class="table-empty-cell">${currentVaultSubPath ? 'Folder ini masih kosong. Unggah dokumen atau buat subfolder baru.' : 'Belum ada dokumen. Klik Unggah Dokumen atau Tambah Folder.'}</td>
        </tr>
      `;
      return;
    }

    const isViewer = document.body.classList.contains('role-viewer');

    // 1. Back to parent row if inside subfolder
    if (currentVaultSubPath) {
      const parentParts = currentVaultSubPath.split('/').filter(Boolean);
      parentParts.pop();
      const parentSub = parentParts.join('/');
      const upTr = document.createElement('tr');
      upTr.className = 'vault-folder-row';
      upTr.innerHTML = `
        <td colspan="6" style="cursor:pointer; font-weight:600; color:var(--accent-cyan, #38bdf8);">
          ⬆️ .. (Kembali ke ${parentSub ? escapeHtml(parentSub) : 'Vault Root'})
        </td>
      `;
      upTr.addEventListener('click', () => {
        currentVaultSubPath = parentSub;
        loadFoldersAndDocuments();
      });
      indexedFilesTableBody.appendChild(upTr);
    }

    // 2. Subfolder rows
    vaultFolders.forEach(folder => {
      const fTr = document.createElement('tr');
      fTr.className = 'vault-folder-row';
      fTr.innerHTML = `
        <td style="cursor:pointer;">
          <span style="margin-right: 0.35rem;">📁</span>
          <strong>${escapeHtml(folder.name)}</strong>
        </td>
        <td><code>FOLDER</code></td>
        <td>—</td>
        <td>—</td>
        <td><span class="badge badge-success">Folder</span></td>
        <td>
          <div class="doc-item-actions">
            <button type="button" class="btn-doc-action btn-enter-folder" title="Buka subfolder ini">📂 Buka</button>
          </div>
        </td>
      `;
      const openSub = () => {
        currentVaultSubPath = folder.subPath;
        loadFoldersAndDocuments();
      };
      fTr.querySelector('td').addEventListener('click', openSub);
      fTr.querySelector('.btn-enter-folder').addEventListener('click', openSub);
      indexedFilesTableBody.appendChild(fTr);
    });

    // 3. Document file rows
    docsToDisplay.forEach(doc => {
      const tr = document.createElement('tr');
      const ext = (doc.extension || '').toLowerCase();
      let docIcon = '📄';
      if (ext === '.pdf') docIcon = '📕';
      else if (ext === '.docx') docIcon = '📘';
      else if (ext === '.xlsx') docIcon = '📗';
      else if (ext === '.md') docIcon = '📝';

      const displayName = doc.file_name || doc.fileName || doc.name || (doc.path ? doc.path.split(/[/\\]/).pop() : '') || '(Tanpa Nama)';
      const formattedSize = docEngine.formatSize(doc.size || 0);
      const chunkCount = doc.chunk_count !== undefined ? doc.chunk_count : (doc.chunkCount || 0);

      let statusBadge = '<span class="badge badge-success">✓ Terindeks</span>';
      if (doc.status === 'failed' || doc.status === 'error') {
        statusBadge = `<span class="badge badge-danger" title="${escapeHtml(doc.last_error || 'Gagal diproses')}">✕ Gagal</span>`;
      } else if (doc.status === 'processing' || doc.status === 'pending') {
        statusBadge = '<span class="badge badge-warning">⏳ Memproses</span>';
      }

      tr.innerHTML = `
        <td>
          <span style="margin-right: 0.35rem;">${docIcon}</span>
          <strong title="${escapeHtml(doc.path || displayName)}">${escapeHtml(displayName)}</strong>
        </td>
        <td><code>${escapeHtml(ext.toUpperCase())}</code></td>
        <td>${formattedSize}</td>
        <td>${chunkCount} unit</td>
        <td>${statusBadge}</td>
        <td>
          <div class="doc-item-actions">
            ${doc.id ? `<button type="button" class="btn-doc-action btn-download-doc" title="Unduh Dokumen ke Perangkat Anda">⬇️ Unduh</button>` : ''}
            ${(!isViewer && useVaultExplorer) ? `<button type="button" class="btn-doc-action btn-delete-vault-doc" title="Hapus Berkas dari Vault" style="color:#ef4444;">🗑️</button>` : ''}
            <button type="button" class="btn-doc-action btn-open-file" title="Buka berkas">📂 Buka</button>
          </div>
        </td>
      `;

      const dlBtn = tr.querySelector('.btn-download-doc');
      if (dlBtn) {
        dlBtn.addEventListener('click', () => {
          window.open(apiUrl('/api/vault/download?id=' + encodeURIComponent(doc.id)), '_blank');
        });
      }

      const delBtn = tr.querySelector('.btn-delete-vault-doc');
      if (delBtn) {
        delBtn.addEventListener('click', async () => {
          if (!confirm(`Hapus permanen berkas "${displayName}" dari Vault?`)) return;
          const q = doc.id ? ('id=' + encodeURIComponent(doc.id)) : ('path=' + encodeURIComponent(doc.path));
          const res = await fetch(apiUrl('/api/vault/file?' + q), { method: 'DELETE' });
          if (res.ok) {
            alertToast(`Berkas "${displayName}" dihapus.`);
            await loadFoldersAndDocuments();
          } else {
            const err = await res.json().catch(() => ({}));
            alert(err.error || 'Gagal menghapus berkas.');
          }
        });
      }

      tr.querySelector('.btn-open-file').addEventListener('click', () => {
        openLocalPath(doc.path, false, doc.id);
      });

      indexedFilesTableBody.appendChild(tr);
    });
  }

  // --- DOCUMENT SEARCH ---
  async function performDocumentSearch(page = 1) {
    if (!isServerAvailable) {
      if (countSearchResults) countSearchResults.style.display = 'none';
      if (searchResultsList) {
        searchResultsList.innerHTML = `
          <div class="search-empty-state">
            <p>Fitur pencarian dokumen memerlukan server lokal. Jalankan <code>npm start</code> di terminal.</p>
          </div>
        `;
      }
      return;
    }

    const query = searchQuery.trim();
    if (!query) {
      if (countSearchResults) countSearchResults.style.display = 'none';
      renderSearchEmptyPrompt();
      return;
    }

    try {
      const params = new URLSearchParams({
        q: query,
        mode: searchMode,
        scope: searchScope,
        page: String(page),
        limit: '10'
      });

      const res = await fetch(apiUrl(`/api/search?${params.toString()}`));
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      searchResults = data;

      // Update search badge on domain tab
      if (countSearchResults) {
        const docCount = data.total || 0;
        countSearchResults.textContent = docCount;
        countSearchResults.style.display = docCount > 0 ? 'inline-block' : 'none';
      }

      if (currentDomain === 'search') {
        renderSearchResultsUI(data);
      }
    } catch (err) {
      console.error('Search error:', err);
      if (currentDomain === 'search' && searchResultsList) {
        searchResultsList.innerHTML = `
          <div class="search-empty-state">
            <p>Terjadi kesalahan saat mencari dokumen: ${escapeHtml(err.message)}</p>
          </div>
        `;
      }
    }
  }

  function renderSearchResultsUI(data) {
    if (!searchResultsList) return;
    searchResultsList.innerHTML = '';

    const query = searchQuery.trim();
    const docData = (data && data.documents) ? data.documents : (data || {});
    const items = docData.results || docData.items || [];
    const total = (docData.total !== undefined) ? docData.total : items.length;
    const mode = docData.mode || data.mode || searchMode;
    const modeLabel = (mode === 'exact')
      ? 'Mode A: Frasa Tepat (Exact Verbatim Phrase)'
      : 'Mode B: Semua Kata (All Terms dalam 1 Kalimat)';

    if (searchSummaryText) {
      searchSummaryText.innerHTML = `Menampilkan <strong>${total}</strong> hasil untuk <strong>"${escapeHtml(query)}"</strong> (${modeLabel})`;
    }

    if (!items || items.length === 0) {
      searchResultsList.innerHTML = `
        <div class="search-empty-state">
          <div class="empty-icon">🔍</div>
          <h4 style="margin-bottom: 0.5rem; color: var(--text-main);">Tidak ditemukan kecocokan dokumen</h4>
          <p style="color: var(--text-muted); font-size: 0.88rem;">
            Tidak ada kutipan teks yang cocok dengan kata kunci <strong>"${escapeHtml(query)}"</strong> dalam mode <em>${modeLabel}</em>.
            <br>Coba periksa ejaan, gunakan kata kunci lebih umum, atau beralih ke mode <strong>Semua Kata</strong>.
          </p>
        </div>
      `;
      if (searchPaginationBar) searchPaginationBar.style.display = 'none';
      return;
    }

    items.forEach(item => {
      const card = document.createElement('div');
      card.className = 'search-result-card';
      const fileName = item.filename || item.fileName || '';
      const filePath = item.filePath || item.path || '';
      const ext = (item.extension || '').toLowerCase();
      const locationLabel = item.locationLabel || item.sourceLocation || 'Dokumen';
      const snippetHtml = item.highlightedHtml || item.snippetHtml || escapeHtml(item.snippet || '');

      let docIcon = '📄';
      if (ext === '.pdf') docIcon = '📕';
      else if (ext === '.docx') docIcon = '📘';
      else if (ext === '.xlsx') docIcon = '📊';

      card.innerHTML = `
        <div class="search-result-header">
          <div class="search-result-title-group">
            <span style="font-size: 1.2rem;">${docIcon}</span>
            <span class="search-result-filename">${escapeHtml(fileName)}</span>
            <span class="badge-tag">${escapeHtml(ext.toUpperCase())}</span>
          </div>
          <div class="search-location-badge">
            📍 ${escapeHtml(locationLabel)}
          </div>
        </div>
        <div class="search-result-snippet">
          "${snippetHtml}"
        </div>
        <div class="search-result-footer" style="display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap;">
          <span class="search-result-path" title="${escapeHtml(filePath)}">
            ${escapeHtml(filePath)}
          </span>
          <div class="search-result-actions">
            <button type="button" class="btn btn-secondary btn-sm btn-open-file" title="Buka berkas di aplikasi default">
              📂 Buka Berkas
            </button>
            <button type="button" class="btn btn-secondary btn-sm btn-open-folder" title="Tampilkan lokasi berkas di explorer">
              📍 Buka Folder
            </button>
          </div>
        </div>
      `;

      card.querySelector('.btn-open-file').addEventListener('click', () => {
        openLocalPath(filePath, false, item.documentId || item.docId || item.id);
      });

      const openFolderBtn = card.querySelector('.btn-open-folder');
      if (openFolderBtn) {
        if (!isLocalClientHost()) {
          openFolderBtn.style.display = 'none';
        } else {
          openFolderBtn.addEventListener('click', () => {
            openLocalPath(filePath, true);
          });
        }
      }

      searchResultsList.appendChild(card);
    });

    // Pagination
    if (searchPaginationBar) {
      if (data.totalPages > 1) {
        searchPaginationBar.style.display = 'flex';
        if (paginationInfo) paginationInfo.textContent = `Halaman ${data.page} dari ${data.totalPages}`;
        if (prevPageBtn) prevPageBtn.disabled = data.page <= 1;
        if (nextPageBtn) nextPageBtn.disabled = data.page >= data.totalPages;
      } else {
        searchPaginationBar.style.display = 'none';
      }
    }
  }

  function renderSearchEmptyPrompt() {
    if (searchSummaryText) {
      searchSummaryText.innerHTML = 'Ketik kata kunci pada search bar untuk mencari kutipan teks dalam dokumen.';
    }
    if (searchResultsList) {
      searchResultsList.innerHTML = `
        <div class="search-empty-state">
          <div class="empty-icon">📁</div>
          <h4 style="margin-bottom: 0.5rem; color: var(--text-main);">Pencarian Teks Dokumen Lokal</h4>
          <p style="color: var(--text-muted); font-size: 0.88rem;">
            Mendukung pencarian pada berkas <strong>.md, .pdf, .docx, .xlsx</strong>.<br>
            Gunakan <strong>Mode A (Frasa Tepat)</strong> untuk menemukan kalimat verbatim, atau <strong>Mode B (Semua Kata)</strong> untuk menemukan kata-kata tanpa harus berurutan dalam satu kalimat.
          </p>
        </div>
      `;
    }
    if (searchPaginationBar) searchPaginationBar.style.display = 'none';
  }

  function isLocalClientHost() {
    const host = (window.location.hostname || '').toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  }

  async function openLocalPath(filePath, folderOnly = false, docId = null) {
    if (!filePath && !docId) return;
    if (!isServerAvailable) {
      alert('Server lokal tidak aktif untuk membuka berkas.');
      return;
    }

    // Remote client: never launch explorer.exe on the server; open/download on client instead
    if (!isLocalClientHost()) {
      if (folderOnly) {
        alertToast('Buka folder Explorer hanya tersedia saat diakses langsung dari komputer host.');
        return;
      }
      const query = docId
        ? 'id=' + encodeURIComponent(docId)
        : 'path=' + encodeURIComponent(filePath);
      window.open(apiUrl('/api/vault/download?' + query + '&inline=1'), '_blank');
      return;
    }

    try {
      const res = await fetch(apiUrl('/api/open-file'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: filePath, folderOnly })
      });
      const result = await res.json();
      if (result.ok) {
        alertToast(folderOnly ? 'Membuka folder...' : 'Membuka berkas...');
      } else {
        alert(`Gagal membuka berkas: ${result.error || 'Terjadi kesalahan'}`);
      }
    } catch (err) {
      alert('Gagal membuka berkas: ' + err.message);
    }
  }

  function setupCollapsible(headerId) {
    const header = document.getElementById(headerId);
    if (!header) return;
    const parent = header.closest('.form-group-collapsible');
    header.addEventListener('click', () => {
      parent.classList.toggle('collapsed');
    });
  }

  // --- RENDER LOGIC ---
  function renderAll() {
    renderTagChips();
    if (currentDomain === 'kanban') {
      renderWorkflowActiveView();
    } else {
      renderCards();
    }
    updateTabCounts();
  }

  function renderTagChips() {
    const activeCards = cards.filter(c => !c.archived);
    const allTags = metaEngine.extractAllTags(activeCards);
    const tagBarSection = document.getElementById('tagBarSection');
    tagChipsContainer.innerHTML = '';

    if (allTags.length === 0) {
      if (tagBarSection) tagBarSection.style.display = 'none';
      return;
    }

    if (tagBarSection) tagBarSection.style.display = 'block';

    const parsed = metaEngine.parseQuery(searchQuery);
    const activeTags = parsed.requiredTags || parsed.orTags || [];

    allTags.forEach(({ tag, count, color }) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      const isActive = activeTags.includes(tag);
      chip.className = `tag-chip ${isActive ? 'active' : ''}`;
      chip.innerHTML = `
        <span style="color:${color}">●</span>
        <span>#${tag}</span>
        <span class="tag-chip-count">${count}</span>
      `;

      chip.addEventListener('click', () => {
        handleTagChipClick(tag);
      });

      tagChipsContainer.appendChild(chip);
    });
  }

  /**
   * Interactive multi-tag filter toggle:
   * Clicking tag combines with '+' e.g. "#link" -> "#link+#role"
   */
  function handleTagChipClick(tag) {
    const cleanTag = String(tag || '').replace(/^#/, '').trim();
    if (!cleanTag) return;
    const tagToken = `#${cleanTag}`;

    if (!searchQuery || !searchQuery.trim()) {
      searchQuery = tagToken;
    } else {
      const parts = searchQuery.split('+').map(p => p.trim()).filter(Boolean);
      const lowerClean = cleanTag.toLowerCase();
      const hasTag = parts.some(p => p.replace(/^tag:/i, '').replace(/^#/, '').toLowerCase() === lowerClean);

      if (hasTag) {
        const remaining = parts.filter(p => p.replace(/^tag:/i, '').replace(/^#/, '').toLowerCase() !== lowerClean);
        searchQuery = remaining.join('+');
      } else {
        searchQuery = `${parts.join('+')}+${tagToken}`;
      }
    }

    searchInput.value = searchQuery;
    clearSearchBtn.style.display = searchQuery ? 'inline-block' : 'none';
    renderAll();
  }

  function renderCards() {
    const parsedQuery = metaEngine.parseQuery(searchQuery);

    // Update filter notice
    if (!parsedQuery.isEmpty) {
      filterNotice.style.display = 'flex';
      let displayMsg = '';
      if (parsedQuery.mode === 'AND_TAGS') {
        displayMsg = `Wajib semua tag: [${parsedQuery.requiredTags.join(' + ')}]`;
      } else if (parsedQuery.mode === 'OR_TAGS') {
        displayMsg = `Salah satu tag: [${parsedQuery.orTags.join(' atau ')}]`;
      } else {
        displayMsg = `"${searchQuery}"`;
      }
      filterQueryDisplay.textContent = displayMsg;
    } else {
      filterNotice.style.display = 'none';
    }

    // Filter matching cards: strictly Notice Board notes (non-kanban, non-archived)
    const noticeCards = cards.filter(c => !c.archived && !isKanbanTask(c));
    let filtered = noticeCards.filter(card => metaEngine.matches(card, parsedQuery));
    if (activeProjectFilter && activeProjectFilter !== 'all') {
      filtered = filtered.filter(c => String(c.project || 'General').trim().toLowerCase() === activeProjectFilter.toLowerCase());
    }

    // Tab-based filtering
    if (currentTab === 'pinned') {
      filtered = filtered.filter(c => c.pinned);
      cardsSectionTitle.textContent = '📌 Disematkan';
    } else if (currentTab === 'documents') {
      filtered = filtered.filter(c => Array.isArray(c.attachments) && c.attachments.length > 0);
      cardsSectionTitle.textContent = '📁 Dokumen Terlampir';
    } else if (currentTab === 'reminders') {
      filtered = filtered.filter(c => c.reminder && c.reminder.datetime);
      cardsSectionTitle.textContent = '⏰ Reminder';
    } else if (currentTab === 'checklist') {
      filtered = filtered.filter(c => Array.isArray(c.checklist) && c.checklist.length > 0);
      cardsSectionTitle.textContent = '✅ Checklist';
    } else {
      cardsSectionTitle.textContent = '📋 Catatan';
    }

    const cardsSectionHeader = document.getElementById('cardsSectionHeader');

    // Separate pinned cards if in 'all' tab
    if (currentTab === 'all' && parsedQuery.isEmpty) {
      const pinnedCards = filtered.filter(c => c.pinned);
      const regularCards = filtered.filter(c => !c.pinned);

      if (pinnedCards.length > 0) {
        pinnedSection.style.display = 'block';
        pinnedBadge.textContent = `${pinnedCards.length}`;
        renderCardList(pinnedGrid, pinnedCards);
      } else {
        pinnedSection.style.display = 'none';
      }

      if (cardsSectionHeader) {
        cardsSectionHeader.style.display = (pinnedCards.length > 0 && regularCards.length > 0) ? 'flex' : 'none';
      }

      cardsBadge.textContent = `${regularCards.length}`;
      renderCardList(cardsGrid, regularCards);

      if (filtered.length === 0) {
        emptyState.style.display = 'flex';
        cardsSection.style.display = 'none';
      } else {
        emptyState.style.display = 'none';
        cardsSection.style.display = 'block';
      }
    } else {
      // Flat list for specific tabs or active search
      pinnedSection.style.display = 'none';
      if (cardsSectionHeader) cardsSectionHeader.style.display = 'flex';
      cardsSection.style.display = filtered.length > 0 ? 'block' : 'none';
      cardsBadge.textContent = `${filtered.length}`;
      renderCardList(cardsGrid, filtered);

      if (filtered.length === 0) {
        emptyState.style.display = 'flex';
        emptyDesc.textContent = searchQuery
          ? `Tidak ada kartu dengan pencarian "${searchQuery}".`
          : 'Belum ada catatan pada kategori ini.';
      } else {
        emptyState.style.display = 'none';
      }
    }
  }

  function renderCardList(container, cardItems) {
    container.innerHTML = '';
    const isFree = currentDensity === 'free';
    
    if (isFree) {
      container.classList.remove('masonry-active');
      container.classList.add('free-canvas');
      container.style.height = '';
    } else {
      container.classList.remove('free-canvas');
    }

    cardItems.forEach((card, index) => {
      const cardEl = createCardElement(card);
      container.appendChild(cardEl);

      if (isFree) {
        cardEl.style.width = '';
        setupFreeCardPosition(cardEl, card, index, container);
        attachCardDrag(cardEl, card, container);
      } else {
        cardEl.style.position = '';
        cardEl.style.left = '';
        cardEl.style.top = '';
        cardEl.style.width = '';
        cardEl.style.zIndex = '';
        cardEl.style.transform = '';

        // Re-layout masonry when card images finish loading
        cardEl.querySelectorAll('img').forEach(img => {
          if (!img.complete) {
            img.addEventListener('load', () => layoutMasonryGrid(container), { once: true });
          }
        });
      }
    });

    if (isFree) {
      adjustFreeContainerHeight(container);
    } else {
      container.style.minHeight = '';
      container.classList.remove('masonry-active');
      container.style.height = '';
      // Mark cards whose inner body overflows the uniform grid height so user can open Preview Detail
      requestAnimationFrame(() => {
        container.querySelectorAll(':scope > .card').forEach(el => {
          el.style.position = '';
          el.style.left = '';
          el.style.top = '';
          el.style.width = '';
          const bodyClip = el.querySelector(':scope > .card-body-clip');
          const target = bodyClip || el;
          if (target.scrollHeight > target.clientHeight + 4) {
            el.classList.add('is-overflowed');
          } else {
            el.classList.remove('is-overflowed');
          }
        });
      });
    }
  }

  function renderKanbanView() {
    if (!kanbanBoardContainer) return;
    kanbanBoardContainer.innerHTML = '';

    const parsedQuery = metaEngine.parseQuery(searchQuery);
    const kanbanTasks = cards.filter(c => !c.archived && isKanbanTask(c));
    let filteredTasks = kanbanTasks.filter(c => metaEngine.matches(c, parsedQuery));
    if (activeProjectFilter && activeProjectFilter !== 'all') {
      filteredTasks = filteredTasks.filter(c => String(c.project || 'General').trim().toLowerCase() === activeProjectFilter.toLowerCase());
    }

    // My Tasks filter
    if (myTasksFilterActive && currentUser) {
      filteredTasks = filteredTasks.filter(c => Array.isArray(c.assignees) && c.assignees.includes(currentUser.username));
    }

    if (kanbanTotalBadge) {
      kanbanTotalBadge.textContent = `${kanbanTasks.length} Tugas`;
    }

    const kanbanSectionWrap = kanbanView ? kanbanView.querySelector('.kanban-section') : null;

    if (kanbanTasks.length === 0) {
      if (kanbanEmptyState) kanbanEmptyState.style.display = 'flex';
      if (kanbanSectionWrap) kanbanSectionWrap.style.display = 'none';
      return;
    } else {
      if (kanbanEmptyState) kanbanEmptyState.style.display = 'none';
      if (kanbanSectionWrap) kanbanSectionWrap.style.display = 'block';
    }

    KANBAN_COLUMNS.forEach(col => {
      const colCards = filteredTasks.filter(c => c.status === col.id);

      const colEl = document.createElement('div');
      colEl.className = `kanban-column kanban-col-${col.id}`;
      colEl.setAttribute('data-status', col.id);

      // Column Header
      const headerEl = document.createElement('div');
      headerEl.className = 'kanban-column-header';
      headerEl.innerHTML = `
        <div class="kanban-col-title-group">
          <span class="kanban-col-icon">${col.icon}</span>
          <h3 class="kanban-col-title">${escapeHtml(col.label)}</h3>
          <span class="kanban-col-badge">${colCards.length}</span>
        </div>
        <button type="button" class="kanban-add-card-btn" title="Tambah kartu baru ke status ${escapeHtml(col.label)}" data-status="${col.id}">＋</button>
      `;

      headerEl.querySelector('.kanban-add-card-btn').addEventListener('click', () => {
        openCardModal(null, 'kanban', col.id);
      });

      // Column Body (Cards & Drop zone)
      const bodyEl = document.createElement('div');
      bodyEl.className = 'kanban-column-body';
      bodyEl.setAttribute('data-status', col.id);

      // Drag and drop listeners for column body
      bodyEl.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        bodyEl.classList.add('kanban-drop-target');
      });

      bodyEl.addEventListener('dragleave', (e) => {
        if (!bodyEl.contains(e.relatedTarget)) {
          bodyEl.classList.remove('kanban-drop-target');
        }
      });

      bodyEl.addEventListener('drop', async (e) => {
        e.preventDefault();
        bodyEl.classList.remove('kanban-drop-target');
        const cardId = e.dataTransfer.getData('text/plain');
        if (!cardId) return;

        const targetCard = cards.find(c => String(c.id) === String(cardId));
        if (targetCard && targetCard.status !== col.id) {
          targetCard.status = col.id;
          targetCard.updatedAt = new Date().toISOString();
          recordCardActivity(targetCard, `memindahkan status ke ${col.label}`);
          await saveSingleCard(targetCard);
          renderKanbanView();
          updateTabCounts();
          alertToast(`Tugas "${targetCard.title || 'Tugas'}" dipindah ke ${col.label}`);
        }
      });

      if (colCards.length === 0) {
        const emptyDrop = document.createElement('div');
        emptyDrop.className = 'kanban-empty-drop-hint';
        emptyDrop.innerHTML = `<span>Tarik tugas ke sini</span>`;
        bodyEl.appendChild(emptyDrop);
      } else {
        colCards.forEach(card => {
          const cardEl = createCardElement(card);
          cardEl.classList.add('kanban-card');
          cardEl.setAttribute('draggable', 'true');

          cardEl.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('text/plain', String(card.id));
            e.dataTransfer.effectAllowed = 'move';
            cardEl.classList.add('kanban-card-dragging');
          });

          cardEl.addEventListener('dragend', () => {
            cardEl.classList.remove('kanban-card-dragging');
            document.querySelectorAll('.kanban-column-body').forEach(b => b.classList.remove('kanban-drop-target'));
          });

          bodyEl.appendChild(cardEl);
        });
      }

      colEl.appendChild(headerEl);
      colEl.appendChild(bodyEl);
      kanbanBoardContainer.appendChild(colEl);
    });
  }

  function renderWorkflowActiveView() {
    if (currentWorkflowView === 'timeline') {
      renderTimelineView();
    } else if (currentWorkflowView === 'calendar') {
      renderCalendarView();
    } else if (currentWorkflowView === 'table') {
      renderTableView();
    } else {
      renderKanbanView();
    }
  }

  function renderTableView() {
    if (!flowTableBody) return;
    flowTableBody.innerHTML = '';

    const kanbanTasks = cards.filter(c => !c.archived && isKanbanTask(c));
    const parsedQuery = metaEngine.parseQuery(searchQuery);
    let filteredTasks = kanbanTasks.filter(c => metaEngine.matches(c, parsedQuery));

    // Secondary table quick filter
    if (tableFilterText) {
      filteredTasks = filteredTasks.filter(t => {
        const titleMatch = (t.title || '').toLowerCase().includes(tableFilterText);
        const statusMatch = (t.status || '').toLowerCase().includes(tableFilterText);
        const priorityMatch = ((t.priority || (t.metadata && t.metadata.priority)) || '').toLowerCase().includes(tableFilterText);
        const tagsMatch = Array.isArray(t.tags) && t.tags.some(tag => tag.toLowerCase().includes(tableFilterText));
        return titleMatch || statusMatch || priorityMatch || tagsMatch;
      });
    }

    // My Tasks filter
    if (myTasksFilterActive && currentUser) {
      filteredTasks = filteredTasks.filter(t => Array.isArray(t.assignees) && t.assignees.includes(currentUser.username));
    }

    if (tableTotalCount) {
      tableTotalCount.textContent = `${filteredTasks.length} Tugas Terdaftar`;
    }

    // Sort order mapping
    const STATUS_RANK = { backlog: 0, todo: 1, in_progress: 2, review: 3, done: 4 };
    const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3 };

    filteredTasks.sort((a, b) => {
      let valA, valB;
      if (tableSortKey === 'status') {
        valA = STATUS_RANK[a.status] !== undefined ? STATUS_RANK[a.status] : 99;
        valB = STATUS_RANK[b.status] !== undefined ? STATUS_RANK[b.status] : 99;
      } else if (tableSortKey === 'priority') {
        const pA = getCardPriority(a);
        const pB = getCardPriority(b);
        valA = pA ? PRIORITY_RANK[pA.id] : 99;
        valB = pB ? PRIORITY_RANK[pB.id] : 99;
      } else if (tableSortKey === 'dueDate') {
        valA = a.dueDate || (a.reminder && a.reminder.datetime ? a.reminder.datetime.slice(0, 10) : a.startDate) || '9999-99-99';
        valB = b.dueDate || (b.reminder && b.reminder.datetime ? b.reminder.datetime.slice(0, 10) : b.startDate) || '9999-99-99';
      } else if (tableSortKey === 'checklist') {
        const lenA = Array.isArray(a.checklist) ? a.checklist.length : 0;
        const compA = lenA ? a.checklist.filter(c => c.done).length : 0;
        const lenB = Array.isArray(b.checklist) ? b.checklist.length : 0;
        const compB = lenB ? b.checklist.filter(c => c.done).length : 0;
        valA = lenA ? (compA / lenA) : -1;
        valB = lenB ? (compB / lenB) : -1;
      } else {
        // default: title
        valA = (a.title || '').toLowerCase();
        valB = (b.title || '').toLowerCase();
      }

      let cmp = 0;
      if (typeof valA === 'string') {
        cmp = valA.localeCompare(valB);
      } else {
        cmp = valA > valB ? 1 : (valA < valB ? -1 : 0);
      }
      return tableSortDirection === 'asc' ? cmp : -cmp;
    });

    // Update Header Sort Icons
    document.querySelectorAll('.flow-database-table th.sortable-th').forEach(th => {
      const key = th.getAttribute('data-sort-key');
      const icon = th.querySelector('.sort-icon');
      if (key === tableSortKey) {
        th.classList.add('active-sort');
        if (icon) icon.textContent = tableSortDirection === 'asc' ? '▲' : '▼';
      } else {
        th.classList.remove('active-sort');
        if (icon) icon.textContent = '↕';
      }
    });

    if (filteredTasks.length === 0) {
      const emptyRow = document.createElement('tr');
      emptyRow.className = 'table-empty-row';
      emptyRow.innerHTML = `<td colspan="8">Tidak ada tugas alur kerja yang cocok dengan filter</td>`;
      flowTableBody.appendChild(emptyRow);
      return;
    }

    filteredTasks.forEach(task => {
      const row = document.createElement('tr');
      const colDef = KANBAN_COLUMNS.find(c => c.id === task.status) || KANBAN_COLUMNS[1];
      const pInfo = getCardPriority(task);

      // Date string
      let dateDisplay = '—';
      if (task.startDate && task.dueDate) {
        dateDisplay = `${task.startDate} s.d. ${task.dueDate}`;
      } else if (task.dueDate) {
        dateDisplay = `🎯 ${task.dueDate}`;
      } else if (task.startDate) {
        dateDisplay = `📅 ${task.startDate}`;
      } else if (task.reminder && task.reminder.datetime) {
        dateDisplay = `⏰ ${task.reminder.datetime.slice(0, 10)}`;
      }

      // Checklist progress
      let checklistDisplay = '—';
      if (Array.isArray(task.checklist) && task.checklist.length > 0) {
        const total = task.checklist.length;
        const completed = task.checklist.filter(c => c.done).length;
        const percentage = Math.round((completed / total) * 100);
        const isComplete = (completed === total);
        checklistDisplay = `
          <div style="display:flex; align-items:center; gap:6px;">
            <div class="checklist-progress-track" style="width: 50px; flex:none;">
              <div class="checklist-progress-fill ${isComplete ? 'is-complete' : ''}" style="width: ${percentage}%"></div>
            </div>
            <span class="checklist-progress-badge ${isComplete ? 'is-complete' : ''}" style="font-size:0.68rem; padding:1px 4px;">
              ${completed}/${total}
            </span>
          </div>
        `;
      }

      // Tags display
      let tagsDisplay = '';
      if (Array.isArray(task.tags) && task.tags.length > 0) {
        tagsDisplay = task.tags.slice(0, 3).map(t => `<span class="card-tag-pill" style="--tag-color:${metaEngine.getTagColor(t)}; font-size:0.65rem; padding:1px 5px; cursor:pointer;" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</span>`).join(' ');
      } else {
        tagsDisplay = '<span style="color:var(--text-muted); font-size:0.75rem;">—</span>';
      }

      row.innerHTML = `
        <td>
          <div class="table-task-title-cell" title="Klik untuk edit tugas">
            <span style="color: ${task.color || 'var(--accent-primary)'}; font-size: 0.9rem;">●</span>
            <span>${escapeHtml(task.title || 'Tanpa Judul')}</span>
          </div>
        </td>
        <td>
          <span class="card-status-badge status-${task.status}">
            ${colDef.icon} ${colDef.label}
          </span>
        </td>
        <td>
          ${pInfo ? `<span class="card-priority-badge priority-${pInfo.id}">${pInfo.shortLabel}</span>` : '<span style="color:var(--text-muted); font-size:0.75rem;">—</span>'}
        </td>
        <td style="font-size: 0.78rem;">
          ${dateDisplay}
        </td>
        <td>
          ${checklistDisplay}
        </td>
        <td>
          ${tagsDisplay}
        </td>
        <td style="font-size: 0.75rem;">
          ${Array.isArray(task.assignees) && task.assignees.length > 0
            ? task.assignees.map(username => {
                const user = teamRoster.find(u => u.username === username);
                const name = user ? (user.displayName || user.username) : username;
                return `<span class="card-assignee-chip" title="${escapeHtml(name)}">${escapeHtml(name.charAt(0).toUpperCase())}</span>`;
              }).join('')
            : '<span style="color:var(--text-muted);">—</span>'
          }
        </td>
        <td style="text-align: center;">
          <div style="display:inline-flex; gap:4px;">
            <button type="button" class="btn btn-icon-only" data-action="edit" title="Edit Tugas" style="width:26px; height:26px; font-size:0.75rem; padding:0;">✏️</button>
            <button type="button" class="btn btn-icon-only" data-action="delete" title="Pindahkan ke Arsip & Sampah" style="width:26px; height:26px; font-size:0.75rem; padding:0;">🗑️</button>
          </div>
        </td>
      `;

      // Title click opens modal
      row.querySelector('.table-task-title-cell').addEventListener('click', () => openCardModal(task));
      // Action buttons
      row.querySelector('[data-action="edit"]').addEventListener('click', () => openCardModal(task));
      row.querySelector('[data-action="delete"]').addEventListener('click', () => archiveCard(task.id));

      // Tag click filters
      row.querySelectorAll('[data-tag]').forEach(el => {
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          handleTagChipClick(el.getAttribute('data-tag'));
        });
      });

      flowTableBody.appendChild(row);
    });
  }

  function renderTimelineView() {
    if (!timelineGanttWrapper) return;
    timelineGanttWrapper.innerHTML = '';

    const kanbanTasks = cards.filter(c => !c.archived && isKanbanTask(c));
    const parsedQuery = metaEngine.parseQuery(searchQuery);
    const filteredTasks = kanbanTasks.filter(c => metaEngine.matches(c, parsedQuery));

    // Timeline Window: 14 days
    const totalDays = 14;
    const days = [];
    const startDate = new Date(timelineWindowStart);
    startDate.setHours(0, 0, 0, 0);

    for (let i = 0; i < totalDays; i++) {
      const d = new Date(startDate);
      d.setDate(d.getDate() + i);
      days.push(d);
    }

    const endDate = days[days.length - 1];
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const dayNames = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

    if (timelineRangeLabel) {
      timelineRangeLabel.textContent = `${startDate.getDate()} ${monthNames[startDate.getMonth()]} - ${endDate.getDate()} ${monthNames[endDate.getMonth()]} ${endDate.getFullYear()}`;
    }

    const todayStr = new Date().toISOString().slice(0, 10);

    // Build Table
    const tableEl = document.createElement('div');
    tableEl.className = 'gantt-table';

    // Sidebar
    const sidebarEl = document.createElement('div');
    sidebarEl.className = 'gantt-sidebar';
    sidebarEl.innerHTML = `<div class="gantt-sidebar-header">📋 Tugas & Aktivitas (${filteredTasks.length})</div>`;

    // Canvas
    const canvasEl = document.createElement('div');
    canvasEl.className = 'gantt-canvas';

    // Canvas Header (Dates)
    const headerDatesEl = document.createElement('div');
    headerDatesEl.className = 'gantt-header-dates';
    days.forEach(d => {
      const dStr = d.toISOString().slice(0, 10);
      const isToday = (dStr === todayStr);
      const col = document.createElement('div');
      col.className = `gantt-header-date-col ${isToday ? 'is-today' : ''}`;
      col.innerHTML = `<span>${dayNames[d.getDay()]}</span><strong>${d.getDate()}</strong>`;
      headerDatesEl.appendChild(col);
    });
    canvasEl.appendChild(headerDatesEl);

    if (filteredTasks.length === 0) {
      const emptyRow = document.createElement('div');
      emptyRow.className = 'gantt-sidebar-row';
      emptyRow.innerHTML = `<span style="color:var(--text-muted); font-style:italic;">Belum ada tugas</span>`;
      sidebarEl.appendChild(emptyRow);

      const emptyCanvasRow = document.createElement('div');
      emptyCanvasRow.className = 'gantt-track-row';
      emptyCanvasRow.innerHTML = `<span style="padding-left:1rem; color:var(--text-muted); font-style:italic;">Tugas alur kerja akan muncul sebagai bar horizontal di sini</span>`;
      canvasEl.appendChild(emptyCanvasRow);
    } else {
      filteredTasks.forEach(task => {
        const colDef = KANBAN_COLUMNS.find(c => c.id === task.status) || KANBAN_COLUMNS[1];
        const pInfo = getCardPriority(task);

        // Sidebar row
        const rowSidebar = document.createElement('div');
        rowSidebar.className = 'gantt-sidebar-row';
        rowSidebar.innerHTML = `
          <div style="display:flex; align-items:center; gap:6px; min-width:0; overflow:hidden;">
            ${pInfo ? `<span class="card-priority-badge priority-${pInfo.id}" style="font-size:0.62rem; padding:1px 4px;">${pInfo.shortLabel}</span>` : ''}
            <span class="gantt-task-name" title="${escapeHtml(task.title)}">${escapeHtml(task.title)}</span>
          </div>
          <span class="card-status-badge status-${task.status}" style="font-size:0.65rem; padding:1px 6px;">
            ${colDef.icon} ${colDef.label}
          </span>
        `;
        rowSidebar.addEventListener('click', () => openCardModal(task));
        sidebarEl.appendChild(rowSidebar);

        // Track row in canvas
        const trackRow = document.createElement('div');
        trackRow.className = 'gantt-track-row';

        // Background columns
        days.forEach(d => {
          const dStr = d.toISOString().slice(0, 10);
          const gridCol = document.createElement('div');
          gridCol.className = `gantt-grid-col ${dStr === todayStr ? 'is-today' : ''}`;
          trackRow.appendChild(gridCol);
        });

        // Compute bar span
        const taskStartStr = task.startDate || (task.createdAt ? task.createdAt.slice(0, 10) : todayStr);
        const taskDueStr = task.dueDate || (task.reminder && task.reminder.datetime ? task.reminder.datetime.slice(0, 10) : taskStartStr);

        const taskStartDate = new Date(taskStartStr + 'T00:00:00');
        const taskDueDate = new Date(taskDueStr + 'T23:59:59');

        const windowStartTime = startDate.getTime();
        const windowEndTime = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate(), 23, 59, 59).getTime();
        const windowDuration = windowEndTime - windowStartTime;

        // Check if overlaps window
        if (taskDueDate.getTime() >= windowStartTime && taskStartDate.getTime() <= windowEndTime) {
          const clampedStart = Math.max(taskStartDate.getTime(), windowStartTime);
          const clampedEnd = Math.min(taskDueDate.getTime(), windowEndTime);

          const leftPercent = ((clampedStart - windowStartTime) / windowDuration) * 100;
          const widthPercent = Math.max(2.5, ((clampedEnd - clampedStart) / windowDuration) * 100);

          const barEl = document.createElement('div');
          barEl.className = `gantt-bar-item status-${task.status}`;
          barEl.style.left = `${leftPercent}%`;
          barEl.style.width = `${widthPercent}%`;
          barEl.style.backgroundColor = colDef.color;
          barEl.textContent = task.title;
          barEl.title = `${task.title} (${colDef.label}) : ${taskStartStr} s/d ${taskDueStr}`;

          barEl.addEventListener('click', (e) => {
            e.stopPropagation();
            openCardModal(task);
          });

          trackRow.appendChild(barEl);
        }

        canvasEl.appendChild(trackRow);
      });
    }

    tableEl.appendChild(sidebarEl);
    tableEl.appendChild(canvasEl);
    timelineGanttWrapper.appendChild(tableEl);
  }

  function renderCalendarView() {
    if (!calendarGridContainer) return;
    calendarGridContainer.innerHTML = '';

    const kanbanTasks = cards.filter(c => !c.archived && isKanbanTask(c));
    const parsedQuery = metaEngine.parseQuery(searchQuery);
    const filteredTasks = kanbanTasks.filter(c => metaEngine.matches(c, parsedQuery));

    const year = calendarCurrentDate.getFullYear();
    const month = calendarCurrentDate.getMonth();

    const monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    const dayHeaders = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];

    if (calendarMonthLabel) {
      calendarMonthLabel.textContent = `${monthNames[month]} ${year}`;
    }

    // 1. Day headers
    dayHeaders.forEach(dh => {
      const h = document.createElement('div');
      h.className = 'calendar-day-header';
      h.textContent = dh;
      calendarGridContainer.appendChild(h);
    });

    // 2. Month math
    const firstDayIndex = (new Date(year, month, 1).getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthDays = new Date(year, month, 0).getDate();

    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    // Total cells = 35 or 42
    const totalCells = (firstDayIndex + daysInMonth > 35) ? 42 : 35;

    for (let i = 0; i < totalCells; i++) {
      const cell = document.createElement('div');
      cell.className = 'calendar-day-cell';

      let cellDateNumber = 0;
      let cellDateStr = '';

      if (i < firstDayIndex) {
        // Prev month
        cellDateNumber = prevMonthDays - firstDayIndex + i + 1;
        cell.classList.add('other-month');
        const prevMonth = month === 0 ? 11 : month - 1;
        const prevYear = month === 0 ? year - 1 : year;
        cellDateStr = `${prevYear}-${String(prevMonth + 1).padStart(2, '0')}-${String(cellDateNumber).padStart(2, '0')}`;
      } else if (i >= firstDayIndex + daysInMonth) {
        // Next month
        cellDateNumber = i - (firstDayIndex + daysInMonth) + 1;
        cell.classList.add('other-month');
        const nextMonth = month === 11 ? 0 : month + 1;
        const nextYear = month === 11 ? year + 1 : year;
        cellDateStr = `${nextYear}-${String(nextMonth + 1).padStart(2, '0')}-${String(cellDateNumber).padStart(2, '0')}`;
      } else {
        // Current month
        cellDateNumber = i - firstDayIndex + 1;
        cellDateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(cellDateNumber).padStart(2, '0')}`;
      }

      if (cellDateStr === todayStr) {
        cell.classList.add('is-today');
      }

      // Top row in cell
      const topRow = document.createElement('div');
      topRow.className = 'calendar-cell-top';
      topRow.innerHTML = `<span class="calendar-date-number">${cellDateNumber}</span>`;
      cell.appendChild(topRow);

      // Tasks for this date
      const tasksOnDate = filteredTasks.filter(t => {
        const start = t.startDate || (t.createdAt ? t.createdAt.slice(0, 10) : null);
        const due = t.dueDate || (t.reminder && t.reminder.datetime ? t.reminder.datetime.slice(0, 10) : start);
        if (!due && !start) return false;
        if (start && due && start <= due) {
          return cellDateStr >= start && cellDateStr <= due;
        }
        return cellDateStr === (due || start);
      });

      tasksOnDate.slice(0, 3).forEach(task => {
        const colDef = KANBAN_COLUMNS.find(c => c.id === task.status) || KANBAN_COLUMNS[1];
        const pInfo = getCardPriority(task);
        const chip = document.createElement('div');
        chip.className = `calendar-task-chip status-${task.status}`;
        chip.style.backgroundColor = 'var(--bg-hover)';
        chip.style.borderColor = pInfo ? pInfo.color : colDef.color;
        chip.innerHTML = `
          ${pInfo ? `<span style="font-size:0.68rem;">${pInfo.shortLabel.split(' ')[0]}</span>` : `<span>${colDef.icon}</span>`}
          <span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(task.title)}</span>
        `;
        chip.title = `${task.title} (${colDef.label}${pInfo ? ' - ' + pInfo.label : ''})`;
        chip.addEventListener('click', (e) => {
          e.stopPropagation();
          openCardModal(task);
        });
        cell.appendChild(chip);
      });

      if (tasksOnDate.length > 3) {
        const moreLabel = document.createElement('span');
        moreLabel.style.fontSize = '0.68rem';
        moreLabel.style.color = 'var(--text-muted)';
        moreLabel.textContent = `+${tasksOnDate.length - 3} lainnya`;
        cell.appendChild(moreLabel);
      }

      // Clicking day cell creates task for this date
      cell.addEventListener('click', () => {
        openCardModal(null, 'kanban', 'todo', cellDateStr);
      });

      calendarGridContainer.appendChild(cell);
    }
  }

  function setupFreeCardPosition(cardEl, card, index, container) {
    const cardId = card.id || String(index);
    let pos = cardPositions[cardId];

    if (!pos || typeof pos.x !== 'number' || typeof pos.y !== 'number') {
      // Default initial layout: scatter nicely in a staggered grid
      const colWidth = 310;
      const rowHeight = 220;
      const containerWidth = Math.max(640, container.clientWidth || 900);
      const cols = Math.max(1, Math.floor(containerWidth / colWidth));
      
      const col = index % cols;
      const row = Math.floor(index / cols);
      
      // Slight natural random tilt & jitter for the "acak" board feel
      const jitterX = Math.round((Math.sin(index * 3.7) * 16));
      const jitterY = Math.round((Math.cos(index * 2.3) * 14));
      const rotation = Number((Math.sin(index * 5.1) * 3).toFixed(1)); // between -3deg and +3deg

      pos = {
        x: Math.max(12, col * colWidth + 16 + jitterX),
        y: Math.max(12, row * rowHeight + 16 + jitterY),
        rot: rotation,
        z: index + 1
      };
      cardPositions[cardId] = pos;
    }

    cardEl.style.position = 'absolute';
    cardEl.style.left = `${pos.x}px`;
    cardEl.style.top = `${pos.y}px`;
    cardEl.style.zIndex = pos.z || 1;
    cardEl.style.transform = pos.rot ? `rotate(${pos.rot}deg)` : 'none';
  }

  function adjustFreeContainerHeight(container) {
    let maxBottom = 400;
    const cardsInContainer = container.querySelectorAll('.card');
    cardsInContainer.forEach(el => {
      const top = parseFloat(el.style.top) || 0;
      const height = el.offsetHeight || 200;
      if (top + height + 60 > maxBottom) {
        maxBottom = top + height + 60;
      }
    });
    container.style.minHeight = `${maxBottom}px`;
  }

  function attachCardDrag(cardEl, card, container) {
    let isDragging = false;
    let startX = 0, startY = 0;
    let origLeft = 0, origTop = 0;
    let hasMoved = false;

    const onPointerDown = (e) => {
      // Only drag via left mouse or single touch
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      
      // Don't drag if clicking buttons, inputs, links, or checklists
      const interactive = e.target.closest('button, a, input, textarea, select, .checkbox-label, .card-tag-pill');
      if (interactive) return;

      isDragging = true;
      hasMoved = false;
      cardEl.setPointerCapture(e.pointerId);

      highestZIndex += 1;
      cardEl.style.zIndex = highestZIndex;
      cardEl.classList.add('is-dragging');

      startX = e.clientX;
      startY = e.clientY;
      origLeft = parseFloat(cardEl.style.left) || 0;
      origTop = parseFloat(cardEl.style.top) || 0;

      e.preventDefault();
    };

    const onPointerMove = (e) => {
      if (!isDragging) return;

      const deltaX = e.clientX - startX;
      const deltaY = e.clientY - startY;

      if (!hasMoved && (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3)) {
        hasMoved = true;
      }

      if (hasMoved) {
        const newLeft = Math.max(0, origLeft + deltaX);
        const newTop = Math.max(0, origTop + deltaY);

        cardEl.style.left = `${newLeft}px`;
        cardEl.style.top = `${newTop}px`;
      }
    };

    const onPointerUp = (e) => {
      if (!isDragging) return;
      isDragging = false;
      cardEl.classList.remove('is-dragging');
      try { cardEl.releasePointerCapture(e.pointerId); } catch (err) {}

      if (hasMoved) {
        const finalLeft = parseFloat(cardEl.style.left) || 0;
        const finalTop = parseFloat(cardEl.style.top) || 0;
        const cardId = card.id;

        if (!cardPositions[cardId]) cardPositions[cardId] = {};
        cardPositions[cardId].x = finalLeft;
        cardPositions[cardId].y = finalTop;
        cardPositions[cardId].z = highestZIndex;

        saveCardPositions();
        adjustFreeContainerHeight(container);
      }
    };

    cardEl.addEventListener('pointerdown', onPointerDown);
    cardEl.addEventListener('pointermove', onPointerMove);
    cardEl.addEventListener('pointerup', onPointerUp);
    cardEl.addEventListener('pointercancel', onPointerUp);
  }

  function tidyUpCanvasCards() {
    if (currentDensity !== 'free') return;

    const grids = [pinnedGrid, cardsGrid];
    
    grids.forEach(grid => {
      const cardEls = Array.from(grid.querySelectorAll('.card'));
      if (cardEls.length === 0) return;

      const colWidth = 310;
      const rowGap = 20;
      const containerWidth = Math.max(640, grid.clientWidth || 900);
      const cols = Math.max(1, Math.floor(containerWidth / colWidth));

      // Calculate smooth dynamic masonry-like positions
      const colHeights = new Array(cols).fill(16);

      cardEls.forEach((el, index) => {
        // Find column with least height
        let bestCol = 0;
        for (let c = 1; c < cols; c++) {
          if (colHeights[c] < colHeights[bestCol]) {
            bestCol = c;
          }
        }

        const targetX = bestCol * colWidth + 16;
        const targetY = colHeights[bestCol];
        const cardHeight = el.offsetHeight || 180;

        colHeights[bestCol] += cardHeight + rowGap;

        // Apply smooth CSS transition
        el.classList.add('is-tidying');
        el.style.left = `${targetX}px`;
        el.style.top = `${targetY}px`;
        el.style.transform = 'rotate(0deg)';

        const cardId = el.getAttribute('data-id') || String(index);
        cardPositions[cardId] = {
          x: targetX,
          y: targetY,
          rot: 0,
          z: index + 1
        };

        setTimeout(() => {
          el.classList.remove('is-tidying');
        }, 600);
      });

      saveCardPositions();
      adjustFreeContainerHeight(grid);
    });

    alertToast('Kartu berhasil dirapikan!');
  }

  function layoutMasonryGrid(container) {
    if (!container || currentDensity === 'free') return;
    const cardEls = Array.from(container.querySelectorAll(':scope > .card'));
    if (cardEls.length === 0) {
      container.classList.remove('masonry-active');
      container.style.height = '';
      return;
    }

    const containerWidth = container.clientWidth;
    if (!containerWidth || containerWidth <= 0) return;

    const isCompact = currentDensity === 'compact';
    const minColWidth = isCompact ? 210 : 260;
    const gap = isCompact ? 9 : 14;
    const cols = Math.max(1, Math.floor((containerWidth + gap) / (minColWidth + gap)));
    const colWidth = (containerWidth - gap * (cols - 1)) / cols;

    container.classList.add('masonry-active');
    const colHeights = new Array(cols).fill(0);

    // First pass: set width so heights reflect final wrapping
    cardEls.forEach(el => {
      el.style.position = 'absolute';
      el.style.width = `${colWidth}px`;
    });

    // Second pass: place each card in shortest column (left-to-right)
    cardEls.forEach(el => {
      let bestCol = 0;
      for (let c = 1; c < cols; c++) {
        if (colHeights[c] < colHeights[bestCol]) {
          bestCol = c;
        }
      }
      const targetX = bestCol * (colWidth + gap);
      const targetY = colHeights[bestCol];
      el.style.left = `${targetX}px`;
      el.style.top = `${targetY}px`;
      colHeights[bestCol] += (el.offsetHeight || 160) + gap;
    });

    const maxH = Math.max(0, Math.max(...colHeights) - gap);
    container.style.height = `${maxH}px`;
  }

  function openCardPreviewModal(card) {
    const modal = document.getElementById('cardPreviewModal');
    const titleEl = document.getElementById('cardPreviewTitle');
    const dotEl = document.getElementById('cardPreviewColorDot');
    const bodyEl = document.getElementById('cardPreviewBody');
    const editBtn = document.getElementById('cardPreviewEditBtn');
    if (!modal || !bodyEl) return;

    if (titleEl) titleEl.textContent = card.title || 'Tanpa Judul';
    if (dotEl) dotEl.style.background = card.color || '#6366f1';

    bodyEl.innerHTML = '';

    // Tags
    if (Array.isArray(card.tags) && card.tags.length > 0) {
      const tagsWrap = document.createElement('div');
      tagsWrap.className = 'card-tags';
      card.tags.forEach(t => {
        const cleanTag = String(t || '').trim();
        if (!cleanTag) return;
        const pill = document.createElement('span');
        pill.className = 'card-tag-pill';
        pill.style.setProperty('--tag-color', metaEngine.getTagColor(cleanTag));
        pill.textContent = `#${cleanTag}`;
        tagsWrap.appendChild(pill);
      });
      bodyEl.appendChild(tagsWrap);
    }

    // Content (with full Markdown & table rendering)
    if (card.content) {
      const contentDiv = document.createElement('div');
      contentDiv.className = 'card-content md-rendered';
      contentDiv.style.fontSize = '0.9rem';
      contentDiv.innerHTML = formatCardContent(card.content);
      bodyEl.appendChild(contentDiv);
    }

    // Images
    if (Array.isArray(card.images) && card.images.length > 0) {
      const imgsGrid = document.createElement('div');
      imgsGrid.className = 'card-images-grid';
      card.images.forEach(img => {
        if (!img || !img.url) return;
        const thumb = document.createElement('img');
        thumb.className = 'card-image-thumb';
        thumb.src = apiUrl(img.url);
        thumb.alt = img.name || 'Screenshot';
        thumb.style.maxHeight = '260px';
        thumb.addEventListener('click', () => {
          openImageLightbox(apiUrl(img.url), img.name || card.title || 'Screenshot');
        });
        imgsGrid.appendChild(thumb);
      });
      bodyEl.appendChild(imgsGrid);
    }

    const attachmentsBox = createAttachmentsBox(card);
    if (attachmentsBox) bodyEl.appendChild(attachmentsBox);

    const metadataBox = createMetadataBox(card.metadata);
    if (metadataBox) bodyEl.appendChild(metadataBox);

    const checklistBox = createChecklistBox(card);
    if (checklistBox) bodyEl.appendChild(checklistBox);

    if (editBtn) {
      editBtn.onclick = () => {
        hideModalOverlay(modal);
        openCardModal(card);
      };
    }

    showModalOverlay(modal);
  }


  function createCardElement(card) {
    const cardEl = document.createElement('div');
    cardEl.className = `card ${card.pinned ? 'pinned' : ''}`;
    cardEl.setAttribute('data-id', card.id || '');
    cardEl.style.setProperty('--card-color', card.color || '#6366f1');

    const isTask = isKanbanTask(card);
    const cardStatus = card.status || 'todo';
    const statusDef = KANBAN_COLUMNS.find(c => c.id === cardStatus) || KANBAN_COLUMNS[1];
    const priorityInfo = getCardPriority(card);
    if (priorityInfo) {
      cardEl.classList.add(`has-priority-${priorityInfo.id}`);
    }

    // Header
    const headerEl = document.createElement('div');
    headerEl.className = 'card-header';
    headerEl.innerHTML = `
      <div class="card-title-group" style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
        <span class="card-drag-indicator" title="Geser kartu">⠿</span>
        ${priorityInfo ? `<span class="card-priority-badge priority-${priorityInfo.id}" title="Prioritas: ${priorityInfo.label}">
          ${priorityInfo.shortLabel}
        </span>` : ''}
        ${isTask ? `<span class="card-status-badge status-${cardStatus}" title="Status: ${statusDef.label}">
          ${statusDef.icon} ${statusDef.label}
        </span>` : ''}
        ${(card.project && card.project !== 'General') ? `<span class="card-project-badge" title="Projek: ${escapeHtml(card.project)}">📂 ${escapeHtml(card.project)}</span>` : ''}
        <h3 class="card-title">${escapeHtml(card.title || 'Tanpa Judul')}</h3>
      </div>
      <div class="card-actions">
        <button class="card-action-btn" title="Lihat Detail / Perbesar" data-action="preview">
          👁️
        </button>
        <button class="card-action-btn pinned-btn ${card.pinned ? 'active' : ''}" title="${card.pinned ? 'Lepas Pin' : 'Pin ke Papan'}" data-action="pin">
          📌
        </button>
        <button class="card-action-btn" title="Salin Isi Catatan" data-action="copy">
          📋
        </button>
        <button class="card-action-btn" title="Edit Catatan" data-action="edit">
          ✏️
        </button>
        <button class="card-action-btn" title="Pindahkan ke Kotak Arsip & Sampah" data-action="delete">
          🗑️
        </button>
      </div>
    `;

    // Tags
    const tagsEl = document.createElement('div');
    tagsEl.className = 'card-tags';
    if (Array.isArray(card.tags) && card.tags.length > 0) {
      card.tags.forEach(t => {
        const cleanTag = t.trim();
        if (!cleanTag) return;
        const tagPill = document.createElement('span');
        tagPill.className = 'card-tag-pill';
        tagPill.style.setProperty('--tag-color', metaEngine.getTagColor(cleanTag));
        tagPill.textContent = `#${cleanTag}`;
        tagPill.title = `Klik untuk filter tag "${cleanTag}"`;
        tagPill.addEventListener('click', (e) => {
          e.stopPropagation();
          handleTagChipClick(cleanTag);
        });
        tagsEl.appendChild(tagPill);
      });
    }

    // Content body
    const contentEl = document.createElement('div');
    contentEl.className = 'card-content';
    contentEl.classList.add('md-rendered');
    contentEl.innerHTML = formatCardContent(card.content || '');
    if (contentEl.querySelector('.card-table-wrap')) {
      const expandBtn = document.createElement('button');
      expandBtn.type = 'button';
      expandBtn.className = 'btn-expand-table';
      expandBtn.textContent = '🔍 Perbesar Tabel / Detail';
      expandBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openCardPreviewModal(card);
      });
      contentEl.appendChild(expandBtn);
    }

    // Dynamic Metadata
    const metadataBox = createMetadataBox(card.metadata);

    // Document Attachments & Smart Snippet Preview
    const attachmentsBox = createAttachmentsBox(card);

    // Checklist
    const checklistBox = createChecklistBox(card);

    // Footer (Reminder & Date)
    const footerEl = createCardFooter(card);

    // Assemble Card
    cardEl.appendChild(headerEl);
    const bodyClip = document.createElement('div');
    bodyClip.className = 'card-body-clip';

    if (card.tags && card.tags.length > 0) bodyClip.appendChild(tagsEl);
    // Card images (screenshots stored on server disk)
    if (Array.isArray(card.images) && card.images.length > 0) {
      const imgsGrid = document.createElement('div');
      imgsGrid.className = 'card-images-grid';
      card.images.forEach(img => {
        if (!img || !img.url) return;
        const thumb = document.createElement('img');
        thumb.className = 'card-image-thumb';
        thumb.src = apiUrl(img.url);
        thumb.alt = img.name || 'Screenshot';
        thumb.loading = 'lazy';
        thumb.title = 'Klik untuk perbesar gambar';
        thumb.addEventListener('click', (e) => {
          e.stopPropagation();
          openImageLightbox(apiUrl(img.url), img.name || card.title || 'Screenshot');
        });
        imgsGrid.appendChild(thumb);
      });
      bodyClip.appendChild(imgsGrid);
    }
    // Assignee chips (Kanban cards only - shown when task has assignees)
    if (Array.isArray(card.assignees) && card.assignees.length > 0) {
      const assigneesRow = document.createElement('div');
      assigneesRow.className = 'card-assignees-row';
      card.assignees.forEach(username => {
        const user = teamRoster.find(u => u.username === username);
        const name = user ? (user.displayName || user.username) : username;
        const chip = document.createElement('span');
        chip.className = 'card-assignee-chip';
        chip.title = name;
        chip.textContent = name.charAt(0).toUpperCase();
        assigneesRow.appendChild(chip);
      });
      bodyClip.appendChild(assigneesRow);
    }
    if (card.content) bodyClip.appendChild(contentEl);
    if (attachmentsBox) bodyClip.appendChild(attachmentsBox);
    if (metadataBox) bodyClip.appendChild(metadataBox);
    if (checklistBox) bodyClip.appendChild(checklistBox);

    cardEl.appendChild(bodyClip);
    cardEl.appendChild(footerEl);

    // Card Action Events
    const previewBtn = cardEl.querySelector('[data-action="preview"]');
    if (previewBtn) {
      previewBtn.addEventListener('click', () => {
        openCardPreviewModal(card);
      });
    }

    // Overflow "Lihat Detail" pill (shown via CSS when card.is-overflowed)
    const overflowHint = document.createElement('button');
    overflowHint.type = 'button';
    overflowHint.className = 'card-overflow-hint';
    overflowHint.textContent = '🔍 Lihat Selengkapnya';
    overflowHint.addEventListener('click', (e) => {
      e.stopPropagation();
      openCardPreviewModal(card);
    });
    cardEl.appendChild(overflowHint);

    cardEl.querySelector('[data-action="pin"]').addEventListener('click', () => {
      card.pinned = !card.pinned;
      card.updatedAt = new Date().toISOString();
      if (myCards.some(c => c.id === card.id)) {
        saveMyCards();
        renderMyBoard();
      } else {
        saveSingleCard(card);
        renderAll();
      }
    });

    cardEl.querySelector('[data-action="copy"]').addEventListener('click', () => {
      const textToCopy = `${card.title}\n\n${card.content || ''}`;
      navigator.clipboard.writeText(textToCopy).then(() => {
        alertToast('Konten disalin ke clipboard!');
      });
    });

    cardEl.querySelector('[data-action="edit"]').addEventListener('click', () => {
      openCardModal(card);
    });

    cardEl.querySelector('[data-action="delete"]').addEventListener('click', () => {
      archiveCard(card.id);
    });

    return cardEl;
  }

  function createMetadataBox(metadata) {
    if (!metadata || typeof metadata !== 'object' || Object.keys(metadata).length === 0) {
      return null;
    }

    const box = document.createElement('div');
    box.className = 'card-metadata-box';

    for (const [key, val] of Object.entries(metadata)) {
      if (val === undefined || val === null || val === '') continue;
      // Skip priority in metadata box since it's already a first-class header badge
      if (key.toLowerCase() === 'priority' || key.toLowerCase() === 'prioritas') continue;
      const fieldDef = metaEngine.getFieldDefinition(key);
      const icon = fieldDef ? fieldDef.icon : '🏷️';
      const label = fieldDef ? fieldDef.label : key;
      const type = fieldDef ? fieldDef.type : 'text';

      const row = document.createElement('div');
      row.className = 'metadata-row';

      const keyEl = document.createElement('span');
      keyEl.className = 'metadata-key';
      keyEl.innerHTML = `${icon} ${escapeHtml(label)}`;

      const valEl = document.createElement('span');
      valEl.className = 'metadata-val';

      if (type === 'url' || String(val).startsWith('http://') || String(val).startsWith('https://')) {
        const actionLabel = (fieldDef && fieldDef.actionLabel)
          ? escapeHtml(fieldDef.actionLabel)
          : `Buka ${escapeHtml(label.replace(/\s*\/.*$/, ''))}`;
        valEl.innerHTML = `
          <a href="${escapeHtml(val)}" target="_blank" rel="noopener noreferrer" class="metadata-link-btn">
            ${icon || '🔗'} ${actionLabel}
          </a>
        `;
      } else if (type === 'badge' || type === 'pill' || key === 'role' || (fieldDef && fieldDef.type === 'badge')) {
        valEl.innerHTML = `<span class="metadata-role-badge">${escapeHtml(val)}</span>`;
      } else {
        valEl.textContent = val;
      }

      row.appendChild(keyEl);
      row.appendChild(valEl);
      box.appendChild(row);
    }

    return box.children.length > 0 ? box : null;
  }

  function createChecklistBox(card) {
    if (!Array.isArray(card.checklist) || card.checklist.length === 0) {
      return null;
    }

    const total = card.checklist.length;
    const completed = card.checklist.filter(c => c.done).length;
    const percentage = Math.round((completed / total) * 100);
    const isComplete = (completed === total && total > 0);

    const box = document.createElement('div');
    box.className = 'card-checklist-box';

    // Progress bar (Trello/Notion visual progress)
    const progressWrap = document.createElement('div');
    progressWrap.className = 'checklist-progress-bar-wrap';
    progressWrap.innerHTML = `
      <div class="checklist-progress-track">
        <div class="checklist-progress-fill ${isComplete ? 'is-complete' : ''}" style="width: ${percentage}%"></div>
      </div>
      <span class="checklist-progress-badge ${isComplete ? 'is-complete' : ''}">
        ${isComplete ? '✅' : '☑️'} ${completed}/${total} (${percentage}%)
      </span>
    `;
    box.appendChild(progressWrap);

    // Items
    card.checklist.forEach(item => {
      const itemEl = document.createElement('label');
      itemEl.className = `checklist-item ${item.done ? 'done' : ''}`;
      
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = !!item.done;

      chk.addEventListener('change', () => {
        item.done = chk.checked;
        card.updatedAt = new Date().toISOString();
        if (myCards.some(c => c.id === card.id)) {
          saveMyCards();
          renderMyBoard();
        } else {
          saveSingleCard(card);
          renderAll();
        }
      });

      const span = document.createElement('span');
      span.textContent = item.text;

      itemEl.appendChild(chk);
      itemEl.appendChild(span);
      box.appendChild(itemEl);
    });

    return box;
  }

  function createAttachmentsBox(card) {
    if (!Array.isArray(card.attachments) || card.attachments.length === 0) {
      return null;
    }

    const box = document.createElement('div');
    box.className = 'card-attachments';

    card.attachments.forEach(att => {
      const meta = docEngine.getFileMeta(att.name);
      const snippetData = docEngine.getSnippet(att.textCorpus, searchQuery, 3);

      const docCard = document.createElement('div');
      docCard.className = 'doc-item-card';

      const header = document.createElement('div');
      header.className = 'doc-item-header';

      const titleGroup = document.createElement('div');
      titleGroup.className = 'doc-item-title-group';
      titleGroup.innerHTML = `
        <span class="doc-type-badge doc-type-${meta.type || meta.label.toLowerCase()}">${meta.icon} ${meta.label}</span>
        <span class="doc-item-filename" title="${escapeHtml(att.name)}">${escapeHtml(att.name)}</span>
        <span class="doc-item-meta">${docEngine.formatSize(att.size)}${att.countInfo ? ' • ' + escapeHtml(att.countInfo) : ''}</span>
      `;

      const actions = document.createElement('div');
      actions.className = 'doc-item-actions';

      const viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.className = 'btn-doc-action';
      viewBtn.innerHTML = '👁️ Baca Teks';
      viewBtn.title = 'Buka & Baca teks dokumen lengkap';
      viewBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openDocViewerModal(att);
      });

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'btn-doc-action';
      dlBtn.innerHTML = '⬇️ Unduh';
      dlBtn.title = 'Unduh dokumen asli';
      dlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        downloadAttachment(att);
      });

      actions.appendChild(viewBtn);
      actions.appendChild(dlBtn);
      header.appendChild(titleGroup);
      header.appendChild(actions);
      docCard.appendChild(header);

      // Snippet preview (1-4 sentences)
      if (att.textCorpus) {
        const snippetBox = document.createElement('div');
        snippetBox.className = `doc-snippet-box ${snippetData.hasMatch ? 'has-match' : ''}`;
        const highlightedHtml = docEngine.renderHighlightedSnippet(snippetData.snippet, searchQuery);
        const prefix = snippetData.hasMatch
          ? '🔍 <strong>Ditemukan dalam dokumen:</strong> '
          : '💬 <strong>Cuplikan isi:</strong> ';
        snippetBox.innerHTML = prefix + highlightedHtml;
        docCard.appendChild(snippetBox);
      }

      box.appendChild(docCard);
    });

    return box;
  }

  function createCardFooter(card) {
    const footer = document.createElement('div');
    footer.className = 'card-footer';

    // Reminder badge
    let reminderEl = '';
    if (card.reminder && card.reminder.datetime) {
      const dueTime = new Date(card.reminder.datetime);
      const isPast = dueTime < new Date();
      const countdown = reminderService.formatCountdown(card.reminder.datetime);
      const repeatIcon = card.reminder.repeat === 'daily' ? ' 🔁' : '';
      reminderEl = `
        <span class="reminder-badge ${isPast ? 'overdue' : ''}" title="Target: ${dueTime.toLocaleString()}">
          ⏰ ${countdown}${repeatIcon}
        </span>
      `;
    }

    // Comment count badge
    const commentBadge = (Array.isArray(card.comments) && card.comments.length > 0)
      ? `<span class="card-comment-badge" title="${card.comments.length} komentar">💬 ${card.comments.length}</span>`
      : '';

    // Time ago
    const timeAgo = formatTimeAgo(card.updatedAt || card.createdAt);

    footer.innerHTML = `
      <div style="display:flex; align-items:center; gap:6px;">${reminderEl}${commentBadge}</div>
      <div class="card-time">${timeAgo}</div>
    `;

    return footer;
  }

  function updateTabCounts() {
    const activeCards = cards.filter(c => !c.archived);
    const noticeCards = activeCards.filter(c => !isKanbanTask(c));
    const kanbanCards = activeCards.filter(c => isKanbanTask(c));
    const archivedCards = cards.filter(c => c.archived);

    countAll.textContent = noticeCards.length;
    countPinned.textContent = noticeCards.filter(c => c.pinned).length;
    if (countDocuments) countDocuments.textContent = noticeCards.filter(c => Array.isArray(c.attachments) && c.attachments.length > 0).length;
    countReminders.textContent = noticeCards.filter(c => c.reminder && c.reminder.datetime).length;
    countChecklist.textContent = noticeCards.filter(c => Array.isArray(c.checklist) && c.checklist.length > 0).length;

    if (countKanbanFlow) {
      countKanbanFlow.textContent = kanbanCards.length;
      countKanbanFlow.style.display = kanbanCards.length > 0 ? 'inline-flex' : 'none';
    }
    if (kanbanTotalBadge) {
      kanbanTotalBadge.textContent = `${kanbanCards.length} Tugas`;
    }

    if (archiveCountBadge) {
      archiveCountBadge.textContent = archivedCards.length;
      archiveCountBadge.style.display = archivedCards.length > 0 ? 'inline-flex' : 'none';
    }
  }

  // --- ARSIP & TEMPAT SAMPAH (SOFT DELETE LOGIC) ---
  function openArchiveModal() {
    renderArchiveModal();
    showModalOverlay(archiveModal);
  }

  function renderArchiveModal() {
    if (!archiveListContainer) return;
    archiveListContainer.innerHTML = '';
    const archivedCards = cards.filter(c => c.archived);
    if (archiveTotalBadge) {
      archiveTotalBadge.textContent = `${archivedCards.length} item`;
    }

    if (archivedCards.length === 0) {
      archiveListContainer.innerHTML = `
        <div class="archive-empty-state">
          <span style="font-size: 2.2rem; opacity: 0.6;">📦</span>
          <p style="margin: 8px 0 0; color: var(--text-muted); font-size: 0.88rem;">
            Kotak arsip & sampah kosong. Tidak ada catatan yang dihapus.
          </p>
        </div>
      `;
      return;
    }

    archivedCards.forEach(card => {
      const isTask = isKanbanTask(card);
      const pInfo = getCardPriority(card);
      const dateStr = card.archivedAt ? formatTimeAgo(card.archivedAt) : 'baru saja';

      const row = document.createElement('div');
      row.className = 'archive-item-row';
      row.innerHTML = `
        <div class="archive-item-info">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            ${pInfo ? `<span class="card-priority-badge priority-${pInfo.id}" style="font-size:0.62rem; padding:1px 4px;">${pInfo.shortLabel}</span>` : ''}
            <strong class="archive-item-title">${escapeHtml(card.title || 'Tanpa Judul')}</strong>
            <span class="archive-item-origin-badge">${isTask ? '⚡ Kanban Task' : '📌 Notice Board'}</span>
          </div>
          <div class="archive-item-meta">
            <span>🗑️ Dihapus ${dateStr}</span>
            ${card.tags && card.tags.length ? `<span>• Tags: ${card.tags.map(t => '#' + escapeHtml(t)).join(' ')}</span>` : ''}
          </div>
        </div>
        <div class="archive-item-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-action="restore" style="font-size:0.75rem; padding:4px 8px;">
            🔄 Pulihkan
          </button>
          <button type="button" class="btn-danger-subtle" data-action="delete-perm">
            🗑️ Hapus Permanen
          </button>
        </div>
      `;

      row.querySelector('[data-action="restore"]').addEventListener('click', () => {
        restoreCard(card.id);
      });

      row.querySelector('[data-action="delete-perm"]').addEventListener('click', () => {
        permanentDeleteCard(card.id);
      });

      archiveListContainer.appendChild(row);
    });
  }

  function archiveCard(id) {
    const myCard = myCards.find(c => c.id === id);
    if (myCard) {
      if (!confirm(`Hapus catatan pribadi "${myCard.title || 'Tanpa Judul'}"?`)) return;
      myCards = myCards.filter(c => c.id !== id);
      saveMyCards();
      renderMyBoard();
      alertToast(`Catatan pribadi "${myCard.title || 'Tanpa Judul'}" dihapus.`);
      return;
    }
    const card = cards.find(c => c.id === id);
    if (!card) return;
    card.archived = true;
    card.archivedAt = new Date().toISOString();
    saveSingleCard(card);
    renderAll();
    alertToast(`Catatan "${card.title || 'Tanpa Judul'}" dipindahkan ke Arsip & Sampah 📦`);
  }

  function restoreCard(id) {
    const card = cards.find(c => c.id === id);
    if (!card) return;
    delete card.archived;
    delete card.archivedAt;
    card.updatedAt = new Date().toISOString();
    saveSingleCard(card);
    renderAll();
    renderArchiveModal();
    alertToast(`Catatan "${card.title || 'Tanpa Judul'}" berhasil dipulihkan! 🔄`);
  }

  function permanentDeleteCard(id) {
    const card = cards.find(c => c.id === id);
    const title = card ? card.title : 'catatan ini';
    if (!confirm(`Hapus PERMANEN "${title}"? Data tidak dapat dipulihkan lagi.`)) return;
    cards = cards.filter(c => c.id !== id);
    deleteSingleCardFromServer(id);
    renderAll();
    renderArchiveModal();
    alertToast(`Catatan telah dihapus secara permanen. 🗑️`);
  }

  function emptyArchive() {
    const archivedCount = cards.filter(c => c.archived).length;
    if (archivedCount === 0) {
      alertToast('Kotak arsip & sampah sudah kosong.');
      return;
    }
    if (!confirm(`Hapus PERMANEN semua ${archivedCount} kartu di tempat sampah? Tindakan ini tidak dapat dibatalkan.`)) return;
    cards = cards.filter(c => !c.archived);
    saveCards();
    renderAll();
    renderArchiveModal();
    alertToast(`Kotak sampah telah dikosongkan. 🧹`);
  }

  // --- VISUAL TABLE / EXCEL-LIKE EDITOR ---
  let tableEditorState = { before: '', headers: ['Kolom 1', 'Kolom 2', 'Kolom 3'], rows: [['', '', '']], after: '' };

  function parseMarkdownTableFromText(text) {
    if (!text) return null;
    const lines = String(text).split(/\r?\n/);
    for (let i = 0; i + 1 < lines.length; i++) {
      if (lines[i].trim().includes('|') && isMarkdownTableSeparator(lines[i + 1])) {
        const headers = parseMarkdownTableRow(lines[i]);
        let endIdx = i + 2;
        const rows = [];
        while (endIdx < lines.length && lines[endIdx].trim().includes('|') && lines[endIdx].trim() !== '') {
          const parsedRow = parseMarkdownTableRow(lines[endIdx]);
          rows.push(headers.map((_, idx) => parsedRow[idx] || ''));
          endIdx++;
        }
        return {
          before: lines.slice(0, i).join('\n'),
          headers,
          rows: rows.length ? rows : [new Array(headers.length).fill('')],
          after: lines.slice(endIdx).join('\n')
        };
      }
    }
    return null;
  }

  function syncTableEditorToFormContent() {
    if (!formContent) return;
    const cleanCell = (v) => String(v || '').replace(/\|/g, '/').replace(/\r?\n/g, ' ').trim();
    const { before, headers, rows, after } = tableEditorState;
    const headerLine = '| ' + headers.map(h => cleanCell(h) || '-').join(' | ') + ' |';
    const sepLine = '| ' + headers.map(() => '---').join(' | ') + ' |';
    const rowLines = rows.map(r => '| ' + headers.map((_, idx) => cleanCell(r[idx])).join(' | ') + ' |');
    const tableMd = [headerLine, sepLine, ...rowLines].join('\n');
    const parts = [];
    if (before && before.trim()) parts.push(before.trimEnd());
    parts.push(tableMd);
    if (after && after.trim()) parts.push(after.trimStart());
    formContent.value = parts.join('\n');
  }

  function renderTableEditorGrid() {
    const grid = document.getElementById('tableEditorGrid');
    if (!grid) return;
    grid.innerHTML = '';

    const thead = document.createElement('thead');
    const headTr = document.createElement('tr');
    tableEditorState.headers.forEach((h, colIdx) => {
      const th = document.createElement('th');
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'table-editor-cell-input';
      input.value = h;
      input.placeholder = `Kolom ${colIdx + 1}`;
      input.addEventListener('input', (e) => {
        tableEditorState.headers[colIdx] = e.target.value;
        syncTableEditorToFormContent();
      });
      th.appendChild(input);
      headTr.appendChild(th);
    });
    const actionTh = document.createElement('th');
    actionTh.className = 'table-editor-action-col';
    actionTh.textContent = '';
    headTr.appendChild(actionTh);
    thead.appendChild(headTr);
    grid.appendChild(thead);

    const tbody = document.createElement('tbody');
    tableEditorState.rows.forEach((row, rowIdx) => {
      const tr = document.createElement('tr');
      tableEditorState.headers.forEach((_, colIdx) => {
        const td = document.createElement('td');
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'table-editor-cell-input';
        input.value = row[colIdx] || '';
        input.addEventListener('input', (e) => {
          tableEditorState.rows[rowIdx][colIdx] = e.target.value;
          syncTableEditorToFormContent();
        });
        td.appendChild(input);
        tr.appendChild(td);
      });
      const delTd = document.createElement('td');
      delTd.className = 'table-editor-action-col';
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'table-editor-del-row';
      delBtn.title = 'Hapus baris';
      delBtn.textContent = '🗑️';
      delBtn.addEventListener('click', () => {
        if (tableEditorState.rows.length <= 1) {
          tableEditorState.rows[0] = new Array(tableEditorState.headers.length).fill('');
        } else {
          tableEditorState.rows.splice(rowIdx, 1);
        }
        renderTableEditorGrid();
        syncTableEditorToFormContent();
      });
      delTd.appendChild(delBtn);
      tr.appendChild(delTd);
      tbody.appendChild(tr);
    });
    grid.appendChild(tbody);
  }

  function setTableEditorMode(enabled) {
    const container = document.getElementById('tableEditorContainer');
    const toggleBtn = document.getElementById('toggleTableEditorBtn');
    if (!container || !formContent) return;

    if (enabled) {
      const parsed = parseMarkdownTableFromText(formContent.value);
      if (parsed) {
        tableEditorState = parsed;
      } else {
        tableEditorState = {
          before: formContent.value || '',
          headers: ['Kolom 1', 'Kolom 2', 'Kolom 3'],
          rows: [['', '', ''], ['', '', '']],
          after: ''
        };
        syncTableEditorToFormContent();
      }
      renderTableEditorGrid();
      formContent.style.display = 'none';
      container.style.display = 'flex';
      if (toggleBtn) toggleBtn.textContent = '📝 Teks / Markdown';
    } else {
      container.style.display = 'none';
      formContent.style.display = '';
      if (toggleBtn) toggleBtn.textContent = '📊 Editor Tabel';
    }
  }

  // --- CARD MODAL / FORM ---
  function updateCardTypeView(type) {
    const formContentGroup = document.getElementById('formContentGroup');
    const metadataCollapsible = document.getElementById('metadataCollapsible');
    const checklistCollapsible = document.getElementById('checklistCollapsible');
    const attachmentsCollapsible = document.getElementById('attachmentsCollapsible');
    const reminderCollapsible = document.getElementById('reminderCollapsible');

    const setVisibility = (el, show, autoExpand = false) => {
      if (!el) return;
      el.style.display = show ? '' : 'none';
      if (show && autoExpand && el.classList.contains('form-group-collapsible')) {
        el.classList.remove('collapsed');
      }
    };

    switch (type) {
      case 'note':
        setVisibility(formContentGroup, true);
        setVisibility(metadataCollapsible, false);
        setVisibility(checklistCollapsible, false);
        setVisibility(attachmentsCollapsible, false);
        setVisibility(reminderCollapsible, false);
        break;

      case 'link':
        setVisibility(formContentGroup, true);
        setVisibility(metadataCollapsible, true, true);
        setVisibility(checklistCollapsible, false);
        setVisibility(attachmentsCollapsible, false);
        setVisibility(reminderCollapsible, false);
        break;

      case 'document':
        setVisibility(formContentGroup, true);
        setVisibility(metadataCollapsible, false);
        setVisibility(checklistCollapsible, false);
        setVisibility(attachmentsCollapsible, true, true);
        setVisibility(reminderCollapsible, false);
        break;

      case 'checklist':
        setVisibility(formContentGroup, false);
        setVisibility(metadataCollapsible, false);
        setVisibility(checklistCollapsible, true, true);
        setVisibility(attachmentsCollapsible, false);
        setVisibility(reminderCollapsible, false);
        break;

      case 'reminder':
        setVisibility(formContentGroup, true);
        setVisibility(metadataCollapsible, false);
        setVisibility(checklistCollapsible, false);
        setVisibility(attachmentsCollapsible, false);
        setVisibility(reminderCollapsible, true, true);
        break;

      case 'all':
      default:
        setVisibility(formContentGroup, true);
        setVisibility(metadataCollapsible, true);
        setVisibility(checklistCollapsible, true);
        setVisibility(attachmentsCollapsible, true);
        setVisibility(reminderCollapsible, true);
        break;
    }

    const activeSection = {
      link: metadataCollapsible,
      document: attachmentsCollapsible,
      checklist: checklistCollapsible,
      reminder: reminderCollapsible
    }[type];
    if (activeSection && type !== 'note') {
      setTimeout(() => {
        activeSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 50);
    }
  }

  function openCardModal(card = null, defaultTarget = null, defaultStatus = 'todo', defaultDate = null) {
    cardForm.reset();
    editingChecklist = [];
    editingAttachments = [];
    editingComments = [];
    editingActivity = [];
    editingImages = [];
    selectedColor = '#6366f1';

    let initialType = 'note';

    // Reset palette
    colorPickerPalette.querySelectorAll('.color-swatch').forEach(s => {
      s.classList.toggle('active', s.getAttribute('data-color') === selectedColor);
    });

    // Populate schema fields into container
    renderMetadataFormFields(card ? card.metadata : {});

    // Target Board, Status & Date Range Setup
    editingIsPersonal = card ? myCards.some(c => c.id === card.id) : (defaultTarget === 'myboard' || currentDomain === 'myboard');
    const targetBoardGroup = targetBoardNoticeBtn ? targetBoardNoticeBtn.closest('.form-group') : null;
    if (targetBoardGroup) {
      targetBoardGroup.style.display = editingIsPersonal ? 'none' : '';
    }
    const isTask = !editingIsPersonal && (card ? isKanbanTask(card) : (defaultTarget === 'kanban' || currentDomain === 'kanban'));
    if (isTask) {
      if (targetBoardKanbanBtn) targetBoardKanbanBtn.classList.add('active');
      if (targetBoardNoticeBtn) targetBoardNoticeBtn.classList.remove('active');
      if (formStatusRow) formStatusRow.style.display = 'flex';
      if (formDateRangeRow) formDateRangeRow.style.display = 'flex';
      if (formStatus) formStatus.value = (card && card.status) ? card.status : (defaultStatus || 'todo');
      if (formStartDate) formStartDate.value = card ? (card.startDate || '') : (defaultDate || new Date().toISOString().slice(0, 10));
      if (formDueDate) formDueDate.value = card ? (card.dueDate || '') : (defaultDate || '');
    } else {
      if (targetBoardNoticeBtn) targetBoardNoticeBtn.classList.add('active');
      if (targetBoardKanbanBtn) targetBoardKanbanBtn.classList.remove('active');
      if (formStatusRow) formStatusRow.style.display = 'none';
      if (formDateRangeRow) formDateRangeRow.style.display = 'none';
      if (formStatus) formStatus.value = '';
      if (formStartDate) formStartDate.value = '';
      if (formDueDate) formDueDate.value = '';
    }

    if (formPriority) {
      const pInfo = card ? getCardPriority(card) : null;
      formPriority.value = pInfo ? pInfo.key : '';
    }

    const formProject = document.getElementById('formProject');
    if (formProject) {
      populateProjectSelectors(currentUser);
      const cardProj = (card && card.project) ? String(card.project).trim() : (activeProjectFilter !== 'all' ? activeProjectFilter : 'General');
      if (!Array.from(formProject.options).some(o => o.value === cardProj)) {
        const opt = document.createElement('option');
        opt.value = cardProj;
        opt.textContent = cardProj;
        formProject.appendChild(opt);
      }
      formProject.value = cardProj;
    }

    if (card) {
      cardModalTitle.textContent = 'Edit Catatan';
      editCardId.value = card.id;
      formTitle.value = card.title || '';
      formPinned.checked = !!card.pinned;
      formContent.value = card.content || '';
      formTags.value = Array.isArray(card.tags) ? card.tags.join(', ') : '';
      const hasTable = Boolean(parseMarkdownTableFromText(card.content || ''));
      setTableEditorMode(hasTable);

      selectedColor = card.color || '#6366f1';
      colorPickerPalette.querySelectorAll('.color-swatch').forEach(s => {
        s.classList.toggle('active', s.getAttribute('data-color') === selectedColor);
      });

      if (Array.isArray(card.checklist)) {
        editingChecklist = JSON.parse(JSON.stringify(card.checklist));
      }

      if (Array.isArray(card.attachments)) {
        editingAttachments = JSON.parse(JSON.stringify(card.attachments));
      }
      if (Array.isArray(card.comments)) {
        editingComments = JSON.parse(JSON.stringify(card.comments));
      }
      if (Array.isArray(card.activity)) {
        editingActivity = JSON.parse(JSON.stringify(card.activity));
      }
      if (Array.isArray(card.images)) {
        editingImages = JSON.parse(JSON.stringify(card.images));
      }

      if (card.reminder) {
        reminderDateTime.value = card.reminder.datetime ? card.reminder.datetime.slice(0, 16) : '';
        reminderRepeat.value = card.reminder.repeat || 'none';
      }

      // Automatically detect initial type for existing card
      const hasDocs = editingAttachments.length > 0;
      const hasChecklist = editingChecklist.length > 0;
      const hasReminder = !!(card.reminder && card.reminder.datetime);
      const hasMeta = card.metadata && Object.values(card.metadata).some(Boolean);

      const featuresCount = [hasDocs, hasChecklist, hasReminder, hasMeta].filter(Boolean).length;
      if (featuresCount > 1) {
        initialType = 'all';
      } else if (hasDocs) {
        initialType = 'document';
      } else if (hasReminder) {
        initialType = 'reminder';
      } else if (hasChecklist) {
        initialType = 'checklist';
      } else if (hasMeta) {
        initialType = 'link';
      } else {
        initialType = 'note';
      }
    } else {
      cardModalTitle.textContent = 'Buat Catatan Baru';
      setTableEditorMode(false);
      editCardId.value = '';
      initialType = 'note';
    }

    if (cardTypeSelect) {
      cardTypeSelect.value = initialType;
    }
    updateCardTypeView(initialType);

    renderChecklistEditor();
    renderAttachmentsEditor();
    renderCardImagesEditor();
    renderCommentsAndActivity();

    // Assignee Picker – show only for Kanban tasks in server mode with >1 user
    const selectedAssignees = card ? (Array.isArray(card.assignees) ? card.assignees : []) : [];
    renderAssigneePicker(selectedAssignees);
    const assigneeRow = document.getElementById('formAssigneeRow');
    if (assigneeRow) {
      assigneeRow.style.display = (isTask && isServerAvailable && teamRoster.length > 1) ? 'block' : 'none';
    }

    const moveToMyBoardBtn = document.getElementById('moveToMyBoardBtn');
    if (moveToMyBoardBtn) {
      moveToMyBoardBtn.style.display = (card && authEnabled && currentUser && !editingIsPersonal) ? 'inline-flex' : 'none';
      moveToMyBoardBtn.onclick = async () => {
        if (!card || !authEnabled || !currentUser || editingIsPersonal) return;
        const movedCard = JSON.parse(JSON.stringify(card));
        delete movedCard.status;
        delete movedCard.assignees;
        movedCard.updatedAt = new Date().toISOString();
        myCards.unshift(movedCard);
        await saveMyCards();
        cards = cards.filter(c => c.id !== card.id);
        await deleteSingleCardFromServer(card.id);
        hideModalOverlay(cardModal);
        renderAll();
        renderMyBoard();
        showToast(`"${card.title || 'Catatan'}" dipindahkan ke 🔒 My Board.`, 'success');
      };
    }

    showModalOverlay(cardModal);
    reportPresence({ editingTitle: card ? (card.title || 'Catatan') : 'Buat Catatan Baru' });
    const modalBody = cardModal.querySelector('.modal-body');
    if (modalBody) modalBody.scrollTop = 0;
    if (formContent) {
      formContent.style.height = 'auto';
      formContent.style.height = Math.max(64, Math.min(160, formContent.scrollHeight)) + 'px';
    }
    formTitle.focus({ preventScroll: true });
  }

  function closeCardModal() {
    hideModalOverlay(cardModal);
    reportPresence({ editingTitle: null });
    flushPendingRemoteSync();
  }

  // --- ASSIGNEE PICKER ---
  function renderAssigneePicker(selected = []) {
    const container = document.getElementById('assigneePickerContainer');
    if (!container) return;
    container.innerHTML = '';
    if (teamRoster.length === 0) {
      container.innerHTML = '<span style="font-size:0.75rem; color:var(--text-dim);">Tidak ada anggota tim.</span>';
      return;
    }
    teamRoster.forEach(user => {
      const isSelected = selected.includes(user.username);
      const chip = document.createElement('label');
      chip.className = `assignee-chip${isSelected ? ' selected' : ''}`;
      chip.innerHTML = `
        <input type="checkbox" name="assignee_cb" value="${escapeHtml(user.username)}" ${isSelected ? 'checked' : ''} style="display:none;">
        <span class="assignee-avatar">${escapeHtml((user.displayName || user.username).charAt(0).toUpperCase())}</span>
        <span>${escapeHtml(user.displayName || user.username)}</span>
      `;
      chip.querySelector('input').addEventListener('change', () => {
        chip.classList.toggle('selected', chip.querySelector('input').checked);
      });
      container.appendChild(chip);
    });
  }

  function renderMetadataFormFields(existingData = {}) {
    updateMetadataLabels();
    metadataFieldsContainer.innerHTML = '';
    const schema = metaEngine.getSchema();

    if (!schema.fields || schema.fields.length === 0) {
      metadataFieldsContainer.innerHTML = '<span style="font-size:0.75rem; color:var(--text-dim);">Belum ada konfigurasi field metadata. Klik roda gigi ⚙️ di atas untuk menambah.</span>';
      return;
    }

    schema.fields.forEach(field => {
      const group = document.createElement('div');
      group.className = 'form-group';

      const label = document.createElement('label');
      label.className = 'form-label';
      label.innerHTML = `${field.icon || '🏷️'} ${escapeHtml(field.label || field.key)}`;
      group.appendChild(label);

      const val = existingData[field.key] || '';

      if (field.type === 'select' && Array.isArray(field.options)) {
        const select = document.createElement('select');
        select.className = 'form-select';
        select.name = `meta_${field.key}`;
        select.innerHTML = `<option value="">-- Pilih --</option>` +
          field.options.map(opt => `<option value="${escapeHtml(opt)}" ${val === opt ? 'selected' : ''}>${escapeHtml(opt)}</option>`).join('');
        group.appendChild(select);
      } else {
        const input = document.createElement('input');
        input.type = field.type === 'url' ? 'url' : 'text';
        input.className = 'form-input';
        input.name = `meta_${field.key}`;
        input.value = val;
        input.placeholder = field.placeholder || `Masukkan ${field.label || field.key}...`;
        group.appendChild(input);
      }

      metadataFieldsContainer.appendChild(group);
    });
  }

  function renderChecklistEditor() {
    checklistItemsList.innerHTML = '';
    checklistCountPreview.textContent = editingChecklist.length;

    editingChecklist.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'checklist-builder-item';
      row.innerHTML = `
        <input type="checkbox" ${item.done ? 'checked' : ''} data-index="${index}">
        <input type="text" class="form-input" value="${escapeHtml(item.text)}" data-index="${index}">
        <button type="button" class="checklist-del-btn" data-index="${index}" title="Hapus">✕</button>
      `;

      row.querySelector('input[type="checkbox"]').addEventListener('change', (e) => {
        editingChecklist[index].done = e.target.checked;
      });

      row.querySelector('input[type="text"]').addEventListener('input', (e) => {
        editingChecklist[index].text = e.target.value;
      });

      row.querySelector('.checklist-del-btn').addEventListener('click', () => {
        editingChecklist.splice(index, 1);
        renderChecklistEditor();
      });

      checklistItemsList.appendChild(row);
    });
  }

  function addChecklistItem() {
    const text = newChecklistText.value.trim();
    if (!text) return;
    editingChecklist.push({
      id: 'chk-' + Date.now() + Math.random().toString(36).slice(2, 5),
      text,
      done: false
    });
    newChecklistText.value = '';
    renderChecklistEditor();
    newChecklistText.focus();
  }

  // --- CARD IMAGES / SCREENSHOTS ---
  function openImageLightbox(src, caption = '') {
    const modal = document.getElementById('imageLightboxModal');
    const imgEl = document.getElementById('imageLightboxImg');
    const capEl = document.getElementById('imageLightboxCaption');
    if (!modal || !imgEl) return;
    imgEl.src = src;
    if (capEl) capEl.textContent = caption;
    modal.style.display = 'flex';
  }

  async function copyUserMcpConfig() {
    try {
      const res = await fetch(apiUrl('/api/auth/mcp-config'));
      if (!res.ok) {
        alertToast('Gagal mengambil konfigurasi MCP.');
        return;
      }
      const cfg = await res.json();
      await navigator.clipboard.writeText(JSON.stringify(cfg, null, 2));
      alertToast('Config MCP berhasil disalin ke clipboard!');
    } catch (err) {
      alertToast('Gagal menyalin config MCP: ' + err.message);
    }
  }

  async function copyAntigravitySkillCommand() {
    try {
      const res = await fetch(apiUrl('/api/auth/antigravity-skill-install'));
      if (!res.ok) {
        alertToast('Gagal membuat perintah setup PowerShell.');
        return;
      }
      const data = await res.json();
      await navigator.clipboard.writeText(data.installCommand || '');
      alertToast('Perintah setup PS disalin! Buka PowerShell lalu Paste & Enter.');
    } catch (err) {
      alertToast('Gagal menyalin perintah setup PS: ' + err.message);
    }
  }

  function renderCardImagesEditor() {
    const listEl = document.getElementById('cardImagesPreviewList');
    const countEl = document.getElementById('cardImagesCount');
    if (countEl) countEl.textContent = editingImages.length;
    if (!listEl) return;
    listEl.innerHTML = '';
    editingImages.forEach((img, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'card-image-editor-item';
      wrap.innerHTML = `
        <img src="${escapeHtml(apiUrl(img.url))}" alt="${escapeHtml(img.name || 'img')}" title="Klik untuk perbesar">
        <button type="button" class="card-image-del-btn" title="Hapus gambar">✕</button>
      `;
      wrap.querySelector('img').addEventListener('click', () => openImageLightbox(apiUrl(img.url), img.name || 'Screenshot'));
      wrap.querySelector('.card-image-del-btn').addEventListener('click', () => {
        editingImages.splice(idx, 1);
        renderCardImagesEditor();
      });
      listEl.appendChild(wrap);
    });
  }

  async function uploadCardImageFile(file) {
    if (!file) return;
    if (!isServerAvailable) {
      alert('Unggah gambar membutuhkan koneksi ke server.');
      return;
    }
    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const r = String(reader.result || '');
          const i = r.indexOf(',');
          resolve(i !== -1 ? r.slice(i + 1) : r);
        };
        reader.onerror = () => reject(new Error('Gagal membaca gambar.'));
        reader.readAsDataURL(file);
      });
      const res = await fetch(apiUrl('/api/vault/image'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          fileName: file.name || 'screenshot.png',
          contentBase64: base64
        })
      });
      const data = await res.json();
      if (res.ok && data.success && data.url) {
        editingImages.push({ name: file.name || data.fileName, url: data.url });
        renderCardImagesEditor();
      } else {
        alert(data.error || 'Gagal mengunggah gambar.');
      }
    } catch (err) {
      alert('Gagal mengunggah gambar: ' + err.message);
    }
  }

  // --- COMMENTS & ACTIVITY LOG ---
  function recordCardActivity(card, actionText) {
    if (!card) return;
    if (!Array.isArray(card.activity)) card.activity = [];
    const actorName = currentUser ? (currentUser.displayName || currentUser.username) : 'Pengguna';
    card.activity.unshift({
      id: 'act-' + Date.now(),
      actor: currentUser ? currentUser.username : 'local',
      actorName,
      text: actionText,
      createdAt: new Date().toISOString()
    });
    if (card.activity.length > 25) card.activity = card.activity.slice(0, 25);
  }

  function renderCommentsAndActivity() {
    const listEl = document.getElementById('cardCommentsList');
    const countEl = document.getElementById('commentsCountPreview');
    const actSection = document.getElementById('cardActivityLogSection');
    const actList = document.getElementById('cardActivityList');
    const inputRow = document.getElementById('commentInputRow');
    if (!listEl) return;

    const isViewerShared = document.body.classList.contains('role-viewer') && !editingIsPersonal;
    if (inputRow) inputRow.style.display = isViewerShared ? 'none' : 'flex';

    if (countEl) countEl.textContent = editingComments.length;

    if (editingComments.length === 0) {
      listEl.innerHTML = '<div style="font-size:0.76rem; color:var(--text-muted); padding:4px 0;">Belum ada komentar.</div>';
    } else {
      listEl.innerHTML = editingComments.map((c, idx) => {
        const canDelete = !isViewerShared && (
          !authEnabled ||
          (currentUser && (currentUser.role === 'admin' || currentUser.username === c.author))
        );
        return `
          <div class="comment-item">
            <div class="comment-header">
              <strong>${escapeHtml(c.authorName || c.author || 'Pengguna')}</strong>
              <span class="comment-time">${formatTimeAgo(c.createdAt)}</span>
              ${canDelete ? `<button type="button" class="comment-del-btn" data-idx="${idx}" title="Hapus komentar">✕</button>` : ''}
            </div>
            <div class="comment-body">${escapeHtml(c.text || '')}</div>
          </div>
        `;
      }).join('');

      listEl.querySelectorAll('.comment-del-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const i = Number(btn.getAttribute('data-idx'));
          if (!Number.isNaN(i)) {
            editingComments.splice(i, 1);
            renderCommentsAndActivity();
          }
        });
      });
    }

    if (actSection && actList) {
      if (editingActivity.length === 0) {
        actSection.style.display = 'none';
        actList.innerHTML = '';
      } else {
        actSection.style.display = 'block';
        actList.innerHTML = editingActivity.slice(0, 10).map(a => `
          <div class="activity-item">
            <span><strong>${escapeHtml(a.actorName || a.actor || 'Pengguna')}</strong> ${escapeHtml(a.text || '')}</span>
            <span class="activity-time">${formatTimeAgo(a.createdAt)}</span>
          </div>
        `).join('');
      }
    }
  }

  async function addCardComment() {
    const input = document.getElementById('newCommentInput');
    if (!input) return;
    const text = input.value.trim();
    if (!text) return;

    const author = currentUser ? currentUser.username : 'local';
    const authorName = currentUser ? (currentUser.displayName || currentUser.username) : 'Pengguna';
    editingComments.push({
      id: 'cmt-' + Date.now() + Math.random().toString(36).slice(2, 5),
      author,
      authorName,
      text,
      createdAt: new Date().toISOString()
    });
    input.value = '';
    renderCommentsAndActivity();

    // If editing an existing shared card, persist comment immediately
    const existingId = editCardId.value;
    if (existingId && !editingIsPersonal) {
      const existing = cards.find(c => c.id === existingId);
      if (existing) {
        existing.comments = JSON.parse(JSON.stringify(editingComments));
        existing.updatedAt = new Date().toISOString();
        await saveSingleCard(existing);
        renderAll();
      }
    }
  }

  function applyReminderPreset(preset) {
    const now = new Date();
    if (preset === '1h') {
      now.setHours(now.getHours() + 1);
      reminderDateTime.value = now.toISOString().slice(0, 16);
    } else if (preset === 'today17') {
      now.setHours(17, 0, 0, 0);
      reminderDateTime.value = now.toISOString().slice(0, 16);
    } else if (preset === 'tomorrow9') {
      now.setDate(now.getDate() + 1);
      now.setHours(9, 0, 0, 0);
      reminderDateTime.value = now.toISOString().slice(0, 16);
    } else if (preset === 'clear') {
      reminderDateTime.value = '';
    }
  }

  function updateTagSuggestions() {
    const currentInput = formTags.value;
    const tokens = currentInput.split(/[\s,]+/).filter(Boolean);
    const lastToken = tokens.length ? tokens[tokens.length - 1].toLowerCase() : '';

    tagSuggestions.innerHTML = '';
    if (!lastToken) return;

    const allTags = metaEngine.extractAllTags(cards);
    const matches = allTags.filter(t => t.tag.startsWith(lastToken) && !tokens.includes(t.tag)).slice(0, 5);

    matches.forEach(({ tag }) => {
      const pill = document.createElement('span');
      pill.className = 'tag-suggestion-pill';
      pill.textContent = `+ #${tag}`;
      pill.addEventListener('click', () => {
        tokens[tokens.length - 1] = tag;
        formTags.value = tokens.join(', ') + ', ';
        tagSuggestions.innerHTML = '';
        formTags.focus();
      });
      tagSuggestions.appendChild(pill);
    });
  }

  async function handleCardFormSubmit(e) {
    e.preventDefault();

    const title = formTitle.value.trim();
    if (!title) return;

    const id = editCardId.value || 'card-' + Date.now();
    const isNew = !editCardId.value;

    // Collect tags
    const tagsRaw = formTags.value.split(/[\s,]+/).map(t => t.replace(/^#/, '').trim().toLowerCase()).filter(Boolean);
    const tags = Array.from(new Set(tagsRaw));

    // Collect dynamic metadata
    const metadata = {};
    const metaInputs = metadataFieldsContainer.querySelectorAll('[name^="meta_"]');
    metaInputs.forEach(input => {
      const key = input.name.replace('meta_', '');
      const val = input.value.trim();
      if (val) {
        metadata[key] = val;
      }
    });

    // Collect assignees
    const assignees = Array.from(
      document.querySelectorAll('#assigneePickerContainer input[name="assignee_cb"]:checked')
    ).map(cb => cb.value);

    // Collect reminder
    let reminder = null;
    if (reminderDateTime.value) {
      reminder = {
        datetime: reminderDateTime.value,
        repeat: reminderRepeat.value,
        dismissed: false
      };
    }

    const isKanban = targetBoardKanbanBtn && targetBoardKanbanBtn.classList.contains('active');
    const assignedStatus = isKanban ? (formStatus && formStatus.value ? formStatus.value : 'todo') : null;
    const assignedPriority = (formPriority && formPriority.value) ? formPriority.value : null;

    if (assignedPriority) {
      metadata.priority = assignedPriority;
    } else {
      delete metadata.priority;
      delete metadata.prioritas;
    }

    const actorName = currentUser ? (currentUser.displayName || currentUser.username) : 'Pengguna';
    const nextActivity = [
      {
        id: 'act-' + Date.now(),
        actor: currentUser ? currentUser.username : 'local',
        actorName,
        text: isNew ? 'membuat kartu' : 'memperbarui catatan/tugas',
        createdAt: new Date().toISOString()
      },
      ...editingActivity
    ].slice(0, 25);

    const existingCard = cards.find(c => c.id === id);
    const formProject = document.getElementById('formProject');
    const assignedProject = (formProject && formProject.value) ? formProject.value.trim() : ((existingCard && existingCard.project) ? existingCard.project : 'General');
    const cardPayload = {
      id,
      title,
      project: assignedProject,
      status: assignedStatus,
      priority: assignedPriority,
      startDate: isKanban ? (formStartDate && formStartDate.value ? formStartDate.value : null) : null,
      dueDate: isKanban ? (formDueDate && formDueDate.value ? formDueDate.value : null) : null,
      content: formContent.value.trim(),
      color: selectedColor,
      pinned: formPinned.checked,
      tags,
      metadata,
      checklist: editingChecklist.filter(c => c.text && c.text.trim()),
      attachments: editingAttachments,
      reminder,
      assignees,
      images: editingImages,
      comments: editingComments,
      activity: nextActivity,
      updatedAt: new Date().toISOString()
    };

    if (editingIsPersonal) {
      if (isNew) {
        cardPayload.createdAt = new Date().toISOString();
        myCards.unshift(cardPayload);
      } else {
        const idx = myCards.findIndex(c => c.id === id);
        if (idx !== -1) {
          cardPayload.createdAt = myCards[idx].createdAt || cardPayload.updatedAt;
          myCards[idx] = cardPayload;
        } else {
          myCards.unshift(cardPayload);
        }
      }
      await saveMyCards();
      closeCardModal();
      renderMyBoard();
      return;
    }

    if (isNew) {
      cardPayload.createdAt = new Date().toISOString();
      cards.unshift(cardPayload);
    } else {
      const idx = cards.findIndex(c => c.id === id);
      if (idx !== -1) {
        cardPayload.createdAt = cards[idx].createdAt || cardPayload.updatedAt;
        cards[idx] = cardPayload;
      } else {
        cards.unshift(cardPayload);
      }
    }

    await saveSingleCard(cardPayload);
    closeCardModal();
    renderAll();
  }

  // --- DOCUMENT ATTACHMENTS & VAULT LOGIC ---
  function renderAttachmentsEditor() {
    if (!attachmentsEditorList) return;
    attachmentsEditorList.innerHTML = '';
    if (attachmentsCountPreview) {
      attachmentsCountPreview.textContent = editingAttachments.length;
    }

    if (editingAttachments.length === 0) {
      return;
    }

    editingAttachments.forEach((att, index) => {
      const meta = docEngine.getFileMeta(att.name);
      const row = document.createElement('div');
      row.className = 'attachment-editor-item';
      row.innerHTML = `
        <div class="attachment-editor-left">
          <span class="doc-type-badge doc-type-${meta.type || meta.label.toLowerCase()}">${meta.icon} ${meta.label}</span>
          <span class="attachment-editor-filename" title="${escapeHtml(att.name)}">${escapeHtml(att.name)}</span>
          <span class="attachment-editor-info">(${docEngine.formatSize(att.size)}${att.countInfo ? ' • ' + escapeHtml(att.countInfo) : ''}${att.wordCount ? ' • ' + att.wordCount.toLocaleString() + ' kata' : ''})</span>
        </div>
        <button type="button" class="btn-remove-attachment" data-index="${index}" title="Hapus lampiran">✕</button>
      `;

      row.querySelector('.btn-remove-attachment').addEventListener('click', () => {
        editingAttachments.splice(index, 1);
        renderAttachmentsEditor();
      });

      attachmentsEditorList.appendChild(row);
    });
  }

  async function handleDocumentFileInputChange(e) {
    if (e.target.files && e.target.files.length > 0) {
      await handleDocumentFiles(Array.from(e.target.files));
      e.target.value = '';
    }
  }

  async function handleDocumentFiles(files) {
    if (!files || files.length === 0) return;

    if (attachmentExtractingIndicator) {
      attachmentExtractingIndicator.style.display = 'flex';
    }

    for (const file of files) {
      if (extractingStatusText) {
        extractingStatusText.textContent = `Mengekstrak isi ${file.name}...`;
      }
      try {
        const extracted = await docEngine.extractText(file);
        const base64Data = await docEngine.readFileAsBase64(file);

        editingAttachments.push({
          id: 'doc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          name: file.name,
          size: file.size,
          type: docEngine.getFileType(file.name),
          countInfo: extracted.countInfo,
          textCorpus: extracted.textCorpus,
          charCount: extracted.charCount,
          wordCount: extracted.wordCount,
          data: base64Data
        });
      } catch (err) {
        console.error('Gagal mengekstrak berkas:', file.name, err);
        alertToast(`Gagal mengekstrak: ${file.name}`);
      }
    }

    if (attachmentExtractingIndicator) {
      attachmentExtractingIndicator.style.display = 'none';
    }
    renderAttachmentsEditor();
  }

  async function openDocViewerModal(att) {
    if (!docViewerModal) return;
    activeViewerDoc = att;
    const meta = docEngine.getFileMeta(att.name);

    if (docViewerTitle) docViewerTitle.textContent = att.name;
    if (docViewerIcon) docViewerIcon.textContent = meta.icon;

    const sizeStr = docEngine.formatSize(att.size);
    const wordStr = att.wordCount ? `${att.wordCount.toLocaleString()} Kata` : '';
    const charStr = att.charCount ? `${att.charCount.toLocaleString()} Karakter` : '';
    const infoParts = [meta.label, sizeStr, att.countInfo, wordStr, charStr].filter(Boolean);
    if (docViewerMeta) docViewerMeta.textContent = infoParts.join(' • ');

    if (docViewerContent) {
      if (att.textCorpus) {
        docViewerContent.textContent = att.textCorpus;
      } else if ((att.id || att.path) && isServerAvailable) {
        docViewerContent.textContent = 'Memuat teks dokumen...';
        showModalOverlay(docViewerModal);
        try {
          const query = att.id
            ? 'id=' + encodeURIComponent(att.id)
            : 'path=' + encodeURIComponent(att.path);
          const res = await fetch(apiUrl('/api/documents/text?' + query));
          if (res.ok) {
            const data = await res.json();
            if (data && data.text) {
              att.textCorpus = data.text;
              docViewerContent.textContent = data.text;
              return;
            }
          }
        } catch (err) {}
        docViewerContent.textContent = 'Isi dokumen kosong atau tidak terdeteksi teks.';
        return;
      } else {
        docViewerContent.textContent = 'Isi dokumen kosong atau tidak terdeteksi teks.';
      }
    }
    showModalOverlay(docViewerModal);
  }

  function copyActiveViewerDocText() {
    if (!activeViewerDoc || !activeViewerDoc.textCorpus) return;
    navigator.clipboard.writeText(activeViewerDoc.textCorpus).then(() => {
      alertToast('Isi dokumen berhasil disalin ke clipboard!');
    }).catch(() => {
      alertToast('Gagal menyalin ke clipboard.');
    });
  }

  function downloadActiveViewerDocFile() {
    if (!activeViewerDoc) return;
    downloadAttachment(activeViewerDoc);
  }

  function downloadAttachment(att) {
    if (!att) {
      alertToast('Data file tidak tersedia untuk diunduh.');
      return;
    }
    if (!att.data) {
      if ((att.id || att.path) && isServerAvailable) {
        const query = att.id
          ? 'id=' + encodeURIComponent(att.id)
          : 'path=' + encodeURIComponent(att.path);
        window.open(apiUrl('/api/vault/download?' + query), '_blank');
        return;
      }
      alertToast('Data file tidak tersedia untuk diunduh.');
      return;
    }

    const link = document.createElement('a');
    link.href = att.data;
    link.download = att.name || 'dokumen';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  // --- SCHEMA MODAL ---
  function openSchemaModal() {
    renderSchemaList();
    showModalOverlay(schemaModal);
  }

  function renderSchemaList() {
    schemaFieldsList.innerHTML = '';
    const schema = metaEngine.getSchema();

    schema.fields.forEach((field, index) => {
      const row = document.createElement('div');
      row.className = 'schema-field-row';
      row.innerHTML = `
        <div class="schema-field-info">
          <span class="schema-field-icon">${field.icon || '🏷️'}</span>
          <span class="schema-field-name">${escapeHtml(field.label)} <code>(${escapeHtml(field.key)})</code></span>
          <span class="schema-field-type">${field.type}</span>
        </div>
        <button type="button" class="checklist-del-btn" title="Hapus field">✕</button>
      `;

      row.querySelector('.checklist-del-btn').addEventListener('click', () => {
        schema.fields.splice(index, 1);
        metaEngine.setSchema(schema);
        renderSchemaList();
      });

      schemaFieldsList.appendChild(row);
    });
  }

  function handleAddNewSchemaField() {
    const key = document.getElementById('newFieldKey').value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    const label = document.getElementById('newFieldLabel').value.trim();
    const type = document.getElementById('newFieldType').value;
    const icon = document.getElementById('newFieldIcon').value.trim() || '🏷️';
    const optionsRaw = document.getElementById('newFieldOptions').value.trim();

    if (!key || !label) {
      alert('Kunci (Key) dan Label wajib diisi!');
      return;
    }

    const schema = metaEngine.getSchema();
    if (schema.fields.some(f => f.key === key)) {
      alert(`Field dengan kunci "${key}" sudah ada!`);
      return;
    }

    const newField = { key, label, type, icon };
    if (type === 'select') {
      newField.options = optionsRaw.split(',').map(o => o.trim()).filter(Boolean);
    }

    schema.fields.push(newField);
    metaEngine.setSchema(schema);

    // Reset inputs
    document.getElementById('newFieldKey').value = '';
    document.getElementById('newFieldLabel').value = '';
    document.getElementById('newFieldIcon').value = '';
    document.getElementById('newFieldOptions').value = '';

    renderSchemaList();
  }

  // --- EXPORT & IMPORT ---
  function exportDataJson() {
    const backupData = {
      version: '2.0',
      exportedAt: new Date().toISOString(),
      schema: metaEngine.getSchema(),
      cards: cards
    };

    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(backupData, null, 2));
    const dlAnchor = document.createElement('a');
    dlAnchor.setAttribute('href', dataStr);
    dlAnchor.setAttribute('download', `wekeepit-backup-${new Date().toISOString().slice(0, 10)}.json`);
    document.body.appendChild(dlAnchor);
    dlAnchor.click();
    dlAnchor.remove();
  }

  function downloadBlobFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function formatAssigneesText(card) {
    if (!Array.isArray(card.assignees) || card.assignees.length === 0) return '-';
    return card.assignees.map(uname => {
      const u = teamRoster.find(x => x.username === uname);
      return u ? (u.displayName || u.username) : uname;
    }).join(', ');
  }

  function formatChecklistSummary(card) {
    if (!Array.isArray(card.checklist) || card.checklist.length === 0) return '-';
    const done = card.checklist.filter(c => c.done).length;
    return `${done}/${card.checklist.length}`;
  }

  function exportDataMarkdown() {
    const active = cards.filter(c => !c.archived);
    const dateStr = new Date().toISOString().slice(0, 10);
    const lines = [
      `# Laporan WeKeepIt (${dateStr})`,
      '',
      `Total item aktif: **${active.length}**`,
      ''
    ];

    const renderGroup = (title, list) => {
      lines.push(`## ${title} (${list.length})`, '');
      if (list.length === 0) {
        lines.push('_Tidak ada item._', '');
        return;
      }
      list.forEach((c, idx) => {
        const pInfo = getCardPriority(c);
        const col = isKanbanTask(c) ? KANBAN_COLUMNS.find(k => k.id === c.status) : null;
        lines.push(`### ${idx + 1}. ${c.title || 'Tanpa Judul'}`);
        const meta = [];
        if (col) meta.push(`**Status:** ${col.label}`);
        if (pInfo) meta.push(`**Prioritas:** ${pInfo.shortLabel}`);
        if (c.startDate || c.dueDate) meta.push(`**Waktu:** ${c.startDate || '-'} s.d. ${c.dueDate || '-'}`);
        if (Array.isArray(c.assignees) && c.assignees.length) meta.push(`**Penanggung Jawab:** ${formatAssigneesText(c)}`);
        if (Array.isArray(c.tags) && c.tags.length) meta.push(`**Tags:** ${c.tags.map(t => `#${t}`).join(' ')}`);
        if (meta.length) lines.push(meta.join(' | '), '');
        if (c.content) lines.push(c.content, '');
        if (Array.isArray(c.checklist) && c.checklist.length) {
          lines.push('**Checklist:**');
          c.checklist.forEach(item => {
            lines.push(`- [${item.done ? 'x' : ' '}] ${item.text}`);
          });
          lines.push('');
        }
        lines.push('---', '');
      });
    };

    renderGroup('Tugas Kanban', active.filter(c => isKanbanTask(c)));
    renderGroup('Catatan Notice Board', active.filter(c => !isKanbanTask(c)));

    downloadBlobFile(`wekeepit-laporan-${dateStr}.md`, lines.join('\n'), 'text/markdown;charset=utf-8');
    alertToast('📝 Laporan Markdown (.md) berhasil diunduh.');
  }

  function csvCell(value) {
    let str = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(str)) {
      str = "'" + str; // Prevent CSV formula injection in Excel
    }
    return `"${str.replace(/"/g, '""')}"`;
  }

  function exportDataExcelCsv() {
    const active = cards.filter(c => !c.archived);
    const dateStr = new Date().toISOString().slice(0, 10);
    const headers = ['Tipe', 'Judul', 'Status', 'Prioritas', 'Tanggal Mulai', 'Tenggat', 'Penanggung Jawab', 'Tags', 'Checklist', 'Isi Catatan', 'Diperbarui'];
    const rows = [headers.map(csvCell).join(',')];

    active.forEach(c => {
      const isTask = isKanbanTask(c);
      const col = isTask ? KANBAN_COLUMNS.find(k => k.id === c.status) : null;
      const pInfo = getCardPriority(c);
      rows.push([
        isTask ? 'Tugas Kanban' : 'Catatan',
        c.title || 'Tanpa Judul',
        col ? col.label : '-',
        pInfo ? pInfo.shortLabel : '-',
        c.startDate || '-',
        c.dueDate || '-',
        formatAssigneesText(c),
        Array.isArray(c.tags) && c.tags.length ? c.tags.map(t => `#${t}`).join(' ') : '-',
        formatChecklistSummary(c),
        c.content || '',
        c.updatedAt ? c.updatedAt.slice(0, 10) : '-'
      ].map(csvCell).join(','));
    });

    // UTF-8 BOM so Microsoft Excel detects UTF-8 automatically
    downloadBlobFile(`wekeepit-laporan-${dateStr}.csv`, '\uFEFF' + rows.join('\r\n'), 'text/csv;charset=utf-8');
    alertToast('📗 Laporan Excel (.csv) berhasil diunduh.');
  }

  function exportDataWordDoc() {
    const active = cards.filter(c => !c.archived);
    const dateStr = new Date().toISOString().slice(0, 10);

    const rowsHtml = active.map((c, i) => {
      const isTask = isKanbanTask(c);
      const col = isTask ? KANBAN_COLUMNS.find(k => k.id === c.status) : null;
      const pInfo = getCardPriority(c);
      const checklistHtml = Array.isArray(c.checklist) && c.checklist.length
        ? `<ul style="margin:4px 0;padding-left:18px;">${c.checklist.map(it => `<li>${it.done ? '☑' : '☐'} ${escapeHtml(it.text)}</li>`).join('')}</ul>`
        : '';
      return `
        <tr>
          <td>${i + 1}</td>
          <td>${isTask ? 'Tugas Kanban' : 'Catatan'}</td>
          <td><strong>${escapeHtml(c.title || 'Tanpa Judul')}</strong>${c.content ? `<br><span style="color:#444;">${escapeHtml(c.content).replace(/\n/g, '<br>')}</span>` : ''}${checklistHtml}</td>
          <td>${escapeHtml(col ? col.label : '-')}</td>
          <td>${escapeHtml(pInfo ? pInfo.shortLabel : '-')}</td>
          <td>${escapeHtml(formatAssigneesText(c))}</td>
          <td>${escapeHtml(c.dueDate || c.startDate || '-')}</td>
        </tr>
      `;
    }).join('');

    const htmlDoc = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
      <head><meta charset="utf-8"><title>Laporan WeKeepIt ${dateStr}</title>
      <style>
        body { font-family: Calibri, Arial, sans-serif; font-size: 11pt; color: #111; }
        h1 { color: #1e293b; border-bottom: 2px solid #4f46e5; padding-bottom: 6px; }
        table { width: 100%; border-collapse: collapse; margin-top: 12px; }
        th, td { border: 1px solid #cbd5e1; padding: 6px 8px; vertical-align: top; text-align: left; font-size: 10pt; }
        th { background: #f1f5f9; font-weight: bold; }
      </style></head>
      <body>
        <h1>Laporan Workspace WeKeepIt (${dateStr})</h1>
        <p>Total item aktif: <strong>${active.length}</strong></p>
        <table>
          <thead>
            <tr>
              <th>No</th><th>Tipe</th><th>Judul &amp; Detail</th><th>Status</th><th>Prioritas</th><th>Penanggung Jawab</th><th>Tenggat</th>
            </tr>
          </thead>
          <tbody>${rowsHtml || '<tr><td colspan="7">Tidak ada data aktif.</td></tr>'}</tbody>
        </table>
      </body></html>
    `;

    downloadBlobFile(`wekeepit-laporan-${dateStr}.doc`, '\uFEFF' + htmlDoc, 'application/msword;charset=utf-8');
    alertToast('📘 Laporan Word (.doc) berhasil diunduh.');
  }

  function importDataJson(e) {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const parsed = JSON.parse(event.target.result);
        if (Array.isArray(parsed)) {
          cards = parsed;
        } else if (parsed && Array.isArray(parsed.cards)) {
          cards = parsed.cards;
          if (parsed.schema) {
            metaEngine.setSchema(parsed.schema);
            await saveSchema();
          }
        } else {
          throw new Error('Format file JSON tidak dikenali');
        }

        await saveCards();
        renderAll();
        dataModal.style.display = 'none';
        alertToast('Data berhasil diimpor!');
      } catch (err) {
        alert('Gagal mengimpor file: ' + err.message);
      }
    };
    reader.readAsText(file);
  }

  // --- REMINDERS & TOAST ---
  function handleReminderTriggered(card) {
    activeAlertCard = card;
    document.getElementById('toastTitle').textContent = `⏰ Pengingat: ${card.title}`;
    document.getElementById('toastDesc').textContent = card.content ? card.content.slice(0, 120) : 'Waktunya menyelesaikan agenda!';
    reminderToast.style.display = 'flex';
  }

  function handleCardUpdated(card) {
    const idx = cards.findIndex(c => c.id === card.id);
    if (idx !== -1) {
      cards[idx] = card;
      saveCards();
      renderAll();
    }
  }

  function alertToast(msg) {
    const toast = document.createElement('div');
    toast.className = 'reminder-toast';
    toast.style.background = '#065f46';
    toast.style.borderColor = '#10b981';
    toast.innerHTML = `
      <div class="toast-icon">✓</div>
      <div class="toast-body"><span style="color:#fff">${escapeHtml(msg)}</span></div>
    `;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 2500);
  }

  // --- HELPERS ---
  function escapeHtml(text) {
    if (!text) return '';
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function linkifyEscapedText(escaped) {
    const urlPattern = /(https?:\/\/[^\s<]+)/g;
    return escaped.replace(urlPattern, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
  }

  function isMarkdownTableSeparator(line) {
    const trimmed = line.trim();
    if (!trimmed.includes('|')) return false;
    const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
    return cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c));
  }

  function parseMarkdownTableRow(line) {
    return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  }

  function formatInlineMarkdown(rawText) {
    if (!rawText) return '';
    // Extract inline code & markdown links before escaping/auto-linking
    const tokens = [];
    const hold = (html) => {
      const key = `@@MDTOK_${tokens.length}@@`;
      tokens.push(html);
      return key;
    };

    let work = String(rawText).replace(/`([^`]+)`/g, (_, code) => {
      return hold(`<code class="md-inline-code">${escapeHtml(code)}</code>`);
    });

    work = work.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
      return hold(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`);
    });

    let escaped = linkifyEscapedText(escapeHtml(work));
    escaped = escaped.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    escaped = escaped.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    escaped = escaped.replace(/~~([^~]+)~~/g, '<del>$1</del>');

    return escaped.replace(/@@MDTOK_(\d+)@@/g, (_, idx) => tokens[Number(idx)] || '');
  }

  function formatCardContent(text) {
    if (!text) return '';
    const lines = String(text).split(/\r?\n/);
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      // Fenced code block ```
      if (trimmed.startsWith('```')) {
        i++;
        const codeLines = [];
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++; // consume closing ```
        out.push(`<pre class="md-code-block"><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        continue;
      }

      // Markdown table
      if (
        trimmed.includes('|') &&
        i + 1 < lines.length &&
        isMarkdownTableSeparator(lines[i + 1])
      ) {
        const headers = parseMarkdownTableRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
          rows.push(parseMarkdownTableRow(lines[i]));
          i++;
        }
        const thead = `<thead><tr>${headers.map(h => `<th>${formatInlineMarkdown(h)}</th>`).join('')}</tr></thead>`;
        const tbody = rows.length
          ? `<tbody>${rows.map(r => `<tr>${headers.map((_, idx) => `<td>${formatInlineMarkdown(r[idx] || '')}</td>`).join('')}</tr>`).join('')}</tbody>`
          : '';
        out.push(`<div class="card-table-wrap"><table class="card-md-table">${thead}${tbody}</table></div>`);
        continue;
      }

      // Horizontal rule
      if (/^([-*_])\1{2,}$/.test(trimmed)) {
        out.push('<hr>');
        i++;
        continue;
      }

      // Heading (# to ####)
      const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        out.push(`<h${level}>${formatInlineMarkdown(headingMatch[2])}</h${level}>`);
        i++;
        continue;
      }

      // Blockquote
      if (trimmed.startsWith('>')) {
        const quoteLines = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i++;
        }
        out.push(`<blockquote>${quoteLines.map(formatInlineMarkdown).join('<br>')}</blockquote>`);
        continue;
      }

      // Unordered list (- or *)
      if (/^[-*]\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
          items.push(`<li>${formatInlineMarkdown(lines[i].trim().replace(/^[-*]\s+/, ''))}</li>`);
          i++;
        }
        out.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      // Ordered list (1. 2. ...)
      if (/^\d+\.\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(`<li>${formatInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
          i++;
        }
        out.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      // Blank line -> spacer
      if (trimmed === '') {
        i++;
        continue;
      }

      // Paragraph (group consecutive plain lines)
      const paraLines = [];
      while (i < lines.length) {
        const t = lines[i].trim();
        if (
          t === '' ||
          t.startsWith('```') ||
          t.startsWith('>') ||
          /^(#{1,4})\s+/.test(t) ||
          /^[-*]\s+/.test(t) ||
          /^\d+\.\s+/.test(t) ||
          /^([-*_])\1{2,}$/.test(t) ||
          (t.includes('|') && i + 1 < lines.length && isMarkdownTableSeparator(lines[i + 1]))
        ) {
          break;
        }
        paraLines.push(formatInlineMarkdown(lines[i]));
        i++;
      }
      out.push(`<p>${paraLines.join('<br>')}</p>`);
    }

    return out.join('');
  }

  function formatTimeAgo(isoString) {
    if (!isoString) return '';
    const date = new Date(isoString);
    const now = new Date();
    const diff = Math.floor((now - date) / 1000);

    if (diff < 60) return 'Baru saja';
    if (diff < 3600) return `${Math.floor(diff / 60)}m lalu`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}j lalu`;
    return date.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
  }

  // Start app
  document.addEventListener('DOMContentLoaded', init);
})();

  // --- FILE EXPLORER IMPLEMENTATION ---
  function switchExplorerView(mode) {
    const detailPane = document.getElementById('explorerDetailView');
    const treePane = document.getElementById('explorerTreeView');
    const cardPane = document.getElementById('explorerCardView');

    if (detailPane) detailPane.style.display = (mode === 'detail') ? 'block' : 'none';
    if (treePane) treePane.style.display = (mode === 'tree') ? 'block' : 'none';
    if (cardPane) cardPane.style.display = (mode === 'card') ? 'block' : 'none';

    renderFileExplorer();
  }

  function getFilteredAndSortedDocs() {
    let list = Array.isArray(indexedDocsList) ? [...indexedDocsList] : [];

    // Filter by breadcrumb path if set
    if (explorerCurrentPath) {
      list = list.filter(d => (d.path || '').startsWith(explorerCurrentPath));
    }

    // Filter by search query
    if (explorerSearchQuery) {
      list = list.filter(d => {
        const name = (d.file_name || d.fileName || '').toLowerCase();
        const p = (d.path || '').toLowerCase();
        return name.includes(explorerSearchQuery) || p.includes(explorerSearchQuery);
      });
    }

    // Sort list
    list.sort((a, b) => {
      let valA, valB;
      if (explorerSortKey === 'size') {
        valA = a.size || 0;
        valB = b.size || 0;
      } else if (explorerSortKey === 'chunks') {
        valA = a.chunk_count !== undefined ? a.chunk_count : (a.chunkCount || 0);
        valB = b.chunk_count !== undefined ? b.chunk_count : (b.chunkCount || 0);
      } else if (explorerSortKey === 'type') {
        valA = (a.extension || '').toLowerCase();
        valB = (b.extension || '').toLowerCase();
      } else {
        valA = (a.file_name || a.fileName || '').toLowerCase();
        valB = (b.file_name || b.fileName || '').toLowerCase();
      }

      if (valA < valB) return explorerSortAsc ? -1 : 1;
      if (valA > valB) return explorerSortAsc ? 1 : -1;
      return 0;
    });

    return list;
  }

  function renderFileExplorer() {
    const docs = getFilteredAndSortedDocs();
    if (indexedFilesBadge) {
      indexedFilesBadge.textContent = `${docs.length} berkas`;
    }

    renderExplorerBreadcrumbs();

    if (explorerViewMode === 'tree') {
      renderExplorerTreeView(docs);
    } else if (explorerViewMode === 'card') {
      renderExplorerCardView(docs);
    } else {
      renderIndexedDocsTable(docs);
    }
  }

  function renderExplorerBreadcrumbs() {
    const bar = document.getElementById('explorerBreadcrumbBar');
    if (!bar) return;

    bar.innerHTML = '';
    const rootItem = document.createElement('span');
    rootItem.className = `breadcrumb-item ${!explorerCurrentPath ? 'active' : ''}`;
    rootItem.textContent = '📁 Semua Dokumen';
    rootItem.addEventListener('click', () => {
      explorerCurrentPath = '';
      renderFileExplorer();
    });
    bar.appendChild(rootItem);

    if (explorerCurrentPath) {
      const parts = explorerCurrentPath.split(/[/\\]/).filter(Boolean);
      let cumulativePath = '';

      parts.forEach((part, idx) => {
        const sep = document.createElement('span');
        sep.className = 'breadcrumb-separator';
        sep.textContent = ' / ';
        bar.appendChild(sep);

        // Rebuild platform separator correctly
        cumulativePath += (idx === 0 && explorerCurrentPath.includes(':') ? part + '\\' : part + '\\');
        const thisPath = cumulativePath.replace(/\\$/, '');

        const item = document.createElement('span');
        item.className = `breadcrumb-item ${idx === parts.length - 1 ? 'active' : ''}`;
        item.textContent = part;
        if (idx !== parts.length - 1) {
          item.addEventListener('click', () => {
            explorerCurrentPath = thisPath;
            renderFileExplorer();
          });
        }
        bar.appendChild(item);
      });
    }
  }

  // --- 1. Detail View (Table) ---
  function renderIndexedDocsTable(docsToRender) {
    if (!indexedFilesTableBody) return;
    const docs = docsToRender || getFilteredAndSortedDocs();
    indexedFilesTableBody.innerHTML = '';

    if (!Array.isArray(docs) || docs.length === 0) {
      indexedFilesTableBody.innerHTML = `
        <tr>
          <td colspan="6" class="table-empty-cell">Tidak ada dokumen yang cocok dengan saringan atau belum diindeks.</td>
        </tr>
      `;
      return;
    }

    docs.forEach(doc => {
      const tr = document.createElement('tr');
      const ext = (doc.extension || '').toLowerCase();
      let docIcon = '📄';
      if (ext === '.pdf') docIcon = '📕';
      else if (ext === '.docx') docIcon = '📘';
      else if (ext === '.xlsx') docIcon = '📗';
      else if (ext === '.md') docIcon = '📝';

      const formattedSize = docEngine.formatSize(doc.size || 0);
      const chunkCount = doc.chunk_count !== undefined ? doc.chunk_count : (doc.chunkCount || 0);

      let statusBadge = '<span class="badge badge-success">✓ Terindeks</span>';
      if (doc.status === 'failed' || doc.status === 'error') {
        statusBadge = `<span class="badge badge-danger" title="${escapeHtml(doc.last_error || 'Gagal diproses')}">✕ Gagal</span>`;
      } else if (doc.status === 'processing') {
        statusBadge = '<span class="badge badge-warning">⏳ Memproses</span>';
      }

      tr.innerHTML = `
        <td>
          <span style="margin-right: 0.35rem;">${docIcon}</span>
          <strong title="${escapeHtml(doc.path)}">${escapeHtml(doc.file_name || doc.fileName || '')}</strong>
        </td>
        <td><code>${escapeHtml(ext.toUpperCase())}</code></td>
        <td>${formattedSize}</td>
        <td>${chunkCount} unit</td>
        <td>${statusBadge}</td>
        <td>
          <div class="table-actions">
            <button class="btn-table-action btn-view-doc" title="Lihat Teks Pratinjau">👁️</button>
            <button class="btn-table-action btn-download-doc" title="Unduh Dokumen ke Perangkat Anda">⬇️</button>
            <button class="btn-table-action btn-open-native" title="Buka di Windows Explorer">📁</button>
          </div>
        </td>
      `;

      tr.querySelector('.btn-view-doc').addEventListener('click', () => {
        openDocumentViewerModal(doc);
      });

      tr.querySelector('.btn-download-doc').addEventListener('click', () => {
        window.open(apiUrl('/api/vault/download?id=' + encodeURIComponent(doc.id)), '_blank');
      });

      tr.querySelector('.btn-open-native').addEventListener('click', async () => {
        await requestOpenFile(doc.path, false, doc.folder_id || doc.folderId);
      });

      indexedFilesTableBody.appendChild(tr);
    });
  }

  // --- 2. Tree View (Hierarchy) ---
  function renderExplorerTreeView(docs) {
    const treeContainer = document.getElementById('treeContainer');
    if (!treeContainer) return;
    treeContainer.innerHTML = '';

    if (!docs || docs.length === 0) {
      treeContainer.innerHTML = '<div class="tree-empty-notice">Tidak ada dokumen yang ditemukan.</div>';
      return;
    }

    // Build directory tree structure
    const rootTree = { name: 'Root', isFolder: true, children: {}, files: [] };

    docs.forEach(doc => {
      const fullPath = doc.path || '';
      const parts = fullPath.split(/[/\\]/).filter(Boolean);
      let curr = rootTree;

      // Folders in path (excluding filename)
      for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        if (!curr.children[seg]) {
          curr.children[seg] = {
            name: seg,
            fullPath: parts.slice(0, i + 1).join('\\'),
            isFolder: true,
            children: {},
            files: []
          };
        }
        curr = curr.children[seg];
      }
      curr.files.push(doc);
    });

    const rootWrapper = document.createElement('div');
    rootWrapper.className = 'tree-node tree-node-root';

    // Render tree nodes recursively
    function renderTreeNode(folderObj, parentEl) {
      // Subfolders
      Object.values(folderObj.children).forEach(sub => {
        const nodeEl = document.createElement('div');
        nodeEl.className = 'tree-node';

        const row = document.createElement('div');
        row.className = 'tree-item-row';
        row.innerHTML = `
          <span class="tree-toggle-arrow">▼</span>
          <span class="tree-item-icon">📁</span>
          <span class="tree-item-label" title="${escapeHtml(sub.fullPath)}">${escapeHtml(sub.name)}</span>
          <div class="tree-item-meta">
            <span>(${sub.files.length + Object.keys(sub.children).length} item)</span>
            <button type="button" class="tree-actions-btn btn-open-folder" title="Buka folder di Windows Explorer">📁 Buka</button>
          </div>
        `;

        // Toggle folder expand/collapse
        row.addEventListener('click', (e) => {
          if (e.target.closest('.btn-open-folder')) return;
          nodeEl.classList.toggle('collapsed');
        });

        row.querySelector('.btn-open-folder').addEventListener('click', async (e) => {
          e.stopPropagation();
          await requestOpenFile(sub.fullPath, true);
        });

        nodeEl.appendChild(row);

        const childrenEl = document.createElement('div');
        childrenEl.className = 'tree-children';
        renderTreeNode(sub, childrenEl);
        nodeEl.appendChild(childrenEl);

        parentEl.appendChild(nodeEl);
      });

      // Files in this folder
      folderObj.files.forEach(doc => {
        const fileRow = document.createElement('div');
        fileRow.className = 'tree-item-row tree-file-row';
        const ext = (doc.extension || '').toLowerCase();
        let icon = '📄';
        if (ext === '.pdf') icon = '📕';
        else if (ext === '.docx') icon = '📘';
        else if (ext === '.xlsx') icon = '📗';
        else if (ext === '.md') icon = '📝';

        fileRow.innerHTML = `
          <span class="tree-toggle-arrow" style="opacity: 0;">•</span>
          <span class="tree-item-icon">${icon}</span>
          <span class="tree-item-label" title="${escapeHtml(doc.path)}">${escapeHtml(doc.file_name || doc.fileName || '')}</span>
          <div class="tree-item-meta">
            <span>${docEngine.formatSize(doc.size || 0)}</span>
            <button type="button" class="tree-actions-btn btn-view-doc" title="Pratinjau Teks">👁️ Lihat</button>
            <button type="button" class="tree-actions-btn btn-open-native" title="Buka Dokumen Asli">🚀 Buka</button>
          </div>
        `;

        fileRow.querySelector('.btn-view-doc').addEventListener('click', () => {
          openDocumentViewerModal(doc);
        });

        fileRow.querySelector('.btn-open-native').addEventListener('click', async () => {
          await requestOpenFile(doc.path, false, doc.folder_id || doc.folderId);
        });

        parentEl.appendChild(fileRow);
      });
    }

    renderTreeNode(rootTree, rootWrapper);
    treeContainer.appendChild(rootWrapper);
  }

  // --- 3. Card View (Visual Tiles) ---
  function renderExplorerCardView(docs) {
    const grid = document.getElementById('docCardsGrid');
    if (!grid) return;
    grid.innerHTML = '';

    if (!docs || docs.length === 0) {
      grid.innerHTML = '<div class="folders-empty-notice" style="grid-column: 1 / -1;">Tidak ada dokumen yang ditemukan.</div>';
      return;
    }

    docs.forEach(doc => {
      const card = document.createElement('div');
      card.className = 'doc-tile-card';
      const ext = (doc.extension || '').toLowerCase();
      let icon = '📄';
      if (ext === '.pdf') icon = '📕';
      else if (ext === '.docx') icon = '📘';
      else if (ext === '.xlsx') icon = '📗';
      else if (ext === '.md') icon = '📝';

      const chunkCount = doc.chunk_count !== undefined ? doc.chunk_count : (doc.chunkCount || 0);

      card.innerHTML = `
        <div class="doc-tile-header">
          <div class="doc-tile-icon">${icon}</div>
          <div class="doc-tile-info">
            <span class="doc-tile-name" title="${escapeHtml(doc.path)}">${escapeHtml(doc.file_name || doc.fileName || '')}</span>
            <div class="doc-tile-sub">${escapeHtml(ext.toUpperCase().replace('.', ''))} Dokumen</div>
          </div>
        </div>

        <div class="doc-tile-details">
          <span>📏 ${docEngine.formatSize(doc.size || 0)}</span>
          <span>⚡ ${chunkCount} unit teks</span>
        </div>

        <div class="doc-tile-actions">
          <button type="button" class="doc-tile-btn btn-view-doc" title="Pratinjau Teks Dokumen">
            👁️ Pratinjau
          </button>
          <button type="button" class="doc-tile-btn btn-open-native" title="Buka Berkas di Windows Explorer">
            📁 Buka
          </button>
        </div>
      `;

      card.querySelector('.btn-view-doc').addEventListener('click', () => {
        openDocumentViewerModal(doc);
      });

      card.querySelector('.btn-open-native').addEventListener('click', async () => {
        await requestOpenFile(doc.path, false, doc.folder_id || doc.folderId);
      });

      grid.appendChild(card);
    });
  }
