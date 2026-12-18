const memoryFallback = new Map();
let lastStorageError = null;
let persistentStorageAvailable = true;
let warningEmitted = false;

function recordStorageError(error) {
  persistentStorageAvailable = false;
  lastStorageError = error instanceof Error ? error : new Error(String(error));
  if (!warningEmitted) {
    warningEmitted = true;
    try {
      console.warn('[storage] persistent storage is unavailable; using in-memory fallback', lastStorageError);
    } catch (_) {}
  }
}

function persistentStorage() {
  if (typeof window === 'undefined') {
    recordStorageError(new Error('window is undefined'));
    return null;
  }
  try {
    const storage = window.localStorage;
    if (!storage) {
      recordStorageError(new Error('localStorage is unavailable'));
      return null;
    }
    return storage;
  } catch (error) {
    recordStorageError(error);
    return null;
  }
}

export function getStorageItem(key) {
  if (memoryFallback.has(key)) return memoryFallback.get(key);
  const storage = persistentStorage();
  if (storage) {
    try {
      const value = storage.getItem(key);
      return value;
    } catch (error) {
      recordStorageError(error);
    }
  }
  return null;
}

export function setStorageItem(key, value) {
  const serialized = String(value);
  const storage = persistentStorage();
  if (storage) {
    try {
      storage.setItem(key, serialized);
      memoryFallback.delete(key);
      return true;
    } catch (error) {
      recordStorageError(error);
    }
  }
  memoryFallback.set(key, serialized);
  return false;
}

export function removeStorageItem(key) {
  const storage = persistentStorage();
  memoryFallback.delete(key);
  if (!storage) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch (error) {
    recordStorageError(error);
    return false;
  }
}

export function isPersistentStorageAvailable() {
  return persistentStorageAvailable;
}

export function getLastStorageError() {
  return lastStorageError;
}
