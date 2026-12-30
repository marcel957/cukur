export async function api(path, { method = 'GET', body, signal } = {}) {
  const response = await fetch(`/api${path}`, { method, credentials: 'same-origin', signal,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  let data;
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) {
    const error = new Error(data.error || 'Permintaan gagal. Coba lagi sebentar.');
    error.status = response.status; error.fields = data.fields; throw error;
  }
  return data;
}
