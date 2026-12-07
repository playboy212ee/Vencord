/*
 * PainelMediador — janelas da carteira (saldo, depósito, Pix, reembolso, comprovante).
 * Sem nada do Vencord, para dar para testar sozinha no navegador. Todo texto que vem de fora entra por textContent.
 */

// @ts-ignore
import { desenharComprovante } from "./comprovante.js";
// @ts-ignore
import logo from "./logo.js";
// @ts-ignore
import qrcode from "./qrcode.js";

export class ErroApi extends Error {
    constructor(public code: string, message: string) { super(message); }
}

export interface Ambiente {
    api(metodo: "GET" | "POST", caminho: string, corpo?: any): Promise<any>; // lança ErroApi
    ligada(): Promise<boolean>;
    pedirCodigo(): Promise<{ codigo: string; }>;
    conferirCodigo(): Promise<string>;
    sair(): Promise<void>;
    abrirServidor(): void;                                  // fecha as janelas e vai para o canal de conectar
    mandarComprovante?(arquivo: File, canal: string | null): void;
    aoEnviar?(fila: Fila, valorCents: number): void;        // confirmou: a janela fecha e o canal mostra PAGANDO
    aoFalhar?(fila: Fila, motivo: string): void;                            // não foi enviado: o canal volta ao normal
    aoAceitar?(p: Pagamento): void;                         // Pix aceito pela carteira (pode ainda estar saindo)
    reembolsando?(fila: Fila, enviando: boolean): void;     // pedido de reembolso começou / teve resposta
    valorFila?(fila: Fila): number;                         // centavos; 0 = não sabe
    log(msg: string, e?: unknown): void;
}

export interface Pagamento {
    repetido?: boolean; // pedido igual a um que já existia
    id: string; tipo: string; fila_canal: string | null; fila_nome: string | null; jogador_nome: string;
    chave: string; chave_tipo: string; valor_cents: number; taxa_cents: number; status: string; motivo: string | null;
    e2e: string | null; comprovante: any; repetido_por: string | null; criado: string; finalizado: string | null; batch_id: string | null;
}

export interface Fila { canal: string; nome: string; }
export interface Destino { jogadorId?: string; jogadorNome: string; chave: string; chaveTipo?: string; valorCents: number; }

export const FINAIS = ["PAGO", "FALHOU", "CANCELADO", "DEVOLVIDO"];
const STATUS: Record<string, string> = {
    ENVIANDO: "Enviando", PENDENTE: "Saindo", PROCESSANDO: "Saindo", ENVIADO: "Saindo", REVISAR: "Em revisão",
    PAGO: "Pago", FALHOU: "Não saiu", CANCELADO: "Cancelado", DEVOLVIDO: "Devolvido"
};
const MOTIVOS: Record<string, string> = {
    PIX_KEY_NOT_FOUND: "chave Pix não existe", INVALID_PIX_KEY: "chave Pix inválida", PIX_RESULT_PENDING: "o banco ainda está confirmando",
    INSUFFICIENT_AVAILABLE_BALANCE: "falta saldo na conta que paga; avise o administrador", RECIPIENT_DOCUMENT_REQUIRED: "o banco pediu o CPF do dono da chave",
    SCOPE_REQUIRED: "a conta que paga está sem permissão; avise o administrador"
};

/** por que o Pix não saiu, em português. Código novo do banco aparece junto, para dar para perguntar */
export function motivoDoPix(codigo?: string | null): string {
    if (!codigo) return "o banco recusou e não disse o motivo";
    const achado = MOTIVOS[codigo] ?? ([
        [/key|chave/i, "problema na chave Pix"], [/balance|funds/i, "falta saldo na conta que paga; avise o administrador"], [/limit/i, "passou do limite do banco"],
        [/document|cpf|tax_?id/i, "CPF ou CNPJ não confere"], [/timeout|unavailable|offline/i, "o banco está fora do ar"], [/account/i, "problema na conta de quem recebe"]
    ] as const).find(([re]) => re.test(codigo))?.[1];
    return achado ? MOTIVOS[codigo] ? achado : `${achado} (${codigo})` : `o banco recusou (${codigo})`;
}

export const dinheiro = (c: number) => `${c < 0 ? "−" : ""}R$ ${(Math.abs(c) / 100).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
const quando = (t: string) => new Date(t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
function faz(t: string) {
    const min = Math.max(0, Math.floor((Date.now() - new Date(t).getTime()) / 60_000));
    return min < 60 ? `${min} min` : min < 2880 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} dias`;
}
export function lerCentavos(s: string): number {
    let t = s.replace(/[^\d,.]/g, "");
    if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
    const v = Math.round(parseFloat(t) * 100);
    return Number.isFinite(v) && v > 0 ? v : 0;
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", ...filhos: (Node | string | null | undefined | false)[]) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.append(...filhos.filter((f): f is Node | string => !!f));
    return e;
}
function botao(txt: string, cls: string, fn: (b: HTMLButtonElement) => unknown) {
    const b = el("button", `pmc-bt ${cls}`, txt);
    b.type = "button";
    b.onclick = () => fn(b);
    return b;
}
/** roda uma ação com o botão travado (clique duplo não manda duas vezes) */
async function ocupado(b: HTMLButtonElement, txt: string, fn: () => Promise<void>) {
    const antes = b.textContent;
    b.disabled = true;
    b.textContent = txt;
    try { await fn(); } finally { b.disabled = false; b.textContent = antes; }
}
const msgErro = (e: any) => e instanceof ErroApi ? e.message : "Algo deu errado. Tente de novo.";

function janela(cls: string) {
    const fundo = el("div", "pmc-fundo");
    fundo.tabIndex = -1;
    const card = el("div", `pmc-card ${cls}`);
    card.setAttribute("role", "dialog");
    fundo.append(card);
    const fechar = () => fundo.remove();
    fundo.onmousedown = ev => { if (ev.target === fundo) fechar(); };
    fundo.onkeydown = ev => { ev.stopPropagation(); if (ev.key === "Escape") fechar(); };
    document.body.append(fundo);
    fundo.focus();
    return { card, fechar, aberta: () => fundo.isConnected };
}
function cabecalho(titulo: string, sub: string, fechar: () => void) {
    const x = botao("✕", "pmc-x", fechar);
    x.setAttribute("aria-label", "Fechar");
    return el("div", "pmc-topo", el("div", "", el("div", "pmc-tit", titulo), sub && el("div", "pmc-sub", sub)), x);
}

/* ================= nova sala: valor e chave de cada org ================= */
export interface CobrancaSala { chave: string; nome: string; cents: number; }

/** lerChave devolve a chave no formato do Pix, ou undefined se não for chave */
export function configurarSala(org: string, atual: CobrancaSala | undefined, lerChave: (t: string) => string | undefined, salvar: (c: CobrancaSala) => void) {
    const j = janela("pmc-pequena"), erro = el("div", "pmc-erro");
    const campo = (rotulo: string, exemplo: string, valor: string) => {
        const i = el("input", "pmc-in");
        i.placeholder = exemplo; i.value = valor;
        return { i, linha: el("label", "pmc-sala", el("span", "pmc-sub", rotulo), i) };
    };
    const valor = campo("Valor para recriar a sala", "0,50", atual ? (atual.cents / 100).toFixed(2).replace(".", ",") : "");
    const chave = campo("Sua chave Pix", "CPF, celular, e-mail ou aleatória", atual?.chave ?? "");
    const nome = campo("Nome de quem recebe (opcional)", "Como aparece no banco", atual?.nome ?? "");
    const ok = () => {
        const cents = lerCentavos(valor.i.value), k = lerChave(chave.i.value.trim()), quem = nome.i.value.trim();
        erro.textContent = !cents ? "Coloque o valor." : !k ? "Essa chave Pix não é válida." : "";
        if (erro.textContent) return;
        j.fechar();
        salvar({ chave: k!, nome: quem.slice(0, 60), cents });
    };
    for (const x of [valor, chave, nome]) x.i.onkeydown = ev => { ev.stopPropagation(); if (ev.key === "Enter") ok(); if (ev.key === "Escape") j.fechar(); };
    j.card.append(cabecalho("Cobrar nova sala", org, j.fechar), valor.linha, chave.linha, nome.linha, erro,
        el("div", "pmc-linha", botao("Cancelar", "pmc-sec", j.fechar), botao("Salvar", "pmc-pri", ok)));
    valor.i.focus();
}

/* ================= comando de vitória de uma org ================= */
/** salvar("") = volta a usar o padrão */
export function configurarVitoria(org: string, atual: string, padrao: string, salvar: (cmd: string) => void) {
    const j = janela("pmc-pequena");
    const i = el("input", "pmc-in");
    i.placeholder = padrao; i.value = atual === padrao ? "" : atual;
    const ok = () => { j.fechar(); salvar(i.value.trim()); };
    i.onkeydown = ev => { ev.stopPropagation(); if (ev.key === "Enter") ok(); if (ev.key === "Escape") j.fechar(); };
    j.card.append(cabecalho("Comando de vitória", org, j.fechar),
        el("label", "pmc-sala", el("span", "pmc-sub", `Comando nesta org (vazio = ${padrao}, o padrão)`), i),
        el("div", "pmc-linha", botao("Usar o padrão", "pmc-sec", () => { j.fechar(); salvar(""); }), botao("Salvar", "pmc-pri", ok)));
    i.focus();
}

/* ================= comprovante em imagem ================= */
export async function gerarComprovante(p: Pagamento): Promise<File> {
    const cv: HTMLCanvasElement = await desenharComprovante(p, logo);
    const blob = await new Promise<Blob>((ok, falha) => cv.toBlob(b => b ? ok(b) : falha(new Error("imagem")), "image/png"));
    return new File([blob], `comprovante-${p.id.slice(0, 8)}.png`, { type: "image/png" });
}

function botoesComprovante(amb: Ambiente, p: Pagamento) {
    const linha = el("div", "pmc-linha");
    linha.append(botao("Copiar comprovante", "pmc-sec", b => ocupado(b, "Gerando…", async () => {
        try {
            const arq = await gerarComprovante(p);
            await navigator.clipboard.write([new ClipboardItem({ "image/png": arq })]);
            setTimeout(() => { b.textContent = "Copiado ✓"; setTimeout(() => { b.textContent = "Copiar comprovante"; }, 1500); });
        } catch (e) { amb.log("erro ao copiar comprovante", e); setTimeout(() => { b.textContent = "Não deu para copiar"; }); }
    })));
    if (amb.mandarComprovante) linha.append(botao("Anexar no chat", "pmc-sec", b => ocupado(b, "Gerando…", async () => {
        try { amb.mandarComprovante!(await gerarComprovante(p), p.fila_canal); } catch (e) { amb.log("erro no comprovante", e); setTimeout(() => { b.textContent = "Não deu para anexar"; }); }
    })));
    return linha;
}

/* ================= conectar ================= */
let espera = 0; // só o último código pedido continua sendo acompanhado

/** "pronto" = a janela ainda está aberta; "reabrir" = fechou para ir digitar o código no Discord */
function telaConectar(amb: Ambiente, aberta: () => boolean, pronto: () => void, reabrir: () => void) {
    const corpo = el("div", "pmc-conectar");
    const erro = el("div", "pmc-erro");
    const bt = botao("Conectar minha carteira", "pmc-pri", b => ocupado(b, "Gerando código…", async () => {
        erro.textContent = "";
        try {
            const { codigo } = await amb.pedirCodigo();
            const cod = `${codigo.slice(0, 3)}-${codigo.slice(3)}`;
            corpo.replaceChildren(
                el("p", "", "Seu código:"),
                el("div", "pmc-codigo", cod),
                el("p", "", "Vá no canal, toque em Conectar plugin e cole o código. A carteira abre aqui sozinha."),
                el("div", "pmc-linha", botao("Copiar e ir para o canal", "pmc-pri", () => { navigator.clipboard.writeText(cod); amb.abrirServidor(); }))
            );
            acompanhar(++espera);
        } catch (e) { erro.textContent = msgErro(e); }
    }));
    const acompanhar = async (minha: number) => {
        while (minha === espera) {
            await new Promise(r => setTimeout(r, 2500));
            const s = await amb.conferirCodigo().catch(() => "aguardando");
            if (minha !== espera) return;
            if (s === "ligado") { espera++; return aberta() ? pronto() : reabrir(); }
            if (s !== "aguardando") { if (aberta()) corpo.replaceChildren(el("p", "", "O código venceu."), bt); return; }
        }
    };
    corpo.append(el("p", "", "A carteira é ligada à sua conta do Discord: o mesmo saldo em qualquer computador."), bt, erro);
    return corpo;
}

/* ================= pagar ================= */
const naoSaiu = (p: Pagamento) => p.status === "FALHOU" || p.status === "CANCELADO";

/** manda o Pix e avisa o painel. Devolve o que precisa ser mostrado; vazio = deu certo, ou o painel acompanha sozinho */
async function enviarPix(amb: Ambiente, tipo: "PAGAR" | "REEMBOLSO", fila: Fila | null, itens: Destino[], forcar: boolean): Promise<{ ps?: Pagamento[]; aviso?: string; erro?: ErroApi; }> {
    const naFila = tipo === "PAGAR" ? fila : null;
    if (naFila) amb.aoEnviar?.(naFila, itens[0].valorCents);
    else if (fila) amb.reembolsando?.(fila, true);
    try {
        const r: Pagamento[] = await amb.api("POST", tipo === "PAGAR" ? "/api/pix" : "/api/reembolso",
            tipo === "PAGAR" ? { fila, item: itens[0], forcar } : { fila, itens, forcar });
        if (r.every(naoSaiu) && naFila) amb.aoFalhar?.(naFila, motivoDoPix(r[0]?.motivo));
        r.filter(p => !naoSaiu(p)).forEach(p => amb.aoAceitar?.(p));
        const antigo = r.some(p => p.repetido);
        return antigo || r.some(naoSaiu) ? { ps: r, aviso: antigo ? `Este Pix já tinha sido pedido em ${quando(r[0].criado)}. Não foi enviado de novo.` : "" } : {};
    } catch (e) {
        if (!(e instanceof ErroApi)) amb.log("erro ao pagar", e);
        // sem resposta: o Pix pode ter saído. O canal continua em PAGANDO até o painel confirmar com o servidor
        if (naFila && (!(e instanceof ErroApi) || e.code === "SEM_RESPOSTA")) return {};
        // recusado pelo servidor (inclusive "já paga"): nada saiu, a fila volta ao normal (você decide se paga mesmo assim)
        if (naFila) amb.aoFalhar?.(naFila, msgErro(e));
        return { erro: e instanceof ErroApi ? e : new ErroApi("ERRO", msgErro(e)) };
    } finally { if (!naFila && fila) amb.reembolsando?.(fila, false); }
}
/** mais que o dobro da fila e pelo menos R$ 5 a mais (revanche paga até o dobro) */
const valorEstranho = (amb: Ambiente, fila: Fila | null, cents: number) => {
    const v = fila ? amb.valorFila?.(fila) ?? 0 : 0;
    return v > 0 && cents > v * 2 && cents - v >= 500 ? v : 0;
};
const podeForcar = (e?: ErroApi) => e?.code === "FILA_JA_PAGA" || e?.code === "REPETIDO";

/** confirmação do Pix; "itens" com mais de um = reembolso da fila. Depois de confirmar, a janela fecha e quem acompanha é o painel */
export async function confirmarPix(amb: Ambiente, tipo: "PAGAR" | "REEMBOLSO", fila: Fila | null, itens: Destino[], falha?: ErroApi) {
    const j = janela("pmc-pequena");
    const corpo = el("div");
    j.card.append(cabecalho(tipo === "PAGAR" ? "Pagar com a carteira" : "Reembolsar a fila", fila?.nome ?? "", j.fechar), corpo);

    const mostrar = async () => {
        corpo.replaceChildren(el("div", "pmc-sub", "Carregando o saldo…"));
        if (!await amb.ligada()) { corpo.replaceChildren(telaConectar(amb, j.aberta, mostrar, () => confirmarPix(amb, tipo, fila, itens, falha))); return; }
        let me: any;
        try { me = await amb.api("GET", "/api/me"); } catch (e) {
            corpo.replaceChildren(el("div", "pmc-erro", msgErro(e)), botao("Tentar de novo", "pmc-sec", mostrar));
            return;
        }
        const envio = taxaDoEnvio(me, itens.map(i => i.valorCents)), total = envio.total;
        const falta = total - me.saldoCents;
        const erro = el("div", "pmc-erro"), estranho = tipo === "PAGAR" ? valorEstranho(amb, fila, itens[0].valorCents) : 0;
        const enviar = async (forcar: boolean) => {
            j.fechar();
            const r = await enviarPix(amb, tipo, fila, itens, forcar);
            if (r.erro) confirmarPix(amb, tipo, fila, itens, r.erro);
            else if (r.ps) mostrarPix(amb, r.ps, r.aviso);
        };
        if (falha) {
            // sem resposta: não dá para saber se chegou; repetir é seguro (o servidor reconhece o mesmo pedido)
            erro.append(falha.code === "SEM_RESPOSTA"
                ? "Sem resposta do servidor. Toque em Confirmar de novo: se o Pix já tiver saído, ele não sai duas vezes."
                : falha.message);
            if (podeForcar(falha)) erro.append(botao("Pagar mesmo assim", "pmc-perigo", () => enviar(true)));
        }
        corpo.replaceChildren(
            ...itens.map(i => el("div", "pmc-destino", el("div", "", el("b", "", i.jogadorNome), el("div", "pmc-sub", `${i.chaveTipo ?? "chave"} ${i.chave}`)), el("b", "pmc-num", dinheiro(i.valorCents)))),
            el("dl", "pmc-conta",
                el("dt", "", "Taxa"), el("dd", "", dinheiro(envio.taxa) + (envio.nova ? " · Pix pequenos" : "")),
                el("dt", "", "Sai da carteira"), el("dd", "", dinheiro(total)),
                el("dt", "", "Saldo depois"), el("dd", falta > 0 ? "pmc-ruim" : "", dinheiro(me.saldoCents - total))),
            estranho ? el("div", "pmc-estranho", el("b", "", "⚠ Valor bem maior que a fila"), el("div", "", `A fila é de ${dinheiro(estranho)} e você vai enviar ${dinheiro(itens[0].valorCents)}.`)) : "",
            erro,
            falta > 0
                ? el("div", "pmc-linha", el("div", "pmc-erro", `Faltam ${dinheiro(falta)}.`), botao("Depositar", "pmc-pri", () => { j.fechar(); abrirCarteira(amb); }))
                : el("div", "pmc-linha", botao(estranho ? "Corrigir valor" : "Cancelar", estranho ? "pmc-pri" : "pmc-sec", j.fechar), botao(estranho ? "Enviar mesmo assim" : "Confirmar Pix", estranho ? "pmc-perigo" : "pmc-pri", () => enviar(false)))
        );
    };

    await mostrar();
}

/* ================= escolher filas e pagar todas juntas ================= */
export interface FilaParaPagar {
    fila: Fila; valorCents: number;
    opcoes: (Omit<Destino, "valorCents"> & { ganhou: boolean; })[]; // quem mandou a chave nessa fila
    escolhido: number;                                             // -1 = não dá para saber quem ganhou
    avisos: string[];
}

export async function pagarFilas(amb: Ambiente, lista: FilaParaPagar[]) {
    const j = janela("pmc-media");
    const corpo = el("div", "pmc-corpo"), pe = el("div");
    j.card.append(cabecalho("Pagar filas", "Marque as que você quer pagar agora", j.fechar), corpo, pe);

    const mostrar = async () => {
        pe.replaceChildren();
        if (!lista.length) { corpo.replaceChildren(el("div", "pmc-sub", "Nenhuma fila para pagar agora.")); return; }
        corpo.replaceChildren(el("div", "pmc-sub", "Carregando o saldo…"));
        let me: any;
        try {
            if (!await amb.ligada()) { corpo.replaceChildren(telaConectar(amb, j.aberta, mostrar, () => pagarFilas(amb, lista))); return; }
            me = await amb.api("GET", "/api/me");
        } catch (e) { corpo.replaceChildren(el("div", "pmc-erro", msgErro(e)), botao("Tentar de novo", "pmc-sec", mostrar)); return; }

        const linhas = lista.map(x => {
            const marca = el("input", "pmc-marca");
            marca.type = "checkbox";
            marca.setAttribute("aria-label", `Pagar ${x.fila.nome}`);
            const valor = el("input", "pmc-in pmc-valor");
            valor.value = x.valorCents ? (x.valorCents / 100).toFixed(2).replace(".", ",") : "";
            valor.placeholder = "Valor";
            valor.setAttribute("aria-label", `Valor de ${x.fila.nome}`);
            const quem = el("select", "pmc-in");
            quem.setAttribute("aria-label", `Quem recebe em ${x.fila.nome}`);
            if (x.escolhido < 0) quem.append(new Option("Escolha quem ganhou", "-1"));
            x.opcoes.forEach((o, i) => quem.append(new Option(`${o.jogadorNome}${o.ganhou ? " (ganhou)" : ""}`, String(i))));
            quem.value = String(x.escolhido);
            const chave = el("div", "pmc-sub"), alerta = el("div", "pmc-erro pmc-alerta");
            const destino = () => x.opcoes[Number(quem.value)];
            const estranha = () => valorEstranho(amb, x.fila, lerCentavos(valor.value));
            const pronto = () => !!destino() && lerCentavos(valor.value) > 0;
            const conferir = () => {
                const d = destino();
                chave.textContent = d ? `${d.chaveTipo ?? "chave"} ${d.chave}` : x.opcoes.length ? "" : "Ninguém mandou a chave Pix nessa fila";
                alerta.textContent = [...estranha() ? ["Valor bem maior que a fila"] : [], ...d && !d.ganhou && x.opcoes.some(o => o.ganhou) ? ["Essa chave não é de quem ganhou"] : [], ...x.avisos].join(" · ");
                marca.disabled = !pronto();
                if (marca.disabled) marca.checked = false;
                somar();
            };
            marca.onchange = () => somar();
            valor.oninput = quem.onchange = conferir;
            const umSo = x.opcoes.length === 1 && x.escolhido === 0;
            const linha = el("div", "pmc-fila", marca,
                el("div", "pmc-fila-quem", el("label", "pmc-fila-nome", x.fila.nome), umSo ? el("div", "", x.opcoes[0].jogadorNome) : x.opcoes.length ? quem : null, chave, alerta), valor);
            linha.querySelector("label")!.onclick = () => { if (!marca.disabled) { marca.checked = !marca.checked; somar(); } };
            return { x, marca, valor, destino, pronto, conferir, alerta, linha, estranha };
        });

        const resumo = el("div", "pmc-sub");
        const confirmar = botao("", "pmc-pri", b => {
            // valor bem maior que a fila: pede mais um toque
            const ruim = linhas.find(l => l.marca.checked && l.estranha());
            if (ruim && b.dataset.ok !== "1") { b.dataset.ok = "1"; b.textContent = `${dinheiro(lerCentavos(ruim.valor.value))} na fila de ${dinheiro(ruim.estranha())}? Toque de novo`; return; }
            const escolhidas = linhas.filter(l => l.marca.checked && l.pronto()).map(l => {
                const { ganhou, ...d } = l.destino();
                return { fila: l.x.fila, item: { ...d, valorCents: lerCentavos(l.valor.value) } };
            });
            j.fechar();
            enviarVarios(amb, escolhidas);
        });
        const depositar = botao("Depositar", "pmc-sec", () => { j.fechar(); abrirCarteira(amb); });
        const prontas = () => linhas.filter(l => !l.marca.disabled && !l.alerta.textContent);
        const todas = botao("Marcar as sem aviso", "pmc-sec", () => { prontas().forEach(l => { l.marca.checked = true; }); somar(); });
        function somar() {
            const m = linhas.filter(l => l.marca.checked);
            const saldos = me.contaNova ? [me.contaNova.saldoCents, me.contaNova.saldoPrincipalCents] : undefined;
            const total = m.reduce((t, l) => t + taxaDoEnvio(me, [lerCentavos(l.valor.value)], saldos).total, 0);
            const depois = me.saldoCents - total;
            resumo.textContent = !m.length ? `Saldo: ${dinheiro(me.saldoCents)}`
                : depois < 0 ? `Sai ${dinheiro(total)} com as taxas. Faltam ${dinheiro(-depois)}.` : `Sai ${dinheiro(total)} com as taxas. Sobra ${dinheiro(depois)}.`;
            resumo.classList.toggle("pmc-ruim", depois < 0);
            delete confirmar.dataset.ok;
            confirmar.textContent = m.length ? `Confirmar ${m.length} Pix` : "Marque uma fila";
            confirmar.disabled = !m.length || depois < 0;
            depositar.style.display = depois < 0 ? "" : "none";
        }
        linhas.forEach(l => l.conferir());
        todas.style.display = prontas().length > 1 ? "" : "none";
        corpo.replaceChildren(...linhas.map(l => l.linha));
        pe.replaceChildren(resumo, el("div", "pmc-linha", todas, depositar, confirmar));
    };
    await mostrar();
}

/** um Pix por fila, cada um com as próprias proteções; no fim mostra só as que precisam de você */
async function enviarVarios(amb: Ambiente, lista: { fila: Fila; item: Destino; }[]) {
    const pendentes = [...lista];
    const ruins: { fila: Fila; item: Destino; texto: string; forcar: boolean; }[] = [];
    const trabalhar = async () => {
        for (let x = pendentes.shift(); x; x = pendentes.shift()) {
            const r = await enviarPix(amb, "PAGAR", x.fila, [x.item], false);
            if (r.erro) ruins.push({ ...x, texto: r.erro.message, forcar: podeForcar(r.erro) });
            else if (r.ps) ruins.push({ ...x, texto: r.aviso || `Não saiu: ${motivoDoPix(r.ps[0].motivo)}`, forcar: false });
        }
    };
    await Promise.all([trabalhar(), trabalhar(), trabalhar()]);
    if (!ruins.length) return;
    const j = janela("pmc-pequena");
    const bons = lista.length - ruins.length;
    j.card.append(cabecalho(ruins.length === 1 ? "1 fila não foi paga" : `${ruins.length} filas não foram pagas`, bons ? `${bons === 1 ? "A outra está" : `As outras ${bons} estão`} sendo ${bons === 1 ? "paga" : "pagas"}` : "", j.fechar),
        ...ruins.map(x => {
            const linha = el("div", "pmc-fila-ruim", el("b", "", `${x.fila.nome} · ${dinheiro(x.item.valorCents)}`), el("div", "pmc-sub", x.item.jogadorNome), el("div", "pmc-erro", x.texto));
            if (x.forcar) linha.append(botao("Pagar mesmo assim", "pmc-perigo", async b => {
                b.disabled = true; b.textContent = "Enviando…";
                const r = await enviarPix(amb, "PAGAR", x.fila, [x.item], true);
                b.textContent = r.erro ? r.erro.message : r.ps ? r.aviso || "Não saiu" : "Enviado";
            }));
            return linha;
        }), el("div", "pmc-linha", botao("Fechar", "pmc-sec", j.fechar)));
}

/** janela com o resultado: motivo da falha ou comprovante */
function mostrarPix(amb: Ambiente, ps: Pagamento[], aviso = "") {
    const j = janela("pmc-pequena");
    j.card.append(cabecalho("Pix da carteira", ps[0]?.fila_nome ?? "", j.fechar));
    if (aviso) j.card.append(el("div", "pmc-aviso", aviso));
    j.card.append(...ps.map(p => linhaPix(amb, p, true)), el("div", "pmc-linha", botao("Fechar", "pmc-sec", j.fechar)));
}
export async function verPix(amb: Ambiente, id: string) {
    mostrarPix(amb, [await amb.api("GET", `/api/pagamentos/${id}`)]);
}

function linhaPix(amb: Ambiente, p: Pagamento, aberto = false, recarregar?: () => void) {
    const andamento = !FINAIS.includes(p.status);
    const d = el("details", "pmc-pix");
    d.open = aberto;
    const resumo = el("summary", "",
        el("div", "pmc-pix-quem", el("b", "", p.jogador_nome), el("div", "pmc-sub", [p.tipo === "REEMBOLSO" && "reembolso", (p as any).mediador && meuNome && (p as any).mediador !== meuNome && `por ${(p as any).mediador}`, p.fila_nome, andamento ? `há ${faz(p.criado)}` : quando(p.criado)].filter(Boolean).join(" · "))),
        el("b", "pmc-num", dinheiro(p.valor_cents)),
        el("span", `pmc-st pmc-st-${andamento ? "and" : p.status.toLowerCase()}`, STATUS[p.status] ?? p.status));
    const dentro = el("div", "pmc-pix-mais", el("div", "pmc-sub", `${p.chave_tipo} ${p.chave}`),
        p.motivo && el("div", "pmc-sub", `Motivo: ${motivoDoPix(p.motivo)}`), p.e2e && el("div", "pmc-sub", `Código do Pix: ${p.e2e}`));
    if (p.status === "FALHOU" || p.status === "CANCELADO") dentro.append(el("div", "pmc-sub", "O valor e a taxa voltaram para a carteira."));
    if (p.status === "PAGO") {
        const img = el("img", "pmc-compr");
        img.alt = "Comprovante do Pix";
        dentro.append(img, botoesComprovante(amb, p));
        // só desenha quando a pessoa abre esse Pix
        const mostrar = () => {
            if (!d.open || img.src) return;
            desenharComprovante(p, logo).then((cv: HTMLCanvasElement) => { img.src = cv.toDataURL("image/png"); })
                .catch((e: unknown) => { amb.log("erro ao mostrar comprovante", e); img.replaceWith(el("div", "pmc-erro", "Não deu para mostrar o comprovante.")); });
        };
        d.ontoggle = mostrar;
        mostrar();
    }
    const erro = el("div", "pmc-erro");
    if (recarregar && (p.status === "FALHOU" || p.status === "CANCELADO") && !p.repetido_por)
        dentro.append(botao("Tentar de novo", "pmc-sec", b => {
            // segundo toque confirma: é dinheiro saindo
            if (b.dataset.ok !== "1") { b.dataset.ok = "1"; b.textContent = `Enviar ${dinheiro(p.valor_cents)} de novo?`; return; }
            ocupado(b, "Enviando…", async () => {
                try { (await amb.api("POST", `/api/pagamentos/${p.id}/repetir`, {})).forEach((x: Pagamento) => amb.aoAceitar?.(x)); recarregar(); } catch (e) { erro.textContent = msgErro(e); }
            });
        }));
    d.append(resumo, dentro, erro);
    return d;
}

/* ================= carteira ================= */
type Aba = "inicio" | "enviar" | "pix" | "lotes" | "reembolso" | "junta" | "aparelhos";
/** carteira junta: o nome desta carteira (Pix feito pela outra mostra "por fulana") */
let meuNome = "";
/** quanto sai de taxa num envio (os itens de um envio saem pela mesma conta). saldos: [nova, principal], atualizados */
function taxaDoEnvio(me: any, valores: number[], saldos?: number[]) {
    const cn = me.contaNova;
    const tP = valores.reduce((t, v) => t + v + me.taxaPixCents, 0);
    if (!cn) return { taxa: me.taxaPixCents * valores.length, total: tP, nova: false };
    const s = saldos ?? [cn.saldoCents, cn.saldoPrincipalCents];
    const tN = valores.reduce((t, v) => t + v + cn.taxaPixCents, 0);
    const pequeno = valores.every(v => v * cn.taxaDepositoPct / 100 + cn.taxaPixCents < me.taxaPixCents);
    const nova = pequeno && s[0] >= tN || !(s[1] >= tP) && s[0] >= tN;
    if (nova) s[0] -= tN; else s[1] -= tP;
    return nova ? { taxa: cn.taxaPixCents * valores.length, total: tN, nova } : { taxa: me.taxaPixCents * valores.length, total: tP, nova };
}
const centavos = (c: number) => `${String(Math.round(c * 10) / 10).replace(".", ",")} ${c === 1 ? "centavo" : "centavos"}`;

const ABAS: [Aba, string][] = [["inicio", "Saldo"], ["enviar", "Enviar"], ["pix", "Pix"], ["lotes", "Lotes"], ["reembolso", "Reembolsar"], ["junta", "Junta"], ["aparelhos", "Aparelhos"]];

/** pede para juntar a carteira com essa pessoa do Discord (ela aceita na carteira dela) */
export async function pedirJunta(amb: Ambiente, discordId: string): Promise<string> {
    const r = await amb.api("POST", "/api/junta/pedir", { discordId });
    return r?.repetido ? `Você já pediu para ${r.com}. Falta ela aceitar na carteira dela.` : `Pedido enviado para ${r?.com}. Ela precisa aceitar na carteira dela (aba Junta).`;
}

export async function abrirCarteira(amb: Ambiente, op: { aba?: Aba; fila?: Fila | null; jogadores?: Partial<Destino>[]; valorCents?: number; } = {}) {
    ambAtual = amb;
    const j = janela("pmc-grande");
    const nav = el("div", "pmc-abas");
    const corpo = el("div", "pmc-corpo");
    j.card.append(cabecalho("Carteira do Mediador", "", j.fechar), nav, corpo);

    let vez = 0;
    const mostrar = async (aba: Aba) => {
        const minha = ++vez;
        const atual = () => minha === vez && j.aberta();
        nav.replaceChildren();
        corpo.replaceChildren(el("div", "pmc-sub", "Carregando…"));
        try {
            if (!await amb.ligada()) { corpo.replaceChildren(telaConectar(amb, atual, () => mostrar("inicio"), () => abrirCarteira(amb, op))); return; }
            nav.replaceChildren(...ABAS.map(([k, t]) => botao(t, k === aba ? "pmc-aba pmc-ativa" : "pmc-aba", () => mostrar(k))));
            const conteudo = await TELAS[aba](atual);
            if (atual()) corpo.replaceChildren(conteudo);
        } catch (e) {
            if (!atual()) return;
            if (!(e instanceof ErroApi)) amb.log("erro na carteira", e);
            corpo.replaceChildren(el("div", "pmc-erro", msgErro(e)), botao("Tentar de novo", "pmc-sec", () => mostrar(aba)));
        }
    };

    const TELAS: Record<Aba, (atual: () => boolean) => Promise<HTMLElement>> = {
        async inicio(atual) {
            const [me, ext] = await Promise.all([amb.api("GET", "/api/me"), amb.api("GET", "/api/extrato?limit=50")]);
            meuNome = me.nome ?? "";
            const jt = me.junta;
            const valor = el("input", "pmc-in");
            valor.placeholder = "Valor, ex: 50,00";
            valor.inputMode = "decimal";
            const area = el("div");
            // conta de Pix pequenos: escolhe para qual conta vai o depósito
            const cn = me.contaNova;
            const conta = el("select", "pmc-in");
            if (cn) for (const [k, t] of [["principal", `Normal (taxa ${dinheiro(me.taxaDepositoCents)})`], ["nova", `Pix pequenos (taxa ${String(cn.taxaDepositoPct).replace(".", ",")}%)`]]) {
                const o = el("option", "", t); o.value = k; conta.append(o);
            }
            const depositar = botao("Depositar", "pmc-pri", b => ocupado(b, "Gerando Pix…", async () => {
                const v = lerCentavos(valor.value);
                if (!v) { area.replaceChildren(el("div", "pmc-erro", "Digite o valor, ex: 50,00")); return; }
                try { deposito(await amb.api("POST", "/api/depositos", { valorCents: v, ...(cn ? { conta: conta.value } : {}) }), area, atual); } catch (e) { area.replaceChildren(el("div", "pmc-erro", msgErro(e))); }
            }));
            valor.onkeydown = ev => { if (ev.key === "Enter" && !depositar.disabled) depositar.click(); };
            return el("div", "",
                el("div", "pmc-saldo", dinheiro(me.saldoCents)),
                el("div", "pmc-sub", me.emAndamento.quantidade ? `${me.emAndamento.quantidade} Pix saindo · ${dinheiro(me.emAndamento.cents)} reservados` : "disponível"),
                jt && el("div", "pmc-sub", `Carteira junta com ${jt.com}: ${dinheiro(jt.minhaParteCents)} seu + ${dinheiro(jt.parteDelaCents)} dela`),
                (me.travado || me.motivoPausa) && el("div", "pmc-aviso", me.travado ? `Carteira travada: ${me.travado}` : `Pagamentos pausados: ${me.motivoPausa}`),
                cn && el("div", "pmc-sub", `${dinheiro(cn.saldoPrincipalCents)} na conta normal · ${dinheiro(cn.saldoCents)} na de Pix pequenos`),
                el("div", "pmc-linha pmc-dep", valor, cn ? conta : "", depositar),
                el("div", "pmc-sub", `Taxa: ${dinheiro(me.taxaDepositoCents)} por depósito e ${dinheiro(me.taxaPixCents)} por Pix enviado.`),
                cn && el("div", "pmc-sub", `Pix pequenos: ${String(cn.taxaDepositoPct).replace(".", ",")}% no depósito e ${dinheiro(cn.taxaPixCents)} por Pix. Pix abaixo de ${dinheiro(cn.pequenoAteCents)} saem por ela.`),
                me.taxas && el("div", "pmc-sub", `Você já pagou de taxa: ${dinheiro(me.taxas.diaCents)} hoje, ${dinheiro(me.taxas.mesCents)} no mês e ${dinheiro(me.taxas.totalCents)} no total.`),
                me.taxas?.mediaPorPixCents != null && el("div", "pmc-sub", `Média de ${centavos(me.taxas.mediaPorPixCents)} por Pix (${me.taxas.pixQuantidade} Pix).`),
                area,
                el("h3", "", "Extrato"),
                ext.length ? listaExtrato(ext, !!jt, atual) : el("div", "pmc-sub", "Nada por aqui ainda. Faça o primeiro depósito."));
        },
        async pix(atual) {
            const q = el("input", "pmc-in");
            q.placeholder = "Nome, chave, fila, valor ou código do Pix";
            const grupo = el("select", "pmc-in");
            for (const [v, t] of [["pendentes", "Saindo"], ["pagos", "Pagos"], ["falhos", "Não saíram"], ["devolvidos", "Devolvidos"], ["", "Todos"]]) grupo.append(new Option(t, v));
            const de = el("input", "pmc-in"), ate = el("input", "pmc-in");
            de.type = ate.type = "date";
            de.title = "De"; ate.title = "Até";
            const lista = el("div");
            if (!meuNome) amb.api("GET", "/api/me").then((me: any) => { meuNome = me?.nome ?? ""; }).catch(() => { });
            // todos os Pix ficam guardados para sempre: a lista vem de 100 em 100 ("Carregar mais")
            let vez = 0;
            const buscar = async (antes?: string) => {
                const minha = antes ? vez : ++vez;
                const p = new URLSearchParams({ limit: "100", grupo: grupo.value, q: q.value.trim(), de: de.value, ate: ate.value, antes: antes ?? "" });
                for (const [k, v] of [...p]) if (!v) p.delete(k);
                try {
                    const r: Pagamento[] = await amb.api("GET", `/api/pagamentos?${p}`);
                    if (!atual() || minha !== vez) return;
                    lista.querySelector(".pmc-mais")?.remove();
                    const linhas = r.map(x => linhaPix(amb, x, false, () => buscar()));
                    if (!antes) lista.replaceChildren(...(linhas.length ? linhas : [el("div", "pmc-sub", grupo.value === "pendentes" && !q.value ? "Nenhum Pix saindo agora." : "Nada encontrado.")]));
                    else lista.append(...linhas);
                    const ult = r.at(-1);
                    if (r.length === 100 && ult) lista.append(botao("Carregar mais Pix", "pmc-sec pmc-mais", b => ocupado(b, "Carregando…", () => buscar(`${ult.criado}|${ult.id}`))));
                    else if (antes || r.length > 20) lista.append(el("div", "pmc-sub pmc-mais", "Esses são todos."));
                } catch (e) { lista.replaceChildren(el("div", "pmc-erro", msgErro(e))); }
            };
            grupo.onchange = de.onchange = ate.onchange = () => buscar();
            q.onkeydown = ev => { if (ev.key === "Enter") buscar(); };
            buscar();
            return el("div", "", el("div", "pmc-linha", q, botao("Buscar", "pmc-sec", () => buscar())), el("div", "pmc-linha", grupo, de, ate), lista);
        },
        async lotes(atual) {
            const r: any[] = await amb.api("GET", "/api/lotes?limit=50");
            if (!r.length) return el("div", "pmc-sub", "Nenhum lote ainda. Cada pagamento ou reembolso vira um lote.");
            return el("div", "", ...r.map(l => {
                const d = el("details", "pmc-pix");
                const dentro = el("div", "pmc-pix-mais");
                d.append(el("summary", "", el("div", "pmc-pix-quem", el("b", "", `${l.itens} Pix`), el("div", "pmc-sub", `${quando(l.criado)} · ${l.pagos} pago(s)${l.falhos ? ` · ${l.falhos} não saíram` : ""}`)), el("b", "pmc-num", dinheiro(l.total_cents))), dentro);
                d.ontoggle = async () => {
                    if (!d.open || dentro.childElementCount) return;
                    try { const ps: Pagamento[] = await amb.api("GET", `/api/pagamentos?lote=${l.id}`); if (atual()) dentro.replaceChildren(...ps.map(p => linhaPix(amb, p))); } catch (e) { dentro.replaceChildren(el("div", "pmc-erro", msgErro(e))); }
                };
                return d;
            }));
        },
        async enviar() {
            // Pix avulso: qualquer chave, qualquer valor (ticket, acerto, prêmio...)
            const nome = el("input", "pmc-in"), chave = el("input", "pmc-in"), valor = el("input", "pmc-in pmc-curto"), tipo = el("select", "pmc-in pmc-curto");
            nome.placeholder = "Nome de quem recebe (opcional)"; chave.placeholder = "Chave Pix"; valor.placeholder = "Valor"; valor.inputMode = "decimal";
            for (const t of ["tipo", "cpf", "celular", "e-mail", "aleatória", "cnpj"]) tipo.append(new Option(t, t === "tipo" ? "" : t));
            const erro = el("div", "pmc-erro");
            const revisar = botao("Revisar Pix", "pmc-pri", () => {
                const c = chave.value.trim(), v = lerCentavos(valor.value);
                if (!c) { erro.textContent = "Coloque a chave Pix."; return; }
                if (!v) { erro.textContent = "Coloque o valor, ex: 10,00"; return; }
                erro.textContent = "";
                j.fechar();
                confirmarPix(amb, "PAGAR", null, [{ jogadorNome: nome.value.trim() || "Pix avulso", chave: c, chaveTipo: tipo.value || undefined, valorCents: v }]);
            });
            valor.onkeydown = chave.onkeydown = ev => { if (ev.key === "Enter") revisar.click(); };
            setTimeout(() => chave.focus(), 0);
            return el("div", "",
                el("p", "", "Manda um Pix da carteira para qualquer chave. Antes de sair, aparece a confirmação com a taxa."),
                el("div", "pmc-reemb", nome, valor, chave, tipo),
                el("div", "pmc-sub", "Se a chave for número (CPF ou celular), escolha o tipo."),
                erro, revisar);
        },
        async reembolso() {
            const linhas = [0, 1].map(i => {
                const pre = op.jogadores?.[i];
                const nome = el("input", "pmc-in"), chave = el("input", "pmc-in"), valor = el("input", "pmc-in pmc-curto"), tipo = el("select", "pmc-in pmc-curto");
                nome.placeholder = `Jogador ${i + 1}`; chave.placeholder = "Chave Pix"; valor.placeholder = "Valor";
                for (const t of ["tipo", "cpf", "celular", "e-mail", "aleatória", "cnpj"]) tipo.append(new Option(t, t === "tipo" ? "" : t));
                nome.value = pre?.jogadorNome ?? ""; chave.value = pre?.chave ?? ""; tipo.value = pre?.chaveTipo ?? "";
                // cada jogador recebe de volta o que pôs: metade da fila
                if (op.valorCents) valor.value = (Math.floor(op.valorCents / 2) / 100).toFixed(2).replace(".", ",");
                return { nome, chave, valor, tipo, jogadorId: pre?.jogadorId };
            });
            const erro = el("div", "pmc-erro");
            return el("div", "",
                el("p", "", op.fila ? `Devolve metade do valor de ${op.fila.nome} para cada jogador. Deixe uma linha em branco para reembolsar só um.` : "Abra o canal da fila antes, para o reembolso ficar ligado a ela."),
                ...linhas.map(l => el("div", "pmc-reemb", l.nome, l.valor, l.chave, l.tipo)),
                erro,
                botao("Revisar reembolso", "pmc-pri", () => {
                    const usadas = linhas.filter(l => l.chave.value.trim());
                    const itens = usadas.map(l => ({ jogadorId: l.jogadorId, jogadorNome: l.nome.value.trim() || "Jogador", chave: l.chave.value.trim(), chaveTipo: l.tipo.value || undefined, valorCents: lerCentavos(l.valor.value) }));
                    if (!itens.length) { erro.textContent = "Preencha a chave Pix de pelo menos um jogador."; return; }
                    if (itens.some(i => !i.valorCents)) { erro.textContent = "Preencha o valor de cada jogador."; return; }
                    erro.textContent = "";
                    confirmarPix(amb, "REEMBOLSO", op.fila ?? null, itens);
                }));
        },
        async junta() {
            const st = await amb.api("GET", "/api/junta");
            const msg = el("div", "pmc-sub");
            const acao = (rotulo: string, cls: string, fn: () => Promise<any>) => botao(rotulo, cls, b => ocupado(b, "…", async () => {
                try { await fn(); mostrar("junta"); } catch (e) { msg.className = "pmc-erro"; msg.textContent = msgErro(e); }
            }));
            const partes: (HTMLElement | false)[] = [
                el("p", "", "Carteira junta: você e outra pessoa pagam do mesmo saldo. As duas precisam aceitar. Quando o seu saldo não dá, o que falta sai da carteira da outra, e as duas veem os Pix e o extrato, com o nome de quem fez."),
            ];
            if (st.ativa) {
                const a = st.ativa;
                partes.push(
                    el("div", "pmc-saldo", dinheiro(a.minhaParteCents + a.parteDelaCents)),
                    el("div", "pmc-sub", `Junta com ${a.com} desde ${quando(a.desde)}`),
                    el("div", "pmc-sub", `${dinheiro(a.minhaParteCents)} é seu · ${dinheiro(a.parteDelaCents)} é de ${a.com}`),
                    el("div", "pmc-sub", "Se desfizer, cada uma fica com a sua parte. Qualquer uma das duas pode desfazer."),
                    confirmar2("Desfazer carteira junta", `Desfazer de verdade? Clique de novo`, () => amb.api("POST", "/api/junta/desfazer", {}).then(() => mostrar("junta")).catch(e => { msg.className = "pmc-erro"; msg.textContent = msgErro(e); })));
            } else {
                const id = el("input", "pmc-in");
                id.placeholder = "ID do Discord da pessoa (botão direito nela → Copiar ID)";
                partes.push(
                    ...st.recebidos.map((x: any) => el("div", "pmc-ext", el("div", "", el("b", "", `${x.de} quer juntar a carteira com você`), el("div", "pmc-sub", quando(x.criado))),
                        el("div", "pmc-linha", acao("Recusar", "pmc-sec", () => amb.api("POST", `/api/junta/${x.id}/recusar`, {})), acao("Aceitar", "pmc-pri", () => amb.api("POST", `/api/junta/${x.id}/aceitar`, {}))))),
                    ...st.enviados.map((x: any) => el("div", "pmc-ext", el("div", "", `Esperando ${x.para} aceitar`, el("div", "pmc-sub", quando(x.criado))),
                        acao("Cancelar", "pmc-sec", () => amb.api("POST", `/api/junta/${x.id}/cancelar`, {})))),
                    el("h3", "", "Pedir para juntar"),
                    el("div", "pmc-linha", id, acao("Pedir", "pmc-pri", async () => { msg.className = "pmc-sub"; msg.textContent = await pedirJunta(amb, id.value.trim()); })),
                    el("div", "pmc-sub", "Mais fácil: botão direito na pessoa no Discord → Juntar carteira. Ela precisa ter entrado na carteira pelo plugin pelo menos uma vez."));
            }
            partes.push(msg);
            return el("div", "", ...partes.filter(Boolean) as HTMLElement[]);
        },
        async aparelhos() {
            const r: any[] = await amb.api("GET", "/api/sessoes");
            return el("div", "", el("p", "", "Computadores ligados nesta conta. Todos mostram o mesmo saldo e o mesmo painel."),
                ...r.map(s => el("div", "pmc-ext", el("div", "", s.dispositivo ?? "Computador", el("div", "pmc-sub", `último uso ${quando(s.ultimo_uso ?? s.criado)}`)),
                    botao("Desligar", "pmc-sec", b => ocupado(b, "…", async () => { await amb.api("POST", `/api/sessoes/${s.id}/sair`, {}); mostrar("aparelhos"); })))),
                botao("Sair da carteira neste computador", "pmc-perigo", b => ocupado(b, "Saindo…", async () => { await amb.sair(); mostrar("inicio"); })));
        }
    };

    const deposito = async (d: any, area: HTMLElement, atual: () => boolean) => {
        const qr = qrcode(0, "M");
        if (!d.copia_cola) { area.replaceChildren(el("div", "pmc-erro", d.erro ? `A TurbofyPay recusou: ${d.erro}` : "O Pix não foi gerado. Tente de novo.")); return; }
        qr.addData(d.copia_cola); qr.make();
        const img = el("img", "pmc-qr");
        img.src = qr.createDataURL(6, 12);
        img.alt = "QR Code do depósito";
        const estado = el("div", "pmc-sub", "Esperando o pagamento. O saldo entra sozinho.");
        area.replaceChildren(el("div", "pmc-depo", img, el("b", "", dinheiro(Number(d.valor_cents))),
            botao("Copiar Pix Copia e Cola", "pmc-pri", b => { navigator.clipboard.writeText(d.copia_cola); b.textContent = "Copiado ✓"; }), estado));
        while (atual() && area.isConnected) {
            await new Promise(r => setTimeout(r, 5000));
            const n = await amb.api("GET", `/api/depositos/${d.id}`).catch(() => null);
            if (n?.status === "PAGO") { if (atual()) mostrar("inicio"); return; }
            if (n && n.status !== "PENDENTE") { estado.textContent = "Este Pix venceu. Gere outro."; return; }
        }
    };

    await mostrar(op.aba ?? "inicio");
}

/** extrato inteiro, de 50 em 50 ("Carregar mais"); nada some */
function listaExtrato(primeiros: any[], junta: boolean, atual: () => boolean) {
    const caixa = el("div");
    const linha = (x: any) => el("div", "pmc-ext", el("div", "", x.descricao ?? x.tipo, el("div", "pmc-sub", [junta && x.mediador && (x.mediador === meuNome ? "sua carteira" : `carteira de ${x.mediador}`), quando(x.criado)].filter(Boolean).join(" · "))), el("b", `pmc-num ${x.valor_cents > 0 ? "pmc-bom" : ""}`, dinheiro(x.valor_cents)));
    const por = (lst: any[]) => {
        caixa.querySelector(".pmc-mais")?.remove();
        caixa.append(...lst.map(linha));
        const ult = lst.at(-1);
        if (lst.length >= 50 && ult) caixa.append(botao("Carregar mais", "pmc-sec pmc-mais", b => ocupado(b, "Carregando…", async () => {
            const mais = await ambAtual!.api("GET", `/api/extrato?limit=50&antes=${encodeURIComponent(`${ult.criado}|${ult.id}`)}`);
            if (atual()) por(mais);
        })));
        else if (caixa.childElementCount > 20) caixa.append(el("div", "pmc-sub pmc-mais", "Esse é o começo do extrato."));
    };
    por(primeiros);
    return caixa;
}
let ambAtual: Ambiente | null = null;

/** botão que pede o segundo clique para confirmar */
function confirmar2(rotulo: string, pergunta: string, fn: () => void) {
    let armado = 0;
    return botao(rotulo, "pmc-perigo", b => {
        if (Date.now() - armado > 4000) { armado = Date.now(); b.textContent = pergunta; setTimeout(() => { if (b.isConnected && Date.now() - armado >= 4000) b.textContent = rotulo; }, 4100); return; }
        b.textContent = "…"; fn();
    });
}

export const CARTEIRA_CSS = `
.pmc-fundo { color-scheme: dark; scrollbar-width: thin; position: fixed; inset: 0; z-index: 10002; display: grid; place-items: center; background: rgb(8 6 14 / .72); outline: none;
  font: 14px/1.45 var(--font-primary, "gg sans", "Segoe UI", sans-serif); color: #f4f2f8; }
.pmc-card { background: #17151f; border: 1px solid #332e42; border-radius: 16px; padding: 20px; box-sizing: border-box; max-height: calc(100vh - 32px);
  display: flex; flex-direction: column; box-shadow: 0 24px 70px rgb(0 0 0 / .6); }
.pmc-pequena { width: min(380px, calc(100vw - 24px)); overflow-y: auto; }
.pmc-grande { width: min(560px, calc(100vw - 24px)); height: min(700px, calc(100vh - 32px)); }
.pmc-media { width: min(460px, calc(100vw - 24px)); }
.pmc-media .pmc-linha { margin-bottom: 0; } .pmc-media .pmc-linha > .pmc-pri { margin-left: auto; }
.pmc-media > div:last-child { padding-top: 12px; }
.pmc-fila { display: grid; grid-template-columns: 20px 1fr 92px; gap: 12px; align-items: start; padding: 12px 0; border-bottom: 1px solid #262231; }
.pmc-marca { width: 20px; height: 20px; margin: 1px 0 0; accent-color: #7c3aed; cursor: pointer; } .pmc-marca:disabled { cursor: default; opacity: .4; }
.pmc-fila-quem { min-width: 0; overflow-wrap: anywhere; } .pmc-fila-quem select { width: 100%; margin: 4px 0; padding: 6px 8px; }
.pmc-fila-nome { font-weight: 700; cursor: pointer; } .pmc-valor { width: 100%; text-align: right; }
.pmc-alerta { font-size: 12.5px; } .pmc-fila-ruim { padding: 10px 0; border-bottom: 1px solid #262231; }
.pmc-corpo { scrollbar-width: thin; overflow-y: auto; min-height: 0; flex: 1; padding-right: 4px; }
.pmc-topo { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 14px; }
.pmc-tit { font-size: 17px; font-weight: 700; }
.pmc-sub { font-size: 12.5px; color: #a49eb5; overflow-wrap: anywhere; }
.pmc-card p { margin: 0 0 12px; }
.pmc-card h3 { font-size: 14px; font-weight: 700; margin: 22px 0 6px; color: #f4f2f8; }
.pmc-bt { font: inherit; font-weight: 600; border-radius: 9px; border: 1px solid transparent; padding: 9px 14px; cursor: pointer; color: #f4f2f8; }
.pmc-bt:disabled { opacity: .6; cursor: default; }
.pmc-bt:focus-visible, .pmc-in:focus-visible, .pmc-pix summary:focus-visible { outline: 2px solid #a78bfa; outline-offset: 1px; }
.pmc-pri { background: #7c3aed; } .pmc-pri:hover:not(:disabled) { background: #8b4df5; }
.pmc-sec { background: #262231; border-color: #3b354c; } .pmc-sec:hover:not(:disabled) { background: #302b3e; }
.pmc-perigo { background: transparent; border-color: #b4434a; color: #ff9a9f; margin-top: 10px; }
.pmc-x { background: transparent; color: #a49eb5; padding: 4px 8px; }
.pmc-abas { display: flex; gap: 2px; margin-bottom: 16px; border-bottom: 1px solid #332e42; }
.pmc-abas:empty { display: none; }
.pmc-aba { background: transparent; color: #a49eb5; border-radius: 0; padding: 8px 11px; margin-bottom: -1px; border-bottom: 2px solid transparent; }
.pmc-aba:hover { color: #f4f2f8; } .pmc-ativa { color: #f4f2f8; border-bottom-color: #8b5cf6; }
.pmc-saldo { font-size: 38px; line-height: 1.1; font-weight: 800; font-variant-numeric: tabular-nums; }
.pmc-linha { display: flex; gap: 8px; align-items: center; margin: 10px 0; }
.pmc-pequena .pmc-linha > .pmc-bt { flex: 1; }
.pmc-dep { margin-top: 18px; }
.pmc-in { font: inherit; flex: 1; min-width: 0; box-sizing: border-box; background: #0f0d15; color: #f4f2f8; border: 1px solid #3b354c; border-radius: 9px; padding: 9px 11px; color-scheme: dark; }
.pmc-reemb { display: grid; grid-template-columns: 1fr 120px; gap: 8px; margin-bottom: 16px; }
.pmc-num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.pmc-bom { color: #4ade80; } .pmc-ruim { color: #ff9a9f; }
.pmc-ext, .pmc-destino { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 0; border-bottom: 1px solid #262231; overflow-wrap: anywhere; }
.pmc-conta { display: grid; grid-template-columns: 1fr auto; gap: 6px; margin: 14px 0; }
.pmc-conta dt { color: #a49eb5; } .pmc-conta dd { margin: 0; text-align: right; font-weight: 600; font-variant-numeric: tabular-nums; }
.pmc-erro { color: #ff9a9f; } .pmc-erro:empty { display: none; } .pmc-erro .pmc-bt { display: block; }
.pmc-aviso { background: #3a2c12; color: #ffd98a; border-radius: 9px; padding: 9px 12px; margin: 10px 0; }
.pmc-pix { border-bottom: 1px solid #262231; }
.pmc-pix summary { display: flex; align-items: center; gap: 10px; padding: 10px 0; cursor: pointer; list-style: none; }
.pmc-pix-quem { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.pmc-sala { display: grid; gap: 5px; margin: 12px 0; }
.pmc-estranho { margin: 10px 0; padding: 10px 12px; border: 1px solid #f0b232; border-radius: 10px; color: #f0b232; font-size: 13px; line-height: 1.45; }
.pmc-compr { display: block; width: 100%; min-height: 120px; border-radius: 14px; margin: 10px 0; }
.pmc-pix-mais { padding: 0 0 12px; }
.pmc-st { font-size: 12px; font-weight: 600; min-width: 66px; text-align: right; color: #a49eb5; }
.pmc-st-pago { color: #4ade80; } .pmc-st-falhou, .pmc-st-cancelado { color: #ff9a9f; } .pmc-st-and { color: #ffd98a; } .pmc-st-devolvido { color: #a5b4fc; }
.pmc-depo { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 16px 0; }
.pmc-qr { width: 220px; height: 220px; border-radius: 10px; background: #fff; image-rendering: pixelated; }
.pmc-codigo { font: 700 20px var(--font-code, Consolas, monospace); background: #0f0d15; border: 1px solid #3b354c; border-radius: 9px; padding: 14px; text-align: center; user-select: all; margin-bottom: 12px; }
`;
