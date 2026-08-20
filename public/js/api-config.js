// Detecta se está rodando dentro do app nativo (Capacitor) ou no navegador comum.
// No app, todas as chamadas precisam ir pro servidor de verdade na internet;
// no navegador, continuam relativas ao próprio site (funciona em qualquer domínio/localhost sem alterar nada).
(function () {
  var isNativeApp = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

  // Troque esta URL quando o servidor estiver no ar em produção.
  var PRODUCTION_API_BASE = 'https://chatrediol.com.br';

  window.API_BASE = isNativeApp ? PRODUCTION_API_BASE : '';
  window.apiUrl = function (path) {
    return window.API_BASE + path;
  };
})();
