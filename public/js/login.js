(function () {
  const form = document.getElementById('login-form');
  const errorMsg = document.getElementById('error-msg');
  const submitBtn = document.getElementById('submit-btn');

  // se já houver sessão válida, pula direto para o app
  fetch(window.apiUrl('/api/me'), { credentials: 'include' }).then((r) => {
    if (r.ok) window.location.replace('/app.html');
  });

  submitBtn.addEventListener('click', (e) => {
    const rect = submitBtn.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 1.4;
    const span = document.createElement('span');
    span.className = 'ripple';
    span.style.width = span.style.height = size + 'px';
    span.style.left = (e.clientX - rect.left - size / 2) + 'px';
    span.style.top = (e.clientY - rect.top - size / 2) + 'px';
    submitBtn.appendChild(span);
    span.addEventListener('animationend', () => span.remove());
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorMsg.textContent = '';
    submitBtn.disabled = true;
    submitBtn.textContent = 'Entrando...';

    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value;
    const remember = document.getElementById('remember').checked;

    try {
      const res = await fetch(window.apiUrl('/api/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ username, password, remember })
      });
      const data = await res.json();
      if (!res.ok) {
        errorMsg.textContent = data.error || 'Não foi possível entrar.';
        submitBtn.disabled = false;
        submitBtn.textContent = 'Entrar';
        return;
      }
      window.location.replace('/app.html');
    } catch (err) {
      errorMsg.textContent = 'Falha de conexão com o servidor.';
      submitBtn.disabled = false;
      submitBtn.textContent = 'Entrar';
    }
  });
})();
