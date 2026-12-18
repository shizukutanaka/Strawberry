// public/js/auth.js — session/token storage.
// Tokens kept in localStorage (survives reload). The app's strict CSP
// (script-src 'self' only, no inline scripts) is the primary XSS mitigation
// for this trade-off; there is no server-set httpOnly cookie session for the
// bearer JWT used by the JSON API.
import { getStorageItem, setStorageItem, removeStorageItem } from './storage.js';

const TOKEN_KEY = 'strawberry.token';
const REFRESH_KEY = 'strawberry.refreshToken';
const USER_KEY = 'strawberry.user';

export function getToken() {
  return getStorageItem(TOKEN_KEY);
}

export function getRefreshToken() {
  return getStorageItem(REFRESH_KEY);
}

export function getUser() {
  const raw = getStorageItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function setSession(token, user, refreshToken) {
  const tokenPersisted = setStorageItem(TOKEN_KEY, token);
  // refreshToken は更新成功時にローテーションされ新しいものが返る。
  // 呼出し側が持っている場合のみ上書き（未供給なら既存値を保持）。
  const refreshPersisted = refreshToken ? setStorageItem(REFRESH_KEY, refreshToken) : true;
  const userPersisted = setStorageItem(USER_KEY, JSON.stringify(user));
  return tokenPersisted && refreshPersisted && userPersisted;
}

export function clearSession() {
  const tokenRemoved = removeStorageItem(TOKEN_KEY);
  const refreshRemoved = removeStorageItem(REFRESH_KEY);
  const userRemoved = removeStorageItem(USER_KEY);
  return tokenRemoved && refreshRemoved && userRemoved;
}

export function isAuthenticated() {
  return !!getToken();
}

export function isRole(role) {
  const user = getUser();
  return !!user && user.role === role;
}

// Shared login sequence: POST /users/login only returns {token, refreshToken}
// (no user object), so a follow-up GET /users/me is required to get
// {id, username, role, ...} for nav/role-gating. Both login.js and
// register.js (which auto-logs-in after registering) need this exact
// sequence — centralized here so it's fixed in one place if it changes.
export async function performLogin(email, password) {
  // Deferred import avoids a circular dependency (api.js doesn't import auth
  // functions that would need auth.js at module-eval time; only this function,
  // called at runtime, needs api.js).
  const { api } = await import('./api.js');
  const loginRes = await api.login(email, password);
  setSession(loginRes.token, null, loginRes.refreshToken);
  const user = await api.me();
  setSession(loginRes.token, user, loginRes.refreshToken);
  return user;
}
