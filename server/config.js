const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONFIG_PATH = path.join(__dirname, '..', 'config.json');

const DEFAULTS = {
  port: 3000,
  sessionSecret: null, // gerado na primeira execução
  adminUsername: 'admin',
  adminPassword: 'TrocarSenha123!',
  // true quando o site estiver atrás de HTTPS (Nginx/Caddy com certificado),
  // ex.: https://chatrediol.com.br — necessário pra sessão/cookies funcionarem com domínio + HTTPS
  trustProxy: false,
  secureCookies: false,
  // origens extras liberadas a chamar a API com cookies (apps mobile via Capacitor, por exemplo).
  // deixe vazio ([]) para uso só pelo próprio site. Preencha só depois de secureCookies:true (exige HTTPS).
  corsOrigins: []
};

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    const defaultConfig = { ...DEFAULTS, sessionSecret: crypto.randomBytes(32).toString('hex') };
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(defaultConfig, null, 2));
    console.log('\n[config] config.json criado com credenciais padrão.');
    console.log('[config] usuário: admin   senha: TrocarSenha123!');
    console.log('[config] troque essa senha assim que entrar (menu do seu perfil).\n');
    return defaultConfig;
  }
  // preenche com valores padrão quaisquer campos novos que ainda não existam no config.json do usuário
  const existing = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
  const merged = { ...DEFAULTS, ...existing };
  if (JSON.stringify(merged) !== JSON.stringify(existing)) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2));
  }
  return merged;
}

module.exports = { loadConfig, CONFIG_PATH };
