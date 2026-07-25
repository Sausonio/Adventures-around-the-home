const AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
const TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const USER_INFO_URL = "https://open.tiktokapis.com/v2/user/info/?fields=open_id,avatar_url,display_name";
const UPLOAD_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/";
const STATUS_URL = "https://open.tiktokapis.com/v2/post/publish/status/fetch/";
const SCOPES = "user.info.basic,video.upload";
const DEFAULT_APP_URL = "https://sausonio.github.io/Adventures-around-the-home/";
const SESSION_TTL = 60 * 60;
const UPLOAD_TTL = 60 * 60;
const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024;
const SMALL_UPLOAD_LIMIT = 64 * 1024 * 1024;
const MULTIPART_CHUNK_SIZE = 32 * 1024 * 1024;
const ALLOWED_VIDEO_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const appUrl = new URL(env.APP_URL || DEFAULT_APP_URL);
    const cors = corsHeaders(request, appUrl.origin);

    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      if (
        request.method === "GET" &&
        url.pathname === "/tiktokKJeaeUn4OLGRCYEpx7suZpWIXcFHuaEc.txt"
      ) {
        return new Response(
          "tiktok-developers-site-verification=KJeaeUn4OLGRCYEpx7suZpWIXcFHuaEc",
          { status: 200, headers: { "Content-Type": "text/plain" } },
        );
      }
      if (request.method === "GET" && url.pathname === "/auth/tiktok/start") {
        return startAuthorization(env);
      }
      if (request.method === "GET" && url.pathname === "/auth/tiktok/callback") {
        return handleCallback(request, env, appUrl);
      }
      if (request.method === "GET" && url.pathname === "/api/session") {
        return getSession(request, env, cors);
      }
      if (request.method === "DELETE" && url.pathname === "/api/session") {
        return endSession(request, env, cors);
      }
      if (request.method === "POST" && url.pathname === "/api/upload/init") {
        return initializeUpload(request, env, cors);
      }
      if (request.method === "PUT" && url.pathname.startsWith("/api/upload/chunk/")) {
        return uploadChunk(request, env, cors, url.pathname.slice("/api/upload/chunk/".length));
      }
      if (request.method === "GET" && url.pathname === "/api/upload/status") {
        return getUploadStatus(request, env, cors, url.searchParams.get("id") || "");
      }
      if (request.method === "GET" && url.pathname === "/health") {
        return new Response("ok", { status: 200 });
      }
      if (url.pathname.startsWith("/api/")) {
        return json({ error: "not_found" }, 404, cors);
      }
      if (request.method !== "GET") {
        return page("Method not allowed", false, 405);
      }
      return page("Adventures Around the Home authentication service", true, 200);
    } catch (error) {
      console.error("Worker request failed", error instanceof Error ? error.message : "unknown");
      if (url.pathname.startsWith("/api/")) {
        return json({ error: "service_error", message: "The request could not be completed." }, 500, cors);
      }
      return page("TikTok authorization could not be completed. Please try again.", false, 500);
    }
  },
};

async function startAuthorization(env) {
  assertConfiguration(env);
  const state = randomBase64Url(32);
  const stateKey = await sha256Hex(state);
  await env.OAUTH_STATE.put(`oauth:${stateKey}`, "pending", { expirationTtl: 600 });
  const authorizationUrl = new URL(AUTHORIZE_URL);
  authorizationUrl.searchParams.set("client_key", env.TIKTOK_CLIENT_KEY);
  authorizationUrl.searchParams.set("response_type", "code");
  authorizationUrl.searchParams.set("scope", SCOPES);
  authorizationUrl.searchParams.set("redirect_uri", env.TIKTOK_REDIRECT_URI);
  authorizationUrl.searchParams.set("state", state);
  const headers = new Headers({ Location: authorizationUrl.toString() });
  headers.append("Set-Cookie", cookie("tiktok_oauth_state", state, 600));
  return new Response(null, { status: 302, headers });
}

async function handleCallback(request, env, appUrl) {
  try {
    assertConfiguration(env);
    const url = new URL(request.url);
    if (url.searchParams.get("error")) {
      return page("TikTok authorization was not completed.", false, 400, clearStateCookie());
    }
    const code = url.searchParams.get("code") || "";
    const returnedState = url.searchParams.get("state") || "";
    const cookieState = readCookie(request.headers.get("Cookie"), "tiktok_oauth_state") || "";
    if (!code || !returnedState || !cookieState || !constantTimeEqual(returnedState, cookieState)) {
      return page("Authorization validation failed. Please try again.", false, 400, clearStateCookie());
    }
    const stateKey = await sha256Hex(returnedState);
    const pendingKey = `oauth:${stateKey}`;
    const pending = await env.OAUTH_STATE.get(pendingKey);
    await env.OAUTH_STATE.delete(pendingKey);
    if (pending !== "pending") {
      return page("This authorization request is invalid or expired.", false, 400, clearStateCookie());
    }

    const body = new URLSearchParams({
      client_key: env.TIKTOK_CLIENT_KEY,
      client_secret: env.TIKTOK_CLIENT_SECRET,
      code,
      grant_type: "authorization_code",
      redirect_uri: env.TIKTOK_REDIRECT_URI,
    });
    const tokenResponse = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Cache-Control": "no-store",
      },
      body,
    });
    const tokenPayload = await tokenResponse.json();
    if (
      !tokenResponse.ok ||
      typeof tokenPayload.open_id !== "string" ||
      typeof tokenPayload.access_token !== "string"
    ) {
      return page("TikTok authorization could not be completed. Please try again.", false, 502, clearStateCookie());
    }

    const storedToken = { ...tokenPayload, stored_at: Date.now() };
    const encrypted = await encryptJson(storedToken, env.TOKEN_ENCRYPTION_KEY);
    await env.TOKEN_STORE.put(`tiktok:${tokenPayload.open_id}`, encrypted);

    const sessionToken = randomBase64Url(32);
    const sessionKey = await sessionStorageKey(sessionToken);
    await env.OAUTH_STATE.put(
      sessionKey,
      JSON.stringify({ openId: tokenPayload.open_id }),
      { expirationTtl: SESSION_TTL },
    );
    const destination = new URL(appUrl.toString());
    destination.hash = `tiktok_session=${encodeURIComponent(sessionToken)}`;
    const headers = new Headers({ Location: destination.toString() });
    headers.append("Set-Cookie", clearStateCookie());
    return new Response(null, { status: 302, headers });
  } catch {
    return page(
      "TikTok authorization could not be completed. Please try again.",
      false,
      500,
      clearStateCookie(),
    );
  }
}

async function getSession(request, env, cors) {
  const session = await requireSession(request, env);
  if (!session) return json({ authenticated: false }, 401, cors);
  const token = await getStoredToken(session.openId, env);
  if (!token) return json({ authenticated: false }, 401, cors);
  const response = await fetch(USER_INFO_URL, {
    headers: { Authorization: `Bearer ${token.access_token}` },
  });
  const payload = await response.json();
  if (!response.ok || payload?.error?.code !== "ok" || !payload?.data?.user) {
    return tikTokError(payload, response.status, cors);
  }
  return json(
    {
      authenticated: true,
      profile: {
        openId: payload.data.user.open_id,
        displayName: payload.data.user.display_name,
        avatarUrl: payload.data.user.avatar_url,
      },
    },
    200,
    cors,
  );
}

async function endSession(request, env, cors) {
  const bearer = readBearer(request);
  if (bearer) await env.OAUTH_STATE.delete(await sessionStorageKey(bearer));
  return json({ authenticated: false }, 200, cors);
}

async function initializeUpload(request, env, cors) {
  const session = await requireSession(request, env);
  if (!session) return json({ error: "unauthorized" }, 401, cors);
  const input = await request.json();
  const videoSize = Number(input?.videoSize);
  const contentType = String(input?.contentType || "").toLowerCase();
  if (!Number.isSafeInteger(videoSize) || videoSize < 1 || videoSize > MAX_VIDEO_BYTES) {
    return json({ error: "invalid_video_size" }, 400, cors);
  }
  if (!ALLOWED_VIDEO_TYPES.has(contentType)) {
    return json({ error: "unsupported_video_type" }, 400, cors);
  }

  const { chunkSize, totalChunkCount } = calculateChunks(videoSize);
  const token = await getStoredToken(session.openId, env);
  if (!token) return json({ error: "unauthorized" }, 401, cors);
  const response = await fetch(UPLOAD_INIT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token.access_token}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify({
      source_info: {
        source: "FILE_UPLOAD",
        video_size: videoSize,
        chunk_size: chunkSize,
        total_chunk_count: totalChunkCount,
      },
    }),
  });
  const payload = await response.json();
  if (
    !response.ok ||
    payload?.error?.code !== "ok" ||
    typeof payload?.data?.publish_id !== "string" ||
    typeof payload?.data?.upload_url !== "string"
  ) {
    return tikTokError(payload, response.status, cors);
  }

  const taskId = randomBase64Url(24);
  const task = {
    openId: session.openId,
    publishId: payload.data.publish_id,
    uploadUrl: payload.data.upload_url,
    videoSize,
    contentType,
    chunkSize,
    totalChunkCount,
    uploadedBytes: 0,
    nextChunk: 0,
  };
  await env.OAUTH_STATE.put(
    `upload:${await sha256Hex(taskId)}`,
    await encryptJson(task, env.TOKEN_ENCRYPTION_KEY),
    { expirationTtl: UPLOAD_TTL },
  );
  return json({ uploadId: taskId, chunkSize, totalChunkCount }, 200, cors);
}

async function uploadChunk(request, env, cors, taskId) {
  const session = await requireSession(request, env);
  if (!session) return json({ error: "unauthorized" }, 401, cors);
  if (!taskId) return json({ error: "invalid_upload" }, 400, cors);
  const key = `upload:${await sha256Hex(taskId)}`;
  const encryptedTask = await env.OAUTH_STATE.get(key);
  if (!encryptedTask) return json({ error: "upload_expired" }, 404, cors);
  const task = await decryptJson(encryptedTask, env.TOKEN_ENCRYPTION_KEY);
  if (task.openId !== session.openId) return json({ error: "forbidden" }, 403, cors);

  const range = parseContentRange(request.headers.get("Content-Range"));
  if (!range || range.total !== task.videoSize || range.start !== task.uploadedBytes) {
    return json({ error: "invalid_content_range" }, 416, cors);
  }
  const expectedEnd =
    task.nextChunk === task.totalChunkCount - 1
      ? task.videoSize - 1
      : task.uploadedBytes + task.chunkSize - 1;
  if (range.end !== expectedEnd) {
    return json({ error: "invalid_chunk_size" }, 400, cors);
  }
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength !== range.end - range.start + 1) {
    return json({ error: "invalid_chunk_body" }, 400, cors);
  }

  const response = await fetch(task.uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": task.contentType,
      "Content-Length": String(bytes.byteLength),
      "Content-Range": `bytes ${range.start}-${range.end}/${range.total}`,
    },
    body: bytes,
  });
  if (response.status !== 201 && response.status !== 206) {
    return json({ error: "upload_transfer_failed", status: response.status }, 502, cors);
  }

  task.uploadedBytes = range.end + 1;
  task.nextChunk += 1;
  await env.OAUTH_STATE.put(
    key,
    await encryptJson(task, env.TOKEN_ENCRYPTION_KEY),
    { expirationTtl: UPLOAD_TTL },
  );
  return json(
    {
      uploadedBytes: task.uploadedBytes,
      complete: task.uploadedBytes === task.videoSize,
    },
    200,
    cors,
  );
}

async function getUploadStatus(request, env, cors, taskId) {
  const session = await requireSession(request, env);
  if (!session) return json({ error: "unauthorized" }, 401, cors);
  if (!taskId) return json({ error: "invalid_upload" }, 400, cors);
  const encryptedTask = await env.OAUTH_STATE.get(`upload:${await sha256Hex(taskId)}`);
  if (!encryptedTask) return json({ error: "upload_expired" }, 404, cors);
  const task = await decryptJson(encryptedTask, env.TOKEN_ENCRYPTION_KEY);
  if (task.openId !== session.openId) return json({ error: "forbidden" }, 403, cors);
  const token = await getStoredToken(session.openId, env);
  if (!token) return json({ error: "unauthorized" }, 401, cors);
  const response = await fetch(STATUS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token.access_token}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify({ publish_id: task.publishId }),
  });
  const payload = await response.json();
  if (!response.ok || payload?.error?.code !== "ok") {
    return tikTokError(payload, response.status, cors);
  }
  return json(
    {
      status: payload?.data?.status || "PROCESSING_UPLOAD",
      failReason: payload?.data?.fail_reason || null,
      uploadedBytes: payload?.data?.uploaded_bytes ?? task.uploadedBytes,
    },
    200,
    cors,
  );
}

function calculateChunks(videoSize) {
  if (videoSize <= SMALL_UPLOAD_LIMIT) {
    return { chunkSize: videoSize, totalChunkCount: 1 };
  }
  const totalChunkCount = Math.floor(videoSize / MULTIPART_CHUNK_SIZE);
  if (totalChunkCount < 2 || totalChunkCount > 1000) {
    throw new Error("Video cannot be represented using TikTok chunk limits");
  }
  return { chunkSize: MULTIPART_CHUNK_SIZE, totalChunkCount };
}

async function requireSession(request, env) {
  const bearer = readBearer(request);
  if (!bearer) return null;
  const value = await env.OAUTH_STATE.get(await sessionStorageKey(bearer));
  if (!value) return null;
  try {
    const session = JSON.parse(value);
    return typeof session.openId === "string" ? session : null;
  } catch {
    return null;
  }
}

async function getStoredToken(openId, env) {
  const encrypted = await env.TOKEN_STORE.get(`tiktok:${openId}`);
  if (!encrypted) return null;
  return decryptJson(encrypted, env.TOKEN_ENCRYPTION_KEY);
}

function readBearer(request) {
  const authorization = request.headers.get("Authorization") || "";
  return authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
}

function parseContentRange(value) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value || "");
  if (!match) return null;
  const [, start, end, total] = match.map(Number);
  if (![start, end, total].every(Number.isSafeInteger) || start < 0 || end < start || total <= end) {
    return null;
  }
  return { start, end, total };
}

function corsHeaders(request, allowedOrigin) {
  const origin = request.headers.get("Origin");
  const headers = new Headers({
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Content-Range",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  });
  if (origin === allowedOrigin) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

function json(value, status, extraHeaders) {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(value), { status, headers });
}

function tikTokError(payload, upstreamStatus, cors) {
  const code = typeof payload?.error?.code === "string" ? payload.error.code : "tiktok_request_failed";
  const status = upstreamStatus === 401 || upstreamStatus === 403 || upstreamStatus === 429
    ? upstreamStatus
    : 502;
  return json({ error: code, message: "TikTok could not complete the request." }, status, cors);
}

function assertConfiguration(env) {
  if (
    !env.TIKTOK_CLIENT_KEY ||
    !env.TIKTOK_CLIENT_SECRET ||
    !env.TIKTOK_REDIRECT_URI ||
    !env.TOKEN_ENCRYPTION_KEY
  ) {
    throw new Error("OAuth service is not configured");
  }
}

function page(message, success, status, setCookie) {
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  if (setCookie) headers.set("Set-Cookie", setCookie);
  const title = success ? "Authorization complete" : "Authorization failed";
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{font:18px system-ui;max-width:42rem;margin:10vh auto;padding:2rem;color:#26352b}main{border:1px solid #ccd8cf;border-radius:12px;padding:2rem;background:#f8faf8}</style><main><h1>${title}</h1><p>${message}</p></main></html>`,
    { status, headers },
  );
}

function cookie(name, value, maxAge) {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/auth/tiktok/; HttpOnly; Secure; SameSite=Lax`;
}
function clearStateCookie() {
  return cookie("tiktok_oauth_state", "", 0);
}
function readCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}
function randomBase64Url(byteLength) {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
async function sha256Hex(value) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function sessionStorageKey(sessionToken) {
  return `session:${await sha256Hex(sessionToken)}`;
}
function constantTimeEqual(a, b) {
  const aa = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (aa.length !== bb.length) return false;
  let result = 0;
  for (let i = 0; i < aa.length; i++) result |= aa[i] ^ bb[i];
  return result === 0;
}
async function importEncryptionKey(base64Key, usages) {
  const rawKey = Uint8Array.from(atob(base64Key), (c) => c.charCodeAt(0));
  if (rawKey.byteLength !== 32) {
    throw new Error("TOKEN_ENCRYPTION_KEY must decode to 32 bytes");
  }
  return crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, usages);
}
async function encryptJson(value, base64Key) {
  const key = await importEncryptionKey(base64Key, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  return JSON.stringify({
    v: 1,
    iv: btoa(String.fromCharCode(...iv)),
    data: btoa(String.fromCharCode(...new Uint8Array(ciphertext))),
  });
}
async function decryptJson(value, base64Key) {
  const envelope = JSON.parse(value);
  if (envelope?.v !== 1 || typeof envelope.iv !== "string" || typeof envelope.data !== "string") {
    throw new Error("Invalid encrypted value");
  }
  const key = await importEncryptionKey(base64Key, ["decrypt"]);
  const iv = Uint8Array.from(atob(envelope.iv), (c) => c.charCodeAt(0));
  const ciphertext = Uint8Array.from(atob(envelope.data), (c) => c.charCodeAt(0));
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return JSON.parse(new TextDecoder().decode(plaintext));
}
