# Painel do Mediador — como instalar

Este é o Vencord com o plugin **PainelMediador** já dentro e **já ligado**.
Instala uma vez; depois **as atualizações chegam sozinhas** (o Vencord confere ao abrir o Discord).

> Aviso: o Vencord é um cliente modificado e vai contra os Termos do Discord. Use por sua conta.
> O plugin só **lê** as mensagens; ele só envia algo quando você clica em "Setar vitória".

## Instalar (só isso)

1. Baixe o **[INSTALAR-PAINEL.bat](https://github.com/playboy212ee/Vencord/raw/main/INSTALAR-PAINEL.bat)**
2. Dê **dois cliques** nele
   - Se o Windows avisar, clique em **Mais informações → Executar assim mesmo**
3. Aperte uma tecla e espere. Ele instala Git/Node se precisar, baixa, compila, fecha o Discord, instala e abre de novo.

Pronto. O painel já aparece.

> Se ele disser para **fechar e abrir de novo** (primeira vez instalando Git/Node), é só rodar o `.bat` outra vez.

## Atualizações

Automáticas. Quando sair versão nova, o Vencord baixa sozinho e pede para reiniciar o Discord.
Para conferir: **Configurações → Vencord → Updater** (a opção "Automatically update" já vem ligada).

## O que o painel faz

- Etiquetas ao lado do canal da fila: **ANÁLISE**, **SS**, **VENCEDOR**, **DÚVIDA**, **REEMBOLSO**, **RV**, **RECRIAR**, **PIX 0/2 · 1/2**, **PAGAR EM m:ss**, **PAGAR**, **PAGO ✓**, **⚠ GOLPE?** e **!** (pendência sem resposta)
- Botão direito em uma etiqueta apaga ela (em PAGO ✓, desfaz o pagamento)
- Janelas de aviso na direita: fila para pagar, análise parada, sala bugada, pedido de cancelar, fila inativa e pessoa suspeita
- Painel no canto direito: análises pendentes em ordem + tickets onde te marcaram
- Embaixo de prints na fila: **Setar vitória** (responde `.v`) e **QR Pix** (valor da fila, chave escondida, copia e cola, **Marcar como pago**)
- Chave pix: CPF, CNPJ, celular, e-mail e aleatória
- **Respostas rápidas** na barra de mensagem (você escreve as suas)
- **Resumo do dia**: Ctrl+Alt+R
- Alerta com sirene quando abrir canal de Pague aqui / renovação
- Botão direito em um jogador → **Marcar como golpe** / **Desmarcar golpe**
- Tudo pode ser ligado/desligado e as cores trocadas em **Configurações → Vencord → Plugins → PainelMediador**

## Desinstalar

PowerShell:

```powershell
cd $HOME\PainelMediador; npx.cmd -y pnpm uninject
```

Algo deu errado? Clique em **log** no topo do painel e mande o texto para quem te passou o plugin.
