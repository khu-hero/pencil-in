// The web page where a caller types the code from the phone. No plan is ever put in the HTML itself.

const show = (n) => n.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');
export const HTML = (number) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Pencil In</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/style.css">
<script type="module" src="/app.js"></script>
</head>
<body>
<header><p class="mark">Pencil In</p></header>
<main>
<section id="intro">
<h1>Say it on the phone. It’s only pencil until you say yes.</h1>
<p>${number ? `Call <a class="number" href="tel:${number}">${show(number)}</a> and` : 'Call the number and'} say something like “dentist tomorrow at 3”. Pencil In asks whether you mean morning or afternoon, reads the plan back, and saves it when you say yes.</p>
</section>
<form id="code-form">
<label for="code">See your calendar here</label>
<p class="hint" id="code-hint">Ask “can I get a code?” during the call. Codes work for 30 minutes.</p>
<div class="row"><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required aria-describedby="code-hint problem"><button>Open</button></div>
<p id="problem" role="alert"></p>
</form>
<section id="calendar" hidden>
<h2 tabindex="-1">Your plans</h2>
<p id="zone" class="hint"></p>
<ol id="plans"></ol>
<div class="row"><a id="subscribe" class="button">Add to my calendar app</a><a id="download" class="button plain" download="pencil-in.ics">Download .ics</a><button id="forget" class="plain" type="button">Delete everything</button></div>
<p class="hint">The calendar link opens your plans without a code, so keep it to yourself. Plans are deleted 60 days after your last call.</p>
</section>
</main>
</body>
</html>`;

export const CSS = `:root{color-scheme:light dark;--bg:light-dark(#fff,#17181c);--ink:light-dark(#22252b,#f1f1ee);--soft:light-dark(#5d626c,#a9adb6);--line:light-dark(#d9dce1,#373b44);--lead:light-dark(#22252b,#f1f1ee);--go:light-dark(#1d5fd1,#8db8ff);font:1.0625rem/1.55 ui-rounded,"SF Pro Rounded","Segoe UI",system-ui,sans-serif}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink)}[hidden]{display:none!important}
header,main{max-width:42rem;margin:auto;padding:1.25rem}
.mark{margin:0;font-weight:700}
h1{font-size:clamp(2rem,7vw,3.1rem);line-height:1.12;letter-spacing:-.02em;margin:2.5rem 0 1rem;text-wrap:balance}
h2{font-size:1.5rem;margin:2.5rem 0 .25rem;outline:0}p{margin:0 0 1rem;max-width:58ch}
a{color:var(--go)}.number{font-weight:700;white-space:nowrap}
form{margin-top:2.5rem;padding-top:1.5rem;border-top:2px dashed var(--line)}
label{font-weight:700;font-size:1.2rem}.hint{color:var(--soft);font-size:.95rem}
.row{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center}
input{font:inherit;font-size:1.5rem;letter-spacing:.3em;width:9.5em;max-width:100%;min-height:3rem;padding:.2rem .8rem;border:2px solid var(--lead);border-radius:.6rem;background:none;color:inherit;font-variant-numeric:tabular-nums}
button,.button{font:inherit;font-weight:650;min-height:3rem;padding:.6rem 1.2rem;border:2px solid var(--lead);border-radius:.6rem;background:var(--lead);color:var(--bg);text-decoration:none;cursor:pointer;display:inline-flex;align-items:center}
.row+.hint{margin-top:1rem}.plain{background:none;color:var(--ink);border-color:var(--line)}
:focus-visible{outline:3px solid var(--go);outline-offset:2px}
#problem{color:light-dark(#b3261e,#ffb4ab);margin:.75rem 0 0;min-height:1.6em}
ol{list-style:none;padding:0;margin:1rem 0 1.5rem}li{padding:.8rem 0;border-top:1px solid var(--line);display:grid;grid-template-columns:minmax(8rem,1fr) 2fr;gap:.2rem 1rem}
li b{overflow-wrap:anywhere}li span{color:var(--soft)}li small{grid-column:2;color:var(--soft)}
@media(max-width:30rem){li{grid-template-columns:1fr}li small{grid-column:1}}`;

export const JS = `const $ = (id) => document.getElementById(id);
const time = (m) => new Date(Date.UTC(2000, 0, 1, 0, m % 1440)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
const day = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
let link = '';
$('code-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('problem').textContent = '';
  try {
    const r = await fetch('/api/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: $('code').value }) });
    const got = await r.json();
    if (!r.ok) { $('problem').textContent = got.error; return; }
    show(got);
  } catch { $('problem').textContent = 'Could not reach the server. Check your connection and try again.'; }
});
function show({ plans, zone, feed, today }) {
  link = feed;
  $('plans').replaceChildren(...plans.filter((p) => p.date >= today).map((p) => {
    const li = document.createElement('li');
    const when = document.createElement('span');
    when.textContent = day(p.date) + (p.start === null ? '' : ', ' + time(p.start));
    const what = document.createElement('b');
    what.textContent = (p.kind === 'deadline' ? 'Due: ' : '') + p.title;
    li.append(when, what);
    if (p.place) { const at = document.createElement('small'); at.textContent = p.place; li.append(at); }
    return li;
  }));
  if (!$('plans').children.length) { const li = document.createElement('li'); li.textContent = 'Nothing coming up.'; $('plans').append(li); }
  $('zone').textContent = 'Times are for ' + zone.replaceAll('_', ' ') + '.';
  $('download').href = feed;
  $('subscribe').href = 'webcal://' + location.host + feed;
  $('intro').hidden = true;
  $('code-form').hidden = true;
  $('calendar').hidden = false;
  document.querySelector('h2').focus();
}
$('forget').addEventListener('click', async () => {
  if (!confirm('Delete all your plans from Pencil In? This cannot be undone.')) return;
  const r = await fetch(link, { method: 'DELETE' });
  if (r.ok) location.reload();
});`;
