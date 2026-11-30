/* Console Technoblade — pilote l'API du serveur (technoserver), sans framework.
 *
 * L'URL du serveur est lue, dans l'ordre : ?server=…, localStorage, défaut local.
 * Aucun secret n'est stocké ici : les jetons Microsoft restent côté serveur.
 */

const $ = (selector) => document.querySelector(selector);

const state = {
  server: '',
  deviceCode: null,
  pollTimer: null,
  stream: null,
  lastLogIndex: 0,
};

function storedServer() {
  const fromQuery = new URLSearchParams(location.search).get('server');
  if (fromQuery) return fromQuery.replace(/\/$/, '');
  const saved = localStorage.getItem('techno.server');
  if (saved) return saved;
  return `${location.protocol === 'https:' ? 'https' : 'http'}://localhost:8787`;
}

function setServer(url) {
  state.server = url.replace(/\/$/, '');
  localStorage.setItem('techno.server', state.server);
  $('#server-url').value = state.server;
  disconnectStream();
  refreshStatus();
  connectStream();
}

async function api(path, options = {}) {
  const response = await fetch(`${state.server}${path}`, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text }; }
  if (!response.ok) {
    const message = (body && (body.message || body.error)) || `HTTP ${response.status}`;
    throw new Error(message);
  }
  return body;
}

// --------------------------------------------------------------------------
// Journal
// --------------------------------------------------------------------------

function appendLog(entry) {
  const line = document.createElement('div');
  line.className = `lvl-${entry.level || 'info'}`;
  line.textContent = `[${entry.level || 'info'}] ${entry.message}`;
  const logs = $('#logs');
  logs.appendChild(line);
  if ($('#autoscroll').checked) logs.scrollTop = logs.scrollHeight;
}

async function loadHistory() {
  try {
    const data = await api(`/logs?after=${state.lastLogIndex}`);
    (data.entries || []).forEach((entry) => {
      state.lastLogIndex = Math.max(state.lastLogIndex, entry.index);
      appendLog(entry);
    });
  } catch {
    /* serveur pas encore prêt */
  }
}

function connectStream() {
  if (state.stream) return;
  const source = new EventSource(`${state.server}/events?after=${state.lastLogIndex}`);
  source.addEventListener('log', (event) => {
    try {
      const entry = JSON.parse(event.data);
      state.lastLogIndex = Math.max(state.lastLogIndex, entry.index);
      appendLog(entry);
    } catch { /* ligne illisible ignorée */ }
  });
  source.onerror = () => {
    $('#server-dot').className = 'dot offline';
  };
  state.stream = source;
}

function disconnectStream() {
  if (state.stream) {
    state.stream.close();
    state.stream = null;
  }
}

// --------------------------------------------------------------------------
// État
// --------------------------------------------------------------------------

async function refreshStatus() {
  try {
    const data = await api('/status');
    $('#server-dot').className = 'dot online';
    const bot = data.bot || {};
    $('#bot-state').textContent = bot.state || '—';
    $('#bot-target').textContent = bot.target || '—';
    $('#account').textContent = data.auth && data.auth.connected
      ? `${data.auth.gamertag} (${data.auth.xuid})`
      : 'non connecté';
    $('#mind').textContent = data.mind
      ? `${data.mind.parameters} paramètres, ${data.mind.chunks} fiches`
      : 'non chargé';
    const capabilities = data.capabilities || {};
    $('#bedrock').textContent = capabilities.bedrock_realms
      ? (capabilities.bedrock_bridge || 'pont prêt')
      : (capabilities.bedrock_bridge || 'indisponible');
    if (bot.message) appendLog({ level: 'warn', message: bot.message });
  } catch (error) {
    $('#server-dot').className = 'dot offline';
    $('#bedrock').textContent = `serveur injoignable (${error.message})`;
  }
}

// --------------------------------------------------------------------------
// Authentification
// --------------------------------------------------------------------------

async function startAuth() {
  const box = $('#device-box');
  box.classList.remove('hidden');
  $('#device-state').textContent = 'Demande du code…';
  try {
    const code = await api('/auth/device', { method: 'POST', body: '{}' });
    state.deviceCode = code.device_code;
    $('#device-code').textContent = code.user_code;
    $('#device-link').href = code.verification_uri || 'https://www.microsoft.com/link';
    $('#device-state').textContent = 'En attente de la confirmation…';
    pollDevice();
  } catch (error) {
    $('#device-state').textContent = `échec : ${error.message}`;
  }
}

function pollDevice() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    if (!state.deviceCode) return;
    try {
      const result = await api(`/auth/device/${encodeURIComponent(state.deviceCode)}`);
      if (result.status === 'connected') {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        state.deviceCode = null;
        $('#device-state').textContent = `connecté : ${result.gamertag}`;
        refreshStatus();
        loadRealms();
      } else if (result.status === 'failed') {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        $('#device-state').textContent = `refusé : ${result.message || 'réessayez'}`;
      } else {
        $('#device-state').textContent = 'toujours en attente…';
      }
    } catch (error) {
      $('#device-state').textContent = `erreur : ${error.message}`;
    }
  }, 5000);
}

// --------------------------------------------------------------------------
// Realms
// --------------------------------------------------------------------------

async function loadRealms() {
  const list = $('#realm-list');
  list.innerHTML = '<li class="meta">Chargement…</li>';
  try {
    const data = await api('/realms');
    const realms = data.realms || [];
    list.innerHTML = '';
    if (!realms.length) {
      list.innerHTML = '<li class="meta">Aucun Realm sur ce compte.</li>';
      return;
    }
    realms.forEach((realm) => {
      const item = document.createElement('li');
      const label = document.createElement('div');
      label.innerHTML = `<strong></strong><div class="meta"></div>`;
      label.querySelector('strong').textContent = realm.name;
      label.querySelector('.meta').textContent =
        `${realm.players}/${realm.max_players} joueurs · ${realm.state}${realm.joinable ? '' : ' · fermé'}`;
      const button = document.createElement('button');
      button.className = 'btn';
      button.textContent = 'Jouer';
      button.disabled = !realm.joinable;
      button.addEventListener('click', () => joinRealm(realm));
      item.append(label, button);
      list.appendChild(item);
    });
  } catch (error) {
    list.innerHTML = `<li class="meta">${error.message}</li>`;
  }
}

async function joinRealm(realm) {
  try {
    await api('/bot/start', { method: 'POST', body: JSON.stringify({ realm_id: realm.id }) });
    appendLog({ level: 'info', message: `Connexion demandée au Realm ${realm.name}` });
    refreshStatus();
  } catch (error) {
    appendLog({ level: 'error', message: `Realm ${realm.name} : ${error.message}` });
  }
}

async function startJava() {
  const host = $('#java-host').value.trim();
  const port = Number($('#java-port').value) || 25565;
  try {
    await api('/bot/start', { method: 'POST', body: JSON.stringify({ host, port }) });
    refreshStatus();
  } catch (error) {
    appendLog({ level: 'error', message: `Java ${host}:${port} : ${error.message}` });
  }
}

// --------------------------------------------------------------------------
// Chat et actions
// --------------------------------------------------------------------------

async function sendMessage() {
  const input = $('#message');
  const text = input.value.trim();
  if (!text) return;
  const answer = $('#answer');
  answer.classList.remove('hidden');
  answer.textContent = '…';
  try {
    const data = await api('/instructions', { method: 'POST', body: JSON.stringify({ text }) });
    answer.innerHTML = '';
    const p = document.createElement('p');
    p.textContent = data.text || '';
    const source = document.createElement('span');
    source.className = 'source';
    source.textContent = `source : ${data.source}`;
    answer.append(p, source);
    input.value = '';
  } catch (error) {
    answer.textContent = `échec : ${error.message}`;
  }
}

async function runAction(action, dataset) {
  const payload = { action };
  if (dataset.seconds) payload.seconds = Number(dataset.seconds);
  try {
    const result = await api('/bot/action', { method: 'POST', body: JSON.stringify(payload) });
    appendLog({ level: 'instruction', message: `action ${action} ${result.accepted ? 'acceptée' : 'refusée'}` });
  } catch (error) {
    appendLog({ level: 'error', message: `action ${action} : ${error.message}` });
  }
}

// --------------------------------------------------------------------------
// Câblage
// --------------------------------------------------------------------------

function wire() {
  $('#connect-server').addEventListener('click', () => setServer($('#server-url').value || storedServer()));
  $('#refresh').addEventListener('click', refreshStatus);
  $('#stop-bot').addEventListener('click', async () => {
    try {
      await api('/bot/stop', { method: 'POST', body: '{}' });
      refreshStatus();
    } catch (error) {
      appendLog({ level: 'error', message: error.message });
    }
  });
  $('#start-auth').addEventListener('click', startAuth);
  $('#logout').addEventListener('click', async () => {
    try {
      await api('/auth/logout', { method: 'POST', body: '{}' });
      $('#account').textContent = 'non connecté';
      $('#realm-list').innerHTML = '';
      refreshStatus();
    } catch (error) {
      appendLog({ level: 'error', message: error.message });
    }
  });
  $('#load-realms').addEventListener('click', loadRealms);
  $('#start-java').addEventListener('click', startJava);
  $('#send').addEventListener('click', sendMessage);
  $('#message').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') sendMessage();
  });
  $('#clear-logs').addEventListener('click', () => { $('#logs').innerHTML = ''; });
  document.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', () => runAction(button.dataset.action, button.dataset));
  });
}

async function boot() {
  wire();
  setServer(storedServer());
  await loadHistory();
  refreshStatus();
  setInterval(refreshStatus, 15000);
}

boot();
