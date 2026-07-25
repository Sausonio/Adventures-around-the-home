const WORKER_ORIGIN = 'https://adventures-around-the-home.salvatoreausonio.workers.dev';
const SESSION_KEY = 'tiktok_session';
const ALLOWED_TYPES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);

const toggle = document.querySelector('.nav-toggle');
const nav = document.querySelector('.site-nav');
if (toggle && nav) {
  toggle.addEventListener('click', () => {
    const open = nav.dataset.open !== 'true';
    nav.dataset.open = String(open);
    toggle.setAttribute('aria-expanded', String(open));
  });
  nav.addEventListener('click', () => {
    nav.dataset.open = 'false';
    toggle.setAttribute('aria-expanded', 'false');
  });
}

const workflow = document.querySelector('[data-tiktok-workflow]');
if (workflow) initializeTikTokWorkflow();

function initializeTikTokWorkflow() {
  const elements = {
    connect: document.querySelector('#connect-tiktok'),
    disconnect: document.querySelector('#disconnect-tiktok'),
    accountSummary: document.querySelector('#account-summary'),
    profile: document.querySelector('#profile'),
    avatar: document.querySelector('#profile-avatar'),
    name: document.querySelector('#profile-name'),
    file: document.querySelector('#video-file'),
    fileSummary: document.querySelector('#file-summary'),
    approval: document.querySelector('#upload-approval'),
    upload: document.querySelector('#upload-video'),
    progressWrap: document.querySelector('#progress-wrap'),
    progress: document.querySelector('#upload-progress'),
    progressLabel: document.querySelector('#progress-label'),
    status: document.querySelector('#upload-status'),
  };

  captureOAuthSession();
  elements.connect.addEventListener('click', () => {
    window.location.assign(`${WORKER_ORIGIN}/auth/tiktok/start`);
  });
  elements.disconnect.addEventListener('click', () => disconnect(elements));
  elements.file.addEventListener('change', () => updateFileSelection(elements));
  elements.approval.addEventListener('change', () => updateUploadButton(elements));
  elements.upload.addEventListener('click', () => uploadDraft(elements));
  restoreSession(elements);
}

function captureOAuthSession() {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const session = hash.get('tiktok_session');
  if (!session) return;
  sessionStorage.setItem(SESSION_KEY, session);
  history.replaceState(null, '', `${window.location.pathname}${window.location.search}#tiktok-draft`);
}

async function restoreSession(elements) {
  const session = sessionStorage.getItem(SESSION_KEY);
  if (!session) return setSignedOut(elements);
  setStatus(elements, 'Checking your TikTok authorization…');
  try {
    const response = await api('/api/session');
    if (!response.ok) throw new Error('Your TikTok authorization expired. Please reconnect.');
    const payload = await response.json();
    setSignedIn(elements, payload.profile);
    setStatus(elements, '');
  } catch (error) {
    sessionStorage.removeItem(SESSION_KEY);
    setSignedOut(elements);
    setStatus(elements, error.message, true);
  }
}

function setSignedIn(elements, profile) {
  elements.accountSummary.textContent = 'Connected to TikTok. Confirm this is the intended account before uploading.';
  elements.name.textContent = profile?.displayName || 'TikTok creator';
  if (profile?.avatarUrl) {
    elements.avatar.src = profile.avatarUrl;
    elements.avatar.alt = '';
    elements.avatar.hidden = false;
  } else {
    elements.avatar.hidden = true;
  }
  elements.profile.hidden = false;
  elements.connect.hidden = true;
  elements.disconnect.hidden = false;
  elements.file.disabled = false;
  elements.approval.disabled = !elements.file.files.length;
  updateUploadButton(elements);
}

function setSignedOut(elements) {
  elements.accountSummary.textContent = 'TikTok authorization is required before upload.';
  elements.profile.hidden = true;
  elements.connect.hidden = false;
  elements.disconnect.hidden = true;
  elements.file.disabled = true;
  elements.approval.disabled = true;
  elements.upload.disabled = true;
}

async function disconnect(elements) {
  elements.disconnect.disabled = true;
  try {
    await api('/api/session', { method: 'DELETE' });
  } finally {
    sessionStorage.removeItem(SESSION_KEY);
    elements.disconnect.disabled = false;
    setSignedOut(elements);
    setStatus(elements, 'Disconnected from TikTok.');
  }
}

function updateFileSelection(elements) {
  const file = elements.file.files[0];
  elements.approval.checked = false;
  if (!file) {
    elements.fileSummary.hidden = true;
    elements.approval.disabled = true;
    return updateUploadButton(elements);
  }
  if (!ALLOWED_TYPES.has(file.type)) {
    elements.file.value = '';
    elements.fileSummary.hidden = true;
    elements.approval.disabled = true;
    setStatus(elements, 'Choose an MP4, MOV, or WebM video.', true);
    return updateUploadButton(elements);
  }
  elements.fileSummary.textContent = `${file.name} · ${formatBytes(file.size)}`;
  elements.fileSummary.hidden = false;
  elements.approval.disabled = false;
  setStatus(elements, '');
  updateUploadButton(elements);
}

function updateUploadButton(elements) {
  elements.upload.disabled =
    !sessionStorage.getItem(SESSION_KEY) ||
    !elements.file.files.length ||
    !elements.approval.checked;
}

async function uploadDraft(elements) {
  const file = elements.file.files[0];
  if (!file || !elements.approval.checked) return;
  setBusy(elements, true);
  try {
    setProgress(elements, 0, 'Initializing secure upload…');
    const initResponse = await api('/api/upload/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoSize: file.size, contentType: file.type }),
    });
    const init = await readApiResponse(initResponse);
    let start = 0;
    for (let index = 0; index < init.totalChunkCount; index += 1) {
      const endExclusive =
        index === init.totalChunkCount - 1 ? file.size : start + init.chunkSize;
      const chunk = file.slice(start, endExclusive, file.type);
      const chunkResponse = await api(`/api/upload/chunk/${encodeURIComponent(init.uploadId)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': file.type,
          'Content-Range': `bytes ${start}-${endExclusive - 1}/${file.size}`,
        },
        body: chunk,
      });
      await readApiResponse(chunkResponse);
      start = endExclusive;
      setProgress(
        elements,
        Math.round((start / file.size) * 100),
        `Uploaded ${formatBytes(start)} of ${formatBytes(file.size)}`,
      );
    }
    setProgress(elements, 100, 'Transfer complete. TikTok is processing the draft…');
    await pollStatus(elements, init.uploadId);
  } catch (error) {
    setStatus(elements, error.message || 'The upload could not be completed.', true);
  } finally {
    setBusy(elements, false);
  }
}

async function pollStatus(elements, uploadId) {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const response = await api(`/api/upload/status?id=${encodeURIComponent(uploadId)}`);
    const payload = await readApiResponse(response);
    if (payload.status === 'FAILED') {
      throw new Error(`TikTok could not process the draft${payload.failReason ? `: ${payload.failReason}` : '.'}`);
    }
    if (payload.status === 'SEND_TO_USER_INBOX' || payload.status === 'PUBLISH_COMPLETE') {
      setStatus(elements, 'Draft sent. Open TikTok and tap the inbox notification to review and finish the post.');
      return;
    }
    await delay(5000);
  }
  setStatus(elements, 'The video was transferred and is still processing. Check your TikTok inbox shortly.');
}

async function api(path, options = {}) {
  const session = sessionStorage.getItem(SESSION_KEY);
  const headers = new Headers(options.headers || {});
  if (session) headers.set('Authorization', `Bearer ${session}`);
  return fetch(`${WORKER_ORIGIN}${path}`, { ...options, headers });
}

async function readApiResponse(response) {
  const payload = await response.json().catch(() => ({}));
  if (response.ok) return payload;
  if (response.status === 401) {
    sessionStorage.removeItem(SESSION_KEY);
    throw new Error('Your TikTok authorization expired. Please reconnect.');
  }
  throw new Error(payload.message || humanizeError(payload.error));
}

function humanizeError(code) {
  const messages = {
    invalid_video_size: 'This video size is not supported.',
    unsupported_video_type: 'Choose an MP4, MOV, or WebM video.',
    spam_risk_too_many_pending_share: 'TikTok has reached the pending-draft limit for this account. Finish or remove a pending draft, then try again.',
    rate_limit_exceeded: 'TikTok is receiving too many requests. Wait a moment and try again.',
    upload_expired: 'This upload expired. Start the upload again.',
  };
  return messages[code] || 'The request could not be completed.';
}

function setBusy(elements, busy) {
  elements.file.disabled = busy;
  elements.approval.disabled = busy;
  elements.upload.disabled = busy;
  elements.connect.disabled = busy;
  elements.disconnect.disabled = busy;
}

function setProgress(elements, value, label) {
  elements.progressWrap.hidden = false;
  elements.progress.value = value;
  elements.progressLabel.textContent = label;
}

function setStatus(elements, message, isError = false) {
  elements.status.textContent = message;
  elements.status.dataset.error = String(isError);
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
