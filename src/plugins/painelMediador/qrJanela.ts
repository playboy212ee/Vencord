/*
 * PainelMediador — janela do QR Code Pix.
 * Arquivo separado (sem nada do Vencord) para dar para testar a janela sozinha no navegador.
 */

// biblioteca de QR code (qrcode-generator, MIT, copiada para esta pasta)
// @ts-ignore
import qrcode from "./qrcode.js";

export interface Chave { tipo: string; valor?: string; } // valor no formato do Pix (para o QR)

export interface OpcoesQr {
    chave: Chave;
    nome: string;                 // nome de quem recebe (vai no QR)
    valorFila?: number;
    canalNome: string;
    tamanho?: number;             // px do QR
    pago?: () => { em: number; valor?: number; } | undefined;
    marcarPago?: (valor?: number) => boolean;   // ausente = sem botão
    pagarCarteira?: (valor: number) => void;    // abre a confirmação do Pix pela carteira
    log?: (msg: string) => void;
}

/* ---------- Pix Copia e Cola (BR Code do Banco Central) ---------- */
function crc16(s: string): string {
    let crc = 0xFFFF;
    for (let i = 0; i < s.length; i++) {
        crc ^= s.charCodeAt(i) << 8;
        for (let b = 0; b < 8; b++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xFFFF;
    }
    return crc.toString(16).toUpperCase().padStart(4, "0");
}

const ascii = (s: string, max: number) => s.normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9 ]/g, "").replace(/\s+/g, " ").trim().toUpperCase().slice(0, max);

export function pixCopiaECola(chave: string, nome: string, valor?: number): string {
    const campo = (id: string, v: string) => id + String(v.length).padStart(2, "0") + v;
    const corpo =
        campo("00", "01") +
        campo("26", campo("00", "br.gov.bcb.pix") + campo("01", chave)) +
        campo("52", "0000") +
        campo("53", "986") +
        (valor && valor > 0 ? campo("54", valor.toFixed(2)) : "") +
        campo("58", "BR") +
        campo("59", ascii(nome, 25) || "RECEBEDOR") +
        campo("60", "SAO PAULO") +
        campo("62", campo("05", "***")) +
        "6304";
    return corpo + crc16(corpo);
}

/** QR Pix em imagem, com borda branca (sem ela o app do banco não lê) */
export async function imagemDoQr(chave: string, nome: string, valor?: number): Promise<File> {
    const qr = qrcode(0, "M");
    qr.addData(pixCopiaECola(chave, nome, valor));
    qr.make();
    const n = qr.getModuleCount(), p = Math.floor(600 / (n + 8)), lado = p * (n + 8);
    const cv = document.createElement("canvas"), c = cv.getContext("2d")!;
    cv.width = cv.height = lado;
    c.fillStyle = "#fff";
    c.fillRect(0, 0, lado, lado);
    c.fillStyle = "#000";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) c.fillRect((x + 4) * p, (y + 4) * p, p, p);
    const b = await new Promise<Blob>((ok, falha) => cv.toBlob(x => x ? ok(x) : falha(new Error("imagem")), "image/png"));
    return new File([b], "pix.png", { type: "image/png" });
}

export const reais = (v: number) => v.toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".");

/** "4" "4,5" "4,50" "4.50" "R$ 1.250,00" -> número; vazio/0 -> undefined (valor livre) */
export function lerValor(s: string): number | undefined {
    let t = s.replace(/[^\d,.]/g, "");
    if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
    const v = parseFloat(t);
    return isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : undefined;
}

/** chave escondida: 529.***.***-25 */
export function mascarar(c: Chave): string {
    const v = c.valor ?? "";
    switch (c.tipo) {
        case "cpf": return `${v.slice(0, 3)}.***.***-${v.slice(9)}`;
        case "cnpj": return `${v.slice(0, 2)}.***.***/****-${v.slice(12)}`;
        case "celular": return `+55 (${v.slice(3, 5)}) 9****-${v.slice(-4)}`;
        case "e-mail": { const [u, d] = v.split("@"); return `${u.slice(0, 2)}•••@${d}`; }
        default: return v.length > 14 ? `${v.slice(0, 8)}…${v.slice(-4)}` : v;
    }
}

const TIPO_NOME: Record<string, string> = { "e-mail": "E-mail", "aleatória": "Chave aleatória", cpf: "CPF", cnpj: "CNPJ", celular: "Celular" };
const hora = (t: number) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, txt?: string) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
}
function svg(html: string, cls?: string) {
    const s = el("span", cls);
    s.innerHTML = html; // só SVG fixo deste arquivo, nunca texto de mensagem
    return s;
}

// ícones (SVG fixos)
const IC_PIX = `<svg viewBox="0 0 24 24" width="100%" height="100%"><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round" d="M12 2.8 21.2 12 12 21.2 2.8 12Z"/><path fill="currentColor" d="M12 8.2 15.8 12 12 15.8 8.2 12Z"/></svg>`;
const IC_COPIAR = `<svg viewBox="0 0 24 24" width="18" height="18"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M9 9h10v12H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>`;
const IC_OK = `<svg viewBox="0 0 24 24" width="18" height="18"><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" d="m5 12.5 4.5 4.5L19 7.5"/></svg>`;
const IC_OLHO = `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="none" stroke="currentColor" stroke-width="2" d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
const IC_X = `<svg viewBox="0 0 24 24" width="14" height="14"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d="M6 6l12 12M18 6 6 18"/></svg>`;

let popupQr: HTMLDivElement | null = null;

/** desconto do botão "−10%": 10, 20 ou 30 (fica lembrado) */
const PCTS = [10, 20, 30];
let pctDesconto = (() => { try { const v = Number(localStorage.getItem("pm-qr-pct")); return PCTS.includes(v) ? v : 10; } catch { return 10; } })();

/** tira pct% do valor ORIGINAL a cada clique: 10,00 -> 9,00 -> 8,00 (nunca abaixo de 0,01) */
export function descontar(atual: number, original: number, pct: number): number {
    const c = Math.round(atual * 100) - Math.round(original * pct);
    return Math.max(1, c) / 100;
}

export function fecharQr() {
    if (!popupQr) return;
    const p = popupQr;
    popupQr = null;
    p.classList.add("pmq-saindo");
    setTimeout(() => p.remove(), 140);
}

export function abrirJanelaQr(o: OpcoesQr) {
    fecharQr();
    const { chave } = o;
    let valor = o.valorFila;
    let codigo = "";
    const tam = Math.min(400, Math.max(160, o.tamanho || 236));

    const fundo = el("div", "pmq-fundo") as HTMLDivElement;
    fundo.tabIndex = -1;
    fundo.onclick = ev => { if (ev.target === fundo) fecharQr(); };

    const card = el("div", "pmq-card");
    card.style.width = `${tam + 72}px`;
    card.append(el("div", "pmq-brilho"));

    /* topo */
    const topo = el("div", "pmq-topo");
    const marca = el("div", "pmq-marca");
    marca.append(svg(IC_PIX, "pmq-logo"));
    const tit = el("div");
    tit.append(el("div", "pmq-tit", "Pagar com Pix"),
        el("div", "pmq-sub", o.canalNome ? o.canalNome.replace(/^[^\p{L}\p{N}]+/u, "") : "Pagamento"));
    marca.append(tit);
    const x = el("button", "pmq-x");
    x.append(svg(IC_X));
    x.title = "Fechar (Esc)";
    x.onclick = fecharQr;
    topo.append(marca, x);

    /* já pago */
    const jaPago = el("div", "pmq-japago");

    /* valor */
    const caixaValor = el("label", "pmq-valor");
    const rotValor = el("div", "pmq-rot", "Valor");
    const linhaValor = el("div", "pmq-linha-valor");
    const input = el("input", "pmq-input") as HTMLInputElement;
    input.inputMode = "decimal";
    input.placeholder = "livre";
    input.value = valor ? reais(valor) : "";
    input.setAttribute("aria-label", "Valor do Pix");
    linhaValor.append(el("span", "pmq-rs", "R$"), input, el("span", "pmq-editar", "editar"));
    caixaValor.append(rotValor, linhaValor);

    const chips = el("div", "pmq-chips");
    const chip = (txt: string, fn: () => void, cls = "", title?: string) => {
        const c = el("button", "pmq-chip " + cls, txt);
        if (title) c.title = title;
        c.onclick = fn;
        chips.append(c);
    };
    // valor de onde o desconto parte: muda quando você digita ou usa outro botão
    let original: number | undefined;
    const definir = (v: number | undefined, manterOriginal = false) => { valor = v; if (!manterOriginal) original = undefined; input.value = v ? reais(v) : ""; gerar(); };
    if (o.valorFila) chip(`Fila · ${reais(o.valorFila)}`, () => definir(o.valorFila), "pmq-chip-fila", "Voltar para o valor da fila");
    chip("−1", () => definir(Math.max(0, (valor ?? 0) - 1) || undefined));
    chip("+1", () => definir((valor ?? 0) + 1));
    chip("×2", () => definir(valor ? valor * 2 : undefined), "", "Dobro");
    chip("÷2", () => definir(valor ? Math.floor(Math.round(valor * 100) / 2) / 100 || undefined : undefined), "", "Metade (reembolso de cada jogador)");
    chip("Livre", () => definir(undefined), "", "QR sem valor: quem paga digita no app");
    // −10%: cada clique tira mais 10% do valor de antes do primeiro clique
    const menos = el("button", "pmq-chip pmq-chip-pct");
    const rotMenos = () => { menos.textContent = `−${pctDesconto}%`; menos.title = `Tira ${pctDesconto}% do valor original a cada clique`; };
    rotMenos();
    menos.onclick = () => {
        if (!valor) return;
        original ??= valor;
        definir(descontar(valor, original, pctDesconto), true);
    };
    const pcts = el("div", "pmq-pcts");
    const desenharPcts = () => pcts.replaceChildren(...PCTS.map(p => {
        const b = el("button", "pmq-pct" + (p === pctDesconto ? " pmq-pct-on" : ""), String(p));
        b.title = `Desconto de ${p}%`;
        b.onclick = () => {
            pctDesconto = p;
            try { localStorage.setItem("pm-qr-pct", String(p)); } catch { }
            rotMenos(); desenharPcts();
        };
        return b;
    }));
    desenharPcts();
    chips.append(menos, pcts);

    /* QR */
    const palco = el("div", "pmq-palco");
    const moldura = el("div", "pmq-qr");
    const img = el("img") as HTMLImageElement;
    img.alt = "QR Code Pix";
    img.style.width = img.style.height = `${tam}px`;
    const selo = el("div", "pmq-selo");
    selo.append(svg(IC_PIX));
    moldura.append(img, selo);
    for (const c of ["a", "b", "c", "d"]) palco.append(el("span", `pmq-canto pmq-canto-${c}`));
    palco.append(moldura);
    const legenda = el("div", "pmq-legenda");

    /* recebedor */
    const receb = el("div", "pmq-receb");
    const avatar = el("div", "pmq-avatar", (o.nome || "?").trim().charAt(0).toUpperCase() || "?");
    const info = el("div", "pmq-receb-info");
    const nomeEl = el("div", "pmq-receb-nome", o.nome || "Recebedor");
    const linhaChave = el("div", "pmq-receb-chave");
    const tipo = el("span", "pmq-tipo", TIPO_NOME[chave.tipo] ?? chave.tipo);
    const chaveTxt = el("span", "pmq-chave-txt", mascarar(chave));
    linhaChave.append(tipo, chaveTxt);
    info.append(nomeEl, linhaChave);
    let mostrando = false;
    const olho = el("button", "pmq-ic");
    olho.append(svg(IC_OLHO));
    olho.title = "Mostrar / esconder a chave";
    olho.onclick = () => { mostrando = !mostrando; chaveTxt.textContent = mostrando ? chave.valor! : mascarar(chave); olho.classList.toggle("pmq-ativo", mostrando); };
    const copiarChave = el("button", "pmq-ic");
    copiarChave.append(svg(IC_COPIAR));
    copiarChave.title = "Copiar só a chave";
    copiarChave.onclick = () => navigator.clipboard.writeText(chave.valor!).then(() => {
        copiarChave.replaceChildren(svg(IC_OK)); copiarChave.classList.add("pmq-ok");
        setTimeout(() => { copiarChave.replaceChildren(svg(IC_COPIAR)); copiarChave.classList.remove("pmq-ok"); }, 1300);
    });
    receb.append(avatar, info, olho, copiarChave);

    /* botão principal */
    const copiar = el("button", "pmq-copiar");
    const rotCopiar = () => { copiar.replaceChildren(svg(IC_COPIAR), el("span", undefined, "Copiar Pix Copia e Cola")); };
    rotCopiar();
    const copiarCodigo = () => navigator.clipboard.writeText(codigo).then(() => {
        copiar.replaceChildren(svg(IC_OK), el("span", undefined, valor ? `Copiado · R$ ${reais(valor)}` : "Copiado!"));
        copiar.classList.add("pmq-ok");
        setTimeout(() => { rotCopiar(); copiar.classList.remove("pmq-ok"); }, 1700);
        o.log?.(`copia e cola copiado (${chave.tipo}${valor ? `, R$ ${reais(valor)}` : ""})`);
    });
    copiar.onclick = copiarCodigo;

    /* pago */
    const carteiraBt = el("button", "pmq-carteira", "Pagar com a carteira");
    carteiraBt.onclick = () => {
        // pega o que está escrito agora, mesmo que o QR ainda não tenha atualizado
        valor = lerValor(input.value);
        if (valor) o.pagarCarteira!(valor); else input.focus();
    };
    const pagoBt = el("button", "pmq-pago");
    const desenharPago = () => {
        const pg = o.pago?.();
        pagoBt.style.display = o.marcarPago ? "" : "none";
        carteiraBt.style.display = o.pagarCarteira && !pg ? "" : "none";
        pagoBt.textContent = pg ? `✓ Pago às ${hora(pg.em)}` : "Já paguei pelo banco";
        pagoBt.disabled = !!pg;
        jaPago.textContent = pg ? `Essa fila já foi marcada como paga às ${hora(pg.em)}${pg.valor ? ` · R$ ${reais(pg.valor)}` : ""}` : "";
        jaPago.style.display = pg ? "" : "none";
        card.classList.toggle("pmq-card-pago", !!pg);
    };
    pagoBt.onclick = () => { if (o.marcarPago?.(valor)) desenharPago(); };
    desenharPago();

    const rodape = el("div", "pmq-rodape", "Confira o nome do recebedor no app do banco antes de confirmar · Enter copia · Esc fecha");

    function gerar() {
        codigo = pixCopiaECola(chave.valor!, o.nome, valor);
        // "Q" aguenta o selo pequeno no meio sem atrapalhar a leitura
        const qr = qrcode(0, "Q");
        qr.addData(codigo);
        qr.make();
        img.src = qr.createDataURL(8, 0);
        moldura.classList.remove("pmq-pisca"); void moldura.offsetWidth; moldura.classList.add("pmq-pisca");
        legenda.replaceChildren();
        if (valor) {
            legenda.append(el("span", "pmq-leg-rs", "R$"), el("span", "pmq-leg-v", reais(valor)));
            legenda.classList.remove("pmq-livre");
        } else {
            legenda.append(el("span", undefined, "Valor livre · quem paga digita"));
            legenda.classList.add("pmq-livre");
        }
    }

    let t: ReturnType<typeof setTimeout> | null = null;
    input.oninput = () => {
        if (t) clearTimeout(t);
        t = setTimeout(() => { valor = lerValor(input.value); original = undefined; gerar(); }, 250);
    };
    input.onblur = () => { input.value = valor ? reais(valor) : ""; };
    input.onkeydown = ev => {
        if (ev.key === "Enter") { input.blur(); copiarCodigo(); }
        if (ev.key === "Escape") fecharQr();
        ev.stopPropagation();
    };
    fundo.onkeydown = ev => {
        if (ev.key === "Escape") fecharQr();
        else if (ev.key === "Enter" && ev.target === fundo) copiarCodigo();
    };

    card.append(topo, jaPago, caixaValor, chips, palco, legenda, receb, carteiraBt, copiar, pagoBt, rodape);
    fundo.append(card);
    document.body.append(fundo);
    popupQr = fundo;
    gerar();
    fundo.focus();
    o.log?.(`QR pix aberto (${chave.tipo})`);
}

export const QR_CSS = `
.pmq-fundo { position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center; outline: none;
  background: radial-gradient(ellipse at center, rgb(10 40 38 / .55), rgb(0 0 0 / .78)); backdrop-filter: blur(6px) saturate(1.2);
  animation: pmq-fade .18s ease-out; font-family: var(--font-primary, "gg sans", "Segoe UI", sans-serif); }
.pmq-saindo { animation: pmq-fade .14s ease-in reverse forwards; }
.pmq-card { --pix: #32bcad; --pix2: #5ee0d2; position: relative; overflow: hidden; padding: 18px; border-radius: 24px; color: #f2f3f5;
  background:
    linear-gradient(180deg, #161a1d 0%, #0f1113 100%) padding-box,
    linear-gradient(140deg, rgb(94 224 210 / .7), rgb(50 188 173 / .15) 35%, rgb(88 101 242 / .25) 75%, rgb(94 224 210 / .5)) border-box;
  border: 1px solid transparent; max-height: calc(100vh - 32px); overflow-y: auto; scrollbar-width: none;
  box-shadow: 0 30px 80px rgb(0 0 0 / .65), 0 0 0 1px rgb(255 255 255 / .02), 0 0 60px rgb(50 188 173 / .12);
  animation: pmq-entra .26s cubic-bezier(.2, .9, .25, 1.15); }
.pmq-card > * { position: relative; }
.pmq-brilho { position: absolute !important; inset: -40% -30% auto auto; width: 260px; height: 260px; pointer-events: none;
  background: radial-gradient(circle, rgb(50 188 173 / .22), transparent 65%); filter: blur(8px); }

.pmq-topo { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
.pmq-marca { display: flex; align-items: center; gap: 10px; min-width: 0; }
.pmq-logo { width: 34px; height: 34px; padding: 8px; box-sizing: border-box; border-radius: 11px; color: #062420; flex-shrink: 0;
  background: linear-gradient(145deg, var(--pix2), var(--pix)); box-shadow: 0 6px 18px rgb(50 188 173 / .4), inset 0 1px 0 rgb(255 255 255 / .4); }
.pmq-logo svg { display: block; }
.pmq-tit { font-size: 16px; font-weight: 800; letter-spacing: .1px; }
.pmq-sub { font-size: 11px; color: #8b9298; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 210px; }
.pmq-x { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 10px; border: 1px solid rgb(255 255 255 / .07);
  background: rgb(255 255 255 / .04); color: #9aa1a7; cursor: pointer; transition: background .15s, color .15s; flex-shrink: 0; }
.pmq-x:hover { background: rgb(255 255 255 / .1); color: #fff; }
.pmq-x span, .pmq-ic span, .pmq-copiar > span:first-child { display: grid; place-items: center; }

.pmq-japago { margin-bottom: 12px; padding: 9px 11px; border-radius: 12px; font-size: 11.5px; font-weight: 700; color: #ffb3b4;
  background: linear-gradient(90deg, rgb(242 63 67 / .18), rgb(242 63 67 / .06)); border: 1px solid rgb(242 63 67 / .45); }
.pmq-japago::before { content: "⚠ "; }

.pmq-valor { display: block; padding: 10px 14px 8px; border-radius: 16px; cursor: text; transition: border-color .15s, box-shadow .15s;
  background: rgb(0 0 0 / .35); border: 1px solid rgb(255 255 255 / .07); }
.pmq-valor:focus-within { border-color: rgb(94 224 210 / .7); box-shadow: 0 0 0 4px rgb(50 188 173 / .14); }
.pmq-rot { font-size: 10px; font-weight: 700; letter-spacing: 1px; text-transform: uppercase; color: #7d858b; }
.pmq-linha-valor { display: flex; align-items: baseline; gap: 6px; }
.pmq-rs { font-size: 17px; font-weight: 800; color: var(--pix2); }
.pmq-input { flex: 1; min-width: 0; background: transparent; border: 0; outline: none; color: #fff; padding: 0;
  font-size: 32px; font-weight: 800; letter-spacing: -.5px; font-variant-numeric: tabular-nums; font-family: inherit; }
.pmq-input::placeholder { color: #4b5157; font-size: 22px; font-weight: 700; }
.pmq-editar { font-size: 10px; color: #5c636a; font-weight: 700; text-transform: uppercase; letter-spacing: .6px; }
.pmq-valor:focus-within .pmq-editar { opacity: 0; }

.pmq-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 14px; }
.pmq-chip { border-radius: 99px; padding: 4px 11px; font-size: 11.5px; font-weight: 700; cursor: pointer; color: #cfd4d8;
  background: rgb(255 255 255 / .05); border: 1px solid rgb(255 255 255 / .08); transition: transform .08s, background .15s, border-color .15s; }
.pmq-chip:hover { background: rgb(50 188 173 / .16); border-color: rgb(94 224 210 / .5); color: #fff; }
.pmq-chip:active { transform: scale(.95); }
.pmq-chip-pct { color: #ffcf8a; border-color: rgb(255 180 80 / .35); background: rgb(255 170 60 / .08); }
.pmq-chip-pct:hover { background: rgb(255 170 60 / .18); border-color: rgb(255 190 100 / .6); }
.pmq-pcts { display: inline-flex; border-radius: 99px; overflow: hidden; border: 1px solid rgb(255 255 255 / .08); }
.pmq-pct { padding: 4px 8px; font-size: 11px; font-weight: 700; color: #8b9298; background: rgb(255 255 255 / .03); border: 0; cursor: pointer; font-family: inherit; }
.pmq-pct + .pmq-pct { border-left: 1px solid rgb(255 255 255 / .08); }
.pmq-pct:hover { color: #fff; }
.pmq-pct-on { color: #1d1206; background: #ffcf8a; }
.pmq-chip-fila { color: var(--pix2); border-color: rgb(94 224 210 / .35); background: rgb(50 188 173 / .1); }

.pmq-palco { position: relative; display: flex; justify-content: center; padding: 10px; }
.pmq-canto { position: absolute; width: 22px; height: 22px; border: 3px solid var(--pix2); opacity: .9; }
.pmq-canto-a { top: 0; left: 0; border-right: 0; border-bottom: 0; border-top-left-radius: 14px; }
.pmq-canto-b { top: 0; right: 0; border-left: 0; border-bottom: 0; border-top-right-radius: 14px; }
.pmq-canto-c { bottom: 0; left: 0; border-right: 0; border-top: 0; border-bottom-left-radius: 14px; }
.pmq-canto-d { bottom: 0; right: 0; border-left: 0; border-top: 0; border-bottom-right-radius: 14px; }
.pmq-qr { position: relative; background: #fff; border-radius: 16px; padding: 12px; line-height: 0;
  box-shadow: 0 10px 30px rgb(0 0 0 / .45), 0 0 0 1px rgb(255 255 255 / .6) inset; }
.pmq-qr img { display: block; image-rendering: pixelated; }
.pmq-selo { position: absolute; left: 50%; top: 50%; width: 36px; height: 36px; transform: translate(-50%, -50%); border-radius: 12px;
  padding: 7px; box-sizing: border-box; color: #fff; background: linear-gradient(145deg, var(--pix2), var(--pix));
  box-shadow: 0 0 0 4px #fff, 0 4px 12px rgb(0 0 0 / .25); }
.pmq-selo span, .pmq-selo svg { display: block; width: 100%; height: 100%; }
.pmq-pisca { animation: pmq-pop .22s ease-out; }

.pmq-legenda { display: flex; justify-content: center; align-items: baseline; gap: 5px; margin: 8px 0 12px; font-variant-numeric: tabular-nums; }
.pmq-leg-rs { font-size: 14px; font-weight: 800; color: var(--pix2); }
.pmq-leg-v { font-size: 26px; font-weight: 800; letter-spacing: -.5px; }
.pmq-legenda.pmq-livre { font-size: 12.5px; font-weight: 600; color: #8b9298; }

.pmq-receb { display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-radius: 14px;
  background: rgb(255 255 255 / .035); border: 1px solid rgb(255 255 255 / .06); }
.pmq-avatar { width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; flex-shrink: 0; font-weight: 800; font-size: 15px;
  color: #062420; background: linear-gradient(145deg, #a6f3ea, var(--pix)); }
.pmq-receb-info { flex: 1; min-width: 0; }
.pmq-receb-nome { font-size: 13px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pmq-receb-chave { display: flex; align-items: center; gap: 6px; margin-top: 1px; min-width: 0; }
.pmq-tipo { font-size: 9px; font-weight: 800; letter-spacing: .6px; text-transform: uppercase; color: var(--pix2);
  background: rgb(50 188 173 / .14); border-radius: 5px; padding: 1px 5px; flex-shrink: 0; }
.pmq-chave-txt { font-family: var(--font-code, Consolas, monospace); font-size: 11px; color: #aab1b6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pmq-ic { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px; border: 1px solid rgb(255 255 255 / .07); flex-shrink: 0;
  background: rgb(255 255 255 / .04); color: #9aa1a7; cursor: pointer; transition: background .15s, color .15s; }
.pmq-ic:hover, .pmq-ic.pmq-ativo { background: rgb(50 188 173 / .16); color: var(--pix2); }
.pmq-ic.pmq-ok { color: #3fd17b; background: rgb(35 165 90 / .18); }

.pmq-copiar { width: 100%; margin-top: 12px; display: flex; align-items: center; justify-content: center; gap: 8px; padding: 13px;
  border: 0; border-radius: 14px; cursor: pointer; font-size: 14px; font-weight: 800; color: #04221e; font-family: inherit;
  background: linear-gradient(180deg, #6ae8da, #2fb4a6); position: relative; overflow: hidden;
  box-shadow: 0 8px 22px rgb(50 188 173 / .38), inset 0 1px 0 rgb(255 255 255 / .45); transition: transform .08s, filter .15s; }
.pmq-copiar::after { content: ""; position: absolute; top: 0; bottom: 0; width: 40%; left: -60%;
  background: linear-gradient(100deg, transparent, rgb(255 255 255 / .45), transparent); animation: pmq-brilha 3.2s ease-in-out infinite; }
.pmq-copiar:hover { filter: brightness(1.07); }
.pmq-copiar:active { transform: scale(.98); }
.pmq-copiar.pmq-ok { background: linear-gradient(180deg, #45d98a, #1f9c55); color: #fff; box-shadow: 0 8px 22px rgb(35 165 90 / .4); }
.pmq-copiar.pmq-ok::after { display: none; }

.pmq-carteira { width: 100%; margin-top: 12px; padding: 13px; border: 0; border-radius: 14px; cursor: pointer; font-size: 14px; font-weight: 800; font-family: inherit;
  background: #7c3aed; color: #fff; }
.pmq-carteira:hover { background: #8b4df5; }
.pmq-pago { width: 100%; margin-top: 8px; padding: 10px; border-radius: 14px; cursor: pointer; font-size: 13px; font-weight: 800; font-family: inherit;
  background: rgb(35 165 90 / .08); color: #45d98a; border: 1px solid rgb(69 217 138 / .45); transition: background .15s; }
.pmq-pago:hover:not(:disabled) { background: rgb(35 165 90 / .18); }
.pmq-pago:disabled { color: #8b9298; border-color: rgb(255 255 255 / .08); background: transparent; cursor: default; }
.pmq-card-pago .pmq-copiar { filter: grayscale(.5) brightness(.85); }

.pmq-rodape { font-size: 10px; color: #5f666c; text-align: center; margin-top: 10px; line-height: 1.4; }

@keyframes pmq-fade { from { opacity: 0; } }
@keyframes pmq-entra { from { opacity: 0; transform: translateY(14px) scale(.96); } }
@keyframes pmq-pop { from { transform: scale(.97); opacity: .4; } }
@keyframes pmq-brilha { 0%, 55% { left: -60%; } 100% { left: 130%; } }
`;
