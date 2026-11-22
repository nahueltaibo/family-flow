const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const res = await fetch(`/api/v1${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...options.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

function show(view) {
  $('loading').hidden = true;
  $('setup').hidden = view !== 'setup';
  $('ready').hidden = view !== 'ready';
}

async function render() {
  const { needed } = await api('/setup');
  if (!needed) return show('ready');
  $('timezone').value ||= Intl.DateTimeFormat().resolvedOptions().timeZone;
  show('setup');
}

$('setup').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const error = $('error');
  error.hidden = true;
  if ($('pin').value !== $('pin2').value) {
    error.textContent = 'The two PINs don’t match.';
    error.hidden = false;
    return;
  }
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const { household } = await api('/setup', {
      method: 'POST',
      body: JSON.stringify({
        household: { name: $('family').value, timezone: $('timezone').value },
        admin: { name: $('name').value, pin: $('pin').value },
      }),
    });
    $('ready-title').textContent = `${household.name} is set up`;
    show('ready');
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
});

// Another tab finishing setup moves this one along too.
function listen() {
  const stream = new EventSource('/api/v1/stream');
  stream.onopen = () => { $('live').textContent = 'live'; $('live').dataset.on = 'true'; };
  stream.onerror = () => { $('live').textContent = 'offline'; $('live').dataset.on = 'false'; };
  stream.addEventListener('household.created', () => render());
}

render().catch((err) => { $('loading').textContent = err.message; });
listen();
