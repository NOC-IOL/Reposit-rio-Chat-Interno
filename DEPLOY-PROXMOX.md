# RedeIOL — deploy na VM/LXC do Proxmox

Este pacote já vem só com o que precisa: código (`server/`, `public/`), dependências
(`package.json`/`package-lock.json`), seus dados reais (`data/db.json`,
`data/uploads/`, `data/avatars/`) e `config.json`.

**Não incluído de propósito:** `node_modules/` (instale na própria VM — o Node do
Windows não roda em Linux) e `data/sessions.json` (deixa recriar sozinho, senão os
logins ficam presos numa sessão inválida).

## 1. Criar a VM/LXC no Proxmox
Debian ou Ubuntu Server (qualquer um dos dois funciona bem para um container LXC leve).

## 2. Instalar o Node.js na VM
```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo bash -
sudo apt install -y nodejs
node -v   # confirme que instalou
```

## 3. Criar o usuário que vai rodar o app (nunca rode como root)
```bash
sudo useradd -m -s /usr/sbin/nologin redeiol
sudo mkdir -p /opt/redeiol
sudo chown redeiol:redeiol /opt/redeiol
```

## 4. Enviar os arquivos deste pacote para a VM
Do seu PC Windows (PowerShell), com a VM já acessível por IP/SSH:
```powershell
scp -r .\redeiol-deploy\* usuario@IP_DA_VM:/opt/redeiol/
```
(ajuste `usuario` e `IP_DA_VM`; ou use WinSCP/FileZilla se preferir arrastar e soltar)

## 5. Instalar dependências na VM
```bash
cd /opt/redeiol
sudo -u redeiol npm install --omit=dev
sudo chown -R redeiol:redeiol /opt/redeiol
```

## 6. Ajustar o config.json
Abra `/opt/redeiol/config.json` e confira:
- `"adminPassword"` — troque se ainda estiver com a senha padrão
- `"secureCookies"` — deixe `false` por enquanto; só mude para `true` **depois**
  que o HTTPS (Nginx + Certbot) estiver funcionando, senão o login trava
- `"trustProxy"` — mude para `true` quando colocar o Nginx na frente (passo 8)

## 7. Instalar o serviço systemd (mantém o app sempre no ar, reinicia sozinho)
```bash
sudo cp redeiol.service /etc/systemd/system/redeiol.service
sudo systemctl daemon-reload
sudo systemctl enable --now redeiol
sudo systemctl status redeiol   # deve aparecer "active (running)"
```
Ver logs a qualquer momento: `sudo journalctl -u redeiol -f`

Teste local na própria VM: `curl http://localhost:3000` deve responder HTML.

## 8. Nginx + HTTPS (domínio público)
Isso já está documentado passo a passo no `README.md` original do projeto
(seções "Configure o Nginx como proxy reverso" e "HTTPS grátis com Certbot") —
os passos são os mesmos, só que aqui quem mantém o processo no ar é o
`systemd` (`redeiol.service`) em vez do `pm2`.

Depois do Nginx+HTTPS funcionando, volte no passo 6 e ligue
`secureCookies` e `trustProxy`, depois reinicie:
```bash
sudo systemctl restart redeiol
```

## Atualizando o app depois
Repita o passo 4 (envie os arquivos novos) e depois:
```bash
cd /opt/redeiol
sudo -u redeiol npm install --omit=dev   # só se package.json mudou
sudo systemctl restart redeiol
```

## Backup
`data/db.json`, `data/uploads/` e `data/avatars/` são tudo que importa —
copie periodicamente pra ter backup de usuários, grupos, mensagens e mídias.
