/*
 * Painel do Mediador (userplugin para Vencord)
 *
 * Etiquetas ao lado do canal da fila:
 *   ANÁLISE / SS / VENCEDOR  - embed "Call criada" do bot + botões do painel
 *   DÚVIDA                   - jogador fez pergunta (some quando você responde)
 *   REEMBOLSO                - jogador falou em reembolso
 *   RV                       - jogador digitou "rv"
 *   PIX 1/2                  - bot confirmou só um pagamento
 *   PAGAR EM m:ss            - jogador mandou histórico (print) + chave pix; conta o prazo.
 *                              Para se o outro jogador pedir tela/meet/call.
 * Clicar numa etiqueta (menos ANÁLISE) apaga ela.
 *
 * Painel no canto direito: análises pendentes (em ordem) e tickets onde te marcaram.
 * Botão "Setar vitória (.v)" embaixo de prints na fila: responde a mensagem com ".v".
 */

import gitHash from "~git-hash";

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import { updateMessage } from "@api/MessageUpdater";
import { definePluginSettings } from "@api/Settings";
import { checkForUpdates, update } from "@utils/updater";
import { insertTextIntoChatInputBox, sendMessage } from "@utils/discord";
import definePlugin, { IconComponent, OptionType, PluginNative } from "@utils/types";
import { abrirCarteira, type Ambiente, CARTEIRA_CSS, type CobrancaSala, configurarSala, configurarVitoria, confirmarPix, dinheiro, ErroApi, FINAIS, type FilaParaPagar, motivoDoPix, type Pagamento, pagarFilas, pedirJunta, verPix } from "./carteiraJanela";
import { acharLembrada, guardarLembrada, type Lembrada, palavras } from "./comoAntes";
import { conferirPrint, type Laudo } from "./prints";
import { abrirRelatorio, fecharRelatorio, RELATORIO_CSS } from "./relatorioJanela";
import { VERSAO } from "./versao";
import { lerModo, type Modo, porEmojis, regraVale, semDados, semMencoes, TIPOS_REGRA, type TipoRegra } from "./regrasIA";
import { diferencas, lerCobranca, lerRecebido, type Recebido, referencia } from "./recebidos";
import { type Pedacos, Sincronia } from "./sincronia";
import { abrirConfig, type CampoExtra, CONFIG_CSS, type LinhaExtra, perguntarEntendeu, type SecaoExtra } from "./configJanela";
import { abrirJanelaQr, type Chave, fecharQr, imagemDoQr, lerValor, QR_CSS, reais } from "./qrJanela";
import { ChannelStore, DraftType, EmojiStore, GuildChannelStore, GuildMemberStore, GuildStore, Menu, MessageActions, MessageStore, NavigationRouter, Parser, PermissionsBits, PermissionStore, React, ReadStateStore, RestAPI, SelectedChannelStore, SelectedGuildStore, showToast, UploadHandler, UserStore } from "@webpack/common";

const TAG = "[PainelMediador]";
const STORE_KEY = "PainelMediador_analises";
const TICKET_KEY = "PainelMediador_tickets";
const FILA_KEY = "PainelMediador_filas";
const FECHOU_KEY = "PainelMediador_topicoFechou";
const GOLPE_KEY = "PainelMediador_golpistas";
const RAPIDAS_KEY = "PainelMediador_respostas";
const HIST_KEY = "PainelMediador_historico";
const REL_KEY = "PainelMediador_relatorioVisto";
const LIDOS_KEY = "PainelMediador_avisosLidos";
const PIX_KEY = "PainelMediador_pixCarteira";
const SERVS_KEY = "PainelMediador_servidores";
const SALAS_KEY = "PainelMediador_salas";
const REGRAS_KEY = "PainelMediador_regrasIA";
const SINC_KEY = "PainelMediador_sincronia";
const POS_KEY = "PainelMediador_posicao";
const PROX_POS_KEY = "PainelMediador_posProxima";
const RAPIDAS_PADRAO: { nome?: string; texto: string; }[] = [];
const SALA_KEY = "PainelMediador_novaSala";
const RAPIDAS_FIXO_KEY = "PainelMediador_respostasFixas";
// lista que vinha pronta numa versão anterior: quem nunca mexeu fica com a lista vazia
const RAPIDAS_ANTIGAS = [
    "Mande histórico e chave pix!",
    "Aguarde, já vou analisar.",
    "Mostra o replay.",
    "Libere se achar suave, por favor!",
    ".ss emu",
    ".ss mob"
];

// jogadores marcados como hack ou golpista (só na sua conta). chaves = Pix que ele já usou: se voltar com outra conta, avisa
interface Suspeito { nome: string; quando: number; tipo?: "hack"; chaves?: string[]; }
let golpistas: Record<string, Suspeito> = {};

/** "email: a@b.com" -> "a@b.com" */
const soChave = (t?: string) => t?.split(": ").slice(1).join(": ").toLowerCase() || undefined;
const salvarGolpistas = () => DataStore.set(GOLPE_KEY, golpistas).catch(e => log("erro ao salvar suspeitos", e));
const nomesSuspeitos = (f: Fila) => (f.golpe ?? []).map(id => golpistas[id] ? `${golpistas[id].nome} (${golpistas[id].tipo === "hack" ? "hack" : "golpista"})` : id).join(", ");

function marcarSuspeito(user: any, tipo: "hack" | "golpe") {
    if (!user?.id) return;
    const antes = golpistas[user.id];
    if (antes && (antes.tipo ?? "golpe") === tipo) {
        delete golpistas[user.id];
        log(`desmarcado ${tipo}: ${user.username}`);
    } else {
        const chaves = new Set([...antes?.chaves ?? [], ...Object.values(filas).map(f => soChave(f.hist[user.id]?.chaveTxt)).filter((x): x is string => !!x)]);
        golpistas[user.id] = { nome: user.globalName ?? user.username ?? user.id, quando: Date.now(), ...(tipo === "hack" ? { tipo } : {}), ...(chaves.size ? { chaves: [...chaves] } : {}) };
        log(`marcado ${tipo}: ${user.username}`);
    }
    salvarGolpistas();
    // atualiza filas abertas onde esse jogador já foi visto
    for (const f of Object.values(filas)) {
        if (!f.vistos?.includes(user.id)) continue;
        f.golpe = (f.vistos ?? []).filter(id => golpistas[id]);
        if (!f.golpe.length) delete f.golpe;
    }
    salvarFilas(); agendarMarcacao();
}

/** chave Pix nova na fila: guarda a do suspeito, ou avisa se é a mesma de um suspeito em outra conta */
function conferirChave(f: Fila, autor: any, chaveTxt: string) {
    const chave = soChave(chaveTxt);
    if (!chave) return;
    const dele = golpistas[autor.id];
    if (dele) {
        if (!dele.chaves?.includes(chave)) { golpistas[autor.id] = { ...dele, chaves: [...dele.chaves ?? [], chave] }; salvarGolpistas(); }
        return;
    }
    const igual = Object.keys(golpistas).find(id => golpistas[id].chaves?.includes(chave));
    if (!igual || f.golpe?.includes(igual)) return;
    (f.golpe ??= []).push(igual);
    f.golpeEm = Date.now();
    if (!f.vistos?.includes(igual)) (f.vistos ??= []).push(igual);
    f.mesmaChave = autor.globalName ?? autor.global_name ?? autor.username;
    log(`chave Pix de ${golpistas[igual].nome} usada por ${f.mesmaChave}`);
}

const menuGolpe: NavContextMenuPatchCallback = (children, { user }: any) => {
    if (!user || user.bot || user.id === UserStore.getCurrentUser()?.id) return;
    const marcado = golpistas[user.id] && (golpistas[user.id].tipo ?? "golpe");
    for (const [tipo, nome] of [["golpe", "golpista"], ["hack", "hack"]] as const) children.push(React.createElement(Menu.MenuItem, {
        id: `pm-${tipo}`, key: tipo,
        label: marcado === tipo ? `✓ Desmarcar ${nome}` : `⚠ Marcar como ${nome}`,
        color: marcado === tipo ? undefined : "danger",
        action: () => marcarSuspeito(user, tipo)
    }));
};

// ids de jogadores na mensagem: autor, menções e <@id> dentro da embed
function idsDaMensagem(m: any): string[] {
    const ids = new Set<string>();
    if (m.author?.id && !m.author.bot) ids.add(m.author.id);
    for (const u of m.mentions ?? []) ids.add(u?.id ?? u);
    const txt = (m.content ?? "") + "\n" + textoDasEmbeds(m) + "\n" + textoDosComponentes(m.components).join("\n");
    for (const x of txt.matchAll(/<@!?(\d{15,})>/g)) ids.add(x[1]);
    return [...ids];
}

/* ================= configurações ================= */
// "adm"/"mediador" soltos NÃO contam ("ta ai adm a chave" é só falar com o adm); só chamado de verdade
const DUVIDA_FRASES = "dúvida,duvida,não entendi,nao entendi,n entendi,ajuda,help,me explica,como funciona,como faz,como faço,como faco,o que faço,oq faço,oq faco,"
    + "cadê o med,cade o med,cadê o adm,cade o adm,cadê o mediador,cade o mediador,cadê adm,cade adm,chama o adm,chama o med,chama adm,"
    + "adm vem,vem adm,adm aqui,adm ajuda,mediador vem,vem mediador,mediador aqui,alguém sabe,alguem sabe,sabe se";
// reembolso com os erros de digitação comuns (rembolsa, renbolso, reenbolso...)
const REEMBOLSO_PALAVRAS = "reembols,rembols,reenbols,renbols,reebols,reembous,rembous,estorn,devolve,devolver";
// listas padrão antigas: se a pessoa nunca mexeu, troca pela nova ao iniciar
const DUVIDA_FRASES_ANTIGAS = [
    "dúvida,duvida,não entendi,nao entendi,n entendi,ajuda,help,me explica,como funciona,como faz,como faço,como faco,o que faço,oq faço,oq faco,mediador,adm,cadê o med,cade o med,cadê o adm,cade o adm,cadê o mediador,cade o mediador,chama o adm,chama o med,alguém sabe,alguem sabe,sabe se",
    "dúvida,duvida,não entendi,nao entendi,n entendi,ajuda,help,me explica,como funciona,como faz,como faço,como faco,o que faço,oq faço,oq faco,mediador,cadê o med,cade o med,cadê o adm,cade o adm,cadê o mediador,cade o mediador,chama o adm,chama o med,alguém sabe,alguem sabe,sabe se"
];
const settings = definePluginSettings({
    palavras: {
        type: OptionType.STRING,
        description: "Texto da embed do bot que conta como pedido de análise (separado por vírgula)",
        default: "call criada"
    },
    somenteEmbed: {
        type: OptionType.BOOLEAN,
        description: "Análise: só procurar o texto dentro da embed/painel do bot",
        default: true
    },
    somenteBot: {
        type: OptionType.BOOLEAN,
        description: "Análise: só contar mensagens do bot com o nome abaixo",
        default: false
    },
    nomeDoBot: {
        type: OptionType.STRING,
        description: "Nome (ou parte) do bot, usado se a opção acima estiver ligada",
        default: "Duck AutoMed"
    },
    palavrasConcluir: {
        type: OptionType.STRING,
        description: "Texto que fecha a análise do canal automaticamente (vazio = só no botão)",
        default: ""
    },

    analisePorPalavra: {
        type: OptionType.BOOLEAN,
        description: "Análise: contar também quando um jogador pedir tela na fila (\"tela fulano\", \"meet\", \"call\"...)",
        default: false
    },
    palavrasAnalise: {
        type: OptionType.STRING,
        description: "Palavras do jogador que contam como pedido de análise (só com a opção acima ligada)",
        default: "tela,telas,telinha,meet,call"
    },

    dividirMeet: {
        hidden: () => minhaConta() !== CONTA_MEET,
        type: OptionType.BOOLEAN,
        description: "Análise: abrir cada Meet em uma janela do Chrome e dividir o monitor entre elas (precisa de 2 monitores ou mais)",
        default: true
    },
    monitorAnalise: {
        hidden: () => minhaConta() !== CONTA_MEET,
        type: OptionType.NUMBER,
        description: "Em qual monitor dividir os Meets, da esquerda para a direita (1, 2, 3). 0 = o primeiro em que o Discord não está",
        default: 3
    },
    perfilChrome: {
        hidden: () => minhaConta() !== CONTA_MEET,
        type: OptionType.STRING,
        description: "Perfil do Chrome onde abrir os Meets (o nome que aparece no Chrome). Vazio = o perfil normal",
        default: "Virgilio"
    },

    canaisNaoFila: {
        type: OptionType.STRING,
        description: "Canais com isso no nome NUNCA são fila (chat, comandos...)",
        default: "comando,bate-papo,batepapo,chat,geral,aviso,regra,multa,ban,renova,foto,divulga,anuncio,anúncio,sorteio,evento,reuni,log,mediador,staff,parceri"
    },
    filaPalavras: {
        type: OptionType.STRING,
        description: "Nomes de canal que contam como fila, além dos que têm valor (ex: 2-00-811)",
        default: "pagar"
    },
    tempoPagar: {
        type: OptionType.NUMBER,
        description: "Prazo para pagar depois de histórico + chave pix (minutos)",
        default: 3
    },
    duvidaComeco: {
        type: OptionType.STRING,
        description: "DÚVIDA: frase que COMEÇA com isso é pergunta (mesmo sem '?')",
        default: "como,quando,onde,qual,quais,quanto,quantos,quem,porque,por que,pq,pode,posso,consigo,preciso,precisa,devo,tem como,tem que,vai ser,vai ter,é pra,e pra,é pa,e pa,da pra,dá pra,o que,oq,que horas,faço o que,faco o que,ja pode,já pode,ja posso,já posso,e agora,mano como,mn como"
    },
    duvidaFrases: {
        type: OptionType.STRING,
        description: "DÚVIDA: se tiver isso em qualquer parte da mensagem é dúvida",
        default: DUVIDA_FRASES
    },
    palavrasReembolso: {
        type: OptionType.STRING,
        description: "Começo de palavras que marcam REEMBOLSO (some quando você responde)",
        default: REEMBOLSO_PALAVRAS
    },
    palavrasRecriar: {
        type: OptionType.STRING,
        description: "Palavras que marcam RECRIAR (some quando o bot cria a sala ou você responde)",
        default: "recriar,recria,recrie,recriou,cria de novo,cria outra,cria a sala,cria sala,criar de novo,criar outra,refaz,refazer,refaça,nova sala,outra sala"
    },
    palavrasRound: {
        type: OptionType.STRING,
        description: "Palavras que marcam ROUND (some quando você responde)",
        default: "round,rounds,rounde,roundi,raund,raunds,raunde,raundi,roud,rould,rraund,rond,ronde"
    },
    palavrasRv: {
        type: OptionType.STRING,
        description: "Palavras que marcam RV",
        default: "rv,revanche"
    },
    palavrasParar: {
        type: OptionType.STRING,
        description: "Se o OUTRO jogador falar isso, o tempo de pagar para",
        default: "tela,telas,meet,call,análise,analise,paguei,pago,comprovante"
    },
    botaoAguarde: {
        type: OptionType.BOOLEAN,
        description: "Mostrar botão 'Avisar quantas telas tem na frente' na mensagem que pediu tela/análise",
        default: true
    },
    botaoVitoria: {
        type: OptionType.BOOLEAN,
        description: "Mostrar botão 'Setar vitória' embaixo de prints na fila",
        default: true
    },
    textoVitoria: {
        type: OptionType.STRING,
        description: "Comando que o botão 'Setar vitória' responde",
        default: ".v"
    },
    sireneMarcacao: {
        type: OptionType.BOOLEAN,
        description: "Sirene quando te marcam várias vezes na mesma fila sem você responder",
        default: false
    },
    sireneMarcacoes: {
        type: OptionType.NUMBER,
        description: "Quantas marcações sem resposta para tocar a sirene",
        default: 3
    },
    sireneVigia: {
        type: OptionType.BOOLEAN,
        description: "Sirene quando te tiram de uma fila de mediadores vigiada",
        default: true
    },
    botaoProxima: {
        type: OptionType.BOOLEAN,
        description: "Botão flutuante 'Próxima fila': cada clique vai para a próxima fila que precisa de resposta ou de fechar (PAGO, REEMBOLSADO); pula as EM JOGO. Dá para arrastar",
        default: true,
        onChange: () => desenharProxima()
    },
    teclaProxima: {
        type: OptionType.STRING,
        description: "Atalho do 'Próxima fila' (ex: Alt+N, F4, Ctrl+Q, Mouse lado 1). Vazio = sem atalho",
        default: "Alt+N"
    },
    botoesAviso: {
        type: OptionType.BOOLEAN,
        description: "Botões de aviso na fila: 'Manda tua chave', 'Pix enviado', 'Entrando agora', 'Resultado da análise' e 'Só pago às...'",
        default: true
    },
    minutosWo: {
        type: OptionType.NUMBER,
        description: "Minutos do aviso de W.O. (botão direito na mensagem ou no jogador). Em cada org dá para mudar: botão direito no servidor",
        default: 5
    },
    woPorOrg: {
        type: OptionType.STRING,
        description: "Minutos do aviso de W.O. diferentes por org (mais fácil: botão direito no servidor). Ex: 123456=3",
        default: ""
    },
    vitoriaPorOrg: {
        type: OptionType.STRING,
        description: "Comando de vitória diferente em algumas orgs (mais fácil: botão direito no servidor → Trocar comando de vitória). Ex: Quebrada=!v, Org Fish=.win",
        default: ""
    },
    conferirPrints: {
        type: OptionType.BOOLEAN,
        description: "Conferir o print do histórico: vitória, derrota ou print antigo (o próprio Windows lê, não usa IA)",
        default: true
    },
    botaoIA: {
        type: OptionType.BOOLEAN,
        description: "Mostrar botão 'Responder com IA' nas mensagens dos jogadores (marque os canais de regras: botão direito no canal)",
        default: true
    },
    comoAntes: {
        type: OptionType.BOOLEAN,
        description: "Botão 'Como antes': jogador mandou algo parecido com o que você já respondeu nesta org, a IA arruma a sua resposta antiga (você clica para mandar)",
        default: true
    },
    relatorioDiario: {
        type: OptionType.BOOLEAN,
        description: "Relatório do turno: abre sozinho uma vez por dia depois que você para de mediar (também abre com .ia)",
        default: true
    },
    iaEnviaSozinha: {
        type: OptionType.BOOLEAN,
        description: "IA: clicou, ela já responde sozinha, mesmo se você sair da conversa (desligado = mostra a resposta antes)",
        default: true
    },
    respostasRapidas: {
        type: OptionType.BOOLEAN,
        description: "Botão de respostas rápidas na barra de mensagem (você escreve as frases na própria janela)",
        default: true
    },
    atalhosRespostas: {
        type: OptionType.BOOLEAN,
        description: "Digitar só o comando da resposta (1, 2, 3... ou o que você escolher) e Enter envia ela",
        default: true
    },
    botaoQr: {
        type: OptionType.BOOLEAN,
        description: "Mostrar botão 'QR Pix' embaixo de mensagens com chave pix na fila",
        default: true
    },
    tempoAlerta: {
        type: OptionType.NUMBER,
        description: "Mostrar '!' quando a fila ficar sem resposta por (minutos)",
        default: 5
    },
    palavrasBug: {
        type: OptionType.STRING,
        description: "Palavras de sala bugada (aviso na direita)",
        default: "bugou,bugada,bugado,bug na sala,sala bug,deu bug,crashou,crashei,caiu a sala,sala caiu,travou,travada,travado"
    },
    palavrasCancelar: {
        type: OptionType.STRING,
        description: "Palavras de pedido de cancelar (aviso na direita)",
        default: "cancela,cancelar,cancelamento,cancelo,cancele,cancelem,desisto,desistir,desiste"
    },

    /* ---- avisos na direita ---- */
    avisos: {
        type: OptionType.BOOLEAN,
        description: "AVISOS: janela de avisos na direita da tela",
        default: true
    },
    avisoAtivas: { type: OptionType.BOOLEAN, description: "Filas ativas: resumo (quantas para pagar, em análise, jogando...)", default: true },
    ativasLista: { type: OptionType.BOOLEAN, description: "Filas ativas: lista com cada fila", default: false },
    sincronizar: {
        type: OptionType.BOOLEAN,
        description: "Mesmo painel em todos os PCs desta conta e no site (precisa da carteira conectada; o painel e as conversas das suas filas ficam salvos no servidor)",
        default: true
    },
    avisoPagar: { type: OptionType.BOOLEAN, description: "Aviso: fila para pagar (prazo acabou e não foi marcada como paga)", default: true },
    avisoAnalise: { type: OptionType.BOOLEAN, description: "Aviso: análise parada", default: true },
    tempoAnaliseParada: { type: OptionType.NUMBER, description: "Análise parada depois de (minutos sem você entrar na call)", default: 5 },
    avisoBug: { type: OptionType.BOOLEAN, description: "Aviso: sala bugada", default: true },
    avisoCancelar: { type: OptionType.BOOLEAN, description: "Aviso: pedido de cancelar", default: true },
    avisoInativa: { type: OptionType.BOOLEAN, description: "Aviso: fila inativa", default: true },
    tempoInativa: { type: OptionType.NUMBER, description: "Fila inativa: um jogador pagou e o outro sumiu há (minutos sem mensagem)", default: 10 },
    tempoJogando: { type: OptionType.NUMBER, description: "Fila inativa: partida começou e ninguém fala há (minutos sem mensagem)", default: 30 },
    avisoGolpe: { type: OptionType.BOOLEAN, description: "Aviso: pessoa marcada como hack ou golpista na fila", default: true },
    alertaPagueAqui: {
        type: OptionType.BOOLEAN,
        description: "Alerta no meio da tela (com sirene) quando um canal de Pague aqui / renovação for criado ou abrir para você",
        default: true
    },
    palavrasPagueAqui: {
        type: OptionType.STRING,
        description: "Nomes de canal que contam como Pague aqui / renovação",
        default: "pague-aqui,pague aqui,pagueaqui,renovação,renovacao,renovar,mensalidade"
    },
    somAlerta: { type: OptionType.BOOLEAN, description: "Tocar a sirene no alerta de Pague aqui", default: true },

    tagJogo: { type: OptionType.BOOLEAN, description: "Etiqueta EM JOGO quando os dois pagaram e a partida está rolando", default: true },
    tagTroco: { type: OptionType.BOOLEAN, description: "Etiqueta +1,00 ou −1,00 quando pagaram a mais ou a menos", default: true },
    lerImagemPix: { type: OptionType.BOOLEAN, description: "Ler o valor do Pix quando o bot manda em imagem (o próprio Windows lê, não usa IA)", default: true },
    prazoPelaPartida: { type: OptionType.BOOLEAN, description: "Prazo de pagar conta da hora da partida no print do histórico (23:30 + 2 min = paga às 23:32). Se não der para ler, conta de quando mandou", default: true },

    /* ---- resumo do dia ---- */
    taxaFila: {
        type: OptionType.STRING,
        description: "RESUMO (Ctrl+Alt+R): quanto você ganha por fila (30c, 0,40 ou 10%). No resumo dá para pôr um valor para cada servidor",
        default: ""
    },

    /* ---- personalizar ---- */
    temaCor: { type: OptionType.STRING, description: "Cor de destaque do painel (vazio = cores originais). Mais fácil: digite .config no chat", default: "", onChange: () => aplicarCores() },
    iaProibidas: { type: OptionType.STRING, description: "Palavras que a IA não pode usar (pelo .config)", default: JSON.stringify([{ palavra: "org", troca: "servidor" }]), hidden: true },
    emojisAviso: { type: OptionType.STRING, description: "Emojis fixos dos avisos, por org (pelo .config)", default: "{}", hidden: true },
    orgsConfig: { type: OptionType.STRING, description: "Orgs adicionadas na mão no .config (IDs)", default: "", hidden: true },
    etiquetasCfg: { type: OptionType.STRING, description: "Etiquetas escondidas e renomeadas (pelo .config)", default: "{}", hidden: true },
    tamanhoQr: { type: OptionType.NUMBER, description: "Tamanho do QR Code Pix (pixels)", default: 236 },
    tagPagar: { type: OptionType.BOOLEAN, description: "Etiqueta PAGAR EM / PAGAR", default: true },
    tagPago: { type: OptionType.BOOLEAN, description: "Etiqueta PAGO ✓ depois de marcar como pago", default: true },
    tagPix: { type: OptionType.BOOLEAN, description: "Etiqueta PIX 0/2 · 1/2", default: true },
    tagDuvida: { type: OptionType.BOOLEAN, description: "Etiqueta DÚVIDA", default: true },
    tagReembolso: { type: OptionType.BOOLEAN, description: "Etiqueta REEMBOLSO", default: true },
    tagRv: { type: OptionType.BOOLEAN, description: "Etiqueta RV", default: true },
    tagRecriar: { type: OptionType.BOOLEAN, description: "Etiqueta RECRIAR", default: true },
    tagRound: { type: OptionType.BOOLEAN, description: "Etiqueta ROUND", default: true },
    tagGolpe: { type: OptionType.BOOLEAN, description: "Etiqueta ⚠ GOLPE? ou ⚠ HACK?", default: true },
    corPagar: { type: OptionType.STRING, description: "Cor da etiqueta PAGAR (ex: #23a55a)", default: "#23a55a", onChange: () => aplicarCores() },
    corTimer: { type: OptionType.STRING, description: "Cor da etiqueta PAGAR EM", default: "#f0b232", onChange: () => aplicarCores() },
    corAnalise: { type: OptionType.STRING, description: "Cor da etiqueta ANÁLISE", default: "#f0b232", onChange: () => aplicarCores() },
    corPix: { type: OptionType.STRING, description: "Cor da etiqueta PIX", default: "#00a8fc", onChange: () => aplicarCores() },
    corDuvida: { type: OptionType.STRING, description: "Cor da etiqueta DÚVIDA", default: "#5865f2", onChange: () => aplicarCores() },
    corReembolso: { type: OptionType.STRING, description: "Cor da etiqueta REEMBOLSO", default: "#c03537", onChange: () => aplicarCores() },
    corRv: { type: OptionType.STRING, description: "Cor da etiqueta RV", default: "#3ba55c", onChange: () => aplicarCores() },
    corRecriar: { type: OptionType.STRING, description: "Cor da etiqueta RECRIAR", default: "#e67e22", onChange: () => aplicarCores() },
    corRound: { type: OptionType.STRING, description: "Cor da etiqueta ROUND", default: "#9b59b6", onChange: () => aplicarCores() },
    corAlerta: { type: OptionType.STRING, description: "Cor do '!' e dos avisos", default: "#f23f43", onChange: () => aplicarCores() },

    tickets: {
        type: OptionType.BOOLEAN,
        description: "Mostrar tickets onde te marcaram",
        default: true
    },
    ticketCargos: {
        type: OptionType.BOOLEAN,
        description: "Tickets: contar também quando marcarem um cargo seu",
        default: true
    },
    ticketPalavras: {
        type: OptionType.STRING,
        description: "Nomes de canal que contam como ticket (separados por vírgula)",
        default: "ticket,suporte,reembolso,revisar,gestão,gestao"
    }
});

/* ================= tipos e estado ================= */
type Status = "pendente" | "ss" | "vencedor" | "wo";

interface Analise {
    channelId: string;
    guildId?: string;
    messageId: string;
    canal: string;
    pedidaEm: number;
    link?: string;
    pedidoPor?: string;
    status?: Status;
    entrouEm?: number;
    tela?: boolean;      // pediram tela, mas o meet ainda não foi criado
    decididaEm?: number; // quando virou SS / vitória / W.O.
}

interface Ticket {
    channelId: string;
    guildId?: string;
    messageId: string;
    canal: string;
    motivo?: string;
    hora: number;
}

interface Fila {
    duvida?: number;
    duvidaTxt?: string;                              // mensagem que virou dúvida (aparece no mouse)
    reembolso?: number;
    rv?: number;
    recriar?: number;
    round?: number;                                  // falaram de round (raund, rounde...)
    pixOk?: boolean;                                 // os 2 pagaram ou sala criada: não volta pra 0/2
    pix?: string;                                    // "1/2"
    resp?: number;                                   // última vez que você falou no canal
    vistos?: string[];                               // jogadores que apareceram na fila
    golpe?: string[];                                // desses, os marcados como golpe
    golpeOculto?: boolean;                           // você apagou o aviso nessa fila
    nome?: string;                                   // nome do canal quando a partida começou
    hist: Record<string, { img?: number; chave?: number; chaveTxt?: string; fim?: number; horaFim?: string; }>;
    // liberado = RV de quem perdeu: pode pagar na hora
    timer?: { inicio: number; autor: string; parado?: number; motivo?: string; liberado?: number; pelaHora?: string; };
    vencedor?: { ids: string[]; nome?: string; em: number; };   // "Vencedor definido!" do bot
    rvPor?: string;                                  // quem pediu o RV que vale
    marcado?: boolean;                               // te marcaram nessa aposta
    mencs?: number[];
    telaPor?: string[];                              // jogadores que pediram tela/análise nesta partida
    perdeuTela?: string[];                           // desses, os que pediram RV depois (perderam o direito de tela)
    liberou?: { por: string; em: number; };          // o adversário disse "pode pagar": liberou o pagamento do outro                                // quando te marcaram (as depois da sua última resposta contam para a sirene)
    jog?: string[];                                  // os 2 jogadores
    modo?: string;                                   // "1x1", "2x2"... (para a IA saber quais regras valem)
    gelo?: "infinito" | "normal";
    linha?: string;                                  // "3v3 Mobile ( Full Ump e Xm8 )"
    val?: number;                                    // "Recebe: R$ 2,00" do bot
    valEm?: number;                                  // hora do cartão de onde veio o valor (vale o mais novo)
    pagos?: string[];                                // "pago fulano" que o bot confirmou com ✔ (bot que só manda imagem)
    cobrar?: { c: number; em: number; };             // quanto cada um tem que pagar (centavos)
    jogo?: number;                                   // os dois pagaram: a partida começou nessa hora
    rec?: Record<string, Recebido>;                  // Pix confirmados pelo bot (por mensagem)
    recEm?: number;                                  // quando chegou o último Pix confirmado
    trocoOculto?: boolean;
    ini?: number;                                    // o canal virou essa partida nessa hora (as mensagens de antes são de outra)
    v?: { em: number; org: string; orgId: string; }; // você deu o comando de vitória: 1 partida
    pago?: { em: number; valor?: number; pix?: string; saindo?: boolean; timer?: boolean; conta?: string; };          // você marcou como pago
    erroPix?: string;                                // por que o último Pix não saiu
    dev?: Record<string, "saindo" | "pago" | "falhou">; // Pix de reembolso desta fila ("enviando" = ainda sem resposta do servidor)
    ultima?: number;                                 // última mensagem no canal
    bug?: number;                                    // "bugou", "sala bugada"...
    cancelar?: number;                               // pedido de cancelar
    golpeEm?: number;
    mesmaChave?: string;                             // quem mandou a mesma chave Pix de um suspeito
    bot?: boolean;                                   // o bot da fila mandou coisa de fila aqui (fila de verdade)
}

const comecou = (f: Fila) => { f.jogo ??= Date.now(); return true; };

/** fim do prazo de pagar: RV de quem perdeu libera na hora */
function fimDoPrazo(f: Fila): number {
    const prazo = (settings.store.tempoPagar || 3) * 60_000;
    return f.timer!.liberado ?? f.timer!.inicio + prazo;
}

/** quem ganhou: o bot disse, ou quem mandou print + chave */
const vencedores = (f: Fila) => [...(f.vencedor?.ids ?? []), ...(f.timer ? [f.timer.autor] : [])];

/** "Vencedor definido!" / "vencedor: fulano" / "Vencedor: @fulano" */
function vencedorDoBot(m: any, f: Fila): { ids: string[]; nome?: string; } | null {
    const raw = textoDasEmbeds(m) + "\n" + textoDosComponentes(m.components).join("\n");
    const i = raw.toLowerCase().search(/vencedor|ganhador|venceu/);
    if (i < 0) return null;
    const trecho = raw.slice(i, i + 400);
    const ids = [...new Set([...trecho.matchAll(/<@!?(\d{15,})>/g)].map(x => x[1]))];
    const nome = trecho.match(/(?:vencedor|ganhador)(?:\(es\)|es)?\s*[:\-–]\s*\**\s*@?([^\n*|·,<]{2,40})/i)?.[1]?.trim();
    if (!ids.length && nome) {
        // nome -> id: procura entre os jogadores que já apareceram na fila
        const alvo = nome.toLowerCase();
        for (const id of f.vistos ?? []) {
            const u: any = UserStore.getUser(id);
            const nomes = [u?.username, u?.globalName, u?.global_name].filter(Boolean).map((n: string) => n.toLowerCase());
            if (nomes.some(n => n === alvo || alvo.includes(n) || n.includes(alvo))) ids.push(id);
        }
    }
    return ids.length || nome ? { ids, nome } : null;
}

let analises: Analise[] = [];
let tickets: Ticket[] = [];
let filas: Record<string, Fila> = {};

let raiz: HTMLDivElement | null = null;
let estilo: HTMLStyleElement | null = null;
let observer: MutationObserver | null = null;
let verificador: ReturnType<typeof setInterval> | null = null;
let pagueAqui: ReturnType<typeof setInterval> | null = null;
let relogio: ReturnType<typeof setInterval> | null = null;
let agendado = false;
const logs: string[] = [];

/* ================= log ================= */
function log(msg: string, err?: unknown) {
    const linha = `${new Date().toLocaleTimeString("pt-BR")} ${msg}${err ? " :: " + ((err as any)?.stack ?? String(err)) : ""}`;
    logs.push(linha);
    if (logs.length > 150) logs.shift();
    if (err) console.error(TAG, msg, err); else console.log(TAG, msg);
}

function seguro<T extends (...a: any[]) => any>(nome: string, fn: T): T {
    return ((...a: any[]) => {
        try { return fn(...a); } catch (e) { log(`erro em ${nome}`, e); }
    }) as T;
}

/* ================= helpers de texto ================= */
const lista = (s: string) => s.split(",").map(p => p.trim().toLowerCase()).filter(Boolean);
const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "palavra": palavra inteira; "inicio": começo de palavra (reembols -> reembolso/reembolsa) */
function temPalavra(texto: string, palavras: string, modo: "palavra" | "inicio" = "palavra"): boolean {
    const t = texto.toLowerCase();
    return lista(palavras).some(p => {
        if (!/[\p{L}\p{N}]/u.test(p)) return t.includes(p); // ex: "?"
        const fim = modo === "palavra" ? "(?![\\p{L}\\p{N}])" : "";
        return new RegExp(`(?<![\\p{L}\\p{N}])${escapar(p)}${fim}`, "u").test(t);
    });
}

const limparTexto = (s: string) => s.toLowerCase()
    .replace(/<a?:\w+:\d+>|<@[!&]?\d+>|<#\d+>|https?:\/\/\S+/g, " ")
    .replace(/[^\p{L}\p{N}?\s]/gu, " ")
    .replace(/\s+/g, " ").trim();

// conversa entre jogadores (não conta como dúvida pro mediador)
const PAPO_JOGADOR = "rv,revanche,bora,go,gg,joga,jogar,x1,x2,2v2,1v1,entra,entrou,vem,vamo,vamos,aceita,topa,pronto,cadê,cade,paga,pagou,manda";

/**
 * Dúvida = pergunta para o mediador, mesmo sem "?".
 * - frase forte em qualquer lugar ("não entendi", "como funciona", "mediador", "cadê o adm") -> dúvida
 * - começa com palavra de pergunta ("como", "pode", "qual"...) e tem 2+ palavras -> dúvida
 * - termina com "?" e tem 3+ palavras, sem ser papo de jogador ("rv?", "bora?") -> dúvida
 */
function ehPergunta(texto: string): boolean {
    const t = limparTexto(texto);
    if (!t) return false;
    if (temPalavra(t, settings.store.duvidaFrases)) return true;

    const frases = texto.split(/[.!\n]+/).map(limparTexto).filter(Boolean);
    const inicio = lista(settings.store.duvidaComeco);
    const palavras = (f: string) => f.replace(/\?/g, " ").trim().split(/\s+/).filter(Boolean).length;
    if (frases.some(f => palavras(f) >= 2 && inicio.some(p => f.startsWith(p + " ") || f.startsWith(p + "?")))) return true;

    return frases.some(f => f.includes("?") && palavras(f) >= 3 && !temPalavra(f, PAPO_JOGADOR));
}

/** a mensagem é falando com outro jogador? (marca alguém ou responde a mensagem de outro jogador) */
function falandoComJogador(m: any): boolean {
    const eu = UserStore.getCurrentUser()?.id;
    const outro = (u: any) => u && !u.bot && u.id !== eu && u.id !== m.author?.id;
    if ((m.mentions ?? []).some(outro)) return true;
    return outro(m.referenced_message?.author);
}

function textoDasEmbeds(m: any): string {
    const partes: string[] = [];
    for (const e of m.embeds ?? []) {
        partes.push(e.title, e.rawTitle, e.description, e.rawDescription, e.author?.name, e.footer?.text);
        for (const f of e.fields ?? []) partes.push(f.name, f.value, f.rawName, f.rawValue);
    }
    return partes.filter(Boolean).join("\n");
}

function textoDosComponentes(lst: any[] | undefined, partes: string[] = []): string[] {
    for (const c of lst ?? []) {
        if (!c || typeof c !== "object") continue;
        for (const k of ["content", "label", "title", "description", "placeholder"])
            if (typeof c[k] === "string") partes.push(c[k]);
        textoDosComponentes(c.components, partes);
        if (c.accessory) textoDosComponentes([c.accessory], partes);
    }
    return partes;
}

function textoDaMensagem(m: any, soEmbed = settings.store.somenteEmbed): string {
    const partes = [textoDasEmbeds(m), ...textoDosComponentes(m.components)];
    if (!soEmbed) partes.unshift(m.content ?? "");
    return partes.filter(Boolean).join("\n");
}

function temImagem(m: any): boolean {
    const umaMsg = (x: any) => {
        if (!x) return false;
        const anexos = x.attachments ?? [];
        if (anexos.some((a: any) => (a.content_type ?? a.contentType ?? "").startsWith("image")
            || /\.(png|jpe?g|webp|gif|heic)(\?|$)/i.test(a.filename ?? a.url ?? ""))) return true;
        return (x.embeds ?? []).some((e: any) => e.type === "image");
    };
    // mensagem encaminhada: o print fica dentro do "snapshot"
    return umaMsg(m) || (m.message_snapshots ?? m.messageSnapshots ?? []).some((sn: any) => umaMsg(sn?.message ?? sn));
}

// chave pix: e-mail, CPF, CNPJ, celular ou chave aleatória
function cpfValido(d: string): boolean {
    if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
    const dig = (n: number) => {
        let s = 0;
        for (let i = 0; i < n; i++) s += +d[i] * (n + 1 - i);
        const r = (s * 10) % 11;
        return r === 10 ? 0 : r;
    };
    return dig(9) === +d[9] && dig(10) === +d[10];
}

// CNPJ numérico ou o novo alfanumérico (letras valem código - 48, igual à Receita)
function cnpjValido(c: string): boolean {
    c = c.toUpperCase();
    if (!/^[A-Z0-9]{12}\d{2}$/.test(c) || /^(\w)\1+$/.test(c)) return false;
    const val = (ch: string) => ch.charCodeAt(0) - 48;
    const dig = (n: number) => {
        const pesos = n === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
        let s = 0;
        for (let i = 0; i < n; i++) s += val(c[i]) * pesos[i];
        const r = s % 11;
        return r < 2 ? 0 : 11 - r;
    };
    return dig(12) === +c[12] && dig(13) === +c[13];
}

function celularValido(d: string): boolean {
    if (d.length === 13 && d.startsWith("55")) d = d.slice(2);
    return d.length === 11 && /^[1-9][1-9]9/.test(d);
}

/**
 * Chave pix de verdade (retorna o tipo, ou null):
 * e-mail, chave aleatória, CPF válido (com dígito verificador), celular válido.
 * Número solto qualquer (ID do jogo, ID da sala, senha) NÃO conta.
 */

function extrairChave(texto: string): Chave | null {
    const t = texto.toLowerCase();
    const email = t.match(/[\w.+-]+@[\w-]+(\.[\w-]+)*\.[a-z]{2,}/)?.[0];
    if (email) return { tipo: "e-mail", valor: email };
    const aleat = t.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0];
    if (aleat) return { tipo: "aleatória", valor: aleat };
    // mensagem falando de id/sala/senha: números ali são do jogo
    const ehDoJogo = /(?<![\p{L}])(id|sala|senha|uid|nick|rodada|kill|abate)(?![\p{L}])/u.test(t);
    const falaPix = /(?<![\p{L}])(pix|chave|cpf|cnpj|cel|celular|telefone|tel|zap|whats)(?![\p{L}])/u.test(t);
    // sem o número, a mensagem tem pouco texto? (chave costuma vir sozinha)
    const curta = (s: string) => t.replace(s, "").replace(/[^\p{L}]/gu, "").length <= 12;

    // CNPJ: 00.000.000/0000-00 ou 00000000000000; alfanumérico só com a pontuação (12.ABC.345/01DE-35)
    for (const x of texto.matchAll(/(?<![\w.])(\d{2}[-.,/ ]{0,3}\d{3}[-.,/ ]{0,3}\d{3}[-.,/ ]{0,3}\d{4}[-.,/ ]{0,3}\d{2}|[a-z0-9]{2}\.[a-z0-9]{3}\.[a-z0-9]{3}\/[a-z0-9]{4}-\d{2})(?!\.?\w)/gi)) {
        const c = x[1].replace(/[^a-z0-9]/gi, "").toUpperCase();
        if (cnpjValido(c) && !ehDoJogo && (falaPix || /cnpj/.test(t) || curta(x[1].toLowerCase()))) return { tipo: "cnpj", valor: c };
    }
    // CPF: 000.000.000-00 ou 00000000000 (com dígito verificador válido); aceita trocar os sinais: 000.000.000.00, 000 000 000 00
    for (const x of t.matchAll(/(?<![\d.])(\d{3}[-.,/ ]{0,3}\d{3}[-.,/ ]{0,3}\d{3}[-.,/ ]{0,3}\d{2})(?!\.?\d)/g)) {
        const d = x[1].replace(/\D/g, "");
        if (cpfValido(d) && !ehDoJogo && (falaPix || curta(x[1]))) return { tipo: "cpf", valor: d };
    }
    // celular: (11) 98765-4321 / 11 98765 4321 / 11987654321 / +55...
    for (const x of t.matchAll(/(?<![\d])((?:\+?55\s?)?\(?\d{2}\)?\s?9\d{4}[-\s]?\d{4})(?![\d])/g)) {
        const d = x[1].replace(/\D/g, "");
        if (celularValido(d) && !ehDoJogo && (falaPix || curta(x[1])))
            return { tipo: "celular", valor: "+55" + (d.length === 13 ? d.slice(2) : d) };
    }
    return null;
}

const chavePix = (texto: string) => extrairChave(texto)?.tipo ?? null;

// texto da mensagem + mensagens encaminhadas dentro dela
function textoComEncaminhadas(m: any): string {
    const partes: string[] = [m.content ?? ""];
    for (const s of m.message_snapshots ?? m.messageSnapshots ?? [])
        partes.push(s?.message?.content ?? "");
    return partes.filter(Boolean).join("\n");
}

/* ---------- janela do QR (qrJanela.ts) ---------- */
function abrirQr(chave: Chave, nome: string, valorFila: number | undefined, canalNome: string, channelId?: string) {
    abrirJanelaQr({
        chave, nome, valorFila, canalNome,
        tamanho: settings.store.tamanhoQr,
        pago: () => channelId ? filas[channelId]?.pago : undefined,
        marcarPago: channelId ? (v?: number) => marcarPago(channelId, v) : undefined,
        pagarCarteira: channelId ? (v: number) => {
            fecharQr();
            confirmarPix(ambiente, "PAGAR", { canal: channelId, nome: canalNome }, [{
                jogadorNome: nome || "Jogador", chave: chave.valor!, chaveTipo: chave.tipo, valorCents: Math.round(v * 100)
            }]).catch(e => log("erro na carteira", e));
        } : undefined,
        log
    });
}

function BotaoQr({ message, chave }: { message: any; chave: Chave; }) {
    const canal: any = ChannelStore.getChannel(message.channel_id);
    const nome = message.author?.bot ? "" : (message.author?.globalName ?? message.author?.username ?? "");
    const clicar = () => {
        // valor da fila: o "R$ 3,20" da embed do bot; senão o valor no nome do canal
        let valor: number | undefined;
        const doBot = message.author?.bot ? textoDasEmbeds(message).match(/R\$\s*(\d+(?:\.\d{3})*),(\d{2})/) : null;
        const v = doBot ? [, doBot[1].replace(/\./g, ""), doBot[2]] : canal?.name?.match(VALOR_RE);
        if (v) valor = parseFloat(`${v[1]}.${v[2]}`) || undefined;
        abrirQr(chave, nome, valor, canal?.name ?? "", message.channel_id);
    };
    return React.createElement("button", { className: "pm-vitoria pm-qrbt", onClick: clicar }, "▦ QR Pix");
}

function ehDoBot(author: any): boolean {
    if (!author?.bot) return false;
    const alvo = settings.store.nomeDoBot.toLowerCase().trim();
    return !!alvo && [author.username, author.global_name, author.globalName]
        .filter(Boolean).some((n: string) => n.toLowerCase().includes(alvo));
}

// "4-00-822" / "pagar-2 00-782" / "pagar-1,50" -> R$ 2,00
const VALOR_RE = /(\d+)\D{1,3}(\d{2})(?:\D{1,3}\d+)?\D*$/;
function valorDoCanal(nome: string): string {
    const m = nome.match(VALOR_RE);
    return m ? `R$ ${m[1]},${m[2]}` : nome;
}

// textos que o bot manda em canal de fila (se aparecer, o canal é fila mesmo sem valor no nome)
const BOT_FILA_RE = /pagamento confirmado|valor da fila|chave pix|call (j[aá] )?criada|a sala foi criada|sala criada|partida confirmada|o vencedor recebe|sala liberada|fila fechada|partida iniciando|vencedor definido|jogadores confirmados/;

/** canal de conversa/comando: nunca é fila, mesmo se um bot mandar coisa de fila ali */
function canalNaoFila(canal: any): boolean {
    const nome: string = (canal?.name ?? "").toLowerCase();
    return lista(settings.store.canaisNaoFila).some(p => nome.includes(p));
}

// nome de fila: "2-00-822", "pagar-2 00-945" (valor + número da partida no fim)
const FILA_NOME_RE = /\d+\D{1,3}\d{2}\D{1,3}\d+\D*$/;

// só o valor da aposta, sem número de partida: "💵 2,00", "R$ 10,00"
const SO_VALOR_RE = /^[^\p{L}\p{N}]*(r\$)?\s*\d{1,4}[.,-]\d{2}[^\p{L}\p{N}]*$/u;

// "pagar-6,00": o bot tira o número da partida e deixa só o valor
const SO_PAGAR_RE = /^[^\p{L}\p{N}]*pag\p{L}*\D*\d{1,4}[-., ]\d{2}[^\p{L}\p{N}]*$/iu;
/** nome que identifica a partida: "partida-123" que virou "pagar-6,00" continua sendo a 123 */
const nomeDaPartida = (atual: string | undefined, novo: string) => atual && SO_PAGAR_RE.test(novo) ? atual : novo;

/** o nome do canal tem cara de fila? ("sua-partida-aqui" e "2-win-7-no-px20-00h" não) */
function nomeDeFila(nome: string): boolean {
    nome = nome.toLowerCase();
    if (lista(settings.store.ticketPalavras).some(p => nome.includes(p))) return false;
    const temNumero = /\d{2,}\D*$/.test(nome); // termina com o número da partida
    return FILA_NOME_RE.test(nome)
        || SO_VALOR_RE.test(nome) || SO_PAGAR_RE.test(nome)
        || (temNumero && ["pagar", "partida", ...lista(settings.store.filaPalavras)].some(p => nome.includes(p)))
        || /^\W*fila\b.*\d+\W*$/u.test(nome); // "fila • (Full Ump Xm8)-266" (não pega fila-de-controle)
}

function ehFila(canal: any): boolean {
    const nome: string = (canal?.name ?? "").toLowerCase();
    if (!nome) return false;
    if (canalNaoFila(canal)) return false;
    if (filas[canal.id]?.bot) return true; // o bot já mostrou que é fila
    return nomeDeFila(nome);
}

/** análise só existe em partida: #comandos, chat e ticket não contam, mesmo com call ou meet */
function ehPartida(canal: any): boolean {
    const nome: string = (canal?.name ?? "").toLowerCase();
    if (!nome || canalNaoFila(canal) || lista(settings.store.ticketPalavras).some(p => nome.includes(p))) return false;
    return ehFila(canal) || /\d/.test(nome);
}

/** quem só pediu tela (sem meet) fica no fim */
const ordenadas = () => [...analises].sort((a, b) => +!!a.tela - +!!b.tela || a.pedidaEm - b.pedidaEm);
const hora = (t: number) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const mmss = (ms: number) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, ...filhos: (Node | string | null | undefined | false)[]) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.append(...filhos.filter((f): f is Node | string => f != null && f !== false));
    return e;
}

/* ================= salvar ================= */
async function salvar() {
    if (!carregado) return;
    try { await DataStore.set(STORE_KEY, analises); } catch (e) { log("erro ao salvar análises", e); }
}
async function salvarTickets() {
    if (!carregado) return;
    try { await DataStore.set(TICKET_KEY, tickets); } catch (e) { log("erro ao salvar tickets", e); }
}
let salvarFilasT: ReturnType<typeof setTimeout> | null = null;
function salvarFilas() {
    if (!carregado) return;
    if (salvarFilasT) clearTimeout(salvarFilasT);
    salvarFilasT = setTimeout(() => DataStore.set(FILA_KEY, filas).catch(e => log("erro ao salvar filas", e)), 500);
}

/* ================= análises ================= */
const STATUS_TEXTO: Record<Status, string> = { pendente: "ANÁLISE", ss: "SS", vencedor: "VENCEDOR", wo: "W.O." };

function adicionar(a: Analise) {
    if (analises.some(x => x.channelId === a.channelId)) return;
    analises.push(a);
    log(`análise pedida em #${a.canal}`);
    salvar(); atualizar();
}

function concluir(channelId: string) {
    analises = analises.filter(a => a.channelId !== channelId);
    salvar(); atualizar();
}

function marcarEntrou(channelId: string) {
    const a = analises.find(x => x.channelId === channelId);
    if (!a) return;
    a.entrouEm = Date.now();
    log(`entrou na call de #${a.canal}`);
    salvar(); atualizar();
}

function mudarStatus(channelId: string, s: Status) {
    const a = analises.find(x => x.channelId === channelId);
    if (!a) return;
    a.status = s;
    a.decididaEm = Date.now();
    log(`#${a.canal} -> ${s}`);
    historico.decisoes.push({ canal: a.canal, status: s, em: Date.now() });
    salvarHistorico();
    salvar(); atualizar();
}

function irPara(guildId: string | undefined, channelId: string, messageId?: string) {
    NavigationRouter.transitionTo(`/channels/${guildId ?? "@me"}/${channelId}${messageId ? "/" + messageId : ""}`);
}

function linksDaMensagem(m: any): string[] {
    const links: string[] = [];
    const varrer = (lst: any[] | undefined) => {
        for (const c of lst ?? []) {
            if (!c || typeof c !== "object") continue;
            if (typeof c.url === "string") links.push(c.url);
            varrer(c.components);
            if (c.accessory) varrer([c.accessory]);
        }
    };
    varrer(m.components);
    for (const e of m.embeds ?? []) if (typeof e.url === "string") links.push(e.url);
    links.push(...(textoDaMensagem(m, false).match(/https?:\/\/[^\s<>()]+/gi) ?? []));
    return [...new Set(links)];
}

function pedidoPor(m: any): string | undefined {
    const txt = textoDasEmbeds(m) + "\n" + textoDosComponentes(m.components).join("\n");
    const achou = txt.match(/pedid[ao] por\s*:?\s*(<@!?(\d+)>|@?\S+)/i);
    if (!achou) return;
    if (achou[2]) {
        const u: any = UserStore.getUser(achou[2]);
        return u?.globalName ?? u?.username ?? achou[2];
    }
    return achou[1].replace(/^@/, "");
}

function abrirLink(url: string) {
    const d = url.match(/discord(?:app)?\.com(\/channels\/[\w@]+\/\d+(?:\/\d+)?)/);
    if (d) return NavigationRouter.transitionTo(d[1]);
    const normal = () => VencordNative.native.openExternal(url);
    if (minhaConta() !== CONTA_MEET || !settings.store.dividirMeet || !/^https:\/\/meet\.google\.com\//.test(url) || !(Native as any)?.abrirMeet) return normal();
    const ativos = analises.map(a => a.link ?? "").filter(l => /meet\.google\.com\//.test(l));
    Native.abrirMeet(url, settings.store.monitorAnalise || 0, ativos, settings.store.perfilChrome ?? "").then(ok => { if (!ok) normal(); }, e => { log("erro ao dividir o Meet", e); normal(); });
}

function processarAnalise(message: any) {
    const texto = textoDaMensagem(message).toLowerCase();
    // "call criada" e link do meet mandado por qualquer bot, ou por você, sempre contam: cada org tem o seu bot
    const ehCall = message.author?.bot && /call\s+(j[aá]\s+)?criada/.test(texto)
        || (message.author?.bot || message.author?.id === minhaConta()) && linksDaMensagem(message).some(l => /meet\.google\.com\/[a-z]{3}-[a-z]{4}-/i.test(l));
    if (!ehCall && settings.store.somenteBot && !ehDoBot(message.author)) return;
    const channelId = message.channel_id;

    const fim = lista(settings.store.palavrasConcluir);
    if (fim.length && fim.some(p => texto.includes(p))) {
        if (analises.some(a => a.channelId === channelId)) concluir(channelId);
        return;
    }
    // "Call criada" e "Call já criada" sempre contam, além do que estiver na configuração
    if (!ehCall && !lista(settings.store.palavras).some(p => texto.includes(p))) return;
    if (!ehPartida(ChannelStore.getChannel(channelId))) return;
    pedirAnalise(message, pedidoPor(message));
}

function pedirAnalise(message: any, por?: string, tela = false) {
    const channelId = message.channel_id;
    // pediram análise -> o prazo de pagar daquele canal para
    const f = filas[channelId];
    if (f?.timer && !f.timer.parado) {
        f.timer.parado = Date.now();
        log(`prazo parado: análise/call criada em ${channelId}`);
        salvarFilas(); agendarMarcacao();
    }

    const links = linksDaMensagem(message);
    const link = links.find(l => /meet\.google|discord(app)?\.com\/channels|zoom\.us/i.test(l)) ?? links[0];

    const existente = analises.find(a => a.channelId === channelId);
    if (existente?.tela && !tela) {
        // o meet foi criado: TELA vira ANÁLISE e entra na ordem
        delete existente.tela;
        existente.link ??= link;
        existente.pedidaEm = Date.now();
        salvar(); atualizar();
        return;
    }
    if (existente) {
        if (!existente.link && link) { existente.link = link; salvar(); atualizar(); }
        return;
    }
    const canal = ChannelStore.getChannel(channelId);
    adicionar({
        channelId,
        guildId: message.guild_id ?? canal?.guild_id,
        messageId: message.id,
        canal: canal?.name ?? channelId,
        pedidaEm: message.timestamp ? Date.parse(message.timestamp) || Date.now() : Date.now(),
        link,
        pedidoPor: por,
        ...(tela ? { tela } : {})
    });
}

/** nome da pessoa; com o servidor, o apelido que ela usa nele */
const nomeDe = (id: string, guildId?: string): string | undefined => {
    const u: any = UserStore.getUser(id);
    return (guildId && GuildMemberStore.getNick(guildId, id)) || (u?.globalName ?? u?.username);
};

/* ================= fila: dúvida, reembolso, rv, pix, tempo ================= */
/** cartão do bot: quanto o vencedor recebe e quem são os 2 jogadores */
function lerCartao(m: any, f: Fila, canal: any): boolean {
    let mudou = false;
    // sempre o cartão mais novo: no tópico reaproveitado, o valor da partida anterior não pode ficar preso
    const x = RECEBE_RE.exec(textoDaMensagem(m, false));
    const quando = m.timestamp ? Date.parse(m.timestamp) || Date.now() : Date.now();
    if (x && quando >= (f.valEm ?? 0)) {
        const v = parseFloat(x[1].replace(/\./g, "").replace(",", "."));
        if (v !== f.val) { if (f.val) log(`#${canal?.name}: valor da fila mudou de ${f.val} para ${v} (cartão novo)`); f.val = v; mudou = true; }
        f.valEm = quando;
    }
    if (!f.modo || !f.gelo) {
        const t = lerModo(textoDoBot(m));
        if (!f.modo && t.modo) { f.modo = t.modo; f.linha = t.linha; mudou = true; }
        if (!f.gelo && t.gelo) { f.gelo = t.gelo; mudou = true; }
    }
    if (!f.jog) {
        const ids = idsDaMensagem(m).filter(id => id !== minhaConta() && id !== m.author.id && !(UserStore.getUser(id) as any)?.bot);
        const nomes = ids.map(id => { const u = (m.mentions ?? []).find((y: any) => y?.id === id); return nomeDe(id, canal?.guild_id) ?? u?.global_name ?? u?.username; }).filter(Boolean);
        if (nomes.length >= 2) { f.jog = nomes.slice(0, 2); mudou = true; }
    }
    return mudou;
}
/** comando de vitória dessa org ("Quebrada=!v" na configuração); as outras usam o padrão (.v) */
function comandoVitoria(guildId?: string): string {
    const padrao = (settings.store.textoVitoria || ".v").trim();
    if (!guildId) return padrao;
    const nome = String(GuildStore.getGuild(guildId)?.name ?? "").toLowerCase();
    for (const par of String(settings.store.vitoriaPorOrg ?? "").split(/[,;\n]/)) {
        const i = par.lastIndexOf("=");
        const quem = par.slice(0, i).trim().toLowerCase(), cmd = par.slice(i + 1).trim();
        if (i < 1 || !quem || !cmd) continue;
        if (quem === guildId || nome.includes(quem)) return cmd;
    }
    return padrao;
}

/** grava o comando dessa org (pelo ID); "" = volta ao padrão */
function salvarVitoriaDaOrg(guildId: string, cmd: string) {
    const nome = String(GuildStore.getGuild(guildId)?.name ?? "").toLowerCase();
    // tira o que já valia para essa org (pelo ID ou por pedaço do nome)
    const outros = String(settings.store.vitoriaPorOrg ?? "").split(/[,;\n]/).map(x => x.trim()).filter(par => {
        const i = par.lastIndexOf("="), quem = par.slice(0, i).trim().toLowerCase();
        return i >= 1 && quem && quem !== guildId && !nome.includes(quem);
    });
    const padrao = (settings.store.textoVitoria || ".v").trim();
    if (cmd && cmd !== padrao) outros.push(`${guildId}=${cmd.replace(/[,;=]/g, "")}`);
    settings.store.vitoriaPorOrg = outros.join(", ");
    showToast({ text: `${GuildStore.getGuild(guildId)?.name ?? "Org"}: vitória com ${comandoVitoria(guildId)}`, variant: "success" });
}

const menuOrg: NavContextMenuPatchCallback = (children, { guild }: any) => {
    if (!guild?.id) return;
    const atual = comandoVitoria(guild.id), padrao = (settings.store.textoVitoria || ".v").trim();
    children.push(React.createElement(Menu.MenuItem, {
        id: "pm-vitoria-org", label: `Trocar comando de vitória (${atual})`,
        action: () => configurarVitoria(guild.name, atual, padrao, cmd => salvarVitoriaDaOrg(guild.id, cmd))
    }));
    const min = minutosWo(guild.id);
    children.push(React.createElement(Menu.MenuItem, { id: "pm-wo-org", label: `Tempo do aviso de W.O. (${min} min)` },
        ...[2, 3, 5, 10, 15].map(x => React.createElement(Menu.MenuItem, { id: `pm-wo-${x}`, key: x, label: `${x === min ? "✓ " : ""}${x} min`, action: () => salvarWoDaOrg(guild.id, x) }))));
};

function ehVitoria(m: any): boolean {
    const guild = (ChannelStore.getChannel(m.channel_id) as any)?.guild_id ?? m.guild_id;
    const cmd = comandoVitoria(guild).toLowerCase(), dito = (m.content ?? "").trim().toLowerCase();
    return dito === cmd || dito.startsWith(cmd + " ");
}

/* Bots que confirmam o Pix só com imagem (ex: Quebrada AutoMed): o jogador escreve "pago Fulano" e o bot reage com ✔ */
const PAGO_RE = /^\s*(pago|paguei|pg|pix feito)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(pago|paguei|pg)\s*$/iu; // "pago Fulano" ou "Fulano pg"
const COBRANCA_RE = /como confirmar (o )?seu pagamento|valor a ser pago/i; // cartão que esse bot manda quando a partida fecha
const ENCERRANDO_RE = /partida est[aá] sendo encerrad|a partida foi encerrad|partida encerrada/i; // bot avisando que a partida acabou -> limpa o canal
const SALA_RE = /pagamento confirmado|sala (foi )?(criada|liberada|iniciada)|partida iniciando/i;
const CHECK_RE = /check|certo|confirm|verific|aprov|✅|✔|☑/i;
const ditos = new Map<string, string>(); // mensagem "pago ..." -> quem disse que pagou

const dissePago = (m: any) => !m.author?.bot && (PAGO_RE.test(m.content ?? "") || temImagem(m));
/** comprovante em imagem fica sem texto: "id:" */
const quemPagou = (m: any) => `${m.author?.id}:${PAGO_RE.test(m.content ?? "") ? limparTexto(m.content) : ""}`;
const textoDoBot = (m: any) => [m.content, textoDasEmbeds(m), ...textoDosComponentes(m.components)].join("\n");
function anotarPago(m: any) {
    if (!dissePago(m)) return;
    ditos.set(m.id, quemPagou(m));
    if (ditos.size > 300) ditos.delete(ditos.keys().next().value!);
}
function confirmarPago(channelId: string, dito: string) {
    const canal: any = ChannelStore.getChannel(channelId);
    if (!canal || ignorado(canal.guild_id) || !ehFila(canal)) return;
    const f: Fila = filas[channelId] ??= { hist: {}, nome: canal.name };
    // o mesmo pagamento não conta duas vezes, nem a imagem e o "pago" da mesma pessoa
    const dono = dito.split(":")[0] + ":";
    if (f.pixOk || f.pagos?.some(p => p === dito || p.startsWith(dono) && (p === dono || dito === dono))) return;
    (f.pagos ??= []).push(dito);
    f.bot = true;
    if (f.pagos.length >= 2) { f.pixOk = comecou(f); delete f.pix; delete f.reembolso; } else f.pix = "1/2";
    log(`#${canal.name}: Pix confirmado pelo ✔ do bot (${f.pagos.length}/2)`);
    salvarFilas(); agendarMarcacao();
}
/** o bot renomeia o tópico logo depois de cobrar: o que ele já tinha dito continua valendo */
function filaNova(antes: Fila | undefined, dados: Partial<Fila>): Fila {
    const { cobrar, modo, gelo, linha, val, jog } = antes ?? {};
    return { hist: {}, ...(cobrar && !antes?.v && !antes?.pago && Date.now() - cobrar.em < 10 * 60_000 ? { cobrar, modo, gelo, linha, val, jog } : {}), ...dados };
}

function imagemDoBot(m: any): string | undefined {
    const achar = (l: any[] | undefined): string | undefined => {
        for (const c of l ?? []) {
            const x = [c?.media, ...(c?.items ?? []).map((i: any) => i?.media)].find(i => i?.url);
            const u = x?.url ?? achar(c?.components);
            if (u) return u;
        }
    };
    const e = m.embeds?.[0]?.image;
    return m.attachments?.find((a: any) => /^image/.test(a.content_type ?? a.contentType ?? ""))?.url ?? e?.proxy_url ?? e?.proxyURL ?? e?.url ?? achar(m.components);
}

/** quem pagou a mais ou a menos. Sem a cobrança do bot, compara os dois jogadores */
function trocoDaFila(f: Fila) {
    if (!f.rec || !settings.store.tagTroco || f.trocoOculto) return [];
    const lista = Object.values(f.rec), ref = f.cobrar?.c ?? referencia(lista);
    return ref ? diferencas(lista, ref).map(x => ({ ...x, ref })) : [];
}
const textoTroco = (x: { nome: string; pagou: number; dif: number; ref: number; }) =>
    `${x.nome} pagou ${dinheiro(x.pagou)}, era ${dinheiro(x.ref)} (${x.dif > 0 ? "+" : "−"}${reais(Math.abs(x.dif) / 100)})`;

function anotarRecebido(channelId: string, msgId: string, r: Recebido) {
    const f = filas[channelId];
    if (!f) return;
    if (r.pix === "2/2") { f.pixOk = comecou(f); delete f.pix; } else if (r.pix && !f.pixOk) f.pix = r.pix;
    (f.rec ??= {})[msgId] = r;
    f.recEm = Date.now();
    delete f.trocoOculto; // pagamento novo: mostra a diferença de novo
    if (f.cobrar && r.cents !== f.cobrar.c) log(`#${f.nome}: ${r.nome ?? "jogador"} pagou ${dinheiro(r.cents)}, era ${dinheiro(f.cobrar.c)}`);
    salvarFilas(); agendarMarcacao();
}
const imagensLidas = new Set<string>();
/** quanto cobraram e quanto cada um pagou: no texto do bot ou na imagem (Quebrada AutoMed) */
function conferirRecebido(m: any, f: Fila) {
    const t = textoDoBot(m), c = lerCobranca(t);
    if (c) f.cobrar = { c, em: Date.now() };
    const r = lerRecebido(t);
    if (r) { anotarRecebido(m.channel_id, m.id, r); return; }
    if (f.v || f.vencedor || !settings.store.lerImagemPix || !(Native as any)?.lerImagem) return;
    const url = imagemDoBot(m);
    // o bot edita o cartão (aguardando -> confirmado): imagem nova é lida de novo
    if (!url || imagensLidas.has(m.id + url)) return;
    imagensLidas.add(m.id + url);
    if (imagensLidas.size > 500) imagensLidas.delete(imagensLidas.values().next().value!);
    Native.lerImagem(url).then((lido: string) => {
        const cobrou = lerCobranca(lido);
        if (cobrou && filas[m.channel_id]) filas[m.channel_id].cobrar = { c: cobrou, em: Date.now() };
        const x = lerRecebido(lido, true);
        if (x) anotarRecebido(m.channel_id, m.id, x);
        else if (/pix confirmado|pagamento aprovado/i.test(lido)) log(`#${filas[m.channel_id]?.nome}: Pix confirmado na imagem, mas não deu para ler o valor`);
    }).catch((e: unknown) => log("erro ao ler imagem do Pix", e));
}

/** fila que acabou de abrir ("fila・(Full Ump Xm8)-649"): ninguém pagou ainda */
function abriuFila(canal: any, cobrou = false) {
    if (!canal?.guild_id || ignorado(canal.guild_id) || !/^[^\p{L}\p{N}]*fila(?![\p{L}\p{N}]).*\d+\D*$/iu.test(canal.name ?? "") || !ehFila(canal)) return;
    const f: Fila = filas[canal.id] ??= { hist: {}, nome: canal.name };
    if (f.pix || f.pixOk || f.pagos || f.v || f.vencedor || f.pago) return;
    const inicio = f.ini ?? Number(BigInt(canal.id) >> 22n) + 1420070400000;
    if (!cobrou && Date.now() - inicio > 15 * 60_000) return; // já estava rolando: não dá para saber
    f.pix = "0/2";
    f.ultima ??= Date.now();
    salvarFilas(); agendarMarcacao();
}

/** .v dado no celular ou em outro PC sem o plugin: conta quando a fila é aberta aqui (só lê o que o Discord já carregou) */
function recuperarVitoria(channelId: string, msgs: any[]) {
    const canal: any = ChannelStore.getChannel(channelId);
    if (!canal?.guild_id || ignorado(canal.guild_id) || !ehFila(canal)) return;
    const f: Fila = filas[channelId] ?? { hist: {}, nome: canal.name };
    // canal fixo usado em várias partidas: sem saber quando esta começou, não dá para saber de qual é o .v
    const nasceu = Number(BigInt(channelId) >> 22n) + 1420070400000;
    if (f.v || !f.ini && Date.now() - nasceu > 86_400_000) return;
    const lst = msgs.map(m => ({ m, t: new Date(m.timestamp).getTime() })).filter(x => x.t >= (f.ini ?? 0)).sort((a, b) => a.t - b.t);
    const v = lst.find(x => x.m.author?.id === minhaConta() && ehVitoria(x.m));
    if (!v) return;
    for (const { m } of lst) if (m.author?.bot) lerCartao(m, f, canal);
    filas[channelId] = f;
    f.ultima ??= lst.at(-1)!.t;
    f.v = { em: v.t, ...orgDe(canal.guild_id) };
    contarPartida(channelId);
    salvarFilas(); agendarMarcacao();
}
function processarFila(m: any) {
    const canal: any = ChannelStore.getChannel(m.channel_id);
    // o bot avisou que a partida está sendo encerrada: limpa todas as etiquetas do canal
    if (m.author?.bot && ENCERRANDO_RE.test(textoDoBot(m))) { fecharCanal(m.channel_id, "partida encerrada"); return; }
    if (!ehFila(canal)) {
        // canal com nome diferente, mas o bot está mandando coisa de fila -> passa a contar
        const t = (textoDasEmbeds(m) + "\n" + textoDosComponentes(m.components).join("\n")).toLowerCase();
        // só canal com número no nome (partida); canal de chat/comandos não vira fila
        if (!m.author?.bot || !canal || !/\d/.test(canal.name ?? "") || !BOT_FILA_RE.test(t)) return;
        log(`#${canal.name} reconhecido como fila pelo bot`);
    }
    const eu = UserStore.getCurrentUser()?.id;
    const autor = m.author;
    if (!autor) return;
    const agora = m.timestamp ? Date.parse(m.timestamp) || Date.now() : Date.now();
    // tópico fechou e abriu de novo: o que foi dito antes do fechamento é de outra fila
    if (topicoFechou[m.channel_id] && agora < topicoFechou[m.channel_id]) return;
    // canal reaproveitado para outra partida (número mudou)? começa do zero
    if (canal && filas[m.channel_id]?.nome && numeroDaFila(filas[m.channel_id].nome!) !== numeroDaFila(nomeDaPartida(filas[m.channel_id].nome, canal.name))) {
        contarPartida(m.channel_id);
        agendarConversa(m.channel_id, 0);
        filas[m.channel_id] = filaNova(filas[m.channel_id], { ini: agora });
    }
    // a partida acabou (paga, .v, SS...) faz tempo e chegou mensagem do bot ou de jogador que não estava nela: é outra partida no mesmo tópico
    const acabou = terminouEm(m.channel_id);
    if (acabou && autor.id !== eu && (autor.bot || !filas[m.channel_id]?.hist[autor.id]) && agora - acabou > 30 * 60_000) partidaNova(m.channel_id, "mensagem nova 30 min depois que a partida acabou", agora - 1000);
    // o bot mandou o cartão de cobrança de novo: é outra partida no mesmo tópico (mesmo sem fechar nem mudar o número)
    const velha = filas[m.channel_id];
    if (velha && autor.bot && COBRANCA_RE.test(textoDoBot(m))) {
        const ultimoUso = Math.max(velha.pago?.em ?? 0, velha.v?.em ?? 0, velha.timer?.inicio ?? 0, velha.vencedor?.em ?? 0, velha.cobrar?.em ?? 0);
        // já tinha partida rolando/paga antes deste cartão (e não é o mesmo cartão chegando de novo)
        if (ultimoUso && ultimoUso < agora - 60_000 && agora > (velha.ini ?? 0) + 60_000) {
            log(`#${canal?.name}: cartão de cobrança novo -> outra partida no mesmo tópico, fila zerada`);
            contarPartida(m.channel_id);
            agendarConversa(m.channel_id, 0);
            filas[m.channel_id] = filaNova(undefined, { ini: agora, nome: canal?.name });
            limparResto(m.channel_id, agora);
        }
    }
    // mensagem de antes desta fila começar (história da partida anterior carregando): não conta
    if (filas[m.channel_id]?.ini && agora < filas[m.channel_id].ini! - 1000) return;
    const f: Fila = filas[m.channel_id] ??= { hist: {}, ...(topicoFechou[m.channel_id] ? { ini: topicoFechou[m.channel_id] } : {}) };
    if (canal?.name) f.nome = nomeDaPartida(f.nome, canal.name);
    let mudou = false;
    if (agora > (f.ultima ?? 0)) f.ultima = agora;

    if (autor.bot && lerCartao(m, f, canal)) mudou = true;
    if (autor.bot) conferirRecebido(m, f);
    // o tópico pode ser antigo: o que vale é o bot ter trocado o nome (tipo 4) ou cobrado agora
    abriuFila(canal, m.type === 4 || !!autor.bot && COBRANCA_RE.test(textoDoBot(m)));
    anotarPago(m);
    // aposta em que te marcaram (conta uma vez por partida)
    if (eu && canal && !f.marcado && autor.id !== eu && (m.mentions ?? []).some((u: any) => (u?.id ?? u) === eu)) {
        f.marcado = true;
        mudou = true;
        historico.marcadas.push({ channelId: canal.id, canal: canal.name, valor: valorDaFila(canal.id, canal.name), em: agora, ...orgDe(canal.guild_id) });
        salvarHistorico();
    }

    // te marcaram X vezes sem você responder: sirene (só mensagem nova, não as que carregam ao abrir)
    const x = settings.store.sireneMarcacao ? Number(settings.store.sireneMarcacoes) || 3 : 0;
    if (x > 0 && eu && canal && autor.id !== eu && !autor.bot && Date.now() - agora < 120_000 && (m.mentions ?? []).some((u: any) => (u?.id ?? u) === eu)) {
        f.mencs = [...(f.mencs ?? []).filter(t => t > (f.resp ?? 0) && t !== agora), agora].slice(-30);
        mudou = true;
        if (f.mencs.length % x === 0) {
            sirene();
            showToast({ text: `#${canal.name}: te marcaram ${f.mencs.length}x sem resposta`, variant: "critical" });
            try { new Notification(`Te marcaram ${f.mencs.length}x`, { body: `#${canal.name} · ${GuildStore.getGuild(canal.guild_id)?.name ?? ""}` }); } catch { }
            log(`#${canal.name}: ${f.mencs.length} marcações sem resposta -> sirene`);
        }
    }

    // jogador marcado como golpe apareceu nessa fila?
    const eu0 = UserStore.getCurrentUser()?.id;
    for (const id of idsDaMensagem(m)) {
        if (id === eu0) continue;
        f.vistos ??= [];
        if (!f.vistos.includes(id)) { f.vistos.push(id); mudou = true; }
        if (golpistas[id] && !(f.golpe ??= []).includes(id)) {
            f.golpe.push(id);
            f.golpeEm = agora;
            log(`#${canal?.name}: jogador marcado como golpe na fila (${golpistas[id].nome})`);
            mudou = true;
        }
    }

    // mensagens do bot: PIX 1/2
    if (autor.bot) {
        const t = (textoDasEmbeds(m) + "\n" + textoDosComponentes(m.components).join("\n")).toLowerCase();
        if (!f.bot && BOT_FILA_RE.test(t)) { f.bot = true; mudou = true; }
        const setarPix = (novo: string | undefined) => {
            if (f.pix === novo) return;
            f.pix = novo;
            mudou = true;
        };
        // sempre 2 jogadores pagam
        if (t.includes("pagamento confirmado")) {
            // "Falta confirmar" = só um pagou; senão os dois pagaram
            const falta = /falta confirmar|ainda n[ãa]o confirmou/.test(t);
            setarPix(falta ? "1/2" : undefined);
            // os 2 pagaram -> pedido de reembolso não vale mais
            if (!falta && f.reembolso) {
                delete f.reembolso;
                log(`#${canal?.name}: os 2 pagaram, REEMBOLSO removido`);
                mudou = true;
            }
        } else if (!f.pix && !f.pixOk && !/confirma[çc][ãa]o do mediador|n[ãa]o encontrad|recebeu esse pagamento/.test(t)
            && /precisam pagar|precisa pagar|aguardando pagamento|valor da fila[\s\S]*chave pix|chave pix[\s\S]*valor da fila/.test(t)) {
            // bot pediu o pagamento no começo da fila e ninguém pagou ainda
            setarPix("0/2");
        }
        if (t.includes("pagamento confirmado") && !/falta confirmar|ainda n[ãa]o confirmou/.test(t)) f.pixOk = comecou(f);

        // "Vencedor definido!": guarda quem ganhou (RV dele não vale; se já mandou a chave, começa o prazo)
        if (/vencedor definido|vencedor\s*:|ganhador\s*:|venceu a partida|vit[óo]ria definida/.test(t)) {
            const v = vencedorDoBot(m, f);
            if (v && (JSON.stringify(v.ids) !== JSON.stringify(f.vencedor?.ids) || v.nome !== f.vencedor?.nome)) {
                f.vencedor = { ...v!, em: agora };
                log(`#${canal?.name}: vencedor definido pelo bot (${v!.nome ?? v!.ids.join(",")})`);
                mudou = true;
                const comChave = v!.ids.find(id => f.hist[id]?.chave);
                if (comChave && !f.timer && !f.pago && !analises.some(a => a.channelId === m.channel_id)) {
                    const u: any = UserStore.getUser(comChave);
                    f.timer = {
                        inicio: agora, autor: comChave,
                        motivo: `Bot definiu ${u?.globalName ?? u?.username ?? v!.nome ?? "o vencedor"} + chave (${f.hist[comChave].chaveTxt})`
                    };
                    contarDaPartida(f);
                    if (f.rvPor && f.rvPor !== comChave) f.timer.liberado = agora;
                }
            }
        }

        // sala criada/iniciada: pagamento já resolvido e RECRIAR atendido
        if (/a sala foi criada|sala criada|sala liberada|sala iniciada|iniciando a partida|partida iniciando/.test(t)) {
            if (!f.pixOk) { f.pixOk = comecou(f); mudou = true; }
            if (f.pix) setarPix(undefined);
            // só sala criada DEPOIS do pedido; o bot edita o card antigo ("3/8 jogadores") e isso não conta
            if (f.recriar && agora > f.recriar) { delete f.recriar; mudou = true; log(`#${canal?.name}: sala criada, RECRIAR removido`); }
        }
        if (mudou) { salvarFilas(); agendarMarcacao(); }
        return;
    }

    // você falou no canal: dúvida, RECRIAR e REEMBOLSO atendidos
    if (autor.id === eu) {
        lembrarResposta(m);
        delete f.duvida;
        delete f.recriar;
        delete f.reembolso;
        delete f.round;
        f.resp = agora; // respondeu: zera o "!"
        // comando de vitória = 1 partida acabada, na hora. Repetir (revanche, correção) na mesma fila não conta de novo
        if (!f.v && ehVitoria(m)) {
            f.v = { em: agora, ...orgDe(canal.guild_id) };
            contarPartida(m.channel_id);
        }
        salvarFilas(); agendarMarcacao();
        return;
    }

    const texto: string = textoComEncaminhadas(m);
    if (texto) {
        // pergunta marcando você/um cargo conta; pergunta marcando outro jogador é papo entre eles
        if (ehPergunta(texto) && !falandoComJogador(m)) {
            if (!f.duvida) {
                f.duvida = agora;
                const quem = autor.globalName ?? autor.global_name ?? autor.username;
                f.duvidaTxt = `${quem}: "${texto.replace(/\s+/g, " ").slice(0, 80)}" (${hora(agora)})`;
                log(`#${canal?.name}: dúvida -> ${f.duvidaTxt}`);
            }
            mudou = true;
        }
        if (temPalavra(texto, settings.store.palavrasReembolso, "inicio")) { f.reembolso = agora; mudou = true; }
        if (temPalavra(texto, settings.store.palavrasRv)) {
            if (f.telaPor?.includes(autor.id) && !f.perdeuTela?.includes(autor.id)) {
                (f.perdeuTela ??= []).push(autor.id);
                log(`#${canal?.name}: ${autor.username} pediu tela e depois RV -> perdeu o direito de tela`);
            }
            const venc = vencedores(f);
            if (venc.includes(autor.id)) {
                log(`#${canal?.name}: RV do vencedor ignorado`);
            } else {
                f.rv = agora;
                mudou = true;
                // quem perdeu pediu RV = aceitou a derrota: libera o pagamento na hora
                if (venc.length) {
                    f.rvPor = autor.id;
                    if (f.timer && !f.timer.parado && !f.timer.liberado) {
                        f.timer.liberado = agora;
                        log(`#${canal?.name}: RV de quem perdeu, pagamento liberado`);
                    }
                }
            }
        }
        if (temPalavra(texto, settings.store.palavrasRound)) { f.round = agora; mudou = true; }
        if (temPalavra(texto, settings.store.palavrasBug)) { f.bug = agora; mudou = true; }
        if (temPalavra(texto, settings.store.palavrasCancelar)) { f.cancelar = agora; mudou = true; }
        if (pedeRecriar(texto)) { f.recriar ??= agora; mudou = true; }
    }

    // "tela fulano", "meet", "call": o jogador pediu análise (opção que vem desligada)
    if (texto && !autor.bot && autor.id !== eu && temPalavra(texto, settings.store.palavrasAnalise) && !f.telaPor?.includes(autor.id)) {
        (f.telaPor ??= []).push(autor.id);
        mudou = true;
    }
    if (settings.store.analisePorPalavra && texto && temPalavra(texto, settings.store.palavrasAnalise) && !f.v && !f.pago
        && !analises.some(a => a.channelId === m.channel_id)) pedirAnalise(m, nomeDe(autor.id, canal?.guild_id) ?? autor.username, true);

    // histórico (print) + chave pix do mesmo jogador -> começa o prazo de pagar
    const h = f.hist[autor.id] ??= {};
    // print junto com texto pedindo tela/meet/call não é histórico (ex: print do meet)
    // e print reclamando de W.O / chamando adm também não (ex: "E esse wo Adm")
    const naoEhHist = !!texto && (temPalavra(texto, settings.store.palavrasParar)
        || temPalavra(texto, "wo,w.o,w o,adm,bug,hack,denuncia,denúncia"));
    if (temImagem(m) && !naoEhHist) { h.img = agora; mudou = true; horaDoHistorico(m, autor.id); }
    const chave = texto ? extrairChave(texto) : null;
    if (chave) {
        h.chave = agora;
        h.chaveTxt = `${chave.tipo}: ${chave.valor ?? "?"}`;
        if (chave.valor) conferirChave(f, autor, h.chaveTxt);
        mudou = true;
        log(`#${canal?.name}: chave pix (${h.chaveTxt}) de ${autor.username} -> "${texto.slice(0, 40)}"`);
    }

    // começa o prazo só se: print + chave do mesmo jogador, com no máximo 5 min entre eles,
    // e ninguém já pediu análise/call nessa fila
    const temAnalise = analises.some(a => a.channelId === m.channel_id);
    const novoPar = h.img && h.chave ? Math.max(h.img, h.chave) : 0;
    // começa se não tem prazo, ou se o anterior foi parado e chegou print + chave novos depois disso
    const podeComecar = !f.timer || (!!f.timer.parado && novoPar > f.timer.parado);
    // vencedor apontado pelo bot só precisa da chave
    const ehVencedor = !!f.vencedor?.ids.includes(autor.id);
    const parOk = h.img && h.chave && Math.abs(h.img - h.chave) <= 5 * 60_000;
    if (podeComecar && !f.pago && (parOk || (ehVencedor && h.chave)) && !temAnalise) {
        f.timer = {
            inicio: parOk ? Math.max(h.img!, h.chave!) : h.chave!, autor: autor.id,
            motivo: `${autor.globalName ?? autor.global_name ?? autor.username} mandou ${parOk ? "print + " : ""}chave (${h.chaveTxt})`
        };
        contarDaPartida(f);
        if (f.rvPor && f.rvPor !== autor.id) f.timer.liberado = f.timer.inicio;
        log(`#${canal?.name}: histórico + chave recebidos, prazo começou`);
        mudou = true;
    }

    // "pode pagar aí adm", "libera", "paga ele": quem não está recebendo liberou o pagamento do outro
    if (texto && !autor.bot && autor.id !== eu && LIBERA_RE.test(texto.toLowerCase()) && !f.pago) {
        const recebe = f.timer?.autor ?? Object.entries(f.hist).find(([k, h]) => k !== autor.id && h.chave)?.[0];
        if (recebe && recebe !== autor.id) {
            f.liberou = { por: autor.id, em: agora };
            if (f.timer && !f.timer.parado && !f.timer.liberado) f.timer.liberado = agora;
            log(`#${canal?.name}: ${autor.username} liberou o pagamento ("${texto.slice(0, 30)}")`);
            mudou = true;
        }
    }

    // o outro jogador pediu tela/meet/call -> para o prazo
    if (f.timer && !f.timer.parado && autor.id !== f.timer.autor && texto
        && temPalavra(texto, settings.store.palavrasParar)) {
        f.timer.parado = agora;
        log(`#${canal?.name}: prazo parado ("${texto.slice(0, 30)}")`);
        mudou = true;
    }

    if (mudou) { salvarFilas(); agendarMarcacao(); }
}

/** o prazo de pagar conta da hora em que a partida acabou (lida no print do histórico), se for antes */
function contarDaPartida(f: Fila) {
    const t = f.timer, h = t && f.hist[t.autor];
    if (!t || !h?.fim || t.parado || t.pelaHora || h.fim >= t.inicio || !settings.store.prazoPelaPartida) return false;
    t.inicio = h.fim;
    t.pelaHora = h.horaFim;
    t.motivo = `${t.motivo ?? ""} · conta da partida às ${h.horaFim}`;
    log(`#${f.nome}: prazo de pagar conta da partida às ${h.horaFim}`);
    return true;
}
/** print do histórico: lê a hora da última partida (o Windows lê, não usa IA) */
function horaDoHistorico(m: any, autorId: string) {
    if (!settings.store.prazoPelaPartida) return;
    lerPrint(m).then(x => {
        const f = filas[m.channel_id], h = f?.hist[autorId];
        // só a partida desta fila (nem print antigo, nem hora de outro fuso)
        if (!x || !h || x.tipo !== "vitoria" && x.tipo !== "derrota" || h.fim === x.fim) return;
        h.fim = x.fim;
        h.horaFim = x.hora;
        contarDaPartida(f);
        salvarFilas(); agendarMarcacao();
    });
}

let confirmarTirarPago = "", confirmarTirarEm = 0;
function limparFlag(channelId: string, k: string) {
    if (k.startsWith("st-")) return; // análise não apaga clicando
    const f = filas[channelId];
    if (!f) return;
    if (k === "duvida") delete f.duvida;
    if (k === "reembolso") delete f.reembolso;
    if (k === "rv") delete f.rv;
    if (k === "recriar") delete f.recriar;
    if (k === "round") delete f.round;
    if (k === "pix") delete f.pix;
    if (k === "dev") delete f.dev;
    if (k === "erroPix") delete f.erroPix;
    if (k === "troco") f.trocoOculto = true;
    if (k === "alerta") f.resp = Date.now();
    if (k === "golpe") f.golpeOculto = true;
    if (k === "timer" && f.timer) f.timer.parado = Date.now();
    // Pix da carteira é pagamento de verdade: pede o botão direito de novo para tirar (ex: Pix de outra partida do mesmo tópico)
    if (k === "pago") {
        if (!f.pago?.pix || confirmarTirarPago === channelId && Date.now() - confirmarTirarEm < 4000) {
            confirmarTirarPago = "";
            desfazerPago(channelId);
            showToast({ text: "PAGO tirado desta fila", variant: "success" });
        } else {
            confirmarTirarPago = channelId; confirmarTirarEm = Date.now();
            showToast({ text: "Esse PAGO veio de um Pix da carteira. Botão direito de novo para tirar só a marca (o Pix não volta)", variant: "critical" });
        }
        return;
    }
    salvarFilas(); agendarMarcacao();
}

/* ================= pago + histórico (resumo do dia) ================= */
interface Pago { channelId: string; canal: string; valor?: number; em: number; pix?: string; }
interface Partida { channelId: string; canal: string; valor?: number; v: number; em: number; org: string; orgId: string; jog?: string[]; g?: number; } // g = ganho por fila que estava no nome do servidor
interface Marcada { channelId: string; canal: string; valor?: number; em: number; org: string; orgId: string; }       // aposta em que te marcaram
interface TicketFeito { channelId: string; canal: string; motivo?: string; em: number; fim?: number; org: string; orgId: string; } // fim = ticket fechado
interface Decisao { canal: string; status: Status; em: number; }
function historicoVazio() { return { pagos: [], decisoes: [], partidas: [], marcadas: [], tickets: [] }; }
const orgDe = (guildId: string) => ({ org: GuildStore.getGuild(guildId)?.name ?? "Sem servidor", orgId: guildId });
let historico: { pagos: Pago[]; decisoes: Decisao[]; partidas: Partida[]; marcadas: Marcada[]; tickets: TicketFeito[]; } = historicoVazio();
let servs: Record<string, number> = {};  // escolhidos no site: 0 = o plugin ignora esse servidor
const ignorado = (guildId?: string) => !!guildId && servs[guildId] === 0;
let novaSala: Record<string, CobrancaSala> = {}; // servidor -> quanto custa recriar a sala e para qual chave
let regrasIA: Record<string, TipoRegra> = {}; // canal de regras -> para quais partidas vale
let salas: Record<string, string> = {};  // quanto você ganha por fila em cada servidor

function salvarHistorico() {
    if (!carregado) return; // mensagem que chega enquanto o Discord abre não pode gravar por cima do que estava guardado
    // guarda só os últimos 8 dias
    const limite = Date.now() - 8 * 86_400_000;
    historico.pagos = historico.pagos.filter(p => p.em > limite);
    historico.decisoes = historico.decisoes.filter(d => d.em > limite);
    historico.partidas = historico.partidas.filter(d => d.v > limite);
    historico.marcadas = historico.marcadas.filter(d => d.em > limite);
    historico.tickets = historico.tickets.filter(d => d.em > limite);
    DataStore.set(HIST_KEY, historico).catch(e => log("erro ao salvar histórico", e));
}

// quanto o vencedor recebe, do jeito que o bot escreve
const RECEBE_RE = /\brecebe[^\d\n]{0,12}(\d{1,3}(?:\.\d{3})*,\d{2})/i;
/** valor da fila: o que o bot disse; senão o do nome do canal */
const valorDaFila = (id: string, nome?: string) => filas[id]?.val ?? valorNumDoCanal(nome ?? filas[id]?.nome ?? "");

/** "ORG FISH - SALA 0,15", "SALAS 15c" -> 0.30: cada um dos 2 jogadores paga a sala */
function salaNoNome(nome: string): number {
    const m = /salas?\D{0,6}(\d+(?:[.,]\d+)?)\s*(c)?/i.exec((nome ?? "").normalize("NFKC"));
    if (!m) return 0;
    const v = parseFloat(m[1].replace(",", "."));
    return Math.round((/[.,]/.test(m[1]) ? v : m[2] || v > 1 ? v / 100 : v) * 200) / 100;
}

/** deu o comando de vitória: conta 1 partida (só uma vez por fila) */
function contarPartida(channelId: string) {
    const f = filas[channelId];
    if (!f?.v) return;
    // a mesma fila nunca conta duas vezes; canal que virou outra partida (f.ini) conta de novo
    const num = numeroDaFila(f.nome ?? "");
    if (historico.partidas.some(p => p.channelId === channelId && (p.v === f.v!.em || numeroDaFila(p.canal) === num && p.v >= (f.ini ?? 0)))) return;
    const { em, org, orgId } = f.v, nomeAgora: string = (ChannelStore.getChannel(channelId) as any)?.name ?? "";
    historico.partidas.push({ channelId, canal: f.nome ?? "", valor: valorDaFila(channelId, SO_PAGAR_RE.test(nomeAgora) ? nomeAgora : f.nome), v: em, em: Date.now(), org, orgId, jog: f.jog, g: salaNoNome(org) || undefined });
    agendarConversa(channelId, 5000);
    log(`#${f.nome}: partida contada`);
    salvarHistorico();
}

function valorNumDoCanal(nome: string): number | undefined {
    const m = (nome ?? "").match(VALOR_RE);
    return m ? parseFloat(`${m[1]}.${m[2]}`) || undefined : undefined;
}

/** marca a fila como paga; false se já estava */
function marcarPago(channelId: string, valor?: number, pix?: string, saindo = false): boolean {
    const canal: any = ChannelStore.getChannel(channelId);
    const f: Fila = filas[channelId] ??= { hist: {}, nome: canal?.name };
    if (f.pago) return false;
    const v = valor ?? valorNumDoCanal(canal?.name ?? f.nome ?? "");
    f.pago = { em: Date.now(), valor: v, pix, saindo };
    delete f.erroPix;
    if (f.timer && !f.timer.parado) { f.timer.parado = Date.now(); f.pago.timer = true; }
    historico.pagos.push({ channelId, canal: canal?.name ?? f.nome ?? channelId, valor: v, em: f.pago.em, pix });
    log(`#${canal?.name}: marcado como pago${v ? ` (R$ ${reais(v)})` : ""}`);
    salvarHistorico(); salvarFilas(); atualizar();
    return true;
}

function desfazerPago(channelId: string) {
    const f = filas[channelId];
    if (!f?.pago) return;
    const { em } = f.pago;
    // o prazo volta a valer: a fila ainda precisa ser paga
    if (f.pago.timer && f.timer) delete f.timer.parado;
    delete f.pago;
    historico.pagos = historico.pagos.filter(p => !(p.channelId === channelId && p.em === em));
    log(`#${f.nome}: pagamento desfeito`);
    salvarHistorico(); salvarFilas(); atualizar();
}

/* ================= carteira ================= */
const CANAL_CONECTAR = ["1558610788317536277", "1578104253753462945"] as const; // Vegas Sistemas, 🔗・conectar-plugin
const Native = VencordNative.pluginHelpers.PainelMediador as PluginNative<typeof import("./native")>;
const ENVIANDO = "enviando"; // confirmado, ainda sem resposta do servidor
const CONTA_MEET = "1449352800533483611"; // dividir os Meets no monitor: só nesta conta
const minhaConta = () => UserStore.getCurrentUser()?.id ?? "";

/** Pix da carteira que ainda não terminaram, ou que terminaram e você ainda não viu */
interface PixCarteira { conta: string; canal: string; nome: string; jogador: string; valorCents: number; reembolso: boolean; inicio: number; fim?: string; fimEm?: number; motivo?: string; }
let pixCarteira: Record<string, PixCarteira> = {};
const salvarPix = async () => carregado && DataStore.set(PIX_KEY, pixCarteira).catch(e => log("erro ao salvar Pix da carteira", e));

const ambiente: Ambiente = {
    async api(metodo, caminho, corpo) {
        if (!Native?.carteiraApi) throw new ErroApi("REINICIAR", "Feche o Discord pelo ícone perto do relógio e abra de novo para usar a carteira.");
        // Pix de fila: manda quando a partida de agora começou (o servidor separa as partidas do mesmo tópico)
        if (metodo === "POST" && (caminho === "/api/pix" || caminho === "/api/reembolso") && corpo?.fila?.canal) {
            // sem saber quando começou: a primeira coisa desta fila (cobrança, print, chave, prazo) ou, no máximo, as últimas 3 horas
            const f = filas[corpo.fila.canal];
            const vistos = [f?.cobrar?.em, f?.timer?.inicio, f?.vencedor?.em, ...Object.values(f?.hist ?? {}).flatMap(h => [h.img, h.chave])].filter((t): t is number => !!t);
            const partida = inicioDaFila(corpo.fila.canal); // começo certo (fixo): entra na identificação do pedido
            const desde = partida || Math.max(Date.now() - 3 * 3_600_000, vistos.length ? Math.min(...vistos) - 30 * 60_000 : 0);
            corpo = { ...corpo, fila: { ...corpo.fila, desde, ...partida ? { partida } : {} } };
        }
        const r = await Native.carteiraApi(minhaConta(), metodo, caminho, corpo);
        if (r.status === 0) throw new ErroApi("SEM_RESPOSTA", "Sem resposta do servidor da carteira. Confira a internet e tente de novo.");
        // erro interno ou do caminho até o servidor: não dá para saber se o pedido foi feito
        if (r.status >= 400) throw new ErroApi(r.status >= 500 || !r.json?.erro && r.status > 401 ? "SEM_RESPOSTA" : r.json?.erro?.code ?? `HTTP_${r.status}`, r.json?.erro?.mensagem ?? `O servidor da carteira respondeu ${r.status}.`);
        return r.json;
    },
    async ligada() {
        if (!Native?.carteiraLigada) throw new ErroApi("REINICIAR", "Feche o Discord pelo ícone perto do relógio e abra de novo para usar a carteira.");
        return Native.carteiraLigada(minhaConta());
    },
    async pedirCodigo() {
        const r = await Native.carteiraPedirCodigo(minhaConta());
        if (r.status !== 200) throw new ErroApi("CODIGO", r.json?.erro?.mensagem ?? "Não deu para gerar o código. Tente de novo.");
        return r.json;
    },
    conferirCodigo: () => Native.carteiraConferirCodigo(minhaConta()),
    sair: () => Native.carteiraSair(minhaConta()),
    abrirServidor() {
        document.querySelectorAll(".pmc-fundo").forEach(e => e.remove());
        irPara(...CANAL_CONECTAR);
    },
    mandarComprovante(arquivo, canalId) {
        const canal: any = ChannelStore.getChannel(canalId ?? "") ?? ChannelStore.getChannel(SelectedChannelStore.getChannelId());
        if (!canal) return;
        document.querySelectorAll(".pmc-fundo").forEach(e => e.remove());
        if (SelectedChannelStore.getChannelId() !== canal.id) irPara(canal.guild_id, canal.id);
        // só anexa na caixa de mensagem; quem envia é você
        setTimeout(() => UploadHandler.promptToUpload([arquivo], canal, DraftType.ChannelMessage), 500);
    },
    aoEnviar: (f, valor) => { if (marcarPago(f.canal, valor / 100, ENVIANDO, true)) { filas[f.canal].pago!.conta = minhaConta(); salvarFilas(); } },
    aoFalhar: (f, motivo) => { if (filas[f.canal]?.pago?.pix === ENVIANDO) { desfazerPago(f.canal); naoPagou(f.canal, motivo); } },
    aoAceitar: p => registrarPix(p),
    reembolsando(x, enviando) {
        const f = filas[x.canal] ??= { hist: {}, nome: x.nome };
        if (enviando) (f.dev ??= {})[ENVIANDO] = "saindo";
        else if (f.dev) { delete f.dev[ENVIANDO]; if (!Object.keys(f.dev).length) delete f.dev; }
        salvarFilas(); atualizar();
    },
    valorFila: f => Math.round((valorDaFila(f.canal, f.nome) ?? 0) * 100),
    log
};

function registrarPix(p: Pagamento) {
    const reembolso = p.tipo === "REEMBOLSO";
    const terminou = p.status === "PAGO";
    if (!terminou && !pixCarteira[p.id]) {
        pixCarteira[p.id] = {
            conta: minhaConta(), canal: p.fila_canal ?? "", nome: p.fila_nome ?? "", jogador: p.jogador_nome,
            valorCents: p.valor_cents, reembolso, inicio: Date.now()
        };
        salvarPix();
    }
    if (!p.fila_canal) return;
    // Pix feito antes desta fila começar (antes do tópico fechar e abrir de novo, ou da troca de número): é de outra fila
    const comecou = inicioDaFila(p.fila_canal), feito = Date.parse(p.criado);
    if (comecou && feito && feito < comecou - 60_000) {
        log(`Pix ${p.id} (${p.fila_nome}) é de antes desta fila começar: não marca`);
        return;
    }
    // tópico reaproveitado: o Pix é da partida anterior desse canal (ex: 2-00-207), não da de agora (2-00-179)
    const nomeAgora = filas[p.fila_canal]?.nome ?? (ChannelStore.getChannel(p.fila_canal) as any)?.name ?? "";
    if (p.fila_nome && nomeAgora && numeroDaFila(p.fila_nome) && numeroDaFila(nomeAgora) && numeroDaFila(p.fila_nome) !== numeroDaFila(nomeAgora)) {
        log(`Pix ${p.id} é de ${p.fila_nome}, o canal agora é ${nomeAgora}: não marca esta partida`);
        return;
    }
    if (reembolso) {
        const f = filas[p.fila_canal] ??= { hist: {}, nome: p.fila_nome ?? undefined };
        // tentou de novo: o que tinha falhado sai da conta
        f.dev = { ...Object.fromEntries(Object.entries(f.dev ?? {}).filter(([, v]) => v !== "falhou")), [p.id]: terminou ? "pago" : "saindo" };
        if (f.timer && !f.timer.parado) f.timer.parado = Date.now();
        delete f.reembolso; // pedido atendido
        salvarFilas(); atualizar();
        return;
    }
    const pago = filas[p.fila_canal]?.pago;
    if (pago?.pix === ENVIANDO) {
        const h = historico.pagos.find(x => x.channelId === p.fila_canal && x.em === pago.em);
        if (h) h.pix = p.id;
        Object.assign(pago, { pix: p.id, saindo: !terminou });
        salvarHistorico(); salvarFilas(); atualizar();
    } else marcarPago(p.fila_canal, p.valor_cents / 100, p.id, !terminou);
}

/** pedido de carteira junta que chegou: avisa uma vez (aceitar é na carteira, aba Junta) */
const juntaAvisada = new Set<number>();
async function conferirPedidosJunta() {
    if (!await ambiente.ligada().catch(() => false)) return;
    const st = await ambiente.api("GET", "/api/junta").catch(() => null);
    for (const x of st?.recebidos ?? []) {
        if (juntaAvisada.has(x.id)) continue;
        juntaAvisada.add(x.id);
        log(`${x.de} pediu para juntar a carteira`);
        showToast({ text: `${x.de} quer juntar a carteira com você. Abra a carteira → aba Junta para aceitar`, variant: "success" });
    }
}
let relogioJunta: any = null;

/* ---------- relatório do turno ---------- */
let relogioRelatorio: any = null;
function verRelatorio(dia?: string) {
    abrirRelatorio(ambiente, {
        dia, abrirLink,
        ir: canal => {
            const c: any = ChannelStore.getChannel(canal);
            if (c) irPara(c.guild_id, canal); else showToast({ text: "Essa fila não está mais aberta no Discord", variant: "info" as any });
        }
    }).catch(e => log("erro no relatório", e));
}
/** dia do turno (meio-dia a meio-dia, Brasília), igual ao servidor */
const diaDoTurno = (t: number) => new Date(t - 3 * 3_600_000 - 12 * 3_600_000).toISOString().slice(0, 10);
/** uma vez por dia: depois que você parou de mediar (3 h sem .v) ou o turno virou, mostra o relatório dele */
async function conferirRelatorio() {
    if (!settings.store.relatorioDiario || semLogin) return;
    const ult = Math.max(0, ...historico.partidas.map(p => p.v));
    if (!ult) return;
    const dia = diaDoTurno(ult);
    if (diaDoTurno(Date.now()) === dia && Date.now() - ult < 3 * 3_600_000) return; // ainda está mediando
    if ((await DataStore.get<string>(REL_KEY)) === dia) return;
    await DataStore.set(REL_KEY, dia);
    verRelatorio(dia);
}

/** filas marcadas PAGO por um Pix da carteira de outra partida (tópico reaproveitado): tira a marca para a fila voltar a "Pagar" */
async function limparPagosDeOutraPartida() {
    if (!await ambiente.ligada().catch(() => false)) return;
    const suspeitas = Object.entries(filas).filter(([, f]) => f.pago?.pix && f.pago.pix !== ENVIANDO && !f.pago.saindo);
    const tiradas: string[] = [];
    for (const [canal, f] of suspeitas) {
        const nomeAgora = (ChannelStore.getChannel(canal) as any)?.name ?? f.nome ?? "";
        let p: Pagamento | null = null;
        try { p = await ambiente.api("GET", `/api/pagamentos/${f.pago!.pix}`); } catch { continue; } // não achou (outra conta): deixa como está
        if (!p) continue;
        const comecou = inicioDaFila(canal), feito = Date.parse(p.criado);
        const antes = !!comecou && !!feito && feito < comecou - 60_000;
        const outroNumero = !!p.fila_nome && !!numeroDaFila(p.fila_nome) && !!numeroDaFila(nomeAgora) && numeroDaFila(p.fila_nome) !== numeroDaFila(nomeAgora);
        if (antes || outroNumero) {
            log(`#${nomeAgora}: PAGO era do Pix de ${p.fila_nome} (${p.jogador_nome}), outra partida -> tirado`);
            desfazerPago(canal);
            tiradas.push(nomeAgora);
        }
        await new Promise(r => setTimeout(r, 300)); // sem pressa: não sobrecarrega o servidor
    }
    if (tiradas.length) showToast({ text: `${tiradas.length} fila(s) estavam como PAGO com Pix de outra partida. Tirei a marca: confira "Para pagar" no painel`, variant: "critical" });
}

/** sem resposta, ou o Discord fechou no meio do envio: pergunta ao servidor se o Pix existe */
async function recuperarEnvios() {
    for (const [canal, f] of Object.entries(filas)) {
        if (f.pago?.pix !== ENVIANDO || f.pago.conta !== minhaConta() || Date.now() - f.pago.em < 60_000) continue;
        const { em } = f.pago;
        const ps: Pagamento[] | null = await ambiente.api("GET", `/api/pagamentos?fila=${canal}`).catch(() => null);
        if (!ps || filas[canal]?.pago?.pix !== ENVIANDO) continue; // sem resposta: tenta depois, sem liberar pagar de novo
        // só o Pix pedido agora (perto da hora do clique): o mesmo tópico tem Pix de outras partidas com o mesmo nome
        const comecou = inicioDaFila(canal);
        const p = ps.find(x => x.tipo === "PAGAR" && x.status !== "FALHOU" && x.status !== "CANCELADO"
            && new Date(x.criado).getTime() > Math.max(em - 10 * 60_000, comecou - 60_000));
        if (p) { registrarPix(p); continue; }
        desfazerPago(canal);
        showToast({ text: `O Pix de ${f.nome} não foi enviado. Pague de novo.`, variant: "critical" });
    }
}

/** a fila mostra que o Pix não saiu, e por quê, até você pagar de novo */
function naoPagou(canal: string, motivo: string) {
    const f = filas[canal];
    if (!f) return;
    f.erroPix = motivo;
    showToast({ text: `${f.nome ?? "Fila"} não foi paga: ${motivo}`, variant: "critical" });
    salvarFilas(); atualizar();
}

/** resultado final de um Pix: confirma ou desfaz o "pago" da fila, mesmo horas depois */
function terminarPix(id: string, status: string, codigo?: string | null) {
    const x = pixCarteira[id];
    if (!x || x.fim) return;
    const f = filas[x.canal];
    if (x.reembolso && f?.dev) {
        f.dev[id] = status === "PAGO" ? "pago" : "falhou";
        salvarFilas();
    }
    if (status === "PAGO") {
        if (f?.pago?.pix === id) { f.pago.saindo = false; salvarFilas(); }
        Object.assign(x, { fim: status, fimEm: Date.now() });
    } else {
        x.motivo = status === "DEVOLVIDO" ? `devolvido por quem recebeu${codigo ? ` (${motivoDoPix(codigo)})` : ""}` : motivoDoPix(codigo);
        if (f?.pago?.pix === id) { desfazerPago(x.canal); naoPagou(x.canal, x.motivo); }
        historico.pagos = historico.pagos.filter(p => p.pix !== id);
        salvarHistorico();
        Object.assign(x, { fim: status, fimEm: Date.now() });
    }
    log(`Pix da carteira ${id.slice(0, 8)}: ${status}`);
    salvarPix(); atualizar();
}

let conferidorPix: ReturnType<typeof setInterval> | null = null;
let sincronizador: ReturnType<typeof setInterval> | null = null;
const ultimaConsulta: Record<string, number> = {};
let conferindoPix = false;
async function conferirPix() {
    if (conferindoPix) return;
    conferindoPix = true;
    try {
        for (const [id, x] of Object.entries(pixCarteira)) {
            // deu certo: não precisa mais guardar (o comprovante continua na carteira)
            if (x.fim === "PAGO" && Date.now() - x.fimEm! > 10 * 60_000) { delete pixCarteira[id]; salvarPix(); continue; }
            if (x.fim || x.conta !== minhaConta()) continue;
            // rápido nos primeiros 2 minutos, depois a cada 30 s
            const novo = Date.now() - x.inicio < 2 * 60_000;
            if (!novo && Date.now() - (ultimaConsulta[id] ?? 0) < 30_000) continue;
            ultimaConsulta[id] = Date.now();
            const p: Pagamento | null = await (novo ? ambiente.api("POST", `/api/pagamentos/${id}/atualizar`, {}) : ambiente.api("GET", `/api/pagamentos/${id}`)).catch(() => null);
            if (p && FINAIS.includes(p.status)) terminarPix(id, p.status, p.motivo);
        }
    } finally { conferindoPix = false; }
}

/** carteira com a fila aberta já preenchida (para o reembolso) */
function abrirMinhaCarteira() {
    const canal: any = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
    const fila = canal && ehFila(canal) ? { canal: canal.id, nome: canal.name } : null;
    const jogadores = fila ? Object.entries(filas[canal.id]?.hist ?? {}).filter(([, h]) => h.chaveTxt).slice(0, 2).map(([uid, h]) => {
        const [tipo, ...resto] = h.chaveTxt!.split(": ");
        const u: any = UserStore.getUser(uid);
        return { jogadorId: uid, jogadorNome: u?.globalName ?? u?.username ?? "Jogador", chave: resto.join(": "), chaveTipo: tipo };
    }) : [];
    const valor = fila ? valorNumDoCanal(fila.nome) : undefined;
    abrirCarteira(ambiente, { fila, jogadores, valorCents: valor && Math.round(valor * 100) }).catch(e => log("erro na carteira", e));
}

interface Etiqueta { k: string; txt: string; cls: string; dica?: string; resta?: number; } // resta = % do prazo que falta

const CURTAS: [string, string][] = [
    ["DÚVIDA", "DUV"], ["RECRIAR", "REC"], ["ROUND", "RND"], ["REEMBOLSANDO", "REE…"], ["REEMBOLSADO ✓", "REE ✓"], ["REEMBOLSO", "REE"], ["ANÁLISE", "AN"], ["VENCEDOR", "VENC"], ["PAGAR EM ", ""], ["PAGANDO", "PAG…"], ["PAGO ✓", "✓"], ["PIX ", ""], ["EM JOGO", "JOGO"], ["⚠ GOLPE?", "GOLPE"], ["⚠ HACK?", "HACK"]
];
/** os dois pagaram (ou o bot já trocou o nome para "💰 2-00-399") e ninguém ganhou ainda */
function emJogo(id: string): boolean {
    const f = filas[id];
    if (f && (f.v || f.pago || f.dev || f.vencedor || f.timer || Object.values(f.hist).some(h => h.chave))) return false;
    return !!f?.pixOk || /^\s*💰\s*\d/u.test((ChannelStore.getChannel(id) as any)?.name ?? "");
}
/** todas as etiquetas que podem aparecer: base = pedaço do texto que troca quando você renomeia */
const ETIQUETAS: { tipo: string; base: string; descricao: string; }[] = [
    { tipo: "golpe", base: "GOLPE?", descricao: "Jogador marcado como golpista" },
    { tipo: "hack", base: "HACK?", descricao: "Jogador marcado como hack" },
    { tipo: "alerta", base: "!", descricao: "Pendência sem resposta há muito tempo" },
    { tipo: "aqui", base: "AQUI", descricao: "Análise em que você está" },
    { tipo: "pendente", base: "ANÁLISE", descricao: "Análise esperando (com a posição)" },
    { tipo: "tela", base: "TELA", descricao: "Pediram tela, o meet ainda não foi criado" },
    { tipo: "ss", base: "SS", descricao: "Análise marcada como SS" },
    { tipo: "vencedor", base: "VENCEDOR", descricao: "Análise marcada como Win" },
    { tipo: "wo", base: "W.O.", descricao: "Análise marcada como W.O." },
    { tipo: "jogo", base: "EM JOGO", descricao: "Os dois pagaram e a partida está rolando" },
    { tipo: "timer", base: "PAGAR EM", descricao: "Contagem até poder pagar" },
    { tipo: "pagar", base: "PAGAR", descricao: "Já pode pagar" },
    { tipo: "pagando", base: "PAGANDO", descricao: "Pix da carteira saindo" },
    { tipo: "pago", base: "PAGO", descricao: "Fila paga" },
    { tipo: "pix", base: "PIX", descricao: "Quantos jogadores pagaram (PIX 1/2)" },
    { tipo: "troco", base: "", descricao: "Troco: alguém pagou a mais ou a menos" },
    { tipo: "erroPix", base: "NÃO PAGOU", descricao: "O Pix da carteira não saiu" },
    { tipo: "reembolsando", base: "REEMBOLSANDO", descricao: "Reembolso saindo da carteira" },
    { tipo: "reembolsado", base: "REEMBOLSADO", descricao: "Reembolso pago" },
    { tipo: "reembolso", base: "REEMBOLSO", descricao: "Pediram reembolso" },
    { tipo: "duvida", base: "DÚVIDA", descricao: "Jogador com dúvida" },
    { tipo: "rv", base: "RV", descricao: "Pediram RV" },
    { tipo: "recriar", base: "RECRIAR", descricao: "Pediram para recriar a sala" },
    { tipo: "round", base: "ROUND", descricao: "Falaram de round" }
];
function tipoDaEtiqueta(t: Etiqueta): string {
    if (t.k === "golpe") return t.txt.includes("HACK") ? "hack" : "golpe";
    if (t.k.startsWith("st-")) return t.cls.includes("pm-tag-tela") ? "tela" : t.k.slice(3);
    if (t.k === "timer") return t.cls.includes("pm-tag-timer") ? "timer" : "pagar";
    if (t.k === "pago") return t.cls.includes("pm-tag-pagando") ? "pagando" : "pago";
    if (t.k === "dev") return t.txt.startsWith("REEMBOLSANDO") ? "reembolsando" : t.txt.startsWith("REEMBOLSADO") ? "reembolsado" : "reembolso";
    return t.k;
}
type EtiquetaCfg = Record<string, { off?: boolean; nome?: string; }>;
function etiquetasCfg(): EtiquetaCfg {
    try { return JSON.parse(settings.store.etiquetasCfg || "{}") ?? {}; } catch { return {}; }
}

/* ---------- etiquetas na mão: botão direito no canal ---------- */
const ETQ_CANAL_KEY = "PainelMediador_etqCanal";
let etqCanal: Record<string, { add?: string[]; del?: string[]; }> = {};
const salvarEtqCanal = () => DataStore.set(ETQ_CANAL_KEY, etqCanal).catch(e => log("erro ao salvar etiquetas do canal", e));
const CLS_DA: Record<string, string> = { hack: "golpe", pagando: "pago pm-tag-pagando", reembolsando: "pago pm-tag-pagando", reembolsado: "pago", erroPix: "reembolso" };
function etiquetaManual(tipo: string): Etiqueta {
    const e = ETIQUETAS.find(x => x.tipo === tipo);
    const txt = tipo === "golpe" ? "⚠ GOLPE?" : tipo === "hack" ? "⚠ HACK?" : tipo === "pago" ? "PAGO ✓" : tipo === "reembolsado" ? "REEMBOLSADO ✓" : e?.base || tipo.toUpperCase();
    // k igual ao das automáticas, para o tipo (e o nome do .config) bater
    const k = ["pendente", "tela", "aqui", "ss", "vencedor", "wo", "jogo"].includes(tipo) ? "st-" + tipo : tipo === "hack" ? "golpe" : tipo === "pagar" ? "timer" : tipo === "pagando" ? "pago"
        : ["reembolsando", "reembolsado"].includes(tipo) ? "dev" : tipo;
    return { k, txt, cls: "pm-tag-" + (CLS_DA[tipo] ?? tipo), dica: "Colocada na mão (botão direito no canal)" };
}
function mudarEtqCanal(channelId: string, tipo: string, colocar: boolean) {
    const m = etqCanal[channelId] ?? {};
    m.add = (m.add ?? []).filter(x => x !== tipo);
    m.del = (m.del ?? []).filter(x => x !== tipo);
    // colocar: tira do "escondidas" e, se não estiver aparecendo sozinha, coloca na mão
    if (colocar) { if (!etiquetasDoCanal(channelId).some(t => tipoDaEtiqueta(t) === tipo)) m.add.push(tipo); }
    else m.del.push(tipo);
    if (!m.add.length) delete m.add;
    if (!m.del.length) delete m.del;
    if (m.add || m.del) etqCanal[channelId] = m; else delete etqCanal[channelId];
    salvarEtqCanal(); atualizar();
}
const nomeDaEtq = (tipo: string) => etiquetasCfg()[tipo]?.nome?.trim() || ETIQUETAS.find(e => e.tipo === tipo)?.base || tipo;

const menuEtiquetas: NavContextMenuPatchCallback = (children, { channel }: any) => {
    if (!channel?.guild_id || channel.type === 4) return;
    const agora = etiquetasDoCanal(channel.id), tipos = agora.map(tipoDaEtiqueta);
    const tirar = agora.map(t => {
        const tipo = tipoDaEtiqueta(t);
        return React.createElement(Menu.MenuItem, { id: `pm-etq-tirar-${tipo}`, key: "t" + tipo, label: `✕ ${t.txt}`, action: () => mudarEtqCanal(channel.id, tipo, false) });
    });
    const colocar = ETIQUETAS.filter(e => e.tipo !== "troco" && !tipos.includes(e.tipo)).map(e =>
        React.createElement(Menu.MenuItem, { id: `pm-etq-por-${e.tipo}`, key: "p" + e.tipo, label: nomeDaEtq(e.tipo), action: () => mudarEtqCanal(channel.id, e.tipo, true) }));
    const tem = !!etqCanal[channel.id];
    children.push(React.createElement(Menu.MenuItem, { id: "pm-etq", label: "Etiquetas" },
        React.createElement(Menu.MenuItem, { id: "pm-etq-por", label: "Colocar etiqueta" }, ...colocar),
        ...tirar.length ? [React.createElement(Menu.MenuItem, { id: "pm-etq-tirar", label: "Tirar etiqueta" }, ...tirar)] : [],
        ...tem ? [React.createElement(Menu.MenuItem, { id: "pm-etq-limpar", label: "Voltar ao automático", action: () => { delete etqCanal[channel.id]; salvarEtqCanal(); atualizar(); } })] : [],
        ...filas[channel.id] || analises.some(a => a.channelId === channel.id) || tem
            ? [React.createElement(Menu.MenuItem, { id: "pm-etq-zerar", label: "🧹 Partida nova (zerar tudo)", color: "danger", action: () => partidaNova(channel.id, "zerado por você") })] : []));
};

function etiquetasDoCanal(id: string): Etiqueta[] {
    const out: Etiqueta[] = [];
    const a = analises.find(x => x.channelId === id);
    if (a) {
        const st = a.status ?? "pendente";
        // posição na fila de análises: quando a 1ª acaba, a 2ª vira 1ª
        const pos = st === "pendente" ? ordenadas().filter(x => (x.status ?? "pendente") === "pendente").findIndex(x => x.channelId === id) + 1 : 0;
        // a última call em que você entrou e ainda não decidiu
        if (a.entrouEm && st === "pendente" && !analises.some(x => (x.status ?? "pendente") === "pendente" && (x.entrouEm ?? 0) > a.entrouEm!))
            out.push({ k: "st-aqui", txt: "AQUI", cls: "pm-tag-aqui", dica: "Você está nesta análise" });
        const tela = a.tela && st === "pendente";
        out.push({ k: "st-" + st, txt: tela ? "⚠\uFE0E TELA" : pos ? `${STATUS_TEXTO[st]} ${pos}` : STATUS_TEXTO[st], cls: tela ? "pm-tag-tela" : "pm-tag-" + st, dica: tela ? "Pediram tela. Vira ANÁLISE quando o meet for criado" : undefined });
    }
    const f = filas[id];
    if (f?.golpe?.length && !f.golpeOculto && settings.store.tagGolpe) {
        out.unshift({ k: "golpe", txt: f.golpe.some(g => golpistas[g]?.tipo === "hack") ? "⚠ HACK?" : "⚠ GOLPE?", cls: "pm-tag-golpe", dica: `Suspeito: ${nomesSuspeitos(f)}${f.mesmaChave ? ` · ${f.mesmaChave} usou a mesma chave Pix` : ""}` });
    }
    if (f) {
        // "!" = alguma pendência (dúvida, reembolso, rv, pagar) há mais de X min sem você responder
        const s = settings.store;
        const estouro = f.timer && !f.timer.parado && !f.pago ? fimDoPrazo(f) : undefined;
        const pend = [f.duvida, f.reembolso, f.rv, f.recriar, f.round, estouro]
            .filter((t): t is number => !!t && t > (f.resp ?? 0) && t <= Date.now());
        if (pend.length && Date.now() - Math.min(...pend) > (settings.store.tempoAlerta || 5) * 60_000)
            out.unshift({ k: "alerta", txt: "!", cls: "pm-tag-alerta" });

        if (f.pago) {
            if (s.tagPago) out.push({
                k: "pago", txt: f.pago.saindo ? "PAGANDO" : "PAGO ✓", cls: f.pago.saindo ? "pm-tag-pago pm-tag-pagando" : "pm-tag-pago",
                dica: f.pago.saindo ? "Pix da carteira saindo. Vira PAGO sozinho"
                    : `${f.pago.pix ? "Pago pela carteira" : "Marcado como pago"} às ${hora(f.pago.em)}${f.pago.valor ? ` (R$ ${reais(f.pago.valor)})` : ""}${f.pago.pix ? "" : " · botão direito desfaz"}`
            });
        } else if (f.timer && !f.timer.parado && s.tagPagar) {
            const resta = fimDoPrazo(f) - Date.now();
            const dica = f.timer.motivo + (f.timer.liberado ? " · RV de quem perdeu: pode pagar" : "");
            out.push(resta > 0
                ? { k: "timer", txt: `PAGAR EM ${mmss(resta)}`, cls: "pm-tag-timer", dica, resta: Math.min(100, resta / ((s.tempoPagar || 3) * 600)) }
                : { k: "timer", txt: "PAGAR", cls: "pm-tag-pagar", dica });
        }
        if (f.pix && s.tagPix) out.push({ k: "pix", txt: `PIX ${f.pix}`, cls: "pm-tag-pix" });
        const difs = trocoDaFila(f);
        if (difs.length) out.push({
            k: "troco", cls: "pm-tag-troco", txt: difs.map(x => `${x.dif > 0 ? "+" : "−"}${reais(Math.abs(x.dif) / 100)}`).join(" "),
            dica: difs.map(textoTroco).join(" · ")
        });
        if (f.erroPix && !f.pago) out.push({ k: "erroPix", txt: "NÃO PAGOU", cls: "pm-tag-reembolso", dica: `O Pix não saiu: ${f.erroPix}` });
        if (f.dev) {
            const l = Object.values(f.dev), saindo = l.includes("saindo"), pagos = l.filter(x => x === "pago").length, falhou = l.includes("falhou");
            out.push({
                k: "dev", txt: saindo ? "REEMBOLSANDO" : falhou ? `REEMBOLSO ${pagos}/${l.length}` : "REEMBOLSADO ✓", cls: saindo ? "pm-tag-pago pm-tag-pagando" : falhou ? "pm-tag-reembolso" : "pm-tag-pago",
                dica: saindo ? "Reembolso saindo da carteira. Muda sozinho quando cair" : falhou ? "Um Pix de reembolso não saiu. Tente de novo pela carteira" : `${pagos} Pix de reembolso ${pagos === 1 ? "pago" : "pagos"}`
            });
        }
        if (f.reembolso && s.tagReembolso) out.push({ k: "reembolso", txt: "REEMBOLSO", cls: "pm-tag-reembolso" });
        if (f.duvida && s.tagDuvida) out.push({ k: "duvida", txt: "DÚVIDA", cls: "pm-tag-duvida", dica: f.duvidaTxt ? `Dúvida de ${f.duvidaTxt}` : undefined });
        if (f.rv && s.tagRv) out.push({ k: "rv", txt: "RV", cls: "pm-tag-rv" });
        if (f.recriar && s.tagRecriar) out.push({ k: "recriar", txt: "RECRIAR", cls: "pm-tag-recriar" });
        if (f.round && s.tagRound) out.push({ k: "round", txt: "ROUND", cls: "pm-tag-round" });
    }
    if (settings.store.tagJogo && !a && emJogo(id)) out.unshift({ k: "st-jogo", txt: "EM JOGO", cls: "pm-tag-jogo", dica: "Os dois pagaram e a partida está rolando" });
    // colocadas e tiradas na mão (botão direito no canal)
    const man = etqCanal[id];
    for (const tipo of man?.add ?? []) if (!out.some(t => tipoDaEtiqueta(t) === tipo)) out.push(etiquetaManual(tipo));
    // escondidas e renomeadas no .config
    const cfg = etiquetasCfg(), finais: Etiqueta[] = [], renomeadas = new Set<Etiqueta>();
    for (const t of out) {
        const tipo = tipoDaEtiqueta(t), c = cfg[tipo];
        if (c?.off || man?.del?.includes(tipo)) continue;
        const nome = c?.nome?.trim(), base = ETIQUETAS.find(e => e.tipo === tipo)?.base;
        if (nome && base && t.txt.includes(base)) { t.txt = t.txt.replace(base, nome); renomeadas.add(t); }
        finais.push(t);
    }
    out.length = 0; out.push(...finais);
    // várias na mesma fila: palavras curtas, para o nome do canal caber (as renomeadas ficam como você escreveu)
    if (out.filter(t => t.k !== "alerta").length > 1) for (const t of out) {
        if (renomeadas.has(t)) continue;
        const c = CURTAS.find(([longo]) => t.txt.startsWith(longo));
        if (c) { t.dica = t.txt + (t.dica ? ` · ${t.dica}` : ""); t.txt = t.txt.replace(c[0], c[1]); }
    }
    return out;
}

const temTimerAtivo = () => Object.values(filas).some(f => f.timer && !f.timer.parado && !f.pago);

/* ================= tickets ================= */
function tirarTicket(channelId: string) {
    if (!tickets.some(t => t.channelId === channelId)) return;
    tickets = tickets.filter(t => t.channelId !== channelId);
    salvarTickets(); atualizar();
}

// tópico = thread (tipos 10, 11 e 12 no Discord)
function ehTopico(canal: any): boolean {
    if (!canal) return false;
    if (typeof canal.isThread === "function") return canal.isThread();
    return [10, 11, 12].includes(canal.type);
}

function meMarcou(m: any, guildId?: string): boolean {
    const eu = UserStore.getCurrentUser()?.id;
    if (!eu || m.author?.id === eu) return false;
    if ((m.mentions ?? []).some((u: any) => (u?.id ?? u) === eu)) return true;
    if (settings.store.ticketCargos && guildId) {
        const meus = GuildMemberStore.getMember(guildId, eu)?.roles ?? [];
        if ((m.mention_roles ?? []).some((r: string) => meus.includes(r))) return true;
    }
    return false;
}

function processarTicket(m: any) {
    if (!settings.store.tickets) return;
    const canal: any = ChannelStore.getChannel(m.channel_id);
    const guildId = m.guild_id ?? canal?.guild_id;
    if (!meMarcou(m, guildId)) return;

    // só o tópico do ticket (thread), nunca o canal de abrir ticket em si
    if (!ehTopico(canal)) return;
    const pai: any = canal?.parent_id ? ChannelStore.getChannel(canal.parent_id) : null;
    const nomes = `${canal?.name ?? ""} ${pai?.name ?? ""}`.toLowerCase();
    if (!lista(settings.store.ticketPalavras).some(p => nomes.includes(p))) return;
    const txt = textoDasEmbeds(m) + "\n" + textoDosComponentes(m.components).join("\n");
    // só "Motivo: X" no começo da linha
    const motivo = txt.match(/(?:^|\n)[\s*_>]*motivo[\s*_]*:[\s*_]*([^\n*]+)/i)?.[1]?.trim();
    if (guildId && !historico.tickets.some(t => t.channelId === m.channel_id)) {
        historico.tickets.push({ channelId: m.channel_id, canal: canal.name, motivo, em: m.timestamp ? Date.parse(m.timestamp) || Date.now() : Date.now(), ...orgDe(guildId) });
        salvarHistorico();
    }
    if (SelectedChannelStore.getChannelId() === m.channel_id) return;
    if (tickets.some(t => t.channelId === m.channel_id)) return;

    tickets.push({
        channelId: m.channel_id,
        guildId,
        messageId: m.id,
        canal: canal?.name ?? m.channel_id,
        motivo,
        hora: m.timestamp ? Date.parse(m.timestamp) || Date.now() : Date.now()
    });
    log(`ticket: #${canal?.name ?? m.channel_id}`);
    salvarTickets(); atualizar();
}

/* ================= canais fechados ================= */
/** quando cada tópico fechou para você: o que veio antes disso é de outra fila */
let topicoFechou: Record<string, number> = {};
const salvarFechou = () => {
    const ids = Object.keys(topicoFechou);
    if (ids.length > 2000) for (const id of ids.slice(0, ids.length - 2000)) delete topicoFechou[id];
    DataStore.set(FECHOU_KEY, topicoFechou).catch(() => { });
};
/** a fila de agora começou em: o fechamento anterior do tópico ou a troca de número */
const inicioDaFila = (channelId: string) => Math.max(filas[channelId]?.ini ?? 0, topicoFechou[channelId] ?? 0);

/** você entrou no tópico: o que tinha dele (de outra partida) é esquecido, e nada de antes de agora conta */
function entrouNoTopico(channelId: string | undefined) {
    if (!channelId) return;
    const agora = Date.now();
    // o mesmo evento chega mais de uma vez: só conta uma
    if (topicoFechou[channelId] && agora - topicoFechou[channelId] < 150_000 && !filas[channelId]) return;
    if (filas[channelId]) {
        log(`#${filas[channelId].nome ?? channelId}: você entrou no tópico de novo -> partida nova, a anterior foi esquecida`);
        contarPartida(channelId);
        delete filas[channelId];
        salvarFilas(); agendarMarcacao();
    }
    limparResto(channelId, agora - 120_000);
    // 2 min de folga: o que os jogadores mandaram logo antes de você ser colocado ainda é desta partida
    topicoFechou[channelId] = agora - 120_000;
    salvarFechou();
}

/** análise e etiquetas postas na mão de antes de "desde" saem (são da partida anterior) */
function limparResto(channelId: string, desde: number) {
    const a = analises.find(x => x.channelId === channelId);
    if (a && a.pedidaEm < desde) { log(`#${a.canal}: análise da partida anterior removida`); concluir(channelId); }
    if (etqCanal[channelId]) { delete etqCanal[channelId]; salvarEtqCanal(); atualizar(); }
}
/** quando a partida deste tópico acabou (paga, .v, análise decidida); 0 = ainda rolando */
function terminouEm(channelId: string): number {
    const f = filas[channelId], a = analises.find(x => x.channelId === channelId);
    const decidida = a && (a.status ?? "pendente") !== "pendente" ? a.decididaEm ?? a.pedidaEm : 0;
    return Math.max(f?.pago && !f.pago.saindo ? f.pago.em : 0, f?.v?.em ?? 0, decidida);
}
/** outra partida no mesmo tópico: zera tudo (fila, análise, etiquetas na mão); o que veio antes de "desde" não conta */
function partidaNova(channelId: string, motivo: string, desde = Date.now()) {
    const f = filas[channelId];
    log(`#${f?.nome ?? (ChannelStore.getChannel(channelId) as any)?.name ?? channelId}: ${motivo} -> partida nova, etiquetas zeradas`);
    if (f) { contarPartida(channelId); delete filas[channelId]; salvarFilas(); }
    agendarConversa(channelId, 0);
    limparResto(channelId, desde);
    topicoFechou[channelId] = desde;
    salvarFechou();
    agendarMarcacao(); atualizar();
}

function fecharCanal(channelId: string | undefined, motivo: string) {
    if (!channelId) return;
    topicoFechou[channelId] = Date.now();
    salvarFechou();
    tirarTicket(channelId);
    const tk = historico.tickets.find(t => t.channelId === channelId);
    if (tk && !tk.fim) { tk.fim = Date.now(); salvarHistorico(); }
    agendarConversa(channelId, 0);
    if (filas[channelId]) { contarPartida(channelId); delete filas[channelId]; salvarFilas(); agendarMarcacao(); }
    if (etqCanal[channelId]) { delete etqCanal[channelId]; salvarEtqCanal(); atualizar(); }
    if (!analises.some(a => a.channelId === channelId)) return;
    log(`removido (${motivo}): ${channelId}`);
    concluir(channelId);
}

function canalFechado(id: string): boolean {
    const c: any = ChannelStore.getChannel(id);
    if (!c) return true;
    const meta = c.threadMetadata ?? c.thread_metadata;
    if (meta?.archived || meta?.locked) return true;
    // sumiu para você (tiraram o cargo / a permissão de ver): a fila acabou
    // (tópico não entra aqui: tópico privado pode não "ter permissão" pelo canal pai e mesmo assim você está nele; para tópico vale arquivar/tirar você)
    try { if (c.guild_id && (c.type === 0 || c.type === 5) && !PermissionStore.can(PermissionsBits.VIEW_CHANNEL, c)) return true; } catch { }
    return false;
}

/**
 * Os canais de fila são reaproveitados: o bot só renomeia para a próxima partida.
 * Só o número do fim identifica a partida ("💵 pagar-2 00-123" e "2-00-123" = 123),
 * então trocar emoji/texto não zera; trocar o número zera.
 */
function numeroDaFila(nome: string): string {
    const grupos = (nome ?? "").match(/\d+/g) ?? [];
    // "partida-59566", "partida-Full Ump e Xm8-566" e "pagar-0 60-566" são a mesma fila (566); "💵 2,00" só tem o valor
    return SO_VALOR_RE.test((nome ?? "").toLowerCase()) ? grupos.join("") : (grupos.at(-1) ?? "").slice(-3);
}

function canalRenomeado(channelId: string, nomeNovo: string) {
    const a = analises.find(x => x.channelId === channelId);
    if (a) {
        if (numeroDaFila(a.canal) !== numeroDaFila(nomeDaPartida(a.canal, nomeNovo))) {
            log(`#${a.canal} virou #${nomeNovo}: partida nova, análise removida`);
            concluir(channelId);
        } else if (a.canal !== nomeNovo) { a.canal = nomeNovo; salvar(); atualizar(); }
    }
    const f = filas[channelId];
    if (f && !f.nome) { f.nome = nomeNovo; salvarFilas(); } // filas salvas antes desta versão
    else if (f?.nome && numeroDaFila(f.nome) !== numeroDaFila(nomeDaPartida(f.nome, nomeNovo))) {
        log(`#${f.nome} virou #${nomeNovo}: partida nova, etiquetas zeradas`);
        contarPartida(channelId);
        agendarConversa(channelId, 0);
        filas[channelId] = filaNova(f, { nome: nomeNovo, ini: Date.now() });
        abriuFila(ChannelStore.getChannel(channelId));
        salvarFilas(); agendarMarcacao();
    }
}

const verificarCanais = seguro("verificarCanais", () => {
    const aberto = SelectedChannelStore.getChannelId();
    if (!aberto || !ChannelStore.getChannel(aberto)) return; // Discord ainda carregando
    const ids = new Set([...analises.map(a => a.channelId), ...tickets.map(t => t.channelId), ...historico.tickets.filter(t => !t.fim).map(t => t.channelId), ...Object.keys(filas)]);
    for (const id of ids) {
        if (canalFechado(id)) { fecharCanal(id, "verificação"); continue; }
        if (analises.some(a => a.channelId === id) && !ehPartida(ChannelStore.getChannel(id))) concluir(id);
        // marcado como fila por engano (ex: #comandos, #bate-papo, #sua-partida-aqui)
        const c: any = ChannelStore.getChannel(id);
        if (filas[id] && (canalNaoFila(c) || (!filas[id].bot && c?.name && !nomeDeFila(c.name)))) {
            log(`#${(ChannelStore.getChannel(id) as any)?.name} não é fila: etiquetas removidas`);
            delete filas[id]; salvarFilas(); agendarMarcacao();
            continue;
        }
        // renomeado enquanto o Discord estava fechado ou sem aviso
        const nome = (ChannelStore.getChannel(id) as any)?.name;
        if (nome) canalRenomeado(id, nome);
    }
});

/* ================= mesmo painel em todos os PCs da conta (sincronia.ts) ================= */
const DIAS_HIST = 6 * 86_400_000;
let sinc: Sincronia | null = null;
let contaPainel = "";                    // de qual conta é o painel que está na tela
let sincT: ReturnType<typeof setTimeout> | null = null;
let sincEspera = 0;
let semLogin = false;                    // esta conta não está conectada neste PC
const SEM_LOGIN_KEY = "PainelMediador_semLoginOculto";
let semLoginOculto: string[] = [];

/** fi:canal:partida:campo | an:canal | tk:canal | li:aviso | px:pix | pg:canal:hora | pt/mc/tf:canal:hora | dc:hora | go:jogador | cf:respostas | cf:salas */
function lerPainel(): Pedacos {
    const o: Pedacos = {};
    for (const [id, f] of Object.entries(filas)) {
        const num = numeroDaFila(f.nome ?? (ChannelStore.getChannel(id) as any)?.name ?? "");
        for (const [k, v] of Object.entries(f)) {
            if (k === "nome" || v == null || (k === "hist" && !Object.keys(v as object).length)) continue;
            o[`fi:${id}:${num}:${k}`] = JSON.stringify(v);
        }
    }
    for (const a of analises) o[`an:${a.channelId}`] = JSON.stringify(a);
    for (const t of tickets) o[`tk:${t.channelId}`] = JSON.stringify(t);
    for (const [k, v] of Object.entries(lidos)) o[`li:${k}`] = JSON.stringify(v);
    for (const [k, v] of Object.entries(pixCarteira)) o[`px:${k}`] = JSON.stringify(v);
    for (const p of historico.pagos) o[`pg:${p.channelId}:${p.em}`] = JSON.stringify(p);
    for (const p of historico.partidas) o[`pt:${p.channelId}:${p.v}`] = JSON.stringify(p);
    for (const p of historico.marcadas) o[`mc:${p.channelId}:${p.em}`] = JSON.stringify(p);
    for (const p of historico.tickets) o[`tf:${p.channelId}:${p.em}`] = JSON.stringify(p);
    for (const d of historico.decisoes) o[`dc:${d.em}`] = JSON.stringify(d);
    for (const [k, v] of Object.entries(golpistas)) o[`go:${k}`] = JSON.stringify(v);
    for (const [k, v] of Object.entries(servs)) o[`sv:${k}`] = JSON.stringify(v);
    for (const [k, v] of Object.entries(novaSala)) o[`sl:${k}`] = JSON.stringify(v);
    for (const [k, v] of Object.entries(regrasIA)) o[`rg:${k}`] = JSON.stringify(v);
    if (Object.keys(salas).length) o["cf:salas"] = JSON.stringify(salas);
    if (respostas.length) o["cf:respostas"] = JSON.stringify(respostas);
    return o;
}

function aplicarPedaco(k: string, v: string | null, primeira = false) {
    const [tipo, a, num, campo] = k.split(":");
    const x = v === null ? null : JSON.parse(v);
    const por = (o: Record<string, any>, id: string) => { if (x === null) delete o[id]; else o[id] = x; };
    switch (tipo) {
        case "fi": {
            if (x === null && !filas[a]) return;
            // dado de antes desta fila começar (partida anterior do mesmo tópico): o outro PC ainda tinha, aqui não volta
            const quando = x && typeof x === "object" ? Number(x.em ?? x.inicio ?? 0) : 0;
            if (quando && inicioDaFila(a) && quando < inicioDaFila(a) - 60_000) return;
            const nome: string = (ChannelStore.getChannel(a) as any)?.name ?? num;
            const f: any = filas[a] ??= { hist: {}, nome: SO_PAGAR_RE.test(nome) ? `partida-${num}` : nome };
            if (x === null && campo === "hist") f.hist = {}; else por(f, campo);
            return;
        }
        case "an": analises = analises.filter(y => y.channelId !== a); if (x) analises.push(x); return;
        case "tk": tickets = tickets.filter(y => y.channelId !== a); if (x) tickets.push(x); return;
        case "li": return por(lidos, k.slice(3));
        case "px": return por(pixCarteira, a);
        case "pg": historico.pagos = historico.pagos.filter(p => `${p.channelId}:${p.em}` !== k.slice(3)); if (x) historico.pagos.push(x); return;
        case "pt": historico.partidas = historico.partidas.filter(p => `${p.channelId}:${p.v}` !== k.slice(3)); if (x) historico.partidas.push(x); return;
        case "mc": historico.marcadas = historico.marcadas.filter(p => `${p.channelId}:${p.em}` !== k.slice(3)); if (x) historico.marcadas.push(x); return;
        case "tf": historico.tickets = historico.tickets.filter(p => `${p.channelId}:${p.em}` !== k.slice(3)); if (x) historico.tickets.push(x); return;
        case "dc": historico.decisoes = historico.decisoes.filter(d => String(d.em) !== a); if (x) historico.decisoes.push(x); return;
        case "go": return por(golpistas, a);
        case "rg": return por(regrasIA, a);
        case "sl": return por(novaSala, a);
        case "sv":
            por(servs, a);
            if (x === 0) {
                const dali = (id: string) => (ChannelStore.getChannel(id) as any)?.guild_id === a;
                for (const id of Object.keys(filas)) if (dali(id)) delete filas[id];
                analises = analises.filter(y => !dali(y.channelId));
            }
            return;
        // primeira vez neste PC: junta as frases daqui com as da conta
        case "cf":
            if (a === "salas") salas = { ...(primeira ? salas : {}), ...(x ?? {}) };
            else respostas = [...(x ?? []), ...(primeira ? respostas.filter(y => !(x ?? []).some((z: any) => z.texto === y.texto)) : [])];
    }
}

function valePedaco(k: string): boolean {
    const [tipo, a, num] = k.split(":");
    switch (tipo) {
        // o mesmo canal é usado em várias partidas: só vale a partida de agora
        case "fi": {
            const c: any = ChannelStore.getChannel(a);
            // canal que sumiu para você: nada dele volta pela sincronização
            return !!c && !canalFechado(a) && !canalNaoFila(c) && (SO_PAGAR_RE.test(c.name) || numeroDaFila(c.name) === num) && (!filas[a]?.nome || numeroDaFila(filas[a].nome!) === num);
        }
        case "an": case "tk": return !canalFechado(a);
        case "li": return !!ChannelStore.getChannel(num);
        case "pg": case "pt": case "mc": case "tf": return Date.now() - Number(num) < DIAS_HIST;
        case "dc": return Date.now() - Number(a) < DIAS_HIST;
    }
    return true;
}

function salvarPainel() {
    salvar(); salvarTickets(); salvarFilas(); salvarPix(); salvarHistorico();
    DataStore.set(LIDOS_KEY, lidos).catch(e => log("erro ao salvar avisos lidos", e));
    DataStore.set(GOLPE_KEY, golpistas).catch(e => log("erro ao salvar golpistas", e));
    DataStore.set(RAPIDAS_KEY, respostas).catch(e => log("erro ao salvar respostas rápidas", e));
    DataStore.set(SALAS_KEY, salas).catch(e => log("erro ao salvar salas", e));
    salvarRegras(); salvarNovaSala();
    DataStore.set(SERVS_KEY, servs).catch(e => log("erro ao salvar servidores", e));
    atualizar();
}

function novaSincronia(conta: string, base: Pedacos | null) {
    if (sinc) sinc.parada = true;
    contaPainel = conta;
    sinc = new Sincronia({
        ler: lerPainel, aplicar: aplicarPedaco, vale: valePedaco,
        podeApagar: k => k.startsWith("fi:") ? !canalFechado(k.split(":")[1]) : valePedaco(k),
        async trocar(corpo) {
            const r = await Native.carteiraApi(conta, "POST", "/api/painel", corpo);
            if (semLogin !== (r.status === 401)) { semLogin = r.status === 401; desenharPainel(); }
            if (r.status === 200 && Array.isArray(r.json?.mudancas)) return r.json;
            // sem carteira conectada ou sem internet: tenta de novo depois
            sincEspera = Date.now() + 15_000;
            return null;
        },
        mudou: salvarPainel,
        guardar(b) {
            // depois do painel: se o Discord fechar no meio, nada parece "apagado"
            if (sincT) clearTimeout(sincT);
            sincT = setTimeout(() => DataStore.set(SINC_KEY, { conta, base: b }).catch(e => log("erro ao salvar sincronia", e)), 2000);
        }
    }, base);
}

/** entrou com outra conta neste PC: guarda o painel da anterior e mostra o da nova */
let trocando = false;
let carregado = false;                   // antes de carregar, o painel está vazio e não pode ser salvo
async function conferirConta() {
    const conta = minhaConta();
    if (!carregado || !conta || conta === contaPainel || trocando) return;
    trocando = true;
    try {
        const antiga = contaPainel, base = sinc?.base ?? null;
        if (sinc) sinc.parada = true;
        if (sincT) clearTimeout(sincT);
        const guardado = await DataStore.get<{ painel: Pedacos; base: Pedacos | null; }>(`${SINC_KEY}_${conta}`);
        if (antiga) {
            await DataStore.set(`${SINC_KEY}_${antiga}`, { painel: lerPainel(), base });
            filas = {}; analises = []; tickets = []; lidos = {}; pixCarteira = {}; historico = historicoVazio(); servs = {}; regrasIA = {}; novaSala = {};
            // conta nova neste PC começa com os jogadores marcados e as frases que já estavam aqui
            if (guardado) { golpistas = {}; respostas = []; salas = {}; }
            for (const [k, v] of Object.entries(guardado?.painel ?? {})) aplicarPedaco(k, v);
            for (const o of [conversas, fechadas, aEnviar, jaEnviadas, faseDesde]) for (const k of Object.keys(o)) delete (o as any)[k];
            sigVivo = sigServs = ""; siteFechado = 0;
            log("outra conta do Discord: painel trocado");
        }
        novaSincronia(conta, guardado?.base ?? null);
        await DataStore.set(SINC_KEY, { conta, base: guardado?.base ?? null });
        salvarPainel();
    } finally { trocando = false; }
}

async function sincronizar() {
    await conferirConta();
    if (!sinc || trocando || !settings.store.sincronizar || !Native?.carteiraApi || Date.now() < sincEspera) return;
    await sinc.rodada();
}

/* ================= site da Vegas: filas ao vivo e conversas ================= */
interface MsgSite { id: string; t: number; nome: string; cor?: string; avatar?: string; bot?: boolean; eu?: boolean; txt: string; imgs: Fig[]; v: 2; figs?: Fig[]; emb?: any[]; comp?: any[]; st?: string[]; re?: { n: string; t: string; }; }
interface Fig { url: string; w?: number; h?: number; }
const conversas: Record<string, Map<string, MsgSite>> = {};                    // o que foi dito nas filas abertas
const aEnviar: Record<string, { quando: number; chave: string; fim: boolean; }> = {};
const jaEnviadas: Record<string, Map<string, string>> = {};
const faseDesde: Record<string, { fase: string; t: number; }> = {};
let siteFechado = 0;                     // o servidor avisou que o site ainda não abriu para esta conta
let sigVivo = "", ultimoVivo = 0, sigServs = "";
let siteEspera = 0;
let mandando = false;

// o site mostra a mensagem igual à do Discord: o texto vai cru, só as menções viram nome (entre \uE000 e \uE001)
const menc = (t: string) => `\uE000${t}\uE001`;
let guildDaMsg: string | undefined;
const textoDoSite = (t: any) => typeof t !== "string" ? "" : t.replace(/<@!?(\d+)>/g, (_, id) => menc("@" + (nomeDe(id, guildDaMsg) ?? "alguém")))
    .replace(/<@&\d+>/g, () => menc("@cargo")).replace(/<#(\d+)>/g, (_, id) => menc("#" + ((ChannelStore.getChannel(id) as any)?.name ?? "canal"))).slice(0, 3500);
const corDoSite = (c: any) => typeof c === "number" ? "#" + c.toString(16).padStart(6, "0") : typeof c === "string" ? c : undefined;

function paraSite(m: any): MsgSite | null {
    if (!m?.id || !m.author?.id) return null;
    guildDaMsg = (ChannelStore.getChannel(m.channel_id) as any)?.guild_id;
    const membro = guildDaMsg ? GuildMemberStore.getMember(guildDaMsg, m.author.id) : null;
    const figs: Fig[] = [];
    const fig = (x: any) => {
        const url = x?.proxy_url ?? x?.proxyURL ?? x?.proxyUrl ?? x?.url;
        return typeof url === "string" && url.startsWith("https://") && figs.length < 10 ? figs.push({ url, w: x.width, h: x.height }) - 1 : undefined;
    };
    const anexos = [...(m.attachments ?? []), ...(m.message_snapshots ?? m.messageSnapshots ?? []).flatMap((x: any) => x?.message?.attachments ?? [])];
    const imgs: Fig[] = anexos.filter((a: any) => (a.content_type ?? a.contentType ?? "").startsWith("image") || /\.(png|jpe?g|webp|gif)$/i.test(a.filename ?? ""))
        .map((a: any) => ({ url: a.url, w: a.width, h: a.height }));
    const emb = (m.embeds ?? []).slice(0, 10).map((e: any) => ({
        c: corDoSite(e.color), a: e.author?.name, t: textoDoSite(e.rawTitle ?? e.title), u: e.url, d: textoDoSite(e.rawDescription ?? e.description),
        f: (e.fields ?? []).map((f: any) => ({ n: textoDoSite(f.rawName ?? f.name), v: textoDoSite(f.rawValue ?? f.value), i: !!f.inline })),
        img: fig(e.image), th: fig(e.thumbnail), r: e.footer?.text
    }));
    const em = (e: any) => !e ? undefined : e.id ? `<${e.animated ? "a" : ""}:${e.name}:${e.id}>` : e.name;
    const comp = (c: any): any => {
        const f = () => (c.components ?? []).map(comp).filter(Boolean);
        switch (c?.type) {
            case 1: return { k: "l", f: f() };
            case 2: return { k: "b", t: c.label, e: em(c.emoji), s: c.style, u: c.url };
            case 3: case 5: case 6: case 7: case 8: return { k: "s", t: c.placeholder };
            case 9: return { k: "sec", f: f(), a: c.accessory && comp(c.accessory) };
            case 10: return { k: "t", t: textoDoSite(c.content) };
            case 11: return { k: "th", i: fig(c.media) };
            case 12: return { k: "g", i: (c.items ?? []).map((x: any) => fig(x.media)) };
            case 14: return { k: "hr" };
            case 17: return { k: "cx", c: corDoSite(c.accent_color ?? c.accentColor), f: f() };
        }
        return null;
    };
    const cs = (m.components ?? []).map(comp).filter(Boolean), txt = textoDoSite(textoComEncaminhadas(m)).trim();
    // figurinhas (3 = animação que não é imagem) e a mensagem que está sendo respondida
    const st = (m.sticker_items ?? m.stickerItems ?? []).filter((x: any) => x.format_type !== 3).map((x: any) => x.id);
    const ref = m.message_reference ?? m.messageReference, alvo: any = m.referenced_message ?? (ref?.message_id && MessageStore.getMessage(ref.channel_id, ref.message_id));
    const re = alvo?.author ? { n: nomeDe(alvo.author.id, guildDaMsg) ?? alvo.author.globalName ?? alvo.author.global_name ?? alvo.author.username, t: textoDoSite(alvo.content).slice(0, 120) || "imagem" } : undefined;
    if (!txt && !imgs.length && !emb.length && !cs.length && !st.length) return null;
    const { id, avatar, bot } = m.author;
    return {
        id: m.id, t: new Date(m.timestamp).getTime() || Date.now(), nome: membro?.nick ?? m.member?.nick ?? m.author.globalName ?? m.author.global_name ?? m.author.username ?? "Jogador", cor: membro?.colorString ?? undefined,
        avatar: avatar ? `https://cdn.discordapp.com/avatars/${id}/${avatar}.png?size=64` : undefined, bot: !!bot, eu: id === minhaConta(), txt, imgs, v: 2,
        figs: figs.length ? figs : undefined, emb: emb.length ? emb : undefined, comp: cs.length ? cs : undefined, st: st.length ? st : undefined, re
    };
}

/** só as conversas que são suas: fila em que você deu vitória, pagou ou foi marcado, e ticket em que te chamaram */
const conversaMinha = (canal: string) => {
    const f = filas[canal];
    return !!(f?.v || f?.marcado || f?.pago) || historico.tickets.some(t => t.channelId === canal);
};

function guardarMensagem(m: any) {
    if (!settings.store.sincronizar || Date.now() < siteFechado) return;
    const canal: any = ChannelStore.getChannel(m.channel_id);
    if (!canal || !(ehFila(canal) || historico.tickets.some(t => t.channelId === canal.id))) return;
    const x = paraSite(m);
    if (!x) return;
    const c = conversas[canal.id] ??= new Map();
    c.set(x.id, x);
    if (c.size > 300) c.delete(c.keys().next().value!);
    if (conversaMinha(canal.id)) agendarConversa(canal.id, 30_000);
}

function agendarConversa(canal: string, espera: number) {
    if (!settings.store.sincronizar || Date.now() < siteFechado || !conversaMinha(canal)) {
        if (espera === 0) delete conversas[canal]; // fila de outro mediador: não guarda nada
        return;
    }
    const ticket = historico.tickets.some(t => t.channelId === canal), f = filas[canal];
    const chave = `${canal}:${ticket ? "t" : numeroDaFila(f?.nome ?? (ChannelStore.getChannel(canal) as any)?.name ?? "")}`;
    // junta o que já estava carregado na tela, sem pedir nada ao Discord
    const c = conversas[canal] ??= new Map();
    for (const m of (MessageStore.getMessages(canal) as any)?.toArray?.() ?? []) {
        const x = !c.has(m.id) && paraSite(m);
        if (x && x.t >= (f?.ini ?? 0)) c.set(x.id, x);
    }
    const antes = aEnviar[chave];
    aEnviar[chave] = { chave, quando: Math.min(antes?.quando ?? Infinity, Date.now() + espera), fim: espera === 0 };
    if (espera === 0) { fechadas[chave] = c; delete conversas[canal]; }
}
const fechadas: Record<string, Map<string, MsgSite>> = {};

async function mandarConversa(e: { chave: string; fim: boolean; }): Promise<boolean> {
    const canal = e.chave.split(":")[0], msgs = fechadas[e.chave] ?? conversas[canal], ja = jaEnviadas[e.chave] ??= new Map();
    const novas = [...msgs?.values() ?? []].filter(m => ja.get(m.id) !== JSON.stringify(m)).slice(0, 25);
    if (novas.length) {
        const r = await Native.carteiraApi(minhaConta(), "POST", "/api/conversa", { chave: e.chave, msgs: novas });
        if (r.status === 400 && r.json?.erro) log("site: conversa recusada: " + r.json.erro.mensagem);
        else if (r.status !== 200) return false;
        if (r.json?.aberto === false) { siteFechado = Date.now() + 3_600_000; return true; }
        for (const m of novas) ja.set(m.id, JSON.stringify(m));
        if (novas.length === 25) return false; // tem mais
    }
    if (fechadas[e.chave]) { delete fechadas[e.chave]; delete jaEnviadas[e.chave]; }
    return true;
}

async function mandarParaSite() {
    if (mandando || trocando || semLogin || !carregado || !settings.store.sincronizar || !Native?.carteiraApi || Date.now() < Math.max(siteFechado, siteEspera)) return;
    mandando = true;
    try {
        const lst = filasAtivas().map(x => {
            const f = filas[x.id], d = faseDesde[x.id]?.fase === x.fase ? faseDesde[x.id] : faseDesde[x.id] = { fase: x.fase, t: f?.timer?.inicio && x.fase === "pagar" ? f.timer.inicio : x.ultima };
            return { id: x.id, canal: nomeCurto(x.canal.name), valor: valorDaFila(x.id, x.canal.name) ?? 0, fase: x.fase, desde: d.t, ini: f?.ini, jog: f?.jog, ...orgDe(x.canal.guild_id) };
        });
        const sig = JSON.stringify(lst);
        if (sig !== sigVivo || Date.now() - ultimoVivo > 60_000) {
            const servidores = Object.values(GuildStore.getGuilds()).map((g: any) => ({ id: g.id, nome: g.name, icone: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=96` : undefined }));
            const ss = minhaConta() + JSON.stringify(servidores);
            const r = await Native.carteiraApi(minhaConta(), "POST", "/api/aovivo", { ver: gitHash, filas: lst, servidores: ss === sigServs ? undefined : servidores });
            if (r.status !== 200) { siteEspera = Date.now() + 15_000; return; }
            const nova = !!r.json?.nova && Date.now() > adiarVersao;
            if (nova !== versaoNova) { versaoNova = nova; desenharPainel(); }
            if (r.json?.aberto === false) { siteFechado = Date.now() + 3_600_000; return; }
            sigVivo = sig; sigServs = ss; ultimoVivo = Date.now();
        }
        for (const e of Object.values(aEnviar)) {
            if (e.quando > Date.now()) continue;
            if (await mandarConversa(e)) delete aEnviar[e.chave]; else e.quando = Date.now() + 5000;
            break; // uma por vez
        }
    } finally { mandando = false; }
}

/* ================= avisos na direita ================= */
type TipoAviso = "pix" | "pagar" | "analise" | "bug" | "cancelar" | "inativa" | "golpe" | "troco";
interface Aviso {
    id: string; tipo: TipoAviso; channelId: string; guildId?: string; titulo: string; texto: string; desde: number; link?: string;
    servidor?: string; nomeCompleto?: string;
}

const AVISO_TITULO: Record<TipoAviso, string> = {
    pix: "Carteira",
    pagar: "Fila para pagar", analise: "Análise parada", bug: "Sala bugada",
    cancelar: "Pedido de cancelar", inativa: "Fila inativa", golpe: "Pessoa suspeita", troco: "Pagou diferente"
};

// aviso que você marcou como lido (id -> "desde" daquele aviso); volta se acontecer de novo
let lidos: Record<string, number> = {};
let sigAvisos = "";

function marcarLido(a: Aviso) {
    if (a.tipo === "pix") { delete pixCarteira[a.id.slice(4)]; salvarPix(); sigAvisos = ""; desenharPainel(); return; }
    lidos[a.id] = a.desde;
    // limpa lidos de canais que não existem mais
    for (const k of Object.keys(lidos)) if (!ChannelStore.getChannel(k.split(":")[1])) delete lidos[k];
    DataStore.set(LIDOS_KEY, lidos).catch(e => log("erro ao salvar avisos lidos", e));
    sigAvisos = "";
    desenharPainel();
}

const nomeCurto = (n: string) => n.replace(/^[^\p{L}\p{N}]+/u, "").trim() || n;
const minDesde = (t: number) => Math.max(0, Math.floor((Date.now() - t) / 60_000));

function calcularAvisos(): Aviso[] {
    const s = settings.store;
    if (!s.avisos) return [];
    const out: Aviso[] = [];
    const agora = Date.now();
    const add = (a: Omit<Aviso, "id">) => {
        const id = `${a.tipo}:${a.channelId}`;
        if ((lidos[id] ?? 0) >= a.desde) return;
        out.push({ ...a, id });
    };

    const guildAberta = SelectedGuildStore.getGuildId();
    for (const [id, f] of Object.entries(filas)) {
        const canal: any = ChannelStore.getChannel(id);
        if (!canal) continue;
        // canal reaproveitado para outra partida e o aviso de renomear não chegou: zera agora
        if (f.nome && numeroDaFila(f.nome) !== numeroDaFila(nomeDaPartida(f.nome, canal.name))) { canalRenomeado(id, canal.name); continue; }
        const outroServidor = canal.guild_id && canal.guild_id !== guildAberta ? GuildStore.getGuild(canal.guild_id)?.name : undefined;
        const base = { channelId: id, guildId: canal.guild_id, titulo: nomeCurto(canal.name), servidor: outroServidor, nomeCompleto: canal.name };
        const valor = valorNumDoCanal(canal.name);
        const num = SO_VALOR_RE.test(canal.name.toLowerCase()) || SO_PAGAR_RE.test(canal.name) ? undefined : canal.name.match(/(\d+)\D*$/)?.[1];
        const tituloValor = valor ? `R$ ${reais(valor)}${num ? ` · ${num}` : ""}` : base.titulo;

        if (s.avisoPagar && f.timer && !f.timer.parado && !f.pago) {
            const fim = fimDoPrazo(f);
            if (fim <= agora) add({ ...base, tipo: "pagar", titulo: tituloValor, desde: fim, texto: `${minDesde(fim)} min sem pagar` });
        }
        const deVerdade = f.bot || !!f.timer || !!f.pix || f.pixOk;
        if (s.avisoBug && deVerdade && f.bug && f.bug > (f.resp ?? 0) && agora - f.bug < 3 * 3_600_000)
            add({ ...base, tipo: "bug", desde: f.bug, texto: `Disseram que bugou · há ${minDesde(f.bug)} min` });
        if (s.avisoCancelar && deVerdade && f.cancelar && f.cancelar > (f.resp ?? 0) && agora - f.cancelar < 3 * 3_600_000)
            add({ ...base, tipo: "cancelar", desde: f.cancelar, texto: `Pediram para cancelar · há ${minDesde(f.cancelar)} min` });
        if (s.avisoGolpe && f.golpe?.length && !f.golpeOculto) {
            add({ ...base, tipo: "golpe", desde: f.golpeEm ?? 1, texto: f.mesmaChave ? `${f.mesmaChave} usou a chave Pix de ${nomesSuspeitos(f)}` : `Suspeito: ${nomesSuspeitos(f)}` });
        }
        const troco = trocoDaFila(f);
        if (troco.length && !f.pago) add({ ...base, tipo: "troco", titulo: tituloValor, desde: f.recEm ?? 1, texto: troco.map(textoTroco).join(" · ") });
        // jogando, ninguém escreve: só avisa se passar do tempo de uma partida. Fila se formando (ninguém pagou) não avisa
        const limite = f.pixOk ? s.tempoJogando || 30 : f.pix === "1/2" ? s.tempoInativa || 10 : Infinity;
        const parada = f.ultima ? agora - f.ultima : 0;
        // e só fila de verdade (o bot da fila mandou coisa nela), não canal com nome parecido
        if (s.avisoInativa && f.bot && f.ultima && !f.pago && !f.dev && parada > limite * 60_000 && parada < 3 * 3_600_000)
            add({ ...base, tipo: "inativa", desde: f.ultima, texto: `Sem mensagem há ${minDesde(f.ultima)} min` });
    }

    for (const [id, x] of Object.entries(pixCarteira)) {
        if (!x.fim || x.fim === "PAGO" || x.conta !== minhaConta()) continue; // só avisa quando o Pix não deu certo
        out.push({
            id: `pix:${id}`, tipo: "pix", channelId: x.canal, guildId: (ChannelStore.getChannel(x.canal) as any)?.guild_id, desde: x.fimEm ?? x.inicio,
            titulo: `${dinheiro(x.valorCents)} · ${x.jogador}`,
            texto: `${x.motivo ? `Não pagou: ${x.motivo}` : "Não pagou"}. O valor voltou para a carteira`
        });
    }

    if (s.avisoAnalise) {
        for (const a of analises) {
            if ((a.status ?? "pendente") !== "pendente" || a.entrouEm) continue;
            if (agora - a.pedidaEm < (s.tempoAnaliseParada || 5) * 60_000) continue;
            add({
                tipo: "analise", channelId: a.channelId, guildId: a.guildId, titulo: nomeCurto(a.canal), link: a.link,
                desde: a.pedidaEm, texto: `Pedida às ${hora(a.pedidaEm)} · ${minDesde(a.pedidaEm)} min parada`
            });
        }
    }
    return out.sort((a, b) => a.desde - b.desde);
}

/* ---------- alerta de Pague aqui / renovação (meio da tela + sirene) ---------- */
const alertados: Record<string, number> = {};
let popupAlerta: HTMLDivElement | null = null;

// sem acento: "renovação" escrito de outro jeito (ou com ç/ã montados diferente) também conta
const semAcento = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
function ehPagueAqui(canal: any): boolean {
    // o nome tem que COMEÇAR com a palavra (tirando emoji e "・" da frente): "💰・renovação" conta,
    // "bot-renovação-auto" (canal de loja de bot) não
    const nome = semAcento(canal?.name ?? "").replace(/^[^a-z0-9]+/, "");
    if (!nome || /(^|[^a-z])bots?([^a-z]|$)/.test(nome)) return false;
    return lista(settings.store.palavrasPagueAqui).some(p => { const w = semAcento(p).trim(); return !!w && nome.startsWith(w); });
}

function sirene() {
    try {
        const ctx = new AudioContext();
        // sem clique recente o Discord pode deixar o som "pausado": pede para tocar mesmo assim
        if (ctx.state === "suspended") ctx.resume().catch(e => log("sirene pausada", e));
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = "sawtooth";
        g.gain.value = 0.06;
        o.connect(g); g.connect(ctx.destination);
        const t = ctx.currentTime;
        for (let i = 0; i < 6; i++) {
            o.frequency.setValueAtTime(650, t + i * 0.5);
            o.frequency.linearRampToValueAtTime(1100, t + i * 0.5 + 0.25);
            o.frequency.linearRampToValueAtTime(650, t + i * 0.5 + 0.5);
        }
        o.start(t); o.stop(t + 3);
        o.onended = () => ctx.close();
    } catch (e) { log("erro na sirene", e); }
}

function alertaPagueAqui(canal: any) {
    if (!settings.store.alertaPagueAqui || !canal?.id) return;
    if (Date.now() - (alertados[canal.id] ?? 0) < 10 * 60_000) return; // no máximo 1 a cada 10 min por canal
    alertados[canal.id] = Date.now();
    popupAlerta?.remove();
    const fundo = el("div", "pm-alerta-fundo") as HTMLDivElement;
    const card = el("div", "pm-alerta");
    const ir = el("button", "pm-alerta-ir", "Ir para o canal");
    ir.onclick = () => { irPara(canal.guild_id, canal.id); fechar(); };
    const fecharBt = el("button", "pm-alerta-fechar", "Fechar");
    const fechar = () => { fundo.remove(); if (popupAlerta === fundo) popupAlerta = null; };
    fecharBt.onclick = fechar;
    const bts = el("div", "pm-alerta-bts");
    bts.append(ir, fecharBt);
    card.append(el("div", "pm-alerta-ic", "🚨"), el("div", "pm-alerta-tit", "Pague aqui / renovação"),
        el("div", "pm-alerta-sub", `#${nomeCurto(canal.name)}`), bts);
    fundo.append(card);
    fundo.onclick = ev => { if (ev.target === fundo) fechar(); };
    document.body.append(fundo);
    popupAlerta = fundo;
    if (settings.store.somAlerta) sirene();
    log(`alerta de pague aqui: #${canal.name}`);
}

/** canal de renovação que já existia fechado e abriu para você (pelo canal ou por cargo) */
const vePagueAqui: Record<string, boolean> = {};
let pagueConferido = false;
const orgsPague = new Set<string>();
function conferirPagueAqui() {
    if (!settings.store.alertaPagueAqui) return;
    for (const gid of Object.keys(GuildStore.getGuilds())) {
        if (ignorado(gid)) continue;
        for (const c of Object.values(ChannelStore.getMutableGuildChannelsForGuild(gid) ?? {}) as any[]) {
            if (c?.type === 4 || !ehPagueAqui(c)) continue; // categoria não conta
            const ve = PermissionStore.can(PermissionsBits.VIEW_CHANNEL, c);
            // só avisa quando ERA fechado (ou nem aparecia) e abriu; na primeira passada só anota
            // org que acabou de carregar: só anota (não dispara por tudo que já estava aberto)
            if (pagueConferido && ve && vePagueAqui[c.id] !== true && orgsPague.has(gid)) alertaPagueAqui(c);
            // abriu o Discord com a renovação aberta e mensagem que você não leu: avisa também
            else if (ve && !orgsPague.has(gid) && ReadStateStore.hasUnread(c.id)) alertaPagueAqui(c);
            vePagueAqui[c.id] = ve;
        }
        orgsPague.add(gid);
    }
    pagueConferido = true;
}

/* ================= resumo do dia (Ctrl+Alt+R) ================= */
let popupResumo: HTMLDivElement | null = null;

function fecharResumo() { popupResumo?.remove(); popupResumo = null; }

/** quanto você ganha por fila nesse servidor: "30c", "0,40" ou "10%" */
function salaDe(orgId: string, valor: number | undefined, auto = 0): number {
    const t = (salas[orgId] ?? settings.store.taxaFila ?? "").trim();
    if (!t) return auto;
    if (t.endsWith("%")) return valor ? Math.round(valor * (parseFloat(t.replace(",", ".")) || 0)) / 100 : 0;
    const cent = /^(\d+)\s*c/i.exec(t)?.[1];
    return cent ? +cent / 100 : lerValor(t) ?? 0;
}

function dadosResumo() {
    const ini = new Date(); ini.setHours(0, 0, 0, 0);
    const hoje = historico.partidas.filter(p => p.v >= ini.getTime()).sort((a, b) => a.v - b.v);
    const orgs = [...new Set(hoje.map(p => p.orgId))].map(id => {
        const lst = hoje.filter(p => p.orgId === id);
        return { id, nome: lst.at(-1)!.org, lst, total: lst.reduce((t, p) => t + (p.valor ?? 0), 0), sala: lst.reduce((t, p) => t + salaDe(id, p.valor, p.g ?? salaNoNome(p.org)), 0) };
    }).sort((a, b) => b.lst.length - a.lst.length);
    const pagos = historico.pagos.filter(p => p.em >= ini.getTime());
    const faltam = Object.entries(filas)
        .filter(([id, f]) => f.timer && !f.timer.parado && !f.pago && ChannelStore.getChannel(id))
        .map(([id]) => ({ canal: (ChannelStore.getChannel(id) as any).name as string, valor: valorNumDoCanal((ChannelStore.getChannel(id) as any).name) }));
    const dec = historico.decisoes.filter(d => d.em >= ini.getTime());
    return {
        partidas: hoje.length, orgs, total: orgs.reduce((t, o) => t + o.total, 0), salas: orgs.reduce((t, o) => t + o.sala, 0),
        pagos: pagos.length, totalPago: pagos.reduce((t, p) => t + (p.valor ?? 0), 0),
        faltam, totalFalta: faltam.reduce((t, f) => t + (f.valor ?? 0), 0),
        ss: dec.filter(d => d.status === "ss").length, venc: dec.filter(d => d.status === "vencedor").length, wo: dec.filter(d => d.status === "wo").length
    };
}

function textoResumo(): string {
    const d = dadosResumo();
    const linhas = [
        `📊 Resumo ${new Date().toLocaleDateString("pt-BR")}`,
        `Partidas: ${d.partidas} (R$ ${reais(d.total)} em apostas)`,
        `Filas pagas: ${d.pagos} (R$ ${reais(d.totalPago)})`,
        `Falta pagar: ${d.faltam.length}${d.faltam.length ? ` (R$ ${reais(d.totalFalta)})` : ""}`
    ];
    if (d.salas) linhas.push(`Ganhei: R$ ${reais(d.salas)}`);
    if (d.ss || d.venc || d.wo) linhas.push(`Análises: ${d.ss + d.venc + d.wo} (${d.ss} SS, ${d.venc} vencedor, ${d.wo} W.O.)`);
    for (const o of d.orgs) {
        linhas.push("", `${o.nome}: ${o.lst.length} partida${o.lst.length > 1 ? "s" : ""} · R$ ${reais(o.total)}${o.sala ? ` · ganhei R$ ${reais(o.sala)}` : ""}`);
        for (const p of o.lst) linhas.push(`${hora(p.v)} · ${nomeCurto(p.canal)} · ${p.valor ? `R$ ${reais(p.valor)}` : "?"}`);
    }
    return linhas.join("\n");
}

function abrirResumo() {
    if (popupResumo) { fecharResumo(); return; }
    const d = dadosResumo();
    const fundo = el("div", "pm-qr-fundo") as HTMLDivElement;
    fundo.tabIndex = -1;
    fundo.onclick = ev => { if (ev.target === fundo) fecharResumo(); };
    fundo.onkeydown = ev => { if (ev.key === "Escape") fecharResumo(); };
    const card = el("div", "pm-res");
    const topo = el("div", "pm-qr-topo");
    const esq = el("div");
    esq.append(el("div", "pm-res-tit", "Resumo do dia"), el("div", "pm-qr-sub", new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit" })));
    const x = el("button", "pm-qr-x", "✕");
    x.onclick = fecharResumo;
    topo.append(esq, x);

    const grade = el("div", "pm-res-grade");
    const bloco = (rot: string, val: string, cls = "") => {
        const b = el("div", "pm-res-bloco " + cls);
        const v = el("div", "pm-res-val", val);
        b.append(v, el("div", "pm-res-rot", rot));
        grade.append(b);
        return v;
    };
    bloco("partidas", String(d.partidas));
    bloco("total em apostas", `R$ ${reais(d.total)}`, "pm-res-azul");
    bloco("filas pagas", d.pagos ? `${d.pagos} · R$ ${reais(d.totalPago)}` : "0", "pm-res-verde");
    bloco("falta pagar", d.faltam.length ? `${d.faltam.length} · R$ ${reais(d.totalFalta)}` : "0", d.faltam.length ? "pm-res-verm" : "");
    bloco("análises", `${d.ss + d.venc + d.wo}`);
    const blocoSalas = bloco("você ganhou", `R$ ${reais(d.salas)}`, "pm-res-verde");

    const lst = el("div", "pm-res-lista");
    if (!d.partidas) lst.append(el("div", "pm-vazio", "Nenhuma partida hoje. Conta quando você dá o comando de vitória (.v)."));
    for (const o of d.orgs) {
        const cab = el("div", "pm-res-org");
        const sala = el("input", "pm-res-sala") as HTMLInputElement;
        sala.placeholder = settings.store.taxaFila?.trim() || (salaNoNome(o.nome) ? reais(salaNoNome(o.nome)) : "por fila");
        sala.title = `Quanto você ganha por fila em ${o.nome}: 30c, 0,40, 1 ou 10%`;
        sala.setAttribute("aria-label", sala.title);
        sala.value = salas[o.id] ?? "";
        sala.onkeydown = ev => { if (ev.key !== "Escape") ev.stopPropagation(); };
        sala.onchange = () => {
            if (sala.value.trim()) salas[o.id] = sala.value.trim(); else delete salas[o.id];
            DataStore.set(SALAS_KEY, salas).catch(e => log("erro ao salvar salas", e));
            blocoSalas.textContent = `R$ ${reais(dadosResumo().salas)}`;
        };
        cab.append(el("span", "pm-res-org-n", o.nome), el("span", "pm-res-org-t", `${o.lst.length} · R$ ${reais(o.total)}`), sala);
        lst.append(cab);
        for (const p of o.lst) {
            const l = el("div", "pm-res-linha");
            l.append(el("span", "pm-res-h", hora(p.v)), el("span", "pm-res-n", nomeCurto(p.canal)), el("span", "pm-res-v", p.valor ? `R$ ${reais(p.valor)}` : "?"));
            lst.append(l);
        }
    }
    if (d.faltam.length) {
        lst.append(el("div", "pm-res-sep", "Falta pagar"));
        for (const f of d.faltam) {
            const l = el("div", "pm-res-linha pm-res-falta");
            l.append(el("span", "pm-res-h", "—"), el("span", "pm-res-n", nomeCurto(f.canal)), el("span", "pm-res-v", f.valor ? `R$ ${reais(f.valor)}` : "?"));
            lst.append(l);
        }
    }

    const copiar = el("button", "pm-qr-copiar", "📋 Copiar resumo");
    copiar.onclick = () => navigator.clipboard.writeText(textoResumo()).then(() => {
        copiar.textContent = "✓ Copiado!"; copiar.classList.add("pm-ok");
        setTimeout(() => { copiar.textContent = "📋 Copiar resumo"; copiar.classList.remove("pm-ok"); }, 1500);
    });
    card.append(topo, grade, lst, copiar, el("div", "pm-qr-aviso", "Ctrl+Alt+R abre e fecha · conta 1 partida por fila com .v"));
    fundo.append(card);
    document.body.append(fundo);
    popupResumo = fundo;
    fundo.focus();
}

function atalhoResumo(ev: KeyboardEvent) {
    if (ev.ctrlKey && ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === "r") {
        ev.preventDefault();
        abrirResumo();
    }
}

/* ================= cores das etiquetas ================= */
let estiloCores: HTMLStyleElement | null = null;

function corValida(c: string | undefined, padrao: string) {
    return c && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c.trim()) ? c.trim() : padrao;
}
function textoPara(bg: string) {
    let h = bg.slice(1);
    if (h.length === 3) h = h.split("").map(x => x + x).join("");
    const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
    return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#000" : "#fff";
}

function aplicarCores() {
    if (!estiloCores) return;
    const s = settings.store;
    // cor padrão: fica a do visual novo; só a cor que você trocou entra por cima
    const mudou = (c: string | undefined, p: string) => corValida(c, p).toLowerCase() !== p.toLowerCase();
    const fundo = (cls: string, c: string | undefined, p: string) => {
        if (!mudou(c, p)) return "";
        const cor = corValida(c, p);
        return `.pm-tag.${cls} { --e: ${cor}; --t: ${textoPara(cor)}; }`;
    };
    const alerta = corValida(s.corAlerta, "#f23f43");
    const timer = corValida(s.corTimer, "#f0b232");
    estiloCores.textContent = [
        fundo("pm-tag-pagar", s.corPagar, "#23a55a"),
        fundo("pm-tag-pendente", s.corAnalise, "#f0b232"),
        fundo("pm-tag-pix", s.corPix, "#00a8fc"),
        fundo("pm-tag-duvida", s.corDuvida, "#5865f2"),
        fundo("pm-tag-reembolso", s.corReembolso, "#c03537"),
        fundo("pm-tag-rv", s.corRv, "#3ba55c"),
        fundo("pm-tag-recriar", s.corRecriar, "#e67e22"),
        fundo("pm-tag-round", s.corRound, "#9b59b6"),
        fundo("pm-tag-alerta", s.corAlerta, "#f23f43"),
        mudou(s.corTimer, "#f0b232") ? `.pm-tag.pm-tag-timer { --e: ${timer}; }` : "",
        mudou(s.corAlerta, "#f23f43") ? `.pm-tag.pm-tag-golpe { --e: ${alerta}; --t: ${textoPara(alerta)}; }` : "",
        cssDoTema(s.temaCor)
    ].join("\n");
}

/** tema: troca a cor de destaque do painel, das respostas rápidas e da carteira ("" = cores originais) */
function cssDoTema(cor?: string): string {
    const a = (cor ?? "").trim();
    if (!/^#[0-9a-f]{6}$/i.test(a)) return "";
    const t = textoPara(a), mix = (p: number, b: string) => `color-mix(in srgb, ${a} ${p}%, ${b})`;
    return `
.pm-novo, .pm-caixa { background: ${mix(9, "#15131b")} !important; }
.pm-novo .pm-b.pm-pri { background: ${a} !important; border-color: ${a} !important; color: ${t} !important; }
.pm-novo .pm-b.pm-pri:hover { background: ${mix(80, "#fff")} !important; }
.pm-novo .pm-ln:hover { background: ${mix(10, "#ffffff0a")} !important; }
.pm-topo > span:first-child, .pm-res-tit { color: ${mix(55, "#fff")} !important; }
.pm-cont { background: ${a} !important; color: ${t} !important; }
.pm-ativas, .pm-caixa-rap, .pm-res { border-color: ${mix(55, "transparent")} !important; }
.pm-rap-add-largo, .pm-rap-salvar { background: ${a} !important; color: ${t} !important; }
.pm-rap-form, .pm-rap-input:focus, .pm-rap-frase:hover, .pm-rap-chip:hover, .pm-rap-fixar:hover { border-color: ${a} !important; }
.pm-rap-fixar.pm-ativo { background: ${mix(22, "transparent")} !important; border-color: ${a} !important; }
.pmc-pri { background: ${a} !important; color: ${t} !important; }
.pmc-pri:hover:not(:disabled) { background: ${mix(80, "#fff")} !important; }
.pmc-aba.pmc-ativa { color: #fff !important; border-color: ${a} !important; }
`;
}

/* ================= .config: todas as opções numa janela ================= */
/** partes do .config que não são opções simples: por org, por canal e listas */
function extrasDoConfig(canalAtual?: string): SecaoExtra[] {
    const fecharCfg = () => document.querySelector(".pmcfg-fundo")?.remove();
    const nomeCanal = (id: string) => { const c: any = ChannelStore.getChannel(id); return c ? `#${c.name}` : "#canal apagado"; };
    const orgDoCanal = (id: string) => GuildStore.getGuild((ChannelStore.getChannel(id) as any)?.guild_id)?.name ?? "";
    const atual: any = canalAtual ? ChannelStore.getChannel(canalAtual) : null;
    const padraoV = (settings.store.textoVitoria || ".v").trim(), padraoWo = Number(settings.store.minutosWo) || 5;

    /* orgs: onde você media (tem fila, sala, comando ou W.O. próprio) + a org aberta agora */
    const gids = new Set<string>();
    if (atual?.guild_id) gids.add(atual.guild_id);
    for (const id of Object.keys(filas)) { const g = (ChannelStore.getChannel(id) as any)?.guild_id; if (g) gids.add(g); }
    for (const a of analises) if (a.guildId) gids.add(a.guildId);
    for (const g of Object.keys(novaSala)) gids.add(g);
    for (const p of historico.partidas.slice(-300)) if (p.orgId) gids.add(p.orgId);
    for (const txt of [settings.store.vitoriaPorOrg, settings.store.woPorOrg]) for (const par of String(txt ?? "").split(/[,;\n]/)) { const id = par.split("=")[0].trim(); if (/^\d{15,}$/.test(id)) gids.add(id); }
    // adicionadas na mão no .config
    const naMao = String(settings.store.orgsConfig ?? "").split(",").map(x => x.trim()).filter(x => /^\d{15,}$/.test(x));
    for (const g of naMao) gids.add(g);
    const mudarNaMao = (l: string[]) => { settings.store.orgsConfig = [...new Set(l)].join(","); };
    const orgs = [...gids].map(g => GuildStore.getGuild(g)).filter(Boolean) as any[];
    orgs.sort((a, b) => (b.id === atual?.guild_id ? 1 : 0) - (a.id === atual?.guild_id ? 1 : 0) || a.name.localeCompare(b.name));
    const minutos = (g: string) => { const m = minutosWo(g); return [...new Set([2, 3, 5, 10, 15, m])].sort((a, b) => a - b).map(x => [String(x), `${x} min`] as [string, string]); };
    const secOrgs: SecaoExtra = {
        titulo: "Orgs", ajuda: `Comando de vitória, tempo do W.O. e valor da nova sala de cada org. Vazio = padrão (${padraoV} · ${padraoWo} min).`,
        vazio: "Nenhuma org ainda: abra um canal de fila e digite .config lá.",
        linhas: orgs.map((g): LinhaExtra => {
            const sala = novaSala[g.id];
            return {
                nome: g.name + (g.id === atual?.guild_id ? " (aberta agora)" : ""),
                campos: [
                    { tipo: "texto", titulo: "Vitória", valor: comandoVitoria(g.id), placeholder: padraoV, mudar: v => salvarVitoriaDaOrg(g.id, v) },
                    { tipo: "escolha", titulo: "W.O.", valor: String(minutosWo(g.id)), opcoes: minutos(g.id), mudar: v => salvarWoDaOrg(g.id, Number(v)) },
                    {
                        tipo: "botao", rotulo: sala ? `Sala: ${reais(sala.cents / 100)}` : "Valor da nova sala",
                        acao: () => {
                            fecharCfg();
                            configurarSala(g.name, sala, t => extrairChave(t)?.valor, x => { novaSala[g.id] = x; salvarNovaSala(); showToast({ text: "Valor e chave da nova sala salvos", variant: "success" }); });
                        }
                    },
                    ...naMao.includes(g.id) ? [{ tipo: "botao", rotulo: "Tirar da lista", perigo: true, acao: () => mudarNaMao(naMao.filter(x => x !== g.id)) } as CampoExtra] : []
                ]
            };
        }).concat([{
            // qualquer servidor em que você está
            nome: "+ Adicionar org", descricao: "Escolha um servidor seu para configurar",
            campos: [{
                tipo: "escolha", valor: "",
                opcoes: [["", "Escolher servidor…"], ...(Object.values(GuildStore.getGuilds()) as any[]).filter(g => !gids.has(g.id))
                    .sort((a, b) => a.name.localeCompare(b.name)).map(g => [g.id, g.name] as [string, string])],
                mudar: v => { if (v) mudarNaMao([...naMao, v]); }
            }]
        }])
    };

    /* regras da IA: canais marcados + o canal aberto */
    const tiposRegra: [string, string][] = [["", "Não é canal de regras"], ...TIPOS_REGRA.map(([t, n]) => [t, n] as [string, string])];
    const marcarRegra = (id: string, t: string) => {
        if (t) regrasIA[id] = t as TipoRegra; else delete regrasIA[id];
        delete regrasLidas[id];
        salvarRegras();
    };
    const idsRegra = Object.keys(regrasIA);
    if (atual?.guild_id && !regrasIA[atual.id]) idsRegra.unshift(atual.id);
    /* canais de texto das orgs da lista (para os "+ Adicionar") */
    const canaisDasOrgs = (fora: (id: string) => boolean): [string, string][] => orgs.flatMap(g =>
        (Object.values(ChannelStore.getMutableGuildChannelsForGuild(g.id) ?? {}) as any[])
            .filter(c => (c.type === 0 || c.type === 5) && !fora(c.id) && PermissionStore.can(PermissionsBits.VIEW_CHANNEL, c))
            .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
            .map(c => [c.id, `${g.name} · #${c.name}`] as [string, string]));
    const secRegras: SecaoExtra = {
        titulo: "Regras da IA", ajuda: "Canais que a IA lê antes de responder. Escolha o tipo de cada um.",
        linhas: [
            ...idsRegra.map((id): LinhaExtra => ({
                nome: nomeCanal(id) + (id === atual?.id && !regrasIA[id] ? " (aberto agora)" : ""), descricao: orgDoCanal(id),
                campos: [{ tipo: "escolha", valor: regrasIA[id] ?? "", opcoes: tiposRegra, mudar: v => marcarRegra(id, v) }]
            })),
            {
                nome: "+ Adicionar canal de regras", descricao: "Entra como \"Regras gerais\"; depois troque o tipo se precisar",
                campos: [{ tipo: "escolha", valor: "", opcoes: [["", "Escolher canal…"], ...canaisDasOrgs(id => !!regrasIA[id])], mudar: v => { if (v) marcarRegra(v, "geral"); } }]
            }
        ]
    };

    /* filas de mediadores vigiadas */
    const secVigias: SecaoExtra = {
        titulo: "Filas vigiadas", ajuda: "Sirene quando te tiram da fila de mediadores.",
        linhas: [
            ...vigias.map(v => ({
                nome: v.titulo || "Fila", descricao: `${nomeCanal(v.channelId)} · ${orgDoCanal(v.channelId)}${v.estava ? "" : " · você não está nela"}`,
                campos: [{ tipo: "botao", rotulo: "Parar", perigo: true, acao: () => pararVigia(x => x === v) }] as CampoExtra[]
            })),
            ...atual?.guild_id && !vigiando(atual.id) ? [{
                nome: `${nomeCanal(atual.id)} (aberto agora)`, descricao: "Vigia a mensagem da fila que está na tela",
                campos: [{ tipo: "botao", rotulo: "Vigiar esta fila", acao: () => vigiarCanal(atual.id) }] as CampoExtra[]
            }] : [],
            {
                nome: "+ Vigiar outra fila", descricao: "Escolha o canal da fila de mediadores (ele abre para achar a mensagem da fila)",
                campos: [{
                    tipo: "escolha", valor: "", opcoes: [["", "Escolher canal…"], ...canaisDasOrgs(id => vigiando(id))],
                    mudar: v => {
                        if (!v) return;
                        const carregado = ((MessageStore.getMessages(v) as any)?.toArray?.() ?? []).length > 0;
                        if (carregado) { vigiarCanal(v); return; }
                        // a mensagem da fila só aparece com o canal aberto
                        fecharCfg();
                        irPara((ChannelStore.getChannel(v) as any)?.guild_id, v);
                        setTimeout(() => vigiarCanal(v), 2500);
                    }
                }] as CampoExtra[]
            }
        ]
    };

    /* etiquetas colocadas/tiradas na mão */
    const nomes = (l?: string[]) => (l ?? []).map(nomeDaEtq).join(", ");
    const secEtq: SecaoExtra = {
        titulo: "Etiquetas por canal", ajuda: "O que você colocou ou tirou na mão (botão direito no canal).",
        linhas: [
            ...Object.entries(etqCanal).map(([id, m]) => ({
                nome: nomeCanal(id), descricao: [m.add?.length && `colocadas: ${nomes(m.add)}`, m.del?.length && `tiradas: ${nomes(m.del)}`].filter(Boolean).join(" · "),
                campos: [{ tipo: "botao", rotulo: "Voltar ao automático", acao: () => { delete etqCanal[id]; salvarEtqCanal(); atualizar(); } }] as CampoExtra[]
            })),
            ...atual?.guild_id ? [{
                nome: `${nomeCanal(atual.id)} (aberto agora)`, descricao: "Colocar uma etiqueta neste canal",
                campos: [{
                    tipo: "escolha", valor: "", opcoes: [["", "Escolher etiqueta…"], ...ETIQUETAS.filter(e => e.tipo !== "troco").map(e => [e.tipo, nomeDaEtq(e.tipo)] as [string, string])],
                    mudar: v => { if (v) mudarEtqCanal(atual.id, v, true); }
                }] as CampoExtra[]
            }] : []
        ]
    };

    /* respostas rápidas */
    const secRap: SecaoExtra = {
        titulo: "Respostas rápidas", ajuda: "Para criar, editar, mudar comando e atalho, abra a janela das respostas.",
        linhas: [
            {
                nome: `${respostas.length} resposta(s)`, descricao: "Comando no chat, clique ou atalho (F1, F2, mouse...)",
                campos: [{ tipo: "botao", rotulo: "Abrir respostas rápidas", acao: () => { fecharCfg(); abrirRapidas(canalAtual ?? SelectedChannelStore.getChannelId() ?? "", new DOMRect(window.innerWidth / 2 + 180, 90, 0, 0)); } }]
            },
            ...respostas.map((r, i) => ({ nome: rotuloResposta(r).slice(0, 60), descricao: [`comando: ${comandoDe(r, i)}`, r.tecla && `atalho: ${r.tecla}`].filter(Boolean).join(" · "), campos: [] as CampoExtra[] }))
        ]
    };
    /* sirenes: o que toca, ligada ou desligada, e testar */
    const liga = (k: "somAlerta" | "sireneVigia" | "sireneMarcacao"): CampoExtra => ({
        tipo: "escolha", valor: settings.store[k] ? "1" : "", opcoes: [["1", "🔊 Ligada"], ["", "🔇 Desligada"]], mudar: v => { settings.store[k] = !!v; }
    });
    const testar: CampoExtra = { tipo: "botao", rotulo: "▶ Testar", acao: () => sirene() };
    const secSirenes: SecaoExtra = {
        titulo: "Sirenes", ajuda: "Cada sirene liga e desliga sozinha. ▶ Testar toca o som uma vez.",
        linhas: [
            { nome: "Te tiraram da fila de mediadores", descricao: "Toca 2 vezes quando você sai de uma fila vigiada (Filas vigiadas, abaixo)", campos: [liga("sireneVigia"), testar] },
            {
                nome: "Te marcaram várias vezes", descricao: "Mesma fila, sem você responder. Responder na fila zera a conta", campos: [liga("sireneMarcacao"),
                    { tipo: "escolha", titulo: "Com", valor: String(Number(settings.store.sireneMarcacoes) || 3), opcoes: ["2", "3", "4", "5", "7", "10"].map(n => [n, `${n} marcações`] as [string, string]), mudar: v => { settings.store.sireneMarcacoes = Number(v); } },
                    testar]
            },
            { nome: "Canal de renovação / Pague aqui abriu", descricao: "Junto com o alerta no meio da tela", campos: [liga("somAlerta"), testar] }
        ]
    };
    /* o que os mediadores ensinaram para a IA nesta org (vem do servidor) */
    const gAtual = atual?.guild_id;
    const lic = gAtual ? licoesCache[gAtual] : undefined;
    // o rascunho fica guardado enquanto a janela redesenha (e se a IA não entendeu, dá para ajustar)
    const rs = rascunhoEnsinar;
    if (!gAtual) rs.onde = "todas";
    const secEnsinar: SecaoExtra = {
        titulo: "Ensinar a IA", ajuda: "Regra que não está escrita ou como agir numa situação. Vale para todos os mediadores da org (ou de todas).",
        linhas: [{
            nome: "Nova regra / situação", descricao: "Ex: Quando: \"perguntarem de gelo colocado\" · Faça: \"diga que não pode gelo colocado\"",
            campos: [
                { tipo: "texto", titulo: "Quando", valor: rs.sit, placeholder: "ex: falarem de habilidade errada", mudar: v => { rs.sit = v; } },
                { tipo: "texto", titulo: "Faça", valor: rs.como, placeholder: "ex: peça para ele listar as habilidades", mudar: v => { rs.como = v; } },
                { tipo: "escolha", titulo: "Vale", valor: rs.onde, opcoes: [...gAtual ? [["org", `só ${GuildStore.getGuild(gAtual)?.name ?? "esta org"}`] as [string, string]] : [], ["todas", "todas as orgs"]], mudar: v => { rs.onde = v; } },
                {
                    tipo: "botao", rotulo: "Ensinar", acao: () => {
                        if (!rs.sit.trim() || !rs.como.trim()) { showToast({ text: "Preencha o Quando e o Faça", variant: "critical" }); return; }
                        showToast({ text: "A IA está lendo…" } as any);
                        ensinarComConfirmacao({ orgId: gAtual, org: gAtual ? GuildStore.getGuild(gAtual)?.name : undefined, todas: rs.onde === "todas", pergunta: rs.sit, explicacao: rs.como, correta: "" })
                            .then(ok => { if (ok) { rs.sit = ""; rs.como = ""; cfgAberta?.redesenhar(); } })
                            .catch(e => showToast({ text: e?.code === "HTTP_401" ? "Conecte a carteira primeiro (💼)" : e?.message || "Não deu para salvar", variant: "critical" }));
                    }
                }
            ]
        }]
    };
    const secLicoes: SecaoExtra | null = !Array.isArray(lic) ? null : {
        titulo: "Correções da IA (só você vê)", ajuda: `O que os mediadores ensinaram para a IA${gAtual ? ` em ${GuildStore.getGuild(gAtual)?.name ?? "esta org"}` : ""}. Mude a resposta certa no campo (salva ao sair dele) ou apague.`,
        vazio: !gAtual ? "Digite .config dentro de um canal da org para ver." : lic === undefined ? "Carregando…" : lic === null ? "Conecte a carteira (💼) para ver." : "Nenhuma correção ainda.",
        linhas: (lic ?? []).map(l => ({
            nome: `Quando: ${l.pergunta.slice(0, 80)}`, descricao: `${l.explicacao ? `Como agir: ${l.explicacao.slice(0, 200)} · ` : ""}${l.org_id === "*" ? "todas as orgs" : "esta org"}${l.quem ? ` · ensinada por ${l.quem}` : ""}`,
            campos: [{
                tipo: "texto", titulo: "Resposta certa", valor: l.correta, mudar: v => {
                    if (!v || v === l.correta) return;
                    ambiente.api("POST", `/api/ia/licoes/${l.id}/editar`, { correta: v }).then(() => { l.correta = v; showToast({ text: "Correção atualizada", variant: "success" }); })
                        .catch(e => showToast({ text: e?.message || "Não deu para salvar", variant: "critical" }));
                }
            }, {
                tipo: "botao", rotulo: "Apagar", perigo: true, acao: () => {
                    ambiente.api("POST", `/api/ia/licoes/${l.id}/apagar`, {}).then(() => { licoesCache[gAtual!] = (licoesCache[gAtual!] ?? []).filter(x => x.id !== l.id); cfgAberta?.redesenhar(); })
                        .catch(e => showToast({ text: e?.message || "Não deu para apagar", variant: "critical" }));
                }
            }] as CampoExtra[]
        }))
    };
    /* emojis fixos dos avisos (da org aberta) */
    const nitroE = !!(UserStore.getCurrentUser() as any)?.premiumType;
    const opcoesEmoji = gAtual ? [
        ...(EmojiStore.getGuildEmoji(gAtual) ?? []).filter((e: any) => e.available !== false && (nitroE || !e.animated))
            .map((e: any) => ({ codigo: `<${e.animated ? "a" : ""}:${e.name}:${e.id}>`, nome: `:${e.name}:`, img: `https://cdn.discordapp.com/emojis/${e.id}.${e.animated ? "gif" : "webp"}?size=48` })),
        ...UNICODE_EMOJIS.map(u => ({ codigo: u, nome: u }))
    ] : [];
    const cfgE = emojisAviso();
    const secEmojis: SecaoExtra = {
        titulo: "Emojis dos avisos", ajuda: gAtual ? `Emoji do começo e do fim de cada aviso em ${GuildStore.getGuild(gAtual)?.name ?? "esta org"}. "auto" = o plugin escolhe um do servidor.` : "",
        vazio: "Digite .config dentro de um canal da org para escolher os emojis dela.",
        linhas: gAtual ? AVISOS_EMOJI.map(([t, nome]): LinhaExtra => ({
            nome, campos: [
                { tipo: "emoji", titulo: "Começo", valor: cfgE[gAtual]?.[t]?.ini ?? "", opcoes: opcoesEmoji, mudar: v => mudarEmojiAviso(gAtual, t, "ini", v) },
                { tipo: "emoji", titulo: "Fim", valor: cfgE[gAtual]?.[t]?.fim ?? "", opcoes: opcoesEmoji, mudar: v => mudarEmojiAviso(gAtual, t, "fim", v) }
            ]
        })) : []
    };
    /* palavras que a IA não pode usar */
    const pl = iaProibidas(), rp = rascunhoProibida;
    const secProibidas: SecaoExtra = {
        titulo: "IA: palavras proibidas", ajuda: "Palavras que a IA nunca escreve, em qualquer servidor. Se escrever, o servidor troca antes de chegar em você.",
        linhas: [
            ...pl.map((x, i): LinhaExtra => ({
                nome: `"${x.palavra}"`, descricao: x.troca ? `vira "${x.troca}"` : "é tirada da resposta",
                campos: [
                    { tipo: "texto", titulo: "Trocar por", valor: x.troca, placeholder: "(tirar)", mudar: v => { pl[i] = { ...x, troca: v }; salvarProibidas(pl); } },
                    { tipo: "botao", rotulo: "Tirar", perigo: true, acao: () => salvarProibidas(pl.filter((_, j) => j !== i)) }
                ]
            })),
            {
                nome: "+ Nova palavra proibida", campos: [
                    { tipo: "texto", titulo: "Palavra", valor: rp.palavra, placeholder: "ex: org", mudar: v => { rp.palavra = v; } },
                    { tipo: "texto", titulo: "Trocar por", valor: rp.troca, placeholder: "ex: servidor", mudar: v => { rp.troca = v; } },
                    {
                        tipo: "botao", rotulo: "Adicionar", acao: () => {
                            const p = rp.palavra.trim();
                            if (!p) { showToast({ text: "Escreva a palavra", variant: "critical" }); return; }
                            salvarProibidas([...pl.filter(x => x.palavra.toLowerCase() !== p.toLowerCase()), { palavra: p, troca: rp.troca.trim() }]);
                            rp.palavra = ""; rp.troca = "";
                        }
                    }
                ]
            }
        ]
    };
    /* respostas guardadas para o "Como antes" */
    const daOrg = lembradas.filter(l => l.g === gAtual);
    const secAntes: SecaoExtra = {
        titulo: "IA: Como antes", ajuda: "Quando você responde um jogador numa fila, o plugin guarda a pergunta e a sua resposta (só neste PC). Se outro jogador mandar algo parecido na mesma org, aparece o botão 💬 Como antes.",
        linhas: [
            {
                nome: `${lembradas.length} resposta(s) guardada(s)${gAtual ? ` · ${daOrg.length} desta org` : ""}`, descricao: "Apagar não muda nada no Discord",
                campos: [
                    ...gAtual && daOrg.length ? [{ tipo: "botao", rotulo: "Esquecer as desta org", acao: () => { lembradas = lembradas.filter(l => l.g !== gAtual); achadas.clear(); salvarLembradas(); cfgAberta?.redesenhar(); } } as CampoExtra] : [],
                    ...lembradas.length ? [{ tipo: "botao", rotulo: "Esquecer todas", acao: () => { lembradas = []; achadas.clear(); salvarLembradas(); cfgAberta?.redesenhar(); } } as CampoExtra] : []
                ]
            },
            ...daOrg.slice(-15).reverse().map(l => ({
                nome: `"${l.p.slice(0, 50)}"`, descricao: `→ ${l.r.slice(0, 90)}`,
                campos: [{ tipo: "botao", rotulo: "Esquecer", acao: () => { lembradas = lembradas.filter(x => x !== l); achadas.clear(); salvarLembradas(); cfgAberta?.redesenhar(); } } as CampoExtra]
            }))
        ]
    };
    return [secSirenes, secOrgs, secEmojis, secVigias, secRegras, secEnsinar, secProibidas, ...secLicoes ? [secLicoes] : [], secAntes, secEtq, secRap];
}

interface LicaoIA { id: string; org_id: string; pergunta: string; correta: string; explicacao?: string; minha: boolean; quem?: string; }
const licoesCache: Record<string, LicaoIA[] | null> = {}; // org -> correções (null = sem login)
const rascunhoEnsinar = { sit: "", como: "", onde: "org" };
let cfgAberta: { redesenhar(): void; } | null = null;

const TUTORIAL_BASE = "https://carteiramediador.shardweb.app/tutorial";
/** qual trecho do vídeo abre em cada seção do .config (pelo título da seção) */
function segDaSecao(t: string): string {
    const s = t.toLowerCase();
    if (/cor/.test(s)) return "cor";
    if (/etiqueta/.test(s)) return "etiquetas";
    if (/sirene|aviso|alerta/.test(s)) return "avisos";
    if (/an[aá]lise|meet/.test(s)) return "analise";
    if (/\bia\b|relat|intelig/.test(s)) return "ia";
    if (/r[aá]pid|resposta|frase|atalho/.test(s)) return "rapidas";
    if (/prazo|tempo/.test(s)) return "prazo";
    if (/palavra|marca|d[uú]vida|reembolso|round/.test(s)) return "palavras";
    if (/carteira|pix|pagar/.test(s)) return "carteira";
    if (/sincron|sync|outros pcs|site/.test(s)) return "sync";
    if (/org|servidor|vit[oó]ria|w\.?o|sala|regra|fila|partida|jogo/.test(s)) return "config";
    return ""; // sem trecho específico: abre o guia completo com o menu
}

function abrirConfigPainel(canalAtual?: string) {
    const def = settings.def as Record<string, any>, store = settings.store as Record<string, any>;
    // correções da IA desta org: busca no servidor e redesenha quando chegar
    const g = canalAtual ? (ChannelStore.getChannel(canalAtual) as any)?.guild_id : undefined;
    if (g) ambiente.api("GET", `/api/ia/licoes?org=${g}`).then((l: LicaoIA[]) => { licoesCache[g] = Array.isArray(l) ? l : []; cfgAberta?.redesenhar(); })
        .catch(() => { licoesCache[g] = null; cfgAberta?.redesenhar(); });
    const tipos: Record<number, "bool" | "texto" | "numero"> = { [OptionType.BOOLEAN]: "bool", [OptionType.STRING]: "texto", [OptionType.NUMBER]: "numero" };
    cfgAberta = abrirConfig({
        opcoes: () => Object.entries(def).filter(([k, d]) => tipos[d.type] && !["temaCor", "somAlerta", "sireneVigia", "sireneMarcacao", "sireneMarcacoes"].includes(k) && !d.hidden)
            .map(([k, d]) => ({ chave: k, tipo: tipos[d.type], descricao: d.description ?? "", valor: store[k], padrao: d.default })),
        mudar: (k, v) => {
            store[k] = v;
            try { def[k]?.onChange?.(v); } catch (e) { log(`erro ao mudar ${k}`, e); }
            aplicarCores(); atualizar();
        },
        tema: () => store.temaCor ?? "",
        mudarTema: c => { store.temaCor = c; aplicarCores(); atualizar(); },
        etiquetas: () => {
            const cfg = etiquetasCfg();
            return ETIQUETAS.map(e => ({ tipo: e.tipo, padrao: e.base, descricao: e.descricao, off: !!cfg[e.tipo]?.off, nome: cfg[e.tipo]?.nome ?? "" }));
        },
        mudarEtiqueta: (tipo, x) => {
            const cfg = etiquetasCfg();
            const novo = { ...cfg[tipo], ...x };
            if (!novo.off) delete novo.off;
            if (!novo.nome?.trim()) delete novo.nome;
            if (Object.keys(novo).length) cfg[tipo] = novo; else delete cfg[tipo];
            store.etiquetasCfg = JSON.stringify(cfg);
            atualizar();
        },
        extras: () => extrasDoConfig(canalAtual),
        tutorial: secao => `${TUTORIAL_BASE}?seg=${encodeURIComponent(segDaSecao(secao))}`,
        abrirLink: url => { try { VencordNative.native.openExternal(url); } catch (e) { log("erro ao abrir tutorial", e); } }
    });
}

/* ================= arrastar o painel pelo título ================= */
let arrastou = false;

function posicionar(pos: { x: number; y: number; } | null) {
    if (!raiz) return;
    if (!pos) { raiz.style.left = ""; raiz.style.top = ""; raiz.style.right = ""; return; }
    const larg = raiz.offsetWidth || 236;
    const x = Math.min(Math.max(0, pos.x), window.innerWidth - larg);
    const y = Math.min(Math.max(0, pos.y), window.innerHeight - 40);
    raiz.style.left = `${x}px`;
    raiz.style.top = `${y}px`;
    raiz.style.right = "auto";
}

function ligarArrasto(r: HTMLDivElement) {
    r.addEventListener("mousedown", ev => {
        const topo = (ev.target as HTMLElement).closest(".pm-topo");
        if (!topo || ev.button !== 0 || (ev.target as HTMLElement).closest("button, .pm-logbt")) return;
        const caixa = r.getBoundingClientRect();
        const dx = ev.clientX - caixa.left, dy = ev.clientY - caixa.top;
        const x0 = ev.clientX, y0 = ev.clientY;
        arrastou = false;
        const mover = (e: MouseEvent) => {
            if (!arrastou && Math.abs(e.clientX - x0) + Math.abs(e.clientY - y0) < 5) return;
            arrastou = true;
            r.classList.add("pm-arrastando");
            posicionar({ x: e.clientX - dx, y: e.clientY - dy });
        };
        const soltar = () => {
            document.removeEventListener("mousemove", mover);
            document.removeEventListener("mouseup", soltar);
            r.classList.remove("pm-arrastando");
            if (arrastou) {
                const b = r.getBoundingClientRect();
                DataStore.set(POS_KEY, { x: b.left, y: b.top }).catch(e => log("erro ao salvar posição", e));
            }
        };
        document.addEventListener("mousemove", mover);
        document.addEventListener("mouseup", soltar);
        ev.preventDefault();
    });
    // depois de arrastar, o clique não minimiza a caixa
    r.addEventListener("click", ev => {
        if (arrastou && (ev.target as HTMLElement).closest(".pm-topo")) { ev.stopPropagation(); arrastou = false; }
    }, true);
    // botão direito no título: volta pro lugar padrão
    r.addEventListener("contextmenu", ev => {
        if (!(ev.target as HTMLElement).closest(".pm-topo")) return;
        ev.preventDefault();
        posicionar(null);
        DataStore.del(POS_KEY).catch(() => { });
    });
}

/* ================= painel ================= */
type Fase = "pagar" | "analise" | "jogando" | "pagamento" | "aberta";
const FASES: [Fase, string, string][] = [
    ["pagar", "para pagar", "#23a55a"], ["analise", "em análise", "#f0b232"],
    ["jogando", "jogando", "#5865f2"], ["pagamento", "esperando pagamento", "#949ba4"],
    ["aberta", "aberta", "#6d7178"]
];

/** filas abertas que o plugin ainda não viu em nenhum PC: só pela lista de canais, sem baixar mensagem nenhuma */
let naoVistas: { em: number; lst: { id: string; ultima: number; }[]; } = { em: 0, lst: [] };
function filasNaoVistas() {
    if (Date.now() - naoVistas.em < 15_000) return naoVistas.lst;
    const lst: typeof naoVistas.lst = [];
    for (const g of Object.keys(GuildStore.getGuilds())) {
        if (ignorado(g)) continue;
        // canais e tópicos abertos (em muitos servidores, cada fila é um tópico)
        for (const c of [...(GuildChannelStore.getSelectableChannels(g) ?? []).map(x => x.channel), ...(ChannelStore.getAllThreadsForGuild(g) ?? [])]) {
            const nome = (c.name ?? "").toLowerCase();
            if (!FILA_NOME_RE.test(nome) && !SO_VALOR_RE.test(nome) && !SO_PAGAR_RE.test(nome) || !nomeDeFila(nome) || canalNaoFila(c)) continue;
            const msg = ReadStateStore.lastMessageId(c.id) ?? c.lastMessageId;
            const ultima = msg ? Number(BigInt(msg) >> 22n) + 1420070400000 : 0;
            if (Date.now() - ultima < 3 * 3_600_000) lst.push({ id: c.id, ultima });
        }
    }
    naoVistas = { em: Date.now(), lst };
    return lst;
}

/** filas abertas, com movimento nas últimas 3 h e ainda não pagas */
function filasAtivas() {
    const out: { id: string; canal: any; fase: Fase; ultima: number; }[] = [];
    for (const [id, f] of Object.entries(filas)) {
        if (f.pago && !f.pago.saindo || f.dev || !(f.bot || f.timer || f.pix || f.pixOk)) continue;
        if (!f.ultima || Date.now() - f.ultima > 3 * 3_600_000 || canalFechado(id)) continue;
        const st = analises.find(a => a.channelId === id);
        const fase: Fase = f.pago || f.timer && !f.timer.parado ? "pagar"
            : st ? st.status === "vencedor" || st.status === "wo" ? "pagar" : "analise" : f.pixOk ? "jogando" : "pagamento";
        out.push({ id, canal: ChannelStore.getChannel(id), fase, ultima: f.ultima });
    }
    // se der erro na lista de canais, o resto do painel continua
    for (const { id, ultima } of seguro("filas não vistas", filasNaoVistas)() ?? [])
        if (!filas[id]?.pago && !filas[id]?.dev && !out.some(x => x.id === id) && !canalFechado(id)) out.push({ id, canal: ChannelStore.getChannel(id), fase: "aberta", ultima });
    return out.sort((a, b) => FASES.findIndex(x => x[0] === a.fase) - FASES.findIndex(x => x[0] === b.fase) || a.ultima - b.ultima);
}
function assinaturaAtivas() {
    const { avisoAtivas, ativasLista } = settings.store;
    const lst = avisoAtivas || ativasLista ? filasAtivas() : [];
    return lst.length ? `${avisoAtivas}${ativasLista}` + lst.map(x => `${x.id}${x.fase}${x.canal?.name}`).join() : "";
}
let sigAtivas = "";

function caixaAtivas(): HTMLElement {
    const lst = filasAtivas();
    const st = settings.store;
    const caixa = el("div", `pm-caixa pm-ativas${st.ativasLista ? "" : " pm-min"}`);
    const topo = el("div", "pm-topo");
    topo.title = st.ativasLista ? "Esconder a lista" : "Ver a lista";
    const total = lst.reduce((t, x) => t + (valorDaFila(x.id, x.canal.name) ?? 0), 0);
    const dir = el("span", "pm-dir");
    if (lst.some(x => x.fase === "pagar" && !filas[x.id]?.pago)) dir.append(botaoPagarFilas());
    if (total) {
        const t = el("span", "pm-at-total", `R$ ${reais(total)}`);
        t.title = "Total de apostas das filas ativas";
        dir.append(t);
    }
    dir.append(el("span", "pm-cont", String(lst.length)));
    topo.append(el("span", undefined, "● Filas ativas"), dir);
    // sem o resumo, esconder a lista sumiria com a caixa inteira: aí só recolhe
    topo.onclick = () => {
        if (!st.avisoAtivas) { caixa.classList.toggle("pm-min"); return; }
        st.ativasLista = !st.ativasLista;
        desenharPainel();
    };
    const resumo = el("div", "pm-at-resumo");
    for (const [fase, nome, cor] of FASES) {
        const n = lst.filter(x => x.fase === fase).length;
        if (!n) continue;
        const i = el("span", undefined, `${n} ${nome}`);
        i.style.setProperty("--pm-at", cor);
        resumo.append(i);
    }
    const corpo = el("div", "pm-lista");
    for (const x of lst) {
        const [, nome, cor] = FASES.find(y => y[0] === x.fase)!;
        const item = el("div", "pm-at-item");
        item.style.setProperty("--pm-at", cor);
        item.append(el("span", "pm-at-nome", nomeCurto(x.canal.name)), el("span", "pm-at-fase", nome));
        item.title = GuildStore.getGuild(x.canal.guild_id)?.name ?? "";
        item.onclick = () => irPara(x.canal.guild_id, x.id);
        corpo.append(item);
    }
    caixa.append(topo, ...(st.avisoAtivas ? [resumo] : []), corpo);
    return caixa;
}

/** filas para pagar, com quem mandou a chave em cada uma */
function filasParaPagar(): FilaParaPagar[] {
    const eu = minhaConta();
    return filasAtivas().filter(x => x.fase === "pagar" && !filas[x.id]?.pago).map(({ id, canal }) => {
        const f = filas[id];
        const ganhou = f.vencedor?.ids.length ? f.vencedor.ids : f.timer && !f.timer.parado ? [f.timer.autor] : [];
        const opcoes = Object.entries(f.hist).filter(([uid, h]) => uid !== eu && h.chaveTxt && !h.chaveTxt.endsWith(": ?")).map(([uid, h]) => {
            const [tipo, ...resto] = h.chaveTxt!.split(": ");
            const u: any = UserStore.getUser(uid);
            return { jogadorId: uid, jogadorNome: u?.globalName ?? u?.username ?? "Jogador", chave: resto.join(": "), chaveTipo: tipo, ganhou: ganhou.includes(uid) };
        });
        const avisos: string[] = [];
        const resta = f.timer && !f.timer.parado ? fimDoPrazo(f) - Date.now() : 0;
        if (resta > 0) avisos.push(`Ainda no prazo, faltam ${mmss(resta)}`);
        if (ganhou.length && !opcoes.some(o => o.ganhou)) avisos.push("Quem ganhou ainda não mandou a chave");
        if (f.golpe?.length && !f.golpeOculto) avisos.push(`Suspeito: ${nomesSuspeitos(f)}`);
        if (f.reembolso) avisos.push("Pediram reembolso");
        for (const x of trocoDaFila(f)) avisos.push(textoTroco(x));
        return { fila: { canal: id, nome: canal.name }, valorCents: Math.round((valorDaFila(id, canal.name) ?? 0) * 100), opcoes, escolhido: opcoes.findIndex(o => o.ganhou), avisos };
    });
}
function botaoPagarFilas(): HTMLElement {
    const b = el("span", "pm-logbt", "pagar");
    b.title = "Escolher filas e pagar com a carteira";
    b.onclick = ev => { ev.stopPropagation(); pagarFilas(ambiente, filasParaPagar()).catch(e => log("erro ao pagar filas", e)); };
    return b;
}

/** saiu versão nova do painel: um botão baixa (quando precisa) e recarrega */
let versaoNova = false;
function caixaAtualizar(): HTMLElement {
    const caixa = el("div", "pm-caixa pm-conectar");
    const bt = el("button", "pm-av-pago", "Atualizar"), bts = el("div", "pm-av-bts");
    bt.onclick = async () => {
        bt.textContent = "Atualizando…";
        (bt as HTMLButtonElement).disabled = true;
        try { if (await checkForUpdates()) await update(); } catch (e) { log("erro ao atualizar", e); }
        location.reload();
    };
    bts.append(bt);
    const x = el("span", "pm-x", "✕");
    x.title = "Depois";
    x.onclick = () => { versaoNova = false; adiarVersao = Date.now() + 2 * 3_600_000; desenharPainel(); };
    caixa.append(el("span", undefined, "Saiu uma versão nova do painel"), bts, x);
    return caixa;
}
let adiarVersao = 0;

/** sem a conta conectada, este PC não recebe o painel dela (o ✕ esconde para sempre) */
function caixaConectar(): HTMLElement {
    const caixa = el("div", "pm-caixa pm-conectar");
    const bt = el("button", "pm-av-pago", "Conectar");
    bt.onclick = () => abrirMinhaCarteira();
    const bts = el("div", "pm-av-bts");
    bts.append(bt);
    const x = el("span", "pm-x", "✕");
    x.title = "Não mostrar mais nesta conta";
    x.onclick = () => {
        semLoginOculto.push(contaPainel);
        DataStore.set(SEM_LOGIN_KEY, semLoginOculto).catch(e => log("erro ao salvar", e));
        desenharPainel();
    };
    caixa.append(el("span", undefined, "Conecte a conta para ver aqui o mesmo painel dos outros PCs"), bts, x);
    return caixa;
}

function caixaTickets() {
    const caixa = el("div", "pm-caixa pm-caixa-ticket");
    const topo = el("div", "pm-topo");
    topo.append(el("span", undefined, "● Tickets"), el("span", "pm-cont pm-cont-ticket", String(tickets.length)));
    topo.onclick = () => caixa.classList.toggle("pm-min");
    caixa.append(topo);

    const corpo = el("div", "pm-lista");
    for (const t of [...tickets].sort((a, b) => a.hora - b.hora)) {
        const item = el("div", "pm-item pm-item-ticket");
        const cima = el("div", "pm-cima");
        const nomeLimpo = t.canal.replace(/^[^\p{L}\p{N}]+/u, "").trim() || t.canal;
        const nome = el("span", "pm-valor pm-ticket-nome", nomeLimpo);
        nome.onclick = () => irPara(t.guildId, t.channelId, t.messageId);
        const x = el("span", "pm-x", "✕");
        x.title = "Tirar da lista";
        x.onclick = () => tirarTicket(t.channelId);
        cima.append(nome, el("span", "pm-hora", hora(t.hora)), x);
        item.append(cima);
        if (t.motivo) item.append(el("div", "pm-motivo", t.motivo));
        corpo.append(item);
    }
    caixa.append(corpo);
    return caixa;
}

/* ---------- painel limpo: um cartão com as seções Para pagar, Telas e Avisos (seção vazia some) ---------- */
type Aba = "pagar" | "telas" | "avisos";
const ABAS: [Aba, string, string][] = [["pagar", "Para pagar", "#46d98b"], ["telas", "Telas", "#a78bfa"], ["avisos", "Avisos", "#f6c453"]];
// botões que ficam só com ícone/letra (o nome inteiro vai na dica)
const CURTO: Record<string, string> = { "Já paguei": "✓", "Lido": "✓", "Win": "W", "W.O.": "WO" };
interface LinhaPainel { id: string; valor: string; nome: string; min: number | null; dica?: string; texto?: string; ir(): void; botoes: [string, string, () => void][]; }
let encolhido = false, mais = false, sigLinhas = "";

const numeroCurto = (nome: string) => SO_VALOR_RE.test(nome.toLowerCase()) || SO_PAGAR_RE.test(nome) ? "" : numeroDaFila(nome);
const juntar = (...t: (string | undefined)[]) => t.filter(Boolean).join(" · ");

function linhasDoPainel(avisos: Aviso[]): Record<Aba, LinhaPainel[]> {
    const pagar = filasParaPagar().map((x): LinhaPainel => {
        const f = filas[x.fila.canal], canal: any = ChannelStore.getChannel(x.fila.canal), ganhou = x.opcoes[x.escolhido];
        const fim = f.timer && !f.timer.parado ? fimDoPrazo(f) : Date.now();
        return {
            id: x.fila.canal, valor: x.valorCents ? reais(x.valorCents / 100) : "?", nome: juntar(numeroCurto(canal.name), ganhou?.jogadorNome) || nomeCurto(canal.name), min: fim <= Date.now() ? minDesde(fim) : null,
            dica: juntar(nomeCurto(canal.name), GuildStore.getGuild(canal.guild_id)?.name), texto: x.avisos.filter(t => !t.startsWith("Ainda no prazo")).join(" · "), ir: () => irPara(canal.guild_id, canal.id),
            botoes: [
                // tudo certo: vai direto para a confirmação do Pix. Faltou algo: abre a janela de escolher
                ["Pagar", "pm-pri pm-verde", () => (ganhou && x.valorCents && !x.avisos.length
                    ? confirmarPix(ambiente, "PAGAR", x.fila, [{ jogadorId: ganhou.jogadorId, jogadorNome: ganhou.jogadorNome, chave: ganhou.chave, chaveTipo: ganhou.chaveTipo, valorCents: x.valorCents }])
                    : pagarFilas(ambiente, [x])).catch(e => log("erro ao pagar", e))],
                ["Já paguei", "", () => marcarPago(canal.id)]
            ]
        };
    }).sort((a, b) => (b.min ?? -1) - (a.min ?? -1));
    const telas = ordenadas().filter(a => (a.status ?? "pendente") === "pendente").map((a): LinhaPainel => {
        const v = valorDaFila(a.channelId, a.canal), ir = () => irPara(a.guildId, a.channelId, a.messageId);
        return {
            id: a.channelId, valor: v ? reais(v) : "–", nome: juntar(numeroCurto(a.canal), a.pedidoPor ?? filas[a.channelId]?.jog?.join(" x ")) || nomeCurto(a.canal), min: minDesde(a.pedidaEm), ir,
            dica: juntar(nomeCurto(a.canal), a.guildId && GuildStore.getGuild(a.guildId)?.name), texto: a.tela ? "Pediram tela, o meet ainda não foi criado" : juntar(/[a-z]{3}-[a-z]{4}-[a-z]{3}/.exec(a.link ?? "")?.[0], a.entrouEm ? `entrou às ${hora(a.entrouEm)}` : ""),
            botoes: [
                a.link ? [a.entrouEm ? "Voltar" : "Entrar", "pm-pri", () => { abrirLink(a.link!); marcarEntrou(a.channelId); }] : ["Abrir", "pm-pri", ir],
                ["Win", "", () => mudarStatus(a.channelId, "vencedor")], ["W.O.", "", () => mudarStatus(a.channelId, "wo")], ["SS", "", () => mudarStatus(a.channelId, "ss")], ["✕", "", () => concluir(a.channelId)]
            ]
        };
    });
    const outros = avisos.filter(a => a.tipo !== "pagar" && a.tipo !== "analise").map((a): LinhaPainel => {
        const canal: any = ChannelStore.getChannel(a.channelId), v = valorDaFila(a.channelId, canal?.name), ir = () => irPara(a.guildId, a.channelId);
        return {
            id: a.id, valor: v ? reais(v) : "–", nome: AVISO_TITULO[a.tipo], min: minDesde(a.desde), dica: a.nomeCompleto ?? a.titulo, texto: a.tipo === "pix" ? `${a.titulo}. ${a.texto}` : a.texto, ir,
            botoes: [a.tipo === "pix" ? ["Ver Pix", "pm-pri", () => verPix(ambiente, a.id.slice(4)).catch(e => log("erro ao abrir Pix", e))] : ["Abrir", "pm-pri", ir], ["Lido", "", () => marcarLido(a)]]
        };
    });
    return { pagar, telas, avisos: outros };
}
const assinaturaLinhas = (l: Record<Aba, LinhaPainel[]>) => JSON.stringify(l);

function caixaPainel(linhas: Record<Aba, LinhaPainel[]>): HTMLElement {
    const bt = (txt: string, cls: string, fn: () => void, dica = "") => {
        const b = el("button", cls, txt);
        b.title = dica;
        b.onclick = ev => { ev.stopPropagation(); fn(); };
        return b;
    };
    const total = ABAS.reduce((n, [k]) => n + linhas[k].length, 0);
    // nada pendente: só uma pílula (dá para arrastar pelo mesmo lugar)
    if (!total && !mais) {
        const p = el("div", "pm-novo pm-emdia");
        const topo = el("div", "pm-topo", el("i", "pm-dot"), el("span", "", "Tudo em dia"));
        topo.append(bt("⋯", "pm-ic", () => { mais = true; desenharPainel(); }, "Carteira, resumo e filas ativas"));
        p.append(topo);
        return p;
    }
    const caixa = el("div", "pm-novo");
    const topo = el("div", "pm-topo", el("i", "pm-dot"), el("span", "", "Painel"), el("b", "pm-n", String(total)));
    topo.append(bt(encolhido ? "▾" : "▴", "pm-ic", () => { encolhido = !encolhido; desenharPainel(); }, encolhido ? "Mostrar a lista" : "Esconder a lista"));
    caixa.append(topo);
    if (!encolhido) for (const [k, nome, cor] of ABAS) {
        const lst = linhas[k];
        if (!lst.length) continue;
        const sec = el("div", "pm-sec");
        sec.style.setProperty("--c", cor);
        sec.append(el("div", "pm-sec-tit", el("i", "pm-dot"), el("span", "", nome), el("b", "pm-n", String(lst.length))));
        const corpo = el("div", "pm-linhas");
        corpo.dataset.k = k;
        for (const x of lst) {
            // clicar na fila não faz nada: só os botões agem (a setinha vai para a fila)
            const item = el("div", "pm-ln");
            item.style.setProperty("--u", x.min == null ? "#5f5f68" : x.min >= 8 ? "#ff6b6b" : x.min >= 4 ? "#f6c453" : "#46d98b");
            item.title = juntar(x.dica, x.texto);
            const quando = x.min == null ? "no prazo" : x.min === 0 ? "agora" : `há ${x.min} min`;
            item.append(el("div", "pm-ln-info",
                el("div", "pm-ln-l1", el("b", "", x.valor), el("span", "", x.nome)),
                el("div", "pm-ln-l2", el("em", "", quando), x.texto ? " · " + x.texto : "")));
            const bts = el("div", "pm-ln-bts");
            const [pri, ...resto] = x.botoes;
            for (const [t, , fn] of resto) bts.append(bt(CURTO[t] ?? t, "pm-b pm-extra" + (t === "✕" || CURTO[t] === "✓" ? " pm-quad" : ""), fn, t === "✕" ? "Tirar da lista" : t));
            bts.append(bt("→", "pm-b pm-extra pm-quad", x.ir, "Ir para a fila"));
            if (pri) bts.append(bt(pri[0], "pm-b pm-pri", pri[2], pri[0]));
            item.append(bts);
            corpo.append(item);
        }
        sec.append(corpo);
        caixa.append(sec);
    }
    if (!encolhido || mais) {
        const copiar = bt("log", "pm-ic pm-txt", () => navigator.clipboard.writeText([`${TAG} ${navigator.userAgent}`, ...logs].join("\n")).then(
            () => { copiar.textContent = "copiado"; setTimeout(() => { copiar.textContent = "log"; }, 1500); }, e => log("erro ao copiar log", e)), "Copiar log de erros");
        caixa.append(el("div", "pm-rodape",
            bt("💼 Carteira", "pm-ic pm-txt", abrirMinhaCarteira, "Saldo, depósito, Pix e reembolso"),
            el("span", "pm-esp"),
            bt("📊", "pm-ic", abrirResumo, "Resumo do dia (Ctrl+Alt+R)"),
            bt("✨", "pm-ic", () => verRelatorio(), "Relatório do turno: tempo de resposta, cobranças e dicas da IA (.ia)"),
            bt("⇉", "pm-ic", () => pagarFilas(ambiente, filasParaPagar()).catch(e => log("erro ao pagar filas", e)), "Pagar várias filas com a carteira"),
            copiar,
            bt("⋯", "pm-ic" + (mais ? " pm-on" : ""), () => { mais = !mais; desenharPainel(); }, "Filas ativas")));
    }
    return caixa;
}

const desenharPainel = seguro("desenharPainel", () => {
    if (!raiz) return;
    const avisos = calcularAvisos(), linhas = linhasDoPainel(avisos), rolagem: Record<string, number> = {};
    raiz.querySelectorAll<HTMLElement>(".pm-linhas").forEach(c => { rolagem[c.dataset.k ?? ""] = c.scrollTop; });
    sigAvisos = assinaturaAvisos(avisos);
    sigAtivas = assinaturaAtivas();
    sigLinhas = assinaturaLinhas(linhas);
    raiz.replaceChildren(...(versaoNova ? [caixaAtualizar()] : []), ...(semLogin && settings.store.sincronizar && !semLoginOculto.includes(contaPainel) ? [caixaConectar()] : []),
        caixaPainel(linhas), ...(mais && sigAtivas ? [caixaAtivas()] : []));
    raiz.querySelectorAll<HTMLElement>(".pm-linhas").forEach(c => { c.scrollTop = rolagem[c.dataset.k ?? ""] ?? 0; });
    if (settings.store.tickets && tickets.length) raiz.append(caixaTickets());
    if (settings.store.respostasRapidas && respostasFixas) raiz.append(caixaRespostas());
});

/* ================= etiquetas na lista de canais ================= */
const marcarCanais = seguro("marcarCanais", () => {
    agendado = false;
    seguro("botão respostas", botaoRapidasNaBarra)();
    const ids = new Set([...analises.map(a => a.channelId), ...Object.keys(filas), ...(seguro("filas não vistas", filasNaoVistas)() ?? []).map(x => x.id), ...Object.keys(etqCanal)]);

    document.querySelectorAll<HTMLElement>(".pm-tags").forEach(c => {
        if (!ids.has(c.dataset.canal!)) c.remove();
    });

    for (const id of ids) {
        const tags = etiquetasDoCanal(id);
        const link = document.querySelector<HTMLElement>(`[data-list-item-id="channels___${id}"]`);
        let box = link?.querySelector<HTMLElement>(".pm-tags") ?? null;
        if (!tags.length) { box?.remove(); continue; }
        if (!link) continue;

        if (!box) {
            box = el("span", "pm-tags");
            box.dataset.canal = id;
            const nome = link.querySelector<HTMLElement>('[class*="name_"], [class*="name-"], [class^="name"]');
            if (nome?.parentElement) {
                nome.parentElement.classList.add("pm-tag-linha");
                nome.after(box);
            } else link.append(box);
        }

        const assinatura = tags.map(t => t.k + t.txt).join("|");
        if (box.dataset.sig === assinatura) continue;
        box.dataset.sig = assinatura;
        box.replaceChildren(...tags.map(t => {
            const s = el("span", `pm-tag ${t.cls}`, t.txt);
            if (t.resta != null) s.style.setProperty("--p", `${t.resta}%`);
            if (!t.k.startsWith("st-")) {
                // clique normal abre o canal; botão direito apaga a etiqueta
                s.title = (t.dica ? t.dica + " · " : "") + "Botão direito para apagar";
                // PAGO / PAGANDO da carteira: o clique mostra o Pix (para qual chave foi, status e comprovante)
                const pix = t.k === "pago" ? filas[id]?.pago?.pix : undefined;
                if (pix && pix !== ENVIANDO) {
                    s.title = (t.dica ? t.dica + " · " : "") + "Clique: ver o Pix · Botão direito para apagar";
                    s.style.cursor = "pointer";
                    // o item do canal do Discord pega o clique: escuta antes dele (captura) e no apertar do botão
                    let aberto = 0;
                    const abrir = (ev: Event) => {
                        if ((ev as MouseEvent).button !== 0) return;
                        ev.preventDefault(); ev.stopPropagation(); (ev as any).stopImmediatePropagation?.();
                        if (Date.now() - aberto < 800) return;
                        aberto = Date.now();
                        log(`abrindo o Pix ${pix} da etiqueta PAGO`);
                        showToast({ text: "Abrindo o Pix…" } as any);
                        verPix(ambiente, pix).catch(e => showToast({ text: e?.message || "Não deu para abrir o Pix", variant: "critical" }));
                    };
                    s.addEventListener("pointerdown", abrir, true);
                    s.addEventListener("mousedown", abrir, true);
                    s.addEventListener("click", ev => { ev.preventDefault(); ev.stopPropagation(); }, true);
                }
                s.addEventListener("contextmenu", ev => {
                    ev.preventDefault(); ev.stopPropagation();
                    limparFlag(id, t.k);
                });
            } else if (t.dica) s.title = t.dica;
            return s;
        }));
    }
});

const assinaturaAvisos = (a: Aviso[]) => a.map(x => `${x.id}|${x.titulo}|${x.texto}|${x.servidor ?? ""}`).join(";");

function agendarMarcacao() {
    if (agendado) return;
    agendado = true;
    requestAnimationFrame(marcarCanais);
}

function atualizar() {
    desenharPainel();
    agendarMarcacao();
}

/* ================= botão "Setar vitória" ================= */
/* ================= respostas rápidas (barra de mensagem + janela flutuante) ================= */
interface Resposta { nome?: string; texto: string; cmd?: string; tecla?: string; } // cmd: comando escolhido; sem ele, é o número da posição. tecla: F1, Ctrl+1, Mouse4...
let respostas: Resposta[] = [];
let respostasFixas = false;              // janela flutuante no painel
let popupRapidas: HTMLDivElement | null = null;
let fecharEdicao: (() => void) | null = null;

/** texto da resposta legível: <a:dinheiro:123> -> :dinheiro: */
const textoLegivel = (t: string) => t
    .replace(/<a?:(\w+):\d+>/g, ":$1:")
    .replace(/<@!?(\d+)>/g, (_, id) => "@" + ((UserStore.getUser(id) as any)?.username ?? "alguém"))
    .replace(/<@&\d+>/g, "@cargo").replace(/<#\d+>/g, "#canal")
    .replace(/\s+/g, " ").trim();
const rotuloResposta = (r: Resposta) => r.nome?.trim() || textoLegivel(r.texto);

function salvarRespostas() {
    DataStore.set(RAPIDAS_KEY, respostas).catch(e => log("erro ao salvar respostas rápidas", e));
    desenharPainel();
}
function salvarFixas() {
    DataStore.set(RAPIDAS_FIXO_KEY, respostasFixas).catch(() => { });
    desenharPainel();
}

async function enviarResposta(r: Resposta, channelId = SelectedChannelStore.getChannelId()): Promise<boolean> {
    if (!channelId) return false;
    try {
        await sendMessage(channelId, { content: r.texto });
        return true;
    } catch (e) {
        log("erro ao enviar resposta rápida", e);
        return false;
    }
}

const limparCmd = (t: string) => t.trim().replace(/\s+/g, " ").toLowerCase();
const comandoDe = (r: Resposta, i: number) => r.cmd || String(i + 1);

/** mensagem só com o comando ("1" ou "pg" + Enter), em qualquer canal de servidor: sai a resposta. "10 min" vai normal */
function trocarComando(channelId: string, msg: { content: string; }) {
    if (!settings.store.respostasRapidas || !settings.store.atalhosRespostas) return;
    const t = limparCmd(msg.content);
    // o comando do bot (.v, ou o da org) nunca é trocado
    if (!t || t === limparCmd(settings.store.textoVitoria) || t === limparCmd(comandoVitoria((ChannelStore.getChannel(channelId) as any)?.guild_id))) return;
    // comando escolhido por você ganha do número da posição
    const r = respostas.find(x => x.cmd === t) ?? respostas.find((_, i) => String(i + 1) === t);
    if (r && (ChannelStore.getChannel(channelId) as any)?.guild_id) msg.content = r.texto;
}

/* ---------- próxima fila que precisa de resposta ---------- */
const ehTeclaProxima = (nome: string) => {
    const t = (settings.store.teclaProxima ?? "").trim().toLowerCase().replace(/\s*\+\s*/g, "+");
    return !!t && t === nome.toLowerCase();
};
/** etiquetas que pedem você agir (responder, pagar, entrar na análise...) */
const PRECISA = new Set(["alerta", "duvida", "reembolso", "rv", "recriar", "round", "erroPix", "golpe", "st-pendente"]);
/** filas esperando você, da que espera há mais tempo para a mais nova; as EM JOGO ficam de fora */
function filasPendentes(): string[] {
    const ids = new Set([...Object.keys(filas), ...analises.map(a => a.channelId), ...Object.keys(etqCanal)]);
    const out: { id: string; desde: number; }[] = [];
    for (const id of ids) {
        const c: any = ChannelStore.getChannel(id);
        if (!c || canalFechado(id) || emJogo(id)) continue;
        const tags = etiquetasDoCanal(id);
        if (tags.some(t => t.k === "st-jogo")) continue;
        const precisa = tags.some(t => PRECISA.has(t.k) || t.k === "timer" && t.cls.includes("pm-tag-pagar") || t.k === "dev" && t.cls.includes("pm-tag-reembolso")
            // PAGO ✓ e REEMBOLSADO ✓: falta fechar a fila
            || (t.k === "pago" || t.k === "dev") && !t.cls.includes("pm-tag-pagando"));
        if (!precisa) continue;
        const f = filas[id], a = analises.find(x => x.channelId === id);
        const vezes = [f?.duvida, f?.reembolso, f?.rv, f?.recriar, f?.round, f?.timer && !f.timer.parado && !f.pago ? fimDoPrazo(f) : 0, a && (a.status ?? "pendente") === "pendente" ? a.pedidaEm : 0, f?.pago && !f.pago.saindo ? f.pago.em : 0]
            .filter((t): t is number => !!t);
        out.push({ id, desde: vezes.length ? Math.min(...vezes) : f?.ultima ?? Date.now() });
    }
    return out.sort((a, b) => a.desde - b.desde).map(x => x.id);
}
function proximaFila() {
    const l = filasPendentes();
    if (!l.length) { showToast({ text: "Nenhuma fila esperando resposta", variant: "success" }); return; }
    const aberto = SelectedChannelStore.getChannelId(), i = l.indexOf(aberto ?? "");
    // está numa que ainda espera: vai para a seguinte; senão, a que espera há mais tempo
    const id = l[i >= 0 ? (i + 1) % l.length : 0];
    if (id === aberto) { showToast({ text: "Só esta fila está esperando resposta", variant: "success" }); return; }
    const c: any = ChannelStore.getChannel(id);
    irPara(c?.guild_id, id);
    setTimeout(desenharProxima, 300);
}
let btProxima: HTMLButtonElement | null = null, relogioProxima: any = null;
function desenharProxima() {
    if (!settings.store.botaoProxima) { btProxima?.remove(); btProxima = null; return; }
    if (!btProxima) {
        const b = btProxima = el("button", "pm-proxima") as HTMLButtonElement;
        DataStore.get(PROX_POS_KEY).then((p: any) => { if (p && btProxima) { btProxima.style.left = `${Math.min(p.x, innerWidth - 60)}px`; btProxima.style.top = `${Math.min(p.y, innerHeight - 30)}px`; btProxima.style.right = btProxima.style.bottom = "auto"; } }).catch(() => { });
        let arrastado = false;
        b.addEventListener("mousedown", ev => {
            if (ev.button !== 0) return;
            const caixa = b.getBoundingClientRect(), dx = ev.clientX - caixa.left, dy = ev.clientY - caixa.top, x0 = ev.clientX, y0 = ev.clientY;
            arrastado = false;
            const mover = (e: MouseEvent) => {
                if (!arrastado && Math.abs(e.clientX - x0) + Math.abs(e.clientY - y0) < 5) return;
                arrastado = true;
                b.style.left = `${Math.min(Math.max(0, e.clientX - dx), innerWidth - b.offsetWidth)}px`;
                b.style.top = `${Math.min(Math.max(0, e.clientY - dy), innerHeight - b.offsetHeight)}px`;
                b.style.right = b.style.bottom = "auto";
            };
            const soltar = () => {
                document.removeEventListener("mousemove", mover); document.removeEventListener("mouseup", soltar);
                if (arrastado) { const r = b.getBoundingClientRect(); DataStore.set(PROX_POS_KEY, { x: r.left, y: r.top }).catch(() => { }); }
            };
            document.addEventListener("mousemove", mover); document.addEventListener("mouseup", soltar);
        });
        b.addEventListener("click", () => { if (!arrastado) proximaFila(); });
        document.body.append(b);
    }
    const n = filasPendentes().length, tecla = (settings.store.teclaProxima ?? "").trim();
    btProxima.textContent = n ? `⏭ Próxima fila · ${n}` : "✓ Nada pendente";
    btProxima.classList.toggle("pm-proxima-zero", !n);
    btProxima.title = `${n ? `${n} fila(s) esperando resposta (pula as EM JOGO)` : "Nenhuma fila esperando resposta"}${tecla ? ` · atalho: ${tecla}` : ""} · arraste para mudar de lugar`;
}

/* ---------- atalho de teclado / mouse: F1, F2, Ctrl+1, botões do lado do mouse ---------- */
const MOUSE_NOME: Record<number, string> = { 1: "Mouse do meio", 3: "Mouse lado 1", 4: "Mouse lado 2" };
/** nome do atalho; "" = tecla que não serve (letra sozinha atrapalharia digitar) */
function nomeDaTecla(ev: KeyboardEvent): string {
    const k = ev.key;
    if (["Control", "Shift", "Alt", "Meta"].includes(k)) return "";
    const mods = [ev.ctrlKey && "Ctrl", ev.altKey && "Alt", ev.shiftKey && "Shift"].filter(Boolean) as string[];
    const f = /^F([1-9]|1[0-2])$/.test(k);
    const base = f ? k : /^Digit\d$/.test(ev.code) ? ev.code.slice(5) : /^Numpad\d$/.test(ev.code) ? "Num" + ev.code.slice(6) : /^Key[A-Z]$/.test(ev.code) ? ev.code.slice(3) : "";
    if (!base) return "";
    // sem F: só vale com Ctrl ou Alt, para não disparar enquanto digita
    if (!f && !ev.ctrlKey && !ev.altKey) return "";
    // Ctrl+C, Ctrl+V... ficam com o Discord
    if (!f && ev.ctrlKey && !ev.altKey && !ev.shiftKey && "ACVXZYF".includes(base)) return "";
    return [...mods, base].join("+");
}
let ultimaTecla = 0;
/** o campo de gravar atalho está em foco (a tecla é para ele) */
const gravandoTecla = () => !!(document.activeElement as HTMLElement)?.classList?.contains("pm-rap-tecla");
function usarAtalho(nome: string, ev: Event) {
    // gravando um atalho no formulário: a tecla é para o campo
    if (!nome || gravandoTecla()) return;
    if (ehTeclaProxima(nome)) {
        ev.preventDefault(); ev.stopPropagation();
        if (Date.now() - ultimaTecla < 400) return;
        ultimaTecla = Date.now();
        proximaFila();
        return;
    }
    const r = respostas.find(x => x.tecla === nome);
    if (!r) return;
    log(`atalho ${nome}: ${rotuloResposta(r).slice(0, 30)}`);
    ev.preventDefault(); ev.stopPropagation();
    if (Date.now() - ultimaTecla < 700) return; // segurou a tecla: manda uma vez só
    ultimaTecla = Date.now();
    enviarResposta(r).then(ok => showToast({ text: ok ? `Enviado: ${rotuloResposta(r).slice(0, 40)}` : "Abra um canal para usar o atalho", variant: ok ? "success" : "critical" }));
}
const teclaGlobal = (ev: KeyboardEvent) => { if (!ev.repeat) usarAtalho(nomeDaTecla(ev), ev); };
const mouseGlobal = (ev: MouseEvent) => { if (ev.button !== 0 && ev.button !== 2) usarAtalho(MOUSE_NOME[ev.button] ?? "", ev); };
// botão do lado do mouse também faz "voltar/avançar" ao soltar: segura quando ele é um atalho
const mouseSolta = (ev: MouseEvent) => { const n = MOUSE_NOME[ev.button]; if (n && !gravandoTecla() && (respostas.some(x => x.tecla === n) || ehTeclaProxima(n))) { ev.preventDefault(); ev.stopPropagation(); } };
function ligarAtalhos() {
    window.addEventListener("keydown", teclaGlobal, true);
    window.addEventListener("mousedown", mouseGlobal, true);
    window.addEventListener("mouseup", mouseSolta, true);
}
function desligarAtalhos() {
    window.removeEventListener("keydown", teclaGlobal, true);
    window.removeEventListener("mousedown", mouseGlobal, true);
    window.removeEventListener("mouseup", mouseSolta, true);
}

/** reserva, se o encaixe na caixa de mensagem (patches) parar de funcionar */
let enviarOriginal: ((...a: any[]) => any) | null = null;
function ligarComandos() {
    if (enviarOriginal) return;
    const original = enviarOriginal = MessageActions.sendMessage;
    MessageActions.sendMessage = function (this: any, canal: string, msg: any, ...resto: any[]) {
        if (typeof msg?.content === "string") seguro("comando da resposta", trocarComando)(canal, msg);
        return original.call(this, canal, msg, ...resto);
    };
}
function desligarComandos() {
    if (enviarOriginal) MessageActions.sendMessage = enviarOriginal;
    enviarOriginal = null;
}

function fecharRapidas() {
    popupRapidas?.remove();
    popupRapidas = null;
    fecharEdicao = null;
    document.removeEventListener("mousedown", foraRapidas, true);
}
function foraRapidas(ev: MouseEvent) {
    if (popupRapidas && !popupRapidas.contains(ev.target as Node)) fecharRapidas();
}

/** formulário de nome + texto (nova resposta ou editar) */
function formResposta(inicial: Resposta | null, salvar: (r: Resposta) => void, cancelar: () => void) {
    const f = el("div", "pm-rap-form");
    const nome = el("input", "pm-rap-input") as HTMLInputElement;
    nome.placeholder = "Nome (opcional) — ex: Reembolso";
    nome.maxLength = 40;
    nome.value = inicial?.nome ?? "";
    const cmd = el("input", "pm-rap-input") as HTMLInputElement;
    cmd.placeholder = "Comando (opcional) — ex: pg";
    cmd.maxLength = 20;
    cmd.value = inicial?.cmd ?? "";
    // atalho: clica no campo e aperta F1, F2, Ctrl+1... ou um botão do lado do mouse
    let tecla = inicial?.tecla ?? "";
    const atalho = el("input", "pm-rap-input pm-rap-tecla") as HTMLInputElement;
    atalho.readOnly = true;
    atalho.placeholder = "Atalho (opcional) — clique e aperte F1, F2… ou botão do mouse";
    atalho.value = tecla;
    atalho.title = "Clique aqui e aperte a tecla. Apagar: Backspace";
    atalho.onfocus = () => { atalho.placeholder = "Aperte F1, F2, Ctrl+1… ou o botão do lado do mouse"; };
    atalho.onblur = () => { atalho.placeholder = "Atalho (opcional) — clique e aperte F1, F2… ou botão do mouse"; };
    atalho.onkeydown = ev => {
        ev.preventDefault(); ev.stopPropagation();
        if (ev.key === "Escape" || ev.key === "Enter" || ev.key === "Tab") { atalho.blur(); return; }
        if (ev.key === "Backspace" || ev.key === "Delete") { tecla = ""; atalho.value = ""; return; }
        const n = nomeDaTecla(ev);
        if (n) { tecla = n; atalho.value = n; erro.textContent = ""; }
        else erro.textContent = "Use F1 a F12, ou Ctrl/Alt + número ou letra.";
    };
    atalho.onmousedown = ev => {
        const n = MOUSE_NOME[ev.button];
        if (n && document.activeElement === atalho) { ev.preventDefault(); ev.stopPropagation(); tecla = n; atalho.value = n; }
    };
    atalho.oncontextmenu = ev => ev.preventDefault();
    const erro = el("div", "pm-rap-form-erro");
    const texto = el("textarea", "pm-rap-input pm-rap-area") as HTMLTextAreaElement;
    texto.placeholder = "Mensagem que vai ser enviada";
    texto.maxLength = 2000;
    texto.value = inicial?.texto ?? "";
    const bts = el("div", "pm-rap-form-bts");
    const ok = el("button", "pm-rap-salvar", inicial ? "Salvar" : "Adicionar");
    const no = el("button", "pm-rap-cancelar", "Cancelar");
    const confirmar = () => {
        const t = texto.value.trim();
        if (!t) { texto.focus(); return; }
        const c = limparCmd(cmd.value);
        const igual = c && respostas.find(x => x !== inicial && x.cmd === c);
        const mesmaTecla = tecla && respostas.find(x => x !== inicial && x.tecla === tecla);
        erro.textContent = c.startsWith("/") ? "O comando não pode começar com / (o Discord usa para os dele)."
            : igual ? `O comando "${c}" já é de "${rotuloResposta(igual).slice(0, 30)}".`
            : mesmaTecla ? `O atalho ${tecla} já é de "${rotuloResposta(mesmaTecla).slice(0, 30)}".` : "";
        if (erro.textContent) { (mesmaTecla && !igual ? atalho : cmd).focus(); return; }
        salvar({ nome: nome.value.trim() || undefined, texto: t, cmd: c || undefined, tecla: tecla || undefined });
    };
    ok.onclick = confirmar;
    no.onclick = cancelar;
    // Enter salva (Shift+Enter quebra linha); Esc cancela
    const teclas = (ev: KeyboardEvent) => {
        ev.stopPropagation();
        if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); confirmar(); }
        if (ev.key === "Escape") { ev.preventDefault(); cancelar(); }
    };
    nome.onkeydown = teclas;
    cmd.onkeydown = teclas;
    texto.onkeydown = teclas;
    bts.append(no, ok);
    f.append(nome, cmd, atalho, texto, erro, bts);
    setTimeout(() => (inicial ? texto : nome).focus());
    return f;
}

/** janela de editar/usar as respostas (abre em cima do botão da barra ou do lado da janela flutuante) */
function abrirRapidas(channelId: string, ancora: DOMRect) {
    if (popupRapidas) { fecharRapidas(); return; }
    const caixa = el("div", "pm-rap") as HTMLDivElement;
    caixa.tabIndex = -1;
    caixa.onkeydown = ev => { if (ev.key === "Escape") fecharRapidas(); };
    caixa.style.right = `${Math.max(8, window.innerWidth - ancora.right)}px`;
    if (ancora.top > window.innerHeight / 2) caixa.style.bottom = `${window.innerHeight - ancora.top + 8}px`;
    else caixa.style.top = `${ancora.bottom + 8}px`;

    const topo = el("div", "pm-rap-topo");
    const fixar = el("button", "pm-rap-fixar", respostasFixas ? "📌 Fixada" : "📌 Fixar na tela");
    fixar.title = "Deixar as respostas numa janela flutuante, igual às análises";
    fixar.classList.toggle("pm-ativo", respostasFixas);
    fixar.onclick = () => {
        respostasFixas = !respostasFixas;
        fixar.textContent = respostasFixas ? "📌 Fixada" : "📌 Fixar na tela";
        fixar.classList.toggle("pm-ativo", respostasFixas);
        salvarFixas();
    };
    const fechar = el("button", "pm-rap-fechar", "✕");
    fechar.onclick = fecharRapidas;
    const dir = el("div", "pm-rap-dir");
    dir.append(fixar, fechar);
    topo.append(el("span", undefined, "Respostas rápidas"), dir);

    const lista = el("div", "pm-rap-lista");
    const desenhar = () => {
        lista.replaceChildren();
        if (!respostas.length) lista.append(el("div", "pm-rap-vazio", "Nenhuma resposta ainda. Clique em + Nova resposta."));
        respostas.forEach((r, i) => {
            const linha = el("div", "pm-rap-linha");
            const bt = el("button", "pm-rap-frase");
            bt.append(el("span", "pm-rap-nome", rotuloResposta(r)));
            if (r.nome) bt.append(el("span", "pm-rap-prev", textoLegivel(r.texto)));
            if (settings.store.atalhosRespostas) bt.append(el("kbd", "pm-rap-kbd", comandoDe(r, i)));
            if (r.tecla) bt.append(el("kbd", "pm-rap-kbd pm-rap-kbd-tecla", r.tecla));
            bt.title = `${textoLegivel(r.texto)}\n\nClique: enviar · Botão direito: colocar na caixa para editar antes`;
            bt.onclick = async () => {
                if (await enviarResposta(r, channelId)) fecharRapidas();
                else bt.classList.add("pm-erro");
            };
            bt.oncontextmenu = ev => { ev.preventDefault(); insertTextIntoChatInputBox(r.texto); fecharRapidas(); };
            const acoes = el("div", "pm-rap-acoes");
            const subir = el("button", "pm-rap-mini", "↑");
            subir.title = "Subir (muda o número)";
            subir.disabled = i === 0;
            subir.onclick = () => { [respostas[i - 1], respostas[i]] = [respostas[i], respostas[i - 1]]; salvarRespostas(); desenhar(); };
            const editar = el("button", "pm-rap-mini", "✎");
            editar.title = "Editar nome, comando e mensagem";
            editar.onclick = () => {
                fecharEdicao?.();
                const form = formResposta(r, novo => { respostas[i] = novo; salvarRespostas(); desenhar(); }, () => desenhar());
                linha.replaceWith(form);
                fecharEdicao = () => desenhar();
            };
            const apagar = el("button", "pm-rap-mini pm-rap-apagar", "✕");
            apagar.title = "Apagar esta resposta";
            apagar.onclick = () => { respostas.splice(i, 1); salvarRespostas(); desenhar(); };
            acoes.append(subir, editar, apagar);
            linha.append(bt, acoes);
            lista.append(linha);
        });
    };
    desenhar();

    const rodape = el("div", "pm-rap-nova");
    const nova = el("button", "pm-rap-add-largo", "+ Nova resposta");
    nova.onclick = () => {
        fecharEdicao?.();
        const form = formResposta(null, r => {
            respostas.push(r); salvarRespostas(); desenhar(); rodape.replaceChildren(nova);
            lista.scrollTop = lista.scrollHeight;
        }, () => rodape.replaceChildren(nova));
        rodape.replaceChildren(form);
        fecharEdicao = () => rodape.replaceChildren(nova);
    };
    rodape.append(nova);
    const dica = el("div", "pm-rap-dica",
        settings.store.atalhosRespostas ? "Clique envia · botão direito põe na caixa · ou digite o comando e Enter" : "Clique envia · botão direito põe na caixa");

    caixa.append(topo, lista, rodape, dica);
    document.body.append(caixa);
    popupRapidas = caixa;
    setTimeout(() => document.addEventListener("mousedown", foraRapidas, true));
}

/** janela flutuante (no painel da direita) */
function caixaRespostas() {
    const caixa = el("div", "pm-caixa pm-caixa-rap");
    const topo = el("div", "pm-topo");
    const dir = el("span", "pm-dir");
    const editar = el("span", "pm-logbt", "editar");
    editar.title = "Adicionar, renomear e apagar respostas";
    editar.onclick = ev => {
        ev.stopPropagation();
        const ch = SelectedChannelStore.getChannelId();
        if (ch) abrirRapidas(ch, caixa.getBoundingClientRect());
    };
    const soltar = el("span", "pm-x", "✕");
    soltar.title = "Tirar da tela (continua no botão da barra de mensagem)";
    soltar.onclick = ev => { ev.stopPropagation(); respostasFixas = false; salvarFixas(); };
    dir.append(editar, soltar);
    topo.append(el("span", undefined, "● Respostas"), dir);
    topo.onclick = () => caixa.classList.toggle("pm-min");
    caixa.append(topo);

    const corpo = el("div", "pm-lista pm-rap-grade");
    if (!respostas.length) corpo.append(el("div", "pm-vazio", "Clique em editar para criar."));
    respostas.forEach((r, i) => {
        const bt = el("button", "pm-rap-chip");
        bt.append(el("span", "pm-rap-chip-txt", rotuloResposta(r)));
        if (settings.store.atalhosRespostas) bt.append(el("span", "pm-rap-chip-n", comandoDe(r, i)));
        bt.title = `${textoLegivel(r.texto)}\n\nClique: enviar no canal aberto · Botão direito: pôr na caixa${settings.store.atalhosRespostas ? ` · Ou digite ${comandoDe(r, i)} e Enter` : ""}`;
        bt.onclick = async () => {
            bt.classList.remove("pm-ok", "pm-erro");
            const ok = await enviarResposta(r);
            bt.classList.add(ok ? "pm-ok" : "pm-erro");
            setTimeout(() => bt.classList.remove("pm-ok", "pm-erro"), 900);
        };
        bt.oncontextmenu = ev => { ev.preventDefault(); insertTextIntoChatInputBox(r.texto); };
        corpo.append(bt);
    });
    caixa.append(corpo);
    return caixa;
}

const IconeRapidas: IconComponent = ({ height = 20, width = 20, className }) =>
    React.createElement("svg", { width, height, className, viewBox: "0 0 24 24" },
        React.createElement("path", {
            fill: "currentColor",
            d: "M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2Zm8.5 2L8 12.5h3.2L10.5 16 15 9.5h-3.2l.7-3.5Z"
        }));

/** coloca o botão na barra de mensagem pelo DOM; se a API do Vencord já colocou, não duplica */
function botaoRapidasNaBarra() {
    const barras = document.querySelectorAll<HTMLElement>('form [class*="channelTextArea"] [class*="buttons_"]');
    for (const barra of barras) {
        if (!barra.querySelector(".pm-cart-bt")) {
            const c = el("button", "pm-rap-bt pm-cart-bt", "💼");
            c.type = "button";
            c.title = "Carteira do Mediador";
            c.setAttribute("aria-label", "Carteira do Mediador");
            c.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); abrirMinhaCarteira(); };
            barra.prepend(c);
        }
        if (!barra.querySelector(".pm-sala-bt")) {
            const q = el("button", "pm-rap-bt pm-sala-bt");
            q.type = "button";
            q.title = "Cobrar nova sala (botão direito: mudar valor e chave)";
            q.setAttribute("aria-label", "Cobrar nova sala");
            q.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path fill="currentColor" d="M3 3h8v8H3V3Zm2 2v4h4V5H5Zm8-2h8v8h-8V3Zm2 2v4h4V5h-4ZM3 13h8v8H3v-8Zm2 2v4h4v-4H5Zm8-2h3v3h-3v-3Zm5 0h3v3h-3v-3Zm-5 5h3v3h-3v-3Zm5 0h3v3h-3v-3Z"/></svg>';
            const abrir = (ev: Event, mudar: boolean) => {
                ev.preventDefault(); ev.stopPropagation();
                const canal: any = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
                if (canal) clicarSala(canal, mudar);
            };
            q.onclick = ev => abrir(ev, false);
            q.oncontextmenu = ev => abrir(ev, true);
            barra.prepend(q);
        }
        const temApi = barra.querySelector('[aria-label="Respostas rápidas"]:not(.pm-rap-bt)');
        const nosso = barra.querySelector(".pm-rap-bt:not(.pm-cart-bt):not(.pm-sala-bt)");
        if (!settings.store.respostasRapidas || temApi) { nosso?.remove(); continue; }
        if (nosso) continue;
        const bt = el("button", "pm-rap-bt");
        bt.type = "button";
        bt.setAttribute("aria-label", "Respostas rápidas");
        bt.title = "Respostas rápidas";
        bt.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24"><path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2Zm8.5 2L8 12.5h3.2L10.5 16 15 9.5h-3.2l.7-3.5Z"/></svg>`;
        bt.onclick = ev => {
            ev.preventDefault(); ev.stopPropagation();
            const canal = SelectedChannelStore.getChannelId();
            if (canal) abrirRapidas(canal, bt.getBoundingClientRect());
        };
        barra.prepend(bt);
    }
}

const BotaoRapidas: ChatBarButtonFactory = ({ channel, isMainChat }) => {
    if (!isMainChat || !settings.store.respostasRapidas) return null;
    return React.createElement(ChatBarButton as any, {
        tooltip: "Respostas rápidas",
        onClick: (ev: any) => abrirRapidas(channel.id, (ev.currentTarget as HTMLElement).getBoundingClientRect())
    }, React.createElement(IconeRapidas));
};

function BotaoVitoria({ message }: { message: any; }) {
    const [estado, setEstado] = React.useState<"" | "enviando" | "ok" | "erro">("");
    const canal: any = ChannelStore.getChannel(message.channel_id);
    const texto = comandoVitoria(canal?.guild_id);

    const clicar = async () => {
        if (estado) return;
        setEstado("enviando");
        try {
            await sendMessage(message.channel_id, { content: texto }, true, {
                messageReference: { guild_id: canal?.guild_id, channel_id: message.channel_id, message_id: message.id }
            } as any);
            setEstado("ok");
            log(`vitória setada em #${canal?.name}`);
        } catch (e) {
            setEstado("erro");
            log("erro ao setar vitória", e);
        }
    };

    const rotulo = estado === "ok" ? "✓ Setada" : estado === "erro" ? "Erro (log)" : "🏆 Setar vitória";
    // div em linha para o botão não esticar na largura toda
    return React.createElement("div", { style: { display: "flex" } },
        React.createElement("button", { className: "pm-vitoria", onClick: clicar, disabled: !!estado && estado !== "erro" }, rotulo));
}

/* ================= avisar quantas telas tem na frente ================= */
/** quantas análises pendentes estão antes desta (a que você está atendendo conta) */
function telasNaFrente(channelId: string): number {
    const pend = ordenadas().filter(x => (x.status ?? "pendente") === "pendente");
    const i = pend.findIndex(x => x.channelId === channelId);
    return i >= 0 ? i : pend.length;
}
/** emoji do próprio servidor pelo nome (o primeiro grupo de palavras que achar ganha); sem nenhum parecido, fica sem */
const EMOJI_ESPERA = ["relogio", "relógio", "clock", "ampulheta", "hourglass", "loading", "carregando", "load", "aguard", "espera", "wait", "timer", "tempo", "time"];
const EMOJI_FIM = ["obrigad", "thanks", "thx", "coracao", "coração", "heart", "love", "amor", "verificado", "verified", "check", "certo", "joia"];
function emojiDoServidor(guildId: string | undefined, palavras: string[]): string {
    if (!guildId) return "";
    const nitro = !!(UserStore.getCurrentUser() as any)?.premiumType;
    const emojis: any[] = (EmojiStore.getGuildEmoji(guildId) ?? []).filter((e: any) => e.available !== false && (nitro || !e.animated));
    for (const p of palavras) {
        const e = emojis.find(x => String(x.name ?? "").toLowerCase().includes(p));
        if (e) return `<${e.animated ? "a" : ""}:${e.name}:${e.id}>`;
    }
    return "";
}
/* ---------- emojis fixos de cada aviso (por org; "" = automático, "-" = nenhum) ---------- */
const AVISOS_EMOJI: [string, string][] = [
    ["aguarde", "⏳ Telas na frente"], ["entrando", "📞 Entrando agora"], ["resultado", "📋 Resultado da análise"], ["chave", "🔑 Manda tua chave"],
    ["historico", "📸 Pedir histórico"], ["pix", "💸 Pix enviado"], ["reembolso", "↩ Reembolso"], ["wo", "⏱ Aviso de W.O."], ["prazo", "⏱ Só pago às..."]
];
const UNICODE_EMOJIS = ["⏳", "⌛", "🕐", "✅", "☑️", "✔️", "💜", "💙", "💚", "❤️", "🖤", "🔥", "⭐", "✨", "🏆", "🎮", "🎯", "💸", "💰", "🔑", "📸", "📞", "📋", "⚠️", "🚨", "🙏", "👍", "👀", "😎", "🤝"];
type EmojisAviso = Record<string, Record<string, { ini?: string; fim?: string; }>>;
function emojisAviso(): EmojisAviso {
    try { return JSON.parse(settings.store.emojisAviso || "{}") ?? {}; } catch { return {}; }
}
/** undefined = automático; "" = nenhum */
function emojiFixo(guildId: string | undefined, tipo: string, pos: "ini" | "fim"): string | undefined {
    const c = emojisAviso(), v = (guildId && c[guildId]?.[tipo]?.[pos]) || c["*"]?.[tipo]?.[pos];
    if (!v) return undefined;
    if (v === "-") return "";
    // emoji de outro servidor sem Nitro sai como texto: usa o automático
    const id = /^<a?:\w+:(\d+)>$/.exec(v)?.[1];
    if (id && !(UserStore.getCurrentUser() as any)?.premiumType && !(EmojiStore.getGuildEmoji(guildId) ?? []).some((e: any) => e.id === id)) return undefined;
    return v;
}
function mudarEmojiAviso(guildId: string, tipo: string, pos: "ini" | "fim", v: string) {
    const c = emojisAviso();
    const t = (c[guildId] ??= {})[tipo] ??= {};
    if (v) t[pos] = v; else delete t[pos];
    if (!Object.keys(t).length) delete c[guildId][tipo];
    if (!Object.keys(c[guildId]).length) delete c[guildId];
    settings.store.emojisAviso = JSON.stringify(c);
}

function textoAguarde(n: number, guildId?: string): string {
    const esp = emojiFixo(guildId, "aguarde", "ini") ?? emojiDoServidor(guildId, EMOJI_ESPERA), fim = emojiFixo(guildId, "aguarde", "fim") ?? emojiDoServidor(guildId, EMOJI_FIM);
    // título curto em negrito + uma frase de conversa + posição em letra miúda; sorteia o jeito de falar para não parecer robô
    const um = (xs: string[]) => xs[Math.floor(Math.random() * xs.length)];
    const [titulo, frase] = n <= 0 ? [
        // nenhuma outra na frente: não fala de fila nem de outra análise
        "Já vou na sua!",
        um(["Aguarda só um pouquinho que já entro", "Só um minutinho que já tô indo", "Segura aí que já já eu entro"])
    ] : n === 1 ? [
        "Só 1 na sua frente",
        um(["Tô terminando essa e logo entro na sua", "Falta só uma antes da sua, já já chego aí", "Termino essa aqui e a próxima é a sua"])
    ] : [
        `Tem ${n} na sua frente`,
        "Termino essas aqui e logo entro na sua"
    ];
    // sem barra de citação nem letra miúda: só texto, como se fosse digitado
    return `${esp ? esp + " " : ""}**${titulo}**\n${frase}${fim ? " " + fim : ""}`;
}

/** responde a mensagem com o texto (montado na hora do clique) */
async function responderCom(message: any, texto: string) {
    const canal: any = ChannelStore.getChannel(message.channel_id);
    await sendMessage(message.channel_id, { content: texto }, true, {
        messageReference: { guild_id: canal?.guild_id, channel_id: message.channel_id, message_id: message.id }
    } as any);
}

/** botão pequeno de aviso: manda uma vez e vira "✓" */
function BotaoAviso({ message, rotulo, texto, cor }: { message: any; rotulo: string; texto: () => string; cor: string; }) {
    const [estado, setEstado] = React.useState<"" | "enviando" | "ok" | "erro">("");
    const clicar = async () => {
        if (estado === "enviando" || estado === "ok") return;
        setEstado("enviando");
        try {
            await responderCom(message, texto());
            setEstado("ok");
        } catch (e) {
            setEstado("erro");
            log(`erro no aviso "${rotulo}"`, e);
        }
    };
    const txt = estado === "ok" ? "✓ Enviado" : estado === "erro" ? "Erro (log)" : estado === "enviando" ? "Enviando…" : rotulo;
    return React.createElement("div", { style: { display: "flex" } },
        React.createElement("button", { className: "pm-vitoria pm-aviso", style: { "--c": cor } as any, onClick: clicar, disabled: estado === "enviando" || estado === "ok" }, txt));
}
const aviso = (key: string, message: any, rotulo: string, cor: string, texto: () => string) =>
    React.createElement(BotaoAviso, { key, message, rotulo, cor, texto });

const sorteia = (xs: string[]) => xs[Math.floor(Math.random() * xs.length)];
const guildDe = (m: any): string | undefined => (ChannelStore.getChannel(m.channel_id) as any)?.guild_id;
/** frase + emoji no começo (só se escolheu) e no fim (o escolhido, ou um do servidor) */
const comEmoji = (frase: string, guildId: string | undefined, tipo: string) => {
    const ini = emojiFixo(guildId, tipo, "ini") ?? "", fim = emojiFixo(guildId, tipo, "fim") ?? emojiDoServidor(guildId, EMOJI_FIM);
    return `${ini ? ini + " " : ""}${frase}${fim ? " " + fim : ""}`;
};

function textoChave(m: any) {
    return comEmoji(`<@${m.author.id}> ${sorteia(["manda tua chave pix aí que já faço teu pagamento", "me passa tua chave pix pra eu te pagar", "cadê tua chave pix? manda aí que já pago"])}`, guildDe(m), "chave");
}
function textoPixEnviado(m: any, valor?: number) {
    const v = valor ? `de R$ ${reais(valor)} ` : "";
    return comEmoji(`<@${m.author.id}> ${sorteia([`pix ${v}enviado, confere aí`, `mandei teu pix ${v}agora, vê se caiu`, `já caiu o pix ${v}aí? acabei de mandar`])}`, guildDe(m), "pix");
}
function textoReembolso(m: any) {
    const f = filas[m.channel_id], quem = `<@${m.author.id}> `;
    const frase = Object.values(f?.dev ?? {}).includes("pago")
        ? sorteia(["reembolso enviado, confere aí", "mandei teu reembolso, vê se caiu", "já fiz teu reembolso, confere aí"])
        : f?.hist?.[m.author.id]?.chave || extrairChave(textoComEncaminhadas(m))?.valor
            ? sorteia(["beleza, já vou fazer teu reembolso", "tranquilo, vou fazer teu reembolso agora", "certo, já faço teu reembolso"])
            : sorteia(["beleza, manda tua chave pix que já faço teu reembolso", "tranquilo, me passa tua chave pix pro reembolso", "certo, manda a chave pix que eu devolvo"]);
    return comEmoji(quem + frase, guildDe(m), "reembolso");
}
function textoHistorico(m: any) {
    const pede = sorteia(["recebi tua chave, agora manda o print do teu histórico", "falta só o print do histórico pra eu te pagar", "chave ok, me manda o print do histórico da partida"]);
    return comEmoji(`<@${m.author.id}> ${pede}\nNo Free Fire: **Perfil** → clica na **setinha** → **Histórico**, tira print e manda aqui`, guildDe(m), "historico");
}
function textoPerdeuTela(m: any) {
    return comEmoji(`<@${m.author.id}> ${sorteia(["pode fazer a RV sim, mas como você pediu RV, perdeu o direito da tela que você pediu", "a RV pode, só que pedindo RV você perde o direito da tela que tinha pedido, beleza?", "pode ter RV, mas a tela que você pediu não vale mais, porque pediu RV depois"])}`, guildDe(m), "resultado");
}
/** "paga aí", "cadê o pix" antes de dar o tempo */
const PEDE_PAGAR_RE = /(?<![\p{L}\d])(paga|pagar|pago|pagando|pagamento|pagou|pix|cad[eê]|demora|demorando|libera|manda\s+a[ií])(?![\p{L}\d])/iu;
function pedindoPagamento(m: any, f: Fila | undefined): boolean {
    const t = f?.timer;
    if (!f || !t || t.parado || t.liberado || f.pago) return false;
    const quando = Date.parse(m.timestamp) || Date.now(), texto = textoComEncaminhadas(m);
    // pediu depois que o prazo começou e antes de liberar; a mensagem da chave não conta
    return quando >= t.inicio - 60_000 && quando < fimDoPrazo(f) && PEDE_PAGAR_RE.test(texto) && !extrairChave(texto)?.valor;
}
function textoPrazo(m: any) {
    const f = filas[m.channel_id], t = f?.timer, fim = f && t ? fimDoPrazo(f) : 0, min = settings.store.tempoPagar || 3;
    if (!fim || Date.now() >= fim)
        return comEmoji(`<@${m.author.id}> ${sorteia(["já deu o tempo, tô fazendo teu pix agora", "pronto, liberou, vou fazer teu pagamento", "já pode, tô mandando teu pix"])}`, guildDe(m), "prazo");
    const as = `**${hora(fim)}**`, base = t?.pelaHora ? `a partida acabou às ${t.pelaHora}, ` : "";
    return comEmoji(`<@${m.author.id}> ${sorteia([
        `${base}tem ${min} min de prazo depois da partida, então só posso pagar às ${as}. Deu o horário eu te pago`,
        `calma, o pagamento só libera às ${as} (${min} min depois da partida). Assim que der eu mando teu pix`,
        `só posso pagar às ${as}, é o prazo de ${min} min depois da partida. Deu o horário eu faço teu pix`
    ])}`, guildDe(m), "prazo");
}
function textoEntrando(m: any) {
    return comEmoji(sorteia(["Entrando na call agora, já tô aí", "Tô entrando agora, só um segundo", "Já tô entrando na call"]), guildDe(m), "entrando");
}
function textoResultado(st: Status, m: any) {
    const abre = sorteia(["Terminei a análise aqui.", "Pronto, análise feita.", "Conferi tudo aqui."]);
    const fim = st === "vencedor" ? sorteia(["Deu **vitória**, já vou setar.", "Resultado: **vitória**, vou setar aqui."])
        : st === "wo" ? sorteia(["Deu **W.O.**", "Resultado: **W.O.**"])
        : sorteia(["Deu **SS**.", "Resultado: **SS**."]);
    return comEmoji(`${abre} ${fim}`, guildDe(m), "resultado");
}

/* ---------- aviso de W.O. (minutos por org) ---------- */
function minutosWo(guildId?: string): number {
    const padrao = Number(settings.store.minutosWo) || 5;
    if (!guildId) return padrao;
    for (const par of String(settings.store.woPorOrg ?? "").split(/[,;\n]/)) {
        const [quem, min] = par.split("=").map(x => x?.trim());
        if (quem === guildId && Number(min) > 0) return Number(min);
    }
    return padrao;
}
function salvarWoDaOrg(guildId: string, min: number) {
    const outros = String(settings.store.woPorOrg ?? "").split(/[,;\n]/).map(x => x.trim()).filter(p => p && p.split("=")[0].trim() !== guildId);
    if (min !== (Number(settings.store.minutosWo) || 5)) outros.push(`${guildId}=${min}`);
    settings.store.woPorOrg = outros.join(", ");
    showToast({ text: `${GuildStore.getGuild(guildId)?.name ?? "Org"}: aviso de W.O. com ${min} min`, variant: "success" });
}
function textoWo(userId: string, guildId?: string) {
    const min = minutosWo(guildId);
    return comEmoji(`<@${userId}> ${sorteia([`se não entrar em ${min} min vou ter que dar W.O., beleza?`, `tô te esperando, se não aparecer em ${min} min é W.O.`, `entra aí, se em ${min} min não tiver aqui vou dar W.O.`])}`, guildId, "wo");
}
async function avisarWo(channelId: string, userId: string, messageId?: string) {
    const canal: any = ChannelStore.getChannel(channelId);
    try {
        await sendMessage(channelId, { content: textoWo(userId, canal?.guild_id) }, true,
            messageId ? { messageReference: { guild_id: canal?.guild_id, channel_id: channelId, message_id: messageId } } as any : undefined);
        showToast({ text: `Aviso de W.O. enviado (${minutosWo(canal?.guild_id)} min)`, variant: "success" });
    } catch (e) {
        log("erro no aviso de W.O.", e);
        showToast({ text: "Não deu para mandar o aviso de W.O.", variant: "critical" });
    }
}
const itemWo = (channelId: string, userId: string, messageId?: string) => {
    const canal: any = ChannelStore.getChannel(channelId);
    return React.createElement(Menu.MenuItem, { id: "pm-wo", key: "wo", label: `⏱ Aviso de W.O. (${minutosWo(canal?.guild_id)} min)`, action: () => avisarWo(channelId, userId, messageId) });
};

function BotaoAguarde({ message }: { message: any; }) {
    const n = telasNaFrente(message.channel_id);
    // conta de novo na hora de enviar: a fila pode ter andado
    return React.createElement(BotaoAviso, {
        message, cor: "#a78bfa", rotulo: n ? `⏳ Avisar: ${n} na frente` : "⏳ Avisar: é o próximo",
        texto: () => textoAguarde(telasNaFrente(message.channel_id), guildDe(message))
    });
}

/* ================= cobrar nova sala ================= */
const salvarNovaSala = () => DataStore.set(SALA_KEY, novaSala).catch(e => log("erro ao salvar valor da nova sala", e));

const TEXTO_SALA = "Para recriar a sala, pague";
let chaveDaSala: { canal: string; chave: string; ate: number; } | null = null;
/** você enviou a cobrança: a chave vai sozinha em seguida (no celular, "Copiar texto" copia a mensagem inteira) */
function mandarChaveDaSala(m: any) {
    const x = chaveDaSala;
    if (!x || m.channel_id !== x.canal || m.author?.id !== minhaConta() || !m.content?.startsWith(TEXTO_SALA)) return;
    chaveDaSala = null;
    if (Date.now() < x.ate) sendMessage(x.canal, { content: x.chave }, true).catch(e => {
        log("erro ao enviar a chave da sala", e);
        showToast({ text: "O QR foi, mas a chave não. Mande a chave você.", variant: "critical" });
    });
}

/** primeira vez em cada org: pede valor e chave. Depois é um clique: QR, valor e chave ficam prontos para enviar */
async function cobrarSala(canal: any, mudar = false) {
    const org = canal.guild_id ?? "dm", c = novaSala[org]; // conversa privada tem o próprio preço
    if (!c || mudar) {
        // sugere a chave usada em outra org; o valor muda de uma para outra
        const outra = Object.values(novaSala)[0];
        configurarSala(GuildStore.getGuild(canal.guild_id)?.name ?? "Conversa privada", c ?? (outra && { ...outra, cents: 0 }), t => extrairChave(t)?.valor, x => {
            novaSala[org] = x;
            salvarNovaSala();
            if (mudar) showToast({ text: "Valor e chave da nova sala salvos", variant: "success" }); else cobrarSala(canal).catch(e => log("erro ao cobrar sala", e));
        });
        return;
    }
    const arquivo = await imagemDoQr(c.chave, c.nome, c.cents / 100);
    if (SelectedChannelStore.getChannelId() !== canal.id) return;
    UploadHandler.promptToUpload([arquivo], canal, DraftType.ChannelMessage);
    insertTextIntoChatInputBox(`${TEXTO_SALA} **${dinheiro(c.cents)}** no Pix${c.nome ? ` para ${c.nome}` : ""}. A chave está logo abaixo:`);
    chaveDaSala = { canal: canal.id, chave: c.chave, ate: Date.now() + 5 * 60_000 };
}
const clicarSala = (canal: any, mudar = false) => cobrarSala(canal, mudar).catch(e => { log("erro ao cobrar sala", e); showToast({ text: "Não deu para gerar o QR. Tente de novo.", variant: "critical" }); });
const BotaoSala = ({ message }: { message: any; }) => React.createElement("button", {
    className: "pm-vitoria pm-qrbt", onClick: () => clicarSala(ChannelStore.getChannel(message.channel_id)), title: "Deixa o QR, o valor e a chave prontos para enviar"
}, "▦ Cobrar nova sala");
/** "cria"/"criar" sozinho só conta como pedido no começo da frase ("cria aí"), não gíria ("é cria") */
const pedeRecriar = (texto: string) => texto.split(/[.!?\n]+/).some(fr => /^(cria|criar)(\s|$)/.test(limparTexto(fr))) || temPalavra(texto, settings.store.palavrasRecriar);

/* ================= resposta com IA ================= */
const salvarRegras = () => DataStore.set(REGRAS_KEY, regrasIA).catch(e => log("erro ao salvar canais de regras", e));

/** botão direito no canal -> Regras da IA */
const menuRegras: NavContextMenuPatchCallback = (children, { channel }: any) => {
    if (!channel?.guild_id || !settings.store.botaoIA) return;
    const marcar = (t?: TipoRegra) => {
        if (t) regrasIA[channel.id] = t; else delete regrasIA[channel.id];
        delete regrasLidas[channel.id];
        salvarRegras();
        showToast({ text: t ? `#${channel.name}: regras para a IA` : `#${channel.name} não é mais canal de regras`, variant: "success" });
    };
    const item = (id: string, label: string, t?: TipoRegra) => React.createElement(Menu.MenuRadioItem, {
        id: `pm-regras-${id}`, key: id, group: "pm-regras", label, checked: regrasIA[channel.id] === t, action: () => marcar(t)
    });
    children.push(React.createElement(Menu.MenuItem, { id: "pm-regras", label: "Regras da IA" },
        item("nao", "Não é canal de regras"), ...TIPOS_REGRA.map(([t, nome]) => item(t, nome, t))));
};

interface Regras { texto: string; imgs: string[]; em: number; }
const regrasLidas: Record<string, Regras> = {};
/** lê o canal de regras só quando você pede uma resposta, e guarda por 30 min */
async function lerRegras(id: string): Promise<Regras> {
    if (regrasLidas[id] && Date.now() - regrasLidas[id].em < 30 * 60_000) return regrasLidas[id];
    const msgs: any[] = [], imgs: string[] = [];
    // o canal inteiro (até 500 mensagens), da mais antiga para a mais nova
    for (let i = 0; i < 5; i++) {
        const { body } = await RestAPI.get({ url: `/channels/${id}/messages`, query: { limit: 100, ...(msgs.length ? { before: msgs[0].id } : {}) } });
        msgs.unshift(...[...body].reverse());
        if (body.length < 100) break;
    }
    const fotos = (lst: any[] | undefined) => {
        for (const c of lst ?? []) {
            for (const i of [c?.media, ...(c?.items ?? []).map((x: any) => x?.media)]) if (i?.url) imgs.push(i.url);
            fotos(c?.components);
            if (c?.accessory) fotos([c.accessory]);
        }
    };
    for (const m of msgs) {
        for (const a of m.attachments ?? []) if (/^image/.test(a.content_type ?? "")) imgs.push(a.url);
        for (const e of m.embeds ?? []) if (e.image?.proxy_url ?? e.image?.url) imgs.push(e.image.proxy_url ?? e.image.url);
        fotos(m.components);
    }
    const texto = semMencoes(msgs.map(m => [textoDoBot(m), ...(m.message_snapshots ?? []).map((x: any) => textoDoBot(x.message ?? {}))].join("\n").trim()).filter(Boolean).join("\n\n"));
    return regrasLidas[id] = { texto: texto.slice(0, 40_000), imgs: imgs.slice(0, 12), em: Date.now() };
}

/** 1x1 ou 2x2, gelo infinito ou normal: nome da fila, cartão do bot ou nome do canal onde ela está */
function modoDaFila(canal: any, msgs: any[]): Modo {
    const f = filas[canal.id], out: Modo = { modo: f?.modo, gelo: f?.gelo, linha: f?.linha };
    const bots = msgs.filter(m => m.author?.bot && new Date(m.timestamp).getTime() >= (f?.ini ?? 0)).map(textoDoBot);
    for (const t of [canal.name, ...bots, (ChannelStore.getChannel(canal.parent_id) as any)?.name]) {
        const x = lerModo(t ?? "");
        out.modo ??= x.modo; out.gelo ??= x.gelo; out.linha ??= x.linha;
    }
    return out;
}

async function perguntarIA(message: any): Promise<string> {
    const canal: any = ChannelStore.getChannel(message.channel_id), eu = minhaConta();
    const doServidor = Object.entries(regrasIA).filter(([id]) => (ChannelStore.getChannel(id) as any)?.guild_id === canal.guild_id);
    if (!doServidor.length) throw new Error("Primeiro marque o canal de regras deste servidor: botão direito no canal → Regras da IA.");
    const msgs: any[] = (MessageStore.getMessages(canal.id) as any)?.toArray?.() ?? [];
    const modo = modoDaFila(canal, msgs), valem = doServidor.filter(([, t]) => regraVale(t, modo));
    const regras = await Promise.all((valem.length ? valem : doServidor).slice(0, 8).map(async ([id, t]) => {
        const { texto, imgs } = await lerRegras(id);
        return { nome: `${(ChannelStore.getChannel(id) as any)?.name} — ${TIPOS_REGRA.find(x => x[0] === t)?.[1]}`, texto, imgs };
    }));
    if (!regras.some(x => x.texto || x.imgs.length)) throw new Error("O canal de regras marcado está vazio.");
    // sem Nitro, emoji animado sairia como texto
    const nitro = !!(UserStore.getCurrentUser() as any)?.premiumType;
    const emojis: any[] = (EmojiStore.getGuildEmoji(canal.guild_id) ?? []).filter((e: any) => e.available !== false && (nitro || !e.animated));
    log(`IA em #${canal.name}: ${[modo.linha ?? modo.modo ?? "tipo não identificado", modo.gelo && `gelo ${modo.gelo}`].filter(Boolean).join(", ")} | regras: ${regras.map(x => `${x.nome} (${x.texto.length} letras, ${x.imgs.length} imagens)`).join("; ")}`);
    const r = await ambiente.api("POST", "/api/ia", {
        pergunta: semDados(textoComEncaminhadas(message)) || "(o jogador mandou só uma imagem, sem texto)", quem: nomeDe(message.author.id, canal.guild_id),
        org: GuildStore.getGuild(canal.guild_id)?.name, orgId: canal.guild_id,
        tipo: [modo.linha ?? modo.modo, modo.gelo && `gelo ${modo.gelo}`, canal.name].filter(Boolean).join(", "),
        regras, emojis: emojis.map(e => e.name), situacao: situacaoDoJogador(message), proibidas: iaProibidas(),
        // quanto custa recriar a sala nesta org (o que você salvou em "Valor da nova sala")
        salaCents: novaSala[canal.guild_id]?.cents || undefined,
        conversa: msgs.filter(m => m.id !== message.id).slice(-15).map(m => ({
            quem: m.author?.id === eu ? "Mediador" : m.author?.bot ? "Bot" : nomeDe(m.author?.id, canal.guild_id) ?? "Jogador",
            texto: [semDados(textoDoBot(m)).trim().slice(0, 400), !m.author?.bot && temImagem(m) && "[mandou uma imagem]"].filter(Boolean).join(" ")
        })).filter(x => x.texto)
    });
    return porEmojis(r.texto, emojis);
}

/* ---------- responder como antes ---------- */
const ANTES_KEY = "PainelMediador_comoAntes";
let lembradas: Lembrada[] = [];
let salvarLembradasT: any = null;
const salvarLembradas = () => { clearTimeout(salvarLembradasT); salvarLembradasT = setTimeout(() => DataStore.set(ANTES_KEY, lembradas).catch(() => { }), 2000); };
/** você mandou uma mensagem na fila: guarda "o que o jogador disse -> o que você respondeu" */
function lembrarResposta(m: any) {
    if (!settings.store.comoAntes) return;
    const canal: any = ChannelStore.getChannel(m.channel_id), eu = minhaConta();
    const resposta = String(m.content ?? "").replace(/<@[!&]?\d+>/g, "").replace(/\s+/g, " ").trim();
    // comando (.v), chave Pix, só emoji/marcação ou texto enorme não vira resposta
    if (!canal?.guild_id || resposta.length < 4 || resposta.length > 800 || /^[.!/$]/.test(resposta) || extrairChave(resposta)?.valor || !palavras(resposta).length) return;
    const ref = m.message_reference?.message_id ?? m.messageReference?.message_id;
    let alvo: any = ref ? MessageStore.getMessage(m.channel_id, ref) : null;
    if (!alvo) {
        // sem "Responder": a última mensagem de jogador nos 3 min antes (e que você ainda não tinha respondido)
        const msgs: any[] = (MessageStore.getMessages(m.channel_id) as any)?.toArray?.() ?? [], quando = Date.parse(m.timestamp) || Date.now();
        for (let i = msgs.length - 1; i >= 0; i--) {
            const x = msgs[i];
            if (x.id === m.id) continue;
            const t = Date.parse(x.timestamp) || 0;
            if (t > quando) continue;
            if (quando - t > 3 * 60_000 || x.author?.id === eu) break;
            if (!x.author?.bot) { alvo = x; break; }
        }
    }
    if (!alvo || alvo.author?.bot || alvo.author?.id === eu) return;
    const pergunta = semMencoes(textoComEncaminhadas(alvo)).replace(/\s+/g, " ").trim(), w = palavras(pergunta);
    if (pergunta.length < 3 || !w.length) return;
    lembradas = guardarLembrada(lembradas, { p: pergunta.slice(0, 300), w, r: resposta.slice(0, 800), g: canal.guild_id, em: Date.now() });
    salvarLembradas();
}
/** resposta sua para uma mensagem parecida, nesta org (comparado aqui no PC, sem IA) */
const achadas = new Map<string, (Lembrada & { nota: number; }) | null>();
function respostaDeAntes(m: any) {
    if (!settings.store.comoAntes || !lembradas.length) return null;
    if (achadas.has(m.id)) return achadas.get(m.id)!;
    const canal: any = ChannelStore.getChannel(m.channel_id), texto = textoComEncaminhadas(m);
    const x = canal?.guild_id && texto ? acharLembrada(lembradas, texto, canal.guild_id) : null;
    achadas.set(m.id, x);
    if (achadas.size > 500) achadas.delete(achadas.keys().next().value!);
    return x;
}
/** clicou "Como antes": a IA arruma a sua resposta antiga para esta mensagem */
async function responderComoAntes(message: any) {
    const antes = respostaDeAntes(message), canal: any = ChannelStore.getChannel(message.channel_id);
    if (!antes) return;
    const ped = pedidosIA.get(message.id);
    if (ped?.estado && ped.estado !== "ok") return;
    mudarIA(message, { estado: "pensando" });
    try {
        const nitro = !!(UserStore.getCurrentUser() as any)?.premiumType;
        const emojis: any[] = (EmojiStore.getGuildEmoji(canal.guild_id) ?? []).filter((e: any) => e.available !== false && (nitro || !e.animated));
        const r = await ambiente.api("POST", "/api/ia/como-antes", {
            pergunta: semDados(textoComEncaminhadas(message)), quem: nomeDe(message.author.id, canal.guild_id),
            perguntaAntiga: antes.p, respostaAntiga: antes.r, emojis: emojis.map(e => e.name), proibidas: iaProibidas()
        });
        const texto = porEmojis(r.texto, emojis);
        if (settings.store.iaEnviaSozinha) await enviarIA(message, texto); else mudarIA(message, { texto });
    } catch (e: any) {
        log("erro no como antes", e);
        falhaIA(message, { erro: e?.code === "HTTP_401" ? "Conecte a carteira primeiro: botão 💼 na barra de mensagem." : e?.message || "A IA não respondeu. Tente de novo." });
    }
}

/** fica fora da tela: você pode ir para outra conversa enquanto a IA responde */
interface PedidoIA { estado?: "pensando" | "enviando" | "ok"; texto?: string; erro?: string; }
const pedidosIA = new Map<string, PedidoIA>();
function mudarIA(message: any, x: PedidoIA | null) {
    if (x) pedidosIA.set(message.id, x); else pedidosIA.delete(message.id);
    if (pedidosIA.size > 300) pedidosIA.delete(pedidosIA.keys().next().value!);
    updateMessage(message.channel_id, message.id);
}
function falhaIA(message: any, x: PedidoIA) {
    mudarIA(message, x);
    if (SelectedChannelStore.getChannelId() !== message.channel_id)
        showToast({ text: `IA em #${(ChannelStore.getChannel(message.channel_id) as any)?.name}: ${x.erro}`, variant: "critical" });
}

async function enviarIA(message: any, texto: string) {
    mudarIA(message, { estado: "enviando", texto });
    try {
        const canal: any = ChannelStore.getChannel(message.channel_id);
        await sendMessage(message.channel_id, { content: texto }, true, {
            messageReference: { guild_id: canal?.guild_id, channel_id: message.channel_id, message_id: message.id }
        } as any);
        mudarIA(message, { estado: "ok" });
        anotarIaEnviada(message, texto);
    } catch (e) {
        log("erro ao enviar resposta da IA", e);
        falhaIA(message, { texto, erro: "Não deu para enviar. Tente de novo." });
    }
}

async function responderIA(message: any) {
    const antes = pedidosIA.get(message.id);
    if (antes?.estado && antes.estado !== "ok") return; // já está respondendo
    mudarIA(message, { estado: "pensando" });
    try {
        const texto = await perguntarIA(message);
        if (settings.store.iaEnviaSozinha) await enviarIA(message, texto); else mudarIA(message, { texto });
    } catch (e: any) {
        log("erro na IA", e);
        falhaIA(message, { erro: e?.code === "HTTP_401" ? "Conecte a carteira primeiro: botão 💼 na barra de mensagem." : e?.status === 403 ? "Você não tem acesso ao canal de regras." : e?.message || "A IA não respondeu. Tente de novo." });
    }
}

/** qualquer mensagem de jogador, em fila ou em servidor com regras marcadas */
function podeIA(m: any): boolean {
    if (!settings.store.botaoIA || !m || m.author?.bot || m.author?.id === minhaConta() || !textoComEncaminhadas(m) && !temImagem(m)) return false;
    const canal: any = ChannelStore.getChannel(m.channel_id);
    return !!canal?.guild_id && (ehFila(canal) || Object.keys(regrasIA).some(id => (ChannelStore.getChannel(id) as any)?.guild_id === canal.guild_id));
}

/* ================= fila de mediadores: avisa quando te tiram dela ================= */
// botão direito na mensagem da fila (ex: "Fila Mediadores") -> Vigiar. Quando a mensagem muda e você some da lista, toca a sirene.
const VIGIA_KEY = "PainelMediador_vigiaFila";
interface VigiaFila { channelId: string; messageId: string; botId?: string; titulo?: string; estava: boolean; }
// várias filas ao mesmo tempo (cada uma é uma mensagem de fila de um bot)
let vigias: VigiaFila[] = [];
// a fila pode vir em embed ou nos componentes novos do Discord (caixa com texto, sem embed)
const temCaixa = (m: any) => !!(m?.embeds?.length || m?.components?.length);
const doApp = (m: any) => !!(m?.author?.bot || m?.application_id || m?.webhook_id);
const tituloDa = (m: any) => String(m?.embeds?.[0]?.rawTitle ?? m?.embeds?.[0]?.title ?? "").trim()
    || (textoDosComponentes(m?.components).join("\n").split("\n").map(l => l.replace(/^#+\s*/, "").replace(/[*_~`]/g, "").trim()).find(Boolean) ?? "").slice(0, 80);
const estouNaLista = (m: any) => new RegExp(`<@!?${minhaConta()}>`).test(textoDoBot(m));
const salvarVigia = () => DataStore.set(VIGIA_KEY, vigias).catch(e => log("erro ao salvar vigia da fila", e));
const vigiando = (channelId?: string) => !!channelId && vigias.some(v => v.channelId === channelId);
function pararVigia(fora: (v: VigiaFila) => boolean) {
    vigias = vigias.filter(v => !fora(v));
    salvarVigia();
    showToast({ text: vigias.length ? `Parou. Ainda vigiando ${vigias.length} fila(s)` : "Parou de vigiar a fila", variant: "success" });
}

function vigiarFila(m: any) {
    const v: VigiaFila = { channelId: m.channel_id, messageId: m.id, botId: m.author?.id, titulo: tituloDa(m) || undefined, estava: estouNaLista(m) };
    // a mesma fila (mesma mensagem, ou mesmo bot + título no mesmo canal) não entra duas vezes
    vigias = vigias.filter(x => !(x.messageId === v.messageId || x.channelId === v.channelId && x.botId === v.botId && x.titulo === v.titulo));
    vigias.push(v);
    salvarVigia();
    const n = vigias.length > 1 ? ` (${vigias.length} filas)` : "";
    showToast({ text: v.estava ? `Vigiando a fila${n}: se te tirarem, toca a sirene` : `Vigiando a fila${n}. Você ainda não está nela: avisa quando entrar e sair`, variant: "success" });
    log(`vigiando a fila de mediadores em #${(ChannelStore.getChannel(m.channel_id) as any)?.name ?? m.channel_id}`);
}

/** a mensagem da fila mudou (ou o bot mandou outra igual no mesmo canal) */
function conferirVigia(m: any) {
    for (const v of vigias) if (m?.channel_id === v.channelId) conferirUma(v, m);
}
function conferirUma(v: VigiaFila, m: any) {
    const mesma = m.id === v.messageId || doApp(m) && m.author?.id === v.botId && !!v.titulo && tituloDa(m) === v.titulo;
    if (!mesma || !temCaixa(m)) return;
    const agora = estouNaLista(m);
    if (m.id !== v.messageId) v.messageId = m.id; // o bot mandou a fila de novo
    if (v.estava && !agora) {
        if (settings.store.sireneVigia) { sirene(); setTimeout(sirene, 3200); }
        const canal: any = ChannelStore.getChannel(v.channelId);
        showToast({ text: `Te tiraram da fila de mediadores${canal ? ` (#${canal.name})` : ""}`, variant: "critical" });
        try { new Notification("Te tiraram da fila", { body: canal ? `#${canal.name} · ${GuildStore.getGuild(canal.guild_id)?.name ?? ""}` : "Fila de mediadores" }); } catch { }
        log("te tiraram da fila de mediadores");
    }
    if (v.estava !== agora) { v.estava = agora; salvarVigia(); }
}

/** botão direito no canal: vigia a última mensagem de fila do bot que já está carregada */
const menuCanalVigia: NavContextMenuPatchCallback = (children, { channel }: any) => {
    if (!channel?.guild_id) return;
    if (vigiando(channel.id)) {
        children.push(React.createElement(Menu.MenuItem, { id: "pm-vigia-canal", label: "Parar de vigiar a fila deste canal", action: () => pararVigia(v => v.channelId === channel.id) }));
        return;
    }
    children.push(React.createElement(Menu.MenuItem, {
        id: "pm-vigia-canal", label: "Vigiar fila deste canal (sirene se me tirarem)",
        action: () => vigiarCanal(channel.id)
    }));
};
/** vigia a última mensagem de fila do bot que já está carregada no canal */
function vigiarCanal(channelId: string) {
    const msgs: any[] = (MessageStore.getMessages(channelId) as any)?.toArray?.() ?? [];
    const doBot = msgs.filter(m => doApp(m) && temCaixa(m)).reverse();
    const m = doBot.find(estouNaLista) ?? doBot.find(x => /fila/i.test(tituloDa(x))) ?? doBot[0];
    if (m) vigiarFila(m);
    else showToast({ text: "Abra o canal primeiro (a mensagem da fila precisa aparecer na tela) e tente de novo", variant: "critical" });
}

const menuMensagem: NavContextMenuPatchCallback = (children, { message }: any) => {
    const canal: any = message && ChannelStore.getChannel(message.channel_id);
    if (doApp(message) && temCaixa(message)) children.push(vigias.some(v => v.messageId === message.id)
        ? React.createElement(Menu.MenuItem, { id: "pm-vigia-fila", label: "Parar de vigiar esta fila", action: () => pararVigia(v => v.messageId === message.id) })
        : React.createElement(Menu.MenuItem, { id: "pm-vigia-fila", label: "Vigiar fila (sirene se me tirarem)", action: () => vigiarFila(message) }));
    if (canal && ehFila(canal) && !message.author?.bot && message.author?.id !== minhaConta()) children.push(itemWo(canal.id, message.author.id, message.id));
    if (canal && ehFila(canal)) children.push(
        React.createElement(Menu.MenuItem, { id: "pm-sala", key: "s", label: "Cobrar nova sala", action: () => clicarSala(canal) }),
        novaSala[canal.guild_id] && React.createElement(Menu.MenuItem, { id: "pm-sala-mudar", key: "m", label: "Mudar valor e chave da sala", action: () => clicarSala(canal, true) }));
    if (!podeIA(message)) return;
    children.push(React.createElement(Menu.MenuItem, { id: "pm-ia", label: "Responder com IA", action: () => responderIA(message) }));
};

/** solto = não é pergunta: o botão só aparece com o mouse em cima da mensagem, sem ocupar espaço */
/** ensinar a IA: a resposta certa fica guardada no servidor e vale para todos os mediadores da org */
/** palavras que a IA nunca usa, em qualquer servidor ("org" -> "servidor") */
type Proibida = { palavra: string; troca: string; };
function iaProibidas(): Proibida[] {
    try { const l = JSON.parse(settings.store.iaProibidas || "[]"); return Array.isArray(l) ? l.filter(x => x?.palavra) : []; } catch { return []; }
}
const salvarProibidas = (l: Proibida[]) => { settings.store.iaProibidas = JSON.stringify(l); };
const rascunhoProibida = { palavra: "", troca: "" };

/** a IA diz o que entendeu; só guarda se você confirmar. true = guardou */
async function ensinarComConfirmacao(corpo: { orgId?: string; org?: string; todas: boolean; pergunta: string; errada?: string; correta: string; explicacao: string; }): Promise<boolean> {
    const r = await ambiente.api("POST", "/api/ia/entender", corpo);
    if (!await perguntarEntendeu(String(r?.texto ?? ""))) return false;
    await ambiente.api("POST", "/api/ia/licoes", corpo);
    showToast({ text: corpo.todas ? "A IA aprendeu (vale em todas as orgs)" : `A IA aprendeu: vale para todos os mediadores de ${corpo.org ?? "esta org"}`, variant: "success" });
    return true;
}

/** "pode pagar", "pd pagar", "libera o pix", "paga ele", "pode mandar o pix pra ele" */
const LIBERA_RE = /\b(pode|podi|pd|ja pode|já pode)\s+(pagar|paga|mandar o pix|fazer o pix|liberar)\b|\blibera(r|do)?\b[^.!?]{0,20}\b(pix|pagamento|ele|ela|o cara|a mina)\b|\bpaga\s+(ele|ela|o cara|a mina|o mano|a mana)\b|\bpode liberar\b/;

/** o que o jogador já mandou nesta fila (para a IA pedir só o que falta) */
function situacaoDoJogador(message: any): string {
    const f = filas[message.channel_id], id = message.author?.id;
    if (!f || !id) return "";
    const h = f.hist?.[id] ?? {}, sim = (b: any) => b ? "sim" : "não";
    const linhas = [
        `Já mandou print do histórico (imagem): ${sim(h.img || temImagem(message))}`,
        `Já mandou chave Pix: ${sim(h.chave || extrairChave(textoComEncaminhadas(message))?.valor)}`,
        f.vencedor ? `O bot já definiu o vencedor: ${sim(true)}${f.vencedor.ids.includes(id) ? " (é este jogador)" : " (é o outro jogador)"}` : "",
        `A fila já foi paga pelo mediador: ${f.pago ? f.pago.saindo ? "o Pix está saindo agora" : "sim" : "não"}`,
        f.v ? "O mediador já deu a vitória nesta fila" : "",
        `Este jogador pediu tela/análise nesta partida: ${sim(f.telaPor?.includes(id))}`,
        f.telaPor?.some(x => x !== id) ? "O adversário pediu tela/análise nesta partida: sim" : "",
        f.perdeuTela?.includes(id) ? "Este jogador pediu tela e DEPOIS pediu RV: a RV pode acontecer, mas ele perdeu o direito da tela que pediu" : "",
        // o outro jogador também conta: quem mandou print + chave é quem vai receber
        ...Object.entries(f.hist ?? {}).filter(([k]) => k !== id).map(([k, o]) =>
            `O adversário (${nomeDe(k, (ChannelStore.getChannel(message.channel_id) as any)?.guild_id) ?? "outro jogador"}) já mandou print do histórico: ${sim(o.img)}; chave Pix: ${sim(o.chave)}`),
        f.liberou ? `${f.liberou.por === id ? "Este jogador" : "O adversário"} disse que pode pagar (liberou o pagamento de quem ganhou)` : "",
        // quem está liberando não é quem recebe (o "pode pagar?" de quem ganhou é pergunta)
        LIBERA_RE.test(textoComEncaminhadas(message).toLowerCase()) && !h.chave && Object.entries(f.hist ?? {}).some(([k, o]) => k !== id && o.chave)
            ? "ESTA mensagem é o jogador liberando o pagamento do adversário (ele não está pedindo para receber)" : ""
    ];
    return linhas.filter(Boolean).join("\n");
}

/* ---------- mensagens que a IA enviou: embaixo delas fica "✏ Corrigir IA" (todo mundo da org usa a correção) ---------- */
const IA_ENV_KEY = "PainelMediador_iaEnviadas";
let iaEnviadas: Record<string, { p: string; e: string; }> = {}; // id da mensagem da IA -> pergunta do jogador e o que a IA disse
const salvarIaEnviadas = () => {
    const ids = Object.keys(iaEnviadas);
    if (ids.length > 400) for (const id of ids.slice(0, ids.length - 400)) delete iaEnviadas[id];
    DataStore.set(IA_ENV_KEY, iaEnviadas).catch(() => { });
};
/** acha a resposta que acabou de sair (é a sua mensagem respondendo a do jogador) */
function anotarIaEnviada(message: any, texto: string) {
    const pergunta = semDados(textoComEncaminhadas(message)) || "(imagem)", eu = minhaConta();
    const achar = (tentativa: number) => {
        const msgs: any[] = (MessageStore.getMessages(message.channel_id) as any)?.toArray?.() ?? [];
        const m = [...msgs].reverse().find(x => x.author?.id === eu && (x.messageReference?.message_id ?? x.message_reference?.message_id) === message.id);
        if (m && !String(m.id).startsWith("pending")) { iaEnviadas[m.id] = { p: pergunta.slice(0, 600), e: texto.slice(0, 1200) }; salvarIaEnviadas(); updateMessage(message.channel_id, m.id); return; }
        if (tentativa < 6) setTimeout(() => achar(tentativa + 1), 800 * (tentativa + 1));
    };
    setTimeout(() => achar(0), 400);
}

function CorrigirIA({ message }: { message: any; }) {
    const info = iaEnviadas[message.id];
    const [aberto, setAberto] = React.useState(false);
    const [certa, setCerta] = React.useState((info?.e ?? "").replace(/<a?:(\w+):\d+>/g, ":$1:"));
    const [explica, setExplica] = React.useState("");
    const [todas, setTodas] = React.useState(false);
    const [estado, setEstado] = React.useState<"" | "salvando" | "ok">("");
    const [erro, setErro] = React.useState("");
    if (!info) return null;
    if (estado === "ok") return React.createElement("div", { className: "pm-ia-linha" }, React.createElement("button", { className: "pm-vitoria pm-iabt", disabled: true }, "✓ A IA aprendeu"));
    if (!aberto) return React.createElement("div", { className: "pm-ia-linha" },
        React.createElement("button", { className: "pm-vitoria pm-iabt", title: "A IA errou? Ensine a resposta certa: todos os mediadores desta org passam a usar", onClick: () => setAberto(true) }, "✏ Corrigir IA"));
    const ensinar = async () => {
        const c = certa.trim(), x = explica.trim();
        const igual = c === info.e.replace(/<a?:(\w+):\d+>/g, ":$1:").trim();
        if (!x && (!c || igual)) { setErro("Mude a resposta ou explique a situação."); return; }
        setEstado("salvando"); setErro("");
        const canal: any = ChannelStore.getChannel(message.channel_id);
        try {
            const guardou = await ensinarComConfirmacao({
                orgId: canal?.guild_id, org: GuildStore.getGuild(canal?.guild_id)?.name, todas, pergunta: info.p, errada: info.e, correta: igual ? "" : c, explicacao: x
            });
            // não era isso: continua aberto para explicar de novo
            setEstado(guardou ? "ok" : "");
        } catch (e: any) {
            setEstado("");
            setErro(e?.code === "HTTP_401" ? "Conecte a carteira primeiro (botão 💼)." : e?.message || "Não deu para salvar. Tente de novo.");
        }
    };
    return React.createElement("div", { className: "pm-ia pm-ia-corrigir" },
        React.createElement("div", { className: "pm-ia-tit" }, "Ensinar a IA"),
        React.createElement("div", { className: "pm-ia-sub" }, `Mensagem do jogador: ${info.p.slice(0, 160)}`),
        React.createElement("div", { className: "pm-ia-sub" }, "Explique a situação (como ela deve agir):"),
        React.createElement("textarea", {
            className: "pm-ia-area", value: explica, rows: 3, onChange: (e: any) => setExplica(e.target.value), onKeyDown: (e: any) => e.stopPropagation(),
            placeholder: "Ex: quando o jogador disser que ganhou, veja se ele já mandou o print do histórico. Se já mandou, peça só a chave Pix. Se não, peça o print."
        }),
        React.createElement("div", { className: "pm-ia-sub" }, "Resposta certa (opcional, deixe como está se só quer explicar):"),
        React.createElement("textarea", { className: "pm-ia-area", value: certa, rows: 2, onChange: (e: any) => setCerta(e.target.value), onKeyDown: (e: any) => e.stopPropagation() }),
        React.createElement("label", { className: "pm-ia-todas" },
            React.createElement("input", { type: "checkbox", checked: todas, onChange: (e: any) => setTodas(e.target.checked) }),
            " Vale para todas as orgs (não só esta)"),
        React.createElement("div", { className: "pm-ia-linha" },
            React.createElement("button", { className: "pm-vitoria pm-iabt", disabled: estado === "salvando", onClick: ensinar }, estado === "salvando" ? "A IA está lendo..." : "Ensinar"),
            React.createElement("button", { className: "pm-vitoria pm-iabt", disabled: estado === "salvando", onClick: () => { setAberto(false); setErro(""); } }, "Cancelar"),
            erro && React.createElement("span", { className: "pm-ia-erro" }, erro)));
}

function BotaoIA({ message, solto }: { message: any; solto: boolean; }) {
    const { estado, texto, erro } = pedidosIA.get(message.id) ?? {};
    const bt = (rotulo: string, onClick: () => void) => React.createElement("button", { key: rotulo, className: "pm-vitoria pm-iabt", onClick, disabled: !!estado }, rotulo);
    const aviso = erro && React.createElement("span", { className: "pm-ia-erro" }, erro);
    // já respondeu parecido antes: "Como antes" (a sua resposta, arrumada)
    const antes = !estado && respostaDeAntes(message);
    const btAntes = antes && React.createElement("button", {
        key: "antes", className: "pm-vitoria pm-iabt", onClick: () => responderComoAntes(message),
        title: `Você já respondeu parecido:\n"${antes.p.slice(0, 120)}"\n→ "${antes.r.slice(0, 200)}"\n\nA IA arruma essa resposta para esta mensagem`
    }, "💬 Como antes");
    if (!texto || estado) return React.createElement("div", { className: solto && !estado && !erro && !antes ? "pm-ia-solto" : "pm-ia-linha" },
        btAntes || null,
        bt(estado === "pensando" ? "Pensando..." : estado === "enviando" ? "Enviando..." : estado === "ok" ? "✓ Respondido" : "✨ Responder com IA", () => responderIA(message)), aviso);
    return React.createElement("div", { className: "pm-ia" },
        React.createElement("div", null, Parser.parse(texto, true, { channelId: message.channel_id })),
        React.createElement("div", { className: "pm-ia-linha" },
            bt("Enviar", () => enviarIA(message, texto)), bt("Editar", () => { insertTextIntoChatInputBox(texto); mudarIA(message, null); }),
            bt("Outra", () => responderIA(message)), bt("Fechar", () => mudarIA(message, null)), aviso));
}

/* ================= print conferido ================= */
const laudos = new Map<string, Laudo | null>(); // mensagem -> resultado (null = não é print de histórico ou não deu para ter certeza)
const SELOS: Record<Laudo["tipo"], (l: Laudo) => [string, string]> = {
    vitoria: l => [`✓ Vitória às ${l.hora}`, "A última partida dele foi vitória e bate com a hora desta fila"],
    derrota: l => [`✕ Derrota às ${l.hora}`, "A última partida dele foi derrota, na hora desta fila"],
    antigo: l => [`⚠ Print antigo (${l.dia} ${l.hora})`, "A última partida do print é de antes desta fila"],
    conferir: l => [`? ${l.ganhou ? "Vitória" : "Derrota"} às ${l.hora}: confira a hora`, "A hora está 1h ou 2h diferente. Pode ser celular em outro fuso (Manaus, Acre) ou print antigo"]
};
const imagemDoPrint = (m: any): string | undefined => [m, ...(m.message_snapshots ?? m.messageSnapshots ?? []).map((x: any) => x?.message)]
    .flatMap(x => x?.attachments ?? []).find((a: any) => /^image/.test(a.content_type ?? a.contentType ?? ""))?.url;

const lendoPrint = new Map<string, Promise<Laudo | null>>();
/** lê o print do histórico uma vez só (o botão do print e o prazo de pagar usam a mesma leitura); só mensagem recente */
function lerPrint(m: any): Promise<Laudo | null> {
    let p = lendoPrint.get(m.id);
    if (p) return p;
    const enviado = new Date(m.timestamp).getTime() || Date.now(), url = imagemDoPrint(m);
    if (!url || Date.now() - enviado > 6 * 3_600_000 || !(Native as any)?.lerLinhas) return Promise.resolve(null);
    p = Native.lerLinhas(url).then(l => {
        const f = filas[m.channel_id], x = conferirPrint(l, enviado, f?.jogo && f.jogo < enviado ? f.jogo : undefined);
        laudos.set(m.id, x);
        if (laudos.size > 500) laudos.delete(laudos.keys().next().value!);
        return x;
    }).catch((e: unknown) => { log("erro ao ler print", e); return null; });
    lendoPrint.set(m.id, p);
    if (lendoPrint.size > 500) lendoPrint.delete(lendoPrint.keys().next().value!);
    return p;
}

function PrintConferido({ message }: { message: any; }) {
    const [laudo, setLaudo] = React.useState(laudos.get(message.id));
    React.useEffect(() => {
        // só lê o que você está vendo (ou o que chegou numa fila)
        let vivo = true;
        lerPrint(message).then(x => { if (vivo) setLaudo(x); });
        return () => { vivo = false; };
    }, [message.id]);
    if (!laudo) return null;
    const [txt, dica] = SELOS[laudo.tipo](laudo);
    return React.createElement("span", { className: `pm-print pm-print-${laudo.tipo}`, title: dica }, txt);
}

const ICONE_TAG: Record<string, string> = {
    pendente: "<circle cx='11' cy='11' r='6.5'/><path d='M16 16l4.5 4.5'/>",
    timer: "<circle cx='12' cy='12' r='8.5'/><path d='M12 7.5V12l3 2'/>",
    pagar: "<path d='M12 3v18M16.5 7.5c0-1.9-2-3-4.5-3s-4.5 1.2-4.5 3.2c0 4.6 9 2.4 9 7 0 2-2 3.3-4.5 3.3s-4.5-1.2-4.5-3.2'/>",
    jogo: "<path d='M8 5.5v13l10-6.5z'/>",
    pix: "<path d='M12 3l9 9-9 9-9-9z'/>",
    duvida: "<circle cx='12' cy='12' r='9'/><path d='M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01'/>",
    reembolso: "<path d='M9 14l-5-5 5-5'/><path d='M4 9h10a6 6 0 0 1 0 12h-3'/>",
    rv: "<path d='M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5'/>",
    recriar: "<path d='M12 5v14M5 12h14'/>",
    round: "<path d='M5 21V4M5 4h11l-2 4 2 4H5'/>",
    ss: "<path d='M18 6L6 18M6 6l12 12'/>",
    vencedor: "<path d='M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M9 20h6'/>",
    wo: "<circle cx='10' cy='8' r='3.5'/><path d='M4 20a6 6 0 0 1 12 0M17 8l4 4M21 8l-4 4'/>",
    troco: "<circle cx='9' cy='9' r='5.5'/><path d='M14.5 9.6a5.5 5.5 0 1 1-4.9 4.9'/>",
    pagando: "<path d='M5 12h13M13 6l6 6-6 6'/>",
};
/** ícone de cada etiqueta (desenho de linha, pinta com a cor do texto) */
const cssIconesTag = () => Object.entries(ICONE_TAG).map(([k, p]) =>
    `.pm-tag-${k} { --ic: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round'>${p}</svg>"); }`).join("\n");

/* ================= CSS ================= */
const CSS = `
#pm-raiz { position: fixed; top: 80px; right: 20px; z-index: 9999; width: 272px; display: flex; flex-direction: column; gap: 8px; font-family: var(--font-primary, sans-serif); }
.pm-novo, .pm-caixa { background: #0e0e10; color: #f4f4f5; border: 1px solid #ffffff17; border-radius: 12px; box-shadow: 0 10px 28px #0009; }
.pm-caixa { padding: 8px 10px; }
.pm-novo { font-size: 12.5px; line-height: 1.3; padding: 9px 9px 7px; }
.pm-novo button { font: inherit; color: inherit; cursor: pointer; border: 0; background: none; padding: 0; }
.pm-novo .pm-topo { justify-content: flex-start; gap: 7px; margin: 0; font-size: 13px; }
.pm-novo .pm-topo > span { flex: 1; }
.pm-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--c, #fff); flex: none; }
.pm-n { min-width: 19px; height: 19px; padding: 0 6px; border-radius: 99px; border: 1px solid #ffffff2e; display: inline-grid; place-items: center; font-size: 10.5px; color: #9a9aa3; }
.pm-novo .pm-ic { min-width: 22px; height: 22px; border-radius: 6px; color: #9a9aa3; display: inline-grid; place-items: center; }
.pm-novo .pm-ic:hover, .pm-novo .pm-ic.pm-on { background: #ffffff12; color: #fff; }
.pm-novo .pm-ic.pm-txt { padding: 0 6px; font-size: 11.5px; }
.pm-emdia { padding: 6px 8px 6px 11px; border-radius: 99px; width: max-content; align-self: flex-end; color: #9a9aa3; }
.pm-emdia .pm-topo { --c: #46d98b; font-size: 12px; font-weight: 600; }
.pm-sec { margin-top: 8px; padding-top: 8px; border-top: 1px solid #ffffff17; }
.pm-sec-tit { display: flex; align-items: center; gap: 7px; font-weight: 700; font-size: 12.5px; padding: 0 2px; }
.pm-sec-tit span { flex: 1; }
.pm-linhas { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; margin-top: 5px; max-height: 172px; overflow-y: auto; scrollbar-width: thin; }
.pm-ln { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; align-items: center; padding: 5px 6px 5px 9px; border-radius: 8px; position: relative; }
.pm-ln::before { content: ""; position: absolute; left: 1px; top: 8px; bottom: 8px; width: 2px; border-radius: 2px; background: var(--u); }
.pm-ln:hover { background: #ffffff0a; }
.pm-ln-info { min-width: 0; }
.pm-ln-l1 { display: flex; gap: 6px; align-items: baseline; font-weight: 600; }
.pm-ln-l1 b { font-variant-numeric: tabular-nums; white-space: nowrap; }
.pm-ln-l1 span, .pm-ln-l2 { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pm-ln-l2 { font-size: 11px; color: #6b6b75; margin-top: 1px; }
.pm-ln-l2 em { font-style: normal; font-weight: 600; color: var(--u); }
.pm-ln-bts { display: flex; gap: 3px; align-items: center; }
.pm-novo .pm-b { height: 22px; padding: 0 7px; border-radius: 6px; border: 1px solid #ffffff2e; font-size: 11px; font-weight: 700; white-space: nowrap; }
.pm-novo .pm-b:hover { background: #ffffff10; border-color: #ffffff55; }
.pm-novo .pm-b.pm-quad { width: 22px; padding: 0; color: #9a9aa3; }
.pm-novo .pm-b.pm-pri { background: #fff; color: #000; border-color: #fff; }
.pm-novo .pm-b.pm-pri:hover { background: #e4e4e7; }
.pm-ln .pm-extra { display: none; }
.pm-ln:hover .pm-extra { display: inline-block; }
.pm-rodape { display: flex; align-items: center; gap: 2px; margin-top: 7px; padding-top: 6px; border-top: 1px solid #ffffff17; }
.pm-rodape .pm-esp { flex: 1; }
.pm-topo { display: flex; justify-content: space-between; align-items: center; font-weight: 700; font-size: 13px; margin-bottom: 6px; cursor: grab; user-select: none; }
.pm-arrastando, .pm-arrastando * { cursor: grabbing !important; }
.pm-arrastando { opacity: .85; }
.pm-topo > span:first-child { color: #f4f4f5; }
.pm-dir { display: flex; align-items: center; gap: 6px; }
.pm-logbt { font-size: 9px; font-weight: 600; color: #6d6f78; cursor: pointer; }
.pm-logbt:hover { color: #b5bac1; }
.pm-cont { min-width: 19px; height: 19px; padding: 0 6px; border-radius: 99px; border: 1px solid #ffffff2e; display: inline-grid; place-items: center; font-size: 10.5px; color: #9a9aa3; }
.pm-item { position: relative; border-radius: 8px; padding: 5px 6px 5px 10px; margin-bottom: 2px; }
.pm-item::before { content: ""; position: absolute; left: 1px; top: 7px; bottom: 7px; width: 2px; border-radius: 2px; background: var(--u, #f6c453); }
.pm-item:hover { background: #ffffff0a; }
.pm-cima { display: flex; align-items: center; gap: 6px; }
.pm-valor { font-weight: 800; font-size: 14px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.pm-valor:hover { text-decoration: underline; }
.pm-hora { font-size: 10px; flex-shrink: 0; color: #80848e; margin-left: auto; }
.pm-x { font-size: 10px; color: #6d6f78; cursor: pointer; padding: 0 2px; }
.pm-x:hover { color: #f23f43; }
.pm-vazio { font-size: 12px; color: #80848e; margin-bottom: 6px; }
.pm-min .pm-lista { display: none; }
.pm-conectar { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.pm-at-total { color: #57d98a; font-size: 12px; }
.pm-at-resumo { display: flex; flex-wrap: wrap; gap: 2px 10px; font-size: 11px; color: #c4c9d0; }
.pm-at-resumo span::before, .pm-at-fase::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--pm-at); margin-right: 5px; }
.pm-ativas .pm-lista { margin-top: 6px; }
.pm-at-item { display: flex; justify-content: space-between; gap: 10px; padding: 4px 6px; border-radius: 6px; font-size: 12px; cursor: pointer; }
.pm-at-item:hover { background: #ffffff14; }
.pm-at-nome { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pm-at-fase { color: #c4c9d0; font-size: 11px; white-space: nowrap; }
.pm-caixa-ticket .pm-topo > span:first-child::first-letter { color: #f6c453; }
.pm-ticket-nome { font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.pm-ticket-nome:hover { text-decoration: none; color: #fff; }
.pm-motivo { font-size: 10px; color: #949ba4; margin-top: 2px; }

.pm-tag-linha { display: flex !important; align-items: center; min-width: 0; }
.pm-tags { display: inline-flex; gap: 4px; margin-left: 6px; flex-shrink: 0; align-self: center; }
.pm-tag { --e: #f0b232; display: inline-flex; align-items: center; gap: 4px; height: 18px; padding: 0 7px; border-radius: 7px;
  background: color-mix(in srgb, var(--e) 13%, #0f0f13); color: color-mix(in srgb, var(--e) 62%, #fff); border: 1px solid color-mix(in srgb, var(--e) 55%, transparent);
  font-size: 10px; font-weight: 800; letter-spacing: .04em; line-height: 1; font-variant-numeric: tabular-nums; white-space: nowrap; cursor: pointer; }
/* ícone na frente (só nas que têm desenho) */
.pm-tag::before { content: none; }
.pm-tag-pendente::before, .pm-tag-timer::before, .pm-tag-pagar::before, .pm-tag-jogo::before, .pm-tag-pix::before, .pm-tag-duvida::before, .pm-tag-reembolso::before, .pm-tag-rv::before,
.pm-tag-recriar::before, .pm-tag-round::before, .pm-tag-ss::before, .pm-tag-vencedor::before, .pm-tag-wo::before, .pm-tag-troco::before, .pm-tag-pagando::before {
  content: ""; width: 10px; height: 10px; flex: none; background: currentColor; -webkit-mask: var(--ic) center / contain no-repeat; mask: var(--ic) center / contain no-repeat; }
${cssIconesTag()}
.pm-tag-pendente, .pm-tag-ss, .pm-tag-vencedor, .pm-tag-wo, .pm-tag-jogo, .pm-tag-tela, .pm-tag-aqui { cursor: default; }
.pm-tag-pendente { --e: #4fb3ff; } .pm-tag-ss { --e: #ff5c61; } .pm-tag-vencedor { --e: #3ddc84; } .pm-tag-wo { --e: #ff4d52; } .pm-tag-jogo { --e: #f472b6; } .pm-tag-tela { --e: #ffd60a; }
.pm-tag-troco { --e: #2ee6d6; } .pm-tag-pix { --e: #33c3ff; } .pm-tag-duvida { --e: #8b8fff; } .pm-tag-reembolso { --e: #ff6b6b; } .pm-tag-rv { --e: #3ddc84; } .pm-tag-recriar { --e: #ff9f43; } .pm-tag-round { --e: #c084fc; }
.pm-tag-pago { --e: #9ca3af; } .pm-tag-pagando { --e: #a78bfa; animation: pm-pisca 1.2s infinite; }
/* prazo: a linha embaixo vai acabando junto com o tempo */
.pm-tag-timer { --e: #f6c453; background: linear-gradient(var(--e), var(--e)) 0 100% / var(--p, 100%) 2px no-repeat, color-mix(in srgb, var(--e) 13%, #0f0f13); }
/* o que precisa de você agora é cheio */
.pm-tag-pagar { --e: #3ddc84; --t: #04210f; } .pm-tag-golpe { --e: #ff4d52; --t: #fff; } .pm-tag-alerta { --e: #ff4d52; --t: #fff; } .pm-tag-aqui { --e: #fff; --t: #0f0f13; }
.pm-tag-pagar, .pm-tag-golpe, .pm-tag-alerta, .pm-tag-aqui { background: var(--e); color: var(--t); border-color: var(--e); box-shadow: 0 0 10px color-mix(in srgb, var(--e) 35%, transparent); }
.pm-tag-alerta { padding: 0 6px; animation: pm-pisca 1s infinite; }
@keyframes pm-pisca { 50% { opacity: .55; } }

.pm-vitoria { display: inline-block; width: auto !important; max-width: max-content; align-self: flex-start; justify-self: start;
  margin-top: 3px; background: transparent; color: #3ba55c; border: 1px solid #3ba55c; border-radius: 99px;
  padding: 0 7px; font-size: 10px; line-height: 16px; font-weight: 700; cursor: pointer; }
.pm-vitoria:hover:not(:disabled) { background: #3ba55c22; }
.pm-vitoria:disabled { opacity: .6; cursor: default; }
.pm-aviso { border-color: var(--c) !important; color: var(--c) !important; }
.pm-aviso:hover:not(:disabled) { background: color-mix(in srgb, var(--c) 14%, transparent) !important; }
.pm-print { align-self: center; margin-top: 3px; border: 1px solid; border-radius: 99px; padding: 0 8px; font-size: 11px; line-height: 17px; font-weight: 700; cursor: default; }
.pm-print-vitoria { color: #3ddc84; } .pm-print-derrota { color: #ff6b6b; } .pm-print-antigo, .pm-print-conferir { color: #ffd23f; }
.pm-iabt { color: #a78bfa; border-color: #a78bfa; }
.pm-iabt:hover:not(:disabled) { background: #a78bfa22; }
.pm-ia-linha { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.pm-ia-solto { position: absolute; right: 16px; bottom: 2px; z-index: 1; opacity: 0; }
[id^="chat-messages-"]:hover .pm-ia-solto, .pm-ia-solto:focus-within { opacity: 1; }
.pm-ia-solto .pm-iabt, .pm-ia-solto .pm-iabt:hover { background: #1e1f22 !important; }
.pm-ia-tit { font-size: 12px; font-weight: 700; color: #c4b5fd; margin-bottom: 5px; }
.pm-ia-area { width: 100%; box-sizing: border-box; background: #1e1f22; color: #f2f3f5; border: 1px solid #a78bfa66; border-radius: 6px; padding: 6px 8px; font: inherit; font-size: 13.5px; resize: vertical; margin-bottom: 5px; }
.pm-ia-sub { font-size: 11.5px; color: #949ba4; margin-bottom: 5px; }
.pm-ia-todas { display: flex; align-items: center; gap: 4px; font-size: 12px; color: #b5bac1; margin-bottom: 5px; cursor: pointer; }
.pm-ia-erro { color: #f0b232; font-size: 12px; margin-top: 3px; }
.pm-ia { max-width: 520px; margin-top: 4px; padding: 8px 10px; border: 1px solid #a78bfa66; border-radius: 8px; white-space: pre-wrap; font-size: 14px; line-height: 1.4; }
.pm-qrbt { color: #00a8fc; border-color: #00a8fc; }
.pm-qrbt:hover { background: #00a8fc22 !important; }
/* ---- resumo do dia ---- */
.pm-res { width: 340px; padding: 16px; border-radius: 18px; color: #f2f3f5; background: linear-gradient(165deg, #1b1d2b 0%, #141518 50%, #111214 100%);
  border: 1px solid #5865f255; box-shadow: 0 20px 60px rgb(0 0 0 / .6); font-family: var(--font-primary, sans-serif); animation: pm-sobe .18s ease-out; }
.pm-res-tit { font-size: 18px; font-weight: 800; color: #c9cdfb; }
.pm-res-grade { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-bottom: 10px; }
.pm-res-bloco { background: rgb(0 0 0 / .3); border: 1px solid rgb(255 255 255 / .06); border-radius: 12px; padding: 9px 10px; }
.pm-res-val { font-size: 18px; font-weight: 800; font-variant-numeric: tabular-nums; }
.pm-res-rot { font-size: 10px; color: #949ba4; text-transform: uppercase; letter-spacing: .4px; }
.pm-res-verde .pm-res-val { color: #3fd17b; }
.pm-res-verm .pm-res-val { color: #ff6b6e; }
.pm-res-azul .pm-res-val { color: #8ea1ff; }
.pm-res-lista { max-height: 220px; overflow-y: auto; display: flex; flex-direction: column; gap: 3px; }
.pm-res-linha { display: flex; gap: 8px; align-items: center; font-size: 12px; background: rgb(255 255 255 / .03); border-radius: 7px; padding: 5px 8px; }
.pm-res-h { color: #80848e; font-variant-numeric: tabular-nums; font-size: 11px; }
.pm-res-n { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pm-res-v { font-weight: 700; font-variant-numeric: tabular-nums; }
.pm-res-t { font-size: 10px; color: #8ea1ff; }
.pm-res-falta .pm-res-v { color: #ff6b6e; }
.pm-res-org { display: flex; align-items: center; gap: 8px; margin: 8px 0 2px; font-size: 12px; }
.pm-res-org-n { flex: 1; min-width: 0; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pm-res-org-t { color: #b5bac1; font-variant-numeric: tabular-nums; }
.pm-res-sala { width: 58px; box-sizing: border-box; background: #0f1012; color: #fff; border: 1px solid #3f4147; border-radius: 6px; padding: 3px 6px; font: inherit; font-size: 11px; text-align: right; }
.pm-res-lista { scrollbar-width: thin; scrollbar-color: #4e5058 transparent; }
.pm-res-sep { font-size: 10px; color: #949ba4; text-transform: uppercase; margin: 6px 0 2px; }
/* ---- avisos ---- */
.pm-av-bts { display: flex; gap: 4px; flex-shrink: 0; }
.pm-av-bts button { background: transparent; color: #dbdee1; border: 1px solid #3f4147; border-radius: 7px; padding: 3px 7px;
  font-size: 11px; font-weight: 700; cursor: pointer; }
.pm-av-bts button:hover { border-color: #949ba4; color: #fff; }
.pm-av-bts .pm-av-pago { color: #23a55a; border-color: #23a55a; }
.pm-av-bts .pm-av-pago:hover { background: #23a55a22; color: #23a55a; }
/* ---- alerta pague aqui ---- */
.pm-alerta-fundo { position: fixed; inset: 0; z-index: 10001; background: rgb(0 0 0 / .55); display: flex; align-items: center;
  justify-content: center; animation: pm-fade .15s ease-out; }
.pm-alerta { width: 320px; background: #111214; border: 2px solid #f23f43; border-radius: 16px; padding: 22px 18px; text-align: center;
  color: #fff; box-shadow: 0 0 0 6px #f23f4322, 0 20px 60px #000a; animation: pm-sobe .18s ease-out, pm-borda 1s infinite; }
.pm-alerta-ic { font-size: 40px; }
.pm-alerta-tit { font-size: 20px; font-weight: 800; margin-top: 4px; }
.pm-alerta-sub { font-size: 13px; color: #b5bac1; margin: 4px 0 16px; }
.pm-alerta-bts { display: flex; gap: 8px; }
.pm-alerta-bts button { flex: 1; padding: 9px; border-radius: 10px; font-weight: 800; cursor: pointer; font-size: 13px; }
.pm-alerta-ir { background: #f23f43; color: #fff; border: 0; }
.pm-alerta-fechar { background: transparent; color: #dbdee1; border: 1px solid #3f4147; }
@keyframes pm-borda { 50% { border-color: #f23f4355; } }
/* ---- respostas rápidas ---- */
.pm-rap-bt { display: grid; place-items: center; width: 32px; height: 32px; margin: 0 2px; padding: 0; border: 0; border-radius: 6px;
  background: transparent; color: var(--interactive-normal, #b5bac1); cursor: pointer; align-self: center; }
.pm-rap-bt:hover { color: var(--interactive-hover, #fff); background: rgb(255 255 255 / .06); }
.pm-rap { position: fixed; z-index: 10000; width: 320px; max-height: 70vh; display: flex; flex-direction: column;
  background: #111214; color: #f2f3f5; border: 1px solid #2b2d31; border-radius: 14px; padding: 10px;
  box-shadow: 0 12px 40px rgb(0 0 0 / .55); outline: none; animation: pm-sobe .15s ease-out; font-family: var(--font-primary, sans-serif); }
.pm-rap-topo { display: flex; justify-content: space-between; align-items: center; font-weight: 800; font-size: 13px; margin-bottom: 8px; gap: 8px; }
.pm-rap-dir { display: flex; align-items: center; gap: 6px; }
.pm-rap-fixar { background: #1e1f22; border: 1px solid #3f4147; color: #b5bac1; border-radius: 99px; padding: 2px 9px; font-size: 11px; font-weight: 700; cursor: pointer; }
.pm-rap-fixar:hover { color: #fff; border-color: #5865f2; }
.pm-rap-fixar.pm-ativo { color: #fff; background: #5865f233; border-color: #5865f2; }
.pm-rap-fechar { background: none; border: 0; color: #949ba4; cursor: pointer; font-size: 12px; }
.pm-rap-fechar:hover { color: #fff; }
.pm-rap-lista { overflow-y: auto; display: flex; flex-direction: column; gap: 5px; min-height: 0; }
.pm-rap-linha { display: flex; align-items: stretch; gap: 4px; }
.pm-rap-frase { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; text-align: left; background: #1e1f22; color: #dbdee1;
  border: 1px solid #3f4147; border-radius: 9px; padding: 7px 9px; font-size: 12px; cursor: pointer; }
.pm-rap-frase:hover { border-color: #5865f2; color: #fff; background: #23252a; }
.pm-rap-frase.pm-erro { border-color: #f23f43; }
.pm-rap-nome { font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex-shrink: 1; min-width: 0; }
.pm-rap-prev { flex: 1; min-width: 0; font-size: 11px; color: #80848e; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pm-rap-tecla { cursor: pointer; caret-color: transparent; }
.pm-rap-kbd-tecla { color: #c9cdfb !important; margin-left: 4px !important; }
.pm-rap-kbd { margin-left: auto; flex-shrink: 0; font: 700 9px var(--font-code, monospace); color: #949ba4; background: #2b2d31;
  border: 1px solid #3f4147; border-bottom-width: 2px; border-radius: 4px; padding: 1px 4px; }
.pm-rap-acoes { display: flex; flex-direction: column; justify-content: center; gap: 2px; opacity: 0; transition: opacity .1s; }
.pm-rap-linha:hover .pm-rap-acoes { opacity: 1; }
.pm-rap-mini { background: none; border: 0; color: #80848e; cursor: pointer; font-size: 11px; line-height: 13px; padding: 0 3px; }
.pm-rap-mini:hover:not(:disabled) { color: #fff; }
.pm-rap-mini:disabled { opacity: .25; cursor: default; }
.pm-rap-apagar:hover { color: #f23f43 !important; }
.pm-rap-vazio { font-size: 12px; color: #80848e; padding: 4px 2px; }
.pm-rap-nova { margin-top: 8px; }
.pm-rap-add-largo { width: 100%; background: #5865f2; color: #fff; border: 0; border-radius: 9px; padding: 7px; font-size: 12px; font-weight: 800; cursor: pointer; }
.pm-rap-add-largo:hover { filter: brightness(1.12); }
.pm-rap-form { display: flex; flex-direction: column; gap: 5px; background: #1a1b1e; border: 1px solid #5865f2; border-radius: 10px; padding: 7px; }
.pm-rap-input { width: 100%; box-sizing: border-box; background: #1e1f22; color: #fff; border: 1px solid #3f4147; border-radius: 8px;
  padding: 6px 8px; font-size: 12px; outline: none; font-family: inherit; }
.pm-rap-input:focus { border-color: #5865f2; }
.pm-rap-form-erro { color: #f97583; font-size: 11px; }
.pm-rap-form-erro:empty { display: none; }
.pm-rap-area { min-height: 58px; resize: vertical; }
.pm-rap-form-bts { display: flex; justify-content: flex-end; gap: 6px; }
.pm-rap-salvar, .pm-rap-cancelar { border-radius: 7px; padding: 4px 11px; font-size: 12px; font-weight: 700; cursor: pointer; }
.pm-rap-salvar { background: #5865f2; color: #fff; border: 0; }
.pm-rap-cancelar { background: transparent; color: #b5bac1; border: 1px solid #3f4147; }
.pm-rap-dica { font-size: 10px; color: #6d6f78; text-align: center; margin-top: 7px; }
/* janela flutuante de respostas */
.pm-caixa-rap { border-color: #5865f288; }
.pm-rap-grade { display: flex; flex-wrap: wrap; gap: 5px; }
.pm-rap-chip { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; background: #1e1f22; color: #dbdee1; border: 1px solid #3f4147;
  border-radius: 99px; padding: 3px 4px 3px 10px; font-size: 11.5px; font-weight: 700; cursor: pointer; transition: border-color .12s, background .12s; }
.pm-rap-chip:hover { border-color: #5865f2; color: #fff; }
.pm-rap-chip.pm-ok { border-color: #23a55a; background: #23a55a22; }
.pm-rap-chip.pm-erro { border-color: #f23f43; background: #f23f4322; }
.pm-rap-chip-txt { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.pm-rap-chip-n { flex-shrink: 0; font: 800 9px var(--font-code, monospace); color: #949ba4; background: #2b2d31; border-radius: 99px; padding: 1px 6px; }
/* ---- janela do QR Pix ---- */
.pm-qr-fundo { position: fixed; inset: 0; z-index: 10000; background: rgb(0 0 0 / .65); backdrop-filter: blur(3px);
  display: flex; align-items: center; justify-content: center; outline: none; animation: pm-fade .15s ease-out; }
.pm-qr { --pix: #32bcad; width: 300px; padding: 16px; border-radius: 18px; color: #f2f3f5;
  background: linear-gradient(165deg, #1f2b2b 0%, #18191c 45%, #111214 100%);
  border: 1px solid rgb(50 188 173 / .35); box-shadow: 0 20px 60px rgb(0 0 0 / .6), 0 0 0 1px rgb(255 255 255 / .03) inset;
  font-family: var(--font-primary, sans-serif); animation: pm-sobe .18s cubic-bezier(.2,.9,.3,1.2); }
.pm-qr-topo { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 12px; }
.pm-qr-marca { display: flex; align-items: center; gap: 7px; font-size: 18px; font-weight: 800; letter-spacing: .2px; color: var(--pix); }
.pm-qr-losango { width: 12px; height: 12px; background: var(--pix); border-radius: 3px; transform: rotate(45deg);
  box-shadow: 0 0 12px rgb(50 188 173 / .7); }
.pm-qr-sub { font-size: 11px; color: #949ba4; margin-top: 2px; max-width: 220px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pm-qr-x { background: rgb(255 255 255 / .06); border: 0; color: #b5bac1; width: 26px; height: 26px; border-radius: 50%; cursor: pointer; font-size: 12px; }
.pm-qr-x:hover { background: rgb(255 255 255 / .12); color: #fff; }

.pm-qr-valor { display: flex; align-items: baseline; gap: 6px; padding: 8px 12px; border-radius: 12px;
  background: rgb(0 0 0 / .35); border: 1px solid rgb(255 255 255 / .08); transition: border-color .15s; }
.pm-qr-valor:focus-within { border-color: var(--pix); box-shadow: 0 0 0 3px rgb(50 188 173 / .15); }
.pm-qr-rs { font-size: 16px; font-weight: 700; color: var(--pix); }
.pm-qr-input { flex: 1; min-width: 0; background: transparent; border: 0; outline: none; color: #fff;
  font-size: 28px; font-weight: 800; font-variant-numeric: tabular-nums; font-family: inherit; }
.pm-qr-input::placeholder { color: #4e5058; font-weight: 600; font-size: 20px; }

.pm-qr-chips { display: flex; flex-wrap: wrap; gap: 5px; margin: 8px 0 12px; }
.pm-qr-chip { background: rgb(255 255 255 / .06); border: 1px solid rgb(255 255 255 / .08); color: #dbdee1; border-radius: 99px;
  padding: 3px 9px; font-size: 11px; font-weight: 600; cursor: pointer; transition: background .12s, border-color .12s; }
.pm-qr-chip:hover { background: rgb(50 188 173 / .15); border-color: rgb(50 188 173 / .5); color: #fff; }
.pm-qr-chip:first-child { color: var(--pix); }

.pm-qr-moldura { background: #fff; border-radius: 14px; padding: 12px; display: flex; justify-content: center;
  box-shadow: 0 6px 24px rgb(50 188 173 / .18); }
.pm-qr-moldura img { width: 236px; height: 236px; image-rendering: pixelated; display: block; }
.pm-qr-pisca { animation: pm-fade .2s ease-out; }
.pm-qr-legenda { text-align: center; font-size: 20px; font-weight: 800; margin: 10px 0 8px; font-variant-numeric: tabular-nums; }
.pm-qr-legenda.pm-livre { font-size: 13px; font-weight: 600; color: #949ba4; }

.pm-qr-chave { width: 100%; display: flex; align-items: center; gap: 8px; text-align: left; cursor: pointer;
  background: rgb(0 0 0 / .3); border: 1px dashed rgb(255 255 255 / .12); border-radius: 10px; padding: 7px 10px; color: #dbdee1; }
.pm-qr-chave:hover { border-color: rgb(50 188 173 / .6); }
.pm-qr-chave.pm-ok { border-color: #23a55a; border-style: solid; }
.pm-qr-chave-ic { font-size: 14px; }
.pm-qr-chave-txt { flex: 1; min-width: 0; font-family: var(--font-code, monospace); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pm-qr-chave-tipo { font-size: 9px; text-transform: uppercase; letter-spacing: .5px; color: #80848e; }

.pm-qr-copiar { width: 100%; margin-top: 10px; padding: 10px; border: 0; border-radius: 10px; cursor: pointer;
  background: linear-gradient(180deg, #3fd1c1, #2aa597); color: #062420; font-size: 13px; font-weight: 800;
  box-shadow: 0 4px 14px rgb(50 188 173 / .35); transition: transform .08s, filter .12s; }
.pm-qr-copiar:hover { filter: brightness(1.08); }
.pm-qr-copiar:active { transform: scale(.98); }
.pm-qr-copiar.pm-ok { background: linear-gradient(180deg, #2dc770, #1f9c55); color: #fff; }
.pm-qr-aviso { font-size: 10px; color: #6d6f78; text-align: center; margin-top: 8px; }
.pm-qr-olho { cursor: pointer; font-size: 12px; opacity: .6; }
.pm-qr-olho:hover { opacity: 1; }
.pm-qr-previa { margin-top: 6px; font-family: var(--font-code, monospace); font-size: 9px; color: #6d6f78; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; user-select: all; }
.pm-qr-pagobt { width: 100%; margin-top: 8px; padding: 7px; border-radius: 10px; cursor: pointer; font-size: 12px; font-weight: 700;
  background: transparent; color: #23a55a; border: 1px solid #23a55a; }
.pm-qr-pagobt:hover:not(:disabled) { background: #23a55a22; }
.pm-qr-pagobt:disabled { color: #949ba4; border-color: #3f4147; cursor: default; }
.pm-qr-japago { background: #f23f4322; border: 1px solid #f23f43; color: #ff8a8c; border-radius: 10px; padding: 7px 9px;
  font-size: 11px; font-weight: 700; margin-bottom: 10px; }
.pm-proxima { position: fixed; right: 24px; bottom: 84px; z-index: 9998; font: 700 12.5px var(--font-primary, sans-serif); color: #fff; cursor: pointer;
  background: #5865f2; border: 0; border-radius: 999px; padding: 8px 14px; box-shadow: 0 4px 14px #0006; user-select: none; }
.pm-proxima:hover { filter: brightness(1.12); }
.pm-proxima.pm-proxima-zero { background: #2b2d31; color: #9aa0a8; }
@keyframes pm-fade { from { opacity: 0; } }
@keyframes pm-sobe { from { opacity: 0; transform: translateY(8px) scale(.97); } }
`;

/* ================= plugin ================= */
/* ================= key de acesso ================= */
// Sem key válida (1, 7 ou 30 dias) o painel não liga: só aparece a caixa para colar a key.
// A carteira continua abrindo (botão na caixa) para nenhum Pix ficar preso.
const LIC_KEY = "PainelMediador_licenca";
let liberado = false, painelLigado = false, relogioLicenca: any = null, caixaKey: HTMLElement | null = null, estiloKey: HTMLStyleElement | null = null;
let relogioAtualiza: any = null, avisouAtualizacao = false;
let pluginAqui: any = null, conferindoKey = false, avisouVence = false;
interface Licenca { valida: boolean; livre: boolean; ate: string | null; }
/** só roda com a key válida */
const soComKey = <T extends Record<string, (...a: any[]) => any>>(o: T): T =>
    Object.fromEntries(Object.entries(o).map(([k, f]) => [k, (...a: any[]) => liberado ? f(...a) : undefined])) as T;

const KEY_CSS = `
#pm-key { position: fixed; right: 18px; bottom: 18px; z-index: 1000; width: 300px; padding: 16px; border-radius: 14px; background: #111214; border: 1px solid #ffffff1f; box-shadow: 0 12px 40px #0008; color: #dbdee1; font: 13px/1.4 var(--font-primary, sans-serif); display: grid; gap: 10px; }
#pm-key b { font-size: 14px; color: #fff; }
#pm-key p { margin: 0; color: #b5bac1; }
#pm-key input { box-sizing: border-box; width: 100%; padding: 10px 12px; border-radius: 9px; border: 1px solid #ffffff26; background: #0b0b0d; color: #fff; font: 600 14px ui-monospace, Consolas, monospace; letter-spacing: .06em; text-transform: uppercase; text-align: center; }
#pm-key input:focus { outline: 2px solid #f6c453; outline-offset: 1px; }
#pm-key .pmk-bts { display: flex; gap: 8px; }
#pm-key button { flex: 1; padding: 8px 10px; border-radius: 9px; border: 1px solid #ffffff26; background: transparent; color: #dbdee1; font-weight: 700; cursor: pointer; }
#pm-key button.pmk-pri { background: #f6c453; border-color: #f6c453; color: #1a1300; }
#pm-key button:disabled { opacity: .6; cursor: default; }
#pm-key .pmk-erro { color: #ff7a7e; }
#pm-key .pmk-x { position: absolute; top: 8px; right: 10px; flex: none; width: auto; padding: 2px 6px; border: 0; color: #80848e; }
`;

function mostrarCaixaKey(texto: string, logado: boolean) {
    caixaKey?.remove();
    const campo = el("input") as HTMLInputElement, erro = el("p", "pmk-erro"), liberar = el("button", "pmk-pri", "Liberar") as HTMLButtonElement;
    const carteira = el("button", "", "💼 Carteira"), fechar = el("button", "pmk-x", "✕");
    campo.placeholder = "PM-XXXX-XXXX-XXXX"; campo.spellcheck = false; campo.autocomplete = "off";
    erro.hidden = true;
    const ir = async () => {
        const key = campo.value.trim();
        if (!key) { erro.textContent = "Cole sua key aqui."; erro.hidden = false; campo.focus(); return; }
        liberar.disabled = true; erro.hidden = true;
        try {
            // já conectado: soma os dias na carteira que já existe. Senão: a key cria a carteira e já libera tudo.
            if (logado) await ambiente.api("POST", "/api/key", { key });
            else {
                const r = await (Native as any).carteiraResgatarKey(minhaConta(), key);
                if (r?.status !== 200) {
                    // conta já existe: manda conectar pelo Discord (fluxo verificado) e depois colar a key
                    if (r?.json?.erro?.code === "CONECTAR") abrirCarteira(ambiente).catch(e => log("erro na carteira", e));
                    throw new Error(r?.json?.erro?.mensagem ?? "Não deu para liberar agora. Confira a internet e tente de novo.");
                }
            }
            showToast({ text: "Key ativada. Painel liberado!", variant: "success" });
            await conferirLicenca();
        } catch (e: any) { erro.textContent = e?.message ?? "Não deu certo. Tente de novo."; erro.hidden = false; }
        liberar.disabled = false;
    };
    liberar.onclick = ir;
    campo.onkeydown = e => { e.stopPropagation(); if (e.key === "Enter") ir(); };
    carteira.onclick = () => abrirCarteira(ambiente).catch(e => log("erro na carteira", e));
    fechar.onclick = () => { caixaKey?.remove(); caixaKey = null; };
    fechar.title = "Esconder (volta quando abrir o Discord de novo)";
    caixaKey = el("div", "", fechar, el("b", "", "🔑 Painel do Mediador"), el("p", "", texto), campo, erro, el("div", "pmk-bts", carteira, liberar));
    caixaKey.id = "pm-key";
    document.body.append(caixaKey);
    setTimeout(() => campo.focus(), 50);
}

/** pergunta para o servidor se a key vale; liga ou desliga o painel */
async function conferirLicenca() {
    if (conferindoKey) return;
    conferindoKey = true;
    try {
        let st: Licenca | null = null, logado = true, texto = "";
        try {
            logado = await ambiente.ligada();
            if (logado) st = await ambiente.api("GET", "/api/licenca");
            else texto = "Cole sua key (1, 7 ou 30 dias) e toque em Liberar: ela libera o painel, a carteira e o site.";
        } catch (e: any) {
            // servidor ainda sem a key (versão antiga rodando): não trava ninguém
            if (e?.code === "ROTA") st = { valida: true, livre: true, ate: null, velho: true } as any;
            // servidor fora do ar: vale o que foi confirmado antes, se ainda não venceu
            const g = st ? null : await DataStore.get<Licenca & { conta: string; }>(LIC_KEY);
            if (st) { /* já decidido */ } else if (g?.conta === minhaConta() && (g.livre || g.ate && Date.parse(g.ate) > Date.now())) st = { ...g, valida: true };
            else texto = "Não deu para conferir sua key agora (sem resposta do servidor). Tentando de novo em alguns minutos.";
        }
        if (st?.valida) {
            if (!(st as any).velho) DataStore.set(LIC_KEY, { conta: minhaConta(), livre: st.livre, ate: st.ate, valida: true }).catch(() => { });
            liberado = true;
            caixaKey?.remove(); caixaKey = null;
            if (!painelLigado) { painelLigado = true; await pluginAqui.ligarPainel(); }
            // avisa um dia antes de vencer
            if (!st.livre && st.ate && Date.parse(st.ate) - Date.now() < 86_400_000 && !avisouVence) avisouVence = true, showToast({ text: `Sua key vence ${new Date(st.ate).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}` });
            return;
        }
        liberado = false;
        if (painelLigado) { painelLigado = false; pluginAqui.desligarPainel(); }
        if (!texto) texto = st?.ate ? "Sua key venceu. Cole uma key nova para continuar." : "Cole sua key (1, 7 ou 30 dias) para usar o painel.";
        mostrarCaixaKey(texto, logado);
    } finally { conferindoKey = false; }
}

/** baixa sozinho a versão nova do painel (troca o arquivo no disco; o Ctrl+R aplica) */
async function conferirAtualizacao() {
    try {
        const r = await (Native as any)?.verificarAtualizacao?.(minhaConta(), VERSAO);
        if (r?.novo && !avisouAtualizacao) {
            avisouAtualizacao = true;
            showToast({ text: r.precisaReiniciar ? "Painel atualizado — feche e abra o Discord" : "Painel atualizado — dê Ctrl+R para aplicar", variant: "success" });
        }
    } catch (e) { log("erro ao conferir atualização", e); }
}

export default definePlugin({
    name: "PainelMediador",
    description: "Etiquetas nas filas (análise, dúvida, reembolso, RV, PIX, prazo de pagar), painel de análises e tickets",
    authors: [{ name: "voce", id: 0n }],
    // já vem ligado para quem instalar pelo INSTALAR-PAINEL.bat
    enabledByDefault: true,
    settings,

    // botão direito no jogador (nome, avatar ou perfil) -> Marcar como golpe
    contextMenus: soComKey({
        "user-context": (children: any[], props: any) => {
            menuGolpe(children, props);
            // botão direito no jogador dentro de uma fila: aviso de W.O.
            const cid = props?.channel?.id ?? SelectedChannelStore.getChannelId(), u = props?.user;
            if (cid && u && !u.bot && u.id !== minhaConta() && ehFila(ChannelStore.getChannel(cid))) children.push(itemWo(cid, u.id));
            // carteira junta: pede para pagar do mesmo saldo (a outra pessoa aceita na carteira dela)
            if (u && !u.bot && u.id !== minhaConta()) children.push(React.createElement(Menu.MenuItem, {
                id: "pm-junta", label: "💼 Juntar carteira",
                action: async () => {
                    try {
                        if (!await ambiente.ligada()) { showToast({ text: "Entre na carteira primeiro (abra a carteira do plugin)", variant: "critical" }); return; }
                        showToast({ text: await pedirJunta(ambiente, u.id), variant: "success" });
                    } catch (e: any) { showToast({ text: e?.message ?? "Não deu para pedir", variant: "critical" }); }
                }
            }));
        },
        "user-profile-actions": menuGolpe,
        // botão direito no canal -> Regras da IA; na mensagem -> Responder com IA
        "channel-context": (children: any[], props: any) => { menuRegras(children, props); menuCanalVigia(children, props); menuEtiquetas(children, props); },
        // botão direito no servidor -> Trocar comando de vitória
        "guild-context": menuOrg,
        // filas em tópico (thread) usam outro menu
        "thread-context": (children: any[], props: any) => { menuRegras(children, props); menuCanalVigia(children, props); menuEtiquetas(children, props); },
        "message": menuMensagem
    }),

    chatBarButton: {
        icon: IconeRapidas,
        render: (p: any) => liberado ? React.createElement(BotaoRapidas, p) : null
    },

    renderMessageAccessory: props => {
        if (!liberado) return null;
        try {
            const m = props.message;
            if (props.isMessageSnapshot || !m) return null;
            const fila = ehFila(ChannelStore.getChannel(m.channel_id)), botoes: any[] = [];
            const corrigir = iaEnviadas[m.id] && m.author?.id === minhaConta() && React.createElement(CorrigirIA, { key: "cia", message: m });
            if (corrigir) return corrigir;
            const ia = podeIA(m) && React.createElement(BotaoIA, { key: "ia", message: m, solto: !(fila && ehPergunta(textoComEncaminhadas(m))) });
            // mensagem que pediu a tela/análise (ou o jogador pedindo de novo): avisa quantas tem na frente
            const anA = analises.find(a => a.channelId === m.channel_id);
            const naTela = !!anA && m.author?.id !== minhaConta() && (m.id === anA.messageId
                || !m.author?.bot && temPalavra(textoComEncaminhadas(m), settings.store.palavrasAnalise));
            const telaBts: any[] = [];
            if (naTela && anA) {
                const st = anA.status ?? "pendente";
                if (st === "pendente") {
                    if (settings.store.botaoAguarde && !anA.entrouEm) telaBts.push(React.createElement(BotaoAguarde, { key: "ag", message: m }));
                    // clicou em Entrar no painel, ou não tem ninguém na frente
                    if (settings.store.botoesAviso && (anA.entrouEm || telasNaFrente(m.channel_id) === 0))
                        telaBts.push(aviso("en", m, "📞 Entrando agora", "#4b93d1", () => textoEntrando(m)));
                } else if (settings.store.botoesAviso)
                    telaBts.push(aviso("res", m, `📋 Mandar resultado (${STATUS_TEXTO[st]})`, "#23a55a", () => textoResultado(st, m)));
            }
            const jogador = !m.author?.bot && m.author?.id !== minhaConta();
            const f = filas[m.channel_id];
            // pediu reembolso (fila ou ticket): responde pedindo a chave ou avisando que vai fazer / já fez
            // pediu tela e depois RV: perdeu o direito de tela (avisa e tira a tela da lista)
            if (settings.store.botoesAviso && jogador && f?.perdeuTela?.includes(m.author.id) && temPalavra(textoComEncaminhadas(m), settings.store.palavrasRv))
                telaBts.push(aviso("pt", m, "🚫 Perdeu a tela", "#f23f43", () => {
                    const t = textoPerdeuTela(m);
                    // depois de avisar, a tela dele sai da lista de análises
                    // se o adversário também pediu tela, a análise continua (a tela dele ainda vale)
                    const outroPediu = filas[m.channel_id]?.telaPor?.some(x => x !== m.author.id);
                    if (!outroPediu) setTimeout(() => { if (analises.some(a => a.channelId === m.channel_id && (a.status ?? "pendente") === "pendente")) concluir(m.channel_id); }, 1500);
                    return t;
                }));
            if (settings.store.botoesAviso && jogador && temPalavra(textoComEncaminhadas(m), settings.store.palavrasReembolso, "inicio"))
                telaBts.push(aviso("rb", m, Object.values(f?.dev ?? {}).includes("pago") ? "↩ Reembolso enviado" : "↩ Reembolso", "#f0b232", () => textoReembolso(m)));
            if (!fila) {
                // ticket e outros canais: QR / Pix pela carteira na chave do jogador
                if (settings.store.botaoQr && jogador) {
                    const chave = extrairChave(textoComEncaminhadas(m));
                    if (chave?.valor) telaBts.push(React.createElement(BotaoQr, { key: "q", message: m, chave }));
                }
                return telaBts.length || ia ? React.createElement("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px" } }, ...telaBts, ia || null) : null;
            }
            botoes.push(...telaBts);
            if (settings.store.botoesAviso && jogador) {
                // print do histórico de quem ainda não mandou chave
                if (temImagem(m) && !f?.pago && !f?.hist?.[m.author.id]?.chave)
                    botoes.push(aviso("ch", m, "🔑 Manda tua chave", "#f6c453", () => textoChave(m)));
                // "paga aí" antes de dar o tempo: responde a hora que libera
                if (pedindoPagamento(m, f))
                    botoes.push(aviso("pz", m, `⏱ Só pago às ${hora(fimDoPrazo(f!))}`, "#f0b232", () => textoPrazo(m)));
                // fila paga ou PAGANDO (Pix já confirmado na carteira): avisa na mensagem da chave
                if (f?.pago && extrairChave(textoComEncaminhadas(m))?.valor)
                    botoes.push(aviso("pe", m, "💸 Pix enviado", "#46d98b", () => textoPixEnviado(m, filas[m.channel_id]?.pago?.valor)));
                // mandou chave mas não mandou o print do histórico (e não é a própria mensagem com print)
                else if (!f?.pago && !temImagem(m) && !f?.hist?.[m.author.id]?.img && extrairChave(textoComEncaminhadas(m))?.valor)
                    botoes.push(aviso("hi", m, "📸 Pedir histórico", "#e879f9", () => textoHistorico(m)));
            }
            if (settings.store.botaoVitoria && !m.author?.bot && temImagem(m))
                botoes.push(React.createElement(BotaoVitoria, { key: "v", message: m }));
            if (settings.store.conferirPrints && !m.author?.bot && m.author?.id !== minhaConta() && imagemDoPrint(m))
                botoes.push(React.createElement(PrintConferido, { key: "p", message: m }));
            if (settings.store.botaoQr) {
                // jogador: chave no texto; bot: chave dentro da embed ("Chave Pix")
                const chave = extrairChave(m.author?.bot ? textoDasEmbeds(m) : textoComEncaminhadas(m));
                if (chave?.valor) botoes.push(React.createElement(BotaoQr, { key: "q", message: m, chave }));
            }
            if (!m.author?.bot && m.author?.id !== minhaConta() && pedeRecriar(textoComEncaminhadas(m))) botoes.push(React.createElement(BotaoSala, { key: "s", message: m }));
            if (ia) botoes.push(ia);
            if (!botoes.length) return null;
            return React.createElement("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px" } }, ...botoes);
        } catch (e) {
            log("erro no botão de vitória", e);
            return null;
        }
    },

    // ".config" no chat: abre a janela de configurar e não manda nada
    onBeforeMessageSend(_channelId: string, msg: any) {
        if (!liberado) return;
        // .ia / .relatorio: abre o relatório do turno (não vai nada para o chat)
        if ([".ia", ".relatorio", ".relatório"].includes(String(msg?.content ?? "").trim().toLowerCase())) {
            verRelatorio();
            return { cancel: true };
        }
        if (String(msg?.content ?? "").trim().toLowerCase() !== ".config") return;
        try { abrirConfigPainel(_channelId); } catch (e) { log("erro ao abrir o .config", e); }
        return { cancel: true };
    },

    async start() {
        pluginAqui = this;
        estiloKey = el("style") as HTMLStyleElement;
        // KEY_CSS: a caixinha da key. CARTEIRA_CSS: a janela de conectar a carteira precisa existir
        // ANTES do painel ligar (conta que já tem carteira conecta primeiro, aí libera a key).
        estiloKey.textContent = KEY_CSS + CARTEIRA_CSS;
        document.head.append(estiloKey);
        await conferirLicenca().catch(e => log("erro ao conferir a key", e));
        relogioLicenca = setInterval(() => conferirLicenca().catch(e => log("erro ao conferir a key", e)), 5 * 60_000);
        setTimeout(() => conferirAtualizacao(), 60_000);
        relogioAtualiza = setInterval(() => conferirAtualizacao(), 20 * 60_000);
    },

    stop() {
        clearInterval(relogioLicenca); relogioLicenca = null;
        clearInterval(relogioAtualiza); relogioAtualiza = null;
        caixaKey?.remove(); caixaKey = null;
        estiloKey?.remove(); estiloKey = null;
        if (painelLigado) this.desligarPainel();
        painelLigado = liberado = false;
    },

    async ligarPainel() {
        // atualiza a lista de dúvida de quem nunca mexeu nela
        if (DUVIDA_FRASES_ANTIGAS.includes(settings.store.duvidaFrases)) settings.store.duvidaFrases = DUVIDA_FRASES;
        if (settings.store.palavrasReembolso === "reembols,estorn,devolve") settings.store.palavrasReembolso = REEMBOLSO_PALAVRAS;
        try {
            analises = (await DataStore.get<Analise[]>(STORE_KEY)) ?? [];
            tickets = (await DataStore.get<Ticket[]>(TICKET_KEY)) ?? [];
            // tira os que foram salvos antes e não são tópico (ex: #suporte, #abrir-ticket)
            setTimeout(seguro("limpar tickets", () => {
                const antes = tickets.length;
                tickets = tickets.filter(t => {
                    const c = ChannelStore.getChannel(t.channelId);
                    return !c || ehTopico(c);
                });
                if (tickets.length !== antes) { salvarTickets(); atualizar(); }
            }), 3000);
            filas = (await DataStore.get<Record<string, Fila>>(FILA_KEY)) ?? {};
            topicoFechou = (await DataStore.get<Record<string, number>>(FECHOU_KEY)) ?? {};
            golpistas = (await DataStore.get<typeof golpistas>(GOLPE_KEY)) ?? {};
            pixCarteira = (await DataStore.get<typeof pixCarteira>(PIX_KEY)) ?? {};
            historico = { ...historicoVazio(), ...await DataStore.get<Partial<typeof historico>>(HIST_KEY) };
            salas = (await DataStore.get<typeof salas>(SALAS_KEY)) ?? {};
            servs = (await DataStore.get<typeof servs>(SERVS_KEY)) ?? {};
            novaSala = (await DataStore.get<typeof novaSala>(SALA_KEY)) ?? {};
            regrasIA = (await DataStore.get<typeof regrasIA>(REGRAS_KEY)) ?? {};
            // antes era uma fila só (objeto); agora é uma lista
            const vg = await DataStore.get<VigiaFila[] | VigiaFila | null>(VIGIA_KEY);
            vigias = Array.isArray(vg) ? vg : vg ? [vg] : [];
            etqCanal = (await DataStore.get<typeof etqCanal>(ETQ_CANAL_KEY)) ?? {};
            iaEnviadas = (await DataStore.get<typeof iaEnviadas>(IA_ENV_KEY)) ?? {};
            lembradas = (await DataStore.get<Lembrada[]>(ANTES_KEY)) ?? [];
            lidos = (await DataStore.get<Record<string, number>>(LIDOS_KEY)) ?? {};
            // versões antigas guardavam só o texto (string)
            const salvas = ((await DataStore.get<any[]>(RAPIDAS_KEY)) ?? [])
                .map(x => typeof x === "string" ? { texto: x } : x)
                .filter((x: any) => x?.texto);
            const eraAntiga = salvas.length === RAPIDAS_ANTIGAS.length && salvas.every((x, i) => x.texto === RAPIDAS_ANTIGAS[i]);
            respostas = salvas.length && !eraAntiga ? salvas : [...RAPIDAS_PADRAO];
            respostasFixas = (await DataStore.get<boolean>(RAPIDAS_FIXO_KEY)) ?? false;
            semLoginOculto = (await DataStore.get<string[]>(SEM_LOGIN_KEY)) ?? [];
            const ss = await DataStore.get<{ conta: string; base: Pedacos | null; }>(SINC_KEY);
            if (ss?.conta) novaSincronia(ss.conta, ss.base);
            carregado = true;
        } catch (e) { log("erro ao carregar", e); }

        estilo = el("style");
        estilo.textContent = CSS + QR_CSS + CARTEIRA_CSS + CONFIG_CSS + RELATORIO_CSS;
        document.head.append(estilo);
        estiloCores = el("style");
        document.head.append(estiloCores);
        aplicarCores();
        document.addEventListener("keydown", atalhoResumo);
        seguro("ligar comandos", ligarComandos)();

        raiz = el("div") as HTMLDivElement;
        raiz.id = "pm-raiz";
        document.body.append(raiz);
        ligarArrasto(raiz);
        DataStore.get<{ x: number; y: number; }>(POS_KEY).then(p => { if (p) posicionar(p); }).catch(() => { });

        observer = new MutationObserver(() => agendarMarcacao());
        observer.observe(document.body, { childList: true, subtree: true });

        verificador = setInterval(verificarCanais, 60_000);
        pagueAqui = setInterval(seguro("pague aqui aberto", conferirPagueAqui), 15_000);
        ligarAtalhos();
        desenharProxima();
        relogioProxima = setInterval(seguro("próxima fila", desenharProxima), 3000);
        setTimeout(() => conferirPedidosJunta().catch(() => { }), 20_000);
        relogioJunta = setInterval(() => conferirPedidosJunta().catch(() => { }), 3 * 60_000);
        setTimeout(() => conferirRelatorio().catch(e => log("erro no relatório", e)), 45_000);
        relogioRelatorio = setInterval(() => conferirRelatorio().catch(e => log("erro no relatório", e)), 10 * 60_000);
        setTimeout(seguro("pague aqui aberto", conferirPagueAqui), 4000);
        setTimeout(verificarCanais, 5000);
        // PAGO que ficou de outra partida do mesmo tópico (antes da correção): confere e tira
        setTimeout(() => limparPagosDeOutraPartida().catch(e => log("erro ao conferir pagos antigos", e)), 12_000);
        conferidorPix = setInterval(() => {
            if (Object.keys(pixCarteira).length) conferirPix().catch(e => log("erro ao conferir Pix", e));
            recuperarEnvios().catch(e => log("erro ao recuperar envio", e));
        }, 4_000);
        sincronizador = setInterval(() => { sincronizar().catch(e => log("erro ao sincronizar", e)).then(mandarParaSite).catch(e => log("erro ao mandar para o site", e)); }, 3_000);
        // contagem do prazo: atualiza as etiquetas a cada segundo enquanto tiver prazo rodando
        // a cada segundo: contagem do prazo e o "!" de fila sem resposta
        relogio = setInterval(seguro("relógio", () => {
            if (temTimerAtivo() || Object.keys(filas).length) agendarMarcacao();
            // avisos mudaram (prazo acabou, minutos passaram...)? redesenha o painel
            const av = calcularAvisos();
            if (assinaturaAvisos(av) !== sigAvisos || assinaturaAtivas() !== sigAtivas || assinaturaLinhas(linhasDoPainel(av)) !== sigLinhas) desenharPainel();
        }), 1000);

        log(`iniciado: ${analises.length} análise(s), ${tickets.length} ticket(s), ${Object.keys(filas).length} fila(s)`);
        atualizar();
    },

    desligarPainel() {
        if (pagueAqui) clearInterval(pagueAqui);
        pagueAqui = null;
        fecharRapidas();
        popupAlerta?.remove();
        popupAlerta = null;
        fecharResumo();
        document.removeEventListener("keydown", atalhoResumo);
        desligarComandos();
        desligarAtalhos();
        clearInterval(relogioProxima);
        clearInterval(relogioJunta);
        clearInterval(relogioRelatorio);
        fecharRelatorio();
        btProxima?.remove(); btProxima = null;
        estiloCores?.remove();
        estiloCores = null;
        if (conferidorPix) clearInterval(conferidorPix);
        if (sincronizador) clearInterval(sincronizador);
        document.querySelectorAll(".pmc-fundo").forEach(e => e.remove());
        if (verificador) clearInterval(verificador);
        if (relogio) clearInterval(relogio);
        verificador = relogio = null;
        observer?.disconnect();
        observer = null;
        document.querySelectorAll(".pm-tags, .pm-rap-bt").forEach(t => t.remove());
        document.querySelectorAll(".pm-tag-linha").forEach(t => t.classList.remove("pm-tag-linha"));
        fecharQr();
        raiz?.remove();
        estilo?.remove();
        raiz = null;
        estilo = null;
    },

    // troca o comando pela resposta assim que você aperta Enter
    patches: [{
        find: ".handleSendMessage,onResize:",
        replacement: {
            match: /(?<=handleSendMessage=async \i=>\{let\{value:(\i),.{0,300}?0===\()\1=\1\.trim\(\)/,
            replace: "$1=$self.comandoDigitado($1.trim(),this.props.channel)"
        }
    }],
    comandoDigitado(texto: string, canal: any): string {
        if (!liberado) return texto;
        const msg = { content: texto };
        if (canal?.id) seguro("comando da resposta", trocarComando)(canal.id, msg);
        return msg.content;
    },

    flux: soComKey({
        MESSAGE_CREATE: seguro("MESSAGE_CREATE", ({ message, optimistic }: any) => {
            if (!optimistic && message) seguro("chave da sala", mandarChaveDaSala)(message);
            if (!optimistic && vigiando(message?.channel_id)) seguro("vigia da fila", conferirVigia)(message);
            if (optimistic || !message?.channel_id || ignorado((ChannelStore.getChannel(message.channel_id) as any)?.guild_id)) return;
            // mensagem nova no canal de renovação / pague aqui (de outra pessoa): sirene
            const canalMsg: any = ChannelStore.getChannel(message.channel_id);
            if (canalMsg?.guild_id && message.author?.id !== minhaConta() && ehPagueAqui(canalMsg)) alertaPagueAqui(canalMsg);
            seguro("análise", processarAnalise)(message);
            seguro("fila", processarFila)(message);
            seguro("ticket", processarTicket)(message);
            seguro("conversa", guardarMensagem)(message);
            seguro("pague aqui", () => {
                const c: any = ChannelStore.getChannel(message.channel_id);
                if (ehPagueAqui(c) && meMarcou(message, c?.guild_id) && SelectedChannelStore.getChannelId() !== c.id) alertaPagueAqui(c);
            })();
        }),
        THREAD_CREATE: seguro("THREAD_CREATE", ({ channel, isNewlyCreated }: any) => {
            if (!carregado || !channel?.id) return;
            // tópico apareceu para você (criado agora ou te colocaram nele): partida nova
            if (isNewlyCreated || filas[channel.id]) entrouNoTopico(channel.id);
            abriuFila(ChannelStore.getChannel(channel.id) ?? channel);
        }),
        CHANNEL_CREATE: seguro("CHANNEL_CREATE", ({ channel }: any) => {
            if (carregado && channel?.id) abriuFila(ChannelStore.getChannel(channel.id) ?? channel);
            if (channel?.guild_id && ehPagueAqui(channel)) setTimeout(() => alertaPagueAqui(ChannelStore.getChannel(channel.id) ?? channel), 500);
        }),
        // permissão do canal mudou ou ganhou cargo: confere logo se um canal de renovação abriu
        GUILD_MEMBER_UPDATE: seguro("GUILD_MEMBER_UPDATE", ({ user }: any) => { if (pagueConferido && user?.id === minhaConta()) setTimeout(seguro("pague aqui aberto", conferirPagueAqui), 800); }),
        MESSAGE_UPDATE: seguro("MESSAGE_UPDATE", ({ message }: any) => {
            if (vigiando(message?.channel_id)) seguro("vigia da fila", conferirVigia)(temCaixa(message) ? message : MessageStore.getMessage(message.channel_id, message.id));
            if (!message?.channel_id || (!message.embeds?.length && !message.components?.length) || ignorado((ChannelStore.getChannel(message.channel_id) as any)?.guild_id)) return;
            seguro("análise", processarAnalise)(message);
            // bot que edita a embed de pagamento (1/2 -> 2/2)
            if (message.author?.bot) seguro("fila", processarFila)(message);
            seguro("conversa", guardarMensagem)(message);
        }),
        MESSAGE_REACTION_ADD: seguro("MESSAGE_REACTION_ADD", ({ channelId, messageId, userId, emoji }: any) => {
            if (userId === minhaConta() || !CHECK_RE.test(emoji?.name ?? "")) return;
            const u: any = UserStore.getUser(userId);
            if (u && !u.bot) return; // jogador reagindo não confirma nada
            const m: any = MessageStore.getMessage(channelId, messageId);
            if (m) anotarPago(m);
            const dito = ditos.get(messageId);
            if (dito) confirmarPago(channelId, dito);
        }),
        LOAD_MESSAGES_SUCCESS: seguro("LOAD_MESSAGES_SUCCESS", ({ channelId, messages }: any) => {
            if (!carregado || !channelId || !messages?.length) return;
            recuperarVitoria(channelId, messages);
            // ✔ que o bot deu antes de você abrir a fila
            const desde = filas[channelId]?.ini ?? 0, doBot = messages.filter((m: any) => m.author?.bot && new Date(m.timestamp).getTime() >= desde - 60_000).map(textoDoBot);
            if (doBot.some((t: string) => COBRANCA_RE.test(t)) && !doBot.some((t: string) => SALA_RE.test(t))) abriuFila(ChannelStore.getChannel(channelId), true);
            for (const m of messages) if (dissePago(m) && new Date(m.timestamp).getTime() >= (filas[channelId]?.ini ?? Date.now() - 12 * 3_600_000)
                && (m.reactions ?? []).some((x: any) => CHECK_RE.test(x.emoji?.name ?? ""))) confirmarPago(channelId, quemPagou(m));
        }),
        CHANNEL_SELECT: seguro("CHANNEL_SELECT", ({ channelId }: any) => {
            if (channelId) tirarTicket(channelId);
        }),
        CHANNEL_DELETE: seguro("CHANNEL_DELETE", ({ channel }: any) => fecharCanal(channel?.id, "apagado")),
        // bot renomeou o canal (partida nova no mesmo canal)
        CHANNEL_UPDATES: seguro("CHANNEL_UPDATES", ({ channels }: any) => {
            for (const c of channels ?? []) if (c?.id && c.name) canalRenomeado(c.id, c.name);
            if (pagueConferido) setTimeout(seguro("pague aqui aberto", conferirPagueAqui), 800);
        }),
        CHANNEL_UPDATE: seguro("CHANNEL_UPDATE", ({ channel }: any) => {
            if (channel?.id && channel.name) canalRenomeado(channel.id, channel.name);
            if (pagueConferido) setTimeout(seguro("pague aqui aberto", conferirPagueAqui), 800);
        }),
        THREAD_DELETE: seguro("THREAD_DELETE", ({ channel }: any) => fecharCanal(channel?.id, "tópico apagado")),
        THREAD_UPDATE: seguro("THREAD_UPDATE", ({ channel }: any) => {
            const meta = channel?.threadMetadata ?? channel?.thread_metadata;
            if (meta?.archived || meta?.locked) fecharCanal(channel?.id, "tópico fechado");
            else if (carregado && channel?.id && channel.name) canalRenomeado(channel.id, channel.name);
        }),
        THREAD_MEMBERS_UPDATE: seguro("THREAD_MEMBERS_UPDATE", (ev: any) => {
            const eu = UserStore.getCurrentUser()?.id;
            const tirados: string[] = ev?.removedMemberIds ?? ev?.removed_member_ids ?? [];
            if (eu && tirados.includes(eu)) fecharCanal(ev.id, "você saiu do tópico");
            // te colocaram no tópico: é uma partida nova (o tópico privado é reaproveitado)
            const postos: any[] = ev?.addedMembers ?? ev?.added_members ?? [];
            if (eu && postos.some(x => (x?.userId ?? x?.user_id ?? x?.id) === eu)) entrouNoTopico(ev.id);
            // colocaram outros jogadores num tópico cuja partida já acabou: é a próxima partida
            else if (ev?.id && postos.some(x => { const id = x?.userId ?? x?.user_id ?? x?.id; return id && id !== eu && !(UserStore.getUser(id) as any)?.bot; })) {
                const acabou = terminouEm(ev.id);
                if (acabou && Date.now() - acabou > 2 * 60_000) partidaNova(ev.id, "entraram jogadores novos depois que a partida acabou");
            }
        }),
        CONNECTION_OPEN: seguro("CONNECTION_OPEN", () => { conferirConta().catch(e => log("erro ao trocar de conta", e)); setTimeout(verificarCanais, 5000); })
    })
});
