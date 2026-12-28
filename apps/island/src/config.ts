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

// el fill de los sliders sigue al thumb — detalle de sistema operativo serio
function paintRangeFill(input: HTMLInputElement): void {
  const min = parseFloat(input.min || '0');
  const max = parseFloat(input.max || '100');
  const pct = ((parseFloat(input.value) - min) / (max - min)) * 100;
  input.style.setProperty('--fill', pct + '%');
}
function armRangeFills(): void {
  document.querySelectorAll('input[type="range"]').forEach((el) => {
    const input = el as HTMLInputElement;
    paintRangeFill(input);
    input.addEventListener('input', () => paintRangeFill(input));
  });
}
armRangeFills();

// boton guardar — explicito: re-emite el cambio y confirma visualmente
const saveBtn = document.getElementById('cfg-save');
if (saveBtn) {
  saveBtn.addEventListener('click', () => {
    if ('__TAURI_INTERNALS__' in window) {
      import('@tauri-apps/api/event').then((m) => void m.emit('kyro-cfg-changed', {})).catch(() => undefined);
    }
    saveBtn.textContent = 'guardado ✓';
    saveBtn.classList.add('saved');
    setTimeout(() => {
      saveBtn.textContent = 'guardar configuración';
      saveBtn.classList.remove('saved');
    }, 1600);
  });
}

import './main';
