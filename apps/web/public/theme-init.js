// Aplica o tema salvo antes de a página aparecer (evita piscar claro→escuro).
// Arquivo separado, e não <script> inline, porque a política de segurança (CSP) da API bloqueia scripts inline.
(function () {
  var choice = 'system';
  try {
    choice = localStorage.getItem('planejai.theme') || 'system';
  } catch (e) {
    // Sem acesso ao armazenamento: segue o sistema.
  }
  var dark = choice === 'dark' || (choice === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
})();
