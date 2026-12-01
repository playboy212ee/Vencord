# Painel do Mediador — como instalar

Este é o Vencord com o plugin **PainelMediador** já dentro.
Depois de instalar uma vez, as atualizações chegam sozinhas pelo **Vencord → Updater**.

> Aviso: o Vencord é um cliente modificado e vai contra os Termos do Discord. Use por sua conta.
> O plugin só **lê** as mensagens; ele só envia algo quando você clica em "Setar vitória".

## 1. Instale (uma vez só)

1. Instale o **Git**: https://git-scm.com/download/win (Next em tudo)
2. Instale o **Node.js LTS**: https://nodejs.org
3. **Feche o Discord de vez** (ícone perto do relógio → botão direito → Sair)
4. Abra o **PowerShell** (normal, sem ser administrador) e rode um comando por vez:

```powershell
cd $HOME; git clone https://github.com/playboy212ee/Vencord
```

```powershell
cd $HOME\Vencord; npx.cmd -y pnpm install --frozen-lockfile
```

```powershell
cd $HOME\Vencord; npx.cmd -y pnpm build; npx.cmd -y pnpm inject
```

No `inject`, escolha **Discord Stable** → **Install**.

> Se você já tinha o Vencord instalado pelo instalador normal, tudo bem: o `inject` substitui.

## 2. Ative

1. Abra o Discord → **Configurações** (engrenagem) → **Vencord** → **Plugins**
2. Procure **PainelMediador** e ative
3. Na engrenagem do plugin, ajuste as palavras/tempos se precisar

## 3. Atualização automática

**Configurações → Vencord → Updater** → ligue **"Automatically update"**.
Pronto: quando sair versão nova do painel, ele baixa e recompila sozinho (pode pedir para reiniciar o Discord).

## O que o painel faz

- Etiquetas ao lado do canal da fila: **ANÁLISE**, **SS**, **VENCEDOR**, **DÚVIDA**, **REEMBOLSO**, **RV**, **PIX 0/2 · 1/2**, **PAGAR EM m:ss**, **⚠ GOLPE?** e **!** (sem resposta há mais de 5 min)
- Botão direito em uma etiqueta apaga ela
- Painel no canto direito: análises pendentes em ordem + tickets onde te marcaram
- Embaixo de prints na fila: **Setar vitória** (responde `.v`) e **QR Pix** para chaves pix
- Botão direito em um jogador → **Marcar como golpe** / **Desmarcar golpe**

Algo deu errado? Clique em **log** no topo do painel e mande o texto para quem te passou o plugin.
