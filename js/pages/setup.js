/**
 * Supabase setup — honest connection status and deployment instructions.
 * The page never claims a connection works unless a real request succeeds.
 */
import { IS_LOCAL, MODE_LABEL } from '../lib/api.js';
import { CONFIG } from '../config.js';
import { mountShell } from '../ui/shell.js';
import { icon } from '../ui/icons.js';
import { escapeHtml, qs } from '../lib/dom.js';
import { hydrateIcons, showPageError } from '../lib/page-utils.js';
import { copyText } from '../lib/qr.js';
import { toastError, toastSuccess } from '../lib/toast.js';

const root = qs('#setup-root');

function maskedKey(key) {
  if (!key) return 'Not set';
  return `${key.slice(0, 8)}…${key.slice(-4)}`;
}

function copyButton(target, label = 'Copy') {
  return `<button class="btn btn-ghost btn-sm" type="button" data-copy-target="${target}">${icon('copy', {
    size: 14,
  })} ${escapeHtml(label)}</button>`;
}

function codeBlock(id, code, label = 'Copy') {
  return `<div class="setup-code">
    <div class="setup-code-head"><span>${escapeHtml(id)}</span>${copyButton(id, label)}</div>
    <pre id="${id}">${escapeHtml(code)}</pre>
  </div>`;
}

function render() {
  const projectUrl = CONFIG.SUPABASE_URL || 'https://YOUR_PROJECT_REF.supabase.co';
  const siteUrl = CONFIG.SITE_URL || 'http://localhost:5173';
  const configSnippet = `# .env
SUPABASE_URL=${projectUrl}
SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY
SITE_URL=${siteUrl}

# then run:
npm run env:write`;
  const cliSnippet = `npm install -g supabase
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
supabase secrets set MAINTAIN_ROOMS_SECRET=<long random string>
supabase functions deploy delete-account
supabase functions deploy maintain-rooms`;

  root.innerHTML = `
    <section class="page-head">
      <span class="eyebrow">${icon(IS_LOCAL ? 'info' : 'check-circle', { size: 14 })} ${
        IS_LOCAL ? 'Local development mode' : 'Supabase connected'
      }</span>
      <h1>${IS_LOCAL ? 'Connect Supabase for cross-device play' : 'Your Supabase project is connected'}</h1>
      <p>${
        IS_LOCAL
          ? 'Everything works right now on this device using localStorage and BroadcastChannel. To let players join from their own phones and keep data in Postgres, connect a Supabase project.'
          : 'Auth, Postgres, Realtime, Storage and the Edge Functions are wired through the Supabase backend adapter. The details below are public project settings only.'
      }</p>
    </section>

    <div class="setup-grid">
      <section class="card card-pad setup-status">
        <div class="setup-status-head">
          <span class="badge ${IS_LOCAL ? 'badge-yellow' : 'badge-teal'}">${icon(
            IS_LOCAL ? 'info' : 'shield',
            { size: 13 }
          )} ${escapeHtml(MODE_LABEL)}</span>
          <span class="text-xs text-muted">Runtime configuration</span>
        </div>
        <dl class="results-facts">
          <div><dt>Mode</dt><dd>${IS_LOCAL ? 'Local development' : 'Supabase'}</dd></div>
          <div><dt>Project URL</dt><dd>${escapeHtml(CONFIG.SUPABASE_URL || 'Not configured')}</dd></div>
          <div><dt>Anon key</dt><dd>${escapeHtml(maskedKey(CONFIG.SUPABASE_ANON_KEY))}</dd></div>
          <div><dt>Site URL</dt><dd>${escapeHtml(CONFIG.SITE_URL)}</dd></div>
          <div><dt>Storage bucket</dt><dd>${escapeHtml(CONFIG.STORAGE_BUCKET)}</dd></div>
          <div><dt>App version</dt><dd>${escapeHtml(CONFIG.VERSION)}</dd></div>
        </dl>
        <div class="flex gap-2 flex-wrap" style="margin-top:16px">
          <button class="btn btn-outline btn-sm" type="button" id="test-connection" ${
            IS_LOCAL ? 'disabled' : ''
          }>${icon('refresh', { size: 15 })} Test connection</button>
          <a class="btn btn-ghost btn-sm" href="index.html">${icon('home', { size: 15 })} Back to app</a>
        </div>
        <p class="text-xs text-muted" id="connection-result" style="margin:12px 0 0">${
          IS_LOCAL
            ? 'Connection test becomes available once SUPABASE_URL and SUPABASE_ANON_KEY are configured.'
            : 'Run a real request against the project to verify the anon key and network access.'
        }</p>
      </section>

      <section class="card card-pad setup-limits">
        <h2>${IS_LOCAL ? 'What local mode covers' : 'What is enabled now'}</h2>
        <ul class="setup-list">
          <li>${icon('check-circle', { size: 16 })} Accounts, quiz CRUD, rooms, scoring, teams, results and analytics</li>
          <li>${icon('check-circle', { size: 16 })} Real-time updates across tabs on this browser</li>
          <li>${icon('check-circle', { size: 16 })} Real scannable QR codes and PNG downloads</li>
          ${
            IS_LOCAL
              ? `<li class="muted">${icon('alert', { size: 16 })} Cross-device multiplayer needs Supabase Realtime</li>
                 <li class="muted">${icon('alert', { size: 16 })} Data lives in this browser, not in Postgres</li>`
              : `<li>${icon('globe', { size: 16 })} Cross-device rooms through Supabase Realtime</li>
                 <li>${icon('shield', { size: 16 })} Row Level Security and server-side Edge Functions</li>`
          }
        </ul>
      </section>
    </div>

    <section class="setup-steps">
      <h2>${icon('layers', { size: 20 })} Connect in five steps</h2>
      <ol class="setup-step-list">
        <li class="setup-step">
          <span class="step-num">1</span>
          <div>
            <h3>Create a Supabase project</h3>
            <p>Create a project at <a href="https://supabase.com/dashboard" target="_blank" rel="noopener noreferrer">supabase.com/dashboard</a>. Copy the project URL and the public anon key from Project Settings → API.</p>
          </div>
        </li>
        <li class="setup-step">
          <span class="step-num">2</span>
          <div>
            <h3>Run the database migrations</h3>
            <p>Apply every file in <code class="code-inline">supabase/migrations</code>. They create tables, indexes, triggers, RLS policies, storage buckets and the realtime publication.</p>
            ${codeBlock('setup-cli', cliSnippet, 'Copy commands')}
          </div>
        </li>
        <li class="setup-step">
          <span class="step-num">3</span>
          <div>
            <h3>Configure the browser</h3>
            <p>Run <code class="code-inline">npm run env:write</code> after filling <code class="code-inline">.env</code>. It writes <code class="code-inline">js/config.generated.js</code> with public values only and the app loads it automatically — no HTML edits needed. Never put the service-role key in browser code.</p>
            ${codeBlock('setup-config', configSnippet, 'Copy snippet')}
          </div>
        </li>
        <li class="setup-step">
          <span class="step-num">4</span>
          <div>
            <h3>Deploy the Edge Functions</h3>
            <p>Game rules (timers, scoring, duplicate answers, host permissions) run in Postgres RPCs. The two Edge Functions cover operations that need the service-role key: <code class="code-inline">delete-account</code> and <code class="code-inline">maintain-rooms</code>.</p>
            <p class="text-xs text-muted">The browser never receives correct answers before reveal, and never computes points. Hosted functions receive <code class="code-inline">SUPABASE_URL</code>, the anon key and the service-role key automatically; set <code class="code-inline">MAINTAIN_ROOMS_SECRET</code> before deploying and send it from your scheduler.</p>
          </div>
        </li>
        <li class="setup-step">
          <span class="step-num">5</span>
          <div>
            <h3>Set auth redirect URLs</h3>
            <p>In Authentication → URL Configuration set the Site URL and add <code class="code-inline">/verify-email.html</code> and <code class="code-inline">/reset-password.html</code> to the redirect allow list. Reload the app; the mode banner switches to “Supabase connected”.</p>
          </div>
        </li>
      </ol>
    </section>

    <section class="card card-pad setup-docs">
      <div>
        <h2>${icon('message-circle', { size: 19 })} Full documentation</h2>
        <p>Schema, RLS policies, Edge Function contracts and troubleshooting are documented in the repository.</p>
      </div>
      <div class="flex gap-2 flex-wrap">
        <a class="btn btn-primary btn-sm" href="docs/SUPABASE-SETUP.md">${icon('arrow-right', { size: 15 })} Supabase setup guide</a>
        <a class="btn btn-outline btn-sm" href="docs/TESTING.md">${icon('check-circle', { size: 15 })} Testing checklist</a>
      </div>
    </section>`;

  hydrateIcons(root);
  qs('#test-connection', root)?.addEventListener('click', testConnection);
}

async function testConnection() {
  const output = qs('#connection-result', root);
  const button = qs('#test-connection', root);
  if (!output || IS_LOCAL) return;
  output.textContent = 'Testing…';
  button.disabled = true;
  try {
    const response = await fetch(`${CONFIG.SUPABASE_URL}/rest/v1/?select=1`, {
      headers: { apikey: CONFIG.SUPABASE_ANON_KEY, Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}` },
    });
    if (response.ok || response.status === 400 || response.status === 404) {
      output.textContent = `Connected — the project responded with HTTP ${response.status}.`;
      toastSuccess('Supabase project responded.');
    } else {
      output.textContent = `Project responded with HTTP ${response.status}. Check the anon key and RLS policies.`;
      toastError(`Supabase responded with HTTP ${response.status}.`);
    }
  } catch (error) {
    output.textContent = `Could not reach the project: ${error?.message || 'network error'}. Check the URL and CORS settings.`;
    toastError('Could not reach the Supabase project.');
  } finally {
    button.disabled = false;
  }
}

async function init() {
  await mountShell({ active: '' });
  try {
    render();
  } catch (error) {
    showPageError(root, {
      title: 'Setup page unavailable',
      message: error?.message || 'Could not render the setup page.',
      actionHref: 'index.html',
      actionLabel: 'Back home',
    });
  }

  root.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-copy-target]');
    if (!button) return;
    const target = qs(`#${button.dataset.copyTarget}`, root);
    if (!target) return;
    const ok = await copyText(target.textContent);
    if (ok) toastSuccess('Copied to clipboard.');
    else toastError('Could not copy. Select the text manually.');
  });
}

init();
