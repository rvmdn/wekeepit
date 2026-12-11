/**
 * WeKeepIt MCP (Model Context Protocol) JSON-RPC 2.0 Handler
 * Supports Streamable HTTP (/mcp) for multi-client Antigravity & MCP clients.
 */

const MCP_PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = {
  name: 'wekeepit',
  version: '2.7.0'
};

const TOOLS = [
  {
    name: 'search_wekeepit',
    description: 'Search across WeKeepIt Notice Board cards, Kanban tasks, and indexed Vault documents (PDF, DOCX, XLSX, MD). Supports #tag syntax.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query or #tag (e.g. "ams", "#link+#ams", "port 8081")' },
        scope: { type: 'string', enum: ['all', 'board', 'myboard', 'documents'], default: 'all' },
        mode: { type: 'string', enum: ['all_terms', 'exact'], default: 'all_terms' },
        limit: { type: 'number', default: 15, minimum: 1, maximum: 50 }
      },
      required: ['query']
    }
  },
  {
    name: 'list_cards',
    description: 'List active (non-archived) Notice Board notes and Kanban tasks with optional filtering.',
    inputSchema: {
      type: 'object',
      properties: {
        board: { type: 'string', enum: ['all', 'notice', 'kanban', 'myboard'], default: 'all' },
        tag: { type: 'string', description: 'Filter by exact tag name (without #)' },
        priority: { type: 'string', description: 'Filter by priority (Urgent, High, Medium, Low)' },
        status: { type: 'string', description: 'Filter Kanban status (backlog, todo, progress, review, done)' },
        pinnedOnly: { type: 'boolean', default: false },
        limit: { type: 'number', default: 30, minimum: 1, maximum: 100 }
      }
    }
  },
  {
    name: 'get_card',
    description: 'Get full details of a specific WeKeepIt card by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Card ID (e.g. "card-1796351709843")' }
      },
      required: ['id']
    }
  },
  {
    name: 'list_documents',
    description: 'List indexed documents in the WeKeepIt Vault.',
    inputSchema: {
      type: 'object',
      properties: {
        extension: { type: 'string', description: 'Optional extension filter (e.g. ".pdf", ".xlsx", ".docx", ".md")' },
        limit: { type: 'number', default: 50, minimum: 1, maximum: 200 }
      }
    }
  },
  {
    name: 'get_document_text',
    description: 'Read extracted text content from an indexed Vault document by document ID or file path.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Indexed document ID' },
        path: { type: 'string', description: 'Document file path on server' },
        maxChars: { type: 'number', default: 25000, minimum: 500, maximum: 100000 }
      }
    }
  },
  {
    name: 'create_card',
    description: 'Create a new Notice Board note or Kanban task in WeKeepIt (requires Editor or Admin role).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Card title' },
        content: { type: 'string', description: 'Card description / Markdown content (supports Markdown tables)' },
        board: { type: 'string', enum: ['notice', 'kanban', 'myboard'], default: 'notice' },
        status: { type: 'string', enum: ['backlog', 'todo', 'progress', 'review', 'done'], default: 'todo' },
        priority: { type: 'string', enum: ['Urgent', 'High', 'Medium', 'Low'] },
        tags: { type: 'array', items: { type: 'string' }, description: 'List of tags without #' },
        pinned: { type: 'boolean', default: false },
        metadata: { type: 'object', description: 'Key-value metadata fields' },
        checklist: {
          type: 'array',
          items: { type: 'string' },
          description: 'Checklist item texts'
        }
      },
      required: ['title']
    }
  },
  {
    name: 'update_card',
    description: 'Update an existing WeKeepIt card by ID (requires Editor or Admin role).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Card ID to update' },
        title: { type: 'string' },
        content: { type: 'string' },
        status: { type: 'string', enum: ['backlog', 'todo', 'progress', 'review', 'done'] },
        priority: { type: ['string', 'null'] },
        tags: { type: 'array', items: { type: 'string' } },
        pinned: { type: 'boolean' },
        metadata: { type: 'object' }
      },
      required: ['id']
    }
  }
];

function createMcpHandler(deps) {
  const {
    readCards,
    writeCards,
    readMyCards,
    writeMyCards,
    readSchema,
    metaEngine,
    searchEngine,
    db,
    authManager,
    PERMISSIONS,
    broadcastEvent,
    broadcastToUser
  } = deps;

  function toolTextResult(data, isError = false) {
    const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
    return {
      content: [{ type: 'text', text }],
      ...(isError ? { isError: true } : {})
    };
  }

  function sanitizeCardSummary(c) {
    return {
      id: c.id,
      title: c.title,
      board: c.status ? 'kanban' : 'notice',
      status: c.status || null,
      priority: c.priority || (c.metadata && c.metadata.priority) || null,
      pinned: Boolean(c.pinned),
      tags: Array.isArray(c.tags) ? c.tags : [],
      contentPreview: (c.content || '').slice(0, 300),
      updatedAt: c.updatedAt || c.createdAt || null
    };
  }

  async function executeTool(name, args = {}, authUser = null) {
    switch (name) {
      case 'search_wekeepit': {
        const query = String(args.query || '').trim();
        if (!query) return toolTextResult({ error: 'Parameter query wajib diisi.' }, true);
        const ownerUsername = authUser ? authUser.username : 'local-owner';
        const scope = ['all', 'board', 'myboard', 'documents'].includes(args.scope) ? args.scope : 'all';
        const mode = args.mode === 'exact' ? 'exact' : 'all_terms';
        const limit = Math.min(50, Math.max(1, Number(args.limit) || 15));

        const result = { query, scope, mode };
        if (scope === 'board' || scope === 'all') {
          const cards = readCards().filter(c => authManager.canAccessProject(authUser, c.project));
          metaEngine.setSchema(readSchema());
          const matched = searchEngine.searchBoardCards(cards, query, metaEngine);
          result.board = {
            count: matched.length,
            cards: matched.slice(0, limit).map(sanitizeCardSummary)
          };
        }
        if ((scope === 'myboard' || scope === 'all') && typeof readMyCards === 'function') {
          const myCards = readMyCards(ownerUsername);
          metaEngine.setSchema(readSchema());
          const matchedMy = searchEngine.searchBoardCards(myCards, query, metaEngine);
          if (scope === 'myboard' || matchedMy.length > 0) {
            result.myboard = {
              count: matchedMy.length,
              cards: matchedMy.slice(0, limit).map(c => ({ ...sanitizeCardSummary(c), board: 'myboard' }))
            };
          }
        }
        if (scope === 'documents' || scope === 'all') {
          const docRes = searchEngine.searchDocuments(query, { mode, page: 1, limit });
          result.documents = docRes;
        }
        return toolTextResult(result);
      }

      case 'list_cards': {
        const board = args.board || 'all';
        const tagFilter = args.tag ? String(args.tag).replace(/^#/, '').trim().toLowerCase() : '';
        const priorityFilter = args.priority ? String(args.priority).trim().toLowerCase() : '';
        const statusFilter = args.status ? String(args.status).trim().toLowerCase() : '';
        const projectFilter = args.project ? String(args.project).trim().toLowerCase() : '';
        const pinnedOnly = Boolean(args.pinnedOnly);
        const limit = Math.min(100, Math.max(1, Number(args.limit) || 30));

        const ownerUsername = authUser ? authUser.username : 'local-owner';
        let cards;
        if (board === 'myboard') {
          cards = (typeof readMyCards === 'function' ? readMyCards(ownerUsername) : []).filter(c => c && !c.archived);
        } else {
          cards = readCards().filter(c => c && !c.archived && authManager.canAccessProject(authUser, c.project));
          if (board === 'notice') cards = cards.filter(c => !c.status);
          else if (board === 'kanban') cards = cards.filter(c => Boolean(c.status));
        }
        if (projectFilter) {
          cards = cards.filter(c => String(c.project || 'General').trim().toLowerCase() === projectFilter);
        }
        if (pinnedOnly) cards = cards.filter(c => Boolean(c.pinned));
        if (tagFilter) {
          cards = cards.filter(c => Array.isArray(c.tags) && c.tags.some(t => String(t).toLowerCase().trim() === tagFilter));
        }
        if (priorityFilter) {
          cards = cards.filter(c => {
            const p = String(c.priority || (c.metadata && c.metadata.priority) || '').toLowerCase();
            return p === priorityFilter;
          });
        }
        if (statusFilter) {
          cards = cards.filter(c => String(c.status || '').toLowerCase() === statusFilter);
        }
        return toolTextResult({
          total: cards.length,
          cards: cards.slice(0, limit).map(c => board === 'myboard' ? { ...sanitizeCardSummary(c), board: 'myboard' } : sanitizeCardSummary(c))
        });
      }

      case 'get_card': {
        const id = String(args.id || '').trim();
        if (!id) return toolTextResult({ error: 'Parameter id wajib diisi.' }, true);
        const sharedCard = readCards().find(c => String(c.id) === id);
        if (sharedCard) {
          if (!authManager.canAccessProject(authUser, sharedCard.project)) {
            return toolTextResult({ error: `Kartu "${id}" tidak ditemukan.` }, true);
          }
          return toolTextResult(sharedCard);
        }
        const ownerUsername = authUser ? authUser.username : 'local-owner';
        const myCard = typeof readMyCards === 'function'
          ? readMyCards(ownerUsername).find(c => String(c.id) === id)
          : null;
        if (myCard) return toolTextResult(myCard);
        return toolTextResult({ error: `Kartu "${id}" tidak ditemukan.` }, true);
      }

      case 'list_documents': {
        const extFilter = args.extension ? String(args.extension).toLowerCase().trim() : '';
        const limit = Math.min(200, Math.max(1, Number(args.limit) || 50));
        let docs = db.getAllDocuments() || [];
        if (extFilter) {
          const normExt = extFilter.startsWith('.') ? extFilter : `.${extFilter}`;
          docs = docs.filter(d => String(d.extension || '').toLowerCase() === normExt);
        }
        return toolTextResult({
          total: docs.length,
          documents: docs.slice(0, limit).map(d => ({
            id: d.id,
            filename: d.filename,
            extension: d.extension,
            size: d.size,
            path: d.path,
            status: d.status,
            totalChunks: d.total_chunks
          }))
        });
      }

      case 'get_document_text': {
        const docId = args.id ? String(args.id).trim() : '';
        const docPath = args.path ? String(args.path).trim() : '';
        if (!docId && !docPath) {
          return toolTextResult({ error: 'Parameter id atau path dokumen wajib diisi.' }, true);
        }
        let doc = null;
        if (docId) {
          doc = (db.getAllDocuments() || []).find(d => String(d.id) === docId);
        } else {
          doc = db.getDocumentByPath(docPath);
        }
        if (!doc) return toolTextResult({ error: 'Dokumen tidak ditemukan dalam indeks.' }, true);

        const maxChars = Math.min(100000, Math.max(500, Number(args.maxChars) || 25000));
        const chunks = db.getDocumentChunks(doc.id) || [];
        const fullText = chunks.map(c => c.content || '').filter(Boolean).join('\n');
        const truncated = fullText.length > maxChars;
        return toolTextResult({
          id: doc.id,
          filename: doc.filename,
          path: doc.path,
          truncated,
          totalChars: fullText.length,
          text: truncated ? fullText.slice(0, maxChars) : fullText
        });
      }

      case 'create_card': {
        if (authManager.isAuthEnabled() && (!authUser || !authManager.can(authUser, PERMISSIONS.WRITE_CARDS))) {
          return toolTextResult({ error: '403 Forbidden: Peran Anda (Viewer) tidak memiliki izin membuat kartu.' }, true);
        }
        const title = String(args.title || '').trim();
        if (!title) return toolTextResult({ error: 'Parameter title wajib diisi.' }, true);

        const now = new Date().toISOString();
        const isKanban = args.board === 'kanban';
        const actor = authUser ? authUser.username : 'mcp';
        const actorName = authUser ? (authUser.displayName || authUser.username) : 'MCP Agent';
        const tags = Array.isArray(args.tags)
          ? args.tags.map(t => String(t).replace(/^#/, '').trim()).filter(Boolean)
          : [];
        const checklist = Array.isArray(args.checklist)
          ? args.checklist.map((text, idx) => ({
              id: `chk-${Date.now()}-${idx}`,
              text: String(text || '').trim(),
              done: false
            })).filter(item => item.text)
          : [];
        const metadata = (args.metadata && typeof args.metadata === 'object' && !Array.isArray(args.metadata))
          ? { ...args.metadata }
          : {};
        if (args.priority) metadata.priority = args.priority;

        const project = String(args.project || 'General').trim() || 'General';
        if (!authManager.canAccessProject(authUser, project)) {
          return toolTextResult({ error: `403 Forbidden: Anda tidak memiliki akses ke project "${project}".` }, true);
        }

        const newCard = {
          id: `card-${Date.now()}`,
          title,
          project,
          status: isKanban ? (args.status || 'todo') : null,
          priority: args.priority || null,
          startDate: isKanban ? now.slice(0, 10) : null,
          dueDate: null,
          content: String(args.content || ''),
          color: '#6366f1',
          pinned: Boolean(args.pinned),
          tags,
          metadata,
          checklist,
          attachments: [],
          reminder: null,
          assignees: [],
          images: [],
          comments: [],
          activity: [
            {
              id: `act-${Date.now()}`,
              actor,
              actorName: `${actorName} (MCP)`,
              text: 'membuat kartu via MCP',
              createdAt: now
            }
          ],
          updatedAt: now,
          createdAt: now
        };

        if (args.board === 'myboard' && typeof readMyCards === 'function' && typeof writeMyCards === 'function') {
          const myCards = readMyCards(actor);
          myCards.unshift(newCard);
          writeMyCards(actor, myCards);
          if (typeof broadcastToUser === 'function') {
            broadcastToUser(actor, 'my_cards_updated', { count: myCards.length });
          }
          return toolTextResult({ success: true, card: { ...sanitizeCardSummary(newCard), board: 'myboard' } });
        }

        const cards = readCards();
        cards.unshift(newCard);
        writeCards(cards);
        broadcastEvent('cards_updated', { count: cards.length, cardId: newCard.id, by: actor });
        return toolTextResult({ success: true, card: sanitizeCardSummary(newCard) });
      }

      case 'update_card': {
        if (authManager.isAuthEnabled() && (!authUser || !authManager.can(authUser, PERMISSIONS.WRITE_CARDS))) {
          return toolTextResult({ error: '403 Forbidden: Peran Anda (Viewer) tidak memiliki izin mengubah kartu.' }, true);
        }
        const id = String(args.id || '').trim();
        if (!id) return toolTextResult({ error: 'Parameter id wajib diisi.' }, true);

        const ownerUsername = authUser ? authUser.username : 'mcp';
        let cards = readCards();
        let idx = cards.findIndex(c => String(c.id) === id);
        let isMyBoard = false;
        if (idx === -1 && typeof readMyCards === 'function' && typeof writeMyCards === 'function') {
          const myCards = readMyCards(ownerUsername);
          const myIdx = myCards.findIndex(c => String(c.id) === id);
          if (myIdx !== -1) {
            cards = myCards;
            idx = myIdx;
            isMyBoard = true;
          }
        }
        if (idx === -1) return toolTextResult({ error: `Kartu "${id}" tidak ditemukan.` }, true);

        const card = cards[idx];
        if (!isMyBoard && !authManager.canAccessProject(authUser, card.project)) {
          return toolTextResult({ error: `403 Forbidden: Anda tidak memiliki akses ke project kartu ini.` }, true);
        }
        const now = new Date().toISOString();
        const actor = authUser ? authUser.username : 'mcp';
        const actorName = authUser ? (authUser.displayName || authUser.username) : 'MCP Agent';

        if (args.project !== undefined) {
          const nextProject = String(args.project || 'General').trim() || 'General';
          if (!authManager.canAccessProject(authUser, nextProject)) {
            return toolTextResult({ error: `403 Forbidden: Anda tidak memiliki akses ke project "${nextProject}".` }, true);
          }
          card.project = nextProject;
        }

        if (args.title !== undefined) card.title = String(args.title || '').trim() || card.title;
        if (args.content !== undefined) card.content = String(args.content || '');
        if (args.status !== undefined) card.status = args.status;
        if (args.pinned !== undefined) card.pinned = Boolean(args.pinned);
        if (args.tags !== undefined && Array.isArray(args.tags)) {
          card.tags = args.tags.map(t => String(t).replace(/^#/, '').trim()).filter(Boolean);
        }
        if (args.priority !== undefined) {
          card.priority = args.priority;
          if (!card.metadata || typeof card.metadata !== 'object') card.metadata = {};
          if (args.priority) card.metadata.priority = args.priority;
          else delete card.metadata.priority;
        }
        if (args.metadata && typeof args.metadata === 'object' && !Array.isArray(args.metadata)) {
          card.metadata = { ...(card.metadata || {}), ...args.metadata };
        }
        card.updatedAt = now;
        if (!Array.isArray(card.activity)) card.activity = [];
        card.activity.unshift({
          id: `act-${Date.now()}`,
          actor,
          actorName: `${actorName} (MCP)`,
          text: 'memperbarui kartu via MCP',
          createdAt: now
        });
        if (card.activity.length > 25) card.activity = card.activity.slice(0, 25);

        cards[idx] = card;
        if (isMyBoard && typeof writeMyCards === 'function') {
          writeMyCards(ownerUsername, cards);
          if (typeof broadcastToUser === 'function') {
            broadcastToUser(ownerUsername, 'my_cards_updated', { count: cards.length });
          }
          return toolTextResult({ success: true, card: { ...sanitizeCardSummary(card), board: 'myboard' } });
        }
        writeCards(cards);
        broadcastEvent('cards_updated', { count: cards.length, cardId: card.id, by: actor });
        return toolTextResult({ success: true, card: sanitizeCardSummary(card) });
      }

      default:
        return toolTextResult({ error: `Tool "${name}" tidak dikenal.` }, true);
    }
  }

  async function handleRpcMessage(msg, authUser = null) {
    if (!msg || typeof msg !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }

    const { id, method, params } = msg;
    const hasId = id !== undefined && id !== null;

    if (method === 'notifications/initialized' || (!hasId && String(method || '').startsWith('notifications/'))) {
      return null;
    }

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO
        }
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS }
      };
    }

    if (method === 'tools/call') {
      const toolName = params && params.name;
      const toolArgs = (params && params.arguments) || {};
      try {
        const result = await executeTool(toolName, toolArgs, authUser);
        return { jsonrpc: '2.0', id, result };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: toolTextResult({ error: err.message || 'Internal tool error' }, true)
        };
      }
    }

    if (!hasId) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    };
  }

  return { handleRpcMessage, TOOLS };
}

module.exports = { createMcpHandler, MCP_PROTOCOL_VERSION, SERVER_INFO };
