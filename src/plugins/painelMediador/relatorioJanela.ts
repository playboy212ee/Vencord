/*
 * PainelMediador — relatório do turno: o servidor conta a partir das conversas das suas filas (30 dias)
 * e a IA escreve as dicas. Abre sozinho uma vez por dia, com o comando .ia ou pelo 📊 do painel.
 */

import type { Ambiente } from "./carteiraJanela";

export const SITE_RELATORIO = "https://carteiramediador.shardweb.app/site#relatorio";

interface MsgCaso { t: number; nome: string; eu: boolean; bot: boolean; txt: string; }
interface Caso { t: number; fila: string; canal: string; txt: string; espera?: number; semResposta?: boolean; rotulo?: string; ctx?: (MsgCaso | null)[]; }
interface Ponto { k: string; fato: string; sub?: string; dica: string; ia?: boolean; casos?: Caso[]; abrev?: { de: string; para: string; q: number; }[]; }
export interface Relatorio {
    dia: string; hoje: string; dias: string[]; filas: number; ini: number | null; fim: number | null;
    duvidas: number; respostaMediana: number | null; lentas: number; mensagens: number; cobrancas: number; tickets: number;
    media: { dias: number; filas: number | null; respostaMediana: number | null; } | null;
    melhorar: Ponto[]; bom: string[];
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", ...filhos: (Node | string | null | undefined | false)[]) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.append(...filhos.filter((f): f is Node | string => f != null && f !== false));
    return e;
}
const hora = (t: number) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const tempo = (ms: number | null) => {
    if (ms == null) return "—";
    const s = Math.round(ms / 1000);
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s < 600 && s % 60 ? " " + String(s % 60).padStart(2, "0") : ""}`;
};
const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const nomeDia = (d: string) => {
    const [a, m, x] = d.split("-").map(Number), t = new Date(a, m - 1, x);
    return `${DIAS[t.getDay()][0].toUpperCase()}${DIAS[t.getDay()].slice(1)}, ${String(x).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
};

let aberta: HTMLElement | null = null;
const cache = new Map<string, Relatorio>();
export const fecharRelatorio = () => { aberta?.remove(); aberta = null; };

/** compara com a sua média dos turnos antes */
function compara(v: number | null, m: number | null | undefined, menorMelhor: boolean, fmt: (x: number) => string) {
    if (v == null || m == null) return el("small", "");
    const dif = v - m;
    if (Math.abs(dif) < (fmt === tempo ? 5000 : 0.5)) return el("small", "pmr-meh", "igual à sua média");
    const melhor = menorMelhor ? dif < 0 : dif > 0;
    return el("small", melhor ? "pmr-bom" : "pmr-ruim", `${dif > 0 ? "▲" : "▼"} ${fmt(Math.abs(dif))} ${dif > 0 ? "a mais" : "a menos"}`);
}

export async function abrirRelatorio(amb: Ambiente, op: { dia?: string; ir(canal: string): void; abrirLink(url: string): void; }) {
    fecharRelatorio();
    const fundo = el("div", "pmr-fundo"), card = el("div", "pmr");
    fundo.tabIndex = -1;
    fundo.onclick = ev => { if (ev.target === fundo) fecharRelatorio(); };
    fundo.onkeydown = ev => { if (ev.key === "Escape") fecharRelatorio(); };
    fundo.append(card);
    document.body.append(fundo);
    aberta = fundo;
    fundo.focus();
    const bt = (txt: string, fn: () => void, cls = "") => { const b = el("button", "pmr-o " + cls, txt); b.onclick = fn; return b; };
    const fechar = bt("✕", fecharRelatorio, "pmr-ic");
    card.append(el("div", "pmr-cab", el("div", "", el("h1", "", "Seu turno como mediador"), el("p", "", "Montando o relatório…")), fechar));

    let r: Relatorio;
    try {
        r = cache.get(op.dia ?? "") ?? await amb.api("GET", `/api/relatorio${op.dia ? `?dia=${op.dia}` : ""}`);
        cache.set(op.dia ?? "", r); cache.set(r.dia, r);
    } catch (e: any) {
        card.replaceChildren(el("div", "pmr-cab", el("div", "", el("h1", "", "Seu turno como mediador"),
            el("p", "", e?.code === "HTTP_401" ? "Conecte a carteira primeiro: botão 💼 na barra de mensagem." : "Não deu para montar o relatório agora. Tente de novo daqui a pouco.")), fechar));
        return;
    }
    if (aberta !== fundo) return;
    const i = r.dias.indexOf(r.dia), md = r.media;
    const andar = (d?: string) => { const b = bt(d === r.dias[i + 1] ? "‹" : "›", () => { if (d) abrirRelatorio(amb, { ...op, dia: d }); }); b.disabled = !d; return b; };
    const cab = el("div", "pmr-cab",
        el("div", "", el("h1", "", "Seu turno como mediador"),
            el("p", "", [nomeDia(r.dia), r.ini && r.fim ? `${hora(r.ini)} até ${hora(r.fim)}` : "", r.filas ? `${r.filas} filas` : "", md ? `comparado com a sua média de ${md.dias} ${md.dias === 1 ? "turno" : "turnos"}` : ""].filter(Boolean).join(" · "))),
        el("div", "pmr-nav", andar(r.dias[i + 1]), andar(i > 0 ? r.dias[i - 1] : undefined), fechar));
    const corpo = el("div", "pmr-corpo");
    if (!r.filas) corpo.append(el("div", "pmr-vazio", "Nenhuma fila sua nesse turno. As conversas das suas filas ficam guardadas por 30 dias."));
    else {
        const tile = (rot: string, v: string, c?: HTMLElement) => el("div", "pmr-tile", el("span", "", rot), el("b", "", v), c);
        corpo.append(el("div", "pmr-tiles",
            tile("Filas", String(r.filas), compara(r.filas, md?.filas, false, x => String(Math.round(x)))),
            tile("Resposta a dúvida", tempo(r.respostaMediana), compara(r.respostaMediana, md?.respostaMediana, true, tempo)),
            tile("Dúvidas de 3+ min", String(r.lentas), el("small", "pmr-meh", `de ${r.duvidas}`)),
            tile("Cobranças de pagamento", String(r.cobrancas)),
            tile("Mensagens suas", String(r.mensagens)),
            tile("Tickets atendidos", String(r.tickets))));
        if (r.melhorar.length) corpo.append(el("section", "", el("h2", "", "O que melhorar", r.melhorar.some(p => p.ia) ? el("span", "pmr-tag", "dicas da IA") : ""),
            ...r.melhorar.map(p => el("div", "pmr-ponto", el("h3", "", p.fato), p.sub && el("p", "", p.sub),
                p.casos?.length ? el("div", "pmr-casos", ...p.casos.map(c => {
                    // clica na linha: mostra o pedaço da conversa ali mesmo
                    const trecho = el("div", "pmr-trecho", ...(c.ctx ?? []).map(m => m ? el("div", "pmr-m" + (m.eu ? " eu" : "") + (m.t === c.t ? " alvo" : ""), el("span", "pmr-h", hora(m.t)), el("b", "", m.eu ? "Você" : m.nome || "?"), el("span", "", m.txt || "(imagem ou cartão)")) : el("div", "pmr-m pmr-h", "…")));
                    trecho.hidden = true;
                    const linha = el("div", "pmr-caso", el("span", "pmr-h", hora(c.t)), el("span", "pmr-q", el("em", "", c.fila), `"${c.txt}"`),
                        el("span", "pmr-t", c.rotulo ?? (c.semResposta ? "sem resposta" : tempo(c.espera ?? null))), bt("Ir", () => { fecharRelatorio(); op.ir(c.canal); }));
                    linha.onclick = e => { if ((e.target as HTMLElement).closest("button")) return; trecho.hidden = !trecho.hidden; linha.classList.toggle("aberto", !trecho.hidden); };
                    return el("div", "", linha, trecho);
                })) : "",
                p.abrev?.length ? el("div", "pmr-chips", ...p.abrev.map(a => el("span", "", el("s", "", a.de), " → ", el("b", "", a.para)))) : "",
                el("div", "pmr-dica", "💡 " + p.dica)))));
        if (r.bom.length) corpo.append(el("section", "", el("h2", "", "O que está bom"), el("div", "pmr-bons", ...r.bom.map(t => el("div", "", t)))));
    }
    const copiar = bt("Copiar", () => {
        const t = [`Turno ${nomeDia(r.dia)}: ${r.filas} filas · resposta a dúvida ${tempo(r.respostaMediana)} · ${r.lentas} dúvidas de 3+ min · ${r.cobrancas} cobranças · ${r.tickets} tickets`,
            ...r.melhorar.map(p => `- ${p.fato}: ${p.dica}`), ...r.bom.map(b => `+ ${b}`)].join("\n");
        navigator.clipboard.writeText(t).then(() => { copiar.textContent = "Copiado"; }, () => { });
    });
    card.replaceChildren(cab, corpo, el("div", "pmr-rodape", el("span", "", "Contado das conversas das suas filas. A IA só escreve as dicas."), el("span", "pmr-esp"),
        bt("Ver no site", () => op.abrirLink(SITE_RELATORIO)), copiar, bt("Fechar", fecharRelatorio)));
}

export const RELATORIO_CSS = `
.pmr-fundo { position: fixed; inset: 0; z-index: 10001; background: #000a; display: grid; place-items: center; padding: 20px; }
.pmr { width: min(640px, 100%); max-height: calc(100vh - 40px); display: flex; flex-direction: column; background: #0e0e10; color: #f4f4f5; border: 1px solid #ffffff17; border-radius: 16px; box-shadow: 0 20px 50px #000c; font-size: 13.5px; line-height: 1.45; overflow: hidden; }
.pmr button { font: inherit; color: inherit; cursor: pointer; background: none; border: 0; }
.pmr-cab { display: flex; gap: 12px; align-items: flex-start; padding: 16px 18px 12px; border-bottom: 1px solid #ffffff17; }
.pmr-cab > div:first-child { flex: 1; min-width: 0; }
.pmr h1 { margin: 0; font-size: 17px; font-weight: 700; }
.pmr-cab p { margin: 3px 0 0; color: #9a9aa3; font-size: 12.5px; }
.pmr-nav { display: flex; gap: 4px; }
.pmr .pmr-o { height: 26px; padding: 0 10px; border-radius: 7px; border: 1px solid #ffffff2e; font-size: 12px; font-weight: 700; white-space: nowrap; }
.pmr .pmr-o:hover { background: #ffffff10; }
.pmr .pmr-o:disabled { opacity: .35; cursor: default; background: none; }
.pmr-corpo { padding: 14px 18px 16px; display: grid; gap: 16px; overflow-y: auto; }
.pmr-vazio { color: #9a9aa3; padding: 18px 0; text-align: center; }
.pmr-tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.pmr-tile { border: 1px solid #ffffff17; border-radius: 11px; padding: 9px 12px; display: grid; gap: 1px; min-width: 0; }
.pmr-tile span { color: #6b6b75; font-size: 10.5px; text-transform: uppercase; letter-spacing: .05em; }
.pmr-tile b { font-size: 19px; font-variant-numeric: tabular-nums; }
.pmr-tile small { font-size: 11.5px; font-weight: 600; }
.pmr-bom { color: #3ddc84; } .pmr-ruim { color: #ff6b6b; } .pmr-meh { color: #9a9aa3; }
.pmr h2 { margin: 0 0 8px; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: #9a9aa3; display: flex; gap: 8px; align-items: center; }
.pmr-tag { text-transform: none; letter-spacing: 0; font-size: 11px; border: 1px solid #ffffff2e; border-radius: 99px; padding: 0 8px; font-weight: 600; }
.pmr-ponto { border: 1px solid #ffffff17; border-radius: 12px; padding: 11px 13px; display: grid; gap: 6px; }
.pmr-ponto + .pmr-ponto { margin-top: 8px; }
.pmr-ponto h3 { margin: 0; font-size: 14px; }
.pmr-ponto p { margin: 0; color: #c9c9cf; }
.pmr-casos { display: grid; gap: 2px; }
.pmr-caso { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; gap: 10px; align-items: center; padding: 4px 6px; border-radius: 8px; font-size: 12.5px; }
.pmr-caso:hover, .pmr-caso.aberto { background: #ffffff0a; }
.pmr-caso { cursor: pointer; }
.pmr-trecho { display: grid; gap: 2px; margin: 2px 0 8px 14px; padding: 6px 8px; border-left: 2px solid #f6c45355; font-size: 12px; }
.pmr-trecho[hidden] { display: none; }
.pmr-m { display: grid; grid-template-columns: auto auto minmax(0, 1fr); gap: 6px; align-items: baseline; color: #dbdee1; }
.pmr-m span:last-child { overflow-wrap: anywhere; }
.pmr-m.eu b { color: #f6c453; }
.pmr-m.alvo { background: #f6c45322; border-radius: 5px; }
.pmr-h { color: #6b6b75; font-variant-numeric: tabular-nums; }
.pmr-q { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #d4d4d8; }
.pmr-q em { font-style: normal; color: #9a9aa3; margin-right: 6px; }
.pmr-t { color: #ff6b6b; font-weight: 700; white-space: nowrap; }
.pmr-chips { display: flex; flex-wrap: wrap; gap: 5px; }
.pmr-chips span { border: 1px solid #ffffff2e; border-radius: 99px; padding: 1px 9px; font-size: 12px; }
.pmr-chips s { color: #6b6b75; } .pmr-chips b { color: #3ddc84; font-weight: 600; }
.pmr-dica { color: #9a9aa3; font-size: 12.5px; }
.pmr-bons { display: grid; gap: 6px; }
.pmr-bons div::before { content: "✓"; display: inline-grid; place-items: center; width: 18px; height: 18px; margin-right: 8px; border-radius: 50%; background: #3ddc8422; color: #3ddc84; font-size: 11px; font-weight: 800; }
.pmr-rodape { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 10px 18px; border-top: 1px solid #ffffff17; color: #6b6b75; font-size: 11.5px; }
.pmr-esp { flex: 1; }
`;
