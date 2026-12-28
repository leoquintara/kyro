// bootstrap del hub — sidebar navegable + logica compartida del guardian
document.body.classList.add('config-window');

// navegacion de dominios
document.querySelectorAll('.hub-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    const panel = btn.getAttribute('data-panel');
    document.querySelectorAll('.hub-item').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.hub-panel').forEach((p) =>
      p.classList.toggle('active', p.id === 'panel-' + panel)
    );
  });
});

// toggle de minimizado automatico — persiste para la isla
const automini = document.getElementById('cfg-automini');
if (automini) {
  try {
    const saved = localStorage.getItem('kyro-automini');
    automini.setAttribute('aria-checked', saved === null ? 'true' : saved);
  } catch { /* default on */ }
  automini.addEventListener('click', () => {
    const next = automini.getAttribute('aria-checked') !== 'true';
    automini.setAttribute('aria-checked', String(next));
    try { localStorage.setItem('kyro-automini', String(next)); } catch { /* sesion */ }
  });
}

import './main';
