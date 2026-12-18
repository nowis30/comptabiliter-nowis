// Export comptable en lecture seule pour « Comptabilité Nowis » (serveur local).
// Authentification par clé propre (empreinte SHA-256 dans compta_sync_clients), aucune écriture dans le CRM.
// ?documents=1 : liste des pièces jointes des factures fournisseurs ; ?document=<uuid> : le fichier lui-même.
// Déploiement : verify_jwt = false (la fonction fait sa propre vérification de clé).
const secrets = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}');
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || secrets.default;
const url = Deno.env.get('SUPABASE_URL');
if (!url || typeof key !== 'string' || !key) throw new Error('Configuration serveur manquante');

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const reply = (value: unknown, status = 200) => Response.json(value, { status, headers });
const TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function rpc(nom: string, body: unknown) {
  return await fetch(`${url}/rest/v1/rpc/${nom}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
async function echec(response: Response) {
  const detail = await response.text();
  if (detail.includes('COMPTA_AUTH')) return reply({ error: 'AUTH' }, 401);
  if (detail.includes('COMPTA_DOC')) return reply({ error: 'NOT_FOUND' }, 404);
  return reply({ error: 'UNAVAILABLE' }, 503);
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method !== 'GET') return reply({ error: 'METHOD' }, 405);
  const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{40,200})$/)?.[1];
  if (!token) return reply({ error: 'AUTH' }, 401);
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    const hash = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('');
    const q = new URL(request.url).searchParams;
    const doc = q.get('document');
    if (doc !== null) {
      if (!UUID.test(doc)) return reply({ error: 'NOT_FOUND' }, 404);
      const r = await rpc('compta_sync_documents', { p_token_sha256: hash, p_document_id: doc });
      if (!r.ok) return await echec(r);
      const d = await r.json();
      if (!TYPES.includes(d.type)) return reply({ error: 'TYPE' }, 415);
      const f = await fetch(`${url}/storage/v1/object/property-documents/${String(d.chemin).split('/').map(encodeURIComponent).join('/')}`, {
        redirect: 'error', signal: AbortSignal.timeout(30000), headers: { apikey: key, Authorization: `Bearer ${key}` },
      });
      if (!f.ok) return reply({ error: 'UNAVAILABLE' }, 503);
      return new Response(f.body, { headers: { ...headers, 'Content-Type': d.type } });
    }
    if (q.get('documents') !== null) {
      const r = await rpc('compta_sync_documents', { p_token_sha256: hash });
      return r.ok ? reply(await r.json()) : await echec(r);
    }
    const response = await rpc('compta_sync_export', { p_token_sha256: hash });
    return response.ok ? reply(await response.json()) : await echec(response);
  } catch {
    return reply({ error: 'UNAVAILABLE' }, 503);
  }
});
