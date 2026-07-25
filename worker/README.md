# Cloudflare Worker draft

This directory mirrors the proposed Worker code for review. It is not deployed by
the GitHub Pages site or by this branch.

## Required bindings and variables

- KV binding: `OAUTH_STATE`
- KV binding: `TOKEN_STORE`
- Secret: `TIKTOK_CLIENT_KEY`
- Secret: `TIKTOK_CLIENT_SECRET`
- Secret: `TIKTOK_REDIRECT_URI`
- Secret: `TOKEN_ENCRYPTION_KEY`
- Plain-text variable: `APP_URL` (recommended value:
  `https://sausonio.github.io/Adventures-around-the-home/`)

Secret values do not belong in this repository.

## Added routes

- `GET /auth/tiktok/start`
- `GET /auth/tiktok/callback`
- `GET /api/session`
- `DELETE /api/session`
- `POST /api/upload/init`
- `PUT /api/upload/chunk/:uploadId`
- `GET /api/upload/status?id=:uploadId`
- `GET /health`

The upload path uses TikTok's inbox/draft endpoint. It does not implement Direct
Post.
