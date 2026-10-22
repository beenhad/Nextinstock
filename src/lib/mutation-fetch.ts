/** A transport retry reuses this key; a new user action receives a new key. */
export async function mutationFetch(url: string, init: RequestInit) {
  const headers = new Headers(init.headers);
  headers.set("Idempotency-Key", crypto.randomUUID());
  try { return await fetch(url, { ...init, headers }); }
  catch { return fetch(url, { ...init, headers }); }
}
