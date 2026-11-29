/**
 * maintain-rooms — closes abandoned rooms and finalises their sessions.
 *
 * Schedule it (Supabase Dashboard → Edge Functions → Schedules, or pg_cron):
 *   every 30 minutes → POST /functions/v1/maintain-rooms
 *
 * Deploy:  supabase functions deploy maintain-rooms
 * Secret:  supabase secrets set MAINTAIN_ROOMS_SECRET=<long random string>
 *
 * Callers must send either `x-mdlabs-cron-secret: <MAINTAIN_ROOMS_SECRET>` or
 * `Authorization: Bearer <service-role key>`, otherwise the request is rejected.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { corsHeaders, json } from '../_shared/cors.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const cronSecret = Deno.env.get('MAINTAIN_ROOMS_SECRET') || '';
  if (!url || !serviceKey) {
    return json({ error: 'Function is missing Supabase environment variables.' }, 500);
  }

  const bearer = req.headers.get('authorization') || '';
  const provided = req.headers.get('x-mdlabs-cron-secret') || '';
  const authorised =
    (cronSecret !== '' && provided === cronSecret) ||
    bearer === `Bearer ${serviceKey}`;
  if (!authorised) {
    return json({ error: 'Unauthorized.' }, 401);
  }

  let maxAge = 180;
  try {
    const body = req.method === 'POST' ? await req.json() : {};
    if (Number.isFinite(Number(body?.max_age_minutes))) {
      maxAge = Number(body.max_age_minutes);
    }
  } catch {
    /* empty body is fine */
  }

  const admin = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data, error } = await admin.rpc('maintain_rooms', {
    p_max_age_minutes: maxAge,
  });
  if (error) {
    return json({ error: error.message }, 500);
  }

  return json({ ok: true, ...(data || {}) });
});
